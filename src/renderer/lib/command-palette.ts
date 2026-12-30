import type { AppData, ModeId } from '../../core/types';
import { PLATFORM_PRESETS } from '../../core/presets';

/** Command palette (v0.2): pure search / ranking / action building — no DOM, unit-testable in Node. */

export type PaletteNav = 'overview' | 'accounts' | 'studio' | 'canvas' | 'usage' | 'schedules' | 'templates' | 'notes' | 'settings';
export type PaletteCategory = 'view' | 'account' | 'platform' | 'studio' | 'note' | 'template' | 'action';

export type PaletteAction =
  | { type: 'nav'; nav: PaletteNav }
  | { type: 'openAccount'; accountId: string }
  | { type: 'autoSwitch'; platformId: string }
  | { type: 'studio'; tab: 'chat' | 'image' | 'endpoints' | 'saved'; mode?: ModeId }
  | { type: 'openNote'; noteId: string }
  | { type: 'template'; templateId: string }
  | { type: 'refreshQuota'; accountId?: string }
  | { type: 'openQuota'; accountId: string };

export interface PaletteItem {
  id: string;
  category: PaletteCategory;
  icon: string;
  label: string;
  sublabel?: string;
  keywords: string[];
  action: PaletteAction;
}

export interface PaletteHandlers {
  nav: (nav: PaletteNav) => void;
  openAccount: (accountId: string) => void;
  autoSwitch: (platformId: string) => void;
  openStudio: (tab: 'chat' | 'image' | 'endpoints' | 'saved', mode?: ModeId) => void;
  openNote: (noteId: string) => void;
  applyTemplate: (templateId: string) => void;
  refreshQuota: (accountId?: string) => void;
  openQuota?: (accountId: string) => void;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

const VIEWS: Array<{ nav: PaletteNav; icon: string }> = [
  { nav: 'overview', icon: '📊' },
  { nav: 'accounts', icon: '🗂️' },
  { nav: 'studio', icon: '🧪' },
  { nav: 'usage', icon: '📈' },
  { nav: 'canvas', icon: '🎬' },
  { nav: 'schedules', icon: '⏰' },
  { nav: 'templates', icon: '📝' },
  { nav: 'notes', icon: '📒' },
  { nav: 'settings', icon: '⚙️' },
];

/** Build searchable palette items from app state. */
export function buildPaletteItems(state: AppData, lang: 'zh' | 'en', t: T): PaletteItem[] {
  const items: PaletteItem[] = [];
  for (const v of VIEWS) {
    items.push({
      id: `nav:${v.nav}`,
      category: 'view',
      icon: v.icon,
      label: t(`palette.view.${v.nav}`),
      sublabel: t('palette.cat.view'),
      keywords: [v.nav, 'view', '跳转', '页面'],
      action: { type: 'nav', nav: v.nav },
    });
  }

  for (const acc of state.accounts) {
    const pname = acc.platformName || acc.platformId;
    items.push({
      id: `account:${acc.id}`,
      category: 'account',
      icon: '🌐',
      label: t('palette.account.open', { name: acc.name }),
      sublabel: `${pname}${acc.priority ? ' · ⭐' : ''}${acc.group ? ` · ${acc.group}` : ''}`,
      keywords: [acc.name, acc.platformName || '', acc.platformId, acc.group, ...acc.tags, acc.note || ''],
      action: { type: 'openAccount', accountId: acc.id },
    });
    items.push({
      id: `quota:${acc.id}`,
      category: 'action',
      icon: '✏️',
      label: t('palette.account.updateQuota', { name: acc.name }),
      sublabel: pname,
      keywords: [acc.name, 'quota', '额度', '更新'],
      action: { type: 'openQuota', accountId: acc.id },
    });
  }

  const platformsWithAccounts = new Set(state.accounts.map((a) => a.platformId));
  for (const p of PLATFORM_PRESETS) {
    const count = state.accounts.filter((a) => a.platformId === p.id).length;
    if (!platformsWithAccounts.has(p.id) && count === 0) continue;
    items.push({
      id: `switch:${p.id}`,
      category: 'platform',
      icon: '⚡',
      label: t('palette.platform.switch', { platform: lang === 'en' ? p.nameEn : p.name }),
      sublabel: t('palette.platform.count', { n: count }),
      keywords: [p.id, p.name, p.nameEn, 'switch', '选号', '切号', 'auto'],
      action: { type: 'autoSwitch', platformId: p.id },
    });
  }

  items.push(
    {
      id: 'studio:chat:broadcast',
      category: 'studio',
      icon: '📣',
      label: t('palette.studio.broadcast'),
      sublabel: t('studio.mode.broadcast.name'),
      keywords: ['broadcast', 'group', '群发', 'chat'],
      action: { type: 'studio', tab: 'chat', mode: 'broadcast' },
    },
    {
      id: 'studio:chat:discussion',
      category: 'studio',
      icon: '🗣️',
      label: t('palette.studio.discussion'),
      sublabel: t('studio.mode.discussion.name'),
      keywords: ['discussion', '讨论', 'chat'],
      action: { type: 'studio', tab: 'chat', mode: 'discussion' },
    },
    {
      id: 'studio:chat:review',
      category: 'studio',
      icon: '🧐',
      label: t('palette.studio.review'),
      sublabel: t('studio.mode.review.name'),
      keywords: ['review', '评审', 'chat'],
      action: { type: 'studio', tab: 'chat', mode: 'review' },
    },
    {
      id: 'studio:chat:relay',
      category: 'studio',
      icon: '🔗',
      label: t('palette.studio.relay'),
      sublabel: t('studio.mode.relay.name'),
      keywords: ['relay', '接力', 'chat'],
      action: { type: 'studio', tab: 'chat', mode: 'relay' },
    },
    {
      id: 'studio:image',
      category: 'studio',
      icon: '🎨',
      label: t('palette.studio.image'),
      sublabel: t('studio.tab.image'),
      keywords: ['image', '生图', 'picture'],
      action: { type: 'studio', tab: 'image' },
    },
    {
      id: 'studio:saved',
      category: 'studio',
      icon: '🏆',
      label: t('palette.studio.saved'),
      sublabel: t('studio.tab.saved'),
      keywords: ['rating', 'leaderboard', '评分', '排行', '收藏'],
      action: { type: 'studio', tab: 'saved' },
    },
    {
      id: 'studio:endpoints',
      category: 'studio',
      icon: '🔌',
      label: t('palette.studio.endpoints'),
      sublabel: t('studio.tab.endpoints'),
      keywords: ['endpoints', 'api', '端点'],
      action: { type: 'studio', tab: 'endpoints' },
    },
    {
      id: 'action:refresh-quota-all',
      category: 'action',
      icon: '🔄',
      label: t('palette.action.refreshAllQuota'),
      sublabel: t('palette.cat.action'),
      keywords: ['refresh', 'quota', '额度', '刷新'],
      action: { type: 'refreshQuota' },
    },
  );

  for (const note of state.notes) {
    items.push({
      id: `note:${note.id}`,
      category: 'note',
      icon: '📒',
      label: t('palette.note.open', { title: note.title || t('common.untitled') }),
      sublabel: note.source || t('palette.cat.note'),
      keywords: [note.title, note.source || '', note.content.slice(0, 80)],
      action: { type: 'openNote', noteId: note.id },
    });
  }

  for (const tpl of state.templates) {
    const name = lang === 'en' && tpl.nameEn ? tpl.nameEn : tpl.name;
    items.push({
      id: `template:${tpl.id}`,
      category: 'template',
      icon: '📝',
      label: t('palette.template.apply', { name }),
      sublabel: lang === 'en' && tpl.descriptionEn ? tpl.descriptionEn : tpl.description,
      keywords: [tpl.name, tpl.nameEn || '', tpl.category, tpl.description],
      action: { type: 'template', templateId: tpl.id },
    });
  }
  return items;
}

/** Fuzzy/substring score: >0 means match. Higher is better. */
export function fuzzyScore(query: string, text: string): number {
  const q = (query || '').trim().toLowerCase();
  const s = (text || '').toLowerCase();
  if (!q) return 1;
  if (!s) return 0;
  const idx = s.indexOf(q);
  if (idx >= 0) {
    // exact substring: earlier + shorter field wins
    return 1000 - idx * 2 - Math.min(200, s.length - q.length) + (idx === 0 ? 50 : 0);
  }
  // subsequence match
  let qi = 0;
  let score = 0;
  let last = -1;
  for (let i = 0; i < s.length && qi < q.length; i++) {
    if (s[i] === q[qi]) {
      score += last === -1 ? 10 : Math.max(1, 8 - (i - last - 1));
      last = i;
      qi++;
    }
  }
  if (qi < q.length) return 0;
  return Math.max(1, score - Math.min(20, s.length - q.length));
}

export function scorePaletteItem(query: string, item: PaletteItem): number {
  const q = (query || '').trim();
  if (!q) return 1;
  let best = Math.max(fuzzyScore(q, item.label), fuzzyScore(q, item.sublabel || '') * 0.6);
  for (const kw of item.keywords || []) best = Math.max(best, fuzzyScore(q, kw) * 0.85);
  // tiny boost for shorter labels
  return best > 0 ? best + Math.max(0, 40 - item.label.length) * 0.1 : 0;
}

export function searchPaletteItems(items: PaletteItem[], query: string, limit = 60): PaletteItem[] {
  const q = (query || '').trim();
  if (!q) return items.slice(0, limit);
  const scored = items
    .map((item, order) => ({ item, score: scorePaletteItem(q, item), order }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, limit).map((x) => x.item);
}

/** Execute a palette action through injected handlers and return a description (useful for tests). */
export function executePaletteAction(action: PaletteAction, handlers: PaletteHandlers): string {
  switch (action.type) {
    case 'nav':
      handlers.nav(action.nav);
      return `nav:${action.nav}`;
    case 'openAccount':
      handlers.openAccount(action.accountId);
      return `openAccount:${action.accountId}`;
    case 'autoSwitch':
      handlers.autoSwitch(action.platformId);
      return `autoSwitch:${action.platformId}`;
    case 'studio':
      handlers.openStudio(action.tab, action.mode);
      return `studio:${action.tab}${action.mode ? `:${action.mode}` : ''}`;
    case 'openNote':
      handlers.openNote(action.noteId);
      return `openNote:${action.noteId}`;
    case 'template':
      handlers.applyTemplate(action.templateId);
      return `template:${action.templateId}`;
    case 'refreshQuota':
      handlers.refreshQuota(action.accountId);
      return `refreshQuota:${action.accountId || 'all'}`;
    case 'openQuota':
      handlers.openQuota?.(action.accountId);
      return `openQuota:${action.accountId}`;
  }
}
