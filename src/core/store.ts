import fs from 'node:fs';
import path from 'node:path';
import type {
  Account,
  AnswerRating,
  ApiProvider,
  AppData,
  Conversation,
  GatewaySettings,
  ImageChannel,
  ImageTask,
  KnowledgeCollection,
  KnowledgeDoc,
  KnowledgeSettings,
  LocalStudioBridgeSettings,
  ModelPreset,
  ModelPricing,
  Note,
  PiiSettings,
  PluginRecord,
  PromptTemplate,
  ProxyNode,
  ProxySubscription,
  QuotaSnapshot,
  RollingSummarySettings,
  RoutingLogEntry,
  ScheduledRun,
  ScheduledTask,
  SessionAffinityEntry,
  Settings,
  SideThread,
  Storyboard,
  SyncSettings,
  ThinkingLevel,
  ThinkingSettings,
  UiOrderSettings,
  UsageEntry,
  VideoChannel,
} from './types';
import { APP_VERSION, IMAGE_CHANNEL_PRESETS } from './presets';
import { buildBuiltinTemplates } from './templates';
import { nowIso, randomToken } from './util';
import { defaultBudget, defaultPricing } from './usage';
import { DEFAULT_GLOBAL_SHORTCUT } from './shortcut';
import { defaultBuiltinPlugins } from './plugins';
import { normalizeFingerprintConfig } from './fingerprint';

import { atomicWriteFileSync } from './fs-atomic';
import { normalizeThinkingLevel } from './thinking';
import { normalizeRetryStatuses } from './router';
import { DEFAULT_RETRY_STATUSES } from './router';

export function defaultAutoSwitch(): Settings['autoSwitch'] {
  return {
    enabled: true,
    strategy: 'remaining_desc',
    cooldownMinutes: 10,
    maxRetries: 3,
    sessionAffinity: true,
    affinityTtlMinutes: 120,
    retryStatuses: [...DEFAULT_RETRY_STATUSES],
    backoffBaseMs: 500,
    backoffMaxMs: 8000,
  };
}

export function defaultGatewaySettings(): GatewaySettings {
  return { enabled: false, port: 17862, token: randomToken(24) };
}

export function defaultStudioBridgeSettings(): LocalStudioBridgeSettings {
  return {
    enabled: false,
    baseUrl: 'http://127.0.0.1:8765',
    token: '',
    autoFallbackOnImage: true,
    autoFallbackOnVideo: true,
    timeoutMs: 15000,
    allowNonLoopback: false,
  };
}

export function defaultPiiSettings(): PiiSettings {
  return { enabled: false, phone: true, email: true, idCard: true, apiKey: true, customTerms: [] };
}

export function defaultKnowledgeSettings(): KnowledgeSettings {
  return { enabled: true, topK: 5, maxInjectChars: 6000 };
}

export function defaultRollingSummarySettings(): RollingSummarySettings {
  return { enabled: true, maxTokens: 4000, keepRecent: 4 };
}

export function defaultThinkingSettings(): ThinkingSettings {
  return { defaultLevel: 'auto' };
}

export function defaultUiOrder(): UiOrderSettings {
  return { accountOrder: [], providerOrder: [] };
}

export function defaultSyncSettings(): SyncSettings {
  return {
    webdavUrl: '',
    username: '',
    password: '',
    authMode: 'basic',
    fileName: 'agentdeck-sync.agentdeck.json',
    passphrase: '',
    autoSyncMinutes: 0,
    lastSyncAt: null,
    lastSyncStatus: null,
    lastEtag: null,
    lastRemoteModifiedAt: null,
  };
}

export function defaultSettings(): Settings {
  return {
    theme: 'dark',
    language: 'zh',
    mcpEnabled: false,
    mcpPort: 17861,
    mcpToken: randomToken(24),
    quotaWarnPercent: 20,
    defaultMode: 'broadcast',
    autoSwitch: defaultAutoSwitch(),
    rrCursorAccounts: {},
    rrCursorProviders: {},
    onboarded: false,
    quotaAutoRefreshMinutes: 0,
    lastQuotaRefreshAt: null,
    globalShortcutEnabled: true,
    globalShortcutAccelerator: DEFAULT_GLOBAL_SHORTCUT,
    budget: defaultBudget(),
    sync: defaultSyncSettings(),
    gateway: defaultGatewaySettings(),
    studioBridge: defaultStudioBridgeSettings(),
    pii: defaultPiiSettings(),
    knowledge: defaultKnowledgeSettings(),
    rollingSummary: defaultRollingSummarySettings(),
    thinking: defaultThinkingSettings(),
    uiOrder: defaultUiOrder(),
  };
}

