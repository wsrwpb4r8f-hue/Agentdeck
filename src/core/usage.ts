import type {
  BudgetAlert,
  BudgetSettings,
  Language,
  ModelLeaderboardRow,
  ModelPricing,
  TokenUsage,
  UsageBucket,
  UsageEntry,
  UsageSummary,
  UsageTotals,
} from './types';

/**
 * Local usage ledger + cost estimation + budget alerts (v0.2).
 * Pure module (no Node builtins) so both host and renderer can use it.
 *
 * Honesty rules:
 * - Missing API `usage` is marked `usageAvailable: false` and NEVER counted as 0 tokens or 0 cost.
 * - Cost is an estimate based on a user-editable local pricing table (built-in rows are examples only).
 * - Unpriced models are reported as `unpricedCalls`, never silently priced at 0.
 */

export const LEDGER_MAX_ENTRIES = 5000;

export function defaultBudget(): BudgetSettings {
  return {
    enabled: true,
    currency: 'USD',
    usdToCnyRate: 7.2,
    dailyLimit: null,
    monthlyLimit: null,
    warnPercent: 80,
    desktopNotification: false,
  };
}

/** Example estimates — clearly user-editable; always verify against official pricing. */
export function defaultPricing(): ModelPricing[] {
  const ts = '2026-01-01T00:00:00.000Z';
  const note = '示例估算价（USD / 1M tokens），请按官方价格自行修改';
  return [
    { id: 'price_gpt-4o-mini', model: 'gpt-4o-mini', inputPer1M: 0.15, outputPer1M: 0.6, currency: 'USD', note, updatedAt: ts },
    { id: 'price_gpt-4o', model: 'gpt-4o', inputPer1M: 2.5, outputPer1M: 10, currency: 'USD', note, updatedAt: ts },
    { id: 'price_deepseek-chat', model: 'deepseek-chat', inputPer1M: 0.27, outputPer1M: 1.1, currency: 'USD', note, updatedAt: ts },
    { id: 'price_deepseek-reasoner', model: 'deepseek-reasoner', inputPer1M: 0.55, outputPer1M: 2.19, currency: 'USD', note, updatedAt: ts },
    { id: 'price_gemini-2.5-flash', model: 'gemini-2.5-flash', inputPer1M: 0.3, outputPer1M: 2.5, currency: 'USD', note, updatedAt: ts },
    { id: 'price_moonshot-v1-8k', model: 'moonshot-v1-8k', inputPer1M: 0.17, outputPer1M: 0.17, currency: 'USD', note, updatedAt: ts },
    { id: 'price_wildcard', model: '*', inputPer1M: 0, outputPer1M: 0, currency: 'USD', note: '未单独定价模型的兜底条目（默认 0，请自行填写）', updatedAt: ts },
  ];
}

function finiteOrNull(n: unknown): number | null {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
}

/** Normalize returned TokenUsage. Missing usage stays null with usageAvailable=false (never 0). */
export function usageFromTokenUsage(usage: TokenUsage | undefined | null): {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  usageAvailable: boolean;
} {
  if (!usage) return { promptTokens: null, completionTokens: null, totalTokens: null, usageAvailable: false };
  const p = finiteOrNull(usage.promptTokens);
  const c = finiteOrNull(usage.completionTokens);
  const t = finiteOrNull(usage.totalTokens);
  if (p === null && c === null && t === null) {
    return { promptTokens: null, completionTokens: null, totalTokens: null, usageAvailable: false };
  }
  const total = t !== null ? t : p !== null && c !== null ? p + c : null;
  return { promptTokens: p, completionTokens: c, totalTokens: total, usageAvailable: true };
}

