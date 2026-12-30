import { describe, expect, it } from 'vitest';
import type { Account } from '../src/core/types';
import { countUsableAccounts, evaluateQuota, formatCountdown, fuseQuotas, getQuotaAdapterFor, listQuotaAdapters, pickBestAccount } from '../src/core/quota';

const NOW = new Date('2026-12-29T10:00:00.000Z');

function acc(partial: Partial<Account> & { id: string }): Account {
  return {
    name: partial.id,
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
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...partial,
  } as Account;
}

function iso(offsetMs: number): string {
  return new Date(NOW.getTime() + offsetMs).toISOString();
}
const HOUR = 3600_000;

describe('evaluateQuota', () => {
  it('treats missing quota as unknown (never fabricates numbers)', () => {
    const q = evaluateQuota(acc({ id: 'a' }), 20, NOW);
    expect(q.state).toBe('unknown');
    expect(q.percent).toBeNull();
    expect(q.usable).toBe(true);
  });

  it('classifies ok / low / empty / due states', () => {
    expect(evaluateQuota(acc({ id: 'a', quotaRemaining: 80, quotaTotal: 100 }), 20, NOW)).toMatchObject({ state: 'ok', percent: 80, usable: true });
    expect(evaluateQuota(acc({ id: 'b', quotaRemaining: 15, quotaTotal: 100 }), 20, NOW)).toMatchObject({ state: 'low', percent: 15, usable: true });
    expect(evaluateQuota(acc({ id: 'c', quotaRemaining: 0, quotaTotal: 100, quotaResetAt: iso(3 * HOUR) }), 20, NOW)).toMatchObject({
      state: 'empty',
      percent: 0,
      usable: false,
    });
    expect(evaluateQuota(acc({ id: 'd', quotaRemaining: 0, quotaTotal: 100, quotaResetAt: iso(-HOUR) }), 20, NOW)).toMatchObject({
      state: 'due',
      usable: true,
    });
  });

  it('marks disabled accounts and active cooldowns as unusable; cooldown expiry recovers', () => {
    expect(evaluateQuota(acc({ id: 'a', disabled: true, quotaRemaining: 50, quotaTotal: 100 }), 20, NOW).usable).toBe(false);
    const cooling = acc({ id: 'b', quotaRemaining: 50, quotaTotal: 100, cooldownUntil: iso(10 * 60_000) });
    expect(evaluateQuota(cooling, 20, NOW).cooldownActive).toBe(true);
    expect(evaluateQuota(cooling, 20, NOW).usable).toBe(false);
    const later = new Date(NOW.getTime() + 11 * 60_000);
    expect(evaluateQuota(cooling, 20, later).cooldownActive).toBe(false);
    expect(evaluateQuota(cooling, 20, later).usable).toBe(true);
  });

  it('formats countdowns in zh and en', () => {
    expect(formatCountdown(2 * HOUR + 30 * 60_000, 'zh')).toBe('2小时30分');
    expect(formatCountdown(26 * HOUR, 'zh')).toBe('1天2小时');
    expect(formatCountdown(-5, 'zh')).toBe('已到重置时间');
    expect(formatCountdown(45 * 60_000, 'en')).toBe('45m');
    expect(formatCountdown(null)).toBe('—');
  });
});

describe('fuseQuotas (quota fusion dashboard)', () => {
  const accounts: Account[] = [
    acc({ id: 'm1', name: 'Muse 主力', quotaRemaining: 80, quotaTotal: 100, quotaResetAt: iso(5 * HOUR), priority: true }),
    acc({ id: 'm2', name: 'Muse 二', quotaRemaining: 10, quotaTotal: 100, quotaResetAt: iso(1 * HOUR) }),
    acc({ id: 'm3', name: 'Muse 三', quotaRemaining: 0, quotaTotal: 100, quotaResetAt: iso(2 * HOUR) }),
    acc({ id: 'h1', name: 'Hark 1', platformId: 'hark', quotaRemaining: 5, quotaTotal: 10, quotaUnit: '次', quotaResetAt: iso(30 * 60_000) }),
    acc({ id: 'u1', name: 'Claude 未知', platformId: 'claude' }),
  ];

  it('aggregates per platform: total remaining/capacity, counts and next reset', () => {
    const summaries = fuseQuotas(accounts, 20, NOW);
    expect(summaries.map((s) => s.platformId)).toEqual(['muse', 'hark', 'claude']);
    const muse = summaries[0];
    expect(muse.accountCount).toBe(3);
    expect(muse.totalRemaining).toBe(90);
    expect(muse.totalCapacity).toBe(300);
    expect(muse.percent).toBe(30);
    expect(muse.usableCount).toBe(2); // m3 is empty
    expect(muse.lowCount).toBe(1); // m2 at 10%
    expect(muse.emptyCount).toBe(1);
    expect(muse.nextResetMs).toBe(HOUR);
    expect(muse.nextResetAt).toBe(iso(HOUR));
    expect(muse.unit).toBe('次');
    // priority account sorted first
    expect(muse.accounts[0].accountId).toBe('m1');
    expect(muse.accounts[0].priority).toBe(true);
    const claude = summaries[2];
    expect(claude.totalRemaining).toBeNull();
    expect(claude.percent).toBeNull();
    expect(claude.unknownCount).toBe(1);
  });
});

