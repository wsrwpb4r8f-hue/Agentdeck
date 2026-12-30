import type { ApiProvider, AutoSwitchStrategy, ImageChannel } from './types';
import { getTextProviderPreset } from './presets';

/** Generic endpoint candidate for the auto-switch (failover) engine. */
export interface FailoverCandidate {
  id: string;
  name: string;
  /** Same group endpoints fail over to each other; falls back to same-type (kindKey) when group is empty. */
  group: string;
  kindKey: string;
  disabled?: boolean;
  cooldownUntil?: string | null;
  /** Has enough configuration to be attempted (baseUrl/model/credentials). */
  ready: boolean;
  /** Known remaining quota percent (optional; used by remaining_desc strategy). */
  quotaPercent?: number | null;
  /** Next reset timestamp (ms, optional; used by soonest_reset strategy). */
  resetAtMs?: number | null;
  /** Original position in the pool (stable tiebreak + round robin). */
  order?: number;
}

export interface AutoSwitchAttempt {
  candidateId: string;
  candidateName: string;
  ok: boolean;
  error?: string;
}

export interface AutoSwitchSwitch {
  from: { id: string; name: string };
  to: { id: string; name: string };
  reason: string;
  attempt: number;
}

export class AllEndpointsExhaustedError extends Error {
  attempts: AutoSwitchAttempt[];
  lastError?: unknown;
  constructor(message: string, attempts: AutoSwitchAttempt[], lastError?: unknown) {
    super(message);
    this.name = 'AllEndpointsExhaustedError';
    this.attempts = attempts;
    this.lastError = lastError;
  }
}

const QUOTA_ERROR_RE =
  /insufficient[_\s-]?quota|quota[_\s-]?(exceeded|exhausted|limit)|exceeded[_\s-]?(your[_\s-]?)?(current[_\s-]?)?quota|rate[_\s-]?limit|too many requests|out of credits|credit balance is too low|billing hard limit|余额不足|额度不足|配额不足|额度已用尽|超出配额|超出限额|请求过于频繁/i;

/** Decide whether an error looks like a quota / rate-limit failure that should trigger auto-switch. */
export function isQuotaFailure(err: unknown): boolean {
  if (!err) return false;
  const e = err as { status?: number; statusCode?: number; code?: string | number; type?: string; message?: string; body?: string; error?: unknown };
  const status = typeof e.status === 'number' ? e.status : typeof e.statusCode === 'number' ? e.statusCode : undefined;
  if (status === 429 || status === 402) return true;
  const code = e.code !== undefined ? String(e.code) : '';
  if (/insufficient_quota|rate_limit|quota/i.test(code)) return true;
  const text = [e.message, e.body, typeof e.type === 'string' ? e.type : ''].filter(Boolean).join(' ');
  return QUOTA_ERROR_RE.test(text);
}

export interface SelectOptions {
  now: Date;
  strategy: AutoSwitchStrategy;
  /** Candidates already attempted / excluded. */
  excludeIds?: string[];
  /** round_robin cursor: id used last. */
  lastUsedId?: string | null;
  /** Ignore cooldown/disabled? (false by default: cooled-down endpoints are skipped and auto-recover when now >= cooldownUntil) */
  pure?: boolean;
}

export function isCoolingDown(c: Pick<FailoverCandidate, 'cooldownUntil'>, now: Date): boolean {
  if (!c.cooldownUntil) return false;
  const ms = Date.parse(c.cooldownUntil);
  return Number.isFinite(ms) && ms > now.getTime();
}

