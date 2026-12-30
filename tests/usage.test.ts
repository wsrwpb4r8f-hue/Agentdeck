import { afterEach, describe, expect, it } from 'vitest';
import {
  buildLeaderboard,
  defaultBudget,
  defaultPricing,
  estimateEntryCost,
  evaluateBudget,
  findPricing,
  summarizeUsage,
  truncateLedger,
  usageFromTokenUsage,
} from '../src/core/usage';
import type { UsageEntry } from '../src/core/types';
import { addProvider, cleanupHosts, createMockFetch, jsonRes, makeHost, sseRes, waitComplete } from './helpers';

const NOW = new Date('2026-12-30T12:00:00.000Z');

function entry(partial: Partial<UsageEntry>): UsageEntry {
  return {
    id: `e_${Math.random().toString(36).slice(2, 8)}`,
    ts: NOW.toISOString(),
    providerId: 'pr_1',
    providerName: 'OpenAI',
    model: 'gpt-4o-mini',
    mode: 'broadcast',
    promptTokens: 1_000_000,
    completionTokens: 1_000_000,
    totalTokens: 2_000_000,
    usageAvailable: true,
    ok: true,
    ...partial,
  };
}

afterEach(async () => {
  await cleanupHosts();
});

describe('usage ledger summary + cost estimation (honest about missing usage)', () => {
  const pricing = defaultPricing();

  it('normalizes usage and never turns missing usage into 0', () => {
    expect(usageFromTokenUsage(undefined)).toEqual({ promptTokens: null, completionTokens: null, totalTokens: null, usageAvailable: false });
    expect(usageFromTokenUsage({})).toEqual({ promptTokens: null, completionTokens: null, totalTokens: null, usageAvailable: false });
    expect(usageFromTokenUsage({ promptTokens: 10, completionTokens: 5 })).toEqual({ promptTokens: 10, completionTokens: 5, totalTokens: 15, usageAvailable: true });
    expect(usageFromTokenUsage({ totalTokens: 7 })).toMatchObject({ totalTokens: 7, usageAvailable: true });
  });

  it('matches pricing: exact → most specific wildcard → * fallback', () => {
    expect(findPricing('gpt-4o-mini', pricing)?.model).toBe('gpt-4o-mini');
    const custom = [...pricing, { id: 'p1', model: 'gpt-4*', inputPer1M: 1, outputPer1M: 2, currency: 'USD' as const }, { id: 'p2', model: 'gpt-4o*', inputPer1M: 3, outputPer1M: 4, currency: 'USD' as const }];
    expect(findPricing('GPT-4o-2027', custom)?.model).toBe('gpt-4o*');
    expect(findPricing('mystery-model', custom)?.model).toBe('*');
  });

  it('estimates cost per 1M tokens, converts currency, and returns null for missing usage / unpriced models', () => {
    const e = entry({ promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000 });
    const c = estimateEntryCost(e, pricing, 'USD', 7.2);
    expect(c.cost).toBeCloseTo(0.75, 6); // gpt-4o-mini: 0.15 + 0.6
    const cny = estimateEntryCost(e, pricing, 'CNY', 7.2);
    expect(cny.cost).toBeCloseTo(0.75 * 7.2, 4);

    const missing = estimateEntryCost(entry({ usageAvailable: false, promptTokens: null, completionTokens: null, totalTokens: null }), pricing, 'USD', 7.2);
    expect(missing).toMatchObject({ cost: null, reason: 'no_usage' });
    const failed = estimateEntryCost(entry({ ok: false }), pricing, 'USD', 7.2);
    expect(failed).toMatchObject({ cost: null, reason: 'failed' });
    const unpriced = estimateEntryCost(entry({ model: 'no-such-model' }), pricing.filter((p) => p.model !== '*'), 'USD', 7.2);
    expect(unpriced).toMatchObject({ cost: null, reason: 'unpriced' });
    const noSplit = estimateEntryCost(entry({ promptTokens: null, completionTokens: null, totalTokens: 500 }), pricing, 'USD', 7.2);
    expect(noSplit).toMatchObject({ cost: null, reason: 'no_split' });
  });

  it('summarizes today / last7 / month / total and by-model / by-endpoint / by-mode buckets', () => {
    const yesterday = new Date(NOW.getTime() - 24 * 3600_000).toISOString();
    const longAgo = new Date(NOW.getTime() - 40 * 24 * 3600_000).toISOString();
    const entries: UsageEntry[] = [
      entry({ ts: NOW.toISOString(), model: 'gpt-4o-mini', providerId: 'p1', providerName: 'OpenAI', mode: 'broadcast' }),
      entry({ ts: yesterday, model: 'deepseek-chat', providerId: 'p2', providerName: 'DeepSeek', mode: 'discussion', promptTokens: 500_000, completionTokens: 500_000, totalTokens: 1_000_000 }),
      entry({ ts: yesterday, model: 'gpt-4o-mini', usageAvailable: false, promptTokens: null, completionTokens: null, totalTokens: null }),
      entry({ ts: longAgo, model: 'gpt-4o', ok: false, error: 'HTTP 429', usageAvailable: false, promptTokens: null, completionTokens: null, totalTokens: null }),
    ];
    const sum = summarizeUsage(entries, { now: NOW, pricing, displayCurrency: 'USD', usdToCnyRate: 7.2 });
    expect(sum.total.calls).toBe(3);
    expect(sum.total.callsWithUsage).toBe(2);
    expect(sum.total.callsMissingUsage).toBe(1);
    expect(sum.total.failedCalls).toBe(1);
    expect(sum.total.totalTokens).toBe(3_000_000);
    expect(sum.total.estimatedCost).toBeCloseTo(0.75 + (0.27 + 1.1) / 2, 5);
    expect(sum.total.pricedCalls).toBe(2);
    expect(sum.total.unpricedCalls).toBe(1);
    expect(sum.today.calls).toBe(1);
    expect(sum.last7Days.calls).toBe(3);
    expect(sum.month.calls).toBe(3);
    expect(sum.byModel.map((b) => b.key)).toEqual(['gpt-4o-mini', 'deepseek-chat', 'gpt-4o']);
    expect(sum.byEndpoint.map((b) => b.key).sort()).toEqual(['p1', 'p2', 'pr_1']);
    expect(sum.byEndpoint.find((b) => b.key === 'p2')?.label).toBe('DeepSeek');
    expect(sum.byMode.map((b) => b.key).sort()).toEqual(['broadcast', 'discussion']);
    expect(sum.byDay).toHaveLength(3); // today + yesterday + the failed call 40 days ago
  });

  it('evaluates budget thresholds: ok < warn, warning >= 80%, exceeded >= 100%, disabled → none, missing cost → no alert', () => {
    const entries = [entry({ promptTokens: 1_000_000, completionTokens: 1_000_000, totalTokens: 2_000_000, model: 'gpt-4o' })]; // 2.5 + 10 = 12.5 USD
    const sum = summarizeUsage(entries, { now: NOW, pricing, displayCurrency: 'USD', usdToCnyRate: 7.2 });
    expect(sum.today.estimatedCost).toBeCloseTo(12.5, 5);

    expect(evaluateBudget(sum, { ...defaultBudget(), dailyLimit: 100, monthlyLimit: 1000 })).toEqual([]);
    const warn = evaluateBudget(sum, { ...defaultBudget(), dailyLimit: 14, monthlyLimit: 1000 }); // 89.3%
    expect(warn).toHaveLength(1);
    expect(warn[0]).toMatchObject({ period: 'daily', level: 'warning' });
    const over = evaluateBudget(sum, { ...defaultBudget(), dailyLimit: 10, monthlyLimit: 12.5 });
    expect(over.map((a) => a.level)).toEqual(['exceeded', 'exceeded']);
    expect(evaluateBudget(sum, { ...defaultBudget(), enabled: false, dailyLimit: 1 })).toEqual([]);

    const noCost = summarizeUsage([entry({ usageAvailable: false, promptTokens: null, completionTokens: null, totalTokens: null })], { now: NOW, pricing });
    expect(evaluateBudget(noCost, { ...defaultBudget(), dailyLimit: 1 })).toEqual([]);
  });

  it('truncates the ledger to the newest entries', () => {
    const many = Array.from({ length: 10 }, (_, i) => entry({ ts: new Date(NOW.getTime() + i * 1000).toISOString() }));
    const cut = truncateLedger(many, 3);
    expect(cut).toHaveLength(3);
    expect(cut[0].ts).toBe(many[9].ts);
  });

  it('builds the per-model leaderboard (avg stars, favorites, top tags)', () => {
    const rows = buildLeaderboard([
      { model: 'gpt-4o', providerName: 'OpenAI', stars: 5, favorite: true, tags: ['准确', '简洁'] },
      { model: 'gpt-4o', providerName: 'Azure', stars: 4, favorite: false, tags: ['准确'] },
      { model: 'deepseek-chat', providerName: 'DeepSeek', stars: 3, favorite: true, tags: [] },
      { model: 'gpt-4o-mini', providerName: 'OpenAI', stars: 0, favorite: false, tags: [] },
    ]);
    expect(rows[0]).toMatchObject({ model: 'gpt-4o', avgStars: 4.5, ratedCount: 2, favoriteCount: 1 });
    expect(rows[0].topTags[0]).toEqual({ tag: '准确', count: 2 });
    expect(rows.find((r) => r.model === 'gpt-4o-mini')?.avgStars).toBeNull();
  });
});