export function truncateLedger(entries: UsageEntry[], max = LEDGER_MAX_ENTRIES): UsageEntry[] {
  if (entries.length <= max) return entries;
  return [...entries].sort((a, b) => (b.ts || '').localeCompare(a.ts || '')).slice(0, max);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

export function modelMatchesPattern(model: string, pattern: string): boolean {
  const m = (model || '').trim().toLowerCase();
  const p = (pattern || '').trim().toLowerCase();
  if (!p) return false;
  if (p === '*') return true;
  if (p === m) return true;
  if (!p.includes('*')) return false;
  const re = new RegExp('^' + p.split('*').map(escapeRegExp).join('.*') + '$');
  return re.test(m);
}

/** Find the best pricing row for a model: exact match → most specific wildcard → '*' fallback. */
export function findPricing(model: string, pricing: ModelPricing[]): ModelPricing | null {
  const m = (model || '').trim().toLowerCase();
  if (!m) return null;
  const exact = pricing.find((p) => (p.model || '').trim().toLowerCase() === m);
  if (exact) return exact;
  const wildcards = pricing
    .filter((p) => (p.model || '').includes('*') && (p.model || '').trim() !== '*' && modelMatchesPattern(m, p.model))
    .sort((a, b) => (b.model.replace(/\*/g, '').length - a.model.replace(/\*/g, '').length));
  if (wildcards.length) return wildcards[0];
  return pricing.find((p) => (p.model || '').trim() === '*') || null;
}

export function convertCurrency(amount: number, from: 'USD' | 'CNY', to: 'USD' | 'CNY', usdToCnyRate: number): number {
  if (from === to) return amount;
  const rate = Number.isFinite(usdToCnyRate) && usdToCnyRate > 0 ? usdToCnyRate : 7.2;
  return from === 'USD' ? amount * rate : amount / rate;
}

export interface CostResult {
  /** Estimated cost in display currency, or null when usage is missing / model is unpriced. */
  cost: number | null;
  reason?: 'no_usage' | 'failed' | 'unpriced' | 'no_split';
  currency: 'USD' | 'CNY';
}

export function estimateEntryCost(
  entry: Pick<UsageEntry, 'ok' | 'model' | 'usageAvailable' | 'promptTokens' | 'completionTokens'>,
  pricing: ModelPricing[],
  displayCurrency: 'USD' | 'CNY',
  usdToCnyRate: number,
): CostResult {
  if (entry.ok === false) return { cost: null, reason: 'failed', currency: displayCurrency };
  if (!entry.usageAvailable) return { cost: null, reason: 'no_usage', currency: displayCurrency };
  if (entry.promptTokens === null || entry.completionTokens === null) return { cost: null, reason: 'no_split', currency: displayCurrency };
  const rule = findPricing(entry.model, pricing);
  if (!rule) return { cost: null, reason: 'unpriced', currency: displayCurrency };
  const raw = (entry.promptTokens / 1_000_000) * rule.inputPer1M + (entry.completionTokens / 1_000_000) * rule.outputPer1M;
  const converted = convertCurrency(raw, rule.currency, displayCurrency, usdToCnyRate);
  return { cost: Math.round(converted * 1_000_000) / 1_000_000, currency: displayCurrency };
}

function emptyTotals(): UsageTotals {
  return {
    calls: 0,
    callsWithUsage: 0,
    callsMissingUsage: 0,
    failedCalls: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    estimatedCost: null,
    pricedCalls: 0,
    unpricedCalls: 0,
  };
}

function accumulate(totals: UsageTotals, entry: UsageEntry, cost: number | null): void {
  if (entry.ok === false) {
    totals.failedCalls++;
    return;
  }
  totals.calls++;
  if (entry.usageAvailable) {
    totals.callsWithUsage++;
    if (entry.promptTokens !== null) totals.promptTokens += entry.promptTokens;
    if (entry.completionTokens !== null) totals.completionTokens += entry.completionTokens;
    if (entry.totalTokens !== null) totals.totalTokens += entry.totalTokens;
  } else {
    totals.callsMissingUsage++;
  }
  if (cost !== null) {
    totals.pricedCalls++;
    totals.estimatedCost = (totals.estimatedCost ?? 0) + cost;
  } else {
    totals.unpricedCalls++;
  }
}

export function dayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface SummaryOptions {
  now?: Date;
  pricing?: ModelPricing[];
  displayCurrency?: 'USD' | 'CNY';
  usdToCnyRate?: number;
}

/** Aggregate the local ledger into daily/weekly/monthly/total + by-model / by-endpoint / by-mode buckets. */
export function summarizeUsage(entries: UsageEntry[], opts: SummaryOptions = {}): UsageSummary {
  const now = opts.now || new Date();
  const pricing = opts.pricing || [];
  const displayCurrency = opts.displayCurrency || 'USD';
  const rate = opts.usdToCnyRate ?? 7.2;

  const total = emptyTotals();
  const today = emptyTotals();
  const last7 = emptyTotals();
  const month = emptyTotals();
  const byDay = new Map<string, UsageTotals>();
  const byModel = new Map<string, UsageTotals>();
  const byEndpoint = new Map<string, UsageTotals>();
  const byMode = new Map<string, UsageTotals>();
  const endpointLabels = new Map<string, string>();

  const nowDay = dayKey(now);
  const sevenDaysAgo = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  const nowMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

  for (const e of entries) {
    const d = new Date(e.ts);
    if (Number.isNaN(d.getTime())) continue;
    const cost = estimateEntryCost(e, pricing, displayCurrency, rate).cost;
    const k = dayKey(d);
    const bucket = (map: Map<string, UsageTotals>, key: string) => {
      let t = map.get(key);
      if (!t) {
        t = emptyTotals();
        map.set(key, t);
      }
      return t;
    };
    accumulate(total, e, cost);
    accumulate(bucket(byDay, k), e, cost);
    accumulate(bucket(byModel, e.model || '(unknown)'), e, cost);
    const epKey = e.providerId || '(unknown)';
    if (!endpointLabels.has(epKey)) endpointLabels.set(epKey, e.providerName || epKey);
    accumulate(bucket(byEndpoint, epKey), e, cost);
    accumulate(bucket(byMode, e.mode || 'other'), e, cost);
    if (k === nowDay) accumulate(today, e, cost);
    if (d.getTime() >= sevenDaysAgo) accumulate(last7, e, cost);
    if (k.startsWith(nowMonth)) accumulate(month, e, cost);
  }

  const sortBuckets = (map: Map<string, UsageTotals>, labels?: Map<string, string>): UsageBucket[] =>
    [...map.entries()]
      .map(([key, totals]) => ({ key, ...(labels?.get(key) ? { label: labels.get(key) } : {}), totals }))
      .sort((a, b) => (b.totals.estimatedCost ?? -1) - (a.totals.estimatedCost ?? -1) || b.totals.totalTokens - a.totals.totalTokens || a.key.localeCompare(b.key));

  return {
    generatedAt: now.toISOString(),
    displayCurrency,
    total,
    today,
    last7Days: last7,
    month,
    byDay: [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, totals]) => ({ key, totals })),
    byModel: sortBuckets(byModel),
    byEndpoint: sortBuckets(byEndpoint, endpointLabels),
    byMode: sortBuckets(byMode),
  };
}

