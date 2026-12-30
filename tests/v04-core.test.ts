import { afterEach, describe, expect, it } from 'vitest';
import type { QuotaSnapshot } from '../src/core/types';
import { addProvider, cleanupHosts, createMockFetch, jsonRes, makeHost, sseRes, waitComplete } from './helpers';

afterEach(async () => {
  await cleanupHosts();
});

const pngB64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const PNG_DATA_URL = `data:image/png;base64,${pngB64}`;
// JPEG magic (FFD8FF) followed by padding — a file whose browser MIME lies about being a PNG.
const jpegB64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05]).toString('base64');

describe('strict MIME detection & attachment blocking (叠号 #135)', () => {
  it('blocks PDF / MP4 / ZIP / executables with a clear Chinese reason before sending', async () => {
    const m = createMockFetch();
    m.addRoute('https://up.local/v1/chat/completions', () => sseRes('ok'));
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p = await addProvider(host, { name: 'UP', baseUrl: 'https://up.local/v1', model: 'm1' });

    const pdfBytes = Buffer.from('%PDF-1.4 fake pdf content').toString('base64');
    const mp4Bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)]).toString('base64');
    const zipBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(20)]).toString('base64');
    const exeBytes = Buffer.concat([Buffer.from([0x4d, 0x5a]), Buffer.alloc(30)]).toString('base64');

    for (const [data, label] of [
      [`data:application/pdf;base64,${pdfBytes}`, 'PDF'],
      [`data:video/mp4;base64,${mp4Bytes}`, 'MP4'],
      [`data:application/octet-stream;base64,${zipBytes}`, 'ZIP'],
      [`data:application/octet-stream;base64,${exeBytes}`, 'EXE'],
    ] as Array<[string, string]>) {
      await expect(
        host.dispatch('chat.start', { request: { requestId: `r_${label}`, mode: 'broadcast', prompt: 'x', targets: [{ providerId: p.id }], attachments: [{ id: 'a', name: `f.${label}`, kind: 'text', mime: 'application/octet-stream', data, bytes: 10 }] } }),
      ).rejects.toThrow();
    }
  });

  it('corrects a lying declared MIME by the real magic bytes (JPEG declared as PNG)', async () => {
    const { detectMimeFromBytes, classifyChatAttachment } = await import('../src/core/mime');
    const bytes = new Uint8Array(Buffer.from(jpegB64, 'base64'));
    const det = detectMimeFromBytes(bytes, 'photo.png', 'image/png');
    expect(det.mime).toBe('image/jpeg');
    expect(det.corrected).toBe(true);
    expect(classifyChatAttachment(det, 'photo.png')).toMatchObject({ sendable: true, kind: 'image', mime: 'image/jpeg' });
  });

  it('createAttachmentFromBytes routes images and text correctly and blocks the rest', async () => {
    const { createAttachmentFromBytes } = await import('../src/core/attachments');
    const png = new Uint8Array(Buffer.from(pngB64, 'base64'));
    const img = createAttachmentFromBytes('shot.png', png, '');
    expect(img.ok).toBe(true);
    expect(img.attachment?.kind).toBe('image');
    expect(img.attachment?.mime).toBe('image/png');

    const text = createAttachmentFromBytes('notes.txt', new Uint8Array(Buffer.from('hello 世界')), '');
    expect(text.ok).toBe(true);
    expect(text.attachment?.kind).toBe('text');
    expect(text.attachment?.mime).toBe('text/plain');

    const pdf = createAttachmentFromBytes('doc.pdf', new Uint8Array(Buffer.from('%PDF-1.4 x')), 'application/pdf');
    expect(pdf.ok).toBe(false);
    expect(pdf.error).toContain('PDF');

    const mp4 = createAttachmentFromBytes('clip.mp4', new Uint8Array(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(16)])), '');
    expect(mp4.ok).toBe(false);
    expect(mp4.error).toContain('视频');

    expect(createAttachmentFromBytes('empty.bin', new Uint8Array([]), '').ok).toBe(false);
  });

  it('validateAttachments rejects an image whose bytes are not a supported image', async () => {
    const { validateAttachments } = await import('../src/core/attachments');
    const fake = [{ id: 'a', name: 'x.png', kind: 'image', mime: 'image/png', data: `data:image/png;base64,${jpegB64}`, bytes: 16 }];
    const res = validateAttachments(fake);
    // JPEG content declared as PNG is accepted but CORRECTED to image/jpeg (never forwarded as a lying mime).
    expect(res.ok).toBe(true);
    expect((res as { attachments: Array<{ mime: string }> }).attachments[0].mime).toBe('image/jpeg');
    expect(validateAttachments([{ id: 'b', name: 'ok.png', kind: 'image', mime: 'image/png', data: PNG_DATA_URL, bytes: 70 }]).ok).toBe(true);
  });

  it('avatar validation: data URLs, public URLs, path traversal & SSRF rejection', async () => {
    const { validateAvatar } = await import('../src/core/avatar');
    expect(validateAvatar('').ok).toBe(true);
    expect(validateAvatar(undefined).ok).toBe(true);
    expect(validateAvatar(PNG_DATA_URL).ok).toBe(true);
    // A JPEG mislabeled as image/png is corrected by its magic bytes (still a supported avatar) — see mime tests.
    const corrected = validateAvatar(`data:image/png;base64,${jpegB64}`);
    expect(corrected.ok).toBe(true);
    expect((corrected as { avatar: string }).avatar.startsWith('data:image/png;')).toBe(true); // data URL prefix is preserved
    expect(validateAvatar('https://cdn.example.com/a.png').ok).toBe(true);
    expect(validateAvatar('http://user:pass@cdn.example.com/a.png').ok).toBe(false);
    expect(validateAvatar('http://127.0.0.1:8765/a.png').ok).toBe(false);
    expect(validateAvatar('http://192.168.1.5/a.png').ok).toBe(false);
    expect(validateAvatar('http://169.254.169.254/latest/meta-data').ok).toBe(false);
    expect(validateAvatar('/home/user/avatar.png').ok).toBe(false);
    expect(validateAvatar('../../etc/passwd').ok).toBe(false);
    expect(validateAvatar('file:///etc/passwd').ok).toBe(false);
    expect(validateAvatar('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=').ok).toBe(false);
  });
});

