import { describe, expect, it } from 'vitest';
import type { Account, QuotaSnapshot, RoutingLogEntry } from '../src/core/types';
import {
  INSUFFICIENT_FORECAST_MESSAGE,
  affinityKey,
  buildRoutingTopology,
  classifyFailure,
  computeBackoffMs,
  forecastAccounts,
  forecastDrain,
  getAffinityId,
  makeRoutingLogEntry,
  normalizeRetryStatuses,
  pickAccountRoute,
  rankAccountsByQuota,
  runRoute,
  setAffinityId,
} from '../src/core/router';
import type { FailoverCandidate } from '../src/core/failover';
import { evaluateAccountWindows } from '../src/core/router';

const NOW = new Date('2026-12-30T08:00:00.000Z');

function cand(partial: Partial<FailoverCandidate> & { id: string; name: string }): FailoverCandidate {
  return { group: '', kindKey: 'x', ready: true, disabled: false, cooldownUntil: null, order: 0, quotaPercent: null, resetAtMs: null, ...partial };
}

function acc(partial: Partial<Account> & { id: string; name: string }): Account {
  return {
    platformId: 'muse',
    url: 'https://muse.ai',
    group: '',
    tags: [],
    proxy: '',
    quotaRemaining: null,
    quotaTotal: null,
    quotaUnit: '次',
    quotaResetAt: null,
    note: '',
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...partial,
  };
}

describe('failure classification (429 / 502-504 retry, 401/403 hard stop)', () => {
  it('classifies statuses correctly', () => {
    expect(classifyFailure({ status: 429 })).toBe('rate_limit');
    expect(classifyFailure({ status: 402 })).toBe('rate_limit');
    expect(classifyFailure({ status: 502 })).toBe('transient');
    expect(classifyFailure({ status: 503 })).toBe('transient');
    expect(classifyFailure({ status: 504 })).toBe('transient');
    expect(classifyFailure({ status: 401 })).toBe('auth');
    expect(classifyFailure({ status: 403 })).toBe('auth');
    expect(classifyFailure({ status: 500, message: 'boom' })).toBe('fatal');
    expect(classifyFailure({ name: 'AbortError' })).toBe('abort');
    expect(classifyFailure({ message: '网络请求失败', code: 'NETWORK' })).toBe('transient');
    expect(classifyFailure({ message: 'insufficient_quota: you are out of credits' })).toBe('rate_limit');
    expect(classifyFailure({ message: 'You exceeded your current quota' })).toBe('rate_limit');
  });

  it('never classifies 401/403 as retryable even when the message looks like a quota error', () => {
    expect(classifyFailure({ status: 401, message: 'insufficient quota' })).toBe('auth');
  });

  it('supports custom retry status lists (429 always included)', () => {
    expect(normalizeRetryStatuses([500, 599, '418'])).toEqual([418, 429, 500, 599]);
    expect(normalizeRetryStatuses(undefined)).toEqual([429, 502, 503, 504]);
    expect(normalizeRetryStatuses([200, 1, 999])).toEqual([429]);
  });

  it('computes exponential backoff with a cap', () => {
    expect(computeBackoffMs(1, 500, 8000)).toBe(500);
    expect(computeBackoffMs(2, 500, 8000)).toBe(1000);
    expect(computeBackoffMs(3, 500, 8000)).toBe(2000);
    expect(computeBackoffMs(10, 500, 8000)).toBe(8000);
    expect(computeBackoffMs(1, 0, 0)).toBe(0);
  });
});

describe('session affinity', () => {
  it('binds, resolves within TTL, and expires after TTL', () => {
    const key = affinityKey('group:pool', 'session-1');
    expect(key).toBe('group:pool::session-1');
    let entries = setAffinityId([], key, 'pr_a', NOW);
    expect(getAffinityId(entries, key, 120, new Date(NOW.getTime() + 60 * 60_000))).toBe('pr_a');
    expect(getAffinityId(entries, key, 120, new Date(NOW.getTime() + 121 * 60_000))).toBeNull();
    // rebind overwrites
    entries = setAffinityId(entries, key, 'pr_b', NOW);
    expect(entries).toHaveLength(1);
    expect(entries[0].providerId).toBe('pr_b');
    // pruning removes expired
    const pruned = setAffinityId(entries, key, 'pr_b', new Date(NOW.getTime() - 3 * 3600_000));
    expect(pruned.filter((e) => e.key === key)).toHaveLength(1);
  });
});