export function seedImageChannels(): ImageChannel[] {
  const ts = nowIso();
  return IMAGE_CHANNEL_PRESETS.map((p) => ({
    id: `ch_${p.id}`,
    name: p.name,
    kind: p.kind,
    baseUrl: p.baseUrl,
    apiKey: p.apiKey,
    model: p.model,
    group: '',
    disabled: false,
    cooldownUntil: null,
    createdAt: ts,
    updatedAt: ts,
  }));
}

export function defaultStoryboard(ts = nowIso()): Storyboard {
  return { id: 'sb_default', name: '默认分镜画布', scenes: [], connections: [], createdAt: ts, updatedAt: ts };
}

export function createDefaultData(): AppData {
  const ts = nowIso();
  return {
    schemaVersion: 1,
    appVersion: APP_VERSION,
    accounts: [],
    providers: [],
    imageChannels: seedImageChannels(),
    templates: buildBuiltinTemplates(),
    notes: [],
    imageTasks: [],
    usageLedger: [],
    pricing: defaultPricing(),
    ratings: [],
    proxyNodes: [],
    proxySubscriptions: [],
    videoChannels: [],
    storyboards: [defaultStoryboard(ts)],
    schedules: [],
    scheduleRuns: [],
    plugins: defaultBuiltinPlugins(),
    settings: defaultSettings(),
    modelPresets: [],
    conversations: [],
    routingLog: [],
    quotaSnapshots: [],
    sideThreads: [],
    knowledgeCollections: [],
    knowledgeDocs: [],
    sessionAffinity: [],
    meta: { createdAt: ts, updatedAt: ts },
  };
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function coerceBudget(raw: unknown, base: Settings['budget']): Settings['budget'] {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings['budget']>;
  return {
    enabled: r.enabled !== false,
    currency: r.currency === 'CNY' ? 'CNY' : 'USD',
    usdToCnyRate: typeof r.usdToCnyRate === 'number' && Number.isFinite(r.usdToCnyRate) && r.usdToCnyRate > 0 ? r.usdToCnyRate : base.usdToCnyRate,
    dailyLimit: typeof r.dailyLimit === 'number' && Number.isFinite(r.dailyLimit) && r.dailyLimit > 0 ? r.dailyLimit : null,
    monthlyLimit: typeof r.monthlyLimit === 'number' && Number.isFinite(r.monthlyLimit) && r.monthlyLimit > 0 ? r.monthlyLimit : null,
    warnPercent: typeof r.warnPercent === 'number' && Number.isFinite(r.warnPercent) ? Math.max(1, Math.min(100, Math.round(r.warnPercent))) : base.warnPercent,
    desktopNotification: r.desktopNotification === true,
  };
}

function coerceSync(raw: unknown, base: SyncSettings): SyncSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<SyncSettings>;
  return {
    webdavUrl: typeof r.webdavUrl === 'string' ? r.webdavUrl.trim() : base.webdavUrl,
    username: typeof r.username === 'string' ? r.username.trim() : base.username,
    password: typeof r.password === 'string' ? r.password : base.password,
    authMode: r.authMode === 'bearer' ? 'bearer' : 'basic',
    fileName: typeof r.fileName === 'string' && r.fileName.trim() ? r.fileName.trim() : base.fileName,
    passphrase: typeof r.passphrase === 'string' ? r.passphrase : base.passphrase,
    autoSyncMinutes: typeof r.autoSyncMinutes === 'number' && Number.isFinite(r.autoSyncMinutes) && r.autoSyncMinutes >= 0 ? Math.round(r.autoSyncMinutes) : 0,
    lastSyncAt: typeof r.lastSyncAt === 'string' ? r.lastSyncAt : null,
    lastSyncStatus: typeof r.lastSyncStatus === 'string' ? r.lastSyncStatus : null,
    lastEtag: typeof r.lastEtag === 'string' ? r.lastEtag : null,
    lastRemoteModifiedAt: typeof r.lastRemoteModifiedAt === 'string' ? r.lastRemoteModifiedAt : null,
  };
}

function coerceGateway(raw: unknown, base: GatewaySettings): GatewaySettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<GatewaySettings>;
  const port = typeof r.port === 'number' && Number.isInteger(r.port) && r.port >= 1024 && r.port <= 65535 ? r.port : base.port;
  const token = typeof r.token === 'string' && r.token.trim().length >= 8 ? r.token.trim() : base.token;
  return { enabled: r.enabled === true, port, token };
}

