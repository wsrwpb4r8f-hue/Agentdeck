import type { Account, PlatformQuotaSummary, QuotaState } from '../../core/types';
import { getPlatformPreset } from '../../core/presets';

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function toLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function fromLocalInput(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function formatTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 1 });
  return String(Math.round(n * 100) / 100);
}

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function maskSecret(secret: string, visible = 4): string {
  const s = (secret || '').trim();
  if (!s) return '';
  if (s.length <= visible + 3) return '•'.repeat(Math.min(8, s.length));
  return `${s.slice(0, 3)}••••••${s.slice(-visible)}`;
}

export function platformLabel(platformId: string, fallback: string | undefined, lang: 'zh' | 'en'): string {
  const p = getPlatformPreset(platformId);
  if (p) return lang === 'en' ? p.nameEn : p.name;
  return fallback || (lang === 'en' ? 'Custom site' : '自定义 AI 网址');
}

export function platformColor(platformId: string): string {
  return getPlatformPreset(platformId)?.color || '#64748b';
}

export function stateBadge(q: QuotaState, t: (k: string) => string): { text: string; cls: string } {
  switch (q.state) {
    case 'ok':
      return { text: q.percent !== null ? `${q.percent}%` : t('quota.state.ok'), cls: 'badge ok' };
    case 'low':
      return { text: t('quota.state.low'), cls: 'badge warn' };
    case 'empty':
      return { text: t('quota.state.empty'), cls: 'badge danger' };
    case 'due':
      return { text: t('quota.state.due'), cls: 'badge accent' };
    default:
      return { text: t('quota.state.unknown'), cls: 'badge muted' };
  }
}

export function buildLaunchInfo(acc: Account, lang: 'zh' | 'en'): string {
  const platform = platformLabel(acc.platformId, acc.platformName, lang);
  const lines = [
    `${lang === 'en' ? 'Account' : '账号'}: ${acc.name}`,
    `${lang === 'en' ? 'Platform' : '平台'}: ${platform} (${acc.platformId})`,
    `URL: ${acc.url}`,
    `${lang === 'en' ? 'Group' : '分组'}: ${acc.group || '—'}`,
    `${lang === 'en' ? 'Tags' : '标签'}: ${acc.tags.length ? acc.tags.join(', ') : '—'}`,
    `${lang === 'en' ? 'Session partition' : 'Session 隔离分区'}: persist:${acc.id}`,
    `${lang === 'en' ? 'Proxy' : '代理'}: ${acc.proxy || (lang === 'en' ? 'direct' : '直连')}`,
    `${lang === 'en' ? 'Quota' : '额度'}: ${acc.quotaRemaining ?? '—'} / ${acc.quotaTotal ?? '—'} ${acc.quotaUnit}`,
    `${lang === 'en' ? 'Quota reset at' : '重置时间'}: ${acc.quotaResetAt ? formatTime(acc.quotaResetAt) : '—'}`,
    `${lang === 'en' ? 'Note' : '备注'}: ${acc.note || '—'}`,
    `AgentDeck ${lang === 'en' ? 'internal page' : '启动信息'}: account deck → ${platform}`,
  ];
  return lines.join('\n');
}

export function summaryTitle(s: PlatformQuotaSummary, lang: 'zh' | 'en'): string {
  return lang === 'en' ? s.platformNameEn : s.platformName;
}

export function downloadText(filename: string, text: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

import type { SwitchResult } from '../../core/host';
import type { Lang, Translator } from '../i18n';

const REASON_EN: Record<string, string> = {
  额度已用完: 'quota exhausted',
  '额度已用完/限额': 'quota exhausted / limit hit',
  手动切换: 'manual switch',
  '额度不足 / 手动切换': 'low quota / manual switch',
  触发限额: 'quota limit hit',
  额度不足: 'low quota',
  '原端点冷却中，自动改用备用端点': 'primary endpoint cooling down, using backup',
};

export function switchMessage(sw: SwitchResult, lang: Lang, t: Translator): string {
  if (lang === 'zh') return sw.message;
  const from = sw.from?.name;
  const to = sw.to?.name;
  const reason = REASON_EN[sw.reason] || sw.reason;
  if (to && from) return t('quota.switchedFromTo', { from, to, reason });
  if (to) return t('quota.switchedTo', { to, reason });
  return t('quota.noOther');
}

export function translateReason(reason: string, lang: Lang): string {
  return lang === 'en' ? REASON_EN[reason] || reason : reason;
}

export function capCountdown(ms: number | null, lang: Lang): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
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

export function clockTime(iso: string | null, lang: Lang): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const hh = pad2(d.getHours());
  const mm = pad2(d.getMinutes());
  if (lang === 'en') return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hh}:${mm}`;
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? `${hh}:${mm}` : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hh}:${mm}`;
}

/** Renderer-safe proxy masking (no node imports). */
export function maskProxy(input: string): string {
  const raw = (input || '').trim();
  if (!raw) return '';
  try {
    const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
    const u = new URL(normalized);
    const auth = u.username ? `${encodeURIComponent(u.username)}:***@` : '';
    return `${u.protocol.replace(':', '')}://${auth}${u.host}`;
  } catch {
    return raw.replace(/:\/\/([^:@/]+):([^@/]+)@/, '://$1:***@');
  }
}
