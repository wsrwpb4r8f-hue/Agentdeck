import { describe, expect, it } from 'vitest';
import {
  AllEndpointsExhaustedError,
  buildProviderPool,
  isQuotaFailure,
  providerPoolKey,
  providerReady,
  runWithAutoSwitch,
  selectCandidate,
  type FailoverCandidate,
} from '../src/core/failover';
import type { ApiProvider } from '../src/core/types';

const NOW = new Date('2026-12-29T10:00:00.000Z');
const MIN = 60_000;

function cand(id: string, partial: Partial<FailoverCandidate> = {}, index = 0): FailoverCandidate {
  return {
    id,
    name: id.toUpperCase(),
    group: 'g1',
    kindKey: 'openai',
    disabled: false,
    cooldownUntil: null,
    ready: true,
    quotaPercent: null,
    resetAtMs: null,
    order: index,
    ...partial,
  };
}

class QuotaErr extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 429, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

describe('isQuotaFailure', () => {
  it('detects 429/402 and quota/rate-limit messages', () => {
    expect(isQuotaFailure(new QuotaErr('Too Many Requests', 429))).toBe(true);
    expect(isQuotaFailure(new QuotaErr('Payment required', 402))).toBe(true);
    expect(isQuotaFailure(new QuotaErr('You exceeded your current quota', 400, 'insufficient_quota'))).toBe(true);
    expect(isQuotaFailure(new QuotaErr('rate limit reached'))).toBe(true);
    expect(isQuotaFailure(new QuotaErr('Quota exceeded for model', 400))).toBe(true);
    expect(isQuotaFailure(new QuotaErr('余额不足'))).toBe(true);
    expect(isQuotaFailure({ code: 'insufficient_quota', message: 'x' })).toBe(true);
  });

  it('does not treat auth/server/network errors as quota failures', () => {
    expect(isQuotaFailure(new QuotaErr('Invalid API key', 401))).toBe(false);
    expect(isQuotaFailure(new QuotaErr('Forbidden', 403))).toBe(false);
    expect(isQuotaFailure(new QuotaErr('Internal error', 500))).toBe(false);
    expect(isQuotaFailure(new QuotaErr('Network request failed', 0))).toBe(false);
    expect(isQuotaFailure(null)).toBe(false);
  });
});

describe('selectCandidate strategies', () => {
  const pool = [
    cand('a', { quotaPercent: 10, resetAtMs: 1 * MIN }, 0),
    cand('b', { quotaPercent: 50, resetAtMs: 5 * MIN }, 1),
    cand('c', { quotaPercent: 50, resetAtMs: 2 * MIN }, 2),
    cand('d', { quotaPercent: 90, disabled: true }, 3),
    cand('e', { quotaPercent: 90, cooldownUntil: new Date(NOW.getTime() + 5 * MIN).toISOString() }, 4),
    cand('f', { quotaPercent: 90, ready: false }, 5),
  ];

  it('remaining_desc prefers highest remaining quota (ties broken by earliest reset)', () => {
    expect(selectCandidate(pool, { now: NOW, strategy: 'remaining_desc' })?.id).toBe('c');
  });

  it('soonest_reset prefers the earliest reset time', () => {
    expect(selectCandidate(pool, { now: NOW, strategy: 'soonest_reset' })?.id).toBe('a');
  });

  it('round_robin picks the next eligible after the cursor and wraps', () => {
    expect(selectCandidate(pool, { now: NOW, strategy: 'round_robin', lastUsedId: 'a' })?.id).toBe('b');
    expect(selectCandidate(pool, { now: NOW, strategy: 'round_robin', lastUsedId: 'c' })?.id).toBe('a');
    expect(selectCandidate(pool, { now: NOW, strategy: 'round_robin', lastUsedId: null })?.id).toBe('a');
  });

  it('skips cooled-down candidates until their cooldown expires', () => {
    const cooling = [cand('a', { cooldownUntil: new Date(NOW.getTime() + 5 * MIN).toISOString() }), cand('b', {}, 1)];
    expect(selectCandidate(cooling, { now: NOW, strategy: 'remaining_desc' })?.id).toBe('b');
    expect(selectCandidate([cooling[0]], { now: NOW, strategy: 'remaining_desc' })).toBeNull();
    const later = new Date(NOW.getTime() + 6 * MIN);
    expect(selectCandidate([cooling[0]], { now: later, strategy: 'remaining_desc' })?.id).toBe('a');
  });
});

