import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { VIDEO_PROVIDER_PRESETS, createVideoChannelFromPreset, generateVideo, getVideoPreset } from '../src/core/video';
import type { VideoChannel } from '../src/core/types';
import { cleanupHosts, makeHost } from './helpers';

let server: http.Server;
let base = '';
let asyncPolls = 0;
let lastSubmitBody: any = null;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/submit-sync' && req.method === 'POST') {
        lastSubmitBody = JSON.parse(body || '{}');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ url: 'https://cdn.example/v.mp4' }] }));
        return;
      }
      if (req.url === '/submit-async' && req.method === 'POST') {
        asyncPolls = 0;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ task_id: 'task_1' }));
        return;
      }
      if (req.url === '/status/task_1' && req.method === 'GET') {
        asyncPolls++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(asyncPolls < 2 ? { status: 'running' } : { status: 'succeeded', video_url: 'https://cdn.example/async.mp4' }));
        return;
      }
      if (req.url === '/submit-fail') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'upstream down' }));
        return;
      }
      if (req.url === '/submit-empty') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === '/submit-failed-status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ task_id: 'bad_1' }));
        return;
      }
      if (req.url === '/status/bad_1') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'failed' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

afterEach(async () => {
  await cleanupHosts();
});

function channel(partial: Partial<VideoChannel> = {}): VideoChannel {
  return {
    id: 'vc_1', name: 'Test', presetId: 'custom-rest', baseUrl: base, apiKey: '', model: 'v-model', submitPath: '/submit-sync', statusPath: '', taskIdPath: 'task_id', videoUrlPath: 'data[0].url', createdAt: '', updatedAt: '', ...partial,
  };
}

describe('video generation adapter (pluggable REST presets, honest about unconfigured)', () => {
  it('ships OpenAI-compatible + custom REST + Kling/Jimeng/Runway presets with editable paths', () => {
    const ids = VIDEO_PROVIDER_PRESETS.map((p) => p.id);
    expect(ids).toEqual(['custom-rest', 'openai-video', 'kling', 'jimeng', 'runway']);
    for (const p of VIDEO_PROVIDER_PRESETS) {
      expect(p.submitPath.startsWith('/')).toBe(true);
      expect(p.hint.length).toBeGreaterThan(5);
    }
    expect(getVideoPreset('kling')?.requiresKey).toBe(true);
    expect(getVideoPreset('nope')).toBeUndefined();
    const ch = createVideoChannelFromPreset('kling', { makeId: () => 'vc_k', now: new Date('2026-12-30T00:00:00Z') });
    expect(ch).toMatchObject({ id: 'vc_k', presetId: 'kling', baseUrl: 'https://api.klingai.com', model: 'kling-v1', apiKey: '' });
  });

  it('never sends a request or fabricates output when no API key / base URL is configured', async () => {
    let called = 0;
    const fetchImpl = (async () => {
      called++;
      return new Response('{}');
    }) as unknown as typeof fetch;
    const noKey = await generateVideo(channel({ presetId: 'kling', baseUrl: 'https://api.klingai.com', apiKey: '', submitPath: '/v1/videos/text2video' }), { prompt: 'a cat' }, { fetchImpl });
    expect(noKey).toMatchObject({ ok: false, status: 'unconfigured' });
    expect(noKey.message).toContain('不会生成或伪造视频');
    const noBase = await generateVideo(channel({ baseUrl: '' }), { prompt: 'a cat' }, { fetchImpl });
    expect(noBase.status).toBe('unconfigured');
    const noPrompt = await generateVideo(channel(), { prompt: '  ' }, { fetchImpl });
    expect(noPrompt.ok).toBe(false);
    expect(called).toBe(0);
  });

  it('runs a sync custom REST generation and sends prompt + reference images', async () => {
    lastSubmitBody = null;
    const res = await generateVideo(channel({ apiKey: 'vk-123' }), { prompt: 'a cat on a roof', referenceImages: ['data:image/png;base64,AAAA'] });
    expect(res).toMatchObject({ ok: true, status: 'done', videoUrl: 'https://cdn.example/v.mp4' });
    expect(lastSubmitBody).toMatchObject({ prompt: 'a cat on a roof', model: 'v-model', image: 'data:image/png;base64,AAAA' });
    expect(lastSubmitBody.reference_images).toEqual(['data:image/png;base64,AAAA']);
  });

  it('polls an async task until the video URL appears, and reports failed/pending/empty/HTTP errors honestly', async () => {
    const asyncRes = await generateVideo(
      channel({ submitPath: '/submit-async', statusPath: '/status/{taskId}', taskIdPath: 'task_id', videoUrlPath: 'video_url' }),
      { prompt: 'async cat' },
      { pollIntervalMs: 5, maxPolls: 5 },
    );
    expect(asyncRes).toMatchObject({ ok: true, status: 'done', taskId: 'task_1', videoUrl: 'https://cdn.example/async.mp4' });
    expect(asyncPolls).toBe(2);

    const failed = await generateVideo(
      channel({ submitPath: '/submit-failed-status', statusPath: '/status/{taskId}', taskIdPath: 'task_id' }),
      { prompt: 'x' },
      { pollIntervalMs: 5, maxPolls: 3 },
    );
    expect(failed).toMatchObject({ ok: false, status: 'error', taskId: 'bad_1' });

    const httpErr = await generateVideo(channel({ submitPath: '/submit-fail' }), { prompt: 'x' });
    expect(httpErr).toMatchObject({ ok: false, status: 'error' });
    expect(httpErr.message).toContain('HTTP 500');

    const empty = await generateVideo(channel({ submitPath: '/submit-empty' }), { prompt: 'x' });
    expect(empty.ok).toBe(false);
    expect(empty.message).toContain('未找到视频 URL 或任务 ID');

    const badRef = await generateVideo(channel(), { prompt: 'x', referenceImages: ['not-a-url'] });
    expect(badRef.ok).toBe(false);
    const tooManyRefs = await generateVideo(channel(), { prompt: 'x', referenceImages: Array.from({ length: 5 }, () => 'data:image/png;base64,AAAA') });
    expect(tooManyRefs.ok).toBe(false);
  });
});

