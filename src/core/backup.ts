import type {
  AppData,
  ApiProvider,
  Account,
  ImageChannel,
  PromptTemplate,
  Note,
  UsageEntry,
  ModelPricing,
  AnswerRating,
  ProxyNode,
  ProxySubscription,
  VideoChannel,
  Storyboard,
  ScheduledTask,
  PluginRecord,
} from './types';
import { CryptoError, decryptJson, encryptJson, isEncryptedEnvelope, type EncryptedEnvelope } from './crypto';
import { APP_NAME, APP_VERSION } from './presets';
import { nowIso } from './util';

export const BACKUP_FORMAT = 'agentdeck-backup';

export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupError';
  }
}

export interface BackupData {
  accounts: Account[];
  providers: ApiProvider[];
  imageChannels: ImageChannel[];
  templates: PromptTemplate[];
  notes: Note[];
  /** v0.2+ optional collections (older backups may omit them). */
  usageLedger?: UsageEntry[];
  pricing?: ModelPricing[];
  ratings?: AnswerRating[];
  proxyNodes?: ProxyNode[];
  proxySubscriptions?: ProxySubscription[];
  videoChannels?: VideoChannel[];
  storyboards?: Storyboard[];
  schedules?: ScheduledTask[];
  plugins?: PluginRecord[];
  settings: {
    theme?: AppData['settings']['theme'];
    language?: AppData['settings']['language'];
    quotaWarnPercent?: number;
    defaultMode?: AppData['settings']['defaultMode'];
    autoSwitch?: AppData['settings']['autoSwitch'];
    quotaAutoRefreshMinutes?: number;
    globalShortcutEnabled?: boolean;
    globalShortcutAccelerator?: string;
    budget?: AppData['settings']['budget'];
  };
}

export interface BackupPayload {
  format: typeof BACKUP_FORMAT;
  schemaVersion: 1;
  app: typeof APP_NAME;
  appVersion: string;
  exportedAt: string;
  includesSecrets: boolean;
  data: BackupData;
}

export interface ExportOptions {
  includeSecrets?: boolean;
  password?: string;
  appVersion?: string;
}

export interface ExportResult {
  text: string;
  encrypted: boolean;
  filename: string;
  includesSecrets: boolean;
}

export interface RestoreOptions {
  password?: string;
  data: AppData;
  mode: 'merge' | 'replace';
}

