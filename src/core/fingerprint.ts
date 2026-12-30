import type { Account, FingerprintConfig } from './types';

/**
 * Per-account browser fingerprint presets (v0.3) — for legitimate multi-account isolation only.
 * Applied in Electron (UA / timezone / Accept-Language / screen metrics) to reduce cross-account linkage.
 */

export interface FingerprintPreset {
  id: string;
  name: string;
  nameEn: string;
  userAgent: string;
  timezone: string;
  locale: string;
  screenWidth: number;
  screenHeight: number;
}

export const FINGERPRINT_PRESETS: FingerprintPreset[] = [
  {
    id: 'chrome-win',
    name: 'Chrome · Windows',
    nameEn: 'Chrome · Windows',
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    timezone: 'Asia/Shanghai',
    locale: 'zh-CN',
    screenWidth: 1920,
    screenHeight: 1080,
  },
  {
    id: 'chrome-mac',
    name: 'Chrome · macOS',
    nameEn: 'Chrome · macOS',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    timezone: 'America/Los_Angeles',
    locale: 'en-US',
    screenWidth: 1440,
    screenHeight: 900,
  },
  {
    id: 'safari-mac',
    name: 'Safari · macOS',
    nameEn: 'Safari · macOS',
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    timezone: 'America/New_York',
    locale: 'en-US',
    screenWidth: 1512,
    screenHeight: 982,
  },
  {
    id: 'chrome-linux',
    name: 'Chrome · Linux',
    nameEn: 'Chrome · Linux',
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    timezone: 'Europe/London',
    locale: 'en-GB',
    screenWidth: 1920,
    screenHeight: 1080,
  },
];

export interface ResolvedFingerprint {
  /** True when any fingerprint override or timezone alignment is active. */
  enabled: boolean;
  preset: string;
  userAgent: string | null;
  timezone: string | null;
  locale: string | null;
  screenWidth: number | null;
  screenHeight: number | null;
  /** True when timezone came from the proxy exit region alignment. */
  timezoneFromExitRegion: boolean;
}

export function isValidTimezone(tz: string): boolean {
  if (!tz || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

export function isValidLocale(locale: string): boolean {
  return /^[a-zA-Z]{2,3}([-_][a-zA-Z0-9]{2,8})*$/.test((locale || '').trim());
}

export function sanitizeUserAgent(ua: string | undefined): string | null {
  if (typeof ua !== 'string') return null;
  const s = ua.trim();
  if (!s || s.length > 512 || /[\r\n]/.test(s)) return null;
  return s;
}

export function normalizeFingerprintConfig(raw: unknown): FingerprintConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const out: FingerprintConfig = {};
  if (typeof r.enabled === 'boolean') out.enabled = r.enabled;
  if (typeof r.preset === 'string' && r.preset.trim()) out.preset = r.preset.trim().slice(0, 40);
  const ua = sanitizeUserAgent(r.userAgent as string);
  if (ua) out.userAgent = ua;
  if (typeof r.timezone === 'string' && r.timezone.trim()) {
    const tz = r.timezone.trim();
    if (isValidTimezone(tz)) out.timezone = tz;
  }
  if (typeof r.locale === 'string' && isValidLocale(r.locale)) out.locale = r.locale.trim();
  const w = Number(r.screenWidth);
  const h = Number(r.screenHeight);
  if (Number.isInteger(w) && w >= 320 && w <= 7680) out.screenWidth = w;
  if (Number.isInteger(h) && h >= 240 && h <= 4320) out.screenHeight = h;
  return Object.keys(out).length ? out : undefined;
}

export function getFingerprintPreset(id: string | undefined): FingerprintPreset | undefined {
  if (!id) return undefined;
  return FINGERPRINT_PRESETS.find((p) => p.id === id);
}

/** Resolve effective fingerprint values for an account. Returns enabled=false when nothing applies. */
export function resolveFingerprint(account: Pick<Account, 'fingerprint' | 'timezoneAlign' | 'exitTimezone'>): ResolvedFingerprint {
  const cfg = account.fingerprint || {};
  const preset = getFingerprintPreset(cfg.preset);
  const explicit = cfg.enabled === true || !!cfg.userAgent || !!cfg.timezone || !!cfg.locale || !!cfg.screenWidth || !!cfg.screenHeight;
  const alignTz = account.timezoneAlign === true && !!account.exitTimezone && isValidTimezone(account.exitTimezone);
  const timezone = cfg.timezone || preset?.timezone || null;
  const effectiveTz = alignTz ? (account.exitTimezone as string) : timezone;
  const userAgent = sanitizeUserAgent(cfg.userAgent) || (cfg.preset ? preset?.userAgent || null : null);
  const locale = (cfg.locale && isValidLocale(cfg.locale) && cfg.locale.trim()) || (cfg.preset ? preset?.locale || null : null);
  const screenWidth = cfg.screenWidth || (cfg.preset ? preset?.screenWidth || null : null);
  const screenHeight = cfg.screenHeight || (cfg.preset ? preset?.screenHeight || null : null);
  const enabled = explicit || alignTz || (!!cfg.preset && cfg.enabled !== false);
  return {
    enabled,
    preset: cfg.preset || 'custom',
    userAgent: enabled ? userAgent : null,
    timezone: enabled ? effectiveTz : null,
    locale: enabled ? locale : null,
    screenWidth: enabled ? screenWidth : null,
    screenHeight: enabled ? screenHeight : null,
    timezoneFromExitRegion: alignTz && (account.timezoneAlign === true),
  };
}

export function buildAcceptLanguage(locale: string | null): string | null {
  if (!locale) return null;
  const base = locale.replace('_', '-');
  const [lang] = base.split('-');
  if (base.includes('-')) return `${base},${lang};q=0.9,en;q=0.8`;
  return `${base},en;q=0.8`;
}

/** Generate a CSS snippet? Not needed — kept pure for renderer preview. */
export function summarizeFingerprint(r: ResolvedFingerprint): string {
  if (!r.enabled) return 'off';
  const parts: string[] = [];
  if (r.preset && r.preset !== 'custom') parts.push(r.preset);
  if (r.locale) parts.push(r.locale);
  if (r.timezone) parts.push(r.timezone);
  if (r.screenWidth && r.screenHeight) parts.push(`${r.screenWidth}×${r.screenHeight}`);
  if (r.userAgent) parts.push(r.userAgent.slice(0, 36) + '…');
  return parts.join(' · ') || 'custom';
}

/** Safe screen override: only accept positive integers within range. */
export function resolveScreenSize(r: ResolvedFingerprint): { width: number; height: number } | null {
  if (r.screenWidth && r.screenHeight) return { width: r.screenWidth, height: r.screenHeight };
  return null;
}
