import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildAuthHeader, detectConflict, normalizeWebdavBase, resolveRemoteUrl, safeFileName, syncPull, syncPush, webdavStat } from '../src/core/sync';
import { createDefaultData, defaultSyncSettings } from '../src/core/store';
import { addAccount, cleanupHosts, makeHost } from './helpers';

let server: http.Server;
let base = '';
let remote: { content: string | null; etag: string | null; modified: string | null } = { content: null, etag: null, modified: null };
let version = 0;
let requests: Array<{ method: string; auth?: string; ifMatch?: string }> = [];
let forceAuthFail = false;

const EXPECTED_BASIC = 'Basic ' + Buffer.from('alice:app-password').toString('base64');
const EXPECTED_BEARER = 'Bearer dav-token-123';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    requests.push({ method: req.method || '', auth: req.headers.authorization, ifMatch: req.headers['if-match'] as string | undefined });
    const auth = req.headers.authorization || '';
    if (forceAuthFail || (auth !== EXPECTED_BASIC && auth !== EXPECTED_BEARER)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="dav"' });
      res.end('unauthorized');
      return;
    }
    if (!req.url?.startsWith('/dav/')) {
      res.writeHead(404);
      res.end();
      return;
    }
    const headers = () => {
      const h: Record<string, string> = {};
      if (remote.etag) h.ETag = remote.etag;
      if (remote.modified) h['Last-Modified'] = remote.modified;
      return h;
    };
    if (req.method === 'HEAD') {
      if (remote.content === null) {
        res.writeHead(404);
        res.end();
      } else {
        res.writeHead(200, headers());
        res.end();
      }
      return;
    }
    if (req.method === 'GET') {
      if (remote.content === null) {
        res.writeHead(404);
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json', ...headers() });
        res.end(remote.content);
      }
      return;
    }
    if (req.method === 'PUT') {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const ifMatch = req.headers['if-match'] as string | undefined;
        if (ifMatch && remote.etag && ifMatch !== remote.etag) {
          res.writeHead(412);
          res.end('precondition failed');
          return;
        }
        remote.content = Buffer.concat(chunks).toString('utf8');
        version++;
        remote.etag = `"etag-${version}"`;
        remote.modified = new Date(Date.UTC(2026, 11, 30, 0, 0, version)).toUTCString();
        res.writeHead(201, headers());
        res.end();
      });
      return;
    }
    res.writeHead(405);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

afterEach(async () => {
  remote = { content: null, etag: null, modified: null };
  version = 0;
  requests = [];
  forceAuthFail = false;
  await cleanupHosts();
});

function syncSettings(partial: Record<string, unknown> = {}) {
  return {
    ...defaultSyncSettings(),
    webdavUrl: `${base}/dav/`,
    username: 'alice',
    password: 'app-password',
    authMode: 'basic' as const,
    passphrase: 'sync-pass-1234',
    ...partial,
  };
}