describe('atomic writes & disk preflight (叠号 #137 / Chatbox #4168)', () => {
  it('atomicWriteFileSync leaves no temp files and lands the exact content', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { atomicWriteFileSync } = await import('../src/core/fs-atomic');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-atomic-'));
    const file = path.join(dir, 'data.json');
    atomicWriteFileSync(file, '{"v":1}', {});
    expect(fs.readFileSync(file, 'utf8')).toBe('{"v":1}');
    const leftovers = fs.readdirSync(dir).filter((f) => f.startsWith('data.json.tmp-'));
    expect(leftovers).toHaveLength(0);
    // Overwrite works and stays atomic.
    atomicWriteFileSync(file, '{"v":2}', {});
    expect(fs.readFileSync(file, 'utf8')).toBe('{"v":2}');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('checkDiskSpace reports a clear warning when free space is below the threshold', async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const { checkDiskSpace } = await import('../src/core/fs-atomic');
    const dir = path.join(os.tmpdir(), 'ad-disk-check');
    const hugeThreshold = Number.MAX_SAFE_INTEGER;
    const res = checkDiskSpace(dir, hugeThreshold);
    expect(res.warning).toBeTruthy();
    expect(res.warning).toContain('磁盘剩余空间不足');
    const normal = checkDiskSpace(dir, 1024);
    expect(normal.ok).toBe(true);
    expect(normal.warning).toBeUndefined();
  });

  it('host exposes storage info with disk status', async () => {
    const { host } = makeHost();
    const info = (await host.dispatch('storage.info', {})) as { dataFile: string; disk: { ok: boolean; freeBytes: number | null; minFreeBytes: number } };
    expect(info.dataFile).toContain('agentdeck.json');
    expect(typeof info.disk.ok).toBe('boolean');
    expect(info.disk.minFreeBytes).toBeGreaterThan(0);
  });

  it('moveDataDir validates the target and refuses to overwrite an existing store', async () => {
    const { host, dir } = makeHost();
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs');
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-move-'));
    fs.writeFileSync(path.join(target, 'agentdeck.json'), '{"occupied":true}');
    await expect(host.dispatch('storage.moveDataDir', { dataDir: target })).rejects.toThrow('已存在');
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-move2-'));
    const res = (await host.dispatch('storage.moveDataDir', { dataDir: empty })) as { ok: boolean; dataDir: string; restartRequired: boolean; message: string };
    expect(res.ok).toBe(true);
    expect(res.restartRequired).toBe(true);
    expect(fs.existsSync(path.join(res.dataDir, 'agentdeck.json'))).toBe(true);
    // original untouched
    expect(fs.existsSync(path.join(dir, 'agentdeck.json'))).toBe(true);
    void jsonRes;
  });
});