function coerceStudioBridge(raw: unknown, base: LocalStudioBridgeSettings): LocalStudioBridgeSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<LocalStudioBridgeSettings>;
  return {
    enabled: r.enabled === true,
    baseUrl: typeof r.baseUrl === 'string' ? r.baseUrl.trim().slice(0, 500) : base.baseUrl,
    token: typeof r.token === 'string' ? r.token.trim().slice(0, 500) : base.token,
    autoFallbackOnImage: r.autoFallbackOnImage !== false,
    autoFallbackOnVideo: r.autoFallbackOnVideo !== false,
    timeoutMs: typeof r.timeoutMs === 'number' && Number.isFinite(r.timeoutMs) ? Math.max(1000, Math.min(120000, Math.round(r.timeoutMs))) : base.timeoutMs,
    allowNonLoopback: r.allowNonLoopback === true,
  };
}

function coercePii(raw: unknown, base: PiiSettings): PiiSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<PiiSettings>;
  return {
    enabled: r.enabled === true,
    phone: r.phone !== false,
    email: r.email !== false,
    idCard: r.idCard !== false,
    apiKey: r.apiKey !== false,
    customTerms: Array.isArray(r.customTerms)
      ? Array.from(new Set(r.customTerms.map((x) => String(x).trim()).filter((x) => x.length >= 2).slice(0, 200))).map((x) => x.slice(0, 80))
      : base.customTerms,
  };
}

function coerceKnowledge(raw: unknown, base: KnowledgeSettings): KnowledgeSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<KnowledgeSettings>;
  return {
    enabled: r.enabled !== false,
    topK: typeof r.topK === 'number' && Number.isFinite(r.topK) ? Math.max(1, Math.min(20, Math.round(r.topK))) : base.topK,
    maxInjectChars: typeof r.maxInjectChars === 'number' && Number.isFinite(r.maxInjectChars) ? Math.max(200, Math.min(30000, Math.round(r.maxInjectChars))) : base.maxInjectChars,
  };
}

function coerceRollingSummary(raw: unknown, base: RollingSummarySettings): RollingSummarySettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<RollingSummarySettings>;
  return {
    enabled: r.enabled !== false,
    maxTokens: typeof r.maxTokens === 'number' && Number.isFinite(r.maxTokens) ? Math.max(128, Math.min(200000, Math.round(r.maxTokens))) : base.maxTokens,
    keepRecent: typeof r.keepRecent === 'number' && Number.isFinite(r.keepRecent) ? Math.max(1, Math.min(100, Math.round(r.keepRecent))) : base.keepRecent,
  };
}

function coerceThinking(raw: unknown, base: ThinkingSettings): ThinkingSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<ThinkingSettings>;
  return { defaultLevel: normalizeThinkingLevel(r.defaultLevel, base.defaultLevel) };
}

function coerceUiOrder(raw: unknown, base: UiOrderSettings): UiOrderSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<UiOrderSettings>;
  const arr = (v: unknown) => (Array.isArray(v) ? Array.from(new Set(v.map((x) => String(x)))) : []);
  return { accountOrder: r.accountOrder ? arr(r.accountOrder) : base.accountOrder, providerOrder: r.providerOrder ? arr(r.providerOrder) : base.providerOrder };
}

function coerceAutoSwitch(raw: unknown, base: Settings['autoSwitch']): Settings['autoSwitch'] {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings['autoSwitch']>;
  return {
    enabled: r.enabled !== false,
    strategy: r.strategy === 'soonest_reset' || r.strategy === 'round_robin' ? r.strategy : 'remaining_desc',
    cooldownMinutes: typeof r.cooldownMinutes === 'number' && Number.isFinite(r.cooldownMinutes) ? Math.max(1, Math.min(1440, Math.round(r.cooldownMinutes))) : base.cooldownMinutes,
    maxRetries: typeof r.maxRetries === 'number' && Number.isFinite(r.maxRetries) ? Math.max(0, Math.min(10, Math.round(r.maxRetries))) : base.maxRetries,
    sessionAffinity: r.sessionAffinity !== false,
    affinityTtlMinutes: typeof r.affinityTtlMinutes === 'number' && Number.isFinite(r.affinityTtlMinutes) ? Math.max(1, Math.min(10080, Math.round(r.affinityTtlMinutes))) : base.affinityTtlMinutes ?? 120,
    retryStatuses: normalizeRetryStatuses(r.retryStatuses ?? base.retryStatuses),
    backoffBaseMs: typeof r.backoffBaseMs === 'number' && Number.isFinite(r.backoffBaseMs) ? Math.max(0, Math.min(60000, Math.round(r.backoffBaseMs))) : base.backoffBaseMs ?? 500,
    backoffMaxMs: typeof r.backoffMaxMs === 'number' && Number.isFinite(r.backoffMaxMs) ? Math.max(0, Math.min(300000, Math.round(r.backoffMaxMs))) : base.backoffMaxMs ?? 8000,
  };
}

