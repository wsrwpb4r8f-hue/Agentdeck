import type { Account, ApiProvider, QuotaAdapter, QuotaProbeConfig } from './types';
import { PLATFORM_PRESETS } from './presets';
import { queryProviderBalance } from './balance';

/**
 * Honest, read-only quota probing (v0.2).
 *
 * Rules:
 * - Only user-configured read-only HTTP/JSON GET endpoints, official provider balance APIs, or manual entry.
 * - NEVER scrape private web protocols or fabricate quota numbers for Muse / Hark / ChatGPT etc.
 * - Platforms without a verified public read-only quota API stay `supported: false` with a clear reason.
 * - Failures never overwrite existing quota values; they only record the error + timestamp.
 */

export function extractJsonPath(root: unknown, rawPath: string | undefined | null): unknown {
  if (rawPath === undefined || rawPath === null) return undefined;
  let path = String(rawPath).trim();
  if (!path) return undefined;
  if (path.startsWith('$')) path = path.slice(1);
  if (path.startsWith('.')) path = path.slice(1);
  if (!path) return root;
  // Normalize bracket notation: data[0] -> data.0 ; data["a.b"] -> "a.b"
  const tokens: string[] = [];
  let i = 0;
  let buf = '';
  const pushBuf = () => {
    if (buf.length > 0) {
      tokens.push(buf);
      buf = '';
    }
  };
  while (i < path.length) {
    const ch = path[i];
    if (ch === '.') {
      pushBuf();
      i++;
    } else if (ch === '[') {
      pushBuf();
      const end = path.indexOf(']', i);
      if (end < 0) return undefined;
      let inner = path.slice(i + 1, end).trim();
      if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
        inner = inner.slice(1, -1);
      }
      tokens.push(inner);
      i = end + 1;
    } else {
      buf += ch;
      i++;
    }
  }
  pushBuf();
  let cur: unknown = root;
  for (const tk of tokens) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const idx = Number(tk);
      if (!Number.isInteger(idx) || idx < 0 || idx >= cur.length) return undefined;
      cur = cur[idx];
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[tk];
    } else {
      return undefined;
    }
  }
  return cur;
}

function toNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim().replace(/,/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function parseResetAtValue(v: unknown, format: QuotaProbeConfig['resetFormat'] = 'iso'): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' || (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()))) {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    const ms = format === 'unix_ms' || n > 1e12 ? n : n * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

export interface JsonProbeEvaluation {
  ok: boolean;
  remaining?: number | null;
  total?: number | null;
  resetAt?: string | null;
  unit?: string;
  error?: string;
}

/** Evaluate a user-configured JSON probe rule against a parsed JSON body. Never fabricates numbers. */
export function evaluateJsonProbe(config: QuotaProbeConfig, json: unknown): JsonProbeEvaluation {
  if (!config.remainingPath || !config.remainingPath.trim()) {
    return { ok: false, error: '未配置 remainingPath（剩余额度 JSON 路径）' };
  }
  const rawRemaining = extractJsonPath(json, config.remainingPath);
  if (rawRemaining === undefined || rawRemaining === null) {
    return { ok: false, error: `响应中找不到 remainingKey 路径：${config.remainingPath}` };
  }
  const scale = typeof config.scale === 'number' && Number.isFinite(config.scale) && config.scale > 0 ? config.scale : 1;
  const remainingNum = toNum(rawRemaining);
  if (remainingNum === null) return { ok: false, error: `remainingPath 不是数字：${String(rawRemaining).slice(0, 60)}` };
  const remaining = Math.max(0, Math.round(remainingNum * scale * 10000) / 10000);

  let total: number | null = null;
  if (config.totalPath && config.totalPath.trim()) {
    const rawTotal = extractJsonPath(json, config.totalPath);
    if (rawTotal !== undefined && rawTotal !== null) {
      const n = toNum(rawTotal);
      if (n !== null && n > 0) total = Math.round(n * scale * 10000) / 10000;
    }
  }
  let resetAt: string | null = null;
  if (config.resetAtPath && config.resetAtPath.trim()) {
    const rawReset = extractJsonPath(json, config.resetAtPath);
    resetAt = parseResetAtValue(rawReset, config.resetFormat || 'iso');
  }
  return { ok: true, remaining, total, resetAt, unit: config.unit?.trim() || undefined };
}

export interface QuotaProbeContext {
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  now?: Date;
  timeoutMs?: number;
  /** All providers, used by provider-balance to resolve the linked provider. */
  providers?: ApiProvider[];
}

export type QuotaProbeStatus = 'updated' | 'unsupported' | 'error' | 'manual';

export interface QuotaProbeOutcome {
  ok: boolean;
  status: QuotaProbeStatus;
  supported: boolean;
  adapterId: string;
  checkedAt: string;
  remaining?: number | null;
  total?: number | null;
  resetAt?: string | null;
  unit?: string;
  message: string;
  error?: string;
}

function errText(err: unknown): string {
  const e = err as { name?: string; message?: string };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || /aborted|timeout/i.test(e?.message || '')) return '探针请求超时';
  return e?.message || String(err);
}