/** Pure selection function: skip disabled / cooled-down / unready / excluded candidates, then apply strategy. */
export function selectCandidate<C extends FailoverCandidate>(pool: C[], opts: SelectOptions): C | null {
  const exclude = new Set(opts.excludeIds || []);
  const eligible = pool
    .map((c, index) => ({ c, index: c.order ?? index }))
    .filter(({ c }) => !c.disabled && c.ready && !exclude.has(c.id) && !isCoolingDown(c, opts.now));
  if (eligible.length === 0) return null;

  if (opts.strategy === 'round_robin') {
    const ordered = pool
      .map((c, index) => ({ c, index: c.order ?? index }))
      .sort((a, b) => a.index - b.index);
    const cursor = opts.lastUsedId ? ordered.findIndex(({ c }) => c.id === opts.lastUsedId) : -1;
    for (let step = 1; step <= ordered.length; step++) {
      const item = ordered[(cursor + step + ordered.length) % ordered.length];
      if (eligible.some((e) => e.c.id === item.c.id)) return item.c;
    }
    return eligible[0].c;
  }

  const sorted = [...eligible].sort((a, b) => {
    const x = a.c;
    const y = b.c;
    if (opts.strategy === 'soonest_reset') {
      const rx = x.resetAtMs ?? null;
      const ry = y.resetAtMs ?? null;
      if (rx !== null && ry !== null && rx !== ry) return rx - ry;
      if (rx !== null && ry === null) return -1;
      if (rx === null && ry !== null) return 1;
      const px = x.quotaPercent ?? -1;
      const py = y.quotaPercent ?? -1;
      if (py !== px) return py - px;
      return a.index - b.index;
    }
    // remaining_desc (default)
    const px = x.quotaPercent ?? -1;
    const py = y.quotaPercent ?? -1;
    if (py !== px) return py - px;
    const rx = x.resetAtMs ?? Number.MAX_SAFE_INTEGER;
    const ry = y.resetAtMs ?? Number.MAX_SAFE_INTEGER;
    if (rx !== ry) return rx - ry;
    return a.index - b.index;
  });
  return sorted[0].c;
}

export interface AutoSwitchRunOptions<C extends FailoverCandidate, T> {
  pool: C[];
  startId: string;
  strategy: AutoSwitchStrategy;
  /** Max number of switches after the first attempt (0 = never switch). */
  maxRetries: number;
  cooldownMs: number;
  now?: () => Date;
  attempt: (candidate: C, attemptNumber: number) => Promise<T>;
  onSwitch?: (info: { from: C; to: C; reason: string; attempt: number }) => void | Promise<void>;
  onCooldown?: (candidate: C, untilIso: string, reason: string) => void | Promise<void>;
  isQuotaError?: (err: unknown) => boolean;
  lastUsedId?: string | null;
}

export interface AutoSwitchOutcome<C, T> {
  result: T;
  used: C;
  attempts: AutoSwitchAttempt[];
  switches: AutoSwitchSwitch[];
}

/**
 * Run `attempt` against the start endpoint; on quota errors mark it cooling down and
 * automatically switch to the next eligible endpoint in the pool (bounded by maxRetries).
 */
