import type {
  Account,
  AutoSwitchStrategy,
  PlatformPreset,
  PlatformQuotaSummary,
  QuotaAccountView,
  QuotaAdapter,
  QuotaState,
} from './types';
import { PLATFORM_PRESETS, getPlatformPreset } from './presets';
import { probeAdapters } from './quota-probe';

function clampNum(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

/** Evaluate one account's quota state at `now`. Never fabricates data: unknown stays unknown. */
export function evaluateQuota(account: Account, warnPercent = 20, now: Date = new Date()): QuotaState {
  const remaining =
    typeof account.quotaRemaining === 'number' && Number.isFinite(account.quotaRemaining) ? account.quotaRemaining : null;
  const totalRaw =
    typeof account.quotaTotal === 'number' && Number.isFinite(account.quotaTotal) && account.quotaTotal > 0 ? account.quotaTotal : null;
  const total = totalRaw;
  let percent: number | null = null;
  if (remaining !== null && total !== null) {
    percent = clampNum(Math.round((remaining / total) * 1000) / 10, 0, 100);
  } else if (remaining !== null && remaining <= 0) {
    percent = 0;
  }

  const resetMs = account.quotaResetAt ? Date.parse(account.quotaResetAt) : NaN;
  const msToReset = Number.isFinite(resetMs) ? resetMs - now.getTime() : null;
  const cooldownMs = account.cooldownUntil ? Date.parse(account.cooldownUntil) : NaN;
  const cooldownActive = Number.isFinite(cooldownMs) && cooldownMs > now.getTime();

  let state: QuotaState['state'];
  if (remaining === null && total === null) {
    state = 'unknown';
  } else if (msToReset !== null && msToReset <= 0 && (remaining === null || remaining <= 0 || (percent !== null && percent <= warnPercent))) {
    // Reset time has passed while the recorded quota was exhausted/low → time to refresh.
    state = 'due';
  } else if (remaining !== null && remaining <= 0) {
    state = 'empty';
  } else if (percent !== null && percent <= warnPercent) {
    state = 'low';
  } else {
    state = 'ok';
  }

  const usable = !account.disabled && !cooldownActive && state !== 'empty';
  return {
    state,
    percent,
    remaining,
    total,
    unit: account.quotaUnit || '次',
    resetAt: account.quotaResetAt || null,
    msToReset,
    usable,
    cooldownActive,
  };
}

function quotaSortWeight(q: QuotaState): number {
  if (q.state === 'ok') return 3;
  if (q.state === 'unknown') return 2;
  if (q.state === 'due') return 2;
  if (q.state === 'low') return 1;
  return 0;
}

function mostCommonUnit(units: string[]): string {
  const map = new Map<string, number>();
  for (const u of units) map.set(u, (map.get(u) || 0) + 1);
  let best = '次';
  let n = 0;
  for (const [u, c] of map) {
    if (c > n) {
      best = u;
      n = c;
    }
  }
  return best;
}

/** Aggregate all accounts per platform into a quota fusion dashboard model. */
export function fuseQuotas(
  accounts: Account[],
  warnPercent = 20,
  now: Date = new Date(),
  presetList: PlatformPreset[] = PLATFORM_PRESETS,
): PlatformQuotaSummary[] {
  const order = new Map<string, number>();
  presetList.forEach((p, i) => order.set(p.id, i));
  const groups = new Map<string, Account[]>();
  for (const a of accounts) {
    const list = groups.get(a.platformId) || [];
    list.push(a);
    groups.set(a.platformId, list);
  }
  const platformIds = [...groups.keys()].sort((a, b) => {
    const oa = order.get(a) ?? 1000;
    const ob = order.get(b) ?? 1000;
    return oa - ob || a.localeCompare(b);
  });

  return platformIds.map((platformId) => {
    const list = groups.get(platformId) || [];
    const preset = getPlatformPreset(platformId);
    const views: QuotaAccountView[] = list.map((a) => {
      const q = evaluateQuota(a, warnPercent, now);
      return {
        accountId: a.id,
        name: a.name,
        platformId: a.platformId,
        platformName: preset ? preset.name : a.platformName || platformId,
        group: a.group,
        tags: a.tags,
        priority: a.priority === true,
        disabled: a.disabled === true,
        quota: q,
      };
    });
    views.sort((a, b) => {
      if (a.priority !== b.priority) return a.priority ? -1 : 1;
      const w = quotaSortWeight(b.quota) - quotaSortWeight(a.quota);
      if (w !== 0) return w;
      const pa = a.quota.percent ?? -1;
      const pb = b.quota.percent ?? -1;
      if (pb !== pa) return pb - pa;
      return a.name.localeCompare(b.name);
    });

    const withRemaining = views.filter((v) => v.quota.remaining !== null);
    const withTotal = views.filter((v) => v.quota.total !== null);
    const totalRemaining = withRemaining.length ? withRemaining.reduce((s, v) => s + (v.quota.remaining as number), 0) : null;
    const totalCapacity = withTotal.length ? withTotal.reduce((s, v) => s + (v.quota.total as number), 0) : null;
    const percent =
      totalRemaining !== null && totalCapacity !== null && totalCapacity > 0
        ? clampNum(Math.round((totalRemaining / totalCapacity) * 1000) / 10, 0, 100)
        : null;

    const resetCandidates = views
      .map((v) => v.quota.msToReset)
      .filter((ms): ms is number => ms !== null && ms >= 0)
      .sort((a, b) => a - b);
    const nextResetMs = resetCandidates.length ? resetCandidates[0] : null;
    const nextResetAt = nextResetMs !== null ? new Date(now.getTime() + nextResetMs).toISOString() : null;

    return {
      platformId,
      platformName: preset ? preset.name : list[0]?.platformName || platformId,
      platformNameEn: preset ? preset.nameEn : list[0]?.platformName || platformId,
      color: preset ? preset.color : '#64748b',
      accountCount: views.length,
      usableCount: views.filter((v) => v.quota.usable).length,
      lowCount: views.filter((v) => v.quota.state === 'low').length,
      emptyCount: views.filter((v) => v.quota.state === 'empty').length,
      dueCount: views.filter((v) => v.quota.state === 'due').length,
      unknownCount: views.filter((v) => v.quota.state === 'unknown').length,
      totalRemaining,
      totalCapacity,
      percent,
      unit: mostCommonUnit(views.map((v) => v.quota.unit)),
      nextResetAt,
      nextResetMs,
      accounts: views,
    };
  });
}

export interface PickOptions {
  platformId: string;
  strategy: AutoSwitchStrategy;
  warnPercent?: number;
  now?: Date;
  excludeIds?: string[];
  /** round_robin: id of the account that was used last (cursor). */
  lastAccountId?: string | null;
}

/**
 * Pick the next usable account for a platform according to the auto-switch strategy.
 * Skips disabled accounts, accounts in active cooldown, exhausted accounts, and excludeIds.
 * Cooldown expiry is evaluated against `now`, so accounts recover automatically.
 */
export function pickBestAccount(accounts: Account[], opts: PickOptions): Account | null {
  const warn = opts.warnPercent ?? 20;
  const now = opts.now ?? new Date();
  const exclude = new Set(opts.excludeIds || []);
  const eligible = accounts.filter((a) => {
    if (a.platformId !== opts.platformId) return false;
    if (exclude.has(a.id)) return false;
    return evaluateQuota(a, warn, now).usable;
  });
  if (eligible.length === 0) return null;

  const quotaOf = (a: Account) => evaluateQuota(a, warn, now);

  if (opts.strategy === 'round_robin') {
    const ordered = accounts.filter((a) => a.platformId === opts.platformId);
    const cursorIdx = opts.lastAccountId ? ordered.findIndex((a) => a.id === opts.lastAccountId) : -1;
    for (let step = 1; step <= ordered.length; step++) {
      const candidate = ordered[(cursorIdx + step + ordered.length) % ordered.length];
      if (eligible.some((e) => e.id === candidate.id)) return candidate;
    }
    return eligible[0];
  }

  const scored = eligible.map((a) => ({ a, q: quotaOf(a) }));
  if (opts.strategy === 'soonest_reset') {
    scored.sort((x, y) => {
      const rx = x.q.msToReset;
      const ry = y.q.msToReset;
      if (rx !== null && ry !== null && rx !== ry) return rx - ry; // smallest/earliest reset first (past due = negative → first)
      if (rx !== null && ry === null) return -1;
      if (rx === null && ry !== null) return 1;
      const px = x.q.percent ?? -1;
      const py = y.q.percent ?? -1;
      if (py !== px) return py - px;
      if (x.a.priority !== y.a.priority) return x.a.priority ? -1 : 1;
      return x.a.name.localeCompare(y.a.name);
    });
  } else {
    // remaining_desc
    scored.sort((x, y) => {
      const px = x.q.percent ?? -1;
      const py = y.q.percent ?? -1;
      if (py !== px) return py - px;
      const rx = x.q.msToReset;
      const ry = y.q.msToReset;
      const rxv = rx === null ? Number.MAX_SAFE_INTEGER : rx < 0 ? 0 : rx;
      const ryv = ry === null ? Number.MAX_SAFE_INTEGER : ry < 0 ? 0 : ry;
      if (rxv !== ryv) return rxv - ryv;
      if (x.a.priority !== y.a.priority) return x.a.priority ? -1 : 1;
      return x.a.name.localeCompare(y.a.name);
    });
  }
  return scored[0]?.a ?? null;
}

export function countUsableAccounts(accounts: Account[], platformId: string, opts: { warnPercent?: number; now?: Date; excludeIds?: string[] } = {}): number {
  const warn = opts.warnPercent ?? 20;
  const now = opts.now ?? new Date();
  const exclude = new Set(opts.excludeIds || []);
  return accounts.filter((a) => a.platformId === platformId && !exclude.has(a.id) && evaluateQuota(a, warn, now).usable).length;
}

/**
 * Quota adapter registry: manual entry + generic read-only HTTP/JSON probe + linked official balance API
 * + honest `supported: false` placeholders for platforms without a verified public read-only quota API.
 */
export function listQuotaAdapters(): QuotaAdapter[] {
  return probeAdapters();
}

/** Default adapter for a platform: a supported native probe if one exists, otherwise manual entry. */
export function getQuotaAdapterFor(platformId: string): QuotaAdapter {
  const adapters = listQuotaAdapters();
  const native = adapters.find((a) => a.id === `probe-${platformId}` && a.supported);
  return native || (adapters.find((a) => a.id === 'manual') as QuotaAdapter);
}

export function formatCountdown(ms: number | null, lang: 'zh' | 'en' = 'zh'): string {
  if (ms === null || !Number.isFinite(ms)) return lang === 'en' ? '—' : '—';
  if (ms <= 0) return lang === 'en' ? 'reset due' : '已到重置时间';
  const totalMin = Math.floor(ms / 60000);
  const days = Math.floor(totalMin / 1440);
  const hours = Math.floor((totalMin % 1440) / 60);
  const mins = totalMin % 60;
  if (lang === 'en') {
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
  }
  if (days > 0) return `${days}天${hours}小时`;
  if (hours > 0) return `${hours}小时${mins}分`;
  return `${mins}分钟`;
}

export function formatResetClock(iso: string | null, lang: 'zh' | 'en' = 'zh'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return lang === 'en' ? `${mm}-${dd} ${hh}:${mi}` : `${mm}-${dd} ${hh}:${mi}`;
}