export interface RestoreSummary {
  mode: 'merge' | 'replace';
  includesSecrets: boolean;
  accountsAdded: number;
  accountsUpdated: number;
  providersAdded: number;
  providersUpdated: number;
  channelsAdded: number;
  channelsUpdated: number;
  templatesAdded: number;
  templatesUpdated: number;
  notesAdded: number;
  notesUpdated: number;
  usageAdded: number;
  usageUpdated: number;
  pricingAdded: number;
  pricingUpdated: number;
  ratingsAdded: number;
  ratingsUpdated: number;
  proxyNodesAdded: number;
  proxyNodesUpdated: number;
  videoChannelsAdded: number;
  videoChannelsUpdated: number;
  storyboardsAdded: number;
  storyboardsUpdated: number;
  schedulesAdded: number;
  schedulesUpdated: number;
  pluginsAdded: number;
  pluginsUpdated: number;
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Build a sanitized backup payload. Secrets (API keys, MCP token, WebDAV credentials) are redacted unless includeSecrets. */
export function buildBackup(data: AppData, opts: ExportOptions = {}): BackupPayload {
  const includeSecrets = opts.includeSecrets === true;
  const stripProvider = (p: ApiProvider): ApiProvider => ({
    ...clone(p),
    apiKey: includeSecrets ? p.apiKey : '',
    cooldownUntil: null,
  });
  const stripChannel = (c: ImageChannel): ImageChannel => ({
    ...clone(c),
    apiKey: includeSecrets ? c.apiKey : '',
    cooldownUntil: null,
  });
  const stripVideoChannel = (c: VideoChannel): VideoChannel => ({
    ...clone(c),
    apiKey: includeSecrets ? c.apiKey : '',
  });
  return {
    format: BACKUP_FORMAT,
    schemaVersion: 1,
    app: APP_NAME,
    appVersion: opts.appVersion || APP_VERSION,
    exportedAt: nowIso(),
    includesSecrets: includeSecrets,
    data: {
      accounts: (data.accounts || []).map((a) => clone(a)),
      providers: (data.providers || []).map(stripProvider),
      imageChannels: (data.imageChannels || []).map(stripChannel),
      templates: (data.templates || []).map((t) => clone(t)),
      notes: (data.notes || []).map((n) => clone(n)),
      usageLedger: (data.usageLedger || []).map((e) => clone(e)),
      pricing: (data.pricing || []).map((p) => clone(p)),
      ratings: (data.ratings || []).map((r) => clone(r)),
      proxyNodes: (data.proxyNodes || []).map((n) => clone(n)),
      proxySubscriptions: (data.proxySubscriptions || []).map((s) => clone(s)),
      videoChannels: (data.videoChannels || []).map(stripVideoChannel),
      storyboards: (data.storyboards || []).map((s) => clone(s)),
      schedules: (data.schedules || []).map((s) => clone(s)),
      plugins: (data.plugins || []).map((p) => ({ ...clone(p), enabled: false })),
      settings: {
        theme: data.settings.theme,
        language: data.settings.language,
        quotaWarnPercent: data.settings.quotaWarnPercent,
        defaultMode: data.settings.defaultMode,
        autoSwitch: clone(data.settings.autoSwitch),
        quotaAutoRefreshMinutes: data.settings.quotaAutoRefreshMinutes ?? 0,
        globalShortcutEnabled: data.settings.globalShortcutEnabled !== false,
        globalShortcutAccelerator: data.settings.globalShortcutAccelerator,
        budget: clone(data.settings.budget),
        // NOTE: settings.sync (WebDAV URL/credentials/passphrase) is device-local and never exported.
      },
    },
  };
}

export function exportBackup(data: AppData, opts: ExportOptions = {}): ExportResult {
  const payload = buildBackup(data, opts);
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  let text: string;
  let encrypted = false;
  if (opts.password) {
    if (opts.password.length < 4) throw new BackupError('加密口令至少需要 4 个字符');
    text = JSON.stringify(encryptJson(payload, opts.password), null, 2);
    encrypted = true;
  } else {
    text = JSON.stringify(payload, null, 2);
  }
  const suffix = encrypted ? 'encrypted' : payload.includesSecrets ? 'with-secrets' : 'redacted';
  return {
    text,
    encrypted,
    filename: `agentdeck-backup-${stamp}-${suffix}.agentdeck.json`,
    includesSecrets: payload.includesSecrets,
  };
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

export function validateBackupPayload(value: unknown): BackupPayload {
  if (!value || typeof value !== 'object') throw new BackupError('备份内容为空或格式不正确');
  const p = value as Partial<BackupPayload>;
  if (p.format !== BACKUP_FORMAT) throw new BackupError('不是 AgentDeck 备份文件（缺少 format: agentdeck-backup）');
  if (p.schemaVersion !== 1) throw new BackupError(`不支持的备份版本：${String(p.schemaVersion)}`);
  const d = p.data as Partial<BackupData> | undefined;
  if (!d || typeof d !== 'object') throw new BackupError('备份文件缺少 data 字段');
  const arrays: Array<[keyof BackupData, unknown]> = [
    ['accounts', d.accounts],
    ['providers', d.providers],
    ['imageChannels', d.imageChannels ?? []],
    ['templates', d.templates],
    ['notes', d.notes],
  ];
  for (const [name, arr] of arrays) {
    if (!Array.isArray(arr)) throw new BackupError(`备份文件 data.${String(name)} 必须是数组`);
  }
  for (const optional of ['usageLedger', 'pricing', 'ratings', 'proxyNodes', 'proxySubscriptions', 'videoChannels', 'storyboards', 'schedules', 'plugins'] as const) {
    if (d[optional] !== undefined && !Array.isArray(d[optional])) throw new BackupError(`备份文件 data.${optional} 必须是数组`);
  }
  for (const a of d.accounts as Account[]) {
    if (!a || typeof a.id !== 'string' || typeof a.name !== 'string' || typeof a.url !== 'string') {
      throw new BackupError('备份中的账号记录缺少必要字段（id / name / url）');
    }
  }
  for (const prov of d.providers as ApiProvider[]) {
    if (!prov || typeof prov.id !== 'string' || typeof prov.baseUrl !== 'string') {
      throw new BackupError('备份中的 API 端点记录缺少必要字段（id / baseUrl）');
    }
  }
  for (const n of d.notes as Note[]) {
    if (!n || typeof n.id !== 'string' || !isStringArray([n.content ?? ''])) {
      throw new BackupError('备份中的笔记记录格式不正确');
    }
  }
  return p as BackupPayload;
}

export interface ParsedBackup {
  encrypted: boolean;
  payload?: BackupPayload;
  envelope?: EncryptedEnvelope;
}

export function parseBackup(text: string): ParsedBackup {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new BackupError('无法解析备份文件：不是有效的 JSON');
  }
  if (isEncryptedEnvelope(parsed)) {
    return { encrypted: true, envelope: parsed };
  }
  return { encrypted: false, payload: validateBackupPayload(parsed) };
}

function normalizeAccountDefaults(a: Partial<Account>): Account {
  const ts = nowIso();
  return {
    id: a.id as string,
    name: a.name || '未命名账号',
    platformId: a.platformId || 'custom',
    platformName: a.platformName,
    url: a.url || '',
    group: a.group || '',
    tags: Array.isArray(a.tags) ? a.tags.filter((t) => typeof t === 'string') : [],
    proxy: typeof a.proxy === 'string' ? a.proxy : '',
    quotaRemaining: typeof a.quotaRemaining === 'number' ? a.quotaRemaining : null,
    quotaTotal: typeof a.quotaTotal === 'number' ? a.quotaTotal : null,
    quotaUnit: a.quotaUnit || '次',
    quotaResetAt: a.quotaResetAt || null,
    cooldownUntil: a.cooldownUntil || null,
    disabled: a.disabled === true,
    priority: a.priority === true,
    note: a.note || '',
    createdAt: a.createdAt || ts,
    updatedAt: a.updatedAt || ts,
    lastOpenedAt: a.lastOpenedAt || null,
    quotaProbe: a.quotaProbe,
    quotaCheckedAt: a.quotaCheckedAt || null,
    quotaProbeError: a.quotaProbeError || null,
    quotaProbeAdapter: a.quotaProbeAdapter || null,
    proxyNodeId: a.proxyNodeId || null,
    exitIp: a.exitIp || null,
    exitRegion: a.exitRegion || null,
    exitTimezone: a.exitTimezone || null,
    timezoneAlign: a.timezoneAlign === true,
    fingerprint: a.fingerprint,
  };
}

function normalizePriority(data: AppData): void {
  const seen = new Set<string>();
  // Keep the most recently updated priority account per platform.
  const ordered = [...data.accounts].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  for (const a of ordered) {
    if (a.priority) {
      if (seen.has(a.platformId)) a.priority = false;
      else seen.add(a.platformId);
    }
  }
}

export function restoreBackup(text: string, opts: RestoreOptions): { data: AppData; summary: RestoreSummary } {
  const parsed = parseBackup(text);
  let payload: BackupPayload;
  if (parsed.encrypted) {
    if (!opts.password) throw new BackupError('这是加密备份，请输入导出时设置的口令');
    try {
      payload = validateBackupPayload(decryptJson<unknown>(parsed.envelope as EncryptedEnvelope, opts.password));
    } catch (err) {
      if (err instanceof BackupError) throw err;
      if (err instanceof CryptoError) throw new BackupError(err.message);
      throw err;
    }
  } else {
    payload = parsed.payload as BackupPayload;
  }

  const incoming = payload.data;
  const current = clone(opts.data);
  const summary: RestoreSummary = {
    mode: opts.mode,
    includesSecrets: payload.includesSecrets === true,
    accountsAdded: 0,
    accountsUpdated: 0,
    providersAdded: 0,
    providersUpdated: 0,
    channelsAdded: 0,
    channelsUpdated: 0,
    templatesAdded: 0,
    templatesUpdated: 0,
    notesAdded: 0,
    notesUpdated: 0,
    usageAdded: 0,
    usageUpdated: 0,
    pricingAdded: 0,
    pricingUpdated: 0,
    ratingsAdded: 0,
    ratingsUpdated: 0,
    proxyNodesAdded: 0,
    proxyNodesUpdated: 0,
    videoChannelsAdded: 0,
    videoChannelsUpdated: 0,
    storyboardsAdded: 0,
    storyboardsUpdated: 0,
    schedulesAdded: 0,
    schedulesUpdated: 0,
    pluginsAdded: 0,
    pluginsUpdated: 0,
  };

  type MergeKind =
    | 'accounts'
    | 'providers'
    | 'channels'
    | 'templates'
    | 'notes'
    | 'usage'
    | 'pricing'
    | 'ratings'
    | 'proxyNodes'
    | 'videoChannels'
    | 'storyboards'
    | 'schedules'
    | 'plugins';
  const bump = (kind: MergeKind, field: 'Added' | 'Updated') => {
    const key = `${kind}${field}` as keyof RestoreSummary;
    (summary[key] as number) = ((summary[key] as number) || 0) + 1;
  };
  const mergeById = <T extends { id: string; updatedAt?: string }>(
    target: T[],
    source: T[],
    onMerge: (existing: T, inc: T) => T,
    kind: MergeKind,
    preferNewer = false,
  ): T[] => {
    const map = new Map(target.map((x) => [x.id, x] as const));
    const order = target.map((x) => x.id);
    for (const inc of source) {
      const existing = map.get(inc.id);
      if (!existing) {
        map.set(inc.id, inc);
        order.push(inc.id);
        bump(kind, 'Added');
      } else {
        if (preferNewer && (existing.updatedAt || '') > (inc.updatedAt || '')) continue;
        map.set(inc.id, onMerge(existing, inc));
        bump(kind, 'Updated');
      }
    }
    return order.map((id) => map.get(id) as T);
  };

  const incomingAccounts = incoming.accounts.map((a) => normalizeAccountDefaults(a));
  const incomingProviders = incoming.providers.map((p) => ({
    ...p,
    apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
    cooldownUntil: null,
    createdAt: p.createdAt || nowIso(),
    updatedAt: p.updatedAt || nowIso(),
  }));
  const incomingChannels = (incoming.imageChannels || []).map((c) => ({
    ...c,
    apiKey: typeof c.apiKey === 'string' ? c.apiKey : '',
    cooldownUntil: null,
    createdAt: c.createdAt || nowIso(),
    updatedAt: c.updatedAt || nowIso(),
  }));
  const incomingTemplates = (incoming.templates || []).map((t) => ({
    ...t,
    builtin: t.builtin === true,
    createdAt: t.createdAt || nowIso(),
    updatedAt: t.updatedAt || nowIso(),
  }));
  const incomingNotes = (incoming.notes || []).map((n) => ({
    ...n,
    createdAt: n.createdAt || nowIso(),
    updatedAt: n.updatedAt || nowIso(),
  }));
  const incomingUsage = (incoming.usageLedger || []).map((e) => ({ ...e, ts: e.ts || nowIso() }));
  const incomingPricing = (incoming.pricing || []).map((p) => ({ ...p, updatedAt: p.updatedAt || nowIso() }));
  const incomingRatings = (incoming.ratings || []).map((r) => ({ ...r, updatedAt: r.updatedAt || nowIso(), createdAt: r.createdAt || nowIso() }));
  const incomingProxyNodes = (incoming.proxyNodes || []).map((n) => ({ ...n, updatedAt: n.updatedAt || nowIso(), createdAt: n.createdAt || nowIso() }));
  const incomingVideoChannels = (incoming.videoChannels || []).map((c) => ({
    ...c,
    apiKey: typeof c.apiKey === 'string' ? c.apiKey : '',
    submitPath: c.submitPath || '/video/generations',
    createdAt: c.createdAt || nowIso(),
    updatedAt: c.updatedAt || nowIso(),
  }));
  const incomingStoryboards = (incoming.storyboards || []).map((s) => ({ ...s, updatedAt: s.updatedAt || nowIso(), createdAt: s.createdAt || nowIso() }));
  const incomingSchedules = (incoming.schedules || []).map((s) => ({ ...s, updatedAt: s.updatedAt || nowIso(), createdAt: s.createdAt || nowIso() }));
  // Plugins are ALWAYS disabled on import (explicit local opt-in required after restore).
  const incomingPlugins = (incoming.plugins || []).map((p) => ({
    ...p,
    enabled: false,
    builtin: p.builtin === true,
    updatedAt: p.updatedAt || nowIso(),
    createdAt: p.createdAt || nowIso(),
  }));

  if (opts.mode === 'replace') {
    const oldProviders = new Map(current.providers.map((p) => [p.id, p] as const));
    const oldChannels = new Map(current.imageChannels.map((c) => [c.id, c] as const));
    const oldVideoChannels = new Map((current.videoChannels || []).map((c) => [c.id, c] as const));
    const oldPluginEnabled = new Map((current.plugins || []).map((p) => [p.manifest.id, p.enabled] as const));
    current.accounts = incomingAccounts;
    current.providers = incomingProviders.map((p) => ({ ...p, apiKey: p.apiKey || oldProviders.get(p.id)?.apiKey || '' }));
    current.imageChannels = incomingChannels.map((c) => ({ ...c, apiKey: c.apiKey || oldChannels.get(c.id)?.apiKey || '' }));
    current.templates = incomingTemplates;
    current.notes = incomingNotes;
    if (incoming.usageLedger) current.usageLedger = incomingUsage;
    if (incoming.pricing) current.pricing = incomingPricing;
    if (incoming.ratings) current.ratings = incomingRatings;
    if (incoming.proxyNodes) current.proxyNodes = incomingProxyNodes;
    if (incoming.proxySubscriptions) current.proxySubscriptions = incoming.proxySubscriptions.map((s) => ({ ...s }));
    if (incoming.videoChannels) {
      current.videoChannels = incomingVideoChannels.map((c) => ({ ...c, apiKey: c.apiKey || oldVideoChannels.get(c.id)?.apiKey || '' }));
    }
    if (incoming.storyboards) current.storyboards = incomingStoryboards;
    if (incoming.schedules) current.schedules = incomingSchedules;
    if (incoming.plugins) current.plugins = incomingPlugins.map((p) => ({ ...p, enabled: oldPluginEnabled.get(p.manifest.id) === true }));
    if (incoming.settings && typeof incoming.settings === 'object') {
      current.settings = {
        ...current.settings,
        theme: incoming.settings.theme ?? current.settings.theme,
        language: incoming.settings.language ?? current.settings.language,
        quotaWarnPercent:
          typeof incoming.settings.quotaWarnPercent === 'number' ? incoming.settings.quotaWarnPercent : current.settings.quotaWarnPercent,
        defaultMode: incoming.settings.defaultMode ?? current.settings.defaultMode,
        autoSwitch: { ...current.settings.autoSwitch, ...(incoming.settings.autoSwitch || {}) },
        quotaAutoRefreshMinutes:
          typeof incoming.settings.quotaAutoRefreshMinutes === 'number' ? incoming.settings.quotaAutoRefreshMinutes : current.settings.quotaAutoRefreshMinutes,
        globalShortcutEnabled:
          typeof incoming.settings.globalShortcutEnabled === 'boolean'
            ? incoming.settings.globalShortcutEnabled
            : current.settings.globalShortcutEnabled,
        globalShortcutAccelerator:
          typeof incoming.settings.globalShortcutAccelerator === 'string' && incoming.settings.globalShortcutAccelerator
            ? incoming.settings.globalShortcutAccelerator
            : current.settings.globalShortcutAccelerator,
        budget: { ...current.settings.budget, ...(incoming.settings.budget || {}) },
        // Local device secrets & cursors are never taken from a backup.
        mcpToken: current.settings.mcpToken,
        rrCursorAccounts: {},
        rrCursorProviders: {},
        sync: current.settings.sync, // WebDAV credentials stay device-local
      };
    }
    summary.accountsAdded = current.accounts.length;
    summary.providersAdded = current.providers.length;
    summary.channelsAdded = current.imageChannels.length;
    summary.templatesAdded = current.templates.length;
    summary.notesAdded = current.notes.length;
    summary.usageAdded = current.usageLedger.length;
    summary.pricingAdded = current.pricing.length;
    summary.ratingsAdded = current.ratings.length;
    summary.proxyNodesAdded = current.proxyNodes.length;
    summary.videoChannelsAdded = current.videoChannels.length;
    summary.storyboardsAdded = current.storyboards.length;
    summary.schedulesAdded = current.schedules.length;
    summary.pluginsAdded = current.plugins.length;
  } else {
    current.accounts = mergeById(
      current.accounts,
      incomingAccounts,
      (existing, inc) => ({
        ...inc,
        priority: existing.priority === true || inc.priority === true,
        cooldownUntil: existing.cooldownUntil ?? inc.cooldownUntil ?? null,
        lastOpenedAt: existing.lastOpenedAt ?? inc.lastOpenedAt ?? null,
      }),
      'accounts',
    );
    current.providers = mergeById(
      current.providers,
      incomingProviders,
      (existing, inc) => ({
        ...inc,
        // Never wipe a locally saved API key with a redacted (empty) one.
        apiKey: inc.apiKey || existing.apiKey,
        cooldownUntil: null,
      }),
      'providers',
    );
    current.imageChannels = mergeById(
      current.imageChannels,
      incomingChannels,
      (existing, inc) => ({ ...inc, apiKey: inc.apiKey || existing.apiKey, cooldownUntil: null }),
      'channels',
    );
    current.templates = mergeById(current.templates, incomingTemplates, (existing, inc) => inc, 'templates', true);
    current.notes = mergeById(
      current.notes,
      incomingNotes,
      (existing, inc) => ((inc.updatedAt || '') >= (existing.updatedAt || '') ? inc : existing),
      'notes',
    );
    current.usageLedger = mergeById(current.usageLedger || [], incomingUsage, (existing, inc) => inc, 'usage');
    current.pricing = mergeById(current.pricing || [], incomingPricing, (existing, inc) => inc, 'pricing', true);
    current.ratings = mergeById(
      current.ratings || [],
      incomingRatings,
      (existing, inc) => ((inc.updatedAt || '') >= (existing.updatedAt || '') ? inc : existing),
      'ratings',
    );
    current.proxyNodes = mergeById(current.proxyNodes || [], incomingProxyNodes, (existing, inc) => inc, 'proxyNodes', true);
    current.proxySubscriptions = mergeById(
      current.proxySubscriptions || [],
      (incoming.proxySubscriptions || []).map((s) => ({ ...s, updatedAt: s.updatedAt || nowIso(), createdAt: s.createdAt || nowIso() })),
      (existing, inc) => ((inc.updatedAt || '') >= (existing.updatedAt || '') ? inc : existing),
      'proxyNodes',
    );
    current.videoChannels = mergeById(
      current.videoChannels || [],
      incomingVideoChannels,
      (existing, inc) => ({ ...inc, apiKey: inc.apiKey || existing.apiKey }),
      'videoChannels',
    );
    current.storyboards = mergeById(current.storyboards || [], incomingStoryboards, (existing, inc) => ((inc.updatedAt || '') >= (existing.updatedAt || '') ? inc : existing), 'storyboards');
    current.schedules = mergeById(current.schedules || [], incomingSchedules, (existing, inc) => inc, 'schedules', true);
    {
      const map = new Map((current.plugins || []).map((p) => [p.manifest.id, p] as const));
      const order = (current.plugins || []).map((p) => p.manifest.id);
      for (const inc of incomingPlugins) {
        const existing = map.get(inc.manifest.id);
        if (!existing) {
          map.set(inc.manifest.id, inc);
          order.push(inc.manifest.id);
          bump('plugins', 'Added');
        } else {
          // Keep the local explicit opt-in state — backups never enable a plugin.
          map.set(inc.manifest.id, { ...inc, enabled: existing.enabled === true });
          bump('plugins', 'Updated');
        }
      }
      current.plugins = order.map((id) => map.get(id) as PluginRecord);
    }
  }

  normalizePriority(current);
  current.meta = { ...current.meta, updatedAt: nowIso() };
  return { data: current, summary };
}