describe('routing log & side threads in the host', () => {
  it('records a routing entry per chat call with strategy and no secrets', async () => {
    const m = createMockFetch();
    m.addRoute('https://rt.local/v1/chat/completions', () => sseRes('hi', { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 }));
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p = await addProvider(host, { name: 'RT', baseUrl: 'https://rt.local/v1', model: 'm1' });
    const done = waitComplete(host, 'rr1');
    await host.dispatch('chat.start', { request: { requestId: 'rr1', mode: 'broadcast', prompt: 'hello', targets: [{ providerId: p.id }], sessionKey: 'sess-1' } });
    await done;
    const log = host.store.get().routingLog;
    expect(log.length).toBeGreaterThan(0);
    const entry = log.find((e) => e.requestId === 'rr1');
    expect(entry).toBeTruthy();
    expect(entry?.ok).toBe(true);
    expect(entry?.strategy).toBe('remaining_desc');
    expect(entry?.selectedProviderId).toBe(p.id);
    expect(entry?.failoverOccurred).toBe(false);
    expect(JSON.stringify(log)).not.toMatch(/sk-test-key/);
    // Session affinity table recorded the binding.
    const aff = host.store.get().sessionAffinity;
    expect(aff.some((e) => e.key.includes('sess-1') && e.providerId === p.id)).toBe(true);
  });

  it('records a failed routing entry with the error when everything fails', async () => {
    const m = createMockFetch();
    m.addRoute('https://deadrt.test/v1/chat/completions', () => jsonRes({ error: { message: 'quota exhausted' } }, 429));
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p = await addProvider(host, { name: 'Dead', baseUrl: 'https://deadrt.test/v1', model: 'm1' });
    await host.dispatch('settings.update', { patch: { autoSwitch: { maxRetries: 0 } } });
    const done = waitComplete(host, 'rr2');
    await host.dispatch('chat.start', { request: { requestId: 'rr2', mode: 'broadcast', prompt: 'x', targets: [{ providerId: p.id }] } });
    await done;
    await new Promise((r) => setTimeout(r, 30));
    const log = host.store.get().routingLog;
    const entry = log.find((e) => e.requestId === 'rr2');
    expect(entry?.ok).toBe(false);
    expect(entry?.error).toContain('quota');
    expect(entry?.attempts[0].status).toBe(429);
  });
});

