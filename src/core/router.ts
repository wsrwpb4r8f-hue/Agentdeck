import type {
  Account,
  ApiProvider,
  AutoSwitchStrategy,
  QuotaSnapshot,
  QuotaState,
  QuotaWindow,
  QuotaWindowKind,
  RoutingLogEntry,
} from './types';
import {
  AllEndpointsExhaustedError,
  isCoolingDown,
  isQuotaFailure,
  selectCandidate,
  type FailoverCandidate,
} from './failover';
import { evaluateQuota } from './quota';

/**
 * v0.4 Smart Quota Pool 2.0 router — pure functions, no Node builtins so it can run in the renderer & tests.
 *
 * - Soonest-Reset-First: consume quota that resets soonest (5h / day / week windows) before it expires.
 * - Session Affinity: bind a session to a healthy endpoint/account; only switch on failure/limit/disable and
 *   record the exact reason.
 * - Full retry failover: 429 plus 502/503/504 (configurable) switch endpoints with exponential backoff;
 *   401/403 stay a hard auth guard and are never retried or switched.
 * - Drain-rate forecast: estimated depletion time from recorded quota snapshots; honestly reports
 *   "数据不足，暂不预测" when there is not enough history.
 * - Strict positive ordering: higher remaining quota always ranks first (locked by unit tests).
 */

export const DEFAULT_RETRY_STATUSES: number[] = [429, 502, 503, 504];

export type FailureClass = 'rate_limit' | 'transient' | 'auth' | 'abort' | 'fatal';

export function getErrorStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { status?: unknown; statusCode?: unknown; response?: { status?: unknown } };
  if (typeof e.status === 'number' && Number.isFinite(e.status)) return e.status;
  if (typeof e.statusCode === 'number' && Number.isFinite(e.statusCode)) return e.statusCode;
  if (e.response && typeof e.response.status === 'number') return e.response.status;
  return null;
}

export function errorMessage(err: unknown): string {
  return (err as { message?: string } | null)?.message || String(err);
}

/** Classify an attempt failure: which ones switch/retry, and which ones must stop immediately. */
export function classifyFailure(err: unknown, retryStatuses: number[] = DEFAULT_RETRY_STATUSES): FailureClass {
  const e = err as { name?: string; code?: string | number; message?: string } | null;
  if (e?.name === 'AbortError' || /aborted|已取消/i.test(e?.message || '')) return 'abort';
  const status = getErrorStatus(err);
  if (status === 401 || status === 403) return 'auth';
  if (status === 429 || status === 402) return 'rate_limit';
  if (status !== null && retryStatuses.includes(status)) return 'transient';
  if (status === null && isQuotaFailure(err)) return 'rate_limit';
  const code = e?.code !== undefined ? String(e.code) : '';
  if (code === 'NETWORK') return 'transient';
  return 'fatal';
}