describe('host: video channels + storyboard canvas persistence', () => {
  it('saves channels, validates storyboard scenes/connections, and updates scene status on generate', async () => {
    const { host } = makeHost();
    const saved = (await host.dispatch('videoChannel.save', {
      channel: { presetId: 'custom-rest', name: 'Local', baseUrl: base, submitPath: '/submit-sync', videoUrlPath: 'data[0].url', model: 'v-model' },
    })) as any;
    expect(saved.ok).toBe(true);
    const chId = saved.channel.id;

    // storyboard save: caps refs at 4, filters invalid refs and dangling connections
    const boardRes = (await host.dispatch('storyboard.save', {
      storyboard: {
        id: 'sb_default',
        name: 'Board',
        scenes: [
          { id: 's1', title: 'S1', prompt: 'first', x: 10, y: 20, referenceImages: ['data:image/png;base64,AAAA', 'bad', ...Array.from({ length: 5 }, () => 'data:image/png;base64,BBBB')] },
          { id: 's2', title: 'S2', prompt: 'second', x: 300, y: 20, referenceImages: [] },
        ],
        connections: [{ from: 's1', to: 's2' }, { from: 's1', to: 'missing' }],
      },
    })) as any;
    expect(boardRes.ok).toBe(true);
    expect(boardRes.storyboard.scenes).toHaveLength(2);
    expect(boardRes.storyboard.scenes[0].referenceImages).toHaveLength(4);
    expect(boardRes.storyboard.scenes[0].referenceImages.every((r: string) => r.startsWith('data:image/png'))).toBe(true);
    expect(boardRes.storyboard.connections).toEqual([{ from: 's1', to: 's2' }]);

    const gen = (await host.dispatch('video.generate', { channelId: chId, storyboardId: 'sb_default', sceneId: 's1', prompt: 'first scene' })) as any;
    expect(gen).toMatchObject({ ok: true, status: 'done', videoUrl: 'https://cdn.example/v.mp4' });
    const scene = host.store.get().storyboards.find((b) => b.id === 'sb_default')!.scenes.find((s) => s.id === 's1')!;
    expect(scene).toMatchObject({ status: 'done', videoUrl: 'https://cdn.example/v.mp4', error: null });

    // unconfigured channel with preset that requires a key → honest unconfigured, scene marked error with message
    const klingCh = (await host.dispatch('videoChannel.save', { channel: { presetId: 'kling', name: 'Kling (no key)' } })) as any;
    const gen2 = (await host.dispatch('video.generate', { channelId: klingCh.channel.id, storyboardId: 'sb_default', sceneId: 's2', prompt: 'second scene' })) as any;
    expect(gen2).toMatchObject({ ok: false, status: 'unconfigured' });
    const scene2 = host.store.get().storyboards.find((b) => b.id === 'sb_default')!.scenes.find((s) => s.id === 's2')!;
    expect(scene2.status).toBe('error');
    expect(scene2.error).toContain('不会生成或伪造视频');

    await host.dispatch('videoChannel.delete', { id: klingCh.channel.id });
    expect(host.store.get().videoChannels).toHaveLength(1);
  });
});
