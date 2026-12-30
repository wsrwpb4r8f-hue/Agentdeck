export type CookieSameSite = 'unspecified' | 'no_restriction' | 'lax' | 'strict';

export interface ImportedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: CookieSameSite;
  expirationDate?: number;
}

export interface CookieParseOptions {
  /** Domain to use when the input has no domain info (cookie header string / name-value map). */
  defaultDomain?: string;
  /** If provided, cookies outside these domains (and their subdomains) are filtered out. */
  allowedDomains?: string[];
}

export interface CookieParseResult {
  cookies: ImportedCookie[];
  warnings: string[];
  rejected: number;
  filtered: number;
  format: 'json-array' | 'json-storage-state' | 'json-map' | 'netscape' | 'header';
}

export class CookieError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CookieError';
  }
}

const MAX_COOKIES = 2000;
const MAX_VALUE_LEN = 8192;
const NAME_RE = /^[^\s;=,]+$/;

function normalizeDomain(raw: string | undefined, fallback?: string): string {
  let d = (raw || '').trim().toLowerCase();
  if (!d && fallback) d = fallback.trim().toLowerCase();
  d = d.replace(/^\.+/, '').replace(/\/+$/, '');
  if (d.startsWith('http://')) d = d.slice(7);
  if (d.startsWith('https://')) d = d.slice(8);
  const slash = d.indexOf('/');
  if (slash >= 0) d = d.slice(0, slash);
  const colon = d.indexOf(':');
  if (colon >= 0) d = d.slice(0, colon);
  return d;
}

function isValidDomain(d: string): boolean {
  if (!d || d.length > 253) return false;
  if (d === 'localhost') return true;
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d);
}

function normalizeSameSite(v: unknown): CookieSameSite {
  const s = String(v ?? '').toLowerCase().trim();
  if (s === 'no_restriction' || s === 'none') return 'no_restriction';
  if (s === 'lax') return 'lax';
  if (s === 'strict') return 'strict';
  return 'unspecified';
}

function toBool(v: unknown): boolean {
  return v === true || v === 1 || v === 'true' || v === 'True' || v === 'TRUE';
}

interface RawCookie {
  name?: unknown;
  value?: unknown;
  domain?: unknown;
  path?: unknown;
  secure?: unknown;
  httpOnly?: unknown;
  sameSite?: unknown;
  expirationDate?: unknown;
  expires?: unknown;
  expiry?: unknown;
}

function numOrUndef(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) && Number(v) > 0) return Number(v);
  return undefined;
}

function parseNetscape(text: string, opts: CookieParseOptions, result: CookieParseResult): void {
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    let httpOnly = false;
    if (line.startsWith('#HttpOnly_')) {
      httpOnly = true;
      line = line.slice('#HttpOnly_'.length);
    } else if (line.startsWith('#')) {
      continue;
    }
    const parts = line.split('\t');
    if (parts.length < 7) {
      result.rejected++;
      continue;
    }
    const [domain, , path, secure, expiry, name, ...rest] = parts;
    // The value may contain tabs in rare exports; re-join them.
    const value = rest.join('\t');
    pushCookie(
      {
        name,
        value,
        domain,
        path,
        secure: secure.toUpperCase() === 'TRUE',
        httpOnly,
        sameSite: 'unspecified',
        expirationDate: numOrUndef(expiry),
      },
      opts,
      result,
    );
  }
}

function pushCookie(raw: RawCookie, opts: CookieParseOptions, result: CookieParseResult): void {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const value = typeof raw.value === 'string' ? raw.value : typeof raw.value === 'number' ? String(raw.value) : '';
  if (!name || !NAME_RE.test(name) || name.length > 256) {
    result.rejected++;
    return;
  }
  if (value.length > MAX_VALUE_LEN || /[\r\n]/.test(value)) {
    result.rejected++;
    return;
  }
  if (result.cookies.length >= MAX_COOKIES) {
    result.rejected++;
    return;
  }
  const domain = normalizeDomain(typeof raw.domain === 'string' ? raw.domain : undefined, opts.defaultDomain);
  if (!isValidDomain(domain)) {
    result.rejected++;
    result.warnings.push(`Cookie「${name}」缺少有效域名，已跳过`);
    return;
  }
  if (opts.allowedDomains && opts.allowedDomains.length > 0) {
    const allowed = opts.allowedDomains.some((h) => {
      const host = normalizeDomain(h);
      return domain === host || domain.endsWith(`.${host}`) || host.endsWith(`.${domain}`);
    });
    if (!allowed) {
      result.filtered++;
      result.rejected++;
      return;
    }
  }
  let path = typeof raw.path === 'string' && raw.path ? raw.path : '/';
  if (!path.startsWith('/')) path = `/${path}`;
  const expirationDate = numOrUndef(raw.expirationDate) ?? numOrUndef(raw.expires) ?? numOrUndef(raw.expiry);
  const cookie: ImportedCookie = {
    name,
    value,
    domain,
    path,
    secure: toBool(raw.secure),
    httpOnly: toBool(raw.httpOnly),
    sameSite: normalizeSameSite(raw.sameSite),
  };
  if (expirationDate !== undefined) cookie.expirationDate = expirationDate;
  // Deduplicate by domain+path+name (last one wins).
  const key = `${cookie.domain}|${cookie.path}|${cookie.name}`;
  const existingIdx = result.cookies.findIndex((c) => `${c.domain}|${c.path}|${c.name}` === key);
  if (existingIdx >= 0) result.cookies[existingIdx] = cookie;
  else result.cookies.push(cookie);
}