describe('host: usage ledger recording + pricing', () => {
  it('records real usage from chat calls; missing usage is marked unavailable (never 0); failures are recorded', async () => {
    const m = createMockFetch();
    let call = 0;
    m.addRoute('https://mock.local/v1/chat/completions', () => {
      call++;
      if (call === 1) return sseRes('hello', { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 });
      if (call === 2) return sseRes('no usage here', null); // API returned no usage payload
      return jsonRes({ error: { message: 'insufficient_quota' } }, 429);
    });
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p1 = await addProvider(host, { name: 'Mock1', baseUrl: 'https://mock.local/v1', model: 'gpt-4o-mini', apiKey: 'sk-mock-1234567890' });
    const p2 = await addProvider(host, { name: 'Mock2', baseUrl: 'https://other.local/v1', model: 'gpt-4o-mini', apiKey: 'sk-mock-2234567890' });
    // disable auto-switch so each endpoint call hits its own mock
    await host.dispatch('settings.update', { patch: { autoSwitch: { enabled: false } } });

    const run = async (requestId: string, providerId: string) => {
      const done = waitComplete(host, requestId);
      await host.dispatch('chat.start', { request: { requestId, mode: 'broadcast', prompt: 'hi', targets: [{ providerId }] } });
      return done;
    };
    await run('r1', p1.id);
    await run('r2', p1.id);
    await run('r3', p1.id);

    const ledger = host.store.get().usageLedger;
    expect(ledger).toHaveLength(3);
    const withUsage = ledger.find((e) => e.requestId === 'r1');
    expect(withUsage).toMatchObject({ ok: true, usageAvailable: true, promptTokens: 100, completionTokens: 50, totalTokens: 150, model: 'gpt-4o-mini', mode: 'broadcast' });
    const missing = ledger.find((e) => e.requestId === 'r2');
    expect(missing).toMatchObject({ ok: true, usageAvailable: false, promptTokens: null, completionTokens: null, totalTokens: null });
    const failed = ledger.find((e) => e.requestId === 'r3');
    expect(failed?.ok).toBe(false);
    expect(failed?.usageAvailable).toBe(false);

    const state = (await host.dispatch('state.get')) as any;
    expect(state.usageSummary.total.calls).toBe(2);
    expect(state.usageSummary.total.callsWithUsage).toBe(1);
    expect(state.usageSummary.total.callsMissingUsage).toBe(1);
    expect(state.usageSummary.total.failedCalls).toBe(1);
    expect(state.usageSummary.total.totalTokens).toBe(150);
    expect(state.usageSummary.total.estimatedCost).toBeGreaterThan(0);

    // editing pricing changes estimated cost; adding a wildcard price resolves previously unpriced models
    const before = state.usageSummary.total.estimatedCost as number;
    await host.dispatch('pricing.save', { pricing: { model: 'gpt-4o-mini', inputPer1M: 1, outputPer1M: 2, currency: 'USD' } });
    const after = ((await host.dispatch('usage.summary')) as any).summary.total.estimatedCost as number;
    expect(after).toBeGreaterThan(before);
    const row = host.store.get().pricing.find((p) => p.model === 'gpt-4o-mini');
    expect(row?.userEdited).toBe(true);
    await host.dispatch('pricing.delete', { id: row!.id });
    expect(host.store.get().pricing.find((p) => p.model === 'gpt-4o-mini')).toBeUndefined();
    await host.dispatch('pricing.reset', {});
    expect(host.store.get().pricing.find((p) => p.model === 'gpt-4o-mini')?.userEdited).toBeUndefined();

    // budget settings validation + alert via state.get
    await host.dispatch('settings.update', { patch: { budget: { currency: 'CNY', usdToCnyRate: 7.2, dailyLimit: 0.000001, monthlyLimit: null, warnPercent: 80, desktopNotification: true, enabled: true } } });
    const st2 = (await host.dispatch('state.get')) as any;
    expect(st2.state.settings.budget.currency).toBe('CNY');
    expect(st2.state.settings.budget.dailyLimit).toBeCloseTo(0.000001, 9);
    expect(st2.budgetAlerts.length).toBeGreaterThan(0);
    expect(st2.budgetAlerts[0]).toMatchObject({ period: 'daily', level: 'exceeded' });

    await host.dispatch('usage.clear', {});
    expect(host.store.get().usageLedger).toHaveLength(0);
    void p2;
  }, 20000);
});