describe('pickBestAccount (auto-switch selection)', () => {
  const base: Account[] = [
    acc({ id: 'a', name: 'A', quotaRemaining: 80, quotaTotal: 100, quotaResetAt: iso(5 * HOUR) }),
    acc({ id: 'b', name: 'B', quotaRemaining: 40, quotaTotal: 100, quotaResetAt: iso(1 * HOUR) }),
    acc({ id: 'c', name: 'C', quotaRemaining: 90, quotaTotal: 100, quotaResetAt: iso(8 * HOUR), disabled: true }),
    acc({ id: 'd', name: 'D', quotaRemaining: 0, quotaTotal: 100, quotaResetAt: iso(2 * HOUR) }),
    acc({ id: 'e', name: 'E', platformId: 'hark', quotaRemaining: 100, quotaTotal: 100 }),
  ];

  it('remaining_desc: picks highest remaining, skipping disabled/empty', () => {
    const pick = pickBestAccount(base, { platformId: 'muse', strategy: 'remaining_desc', now: NOW });
    expect(pick?.id).toBe('a');
  });

  it('soonest_reset: picks the account that resets soonest', () => {
    const pick = pickBestAccount(base, { platformId: 'muse', strategy: 'soonest_reset', now: NOW });
    expect(pick?.id).toBe('b');
  });

  it('round_robin: cycles through eligible accounts after the cursor', () => {
    expect(pickBestAccount(base, { platformId: 'muse', strategy: 'round_robin', now: NOW, lastAccountId: 'a' })?.id).toBe('b');
    expect(pickBestAccount(base, { platformId: 'muse', strategy: 'round_robin', now: NOW, lastAccountId: 'b' })?.id).toBe('a'); // c skipped (disabled), d skipped (empty)
    expect(pickBestAccount(base, { platformId: 'muse', strategy: 'round_robin', now: NOW, lastAccountId: null })?.id).toBe('a');
  });

  it('skips cooled-down accounts and recovers them after the cooldown expires', () => {
    const cooling = base.map((x) => (x.id === 'a' ? { ...x, cooldownUntil: iso(10 * 60_000) } : x));
    expect(pickBestAccount(cooling, { platformId: 'muse', strategy: 'remaining_desc', now: NOW })?.id).toBe('b');
    const later = new Date(NOW.getTime() + 11 * 60_000);
    expect(pickBestAccount(cooling, { platformId: 'muse', strategy: 'remaining_desc', now: later })?.id).toBe('a');
  });

  it('respects excludeIds and returns null when nothing is usable', () => {
    expect(pickBestAccount(base, { platformId: 'muse', strategy: 'remaining_desc', now: NOW, excludeIds: ['a'] })?.id).toBe('b');
    const allEmpty = [
      acc({ id: 'x', quotaRemaining: 0, quotaTotal: 10, quotaResetAt: iso(HOUR) }),
      acc({ id: 'y', quotaRemaining: 0, quotaTotal: 10, quotaResetAt: iso(2 * HOUR) }),
    ];
    expect(pickBestAccount(allEmpty, { platformId: 'muse', strategy: 'remaining_desc', now: NOW })).toBeNull();
  });

  it('countUsableAccounts counts only usable accounts', () => {
    expect(countUsableAccounts(base, 'muse', { now: NOW })).toBe(2);
    expect(countUsableAccounts(base, 'muse', { now: NOW, excludeIds: ['a'] })).toBe(1);
  });
});

describe('quota adapters (honest capability registry)', () => {
  it('supports manual + custom read-only HTTP/JSON probe + linked balance API, and keeps native platform probes honestly unsupported', () => {
    const adapters = listQuotaAdapters();
    expect(adapters[0]).toMatchObject({ id: 'manual', kind: 'manual', supported: true });
    const supportedIds = adapters.filter((a) => a.supported).map((a) => a.id).sort();
    expect(supportedIds).toEqual(['http-json', 'manual', 'provider-balance']);
    const httpJson = adapters.find((a) => a.id === 'http-json');
    expect(httpJson && typeof httpJson.refresh).toBe('function');
    // Muse / Hark / ChatGPT etc. have no verified public read-only quota API → still unsupported placeholders
    const natives = adapters.filter((a) => a.id.startsWith('probe-'));
    expect(natives.length).toBeGreaterThanOrEqual(11);
    expect(natives.every((p) => p.supported === false && p.refresh === undefined)).toBe(true);
    expect(getQuotaAdapterFor('muse').id).toBe('manual');
  });
});
