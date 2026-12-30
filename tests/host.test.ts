import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MCP_TOOL_SUMMARY } from '../src/core/mcp';
import { AgentDeckHost } from '../src/core/host';
import type { ChatResult, OrchestrationEvent } from '../src/core/types';

interface Route {
  match: (url: string) => boolean;
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>;
  hits: number;
}

const hosts: AgentDeckHost[] = [];
const dirs: string[] = [];
let routes: Route[] = [];

const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  for (const r of routes) {
    if (r.match(url)) {
      r.hits++;
      return r.handler(url, init);
    }
  }
  return new Response(JSON.stringify({ error: { message: `unrouted mock url: ${url}` } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
}) as typeof fetch;

function addRoute(prefix: string, handler: Route['handler']): Route {
  const r: Route = { match: (u) => u.startsWith(prefix), handler, hits: 0 };
  routes.push(r);
  return r;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function sseRes(text: string, usage = { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 }): Response {
  let sse = '';
  for (const ch of Array.from(text)) sse += `data: ${JSON.stringify({ choices: [{ delta: { content: ch } }] })}\n\n`;
  sse += `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`;
  sse += `data: ${JSON.stringify({ choices: [], usage })}\n\n`;
  sse += 'data: [DONE]\n\n';
  return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function makeHost() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-host-'));
  dirs.push(dir);
  const dataFile = path.join(dir, 'agentdeck.json');
  const opened: string[] = [];
  const host = new AgentDeckHost({
    dataFile,
    imagesDir: path.join(dir, 'images'),
    info: { isElectron: true, platform: 'linux' },
    fetchImpl: mockFetch,
    hooks: {
      openAccountWeb: (acc) => {
        opened.push(acc.id);
        return { ok: true };
      },
      onAccountDeleted: (id) => {
        opened.push(`deleted:${id}`);
      },
    },
  });
  hosts.push(host);
  return { host, dataFile, dir, opened };
}

function waitComplete(host: AgentDeckHost, requestId: string, timeoutMs = 6000) {
  return new Promise<{ events: OrchestrationEvent[]; results: ChatResult[] }>((resolve, reject) => {
    const events: OrchestrationEvent[] = [];
    const timer = setTimeout(() => {
      host.off('chat:event', on);
      reject(new Error('waitComplete timeout'));
    }, timeoutMs);
    const on = (ev: OrchestrationEvent) => {
      if (ev.requestId !== requestId) return;
      events.push(ev);
      if (ev.type === 'complete') {
        clearTimeout(timer);
        host.off('chat:event', on);
        resolve({ events, results: ev.results });
      }
    };
    host.on('chat:event', on);
  });
}

const nowMs = Date.now();
const hoursFromNow = (h: number) => new Date(nowMs + h * 3600_000).toISOString();

const baseAccount = {
  platformId: 'muse',
  url: 'https://muse.ai',
  group: '',
  tags: [] as string[],
  proxy: '',
  quotaUnit: '次',
  note: '',
};

async function addAccount(host: AgentDeckHost, partial: Record<string, unknown>) {
  const res = (await host.dispatch('account.save', { account: { ...baseAccount, ...partial } })) as { account: any };
  return res.account;
}

afterEach(async () => {
  for (const h of hosts.splice(0)) await h.dispose();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  routes = [];
});

describe('host: settings, accounts, quota fusion', () => {
  it('returns initial state with app info and MCP status', async () => {
    const { host, dataFile } = makeHost();
    const res = (await host.dispatch('state.get')) as any;
    expect(res.info.version).toBe('0.4.0');
    expect(res.info.dataFile).toBe(dataFile);
    expect(res.info.isElectron).toBe(true);
    expect(res.state.accounts).toEqual([]);
    expect(res.mcp.running).toBe(false);
    expect(res.mcp.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    expect(res.mcp.tools.length).toBe(MCP_TOOL_SUMMARY.length);
    expect(res.quotaSummary).toEqual([]);
  });

  it('updates settings with validation and deep-merges autoSwitch', async () => {
    const { host } = makeHost();
    await host.dispatch('settings.update', { patch: { theme: 'light', language: 'en', quotaWarnPercent: 150, autoSwitch: { strategy: 'soonest_reset' } } });
    let s = host.store.get().settings;
    expect(s.theme).toBe('light');
    expect(s.language).toBe('en');
    expect(s.quotaWarnPercent).toBe(100);
    expect(s.autoSwitch.strategy).toBe('soonest_reset');
    expect(s.autoSwitch.enabled).toBe(true); // preserved by deep merge
    expect(s.autoSwitch.maxRetries).toBe(3);
    await host.dispatch('settings.update', { patch: { autoSwitch: { enabled: false, cooldownMinutes: 9999, maxRetries: 99 } } });
    s = host.store.get().settings;
    expect(s.autoSwitch.enabled).toBe(false);
    expect(s.autoSwitch.cooldownMinutes).toBe(1440);
    expect(s.autoSwitch.maxRetries).toBe(10);
  });

  it('creates, updates and deletes accounts with validation and single priority per platform', async () => {
    const { host, opened } = makeHost();
    await expect(host.dispatch('account.save', { account: { ...baseAccount, name: 'bad', url: 'muse.ai' } })).rejects.toThrow(/http/);
    await expect(host.dispatch('account.save', { account: { ...baseAccount, name: 'bad', url: 'https://muse.ai', proxy: 'ftp://x:1' } })).rejects.toThrow();

    const a = await addAccount(host, { name: 'Muse A', priority: true, quotaRemaining: 80, quotaTotal: 100, quotaResetAt: hoursFromNow(5) });
    const b = await addAccount(host, { name: 'Muse B', priority: true, quotaRemaining: 40, quotaTotal: 100, quotaResetAt: hoursFromNow(1) });
    expect(a.id).toMatch(/^acc_/);
    expect(a.platformName).toBe('Muse');
    let list = host.store.get().accounts;
    expect(list.find((x) => x.id === a.id)?.priority).toBe(false);
    expect(list.find((x) => x.id === b.id)?.priority).toBe(true);

    const updated = (await host.dispatch('account.save', { account: { ...a, name: 'Muse A2', tags: ['主力', ' '], quotaRemaining: 60, group: '主组' } })) as any;
    expect(updated.account.name).toBe('Muse A2');
    expect(updated.account.tags).toEqual(['主力']);
    expect(updated.account.group).toBe('主组');
    expect(await host.dispatch('account.setPriority', { id: a.id })).toMatchObject({ ok: true });
    list = host.store.get().accounts;
    expect(list.find((x) => x.id === a.id)?.priority).toBe(true);
    expect(list.find((x) => x.id === b.id)?.priority).toBe(false);

    await host.dispatch('account.delete', { id: b.id });
    expect(host.store.get().accounts.some((x) => x.id === b.id)).toBe(false);
    expect(opened).toContain(`deleted:${b.id}`);
  });

  it('quickQuota updates quota fields and quotaSummary aggregates them', async () => {
    const { host } = makeHost();
    const a = await addAccount(host, { name: 'Muse A', quotaRemaining: 50, quotaTotal: 100 });
    await addAccount(host, { name: 'Muse B', quotaRemaining: 10, quotaTotal: 100 });
    const res = (await host.dispatch('account.quickQuota', { id: a.id, remaining: 95, total: 100, unit: '次数', resetAt: hoursFromNow(3) })) as any;
    expect(res.account.quotaRemaining).toBe(95);
    expect(res.account.quotaUnit).toBe('次数');
    expect(res.quota.state).toBe('ok');
    const st = (await host.dispatch('state.get')) as any;
    expect(st.quotaSummary).toHaveLength(1);
    expect(st.quotaSummary[0]).toMatchObject({ platformId: 'muse', accountCount: 2, totalRemaining: 105, totalCapacity: 200, lowCount: 1, usableCount: 2 });
  });

  it('account.openWeb invokes the host hook and records lastOpenedAt', async () => {
    const { host, opened } = makeHost();
    const a = await addAccount(host, { name: 'Muse A' });
    const res = (await host.dispatch('account.openWeb', { id: a.id })) as any;
    expect(res.ok).toBe(true);
    expect(opened).toContain(a.id);
    expect(host.store.get().accounts.find((x) => x.id === a.id)?.lastOpenedAt).toBeTruthy();
  });
});

describe('host: web account auto-switch (额度用完自动切号)', () => {
  it('markExhausted picks the best remaining account and reports the switch', async () => {
    const { host } = makeHost();
    const a = await addAccount(host, { name: 'A 主力', quotaRemaining: 90, quotaTotal: 100, quotaResetAt: hoursFromNow(5), priority: true });
    const b = await addAccount(host, { name: 'B 小号', quotaRemaining: 40, quotaTotal: 100, quotaResetAt: hoursFromNow(1) });
    const c = await addAccount(host, { name: 'C 中号', quotaRemaining: 70, quotaTotal: 100, quotaResetAt: hoursFromNow(3) });

    const res = (await host.dispatch('account.markExhausted', { id: a.id })) as any;
    expect(res.switch.ok).toBe(true);
    expect(res.switch.from).toEqual({ id: a.id, name: 'A 主力' });
    expect(res.switch.to).toEqual({ id: c.id, name: 'C 中号' });
    expect(res.switch.message).toContain('已从「A 主力」自动切换至「C 中号」');
    expect(res.switch.message).toContain('额度已用完');
    expect(res.account.quotaRemaining).toBe(0);
    expect(res.account.cooldownUntil).toBeTruthy();
    expect(new Date(res.account.cooldownUntil).getTime()).toBeGreaterThan(Date.now());

    const accs = host.store.get().accounts;
    expect(accs.find((x) => x.id === c.id)?.priority).toBe(true);
    expect(accs.find((x) => x.id === a.id)?.priority).toBe(false);
    expect(host.store.get().settings.rrCursorAccounts.muse).toBe(c.id);

    // Next exhaustion → B; then nothing left
    const res2 = (await host.dispatch('account.markExhausted', { id: c.id })) as any;
    expect(res2.switch.to?.id).toBe(b.id);
    const res3 = (await host.dispatch('account.markExhausted', { id: b.id })) as any;
    expect(res3.switch.ok).toBe(false);
    expect(res3.switch.message).toContain('没有其他可用账号');
  });

  it('respects round_robin, soonest_reset, disabled switch, and manual override', async () => {
    const { host } = makeHost();
    const h1 = await addAccount(host, { name: 'H1', platformId: 'hark', url: 'https://app.hark.com', quotaRemaining: 50, quotaTotal: 100 });
    const h2 = await addAccount(host, { name: 'H2', platformId: 'hark', url: 'https://app.hark.com', quotaRemaining: 20, quotaTotal: 100 });
    await host.dispatch('settings.update', { patch: { autoSwitch: { strategy: 'round_robin' } } });
    const rr1 = (await host.dispatch('account.autoSwitch', { platformId: 'hark', fromId: h1.id, manual: true })) as any;
    expect(rr1.ok).toBe(true);
    expect(rr1.to?.id).toBe(h2.id);
    expect(rr1.message).toContain('已从「H1」自动切换至「H2」');
    const rr2 = (await host.dispatch('account.autoSwitch', { platformId: 'hark', fromId: h2.id, manual: true })) as any;
    expect(rr2.to?.id).toBe(h1.id);

    // soonest_reset on muse
    await host.dispatch('settings.update', { patch: { autoSwitch: { strategy: 'soonest_reset' } } });
    const d = await addAccount(host, { name: 'D', quotaRemaining: 30, quotaTotal: 100, quotaResetAt: hoursFromNow(0.5) });
    const e = await addAccount(host, { name: 'E', quotaRemaining: 90, quotaTotal: 100, quotaResetAt: hoursFromNow(4) });
    const sr = (await host.dispatch('account.autoSwitch', { platformId: 'muse', fromId: e.id, manual: true })) as any;
    expect(sr.to?.id).toBe(d.id);

    // disabled auto switch: non-manual returns disabled, manual still works
    await host.dispatch('settings.update', { patch: { autoSwitch: { enabled: false } } });
    const blocked = (await host.dispatch('account.autoSwitch', { platformId: 'muse', fromId: d.id })) as any;
    expect(blocked.ok).toBe(false);
    expect(blocked.reason).toBe('auto_switch_disabled');
    const manual = (await host.dispatch('account.autoSwitch', { platformId: 'muse', fromId: d.id, manual: true })) as any;
    expect(manual.ok).toBe(true);
    expect(manual.to?.id).toBe(e.id);

    // disabled account is skipped
    await host.dispatch('account.setDisabled', { id: e.id, disabled: true });
    const afterDisable = (await host.dispatch('account.autoSwitch', { platformId: 'muse', fromId: d.id, manual: true })) as any;
    expect(afterDisable.ok).toBe(false);
  });
});

describe('host: API providers, balance & failover', () => {
  async function addProvider(host: AgentDeckHost, partial: Record<string, unknown>) {
    const res = (await host.dispatch('provider.save', {
      provider: { name: 'P', presetId: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-x', model: 'm', ...partial },
    })) as any;
    return res.provider;
  }

  it('provider.test / models and balance queries use the injected fetch', async () => {
    const { host } = makeHost();
    const modelsRoute = addRoute('https://api.example.com/v1/models', () => jsonRes({ data: [{ id: 'z-model' }, { id: 'a-model' }] }));
    const p = await addProvider(host, {});
    const t = (await host.dispatch('provider.test', { id: p.id })) as any;
    expect(t.ok).toBe(true);
    expect(t.models).toEqual(['a-model', 'z-model']);
    expect(modelsRoute.hits).toBe(1);

    addRoute('https://api.deepseek.com/user/balance', () => jsonRes({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.50', granted_balance: '2.00', topped_up_balance: '10.50' }] }));
    const ds = await addProvider(host, { name: 'DeepSeek', presetId: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' });
    const bal = (await host.dispatch('provider.balance', { id: ds.id })) as any;
    expect(bal.ok).toBe(true);
    expect(bal.amount).toBe(12.5);
    expect(bal.text).toContain('CNY 12.5');

    const unknown = await addProvider(host, { name: 'Custom', presetId: 'custom', baseUrl: 'https://nope.example.com/v1' });
    const unsupported = (await host.dispatch('provider.balance', { id: unknown.id })) as any;
    expect(unsupported.supported).toBe(false);
    expect(unsupported.text).toContain('未内置余额查询');
  });

  it('auto-switches to a backup provider on 429 and retries (with visible switch event + cooldown)', async () => {
    const { host } = makeHost();
    const failRoute = addRoute('http://fail-429.test', () => jsonRes({ error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } }, 429));
    const okRoute = addRoute('http://ok.test', () => sseRes('来自备用端点的回答'));
    const primary = await addProvider(host, { name: '主端点', baseUrl: 'http://fail-429.test/v1', model: 'm1', group: 'pool' });
    const backup = await addProvider(host, { name: '备用端点', baseUrl: 'http://ok.test/v1', model: 'm2', group: 'pool' });

    const p = waitComplete(host, 'r1');
    await host.dispatch('chat.start', {
      request: { requestId: 'r1', mode: 'broadcast', prompt: '你好', targets: [{ providerId: primary.id }] },
    });
    const { events, results } = await p;
    expect(results).toHaveLength(1);
    expect(results[0].error).toBeUndefined();
    expect(results[0].text).toBe('来自备用端点的回答');
    expect(results[0].providerName).toBe('备用端点');
    expect(results[0].switchedFrom).toBe('主端点');
    expect(results[0].model).toBe('m2');
    expect(results[0].usage?.totalTokens).toBe(7);
    const switchEv = events.find((e) => e.type === 'switch') as Extract<OrchestrationEvent, { type: 'switch' }> | undefined;
    expect(switchEv).toBeDefined();
    expect(switchEv?.from).toBe('主端点');
    expect(switchEv?.to).toBe('备用端点');
    expect(switchEv?.reason).toContain('quota');
    expect(failRoute.hits).toBe(1);
    expect(okRoute.hits).toBe(1);

    const stored = host.store.get().providers;
    const p1 = stored.find((x) => x.id === primary.id)!;
    expect(p1.cooldownUntil).toBeTruthy();
    expect(new Date(p1.cooldownUntil as string).getTime()).toBeGreaterThan(Date.now());
    expect(stored.find((x) => x.id === backup.id)?.cooldownUntil).toBeNull();

    // Second run: primary is cooling down → immediately uses backup without hitting the failing endpoint again
    const p2 = waitComplete(host, 'r2');
    await host.dispatch('chat.start', { request: { requestId: 'r2', mode: 'broadcast', prompt: '再问一次', targets: [{ providerId: primary.id }] } });
    const second = await p2;
    expect(failRoute.hits).toBe(1);
    expect(second.results[0].providerName).toBe('备用端点');
    const sw2 = second.events.find((e) => e.type === 'switch') as Extract<OrchestrationEvent, { type: 'switch' }>;
    expect(sw2.reason).toContain('冷却');

    await host.dispatch('provider.clearCooldown', { id: primary.id });
    expect(host.store.get().providers.find((x) => x.id === primary.id)?.cooldownUntil).toBeNull();
  });

  it('reports all-exhausted without looping forever, and does not switch on non-quota errors', async () => {
    const { host } = makeHost();
    await host.dispatch('settings.update', { patch: { autoSwitch: { maxRetries: 1, cooldownMinutes: 5 } } });
    const r1 = addRoute('http://dead1.test', () => jsonRes({ error: { message: 'rate limit exceeded', code: 'rate_limit_exceeded' } }, 429));
    const r2 = addRoute('http://dead2.test', () => jsonRes({ error: { message: 'quota exceeded' } }, 429));
    const d1 = await addProvider(host, { name: 'Dead1', baseUrl: 'http://dead1.test/v1', group: 'dead' });
    await addProvider(host, { name: 'Dead2', baseUrl: 'http://dead2.test/v1', group: 'dead' });

    const p = waitComplete(host, 'rd');
    await host.dispatch('chat.start', { request: { requestId: 'rd', mode: 'broadcast', prompt: 'hi', targets: [{ providerId: d1.id }] } });
    const { results } = await p;
    expect(results[0].error).toContain('全部端点');
    expect(r1.hits).toBe(1);
    expect(r2.hits).toBe(1); // 1 initial + 1 retry (maxRetries=1)

    const auth1 = addRoute('http://auth1.test', () => jsonRes({ error: { message: 'Invalid API key' } }, 401));
    const auth2 = addRoute('http://auth2.test', () => sseRes('should not be used'));
    const a1 = await addProvider(host, { name: 'Auth1', baseUrl: 'http://auth1.test/v1', group: 'auth' });
    await addProvider(host, { name: 'Auth2', baseUrl: 'http://auth2.test/v1', group: 'auth' });
    const p3 = waitComplete(host, 'ra');
    await host.dispatch('chat.start', { request: { requestId: 'ra', mode: 'broadcast', prompt: 'hi', targets: [{ providerId: a1.id }] } });
    const third = await p3;
    expect(third.results[0].error).toContain('Invalid API key');
    expect(auth1.hits).toBe(1);
    expect(auth2.hits).toBe(0);
  });

  it('chat.abort cancels an in-flight stream', async () => {
    const { host } = makeHost();
    addRoute('http://slow.test', (_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '部分' } }] })}\n\n`));
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('aborted');
            err.name = 'AbortError';
            try {
              controller.error(err);
            } catch {
              /* already closed */
            }
          });
        },
      });
      return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    const prov = await addProvider(host, { name: 'Slow', baseUrl: 'http://slow.test/v1' });
    const p = waitComplete(host, 'rabort');
    await host.dispatch('chat.start', { request: { requestId: 'rabort', mode: 'broadcast', prompt: 'hi', targets: [{ providerId: prov.id }] } });
    await new Promise((r) => setTimeout(r, 30));
    const aborted = (await host.dispatch('chat.abort', { requestId: 'rabort' })) as any;
    expect(aborted.ok).toBe(true);
    const { results, events } = await p;
    expect(results[0].error).toBe('已取消');
    expect(events.some((e) => e.type === 'delta' && e.text === '部分')).toBe(true);
  });
});

describe('host: image studio', () => {
  async function addChannel(host: AgentDeckHost, partial: Record<string, unknown>) {
    const res = (await host.dispatch('channel.save', {
      channel: { name: 'Ch', kind: 'openai-images', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-img', model: 'gpt-image-1', ...partial },
    })) as any;
    return res.channel;
  }

  it('generates via OpenAI-compatible Images API, auto-switches on 429, and saves the file + task', async () => {
    const { host, dir } = makeHost();
    const failRoute = addRoute('http://img-fail.test', () => jsonRes({ error: { message: 'rate limit exceeded', code: 'rate_limit_exceeded' } }, 429));
    const okRoute = addRoute('http://img-ok.test', () => jsonRes({ data: [{ b64_json: Buffer.from('PNGDATA').toString('base64') }] }));
    const c1 = await addChannel(host, { name: '生图主通道', baseUrl: 'http://img-fail.test/v1', group: 'imgs' });
    const c2 = await addChannel(host, { name: '生图备用通道', baseUrl: 'http://img-ok.test/v1', group: 'imgs' });

    const res = (await host.dispatch('image.generate', { channelId: c1.id, prompt: '一只猫', width: 1024, height: 1024 })) as any;
    expect(res.error).toBeUndefined();
    expect(res.channelName).toBe('生图备用通道');
    expect(res.switchedFrom).toBe('生图主通道');
    expect(res.images).toHaveLength(1);
    expect(Buffer.from(res.images[0].base64, 'base64').toString()).toBe('PNGDATA');
    expect(res.savedPaths).toHaveLength(1);
    expect(fs.existsSync(res.savedPaths[0])).toBe(true);
    expect(fs.readFileSync(res.savedPaths[0], 'utf8')).toBe('PNGDATA');
    expect(res.savedPaths[0].startsWith(path.join(dir, 'images'))).toBe(true);
    expect(failRoute.hits).toBe(1);
    expect(okRoute.hits).toBe(1);
    const state = host.store.get();
    expect(state.imageChannels.find((c) => c.id === c1.id)?.cooldownUntil).toBeTruthy();
    expect(state.imageTasks[0]).toMatchObject({ mode: 'api', status: 'done', channelName: '生图备用通道', prompt: '一只猫' });
  });

  it('generates via Pollinations free endpoint (image bytes)', async () => {
    const { host } = makeHost();
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]);
    const route = addRoute('http://poll.test/prompt/', () => new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } }));
    const ch = await addChannel(host, { name: 'Pollinations', kind: 'pollinations', baseUrl: 'http://poll.test', apiKey: '', model: 'flux' });
    const res = (await host.dispatch('image.generate', { channelId: ch.id, prompt: 'red apple', width: 512, height: 512, seed: 7 })) as any;
    expect(res.error).toBeUndefined();
    expect(res.images[0].mime).toBe('image/jpeg');
    expect(Buffer.from(res.images[0].base64, 'base64').equals(bytes)).toBe(true);
    expect(route.hits).toBe(1);
  });

  it('records failed tasks without throwing and supports web-mode tasks + saveFile + delete/clear', async () => {
    const { host } = makeHost();
    addRoute('http://img-fail.test', () => jsonRes({ error: { message: 'insufficient quota' } }, 402));
    const ch = await addChannel(host, { name: '坏通道', baseUrl: 'http://img-fail.test/v1', group: 'solo' });
    const bad = (await host.dispatch('image.generate', { channelId: ch.id, prompt: 'cat', width: 512, height: 512 })) as any;
    expect(bad.error).toContain('insufficient quota');
    expect(bad.images).toEqual([]);
    expect(host.store.get().imageTasks[0].status).toBe('error');

    const webTask = (await host.dispatch('image.recordTask', { prompt: 'muse 生图任务', channelName: 'Muse 网页', accountId: 'acc_1', accountName: 'Muse 主力' })) as any;
    expect(webTask.task).toMatchObject({ mode: 'web', status: 'opened_web', accountName: 'Muse 主力' });

    const saved = (await host.dispatch('image.saveFile', { base64: Buffer.from('ABC').toString('base64'), mime: 'image/png', name: 'my_pic' })) as any;
    expect(fs.existsSync(saved.path)).toBe(true);
    expect(path.basename(saved.path)).toBe('my_pic.png');

    await host.dispatch('image.deleteTask', { id: webTask.task.id });
    expect(host.store.get().imageTasks.some((t) => t.id === webTask.task.id)).toBe(false);
    await host.dispatch('image.clearTasks', {});
    expect(host.store.get().imageTasks).toEqual([]);
  });
});

describe('host: backup, notes, templates, MCP lifecycle, proxy test', () => {
  it('exports redacted/encrypted backups and restores through dispatch', async () => {
    const { host } = makeHost();
    await addAccount(host, { name: 'Muse A', quotaRemaining: 50, quotaTotal: 100 });
    const p = (await host.dispatch('provider.save', { provider: { name: 'OpenAI', presetId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-top-secret', model: 'gpt-4o-mini' } })) as any;
    expect(p.provider.id).toMatch(/^pr_/);

    const redacted = (await host.dispatch('backup.export', { includeSecrets: false })) as any;
    expect(redacted.encrypted).toBe(false);
    expect(redacted.text).not.toContain('sk-top-secret');
    expect(redacted.filename).toContain('redacted');

    const encrypted = (await host.dispatch('backup.export', { includeSecrets: true, password: 'pass-1234' })) as any;
    expect(encrypted.encrypted).toBe(true);
    expect(encrypted.text).not.toContain('sk-top-secret');

    await expect(host.dispatch('backup.import', { text: encrypted.text, password: 'wrong', mode: 'merge' })).rejects.toThrow(/口令/);

    const imported = (await host.dispatch('backup.import', { text: encrypted.text, password: 'pass-1234', mode: 'merge' })) as any;
    expect(imported.summary.accountsUpdated).toBe(1);
    expect(imported.summary.providersUpdated).toBe(1);
    expect(host.store.get().providers[0].apiKey).toBe('sk-top-secret');
  });

  it('creates/updates/deletes notes and templates', async () => {
    const { host } = makeHost();
    const n = (await host.dispatch('note.save', { note: { title: '我的笔记', content: '# 标题\n内容', source: 'ChatGPT · gpt-4o' } })) as any;
    expect(n.note.id).toMatch(/^note_/);
    await host.dispatch('note.save', { note: { id: n.note.id, content: '更新后的内容' } });
    expect(host.store.get().notes[0]).toMatchObject({ title: '我的笔记', content: '更新后的内容' });
    await host.dispatch('note.delete', { id: n.note.id });
    expect(host.store.get().notes).toEqual([]);

    const t = (await host.dispatch('template.save', { template: { name: '自定义模板', content: '请回答：{{input}}', description: 'd', category: '自定义' } })) as any;
    expect(t.template.id).toMatch(/^tpl_/);
    expect(host.store.get().templates.length).toBe(6);
    await host.dispatch('template.delete', { id: 'tpl_code_review' });
    expect(host.store.get().templates.length).toBe(5);
    await host.dispatch('template.reset', {});
    expect(host.store.get().templates.some((x) => x.id === 'tpl_code_review')).toBe(true);
    expect(host.store.get().templates.some((x) => x.name === '自定义模板')).toBe(true);
  });

  it('starts, rotates and stops the local MCP server', async () => {
    const { host } = makeHost();
    const freePort = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const port = (srv.address() as { port: number }).port;
        srv.close(() => resolve(port));
      });
    });
    const status = (await host.dispatch('mcp.start', { port: freePort })) as any;
    expect(status.running).toBe(true);
    expect(status.port).toBe(freePort);
    expect(status.url).toBe(`http://127.0.0.1:${freePort}/mcp`);
    expect(host.store.get().settings.mcpEnabled).toBe(true);

    const initRpc = async (token: string) =>
      fetch(`http://127.0.0.1:${freePort}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
    const first = await initRpc(status.token);
    expect(first.status).toBe(200);
    const list = (await first.json()) as { result: { tools: Array<{ name: string }> } };
    expect(list.result.tools.map((t) => t.name)).toContain('agentdeck_quota_fusion');

    const rotated = (await host.dispatch('mcp.rotate', {})) as any;
    expect(rotated.token).not.toBe(status.token);
    expect((await initRpc(status.token)).status).toBe(401);
    expect((await initRpc(rotated.token)).status).toBe(200);

    const stopped = (await host.dispatch('mcp.stop', {})) as any;
    expect(stopped.running).toBe(false);
    expect(host.store.get().settings.mcpEnabled).toBe(false);
    await expect(initRpc(rotated.token)).rejects.toThrow();
  });

  it('proxy.test rejects malformed proxy URLs', async () => {
    const { host } = makeHost();
    await expect(host.dispatch('proxy.test', { proxyUrl: 'ftp://x:1' })).rejects.toThrow(/不支持/);
  });
});