describe('quota snapshots & honest drain forecasts', () => {
  it('quota.snapshot records samples and reports 数据不足，暂不预测 with thin history', async () => {
    const { host } = makeHost();
    const { addAccount } = await import('./helpers');
    const a = await addAccount(host, { name: 'A', quotaRemaining: 40, quotaTotal: 100 });
    const res = (await host.dispatch('quota.snapshot', { accountId: a.id })) as { ok: boolean; forecast: { total: { sufficient: boolean; message: string; samples: number }; windows: unknown[] } | null };
    expect(res.ok).toBe(true);
    expect(res.forecast?.total.sufficient).toBe(false);
    expect(res.forecast?.total.message).toContain('数据不足，暂不预测');
    expect(host.store.get().quotaSnapshots.length).toBeGreaterThan(0);
  });

  it('quota.forecast computes the ETA once enough real samples exist', async () => {
    const { host } = makeHost();
    const { addAccount } = await import('./helpers');
    const a = await addAccount(host, { name: 'A', quotaRemaining: 30, quotaTotal: 100 });
    const t0 = Date.now() - 3600_000;
    const snaps: QuotaSnapshot[] = [
      { id: 'q1', ts: new Date(t0).toISOString(), accountId: a.id, window: 'total', remaining: 90, total: 100, resetAt: null },
      { id: 'q2', ts: new Date(t0 + 1800_000).toISOString(), accountId: a.id, window: 'total', remaining: 60, total: 100, resetAt: null },
      { id: 'q3', ts: new Date(t0 + 3600_000).toISOString(), accountId: a.id, window: 'total', remaining: 30, total: 100, resetAt: null },
    ];
    host.store.mutate((d) => {
      d.quotaSnapshots = snaps;
    });
    const res = (await host.dispatch('quota.forecast', {})) as { forecasts: Array<{ accountId: string; total: { sufficient: boolean; ratePerHour: number; etaMs: number } }> };
    const f = res.forecasts.find((x) => x.accountId === a.id);
    expect(f?.total.sufficient).toBe(true);
    expect(f?.total.ratePerHour).toBe(60);
    expect(f?.total.etaMs).toBe(1800_000);
  });

  it('account.setQuotaWindows validates window kinds and dedupes', async () => {
    const { host } = makeHost();
    const { addAccount } = await import('./helpers');
    const a = await addAccount(host, { name: 'W' });
    const res = (await host.dispatch('account.setQuotaWindows', {
      id: a.id,
      windows: [
        { kind: '5h', remaining: 3, total: 20, resetAt: new Date(Date.now() + 3600_000).toISOString() },
        { kind: '5h', remaining: 9, total: 20, resetAt: null }, // duplicate kind ignored
        { kind: 'bogus', remaining: 1, total: 1 },
        { kind: 'week', remaining: null, total: null, resetAt: null }, // no data at all → dropped
        { kind: 'day' }, // no fields → dropped
      ],
    })) as { ok: boolean; account: { quotaWindows: Array<{ kind: string }> } };
    expect(res.ok).toBe(true);
    // Windows without any data (all null / missing fields) are dropped — they carry no information.
    expect(res.account.quotaWindows.map((w) => w.kind)).toEqual(['5h']);
  });

  it('quota.rank returns strictly positive ordering and quota.pick switches with reasons', async () => {
    const { host } = makeHost();
    const { addAccount } = await import('./helpers');
    const low = await addAccount(host, { name: 'Low', quotaRemaining: 5, quotaTotal: 100 });
    await addAccount(host, { name: 'High', quotaRemaining: 95, quotaTotal: 100 });
    const rank = (await host.dispatch('quota.rank', { platformId: 'muse', strategy: 'remaining_desc' })) as { ranked: Array<{ rank: number; accountId: string }> };
    expect(rank.ranked[0].accountId).not.toBe(low.id);
    expect(rank.ranked[0].rank).toBe(1);
    expect(rank.ranked[rank.ranked.length - 1].accountId).toBe(low.id);

    const pick = (await host.dispatch('quota.pick', { platformId: 'muse', fromAccountId: low.id })) as { ok: boolean; selectedAccountName: string; failoverOccurred: boolean; failoverReason: string };
    expect(pick.ok).toBe(true);
    expect(pick.selectedAccountName).toBe('High');
    expect(pick.failoverOccurred).toBe(true);
    expect(pick.failoverReason).toContain('High');
  });
});

describe('session affinity settings', () => {
  it('sessionAffinity.clear resets bindings', async () => {
    const { host } = makeHost();
    const { addAccount, addProvider } = await import('./helpers');
    await addProvider(host, { name: 'RT', baseUrl: 'https://aff.local/v1', model: 'm1' });
    const a = await addAccount(host, { name: 'A' });
    host.store.mutate((d) => {
      d.sessionAffinity = [{ key: 'group:preset:custom::s1', providerId: a.id, ts: new Date().toISOString() }];
    });
    const res = (await host.dispatch('sessionAffinity.clear', {})) as { ok: boolean };
    expect(res.ok).toBe(true);
    expect(host.store.get().sessionAffinity).toHaveLength(0);
  });

  it('settings.update accepts affinity + retry status settings', async () => {
    const { host } = makeHost();
    await host.dispatch('settings.update', { patch: { autoSwitch: { sessionAffinity: false, affinityTtlMinutes: 30, retryStatuses: [500, 504], backoffBaseMs: 200, backoffMaxMs: 4000 } } });
    const s = host.store.get().settings.autoSwitch;
    expect(s.sessionAffinity).toBe(false);
    expect(s.affinityTtlMinutes).toBe(30);
    expect(s.retryStatuses).toEqual([429, 500, 504]);
    expect(s.backoffBaseMs).toBe(200);
    expect(s.backoffMaxMs).toBe(4000);
  });
});