/** Budget thresholds: warning at >= warnPercent, exceeded at >= 100%. */
export function evaluateBudget(summary: UsageSummary, budget: BudgetSettings, lang: Language = 'zh'): BudgetAlert[] {
  if (!budget || budget.enabled === false) return [];
  const alerts: BudgetAlert[] = [];
  const warn = Math.max(1, Math.min(100, budget.warnPercent || 80));
  const currency = summary.displayCurrency || budget.currency || 'USD';
  const check = (period: 'daily' | 'monthly', limit: number | null, spent: number | null) => {
    if (limit === null || limit === undefined || !Number.isFinite(limit) || limit <= 0) return;
    if (spent === null) return; // no priced usage yet — never fabricate a spend
    const percent = Math.round((spent / limit) * 1000) / 10;
    let level: BudgetAlert['level'] = 'ok';
    if (percent >= 100) level = 'exceeded';
    else if (percent >= warn) level = 'warning';
    if (level === 'ok') return;
    const message =
      lang === 'en'
        ? `${period === 'daily' ? 'Daily' : 'Monthly'} budget ${level === 'exceeded' ? 'exceeded' : 'approaching'}: ${percent}% used (${spent.toFixed(4)} / ${limit} ${currency})`
        : `${period === 'daily' ? '每日' : '每月'}预算${level === 'exceeded' ? '已超支' : '即将用完'}：已用 ${percent}%（${spent.toFixed(4)} / ${limit} ${currency}）`;
    alerts.push({ period, level, limit, spent, percent, currency, message });
  };
  check('daily', budget.dailyLimit, summary.today.estimatedCost);
  check('monthly', budget.monthlyLimit, summary.month.estimatedCost);
  return alerts;
}

/** Per-model average rating across saved comparisons. */
export function buildLeaderboard(
  ratings: Array<{ model: string; providerName: string; stars: number; favorite: boolean; tags: string[] }>,
): ModelLeaderboardRow[] {
  const map = new Map<string, { providers: Set<string>; rated: number; starSum: number; favorites: number; tags: Map<string, number> }>();
  for (const r of ratings) {
    const key = (r.model || '(unknown)').trim();
    let row = map.get(key);
    if (!row) {
      row = { providers: new Set(), rated: 0, starSum: 0, favorites: 0, tags: new Map() };
      map.set(key, row);
    }
    if (r.providerName) row.providers.add(r.providerName);
    if (r.favorite) row.favorites++;
    if (typeof r.stars === 'number' && r.stars >= 1 && r.stars <= 5) {
      row.rated++;
      row.starSum += r.stars;
    }
    for (const tg of r.tags || []) {
      const tag = String(tg).trim();
      if (tag) row.tags.set(tag, (row.tags.get(tag) || 0) + 1);
    }
  }
  return [...map.entries()]
    .map(([model, r]) => ({
      model,
      providerNames: [...r.providers],
      ratedCount: r.rated,
      avgStars: r.rated > 0 ? Math.round((r.starSum / r.rated) * 100) / 100 : null,
      favoriteCount: r.favorites,
      topTags: [...r.tags.entries()]
        .map(([tag, count]) => ({ tag, count }))
        .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
        .slice(0, 5),
    }))
    .sort((a, b) => (b.avgStars ?? -1) - (a.avgStars ?? -1) || b.favoriteCount - a.favoriteCount || b.ratedCount - a.ratedCount || a.model.localeCompare(b.model));
}