export async function runWithAutoSwitch<C extends FailoverCandidate, T>(opts: AutoSwitchRunOptions<C, T>): Promise<AutoSwitchOutcome<C, T>> {
  const nowFn = opts.now || (() => new Date());
  const quotaCheck = opts.isQuotaError || isQuotaFailure;
  const attempts: AutoSwitchAttempt[] = [];
  const switches: AutoSwitchSwitch[] = [];
  const pool = opts.pool.length > 0 ? opts.pool : [];
  if (pool.length === 0) throw new AllEndpointsExhaustedError('没有可用的端点', attempts);
  let current = pool.find((c) => c.id === opts.startId) || pool[0];
  const excluded = new Set<string>();
  let retries = 0;
  let lastError: unknown;

  while (true) {
    try {
      const result = await opts.attempt(current, attempts.length + 1);
      attempts.push({ candidateId: current.id, candidateName: current.name, ok: true });
      return { result, used: current, attempts, switches };
    } catch (err) {
      const message = (err as Error)?.message || String(err);
      attempts.push({ candidateId: current.id, candidateName: current.name, ok: false, error: message });
      if (!quotaCheck(err)) throw err;
      lastError = err;
      if ((err as { name?: string })?.name === 'AbortError') throw err;

      const now = nowFn();
      const untilIso = new Date(now.getTime() + Math.max(0, opts.cooldownMs)).toISOString();
      if (opts.onCooldown) await opts.onCooldown(current, untilIso, message);
      excluded.add(current.id);
      if (retries >= opts.maxRetries) break;

      const next = selectCandidate(pool, {
        now,
        strategy: opts.strategy,
        excludeIds: [...excluded],
        lastUsedId: current.id,
      });
      if (!next) break;
      retries += 1;
      const sw: AutoSwitchSwitch = {
        from: { id: current.id, name: current.name },
        to: { id: next.id, name: next.name },
        reason: message,
        attempt: retries,
      };
      switches.push(sw);
      if (opts.onSwitch) await opts.onSwitch({ from: current, to: next, reason: message, attempt: retries });
      current = next;
    }
  }

  const tried = attempts.map((a) => a.candidateName).join(' → ');
  const lastMessage = (lastError as { message?: string } | undefined)?.message;
  const detail = lastMessage ? `；最后错误：${lastMessage}` : '';
  throw new AllEndpointsExhaustedError(`全部端点均已触发限额或无可用备用端点（已尝试：${tried}${detail}）`, attempts, lastError);
}

// ---------- Pools from AgentDeck data ----------

export function providerReady(p: ApiProvider): boolean {
  const preset = getTextProviderPreset(p.presetId);
  const hasKey = preset?.keyless === true || (p.apiKey || '').trim().length > 0;
  return !!(p.baseUrl || '').trim() && !!(p.model || '').trim() && hasKey;
}

export function providerPoolKey(p: ApiProvider): string {
  return (p.group || '').trim() ? `group:${p.group!.trim()}` : `preset:${p.presetId}`;
}

export function providerToCandidate(p: ApiProvider, index: number): FailoverCandidate {
  return {
    id: p.id,
    name: p.name,
    group: (p.group || '').trim(),
    kindKey: p.presetId,
    disabled: p.disabled === true,
    cooldownUntil: p.cooldownUntil || null,
    ready: providerReady(p),
    quotaPercent: null,
    resetAtMs: null,
    order: index,
  };
}

/** Build the failover pool for a provider: same explicit group, else same preset type (always includes start). */
export function buildProviderPool(providers: ApiProvider[], start: ApiProvider): ApiProvider[] {
  const key = providerPoolKey(start);
  const same = providers.filter((p) => providerPoolKey(p) === key);
  if (!same.some((p) => p.id === start.id)) same.unshift(start);
  return same;
}

export function imageChannelReady(c: ImageChannel): boolean {
  if (!(c.baseUrl || '').trim()) return false;
  if (c.kind === 'pollinations') return true;
  if (!(c.model || '').trim()) return false;
  return (c.apiKey || '').trim().length > 0;
}

export function imageChannelPoolKey(c: ImageChannel): string {
  return (c.group || '').trim() ? `group:${c.group!.trim()}` : `kind:${c.kind}`;
}

export function imageChannelToCandidate(c: ImageChannel, index: number): FailoverCandidate {
  return {
    id: c.id,
    name: c.name,
    group: (c.group || '').trim(),
    kindKey: c.kind,
    disabled: c.disabled === true,
    cooldownUntil: c.cooldownUntil || null,
    ready: imageChannelReady(c),
    quotaPercent: null,
    resetAtMs: null,
    order: index,
  };
}

export function buildImageChannelPool(channels: ImageChannel[], start: ImageChannel): ImageChannel[] {
  const key = imageChannelPoolKey(start);
  const same = channels.filter((c) => imageChannelPoolKey(c) === key);
  if (!same.some((c) => c.id === start.id)) same.unshift(start);
  return same;
}