function coerceData(raw: unknown): AppData {
  const base = createDefaultData();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<AppData>;
  const data: AppData = {
    schemaVersion: 1,
    appVersion: typeof r.appVersion === 'string' ? r.appVersion : base.appVersion,
    accounts: Array.isArray(r.accounts) ? (r.accounts as Account[]) : [],
    providers: Array.isArray(r.providers) ? (r.providers as ApiProvider[]) : [],
    imageChannels: Array.isArray(r.imageChannels) && r.imageChannels.length > 0 ? (r.imageChannels as ImageChannel[]) : base.imageChannels,
    templates: Array.isArray(r.templates) && r.templates.length > 0 ? (r.templates as PromptTemplate[]) : base.templates,
    notes: Array.isArray(r.notes) ? (r.notes as Note[]) : [],
    imageTasks: Array.isArray(r.imageTasks) ? (r.imageTasks as ImageTask[]) : [],
    usageLedger: Array.isArray(r.usageLedger) ? (r.usageLedger as UsageEntry[]) : [],
    pricing: Array.isArray(r.pricing) ? (r.pricing as ModelPricing[]) : defaultPricing(),
    ratings: Array.isArray(r.ratings) ? (r.ratings as AnswerRating[]) : [],
    proxyNodes: Array.isArray(r.proxyNodes) ? (r.proxyNodes as ProxyNode[]) : [],
    proxySubscriptions: Array.isArray(r.proxySubscriptions) ? (r.proxySubscriptions as ProxySubscription[]) : [],
    videoChannels: Array.isArray(r.videoChannels) ? (r.videoChannels as VideoChannel[]) : [],
    storyboards: Array.isArray(r.storyboards) && r.storyboards.length > 0 ? (r.storyboards as Storyboard[]) : base.storyboards,
    schedules: Array.isArray(r.schedules) ? (r.schedules as ScheduledTask[]) : [],
    scheduleRuns: Array.isArray(r.scheduleRuns) ? (r.scheduleRuns as ScheduledRun[]) : [],
    plugins: Array.isArray(r.plugins) ? (r.plugins as PluginRecord[]) : defaultBuiltinPlugins(),
    settings: { ...base.settings, ...(r.settings || {}) },
    modelPresets: Array.isArray(r.modelPresets) ? (r.modelPresets as ModelPreset[]).filter((p) => p && typeof p.id === 'string').slice(0, 100) : [],
    conversations: Array.isArray(r.conversations) ? (r.conversations as Conversation[]).filter((c) => c && typeof c.id === 'string').slice(0, 100) : [],
    routingLog: Array.isArray(r.routingLog) ? (r.routingLog as RoutingLogEntry[]).filter((e) => e && typeof e.id === 'string').slice(0, 300) : [],
    quotaSnapshots: Array.isArray(r.quotaSnapshots) ? (r.quotaSnapshots as QuotaSnapshot[]).filter((s) => s && typeof s.id === 'string').slice(0, 2000) : [],
    sideThreads: Array.isArray(r.sideThreads) ? (r.sideThreads as SideThread[]).filter((s) => s && typeof s.id === 'string').slice(0, 200) : [],
    knowledgeCollections: Array.isArray(r.knowledgeCollections) ? (r.knowledgeCollections as KnowledgeCollection[]).filter((c) => c && typeof c.id === 'string').slice(0, 200) : [],
    knowledgeDocs: Array.isArray(r.knowledgeDocs) ? (r.knowledgeDocs as KnowledgeDoc[]).filter((d) => d && typeof d.id === 'string').slice(0, 5000) : [],
    sessionAffinity: Array.isArray(r.sessionAffinity) ? (r.sessionAffinity as SessionAffinityEntry[]).filter((a) => a && typeof a.key === 'string').slice(0, 500) : [],
    meta: { ...base.meta, ...(r.meta || {}) },
  };
  data.settings.autoSwitch = coerceAutoSwitch(r.settings?.autoSwitch, base.settings.autoSwitch);
  data.settings.gateway = coerceGateway(r.settings?.gateway, base.settings.gateway);
  data.settings.studioBridge = coerceStudioBridge(r.settings?.studioBridge, base.settings.studioBridge);
  data.settings.pii = coercePii(r.settings?.pii, base.settings.pii);
  data.settings.knowledge = coerceKnowledge(r.settings?.knowledge, base.settings.knowledge);
  data.settings.rollingSummary = coerceRollingSummary(r.settings?.rollingSummary, base.settings.rollingSummary);
  data.settings.thinking = coerceThinking(r.settings?.thinking, base.settings.thinking);
  data.settings.uiOrder = coerceUiOrder(r.settings?.uiOrder, base.settings.uiOrder);
  data.modelPresets = data.modelPresets.map((p) => ({
    ...p,
    name: typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 80) : '未命名预设',
    mode: p.mode === 'discussion' || p.mode === 'review' || p.mode === 'relay' ? p.mode : 'broadcast',
    targets: Array.isArray(p.targets) ? p.targets.filter((t) => t && typeof t.providerId === 'string') : [],
    systemPrompt: typeof p.systemPrompt === 'string' ? p.systemPrompt : '',
    thinking: normalizeThinkingLevel(p.thinking, 'auto'),
    knowledgeCollectionIds: Array.isArray(p.knowledgeCollectionIds) ? p.knowledgeCollectionIds.map((x) => String(x)) : [],
    mcpToolIds: Array.isArray(p.mcpToolIds) ? p.mcpToolIds.map((x) => String(x)) : [],
  }));
  data.conversations = data.conversations.map((c) => ({
    ...c,
    name: typeof c.name === 'string' && c.name.trim() ? c.name.trim().slice(0, 80) : '新对话',
    mcpToolIds: Array.isArray(c.mcpToolIds) ? c.mcpToolIds.map((x) => String(x)) : [],
    knowledgeCollectionIds: Array.isArray(c.knowledgeCollectionIds) ? c.knowledgeCollectionIds.map((x) => String(x)) : [],
  }));
  if (!data.settings.mcpToken || typeof data.settings.mcpToken !== 'string') data.settings.mcpToken = randomToken(24);
  if (!data.settings.rrCursorAccounts || typeof data.settings.rrCursorAccounts !== 'object') data.settings.rrCursorAccounts = {};
  if (!data.settings.rrCursorProviders || typeof data.settings.rrCursorProviders !== 'object') data.settings.rrCursorProviders = {};
  if (typeof data.settings.quotaWarnPercent !== 'number' || Number.isNaN(data.settings.quotaWarnPercent)) {
    data.settings.quotaWarnPercent = 20;
  }
  if (typeof data.settings.mcpPort !== 'number') data.settings.mcpPort = 17861;
  if (typeof data.settings.quotaAutoRefreshMinutes !== 'number' || !Number.isFinite(data.settings.quotaAutoRefreshMinutes)) {
    data.settings.quotaAutoRefreshMinutes = 0;
  }
  if (typeof data.settings.globalShortcutEnabled !== 'boolean') data.settings.globalShortcutEnabled = true;
  if (typeof data.settings.globalShortcutAccelerator !== 'string' || !data.settings.globalShortcutAccelerator.trim()) {
    data.settings.globalShortcutAccelerator = DEFAULT_GLOBAL_SHORTCUT;
  }
  data.settings.budget = coerceBudget(r.settings?.budget, base.settings.budget);
  data.settings.sync = coerceSync(r.settings?.sync, base.settings.sync);

  data.pricing = data.pricing.map((p) => ({
    ...p,
    id: String(p.id || `price_${p.model || 'model'}_${Math.random().toString(36).slice(2, 8)}`),
    model: String(p.model || '*'),
    inputPer1M: typeof p.inputPer1M === 'number' && Number.isFinite(p.inputPer1M) && p.inputPer1M >= 0 ? p.inputPer1M : 0,
    outputPer1M: typeof p.outputPer1M === 'number' && Number.isFinite(p.outputPer1M) && p.outputPer1M >= 0 ? p.outputPer1M : 0,
    currency: p.currency === 'CNY' ? 'CNY' : 'USD',
  }));
  data.plugins = data.plugins.map((pl) => ({
    ...pl,
    enabled: pl.enabled === true,
    builtin: pl.builtin === true,
    source: typeof pl.source === 'string' ? pl.source : '',
  }));
  data.accounts = data.accounts.map((a) => ({
    ...a,
    group: a.group || '',
    tags: Array.isArray(a.tags) ? a.tags : [],
    proxy: a.proxy || '',
    quotaRemaining: typeof a.quotaRemaining === 'number' ? a.quotaRemaining : null,
    quotaTotal: typeof a.quotaTotal === 'number' ? a.quotaTotal : null,
    quotaUnit: a.quotaUnit || '次',
    quotaResetAt: a.quotaResetAt || null,
    cooldownUntil: a.cooldownUntil || null,
    disabled: a.disabled === true,
    priority: a.priority === true,
    note: a.note || '',
    quotaProbe: a.quotaProbe && typeof a.quotaProbe === 'object' ? a.quotaProbe : undefined,
    quotaCheckedAt: typeof a.quotaCheckedAt === 'string' ? a.quotaCheckedAt : null,
    quotaProbeError: typeof a.quotaProbeError === 'string' ? a.quotaProbeError : null,
    quotaProbeAdapter: typeof a.quotaProbeAdapter === 'string' ? a.quotaProbeAdapter : null,
    proxyNodeId: typeof a.proxyNodeId === 'string' ? a.proxyNodeId : null,
    exitIp: typeof a.exitIp === 'string' ? a.exitIp : null,
    exitRegion: typeof a.exitRegion === 'string' ? a.exitRegion : null,
    exitTimezone: typeof a.exitTimezone === 'string' ? a.exitTimezone : null,
    timezoneAlign: a.timezoneAlign === true,
    fingerprint: normalizeFingerprintConfig(a.fingerprint),
  }));
  data.providers = data.providers.map((p) => ({
    ...p,
    apiKey: typeof p.apiKey === 'string' ? p.apiKey : '',
    model: p.model || '',
    group: p.group || '',
    disabled: p.disabled === true,
    cooldownUntil: p.cooldownUntil || null,
  }));
  data.imageChannels = data.imageChannels.map((c) => ({
    ...c,
    apiKey: typeof c.apiKey === 'string' ? c.apiKey : '',
    group: c.group || '',
    disabled: c.disabled === true,
    cooldownUntil: c.cooldownUntil || null,
  }));
  data.videoChannels = data.videoChannels.map((c) => ({
    ...c,
    apiKey: typeof c.apiKey === 'string' ? c.apiKey : '',
    submitPath: c.submitPath || '/video/generations',
    disabled: c.disabled === true,
  }));
  return data;
}