const FORBIDDEN_HEADER = /[\r\n]/;

/** Run a read-only HTTP GET JSON probe configured by the user. */
async function probeHttpJson(account: Account, config: QuotaProbeConfig, ctx: QuotaProbeContext): Promise<QuotaProbeOutcome> {
  const checkedAt = (ctx.now || new Date()).toISOString();
  const adapterId = 'http-json';
  const url = (config.url || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: '未配置探针 URL（需以 http:// 或 https:// 开头）', error: '未配置探针 URL' };
  }
  const headers: Record<string, string> = { Accept: 'application/json' };
  for (const [k, v] of Object.entries(config.headers || {})) {
    if (!k || FORBIDDEN_HEADER.test(k) || FORBIDDEN_HEADER.test(String(v))) {
      return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: '探针请求头包含非法字符', error: '非法请求头' };
    }
    headers[k] = String(v);
  }
  const timeoutMs = ctx.timeoutMs ?? 8000;
  try {
    const res = await ctx.fetchImpl(url, { method: 'GET', headers, signal: ctx.signal ?? AbortSignal.timeout(timeoutMs) });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const msg = `探针请求失败：HTTP ${res.status}${text ? ` ${text.slice(0, 120)}` : ''}`;
      return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: msg, error: `HTTP ${res.status}` };
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: '探针失败：响应不是有效 JSON', error: 'not json' };
    }
    const ev = evaluateJsonProbe(config, json);
    if (!ev.ok) {
      return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: `探针失败：${ev.error}`, error: ev.error };
    }
    return {
      ok: true,
      status: 'updated',
      supported: true,
      adapterId,
      checkedAt,
      remaining: ev.remaining ?? null,
      total: ev.total ?? null,
      resetAt: ev.resetAt ?? null,
      unit: ev.unit,
      message: `已通过自定义只读探针更新额度：${ev.remaining}${ev.total !== null ? ` / ${ev.total}` : ''}`,
    };
  } catch (err) {
    const msg = `探针失败：${errText(err)}`;
    return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: msg, error: errText(err) };
  }
}

/** Reuse official read-only provider balance APIs (DeepSeek / Kimi / OpenRouter / SiliconFlow) for a linked endpoint. */
async function probeProviderBalance(account: Account, config: QuotaProbeConfig, ctx: QuotaProbeContext): Promise<QuotaProbeOutcome> {
  const checkedAt = (ctx.now || new Date()).toISOString();
  const adapterId = 'provider-balance';
  if (!config.providerId) {
    return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: '未关联 API 端点（请在探针设置中选择一个已配置的端点）', error: '未关联 API 端点' };
  }
  const provider = (ctx.providers || []).find((p) => p.id === config.providerId);
  if (!provider) {
    return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: '关联的 API 端点不存在', error: '端点不存在' };
  }
  const res = await queryProviderBalance(provider, { fetchImpl: ctx.fetchImpl, signal: ctx.signal });
  if (!res.supported) {
    return { ok: false, status: 'unsupported', supported: false, adapterId, checkedAt, message: res.text, error: res.text };
  }
  if (!res.ok || typeof res.amount !== 'number') {
    return { ok: false, status: 'error', supported: true, adapterId, checkedAt, message: res.text, error: res.error || res.text };
  }
  const currency = res.currency || 'USD';
  return {
    ok: true,
    status: 'updated',
    supported: true,
    adapterId,
    checkedAt,
    remaining: Math.round(res.amount * 10000) / 10000,
    total: null,
    resetAt: null,
    unit: currency,
    message: `已通过官方余额接口更新：${currency} ${res.amount}（账号：${account.name}）`,
  };
}

function nativeProbe(platformId: string, platformName: string, platformNameEn: string): QuotaAdapter {
  return {
    id: `probe-${platformId}`,
    label: `${platformName} 原生额度探针（未提供公开只读接口）`,
    labelEn: `${platformNameEn} native quota probe (no verified public read-only API)`,
    kind: 'probe',
    supported: false,
    platformIds: [platformId],
    description:
      `未找到 ${platformName} 经核实的公开只读额度 API。AgentDeck 不抓取私有协议、不伪造额度：` +
      `请手动记录，或为该账号配置「自定义 HTTP/JSON 只读探针」/「关联官方余额 API」。`,
    descriptionEn:
      `No verified public read-only quota API exists for ${platformName}. AgentDeck never scrapes private protocols ` +
      `or fabricates quota — enter it manually, or configure a custom HTTP/JSON read-only probe / linked balance API.`,
  };
}