describe('WebDAV client helpers', () => {
  it('builds auth headers, normalizes URLs and sanitizes file names', () => {
    expect(buildAuthHeader({ authMode: 'basic', username: 'a', password: 'b' })).toBe('Basic ' + Buffer.from('a:b').toString('base64'));
    expect(buildAuthHeader({ authMode: 'bearer', username: '', password: 'tok' })).toBe('Bearer tok');
    expect(buildAuthHeader({ authMode: 'basic', username: '', password: '' })).toBeNull();
    expect(normalizeWebdavBase('https://dav.example.com/agentdeck')).toBe('https://dav.example.com/agentdeck/');
    expect(normalizeWebdavBase('https://dav.example.com/agentdeck/')).toBe('https://dav.example.com/agentdeck/');
    expect(safeFileName('my ../weird name.json')).toBe('my_.._weird_name.json');
    expect(safeFileName('')).toBe('agentdeck-sync.agentdeck.json');
    expect(resolveRemoteUrl({ webdavUrl: 'https://dav.example.com/x', fileName: 'a b.json' })).toBe('https://dav.example.com/x/a_b.json');
  });

  it('detectConflict compares ETag / Last-Modified against the last synced values', () => {
    const s = defaultSyncSettings();
    expect(detectConflict(s, { etag: '"1"', lastModified: 'x' })).toBe(false);
    expect(detectConflict({ ...s, lastEtag: '"1"' }, { etag: '"1"', lastModified: 'x' })).toBe(false);
    expect(detectConflict({ ...s, lastEtag: '"1"' }, { etag: '"2"', lastModified: 'x' })).toBe(true);
    expect(detectConflict({ ...s, lastRemoteModifiedAt: 'Mon' }, { etag: null, lastModified: 'Tue' })).toBe(true);
  });

  it('push/pull over a local WebDAV mock: E2E encryption, ETag conflict detection, merge & overwrite', async () => {
    const settings = syncSettings();
    const data = createDefaultData();
    data.accounts.push({ id: 'acc_r', name: 'Remote Muse', platformId: 'muse', url: 'https://muse.ai', group: '', tags: [], proxy: '', quotaRemaining: 5, quotaTotal: 10, quotaUnit: '次', quotaResetAt: null, note: '', createdAt: '', updatedAt: '' });
    data.providers.push({ id: 'pr_r', name: 'OpenAI', presetId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-sync-secret-123456', model: 'gpt-4o', createdAt: '', updatedAt: '' });
    data.notes.push({ id: 'n_r', title: '远程笔记', content: 'remote content', createdAt: '', updatedAt: '' });

    // no file yet → stat says not exists; pull fails honestly
    expect(await webdavStat(settings, { authMode: 'basic', username: 'alice', password: 'app-password' }, { fetchImpl: fetch })).toMatchObject({ ok: true, exists: false, status: 404 });
    const emptyPull = await syncPull(createDefaultData(), settings, { mode: 'merge' });
    expect(emptyPull.ok).toBe(false);
    expect(emptyPull.message).toContain('云端还没有同步文件');

    const push1 = await syncPush(data, settings);
    expect(push1.ok).toBe(true);
    expect(push1.etag).toBe('"etag-1"');
    expect(push1.bytes).toBeGreaterThan(100);
    expect(remote.content).not.toContain('sk-sync-secret-123456');
    expect(remote.content).not.toContain('Remote Muse');
    expect(remote.content).toContain('agentdeck-encrypted-v1');
    expect(remote.content).toContain('aes-256-gcm');
    expect(requests.some((r) => r.method === 'HEAD' && r.auth === EXPECTED_BASIC)).toBe(true);
    expect(requests.some((r) => r.method === 'PUT')).toBe(true);

    // another device updates the remote file → conflict on push
    version++;
    remote.etag = '"etag-other-device"';
    const conflictPush = await syncPush(data, { ...settings, lastEtag: '"etag-1"' });
    expect(conflictPush).toMatchObject({ ok: false, conflict: true });
    expect(conflictPush.message).toContain('已被其他设备更新');

    // explicit overwrite policy pushes with If-Match = current remote ETag → succeeds and advances ETag
    const forcedPush = await syncPush(data, { ...settings, lastEtag: '"etag-1"' }, { conflictPolicy: 'overwrite' });
    expect(forcedPush.ok).toBe(true);
    expect(forcedPush.etag).toBe(remote.etag);
    expect(remote.etag).not.toBe('"etag-other-device"');

    // pull from remote into a fresh local data (merge): remote content decrypts and merges accounts/notes
    const fresh = createDefaultData();
    fresh.accounts.push({ id: 'acc_l', name: 'Local Hark', platformId: 'hark', url: 'https://app.hark.com', group: '', tags: [], proxy: '', quotaRemaining: null, quotaTotal: null, quotaUnit: '次', quotaResetAt: null, note: '', createdAt: '', updatedAt: '' });
    const pullMerge = await syncPull(fresh, settings, { mode: 'merge' });
    expect(pullMerge.ok).toBe(true);
    expect(pullMerge.mode).toBe('merge');
    expect(pullMerge.data!.accounts.map((a) => a.id).sort()).toEqual(['acc_l', 'acc_r']);
    expect(pullMerge.data!.notes.find((n) => n.id === 'n_r')?.title).toBe('远程笔记');
    expect(pullMerge.data!.providers[0].apiKey).toBe('sk-sync-secret-123456');
    expect(pullMerge.etag).toBe(remote.etag);

    // pull overwrite replaces local collection
    const pullOver = await syncPull(fresh, settings, { mode: 'overwrite' });
    expect(pullOver.ok).toBe(true);
    expect(pullOver.data!.accounts.map((a) => a.id)).toEqual(['acc_r']);

    // conflict on pull when local etag differs and policy is abort
    const stale = await syncPull(fresh, { ...settings, lastEtag: '"old-etag"' }, { mode: 'merge' });
    expect(stale).toMatchObject({ ok: false, conflict: true });

    // wrong passphrase → clear error
    const wrongPass = await syncPull(fresh, { ...settings, passphrase: 'wrong-pass' }, { mode: 'merge', conflictPolicy: 'overwrite' });
    expect(wrongPass.ok).toBe(false);
    expect(wrongPass.message).toMatch(/解密|口令/);

    // plain (non-encrypted) remote file is refused (E2E sync requires encrypted backups)
    remote.content = JSON.stringify({ format: 'agentdeck-backup', schemaVersion: 1, data: { accounts: [], providers: [], templates: [], notes: [] } });
    remote.etag = '"etag-plain"';
    const plainPull = await syncPull(fresh, settings, { mode: 'merge', conflictPolicy: 'overwrite' });
    expect(plainPull.ok).toBe(false);
    expect(plainPull.message).toContain('不是加密格式');
  }, 15000);
});

describe('host: sync settings, connection test, push, pull and auto-sync', () => {
  it('validates settings and runs the full host flow against the local WebDAV mock', async () => {
    const { host } = makeHost(); // default real fetch → talks to the local mock server
    await expect(host.dispatch('sync.update', { patch: { webdavUrl: 'ftp://bad' } })).rejects.toThrow(/http/);
    await expect(host.dispatch('sync.update', { patch: { passphrase: 'abc' } })).rejects.toThrow(/4 位/);

    await host.dispatch('sync.update', {
      patch: { webdavUrl: `${base}/dav/`, username: 'alice', password: 'app-password', authMode: 'basic', fileName: 'agentdeck-sync.agentdeck.json', passphrase: 'sync-pass-1234', autoSyncMinutes: 99999 },
    });
    expect(host.store.get().settings.sync.autoSyncMinutes).toBe(1440);
    await host.dispatch('sync.update', { patch: { autoSyncMinutes: 0 } });

    const test1 = (await host.dispatch('sync.test', {})) as any;
    expect(test1).toMatchObject({ ok: true, exists: false });

    await addAccount(host, { name: '云同步账号' });
    const push = (await host.dispatch('sync.push', {})) as any;
    expect(push.ok).toBe(true);
    expect(host.store.get().settings.sync.lastEtag).toBe(remote.etag);
    expect(host.store.get().settings.sync.lastSyncStatus).toContain('push ok');
    expect(remote.content).not.toContain('云同步账号');

    const test2 = (await host.dispatch('sync.test', {})) as any;
    expect(test2).toMatchObject({ ok: true, exists: true });

    // second device: push from another host (same remote), then this host's push conflicts
    const { host: hostB } = makeHost();
    await hostB.dispatch('sync.update', { patch: { webdavUrl: `${base}/dav/`, username: 'alice', password: 'app-password', authMode: 'basic', passphrase: 'sync-pass-1234' } });
    await addAccount(hostB, { name: '来自设备B' });
    const pushB = (await hostB.dispatch('sync.push', {})) as any;
    expect(pushB.ok).toBe(true);

    const conflict = (await host.dispatch('sync.push', {})) as any;
    expect(conflict).toMatchObject({ ok: false, conflict: true });

    // pull merge picks up B's account without losing local one
    const pulled = (await host.dispatch('sync.pull', { mode: 'merge', conflictPolicy: 'overwrite' })) as any;
    expect(pulled.ok).toBe(true);
    expect(host.store.get().accounts.map((a) => a.name).sort()).toEqual(['云同步账号', '来自设备B']);
    expect(host.store.get().settings.sync.lastEtag).toBe(remote.etag);

    // auto sync: pull + push
    await addAccount(host, { name: '自动同步前新增' });
    const auto = (await host.dispatch('sync.auto', {})) as any;
    expect(auto.ok).toBe(true);
    expect(auto.pulled).toBe(true);
    expect(host.store.get().settings.sync.lastSyncStatus).toContain('auto sync ok');

    // auth failure surfaces a clear error and is recorded in status
    await host.dispatch('sync.update', { patch: { password: 'wrong-password' } });
    const denied = (await host.dispatch('sync.test', {})) as any;
    expect(denied.ok).toBe(false);
    expect(denied.message).toContain('401');
    const deniedPush = (await host.dispatch('sync.push', { conflictPolicy: 'overwrite' })) as any;
    expect(deniedPush.ok).toBe(false);
    expect(host.store.get().settings.sync.lastSyncStatus).toContain('failed');
  }, 20000);
});
