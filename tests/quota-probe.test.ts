import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { evaluateJsonProbe, extractJsonPath, parseResetAtValue, runQuotaProbe, probeAdapters, resolveQuotaAdapter } from '../src/core/quota-probe';
import type { Account, ApiProvider } from '../src/core/types';
import { addAccount, addProvider, cleanupHosts, createMockFetch, jsonRes, makeHost } from './helpers';

const NOW = new Date('2026-12-30T08:00:00.000Z');

function account(partial: Partial<Account> = {}): Account {
  return {
    id: 'acc_1',
    name: 'A',
    platformId: 'muse',
    url: 'https://muse.ai',
    group: '',
    tags: [],
    proxy: '',
    quotaRemaining: 50,
    quotaTotal: 100,
    quotaUnit: '次',
    quotaResetAt: null,
    note: '',
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...partial,
  };
}

let server: http.Server;
let base = '';
let mode: 'ok' | 'fail' | 'badjson' | 'slow' = 'ok';

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/quota') {
      if (mode === 'fail') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'boom' }));
        return;
      }
      if (mode === 'badjson') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('not json');
        return;
      }
      if (mode === 'slow') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{}');
        }, 600);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: {
            remaining: 42,
            remainingCents: 4200,
            total: 100,
            reset_at: '2027-01-01T00:00:00.000Z',
            reset_unix: 1798761600,
            nested: [{ value: 7 }],
          },
        }),
      );
      return;
    }
    res.writeHead(404);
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
  mode = 'ok';
  await cleanupHosts();
});

describe('extractJsonPath / evaluateJsonProbe', () => {
  const sample = { data: { balance: '12.5', list: [{ remaining: 3 }], 'a.b': 9 }, ok: true };

  it('extracts dot, bracket index, quoted keys and $ prefix paths', () => {
    expect(extractJsonPath(sample, 'data.balance')).toBe('12.5');
    expect(extractJsonPath(sample, '$.data.list[0].remaining')).toBe(3);
    expect(extractJsonPath(sample, 'data["a.b"]')).toBe(9);
    expect(extractJsonPath(sample, 'data.missing.value')).toBeUndefined();
    expect(extractJsonPath(sample, 'data.list[5].remaining')).toBeUndefined();
    expect(extractJsonPath(sample, '$')).toBe(sample);
    expect(extractJsonPath(sample, '')).toBeUndefined();
  });

  it('evaluates a probe rule with scale, total and reset formats; never invents numbers', () => {
    const ev = evaluateJsonProbe(
      { remainingPath: 'data.remainingCents', totalPath: 'data.total', scale: 0.01, resetAtPath: 'data.reset_at', unit: '次' },
      { data: { remainingCents: 4200, total: 100, reset_at: '2027-01-01T00:00:00.000Z' } },
    );
    expect(ev).toMatchObject({ ok: true, remaining: 42, total: 1, resetAt: '2027-01-01T00:00:00.000Z', unit: '次' });

    expect(evaluateJsonProbe({ remainingPath: 'data.nope' }, { data: {} })).toMatchObject({ ok: false });
    expect(evaluateJsonProbe({}, {})).toMatchObject({ ok: false });
    expect(evaluateJsonProbe({ remainingPath: 'data.text' }, { data: { text: 'abc' } }).ok).toBe(false);

    expect(parseResetAtValue(1798761600, 'unix')).toBe(new Date(1798761600 * 1000).toISOString());
    expect(parseResetAtValue(1798761600000, 'unix_ms')).toBe(new Date(1798761600000).toISOString());
    expect(parseResetAtValue('bad-date', 'iso')).toBeNull();
    expect(parseResetAtValue(null)).toBeNull();
  });
});