/** Full adapter registry (v0.2/v0.3): manual + generic read-only probe + linked official balance + honest native placeholders. */
export function probeAdapters(): QuotaAdapter[] {
  const allPlatformIds = PLATFORM_PRESETS.map((p) => p.id);
  const manual: QuotaAdapter = {
    id: 'manual',
    label: '手动记录',
    labelEn: 'Manual entry',
    kind: 'manual',
    supported: true,
    platformIds: allPlatformIds,
    description:
      '在额度看板或账号编辑中手动更新剩余额度与重置时间。数值完全来自你的记录，不做任何猜测或后台抓取。',
    descriptionEn:
      'Update remaining quota and reset time manually. Values come only from what you record — no guessing or background scraping.',
  };
  const httpJson: QuotaAdapter = {
    id: 'http-json',
    label: '自定义 HTTP/JSON 只读探针',
    labelEn: 'Custom HTTP/JSON read-only probe',
    kind: 'probe',
    supported: true,
    platformIds: [],
    description:
      '为任意账号配置一个只读 GET JSON 接口与 JSON 路径（如 data.remaining），点击刷新时读取并更新额度；失败时保留原值并显示错误。',
    descriptionEn:
      'Configure a read-only GET JSON endpoint and JSON paths (e.g. data.remaining). Refresh reads it and updates quota; failures keep old values and show the error.',
    refresh: async (account, ctx) => {
      const out = await probeHttpJson(account, account.quotaProbe || {}, { ...ctx, providers: [] });
      if (!out.ok) throw new Error(out.error || out.message);
      return { quotaRemaining: out.remaining ?? null, quotaTotal: out.total ?? null, quotaResetAt: out.resetAt ?? null };
    },
  };
  const providerBalance: QuotaAdapter = {
    id: 'provider-balance',
    label: '复用官方 API 余额接口',
    labelEn: 'Linked official API balance',
    kind: 'api',
    supported: true,
    platformIds: ['deepseek', 'kimi', 'openrouter', 'siliconflow'],
    description:
      '关联一个已配置的 API 端点，复用其官方只读余额接口（DeepSeek / Kimi / OpenRouter / SiliconFlow）。仅读取余额，不消耗额度。',
    descriptionEn:
      'Link a configured API endpoint and reuse its official read-only balance API (DeepSeek / Kimi / OpenRouter / SiliconFlow). Read-only.',
  };
  const natives = PLATFORM_PRESETS.map((p) => nativeProbe(p.id, p.name, p.nameEn));
  return [manual, httpJson, providerBalance, ...natives];
}

export function getAdapterById(id: string | undefined | null): QuotaAdapter | undefined {
  return probeAdapters().find((a) => a.id === id);
}

/** Pick the effective adapter for an account (explicit config → platform native probe if supported → manual). */
export function resolveQuotaAdapter(account: Account): { adapter: QuotaAdapter; reason?: string } {
  const cfg = account.quotaProbe || {};
  if (cfg.adapterId) {
    const explicit = getAdapterById(cfg.adapterId);
    if (explicit) return { adapter: explicit };
  }
  if (cfg.url && cfg.remainingPath) {
    const generic = getAdapterById('http-json');
    if (generic) return { adapter: generic };
  }
  const native = getAdapterById(`probe-${account.platformId}`);
  if (native && native.supported) return { adapter: native };
  const manual = getAdapterById('manual') as QuotaAdapter;
  if (cfg.adapterId && cfg.adapterId !== 'manual') {
    return { adapter: manual, reason: cfg.adapterId.startsWith('probe-') ? 'native_unsupported' : 'unknown_adapter' };
  }
  return { adapter: manual, reason: 'manual' };
}

/**
 * Run the honest read-only quota probe for one account.
 * Never mutates the account; the caller (host) applies the outcome.
 */
export async function runQuotaProbe(account: Account, ctx: QuotaProbeContext): Promise<QuotaProbeOutcome> {
  const checkedAt = (ctx.now || new Date()).toISOString();
  const cfg = account.quotaProbe || {};
  const { adapter, reason } = resolveQuotaAdapter(account);
  if (!adapter.supported) {
    return {
      ok: false,
      status: 'unsupported',
      supported: false,
      adapterId: adapter.id,
      checkedAt,
      message: adapter.description,
      error: 'unsupported',
    };
  }
  if (adapter.id === 'manual') {
    if (reason === 'native_unsupported') {
      const native = getAdapterById(`probe-${account.platformId}`);
      return {
        ok: false,
        status: 'unsupported',
        supported: false,
        adapterId: native?.id || `probe-${account.platformId}`,
        checkedAt,
        message: native?.description || '该平台没有经核实的公开只读额度接口；请手动记录或配置自定义只读探针。',
        error: 'unsupported',
      };
    }
    return {
      ok: false,
      status: 'manual',
      supported: true,
      adapterId: 'manual',
      checkedAt,
      message: '当前为手动记录模式：请更新额度，或在账号编辑中配置只读探针。',
    };
  }
  if (adapter.id === 'http-json') {
    return probeHttpJson(account, cfg, ctx);
  }
  if (adapter.id === 'provider-balance') {
    return probeProviderBalance(account, cfg, ctx);
  }
  return {
    ok: false,
    status: 'unsupported',
    supported: false,
    adapterId: adapter.id,
    checkedAt,
    message: adapter.description,
    error: 'unsupported',
  };
}