/** JSON file store with atomic writes and corrupt-file recovery. */
export class AgentDeckStore {
  private data: AppData;
  private listeners = new Set<(data: AppData) => void>();

  constructor(public readonly filePath: string) {
    this.data = this.loadFromDisk();
  }

  private loadFromDisk(): AppData {
    if (!fs.existsSync(this.filePath)) {
      const fresh = createDefaultData();
      this.persist(fresh);
      return fresh;
    }
    try {
      const text = fs.readFileSync(this.filePath, 'utf8');
      const raw = JSON.parse(text);
      const data = coerceData(raw);
      return data;
    } catch {
      // Preserve the broken file instead of deleting it, then start fresh.
      try {
        const backup = `${this.filePath}.corrupt-${Date.now()}.json`;
        fs.copyFileSync(this.filePath, backup);
      } catch {
        /* ignore */
      }
      const fresh = createDefaultData();
      this.persist(fresh);
      return fresh;
    }
  }

  private persist(data: AppData): void {
    // v0.4: atomic write (tmp → fsync → rename) so a crash can never leave a truncated store.
    atomicWriteFileSync(this.filePath, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  get(): AppData {
    return this.data;
  }

  /** Atomic copy-on-write mutation. If mutator throws, nothing is changed or saved. */
  mutate(mutator: (draft: AppData) => void): AppData {
    const draft = clone(this.data);
    mutator(draft);
    draft.meta = { ...draft.meta, updatedAt: nowIso() };
    draft.schemaVersion = 1;
    draft.appVersion = APP_VERSION;
    this.data = draft;
    this.persist(draft);
    for (const cb of this.listeners) cb(draft);
    return draft;
  }

  replace(data: AppData): AppData {
    this.data = coerceData(data);
    this.persist(this.data);
    for (const cb of this.listeners) cb(this.data);
    return this.data;
  }

  onChange(cb: (data: AppData) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
}