export function normalizeRetryStatuses(input: unknown): number[] {
  const set = new Set<number>([429]);
  if (Array.isArray(input)) {
    for (const v of input) {
      const n = typeof v === 'number' ? v : Number(v);
      if (Number.isInteger(n) && n >= 400 && n <= 599) set.add(n);
    }
  } else {
    for (const n of DEFAULT_RETRY_STATUSES) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

/** Exponential backoff: base * 2^(attempt-1), capped at maxMs. attempt starts at 1. */
export function computeBackoffMs(attempt: number, baseMs = 500, maxMs = 8000): number {
  const a = Math.max(1, Math.floor(attempt));
  const base = Number.isFinite(baseMs) && baseMs >= 0 ? baseMs : 500;
  const cap = Number.isFinite(maxMs) && maxMs >= 0 ? maxMs : 8000;
  const raw = base * Math.pow(2, a - 1);
  return Math.max(0, Math.min(cap, Math.round(raw)));
}

// ---------- Session affinity ----------

export interface AffinityBinding {
  key: string;
  providerId: string;
  ts: string;
}

export function affinityKey(poolKey: string, sessionKey: string): string {
  return `${poolKey}::${sessionKey}`;
}

export function getAffinityId(entries: AffinityBinding[], key: string, ttlMinutes: number, now: Date): string | null {
  const hit = entries.find((e) => e.key === key);
  if (!hit) return null;
  const age = now.getTime() - Date.parse(hit.ts);
  if (!Number.isFinite(age) || age < 0) return null;
  const ttlMs = Math.max(1, ttlMinutes) * 60_000;
  if (age > ttlMs) return null;
  return hit.providerId;
}

export function setAffinityId(entries: AffinityBinding[], key: string, providerId: string, now: Date, maxEntries = 500): AffinityBinding[] {
  const ts = now.toISOString();
  const rest = entries.filter((e) => e.key !== key);
  rest.unshift({ key, providerId, ts });
  return rest.slice(0, Math.max(1, maxEntries));
}

export function pruneAffinity(entries: AffinityBinding[], ttlMinutes: number, now: Date): AffinityBinding[] {
  const ttlMs = Math.max(1, ttlMinutes) * 60_000;
  return entries.filter((e) => {
    const age = now.getTime() - Date.parse(e.ts);
    return Number.isFinite(age) && age >= 0 && age <= ttlMs;
  });
}

// ---------- Multi-window quotas ----------

export interface EvaluatedWindow {
  kind: QuotaWindowKind;
  remaining: number | null;
  total: number | null;
  percent: number | null;
  resetAt: string | null;
  msToReset: number | null;
  state: 'unknown' | 'ok' | 'low' | 'empty' | 'due';
}

export function evaluateQuotaWindow(w: QuotaWindow, warnPercent: number, now: Date): EvaluatedWindow {
  const remaining = typeof w.remaining === 'number' && Number.isFinite(w.remaining) ? w.remaining : null;
  const total = typeof w.total === 'number' && Number.isFinite(w.total) && w.total > 0 ? w.total : null;
  let percent: number | null = null;
  if (remaining !== null && total !== null) percent = Math.max(0, Math.min(100, Math.round((remaining / total) * 1000) / 10));
  else if (remaining !== null && remaining <= 0) percent = 0;
  const resetMs = w.resetAt ? Date.parse(w.resetAt) : NaN;
  const msToReset = Number.isFinite(resetMs) ? resetMs - now.getTime() : null;
  let state: EvaluatedWindow['state'];
  if (remaining === null && total === null) state = 'unknown';
  else if (msToReset !== null && msToReset <= 0 && (remaining === null || remaining <= 0 || (percent !== null && percent <= warnPercent))) state = 'due';
  else if (remaining !== null && remaining <= 0) state = 'empty';
  else if (percent !== null && percent <= warnPercent) state = 'low';
  else state = 'ok';
  return { kind: w.kind, remaining, total, percent, resetAt: w.resetAt || null, msToReset, state };
}

export function evaluateAccountWindows(account: Account, warnPercent: number, now: Date): EvaluatedWindow[] {
  const list = Array.isArray(account.quotaWindows) ? account.quotaWindows : [];
  return list
    .filter((w) => w && (w.kind === '5h' || w.kind === 'day' || w.kind === 'week'))
    .map((w) => evaluateQuotaWindow(w, warnPercent, now));
}

/** Soonest reset that still has quota left (negative = already due → treated as 0, still first). */
export function soonestUsableResetMs(account: Account, windows: EvaluatedWindow[], now: Date, warnPercent: number): number | null {
  const usableWindows = windows.filter((w) => w.state !== 'empty' && w.state !== 'unknown' && w.msToReset !== null);
  if (usableWindows.length > 0) {
    return usableWindows.reduce((min, w) => Math.min(min, Math.max(0, w.msToReset as number)), Number.MAX_SAFE_INTEGER);
  }
  if (windows.length > 0) return null; // windows exist but none usable/known reset
  const q = evaluateQuota(account, warnPercent, now);
  if (q.msToReset === null) return null;
  return Math.max(0, q.msToReset);
}

// ---------- Enhanced failover / routing engine ----------

export interface RouteAttempt {
  candidateId: string;
  candidateName: string;
  ok: boolean;
  error?: string;
  status?: number | null;
  failure?: FailureClass;
}

export interface RouteSwitch {
  from: { id: string; name: string };
  to: { id: string; name: string };
  reason: string;
  attempt: number;
  failure: FailureClass;
}

export interface RouteRunOptions<C extends FailoverCandidate, T> {
  pool: C[];
  startId: string;
  /** Original requested endpoint id (differs from startId when the host pre-switched away from a cooling/disabled one). */
  requestedId?: string;
  strategy: AutoSwitchStrategy;
  maxRetries: number;
  cooldownMs: number;
  retryStatuses?: number[];
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  attempt: (candidate: C, attemptNumber: number) => Promise<T>;
  onCooldown?: (candidate: C, untilIso: string, reason: string, failure: FailureClass) => void | Promise<void>;
  onSwitch?: (info: { from: C; to: C; reason: string; attempt: number; failure: FailureClass }) => void | Promise<void>;
  onAttemptFail?: (info: { candidate: C; reason: string; failure: FailureClass; attempt: number; waitMs: number }) => void | Promise<void>;
  isRetryable?: (err: unknown) => FailureClass;
  lastUsedId?: string | null;
  /** Session affinity: bind this session to the healthy endpoint that served it. */
  affinity?: {
    enabled?: boolean;
    sessionKey?: string | null;
    ttlMinutes?: number;
    /** Binding already resolved by the caller (takes precedence over the lookup callback). */
    boundId?: string | null;
    onBind?: (id: string) => void;
  };
  /** Reason recorded when the host already switched before runRoute (e.g. original endpoint cooling down). */
  forcedSwitchReason?: string | null;
}

export interface RouteOutcome<C, T> {
  result: T;
  used: C;
  attempts: RouteAttempt[];
  switches: RouteSwitch[];
  retries: number;
  sticky: boolean;
  affinityBrokenReason?: string | null;
  requestedId: string;
  failoverOccurred: boolean;
  failoverReason: string | null;
  strategy: AutoSwitchStrategy;
  totalWaitMs: number;
}

function candidateUnusableReason(c: FailoverCandidate, now: Date): string | null {
  if (c.disabled) return '已停用';
  if (!c.ready) return '未配置完整';
  if (isCoolingDown(c, now)) return '冷却中';
  return null;
}

/**
 * Route a call with:
 *  - optional session affinity (sticky to the same healthy endpoint),
 *  - retry/failover on rate-limit + transient failures (429/502/503/504/network) with exponential backoff,
 *  - hard stop on 401/403 auth errors and abort/fatal errors (no switch).
 */
export async function runRoute<C extends FailoverCandidate, T>(opts: RouteRunOptions<C, T>): Promise<RouteOutcome<C, T>> {
  const nowFn = opts.now || (() => new Date());
  const sleepFn = opts.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retryStatuses = normalizeRetryStatuses(opts.retryStatuses);
  const classify = opts.isRetryable || ((e: unknown) => classifyFailure(e, retryStatuses));
  const baseMs = opts.backoffBaseMs ?? 500;
  const maxMs = opts.backoffMaxMs ?? 8000;
  const attempts: RouteAttempt[] = [];
  const switches: RouteSwitch[] = [];
  const pool = opts.pool || [];
  const requested = pool.find((c) => c.id === opts.requestedId) || null;
  if (pool.length === 0) throw new AllEndpointsExhaustedError('没有可用的端点', attempts);

  const startCandidate = pool.find((c) => c.id === opts.startId) || pool[0];
  const requestedId = opts.requestedId || startCandidate.id;
  let current = startCandidate;
  let sticky = false;
  let affinityBrokenReason: string | null = null;
  let totalWaitMs = 0;
  let retries = 0;
  let lastError: unknown;
  const excluded = new Set<string>();

  // Session affinity: stick to the bound healthy endpoint even when the caller asked for another one.
  const aff = opts.affinity;
  if (aff?.enabled && aff.sessionKey) {
    const boundId = aff.boundId ?? null;
    if (boundId) {
      const bound = pool.find((c) => c.id === boundId);
      if (!bound) {
        affinityBrokenReason = '会话黏性端点已不存在，已重新选路';
      } else {
        const why = candidateUnusableReason(bound, nowFn());
        if (!why) {
          sticky = true;
          current = bound;
        } else {
          affinityBrokenReason = `会话黏性端点「${bound.name}」${why}，已切号`;
        }
      }
    }
  }
  const effectiveStartId = current.id;

  // Verify the start candidate itself is usable; otherwise pick the next eligible one up front.
  let preSwitchReason: string | null = null;
  const startWhy = candidateUnusableReason(current, nowFn());
  if (startWhy) {
    const alt = selectCandidate(pool, {
      now: nowFn(),
      strategy: opts.strategy,
      excludeIds: [current.id],
      lastUsedId: opts.lastUsedId ?? null,
    });
    if (alt) {
      preSwitchReason = `原端点${startWhy}，自动改用备用端点`;
      current = alt;
    }
  }

  while (true) {
    if (opts.signal?.aborted) {
      const abortErr = new Error('已取消');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    try {
      const result = await opts.attempt(current, attempts.length + 1);
      attempts.push({ candidateId: current.id, candidateName: current.name, ok: true });
      if (aff?.enabled && aff.sessionKey && aff.onBind) aff.onBind(current.id);
      const sw = switches[switches.length - 1];
      const failoverReason = sw?.reason || preSwitchReason || affinityBrokenReason || opts.forcedSwitchReason || null;
      const failoverOccurred = switches.length > 0 || !!preSwitchReason || !!affinityBrokenReason || !!opts.forcedSwitchReason;
      return {
        result,
        used: current,
        attempts,
        switches,
        retries,
        sticky,
        affinityBrokenReason,
        requestedId,
        failoverOccurred,
        failoverReason,
        strategy: opts.strategy,
        totalWaitMs,
      };
    } catch (err) {
      const message = errorMessage(err);
      const status = getErrorStatus(err);
      const failure = classify(err);
      attempts.push({ candidateId: current.id, candidateName: current.name, ok: false, error: message, status, failure });
      if (failure === 'abort' || failure === 'auth' || failure === 'fatal') throw err;
      lastError = err;

      const now = nowFn();
      if (opts.onCooldown) {
        const coolMs = failure === 'transient' ? Math.min(opts.cooldownMs, 60_000) : opts.cooldownMs;
        await opts.onCooldown(current, new Date(now.getTime() + Math.max(0, coolMs)).toISOString(), message, failure);
      }
      excluded.add(current.id);
      if (retries >= Math.max(0, opts.maxRetries)) break;

      let next = selectCandidate(pool, {
        now,
        strategy: opts.strategy,
        excludeIds: [...excluded],
        lastUsedId: current.id,
      });
      let sameCandidate = false;
      if (!next) {
        // No other eligible endpoint → for transient failures retry the same healthy endpoint with backoff.
        if (failure === 'transient' && !current.disabled && current.ready && !isCoolingDown({ cooldownUntil: null }, now)) {
          next = current;
          sameCandidate = true;
        }
      }
      if (!next) break;
      retries += 1;
      const delay = failure === 'transient' ? computeBackoffMs(retries, baseMs, maxMs) : sameCandidate ? computeBackoffMs(retries, baseMs, maxMs) : 0;
      if (opts.onAttemptFail) {
        await opts.onAttemptFail({ candidate: current, reason: message, failure, attempt: retries, waitMs: delay });
      }
      if (delay > 0) {
        totalWaitMs += delay;
        await sleepFn(delay);
      }
      if (opts.signal?.aborted) {
        const abortErr = new Error('已取消');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (!sameCandidate) {
        const sw: RouteSwitch = {
          from: { id: current.id, name: current.name },
          to: { id: next.id, name: next.name },
          reason: message,
          attempt: retries,
          failure,
        };
        switches.push(sw);
        if (opts.onSwitch) await opts.onSwitch({ from: current, to: next, reason: message, attempt: retries, failure });
        current = next;
      }
    }
  }

  const tried = attempts.map((a) => a.candidateName).join(' → '); // keep failure classes for callers that log attempts
  const lastMessage = (lastError as { message?: string } | undefined)?.message;
  const detail = lastMessage ? `；最后错误：${lastMessage}` : '';
  throw new AllEndpointsExhaustedError(
    `全部端点均已触发限额或无可用备用端点（已尝试：${tried}${detail}）`,
    attempts.map((a) => ({
      candidateId: a.candidateId,
      candidateName: a.candidateName,
      ok: a.ok,
      ...(a.error ? { error: a.error } : {}),
      ...(a.status !== undefined && a.status !== null ? { status: a.status } : {}),
    })),
    lastError,
  );
}

// ---------- Strict positive account ranking (locked by tests — never reverse!) ----------

export interface RankedAccount {
  rank: number;
  accountId: string;
  name: string;
  platformId: string;
  usable: boolean;
  priority: boolean;
  quota: QuotaState;
  windows: EvaluatedWindow[];
  /** Effective percent used for ordering: known percent, or -1 when unknown. */
  percent: number;
  soonestResetMs: number | null;
  orderIndex: number;
}

export interface RankAccountsOptions {
  platformId?: string;
  strategy?: AutoSwitchStrategy;
  warnPercent?: number;
  now?: Date;
  excludeIds?: string[];
  lastAccountId?: string | null;
  /** Session affinity: this account stays first when it is still usable. */
  affinityAccountId?: string | null;
}

/**
 * Rank accounts for routing.
 *  - Usable accounts always come before unusable ones (disabled / cooling down / exhausted).
 *  - remaining_desc: HIGHER remaining percent first (strict positive order).
 *  - soonest_reset (Soonest-Reset-First): account whose 5h/day/week window resets soonest first; tie → higher percent.
 *  - round_robin: order rotated so the account after lastAccountId is first.
 */
export function rankAccountsByQuota(accounts: Account[], opts: RankAccountsOptions = {}): RankedAccount[] {
  const warn = opts.warnPercent ?? 20;
  const now = opts.now ?? new Date();
  const exclude = new Set(opts.excludeIds || []);
  const strategy = opts.strategy || 'remaining_desc';
  const pool = accounts.filter((a) => (opts.platformId ? a.platformId === opts.platformId : true) && !exclude.has(a.id));
  const orderIndexById = new Map(accounts.map((a, i) => [a.id, i] as const));

  const items: Omit<RankedAccount, 'rank'>[] = pool.map((a, idx) => {
    const quota = evaluateQuota(a, warn, now);
    const windows = evaluateAccountWindows(a, warn, now);
    return {
      accountId: a.id,
      name: a.name,
      platformId: a.platformId,
      usable: quota.usable,
      priority: a.priority === true,
      quota,
      windows,
      percent: quota.percent ?? -1,
      soonestResetMs: soonestUsableResetMs(a, windows, now, warn),
      orderIndex: orderIndexById.get(a.id) ?? idx,
    };
  });

  const rrPos = (idx: number): number => {
    if (strategy !== 'round_robin' || !opts.lastAccountId) return idx;
    const lastIdx = items.findIndex((x) => x.accountId === opts.lastAccountId);
    if (lastIdx < 0) return idx;
    const n = items.length;
    return (idx - lastIdx - 1 + n * 2) % n;
  };

  items.sort((x, y) => {
    if (x.usable !== y.usable) return x.usable ? -1 : 1;
    // Affinity: a healthy bound account stays first.
    if (opts.affinityAccountId) {
      if (x.accountId === opts.affinityAccountId && x.usable !== y.usable) return -1;
      if (y.accountId === opts.affinityAccountId && y.usable !== x.usable) return 1;
      if (x.accountId === opts.affinityAccountId) return -1;
      if (y.accountId === opts.affinityAccountId) return 1;
    }
    if (x.usable) {
      if (strategy === 'soonest_reset') {
        const rx = x.soonestResetMs;
        const ry = y.soonestResetMs;
        if (rx !== null && ry !== null && rx !== ry) return rx - ry;
        if (rx !== null && ry === null) return -1;
        if (rx === null && ry !== null) return 1;
        if (y.percent !== x.percent) return y.percent - x.percent; // positive: higher first
        if (x.priority !== y.priority) return x.priority ? -1 : 1;
        return x.name.localeCompare(y.name);
      }
      if (strategy === 'round_robin') {
        if (x.priority !== y.priority) return x.priority ? -1 : 1;
        return rrPos(x.orderIndex) - rrPos(y.orderIndex) || x.name.localeCompare(y.name);
      }
      // remaining_desc (strict positive order)
      if (y.percent !== x.percent) return y.percent - x.percent;
      const rx = x.soonestResetMs ?? Number.MAX_SAFE_INTEGER;
      const ry = y.soonestResetMs ?? Number.MAX_SAFE_INTEGER;
      if (rx !== ry) return rx - ry;
      if (x.priority !== y.priority) return x.priority ? -1 : 1;
      return x.name.localeCompare(y.name);
    }
    // Unusable: still positive order by percent, then name.
    if (y.percent !== x.percent) return y.percent - x.percent;
    return x.name.localeCompare(y.name);
  });

  return items.map((it, i) => ({ ...it, rank: i + 1 }));
}

export interface AccountRoutePick {
  selected: RankedAccount | null;
  ranked: RankedAccount[];
  strategy: AutoSwitchStrategy;
  sticky: boolean;
  failoverOccurred: boolean;
  failoverReason: string | null;
}

/** Pick the account to use (router version of pickBestAccount with affinity + explicit switch reasons). */
export function pickAccountRoute(
  accounts: Account[],
  opts: RankAccountsOptions & { requestedAccountId?: string | null },
): AccountRoutePick {
  const strategy = opts.strategy || 'remaining_desc';
  const now = opts.now ?? new Date();
  const ranked = rankAccountsByQuota(accounts, { ...opts, strategy, now });
  const usable = ranked.filter((r) => r.usable);
  let selected: RankedAccount | null = null;
  let sticky = false;
  let failoverOccurred = false;
  let failoverReason: string | null = null;

  const affId = opts.affinityAccountId || null;
  if (affId) {
    const aff = usable.find((r) => r.accountId === affId);
    if (aff) {
      selected = aff;
      sticky = true;
    } else {
      failoverReason = '会话黏性账号已不可用（冷却/禁用/已用完），已按策略切号';
      failoverOccurred = true;
    }
  }
  if (!selected) selected = usable[0] || null;
  if (!selected) return { selected: null, ranked, strategy, sticky, failoverOccurred, failoverReason };

  if (opts.requestedAccountId && opts.requestedAccountId !== selected.accountId) {
    const requested = ranked.find((r) => r.accountId === opts.requestedAccountId);
    if (!failoverOccurred) {
      failoverOccurred = true;
      const why = requested ? (!requested.usable ? '原账号不可用（冷却/禁用/已用完）' : '按策略切换到更优账号') : '原账号不存在';
      failoverReason = `${why}，已切换至「${selected.name}」`;
    }
  }
  return { selected, ranked, strategy, sticky, failoverOccurred, failoverReason };
}

// ---------- Drain-rate / depletion forecast ----------

export interface DrainForecast {
  accountId: string;
  window: QuotaWindowKind | 'total';
  sufficient: boolean;
  reason?: 'too_few' | 'span_too_short' | 'no_drain' | 'no_remaining';
  /** Always Chinese and honest: when not enough data this is exactly 「数据不足，暂不预测」-style text. */
  message: string;
  samples: number;
  spanMs: number;
  ratePerHour: number | null;
  etaMs: number | null;
  etaAt: string | null;
  remaining: number | null;
  unit: string;
}

export const INSUFFICIENT_FORECAST_MESSAGE = '数据不足，暂不预测';

export interface ForecastOptions {
  window?: QuotaWindowKind | 'total';
  now?: Date;
  minSamples?: number;
  minSpanMs?: number;
  remaining?: number | null;
  unit?: string;
}

/** Estimate depletion time from recorded quota snapshots for one account (+ window). */
export function forecastDrain(snapshots: QuotaSnapshot[], accountId: string, opts: ForecastOptions = {}): DrainForecast {
  const window = opts.window || 'total';
  const now = opts.now ?? new Date();
  const minSamples = Math.max(2, opts.minSamples ?? 2);
  const minSpanMs = Math.max(0, opts.minSpanMs ?? 10 * 60_000);
  const unit = opts.unit || '';
  const base: DrainForecast = {
    accountId,
    window,
    sufficient: false,
    message: INSUFFICIENT_FORECAST_MESSAGE,
    samples: 0,
    spanMs: 0,
    ratePerHour: null,
    etaMs: null,
    etaAt: null,
    remaining: opts.remaining ?? null,
    unit,
  };
  const pts = snapshots
    .filter((s) => s.accountId === accountId && s.window === window)
    .map((s) => ({ t: Date.parse(s.ts), r: s.remaining }))
    .filter((p): p is { t: number; r: number } => Number.isFinite(p.t) && typeof p.r === 'number' && Number.isFinite(p.r))
    .sort((a, b) => a.t - b.t);
  base.samples = pts.length;
  if (pts.length < minSamples) {
    return { ...base, reason: 'too_few', message: `数据不足，暂不预测（需要至少 ${minSamples} 条额度快照，当前 ${pts.length} 条）` };
  }
  // Cut at the most recent refill/reset so the rate reflects the current window only.
  let segStart = 0;
  for (let i = 1; i < pts.length; i++) {
    if (pts[i].r > pts[i - 1].r) segStart = i;
  }
  const seg = pts.slice(segStart);
  const spanMs = seg[seg.length - 1].t - seg[0].t;
  base.samples = seg.length;
  base.spanMs = Math.max(0, spanMs);
  base.remaining = opts.remaining !== undefined ? opts.remaining : seg[seg.length - 1].r;
  if (seg.length < minSamples) {
    return { ...base, reason: 'too_few', message: `数据不足，暂不预测（最近一次额度刷新后仅有 ${seg.length} 条快照）` };
  }
  if (spanMs < minSpanMs) {
    const mins = Math.round(minSpanMs / 60_000);
    return { ...base, reason: 'span_too_short', message: `数据不足，暂不预测（快照时间跨度不足 ${mins} 分钟）` };
  }
  let drop = 0;
  for (let i = 1; i < seg.length; i++) {
    const d = seg[i - 1].r - seg[i].r;
    if (d > 0) drop += d;
  }
  const hours = spanMs / 3_600_000;
  const ratePerHour = Math.round((drop / hours) * 1000) / 1000;
  if (!(ratePerHour > 0)) {
    return { ...base, reason: 'no_drain', ratePerHour: 0, message: '快照期间额度没有下降，暂无法预测耗尽时间' };
  }
  const remaining = base.remaining;
  if (remaining === null) {
    return { ...base, reason: 'no_remaining', ratePerHour, message: '没有当前剩余额度记录，暂无法预测耗尽时间' };
  }
  const etaMs = remaining <= 0 ? 0 : Math.round((remaining / ratePerHour) * 3_600_000);
  const etaAt = new Date(now.getTime() + etaMs).toISOString();
  const hoursLeft = Math.floor(etaMs / 3_600_000);
  const minsLeft = Math.round((etaMs % 3_600_000) / 60_000);
  const etaLabel = hoursLeft > 0 ? `${hoursLeft} 小时 ${minsLeft} 分钟` : `${minsLeft} 分钟`;
  return {
    ...base,
    sufficient: true,
    ratePerHour,
    etaMs,
    etaAt,
    message:
      remaining <= 0
        ? '额度已耗尽'
        : `按近 ${(hours < 1 ? `${Math.round(hours * 60)} 分钟` : `${Math.round(hours * 10) / 10} 小时`) } 消耗速率 ${ratePerHour}${unit ? ` ${unit}` : ''}/小时，预计约 ${etaLabel} 后耗尽`,
  };
}

export interface AccountForecast {
  accountId: string;
  name: string;
  platformId: string;
  total: DrainForecast;
  windows: DrainForecast[];
}

export function forecastAccounts(snapshots: QuotaSnapshot[], accounts: Account[], warnPercent: number, now: Date = new Date()): AccountForecast[] {
  void warnPercent;
  return accounts.map((a) => {
    const total = forecastDrain(snapshots, a.id, { window: 'total', now, remaining: a.quotaRemaining, unit: a.quotaUnit });
    const windows = (a.quotaWindows || []).map((w) =>
      forecastDrain(snapshots, a.id, { window: w.kind, now, remaining: w.remaining, unit: a.quotaUnit }),
    );
    return { accountId: a.id, name: a.name, platformId: a.platformId, total, windows };
  });
}

// ---------- Live routing topology ----------

export interface TopologyNode {
  id: string;
  kind: 'client' | 'provider' | 'account' | 'local-studio';
  label: string;
  count: number;
  ok: number;
  failed: number;
  failovers: number;
}

export interface TopologyEdge {
  from: string;
  to: string;
  count: number;
  failovers: number;
  failed: number;
}

export interface RoutingTopology {
  nodes: TopologyNode[];
  edges: TopologyEdge[];
  total: number;
  failovers: number;
  failed: number;
}

const SOURCE_LABELS: Record<RoutingLogEntry['source'], string> = {
  chat: '对话',
  mcp: 'MCP',
  gateway: '本机网关',
  schedule: '定时任务',
  image: '生图',
  video: '视频',
};

export function buildRoutingTopology(providers: ApiProvider[], accounts: Account[], log: RoutingLogEntry[], limit = 100): RoutingTopology {
  const nodes = new Map<string, TopologyNode>();
  const edges = new Map<string, TopologyEdge>();
  const touch = (id: string, kind: TopologyNode['kind'], label: string): TopologyNode => {
    let n = nodes.get(id);
    if (!n) {
      n = { id, kind, label, count: 0, ok: 0, failed: 0, failovers: 0 };
      nodes.set(id, n);
    }
    return n;
  };
  const touchEdge = (from: string, to: string): TopologyEdge => {
    let e = edges.get(`${from}→${to}`);
    if (!e) {
      e = { from, to, count: 0, failovers: 0, failed: 0 };
      edges.set(`${from}→${to}`, e);
    }
    return e;
  };

  const recent = log.slice(0, Math.max(1, limit));
  let failovers = 0;
  let failed = 0;
  for (const e of recent) {
    const clientId = `client:${e.source}`;
    const client = touch(clientId, 'client', SOURCE_LABELS[e.source] || e.source);
    let targetId: string;
    let targetLabel: string;
    if (e.via === 'local-studio') {
      targetId = 'local-studio';
      targetLabel = '本机工作台';
      touch(targetId, 'local-studio', targetLabel);
    } else if (e.selectedProviderId) {
      targetId = `provider:${e.selectedProviderId}`;
      const prov = providers.find((p) => p.id === e.selectedProviderId);
      targetLabel = prov?.name || e.selectedProviderName || e.selectedProviderId;
      touch(targetId, 'provider', targetLabel);
    } else if (e.selectedAccountId) {
      targetId = `account:${e.selectedAccountId}`;
      const acc = accounts.find((a) => a.id === e.selectedAccountId);
      targetLabel = acc?.name || e.selectedAccountName || e.selectedAccountId;
      touch(targetId, 'account', targetLabel);
    } else {
      targetId = 'none';
      targetLabel = '无可用目标';
      touch(targetId, 'provider', targetLabel);
    }
    if (e.selectedAccountId && e.selectedProviderId) {
      // Provider used an account pool: provider → account edge as well.
      const accId = `account:${e.selectedAccountId}`;
      const acc = accounts.find((a) => a.id === e.selectedAccountId);
      touch(accId, 'account', acc?.name || e.selectedAccountName || e.selectedAccountId);
      const pe = touchEdge(targetId, accId);
      pe.count++;
      if (e.failoverOccurred) pe.failovers++;
      if (!e.ok) pe.failed++;
    }
    const edge = touchEdge(clientId, targetId);
    edge.count++;
    if (e.failoverOccurred) edge.failovers++;
    if (!e.ok) edge.failed++;
    client.count++;
    if (e.ok) client.ok++;
    else client.failed++;
    if (e.failoverOccurred) client.failovers++;
    const target = nodes.get(targetId)!;
    target.count++;
    if (e.ok) target.ok++;
    else target.failed++;
    if (e.failoverOccurred) target.failovers++;
    if (e.failoverOccurred) failovers++;
    if (!e.ok) failed++;
  }
  const kindOrder: Record<TopologyNode['kind'], number> = { client: 0, provider: 1, account: 2, 'local-studio': 3 };
  const ordered = [...nodes.values()].sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || b.count - a.count || a.label.localeCompare(b.label));
  const edgeList = [...edges.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));
  return { nodes: ordered, edges: edgeList, total: recent.length, failovers, failed };
}

/** Compact routing log entry factory that strips any secret-looking fields (whitelist only). */
export function makeRoutingLogEntry(input: Omit<RoutingLogEntry, 'id' | 'ts'> & { id: string; ts: string }): RoutingLogEntry {
  const attempts = (input.attempts || []).slice(0, 16).map((a) => ({
    id: String(a.id || ''),
    name: String(a.name || ''),
    ok: a.ok === true,
    ...(typeof a.status === 'number' ? { status: a.status } : {}),
    ...(a.error ? { error: String(a.error).slice(0, 300) } : {}),
  }));
  return {
    id: input.id,
    ts: input.ts,
    source: input.source,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    sessionKey: input.sessionKey ? String(input.sessionKey).slice(0, 120) : null,
    strategy: input.strategy,
    requestedProviderId: input.requestedProviderId ?? null,
    selectedProviderId: input.selectedProviderId ?? null,
    selectedProviderName: input.selectedProviderName ?? null,
    selectedModel: input.selectedModel ?? null,
    selectedAccountId: input.selectedAccountId ?? null,
    selectedAccountName: input.selectedAccountName ?? null,
    sticky: input.sticky === true,
    failoverOccurred: input.failoverOccurred === true,
    failoverReason: input.failoverReason ? String(input.failoverReason).slice(0, 300) : null,
    attempts,
    retries: Math.max(0, input.retries || 0),
    ms: Math.max(0, Math.round(input.ms || 0)),
    ok: input.ok === true,
    error: input.error ? String(input.error).slice(0, 300) : null,
    via: input.via === 'local-studio' ? 'local-studio' : 'cloud',
    sideThreadId: input.sideThreadId ?? null,
  };
}