describe('runWithAutoSwitch (API failover engine)', () => {
  it('switches to the next endpoint on 429 and succeeds after retry', async () => {
    const pool = [cand('a', { order: 0 }), cand('b', { order: 1 }), cand('c', { order: 2 })];
    const tried: string[] = [];
    const switches: Array<{ from: string; to: string; reason: string }> = [];
    const coolDowns: Array<{ id: string; until: string }> = [];
    const out = await runWithAutoSwitch({
      pool,
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 3,
      cooldownMs: 10 * MIN,
      now: () => NOW,
      attempt: async (c) => {
        tried.push(c.id);
        if (c.id === 'a') throw new QuotaErr('429 Too Many Requests', 429);
        return `answer-from-${c.id}`;
      },
      onSwitch: (s) => {
        switches.push({ from: s.from.id, to: s.to.id, reason: s.reason });
      },
      onCooldown: (c, until) => {
        coolDowns.push({ id: c.id, until });
      },
    });
    expect(out.result).toBe('answer-from-b');
    expect(out.used.id).toBe('b');
    expect(tried).toEqual(['a', 'b']);
    expect(switches).toEqual([{ from: 'a', to: 'b', reason: '429 Too Many Requests' }]);
    expect(coolDowns).toEqual([{ id: 'a', until: new Date(NOW.getTime() + 10 * MIN).toISOString() }]);
    expect(out.attempts.map((x) => [x.candidateId, x.ok])).toEqual([
      ['a', false],
      ['b', true],
    ]);
    expect(out.switches[0].from.name).toBe('A');
  });

  it('skips a cooled-down backup and picks the next eligible one', async () => {
    const pool = [
      cand('a', { order: 0 }),
      cand('b', { order: 1, cooldownUntil: new Date(NOW.getTime() + 5 * MIN).toISOString() }),
      cand('c', { order: 2 }),
    ];
    const tried: string[] = [];
    const out = await runWithAutoSwitch({
      pool,
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 3,
      cooldownMs: 10 * MIN,
      now: () => NOW,
      attempt: async (c) => {
        tried.push(c.id);
        if (c.id === 'a') throw new QuotaErr('insufficient_quota', 429, 'insufficient_quota');
        return c.id;
      },
    });
    expect(tried).toEqual(['a', 'c']);
    expect(out.used.id).toBe('c');
  });

  it('stops after maxRetries and throws AllEndpointsExhaustedError (no infinite loop)', async () => {
    const pool = [cand('a', { order: 0 }), cand('b', { order: 1 }), cand('c', { order: 2 }), cand('d', { order: 3 })];
    let calls = 0;
    const switches: string[] = [];
    const err = await runWithAutoSwitch({
      pool,
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 2,
      cooldownMs: 10 * MIN,
      now: () => NOW,
      attempt: async () => {
        calls++;
        throw new QuotaErr('quota exceeded', 429);
      },
      onSwitch: (s) => {
        switches.push(`${s.from.id}>${s.to.id}`);
      },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(AllEndpointsExhaustedError);
    expect(calls).toBe(3); // 1 initial + 2 retries
    expect(switches).toEqual(['a>b', 'b>c']);
    expect((err as AllEndpointsExhaustedError).attempts).toHaveLength(3);
  });

  it('throws immediately when every endpoint is exhausted and none remains', async () => {
    const pool = [cand('a'), cand('b')];
    let calls = 0;
    const err = await runWithAutoSwitch({
      pool,
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 5,
      cooldownMs: 10 * MIN,
      now: () => NOW,
      attempt: async () => {
        calls++;
        throw new QuotaErr('429', 429);
      },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(AllEndpointsExhaustedError);
    expect(calls).toBe(2);
  });

  it('maxRetries = 0 disables switching', async () => {
    const pool = [cand('a'), cand('b', {}, 1)];
    let calls = 0;
    const err = await runWithAutoSwitch({
      pool,
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 0,
      cooldownMs: 10 * MIN,
      now: () => NOW,
      attempt: async () => {
        calls++;
        throw new QuotaErr('429', 429);
      },
    }).catch((e) => e);
    expect(err).toBeInstanceOf(AllEndpointsExhaustedError);
    expect(calls).toBe(1);
  });

  it('does not switch on non-quota errors (e.g. 401 invalid key)', async () => {
    const pool = [cand('a'), cand('b', {}, 1)];
    const switches: string[] = [];
    await expect(
      runWithAutoSwitch({
        pool,
        startId: 'a',
        strategy: 'remaining_desc',
        maxRetries: 3,
        cooldownMs: 10 * MIN,
        now: () => NOW,
        attempt: async () => {
          throw new QuotaErr('Invalid API key', 401);
        },
        onSwitch: (s) => {
          switches.push(`${s.from.id}>${s.to.id}`);
        },
      }),
    ).rejects.toThrow('Invalid API key');
    expect(switches).toEqual([]);
  });

  it('uses the selected strategy to choose the backup endpoint', async () => {
    const mk = () => [
      cand('a', { quotaPercent: 10, resetAtMs: 1 * MIN, order: 0 }),
      cand('b', { quotaPercent: 50, resetAtMs: 5 * MIN, order: 1 }),
      cand('c', { quotaPercent: 80, resetAtMs: 9 * MIN, order: 2 }),
    ];
    const run = async (strategy: 'remaining_desc' | 'soonest_reset' | 'round_robin') => {
      const out = await runWithAutoSwitch({
        pool: mk(),
        startId: 'a',
        strategy,
        maxRetries: 3,
        cooldownMs: 10 * MIN,
        now: () => NOW,
        attempt: async (c) => {
          if (c.id === 'a') throw new QuotaErr('429', 429);
          return c.id;
        },
      });
      return out.used.id;
    };
    expect(await run('remaining_desc')).toBe('c');
    expect(await run('soonest_reset')).toBe('b');
    expect(await run('round_robin')).toBe('b');
  });

  it('recovers a previously cooled-down endpoint once the cooldown expired', async () => {
    let nowMs = NOW.getTime();
    const pool = [cand('a', { order: 0 }), cand('b', { order: 1 })];
    // First run: a fails with 429 → b is used; cooldown for a recorded on the candidate copy.
    const first = await runWithAutoSwitch({
      pool,
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 3,
      cooldownMs: 10 * MIN,
      now: () => new Date(nowMs),
      attempt: async (c) => {
        if (c.id === 'a') throw new QuotaErr('429', 429);
        return c.id;
      },
    });
    expect(first.used.id).toBe('b');
    // Simulate persisted cooldown on the candidate object
    pool[0].cooldownUntil = new Date(NOW.getTime() + 10 * MIN).toISOString();
    // Before expiry: start at b (a cooling) — try starting at a? a is not eligible so selectCandidate skips it.
    expect(selectCandidate(pool, { now: new Date(nowMs + 5 * MIN), strategy: 'remaining_desc' })?.id).toBe('b');
    // After expiry a is eligible again and has higher priority in remaining_desc tie (order 0)
    nowMs += 11 * MIN;
    const second = await runWithAutoSwitch({
      pool,
      startId: 'a',
      strategy: 'remaining_desc',
      maxRetries: 3,
      cooldownMs: 10 * MIN,
      now: () => new Date(nowMs),
      attempt: async (c) => c.id,
    });
    expect(second.used.id).toBe('a');
    expect(second.switches).toEqual([]);
  });
});

describe('provider pools', () => {
  const mkProv = (id: string, partial: Partial<ApiProvider> = {}): ApiProvider => ({
    id,
    name: id,
    presetId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-xxx',
    model: 'gpt-4o-mini',
    group: '',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  });

  it('groups providers by explicit group, else by preset type', () => {
    const a = mkProv('a', { group: 'mains' });
    const b = mkProv('b', { group: 'mains', presetId: 'deepseek' });
    const c = mkProv('c');
    const d = mkProv('d', { presetId: 'openai' });
    const e = mkProv('e', { presetId: 'deepseek' });
    const all = [a, b, c, d, e];
    expect(providerPoolKey(a)).toBe('group:mains');
    expect(buildProviderPool(all, a).map((x) => x.id)).toEqual(['a', 'b']);
    expect(buildProviderPool(all, c).map((x) => x.id)).toEqual(['c', 'd']);
    expect(buildProviderPool(all, e).map((x) => x.id)).toEqual(['e']);
  });

  it('checks readiness: key required unless keyless (ollama)', () => {
    expect(providerReady(mkProv('a'))).toBe(true);
    expect(providerReady(mkProv('a', { apiKey: '' }))).toBe(false);
    expect(providerReady(mkProv('o', { presetId: 'ollama', apiKey: '', baseUrl: 'http://127.0.0.1:11434/v1' }))).toBe(true);
    expect(providerReady(mkProv('m', { model: '' }))).toBe(false);
    expect(providerReady(mkProv('u', { baseUrl: '' }))).toBe(false);
  });
});