describe('runQuotaProbe (read-only, honest)', () => {
  it('reports manual mode without touching quota', async () => {
    const out = await runQuotaProbe(account(), { fetchImpl: fetch, now: NOW });
    expect(out.status).toBe('manual');
    expect(out.ok).toBe(false);
    expect(out.remaining).toBeUndefined();
  });

  it('keeps Muse/Hark/ChatGPT native adapters unsupported with a clear reason and no refresh fn', () => {
    const adapters = probeAdapters();
    for (const id of ['probe-muse', 'probe-hark', 'probe-chatgpt']) {
      const a = adapters.find((x) => x.id === id);
      expect(a?.supported).toBe(false);
      expect(a?.refresh).toBeUndefined();
      expect(a?.description).toContain('不伪造');
    }
  });

  it('returns unsupported when an account explicitly selects a native probe', async () => {
    const out = await runQuotaProbe(account({ quotaProbe: { adapterId: 'probe-hark' } }), { fetchImpl: fetch, now: NOW });
    expect(out).toMatchObject({ ok: false, status: 'unsupported', supported: false, adapterId: 'probe-hark' });
    expect(out.message).toContain('未找到');
  });

  it('runs a custom HTTP/JSON probe against a local endpoint (success, HTTP error, bad JSON, timeout)', async () => {
    const acc = account({ quotaProbe: { adapterId: 'http-json', url: `${base}/quota`, remainingPath: 'data.remaining', totalPath: 'data.total', resetAtPath: 'data.reset_at' } });
    expect(resolveQuotaAdapter(acc).adapter.id).toBe('http-json');
    const ok = await runQuotaProbe(acc, { fetchImpl: fetch, now: NOW });
    expect(ok).toMatchObject({ ok: true, status: 'updated', remaining: 42, total: 100, resetAt: '2027-01-01T00:00:00.000Z' });

    mode = 'fail';
    const fail = await runQuotaProbe(acc, { fetchImpl: fetch, now: NOW });
    expect(fail.status).toBe('error');
    expect(fail.ok).toBe(false);
    expect(fail.remaining).toBeUndefined();
    expect(fail.error).toContain('500');

    mode = 'badjson';
    expect((await runQuotaProbe(acc, { fetchImpl: fetch, now: NOW })).status).toBe('error');

    mode = 'slow';
    const timeout = await runQuotaProbe(acc, { fetchImpl: fetch, now: NOW, timeoutMs: 80 });
    expect(timeout.status).toBe('error');
    expect(timeout.message).toContain('超时');
  });

  it('fails clearly when remainingPath is missing from the response or URL missing', async () => {
    const missingPath = await runQuotaProbe(account({ quotaProbe: { adapterId: 'http-json', url: `${base}/quota`, remainingPath: 'data.missing' } }), { fetchImpl: fetch, now: NOW });
    expect(missingPath.status).toBe('error');
    expect(missingPath.message).toContain('data.missing');
    const noUrl = await runQuotaProbe(account({ quotaProbe: { adapterId: 'http-json' } }), { fetchImpl: fetch, now: NOW });
    expect(noUrl.status).toBe('error');
  });

  it('reuses official balance API for a linked provider (provider-balance)', async () => {
    const m = createMockFetch();
    m.addRoute('https://api.deepseek.com/user/balance', () =>
      jsonRes({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '12.34', granted_balance: '2', topped_up_balance: '10' }] }),
    );
    const provider: ApiProvider = {
      id: 'pr_ds',
      name: 'DeepSeek',
      presetId: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: 'sk-ds',
      model: 'deepseek-chat',
      createdAt: NOW.toISOString(),
      updatedAt: NOW.toISOString(),
    };
    const acc = account({ platformId: 'deepseek', quotaProbe: { adapterId: 'provider-balance', providerId: 'pr_ds' } });
    const ok = await runQuotaProbe(acc, { fetchImpl: m.fetchImpl, providers: [provider], now: NOW });
    expect(ok).toMatchObject({ ok: true, status: 'updated', remaining: 12.34, unit: 'CNY' });
    const notLinked = await runQuotaProbe(account({ quotaProbe: { adapterId: 'provider-balance' } }), { fetchImpl: m.fetchImpl, providers: [provider], now: NOW });
    expect(notLinked.status).toBe('error');
    const wrongProvider = await runQuotaProbe(account({ quotaProbe: { adapterId: 'provider-balance', providerId: 'pr_ds' } }), {
      fetchImpl: m.fetchImpl,
      providers: [{ ...provider, baseUrl: 'https://api.unknown.example/v1' }],
      now: NOW,
    });
    expect(wrongProvider).toMatchObject({ ok: false, status: 'unsupported', supported: false });
  });
});

describe('host quota.refresh / quota.refreshAll', () => {
  it('updates quota + timestamps on success, records errors without overwriting on failure, and supports manual/unsupported honestly', async () => {
    const { host } = makeHost();
    const good = await addAccount(host, {
      name: 'Probe ok',
      quotaRemaining: 10,
      quotaTotal: 100,
      quotaProbe: { adapterId: 'http-json', url: `${base}/quota`, remainingPath: 'data.remaining', totalPath: 'data.total', resetAtPath: 'data.reset_at' },
    });
    const manual = await addAccount(host, { name: 'Manual' });
    const native = await addAccount(host, { name: 'Native', quotaProbe: { adapterId: 'probe-muse' } });

    const r1 = (await host.dispatch('quota.refresh', { accountId: good.id })) as any;
    expect(r1).toMatchObject({ ok: true, status: 'updated', adapterId: 'http-json' });
    expect(r1.account.quotaRemaining).toBe(42);
    expect(r1.account.quotaTotal).toBe(100);
    expect(r1.account.quotaCheckedAt).toBeTruthy();
    expect(r1.account.quotaProbeError).toBeNull();

    const rm = (await host.dispatch('quota.refresh', { accountId: manual.id })) as any;
    expect(rm).toMatchObject({ ok: false, status: 'manual' });
    expect(rm.account.quotaRemaining).toBeNull();

    const rn = (await host.dispatch('quota.refresh', { accountId: native.id })) as any;
    expect(rn).toMatchObject({ ok: false, status: 'unsupported', supported: false });
    expect(rn.account.quotaProbeAdapter).toBe('probe-muse');

    // failure: record error + timestamp, keep previous quota
    mode = 'fail';
    const r2 = (await host.dispatch('quota.refresh', { accountId: good.id })) as any;
    expect(r2.ok).toBe(false);
    expect(r2.account.quotaRemaining).toBe(42);
    expect(r2.account.quotaProbeError).toContain('500');
    expect(r2.account.quotaCheckedAt).toBeTruthy();

    mode = 'ok';
    const all = (await host.dispatch('quota.refreshAll', {})) as any;
    expect(all.total).toBe(3);
    expect(all.updated).toBe(1);
    expect(all.manual).toBe(1);
    expect(all.unsupported).toBe(1);
    expect(all.failed).toBe(0);
    expect(host.store.get().settings.lastQuotaRefreshAt).toBeTruthy();

    // auto-refresh setting is validated/clamped
    await host.dispatch('settings.update', { patch: { quotaAutoRefreshMinutes: 9999 } });
    expect(host.store.get().settings.quotaAutoRefreshMinutes).toBe(1440);
    await host.dispatch('settings.update', { patch: { quotaAutoRefreshMinutes: 0 } });
    expect(host.store.get().settings.quotaAutoRefreshMinutes).toBe(0);
  });
});