/**
 * Parse cookies from any of: Chrome-extension JSON array, Playwright storageState JSON,
 * a { name: value } JSON map, Netscape cookies.txt, or a raw `a=b; c=d` header string.
 */
export function parseCookieImport(input: string, opts: CookieParseOptions = {}): CookieParseResult {
  const text = (input || '').trim();
  if (!text) throw new CookieError('Cookie 内容为空');
  const result: CookieParseResult = { cookies: [], warnings: [], rejected: 0, filtered: 0, format: 'header' };

  // 1) JSON formats
  if (text.startsWith('[') || text.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new CookieError('JSON 解析失败：请检查粘贴内容是否为有效 JSON');
    }
    if (Array.isArray(parsed)) {
      result.format = 'json-array';
      for (const item of parsed) {
        if (item && typeof item === 'object') pushCookie(item as RawCookie, opts, result);
        else result.rejected++;
      }
    } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as { cookies?: unknown }).cookies)) {
      result.format = 'json-storage-state';
      for (const item of (parsed as { cookies: unknown[] }).cookies) {
        if (item && typeof item === 'object') pushCookie(item as RawCookie, opts, result);
        else result.rejected++;
      }
    } else if (parsed && typeof parsed === 'object') {
      result.format = 'json-map';
      const map = parsed as Record<string, unknown>;
      if (!opts.defaultDomain) {
        throw new CookieError(
          opts.allowedDomains && opts.allowedDomains.length === 1
            ? 'JSON 为 { 名称: 值 } 格式，缺少域名，请提供默认域名'
            : 'JSON 为 { 名称: 值 } 格式，缺少域名（domain），请使用带 domain 字段的导出格式',
        );
      }
      for (const [name, value] of Object.entries(map)) {
        if (typeof value === 'string' || typeof value === 'number') {
          pushCookie({ name, value, domain: opts.defaultDomain, path: '/', secure: true, httpOnly: true, sameSite: 'unspecified' }, opts, result);
        }
      }
    }
    if (result.cookies.length === 0 && result.rejected === 0) throw new CookieError('未在 JSON 中找到任何 Cookie');
    return result;
  }

  // 2) Netscape cookies.txt (tab separated)
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const looksNetscape = lines.some((l) => l.split('\t').length >= 7);
  if (looksNetscape) {
    result.format = 'netscape';
    parseNetscape(text, opts, result);
    if (result.cookies.length === 0) throw new CookieError('未在 cookies.txt 中解析出有效 Cookie');
    return result;
  }

  // 3) Raw Cookie header string
  const fallbackDomain = opts.defaultDomain || (opts.allowedDomains && opts.allowedDomains.length === 1 ? opts.allowedDomains[0] : undefined);
  if (!fallbackDomain) throw new CookieError('无法确定 Cookie 所属域名：请提供默认域名，或使用带 domain 字段的 JSON / cookies.txt');
  result.format = 'header';
  for (const part of text.split(';')) {
    const p = part.trim();
    if (!p) continue;
    const eq = p.indexOf('=');
    if (eq <= 0) {
      result.rejected++;
      continue;
    }
    const name = p.slice(0, eq).trim();
    const value = p.slice(eq + 1).trim();
    pushCookie(
      { name, value, domain: fallbackDomain, path: '/', secure: true, httpOnly: true, sameSite: 'unspecified' },
      { ...opts, defaultDomain: fallbackDomain },
      result,
    );
  }
  if (result.cookies.length === 0) throw new CookieError('未解析出任何有效 Cookie');
  return result;
}

/** Convert to Electron Cookies.set() details (url is required by Electron). */
export function toElectronCookie(c: ImportedCookie): {
  url: string;
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite: CookieSameSite;
  expirationDate?: number;
} {
  const bare = c.domain.replace(/^\./, '');
  const details: ReturnType<typeof toElectronCookie> = {
    url: `${c.secure ? 'https' : 'http'}://${bare}${c.path.startsWith('/') ? c.path : '/c'}`,
    name: c.name,
    value: c.value,
    domain: c.domain.startsWith('.') ? c.domain : c.domain,
    path: c.path,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
  };
  if (c.expirationDate !== undefined) details.expirationDate = c.expirationDate;
  return details;
}

/** Normalize Electron cookie objects (session.cookies.get) into the export JSON shape. */
export function sanitizeCookiesForExport(
  cookies: Array<{
    name: string;
    value: string;
    domain?: string;
    path?: string;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: string;
    expirationDate?: number;
    session?: boolean;
  }>,
): Array<Record<string, unknown>> {
  return cookies
    .filter((c) => c && typeof c.name === 'string' && typeof c.value === 'string')
    .map((c) => {
      const out: Record<string, unknown> = {
        name: c.name,
        value: c.value,
        domain: c.domain || '',
        path: c.path || '/',
        secure: c.secure === true,
        httpOnly: c.httpOnly === true,
        sameSite: c.sameSite || 'unspecified',
      };
      if (c.expirationDate !== undefined) out.expirationDate = c.expirationDate;
      else if (c.session !== true) out.expirationDate = undefined;
      return out;
    });
}