describe('runRoute: retry + failover + auth guard + affinity', () => {
  const instantSleep = async () => undefined;

  it('fails over on 502/503/504 with switch records and reasons', async () => {
    const pool = [cand({ id: 'a', name: 'A', order: 0 }), cand({ id: 'b', name: 'B', order: 1 })];
    const switches: string[] = [];
    let hits = 0;
    const outcome = await runRoute({
      pool,
      startId: 'a',
      requestedId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 3,
      cooldownMs: 60_000,
      now: () => NOW,
      sleep: instantSleep,
      attempt: async (c) => {
        hits++;
        if (c.id === 'a') {
          const err = new Error('bad gateway');
          (err as { status?: number }).status = 502;
          throw err;
        }
        return `ok:${c.id}`;
      },
      onSwitch: ({ from, to }) => {
        switches.push(`${from.id}->${to.id}`);
      },
    });
    expect(hits).toBe(2);
    expect(outcome.used.id).toBe('b');
    expect(outcome.failoverOccurred).toBe(true);
    expect(outcome.failoverReason).toContain('bad gateway');
    expect(outcome.retries).toBe(1);
    expect(outcome.attempts).toHaveLength(2);
    expect(outcome.attempts[0].failure).toBe('transient');
    expect(switches).toEqual(['a->b']);
  });

  it('retries the SAME endpoint with backoff when no backup exists and the failure is transient', async () => {
    let hits = 0;
    const outcome = await runRoute({
      pool: [cand({ id: 'a', name: 'A' })],
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 2,
      cooldownMs: 60_000,
      now: () => NOW,
      sleep: instantSleep,
      attempt: async () => {
        hits++;
        if (hits < 3) {
          const err = new Error('service unavailable');
          (err as { status?: number }).status = 503;
          throw err;
        }
        return 'ok';
      },
    });
    expect(hits).toBe(3);
    expect(outcome.retries).toBe(2);
    expect(outcome.switches).toHaveLength(0);
    expect(outcome.totalWaitMs).toBe(computeBackoffMs(1, 500, 8000) + computeBackoffMs(2, 500, 8000));
  });

  it('stops immediately on 401/403 and does NOT switch', async () => {
    let hitsB = 0;
    await expect(
      runRoute({
        pool: [cand({ id: 'a', name: 'A' }), cand({ id: 'b', name: 'B' })],
        startId: 'a',
        strategy: 'remaining_desc',
        maxRetries: 3,
        cooldownMs: 60_000,
        now: () => NOW,
        sleep: instantSleep,
        attempt: async (c) => {
          if (c.id === 'b') {
            hitsB++;
            return 'ok';
          }
          const err = new Error('Invalid API key');
          (err as { status?: number }).status = 401;
          throw err;
        },
      }),
    ).rejects.toThrow('Invalid API key');
    expect(hitsB).toBe(0);
  });

  it('does not switch on fatal errors and aborts on AbortError', async () => {
    await expect(
      runRoute({
        pool: [cand({ id: 'a', name: 'A' }), cand({ id: 'b', name: 'B' })],
        startId: 'a',
        strategy: 'remaining_desc',
        maxRetries: 3,
        cooldownMs: 60_000,
        now: () => NOW,
        sleep: instantSleep,
        attempt: async () => {
          throw new Error('model not found');
        },
      }),
    ).rejects.toThrow('model not found');

    await expect(
      runRoute({
        pool: [cand({ id: 'a', name: 'A' })],
        startId: 'a',
        strategy: 'remaining_desc',
        maxRetries: 3,
        cooldownMs: 60_000,
        now: () => NOW,
        sleep: instantSleep,
        attempt: async () => {
          const err = new Error('已取消');
          err.name = 'AbortError';
          throw err;
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('honors session affinity: sticky to a healthy bound endpoint even when another start was requested', async () => {
    const pool = [cand({ id: 'a', name: 'A' }), cand({ id: 'b', name: 'B' })];
    const outcome = await runRoute({
      pool,
      startId: 'a',
      requestedId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 3,
      cooldownMs: 60_000,
      now: () => NOW,
      sleep: instantSleep,
      attempt: async (c) => c.id,
      affinity: { enabled: true, sessionKey: 's1', boundId: 'b', onBind: () => undefined },
    });
    expect(outcome.used.id).toBe('b');
    expect(outcome.sticky).toBe(true);
    expect(outcome.failoverOccurred).toBe(false);
  });

  it('breaks affinity with a clear reason when the bound endpoint is cooling down', async () => {
    const outcome = await runRoute({
      pool: [cand({ id: 'a', name: 'A' }), cand({ id: 'b', name: 'B', cooldownUntil: new Date(NOW.getTime() + 3600_000).toISOString() })],
      startId: 'a',
      requestedId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 3,
      cooldownMs: 60_000,
      now: () => NOW,
      sleep: instantSleep,
      attempt: async (c) => c.id,
      affinity: { enabled: true, sessionKey: 's1', boundId: 'b' },
    });
    expect(outcome.used.id).toBe('a');
    expect(outcome.sticky).toBe(false);
    expect(outcome.affinityBrokenReason).toContain('冷却中');
    expect(outcome.failoverOccurred).toBe(true);
  });

  it('stops after maxRetries and throws AllEndpointsExhaustedError', async () => {
    let hits = 0;
    await expect(
      runRoute({
        pool: [cand({ id: 'a', name: 'A' }), cand({ id: 'b', name: 'B' })],
        startId: 'a',
        strategy: 'remaining_desc',
        maxRetries: 1,
        cooldownMs: 60_000,
        now: () => NOW,
        sleep: instantSleep,
        attempt: async () => {
          hits++;
          const err = new Error('rate limit');
          (err as { status?: number }).status = 429;
          throw err;
        },
      }),
    ).rejects.toThrow('全部端点');
    expect(hits).toBe(2); // 1 initial + 1 switch (maxRetries=1)
  });
});

describe('strict positive quota ranking (never reversed)', () => {
  it('remaining_desc always puts HIGHER remaining percent first', () => {
    const accounts = [
      acc({ id: 'low', name: '低', quotaRemaining: 5, quotaTotal: 100 }),
      acc({ id: 'high', name: '高', quotaRemaining: 95, quotaTotal: 100 }),
      acc({ id: 'mid', name: '中', quotaRemaining: 50, quotaTotal: 100 }),
    ];
    const ranked = rankAccountsByQuota(accounts, { platformId: 'muse', strategy: 'remaining_desc', now: NOW });
    expect(ranked.map((r) => r.accountId)).toEqual(['high', 'mid', 'low']);
    expect(ranked[0].rank).toBe(1);
    expect(ranked[2].rank).toBe(3);
  });

  it('soonest_reset prefers the soonest 5h/day/week window and unknown-reset accounts last', () => {
    const accounts = [
      acc({
        id: 'far',
        name: '远',
        quotaRemaining: 90,
        quotaTotal: 100,
        quotaWindows: [{ kind: '5h', remaining: 90, total: 100, resetAt: new Date(NOW.getTime() + 5 * 3600_000).toISOString() }],
      }),
      acc({
        id: 'near',
        name: '近',
        quotaRemaining: 8,
        quotaTotal: 100,
        quotaWindows: [{ kind: '5h', remaining: 8, total: 100, resetAt: new Date(NOW.getTime() + 10 * 60_000).toISOString() }],
      }),
      acc({ id: 'noreset', name: '未知', quotaRemaining: 99, quotaTotal: 100, quotaResetAt: null }),
    ];
    const ranked = rankAccountsByQuota(accounts, { platformId: 'muse', strategy: 'soonest_reset', now: NOW });
    expect(ranked[0].accountId).toBe('near');
    expect(ranked[1].accountId).toBe('far');
    expect(ranked[2].accountId).toBe('noreset');
  });

  it('unusable accounts never rank above usable ones; exhausted stays last', () => {
    const accounts = [
      acc({ id: 'empty', name: '空', quotaRemaining: 0, quotaTotal: 100 }),
      acc({ id: 'disabled', name: '停', disabled: true, quotaRemaining: 100, quotaTotal: 100 }),
      acc({ id: 'ok', name: '可用', quotaRemaining: 10, quotaTotal: 100 }),
    ];
    const ranked = rankAccountsByQuota(accounts, { platformId: 'muse', strategy: 'remaining_desc', now: NOW });
    expect(ranked.find((r) => r.accountId === 'ok')?.rank).toBe(1);
    expect(ranked.find((r) => r.accountId === 'disabled')?.usable).toBe(false);
    expect(ranked.find((r) => r.accountId === 'empty')?.usable).toBe(false);
    expect(ranked[0].accountId).toBe('ok');
  });

  it('keeps a healthy affinity account first; breaks with an explicit reason when unusable', () => {
    const accounts = [
      acc({ id: 'a', name: 'A', quotaRemaining: 90, quotaTotal: 100 }),
      acc({ id: 'b', name: 'B', quotaRemaining: 20, quotaTotal: 100 }),
      acc({ id: 'cool', name: '冷', quotaRemaining: 99, quotaTotal: 100, cooldownUntil: new Date(NOW.getTime() + 3600_000).toISOString() }),
    ];
    const sticky = pickAccountRoute(accounts, { platformId: 'muse', strategy: 'remaining_desc', now: NOW, affinityAccountId: 'b' });
    expect(sticky.selected?.accountId).toBe('b');
    expect(sticky.sticky).toBe(true);
    expect(sticky.failoverOccurred).toBe(false);
    const broken = pickAccountRoute(accounts, { platformId: 'muse', strategy: 'remaining_desc', now: NOW, affinityAccountId: 'cool' });
    expect(broken.selected?.accountId).toBe('a');
    expect(broken.failoverOccurred).toBe(true);
    expect(broken.failoverReason).toContain('切号');
  });

  it('pickAccountRoute reports switch reason when the requested account is unusable', () => {
    const accounts = [
      acc({ id: 'a', name: 'A', quotaRemaining: 0, quotaTotal: 100 }),
      acc({ id: 'b', name: 'B', quotaRemaining: 80, quotaTotal: 100 }),
    ];
    const pick = pickAccountRoute(accounts, { platformId: 'muse', strategy: 'remaining_desc', now: NOW, requestedAccountId: 'a' });
    expect(pick.selected?.accountId).toBe('b');
    expect(pick.failoverOccurred).toBe(true);
    expect(pick.failoverReason).toContain('B');
  });
});

describe('multi-window evaluation', () => {
  it('evaluates 5h/day/week windows honestly (unknown stays unknown)', () => {
    const a = acc({
      id: 'x',
      name: 'X',
      quotaWindows: [
        { kind: '5h', remaining: 3, total: 20, resetAt: new Date(NOW.getTime() + 3600_000).toISOString() },
        { kind: 'week', remaining: null, total: null, resetAt: null },
      ],
    });
    const windows = evaluateAccountWindows(a, 20, NOW);
    expect(windows).toHaveLength(2);
    expect(windows[0].state).toBe('low');
    expect(windows[0].percent).toBe(15);
    expect(windows[1].state).toBe('unknown');
  });
});

describe('drain-rate forecast: honest when data is insufficient', () => {
  const snap = (ts: string, remaining: number): QuotaSnapshot => ({ id: `s_${ts}`, ts, accountId: 'a1', window: 'total', remaining, total: 100, resetAt: null });

  it('returns 数据不足，暂不预测 with fewer than 2 samples', () => {
    const f = forecastDrain([snap('2026-12-30T07:00:00Z', 50)], 'a1', { now: NOW });
    expect(f.sufficient).toBe(false);
    expect(f.message).toContain(INSUFFICIENT_FORECAST_MESSAGE);
    expect(f.etaMs).toBeNull();
  });

  it('returns insufficient when the span is too short', () => {
    const f = forecastDrain([snap('2026-12-30T07:55:00Z', 50), snap('2026-12-30T07:56:00Z', 40)], 'a1', { now: NOW });
    expect(f.sufficient).toBe(false);
    expect(f.message).toContain('数据不足');
  });

  it('computes ETA from the drain rate of the current window', () => {
    // 60 units dropped over 1 hour → 60/h; 30 remaining → ~30 min
    const f = forecastDrain([snap('2026-12-30T06:00:00Z', 90), snap('2026-12-30T06:30:00Z', 60), snap('2026-12-30T07:00:00Z', 30)], 'a1', {
      now: NOW,
      minSpanMs: 30 * 60_000,
    });
    expect(f.sufficient).toBe(true);
    expect(f.ratePerHour).toBe(60);
    expect(f.etaMs).toBe(30 * 60_000);
    expect(f.message).toContain('预计');
  });

  it('cuts at the most recent refill (remaining increased) so old windows do not skew the rate', () => {
    const f = forecastDrain([snap('2026-12-30T05:00:00Z', 100), snap('2026-12-30T05:30:00Z', 10), snap('2026-12-30T07:00:00Z', 90), snap('2026-12-30T07:30:00Z', 60)], 'a1', {
      now: NOW,
      minSpanMs: 10 * 60_000,
    });
    expect(f.sufficient).toBe(true);
    expect(f.ratePerHour).toBe(60); // only after the refill
  });

  it('reports no-drain honestly when quota did not decrease', () => {
    const f = forecastDrain([snap('2026-12-30T06:00:00Z', 50), snap('2026-12-30T07:00:00Z', 50)], 'a1', { now: NOW, minSpanMs: 10 * 60_000 });
    expect(f.sufficient).toBe(false);
    expect(f.ratePerHour).toBe(0);
    expect(f.message).toContain('没有下降');
  });

  it('forecastAccounts covers total + per-account windows (insufficient window stays honest)', () => {
    const a = acc({ id: 'a1', name: 'A1', quotaRemaining: 40, quotaTotal: 100, quotaWindows: [{ kind: '5h', remaining: 10, total: 20, resetAt: null }] });
    const list = forecastAccounts([snap('2026-12-30T07:00:00Z', 50), snap('2026-12-30T07:50:00Z', 45)], [a], 20, NOW);
    expect(list).toHaveLength(1);
    // total window has 2 samples over 50 min → sufficient; the 5h window has NO samples → honest insufficient message.
    expect(list[0].total.sufficient).toBe(true);
    expect(list[0].windows[0].window).toBe('5h');
    expect(list[0].windows[0].message).toContain('数据不足，暂不预测');
  });
});

describe('routing topology (live map)', () => {
  it('aggregates nodes and edges without secrets', () => {
    const log: RoutingLogEntry[] = [
      makeRoutingLogEntry({
        id: 'rl1',
        ts: '2026-12-30T08:00:00Z',
        source: 'chat',
        requestId: 'r1',
        sessionKey: null,
        strategy: 'remaining_desc',
        requestedProviderId: 'prA',
        selectedProviderId: 'prB',
        selectedProviderName: 'B 端点',
        selectedModel: 'm',
        selectedAccountId: null,
        selectedAccountName: null,
        sticky: false,
        failoverOccurred: true,
        failoverReason: 'A 触发 429',
        attempts: [],
        retries: 1,
        ms: 800,
        ok: true,
        via: 'cloud',
        sideThreadId: null,
      }),
      makeRoutingLogEntry({
        id: 'rl2',
        ts: '2026-12-30T08:01:00Z',
        source: 'gateway',
        strategy: 'round_robin',
        requestedProviderId: null,
        selectedProviderId: null,
        selectedProviderName: null,
        selectedAccountId: 'acc1',
        selectedAccountName: 'Muse 主力',
        failoverOccurred: false,
        failoverReason: null,
        attempts: [],
        retries: 0,
        ms: 120,
        ok: false,
        error: '没有可用账号',
        via: 'cloud',
      }),
    ];
    const topo = buildRoutingTopology([], [], log);
    expect(topo.total).toBe(2);
    expect(topo.failovers).toBe(1);
    expect(topo.failed).toBe(1);
    expect(topo.nodes.map((n) => n.id)).toContain('client:chat');
    expect(topo.nodes.map((n) => n.id)).toContain('provider:prB');
    expect(topo.nodes.map((n) => n.id)).toContain('account:acc1');
    expect(topo.edges.length).toBeGreaterThan(0);
    // No secret-looking fields anywhere in the topology output.
    expect(JSON.stringify(topo)).not.toMatch(/sk-|cookie|token/i);
  });

  it('drops attempts with unknown fields and clamps retries', () => {
    const e = makeRoutingLogEntry({
      id: 'x',
      ts: '2026-12-30T08:00:00Z',
      source: 'mcp',
      strategy: 'remaining_desc',
      failoverOccurred: false,
      failoverReason: null,
      attempts: [{ id: 'a', name: 'A', ok: true, apiKey: 'sk-should-not-leak' } as never],
      retries: -5,
      ms: -10,
      ok: true,
      via: 'cloud',
    });
    expect(e.retries).toBe(0);
    expect(e.ms).toBe(0);
    expect(e.attempts[0]).not.toHaveProperty('apiKey');
  });
});
