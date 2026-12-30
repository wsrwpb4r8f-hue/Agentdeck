import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type {
  Account,
  AnswerRating,
  ApiProvider,
  AppData,
  AutoSwitchStrategy,
  BudgetAlert,
  ChatAttachment,
  ChatMessage,
  ChatResult,
  ChatTarget,
  Citation,
  Conversation,
  ImageChannel,
  ImageGenerateRequest,
  ImageGenerateResult,
  ImageTask,
  Language,
  LocalStudioBridgeSettings,
  ModeId,
  ModelPreset,
  ModelPricing,
  Note,
  OrchestrationEvent,
  OrchestrationRequest,
  PiiSettings,
  PlatformQuotaSummary,
  PluginManifest,
  PluginRecord,
  PromptTemplate,
  ScheduledRun,
  ScheduledRunResult,
  ScheduledTask,
  Settings,
  SideThread,
  Storyboard,
  SyncSettings,
  ThemeMode,
  ThinkingLevel,
  UsageEntry,
  UsageSummary,
  VideoChannel,
  VideoGenerationResult,
  VideoScene,
} from './types';
import { AgentDeckStore } from './store';
import { APP_VERSION, STRATEGY_LABELS, getPlatformPreset, getTextProviderPreset } from './presets';
import { exportBackup, restoreBackup, type RestoreSummary } from './backup';
import { proxyHostPort, probeProxy, parseProxyUrl, type ProbeResult } from './proxy';
import {
  countUsableAccounts,
  evaluateQuota,
  formatCountdown,
  fuseQuotas,
  pickBestAccount,
} from './quota';
import { queryProviderBalance, type ProviderBalanceResult } from './balance';
import { runQuotaProbe, type QuotaProbeOutcome } from './quota-probe';
import { summarizeUsage, evaluateBudget, usageFromTokenUsage, truncateLedger, defaultPricing } from './usage';
import { validateAccelerator, DEFAULT_GLOBAL_SHORTCUT } from './shortcut';
import { parseProxySubscription, mergeProxyNodes, lookupExitGeo, computeCrowding } from './proxy-subscription';
import { generateVideo, createVideoChannelFromPreset, getVideoPreset } from './video';
import { computeNextRun, executeScheduledTask, isDue, normalizeRule } from './scheduler';
import { validatePluginManifest, runPlugin, scanPluginSource, defaultBuiltinPlugins } from './plugins';
import { validateAttachments } from './attachments';
import { normalizeFingerprintConfig } from './fingerprint';
import { syncPush, syncPull, webdavStat, safeFileName } from './sync';
import { buildDiagnosticReport } from './diagnostics';
import {
  AllEndpointsExhaustedError,
  buildImageChannelPool,
  buildProviderPool,
  imageChannelToCandidate,
  isCoolingDown,
  providerPoolKey,
  providerReady,
  providerToCandidate,
  runWithAutoSwitch,
  selectCandidate,
  type FailoverCandidate,
} from './failover';
import { LLMError, listModels, streamChat } from './llm';
import { buildDiscussionSummaryMessages, runOrchestration, type ModelCallInput, type ModelCallOutput } from './orchestrator';
import { ImageGenError, generateImage } from './image';
import { startMcpServer, MCP_TOOL_SUMMARY, type McpHandle, type McpConversationInfo } from './mcp';
import { newCustomTemplate, buildBuiltinTemplates, renderTemplate } from './templates';
import { nowIso, randomToken, shortId } from './util';
import { applyThinking, normalizeThinkingLevel, parseExtraParams, ThinkingConfigError } from './thinking';
import {
  DEFAULT_RETRY_STATUSES,
  affinityKey,
  buildRoutingTopology,
  errorMessage,
  forecastAccounts,
  getAffinityId,
  getErrorStatus,
  makeRoutingLogEntry,
  normalizeRetryStatuses,
  pickAccountRoute,
  rankAccountsByQuota,
  runRoute,
  setAffinityId,
  type RouteOutcome,
} from './router';
import { startGatewayServer, type GatewayChatOutcome, type GatewayChatRequest, type GatewayHandle } from './gateway';
import {
  bridgeCapabilities,
  bridgeConfigProblem,
  bridgeFailureHint,
  bridgeHealth,
  runBridgeImage,
  runBridgeVideo,
  validateBridgeBaseUrl,
} from './local-studio-bridge';
import {
  KB_LIMITS,
  buildKbIndex,
  buildKnowledgeContext,
  planRollingSummary,
  searchKnowledge,
  summarySaving,
  validateKnowledgeDocInput,
  type KbIndex,
} from './knowledge';
import { createPiiStreamRestorer, optionsFromSettings, redactPii, restorePii, type PiiVaultEntry } from './pii';
import { validateAvatar } from './avatar';
import { atomicWriteFileSync, checkDiskSpace, expandHome, writeDataDirPointer, type DiskSpaceCheck } from './fs-atomic';

export interface HostInfo {
  version: string;
  dataFile: string;
  imagesDir: string;
  isElectron: boolean;
  platform: string;
  /** v0.4: data directory relocation info. */
  defaultDataDir?: string;
  pointerFile?: string;
  dataDirSource?: string;
}

export interface HostHooks {
  /** Electron main: close web contents view when an account is deleted. */
  onAccountDeleted?: (accountId: string) => void;
  /** Electron main / server: open (or activate) an account's isolated web window. */
  openAccountWeb?: (account: Account) => Promise<{ ok: boolean; message?: string }> | { ok: boolean; message?: string };
  /** Electron main: (re)register the global shortcut; returns the registration outcome (never throws). */
  applyGlobalShortcut?: (settings: { enabled: boolean; accelerator: string }) => { registered: boolean; error?: string };
  /** v0.4: reset the main window layout and close all floating account windows (single-window recovery, 叠号 #151). */
  resetWindowLayout?: () => { ok: boolean; message?: string };
}

export interface ShortcutStatus {
  enabled: boolean;
  accelerator: string;
  registered: boolean;
  supported: boolean;
  error?: string;
}

export interface AgentDeckHostOptions {
  dataFile: string;
  imagesDir?: string;
  info?: Partial<HostInfo>;
  hooks?: HostHooks;
  fetchImpl?: typeof fetch;
  /** v0.4: disk free-space warning threshold (bytes, default 100 MB). */
  minFreeDiskBytes?: number;
}

export interface SwitchResult {
  ok: boolean;
  from: { id: string; name: string } | null;
  to: { id: string; name: string } | null;
  strategy: AutoSwitchStrategy;
  eligibleCount: number;
  reason: string;
  message: string;
}

export interface McpStatus {
  running: boolean;
  port: number;
  url: string;
  token: string;
  error?: string;
  tools: Array<{ name: string; description: string }>;
}

export interface GatewayStatus {
  running: boolean;
  enabled: boolean;
  port: number;
  url: string;
  baseUrl: string;
  token: string;
  error?: string;
}

export interface StudioBridgeStatus {
  enabled: boolean;
  configured: boolean;
  baseUrl: string;
  tokenSet: boolean;
  problem: string | null;
  autoFallbackOnImage: boolean;
  autoFallbackOnVideo: boolean;
}

export interface StorageStatus {
  dataFile: string;
  imagesDir: string;
  defaultDataDir: string;
  pointerFile: string;
  dataDirSource: string;
  disk: {
    ok: boolean;
    path: string;
    freeBytes: number | null;
    totalBytes: number | null;
    minFreeBytes: number;
    warning?: string;
  };
  warning?: string;
}

export interface ChatStartPayload {
  request: OrchestrationRequest;
}

type Payload = Record<string, unknown>;

interface InvokeOptions {
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onReasoning?: (delta: string) => void;
  requestId?: string;
  stage?: string;
  participant?: string;
  mode?: string;
  thinking?: ThinkingLevel;
  thinkingExtraJson?: string;
  sessionKey?: string | null;
  source?: 'chat' | 'mcp' | 'gateway' | 'schedule' | 'image' | 'video';
  strategyOverride?: AutoSwitchStrategy;
  invoke?: {
    extraBody?: Record<string, unknown>;
    temperature?: number;
    maxTokens?: number | null;
    poolOverride?: ApiProvider[];
    poolKeyOverride?: string;
  };
}

/** v0.4: redact text parts of chat messages with one shared vault (placeholders stay consistent across messages). */
function redactPiiMessages(
  messages: ChatMessage[],
  opts: ReturnType<typeof optionsFromSettings>,
): { messages: ChatMessage[]; redactions: PiiVaultEntry[]; counts: Record<string, number>; total: number } {
  const vault: PiiVaultEntry[] = [];
  const counts: Record<string, number> = {};
  let total = 0;
  const redactText = (t: string): string => {
    const r = redactPii(t, opts, vault);
    if (r.total === 0) return t;
    for (const e of r.redactions) if (!vault.some((x) => x.placeholder === e.placeholder)) vault.push(e);
    for (const [k, v] of Object.entries(r.counts)) if (v > 0) counts[k] = (counts[k] || 0) + v;
    total += r.total;
    return r.text;
  };
  const out: ChatMessage[] = messages.map((m) => {
    if (typeof m.content === 'string') return { ...m, content: redactText(m.content) };
    return { ...m, content: m.content.map((p) => (p.type === 'text' ? { ...p, text: redactText(p.text) } : p)) };
  });
  return { messages: out, redactions: vault, counts, total };
}

export class AgentDeckHost extends EventEmitter {
  readonly store: AgentDeckStore;
  readonly info: HostInfo;
  readonly imagesDir: string;
  private hooks: HostHooks;
  private fetchImpl: typeof fetch;
  private activeChats = new Map<string, AbortController>();
  private mcp: McpHandle | null = null;
  private mcpError: string | null = null;
  private gateway: GatewayHandle | null = null;
  private gatewayError: string | null = null;
  private shortcutStatus: ShortcutStatus;
  private quotaAutoTimer: NodeJS.Timeout | null = null;
  private schedulerTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private schedulerRunning = false;
  private kbCache: { version: number; index: KbIndex } | null = null;
  private kbVersion = 0;
  private minFreeDiskBytes: number;
  private diskCheck: DiskSpaceCheck;

  constructor(opts: AgentDeckHostOptions) {
    super();
    this.store = new AgentDeckStore(opts.dataFile);
    this.imagesDir = opts.imagesDir || path.join(path.dirname(opts.dataFile), 'images');
    this.hooks = opts.hooks || {};
    this.fetchImpl = opts.fetchImpl || fetch;
    this.minFreeDiskBytes = opts.minFreeDiskBytes ?? 100 * 1024 * 1024;
    this.diskCheck = checkDiskSpace(path.dirname(opts.dataFile), this.minFreeDiskBytes);
    this.info = {
      version: APP_VERSION,
      dataFile: opts.dataFile,
      imagesDir: this.imagesDir,
      isElectron: opts.info?.isElectron === true,
      platform: opts.info?.platform || process.platform,
      ...(opts.info?.defaultDataDir ? { defaultDataDir: opts.info.defaultDataDir } : {}),
      ...(opts.info?.pointerFile ? { pointerFile: opts.info.pointerFile } : {}),
      ...(opts.info?.dataDirSource ? { dataDirSource: opts.info.dataDirSource } : {}),
    };
    const s = this.store.get().settings;
    this.shortcutStatus = {
      enabled: s.globalShortcutEnabled,
      accelerator: s.globalShortcutAccelerator || DEFAULT_GLOBAL_SHORTCUT,
      registered: false,
      supported: this.info.isElectron,
      ...(this.info.isElectron ? {} : { error: 'globalShortcut 仅在 Electron 桌面版可用' }),
    };
    this.store.onChange(() => this.emit('state:changed', this.store.get()));
    this.syncTimers();
  }

  // ---------- shortcut status ----------

  getShortcutStatus(): ShortcutStatus {
    return { ...this.shortcutStatus };
  }

  /** Called by the Electron main process after attempting globalShortcut.register(). */
  setShortcutStatus(status: { registered: boolean; error?: string }): ShortcutStatus {
    this.shortcutStatus = {
      ...this.shortcutStatus,
      registered: status.registered === true,
      ...(status.error ? { error: status.error } : { error: undefined }),
    };
    this.emit('state:changed', this.store.get());
    return this.getShortcutStatus();
  }

  private applyShortcutFromSettings(): void {
    const s = this.store.get().settings;
    const base = { enabled: s.globalShortcutEnabled, accelerator: s.globalShortcutAccelerator || DEFAULT_GLOBAL_SHORTCUT };
    if (!this.hooks.applyGlobalShortcut) {
      this.shortcutStatus = {
        ...this.shortcutStatus,
        ...base,
        registered: false,
        ...(this.info.isElectron ? {} : { error: 'globalShortcut 仅在 Electron 桌面版可用' }),
      };
      return;
    }
    try {
      const res = this.hooks.applyGlobalShortcut(base);
      this.shortcutStatus = { ...this.shortcutStatus, ...base, registered: res.registered === true, ...(res.error ? { error: res.error } : { error: undefined }) };
    } catch (err) {
      this.shortcutStatus = { ...this.shortcutStatus, ...base, registered: false, error: (err as Error)?.message || String(err) };
    }
  }

  // ---------- timers: quota auto-refresh / scheduler / auto-sync ----------

  private syncTimers(): void {
    if (this.quotaAutoTimer) clearInterval(this.quotaAutoTimer);
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.quotaAutoTimer = null;
    this.schedulerTimer = null;
    this.syncTimer = null;
    const settings = this.store.get().settings;
    if (settings.quotaAutoRefreshMinutes > 0) {
      this.quotaAutoTimer = setInterval(() => {
        void this.dispatch('quota.refreshAll', { auto: true }).catch(() => undefined);
      }, settings.quotaAutoRefreshMinutes * 60_000);
      this.quotaAutoTimer.unref?.();
    }
    if (this.store.get().schedules.some((t) => t.enabled)) {
      this.schedulerTimer = setInterval(() => {
        void this.runDueSchedules().catch(() => undefined);
      }, 30_000);
      this.schedulerTimer.unref?.();
    }
    if (settings.sync.autoSyncMinutes > 0 && settings.sync.webdavUrl) {
      this.syncTimer = setInterval(() => {
        void this.dispatch('sync.auto', {}).catch(() => undefined);
      }, settings.sync.autoSyncMinutes * 60_000);
      this.syncTimer.unref?.();
    }
  }

  // ---------- helpers ----------

  private emitChat(event: OrchestrationEvent): void {
    this.emit('chat:event', event);
  }

  private strategy(): AutoSwitchStrategy {
    const s = this.store.get().settings.autoSwitch.strategy;
    return s === 'soonest_reset' || s === 'round_robin' ? s : 'remaining_desc';
  }

  private quotaSummary(): PlatformQuotaSummary[] {
    const data = this.store.get();
    return fuseQuotas(data.accounts, data.settings.quotaWarnPercent, new Date());
  }

  private setAccountPriority(draft: AppData, accountId: string): void {
    const target = draft.accounts.find((a) => a.id === accountId);
    if (!target) return;
    for (const a of draft.accounts) {
      if (a.platformId === target.platformId) a.priority = a.id === accountId;
    }
  }

  private switchResult(from: Account | null, to: Account | null, reason: string, eligibleCount: number): SwitchResult {
    const strategy = this.strategy();
    const fromObj = from ? { id: from.id, name: from.name } : null;
    const toObj = to ? { id: to.id, name: to.name } : null;
    const reasonLabel = reason || '触发限额';
    let message: string;
    if (to && from) message = `已从「${from.name}」自动切换至「${to.name}」（原因：${reasonLabel}）`;
    else if (to) message = `已选中「${to.name}」（${reasonLabel}）`;
    else message = from ? `没有其他可用账号（「${from.name}」${reasonLabel}）` : '没有可用账号';
    return { ok: !!to, from: fromObj, to: toObj, strategy, eligibleCount, reason: reasonLabel, message };
  }

  // ---------- account auto-switch (web account mode) ----------

  private async accountAutoSwitch(platformId: string, fromId: string | null, reason: string, manual: boolean): Promise<SwitchResult> {
    const data = this.store.get();
    const settings = data.settings;
    const from = fromId ? data.accounts.find((a) => a.id === fromId) || null : null;
    if (!manual && !settings.autoSwitch.enabled) {
      return this.switchResult(from, null, 'auto_switch_disabled', countUsableAccounts(data.accounts, platformId, { warnPercent: settings.quotaWarnPercent }));
    }
    const lastId = from?.id || settings.rrCursorAccounts[platformId] || null;
    const excludeIds = from?.id ? [from.id] : [];
    const target = pickBestAccount(data.accounts, {
      platformId,
      strategy: settings.autoSwitch.strategy,
      warnPercent: settings.quotaWarnPercent,
      now: new Date(),
      excludeIds,
      lastAccountId: lastId,
    });
    const eligibleCount = countUsableAccounts(data.accounts, platformId, {
      warnPercent: settings.quotaWarnPercent,
      excludeIds,
    });
    if (!target) return this.switchResult(from, null, reason, eligibleCount);
    this.store.mutate((draft) => {
      this.setAccountPriority(draft, target.id);
      draft.settings.rrCursorAccounts[platformId] = target.id;
    });
    const updatedFrom = from ? this.store.get().accounts.find((a) => a.id === from.id) || from : null;
    const updatedTo = this.store.get().accounts.find((a) => a.id === target.id) || target;
    return this.switchResult(updatedFrom, updatedTo, reason, eligibleCount);
  }

  // ---------- model invocation with API failover ----------

  private recordUsage(entry: {
    providerId: string;
    providerName: string;
    model: string;
    mode: string;
    stage?: string;
    requestId?: string;
    usage?: ModelCallOutput['usage'];
    ok: boolean;
    ms?: number;
    chars?: number;
    ttftMs?: number | null;
    tps?: number | null;
    tpsSource?: 'usage' | 'char_estimate' | 'unavailable';
    charsPerSec?: number | null;
    error?: string;
  }): void {
    const u = usageFromTokenUsage(entry.usage);
    const record: UsageEntry = {
      id: `use_${shortId()}`,
      ts: nowIso(),
      providerId: entry.providerId,
      providerName: entry.providerName,
      model: entry.model,
      mode: entry.mode,
      ...(entry.stage ? { stage: entry.stage } : {}),
      ...(entry.requestId ? { requestId: entry.requestId } : {}),
      promptTokens: u.promptTokens,
      completionTokens: u.completionTokens,
      totalTokens: u.totalTokens,
      usageAvailable: u.usageAvailable,
      ok: entry.ok,
      ...(typeof entry.ms === 'number' ? { ms: entry.ms } : {}),
      ...(typeof entry.chars === 'number' ? { chars: entry.chars } : {}),
      ...(typeof entry.ttftMs === 'number' ? { ttftMs: entry.ttftMs } : {}),
      ...(typeof entry.tps === 'number' ? { tps: entry.tps } : {}),
      ...(entry.tpsSource ? { tpsSource: entry.tpsSource } : {}),
      ...(typeof entry.charsPerSec === 'number' ? { charsPerSec: entry.charsPerSec } : {}),
      ...(entry.error ? { error: entry.error } : {}),
    };
    this.store.mutate((draft) => {
      draft.usageLedger = truncateLedger([record, ...(draft.usageLedger || [])]);
    });
  }

  // ---------- v0.4: routing log / side-threads / knowledge index / storage ----------

  private pushRoutingLog(input: Omit<Parameters<typeof makeRoutingLogEntry>[0], 'id' | 'ts'>): void {
    try {
      const entry = makeRoutingLogEntry({ ...input, id: `rl_${shortId()}`, ts: nowIso() });
      this.store.mutate((draft) => {
        draft.routingLog = [entry, ...(draft.routingLog || [])].slice(0, 300);
      });
    } catch {
      /* routing log is best-effort; must never break a chat */
    }
  }

  private pushSideThread(info: {
    kind: 'mcp' | 'gateway';
    title: string;
    toolName?: string;
    conversationId?: string | null;
    ok: boolean;
    summary: string;
    selectedAccountId?: string | null;
    selectedAccountName?: string | null;
    strategy?: string | null;
    failoverOccurred?: boolean;
    failoverReason?: string | null;
    ms?: number;
    requestIds?: string[];
  }): SideThread {
    const ts = nowIso();
    const thread: SideThread = {
      id: `st_${shortId()}`,
      kind: info.kind,
      title: info.title.slice(0, 160),
      ...(info.toolName ? { toolName: info.toolName } : {}),
      conversationId: info.conversationId ?? null,
      createdAt: ts,
      finishedAt: ts,
      ok: info.ok === true,
      summary: info.summary.slice(0, 500),
      selectedAccountId: info.selectedAccountId ?? null,
      selectedAccountName: info.selectedAccountName ?? null,
      strategy: (info.strategy as AutoSwitchStrategy | null | undefined) ?? null,
      failoverOccurred: info.failoverOccurred === true,
      failoverReason: info.failoverReason ?? null,
      ...(typeof info.ms === 'number' ? { ms: Math.round(info.ms) } : {}),
      ...(info.requestIds && info.requestIds.length ? { requestIds: info.requestIds } : {}),
    };
    this.store.mutate((draft) => {
      draft.sideThreads = [thread, ...(draft.sideThreads || [])].slice(0, 200);
    });
    return thread;
  }

  private getKbIndex(): KbIndex {
    if (this.kbCache && this.kbCache.version === this.kbVersion) return this.kbCache.index;
    const data = this.store.get();
    const index = buildKbIndex(
      (data.knowledgeDocs || []).map((d) => ({ id: d.id, collectionId: d.collectionId, name: d.name, content: d.content })),
    );
    this.kbCache = { version: this.kbVersion, index };
    return index;
  }

  private bumpKb(): void {
    this.kbVersion += 1;
    this.kbCache = null;
  }

  private searchKnowledgeAction(args: { query: string; collectionIds?: string[]; limit?: number }): {
    query: string;
    count: number;
    hits: Array<{ docId: string; docName: string; collectionId: string; collectionName: string; score: number; snippet: string }>;
  } {
    const data = this.store.get();
    if (!data.settings.knowledge.enabled) return { query: args.query, count: 0, hits: [] };
    const collIds = Array.isArray(args.collectionIds) ? args.collectionIds.map(String) : undefined;
    const hits = searchKnowledge(this.getKbIndex(), args.query, { limit: args.limit ?? data.settings.knowledge.topK, collectionIds: collIds });
    const collName = new Map((data.knowledgeCollections || []).map((c) => [c.id, c.name] as const));
    return {
      query: args.query,
      count: hits.length,
      hits: hits.map((h) => ({ docId: h.docId, docName: h.docName, collectionId: h.collectionId, collectionName: collName.get(h.collectionId) || h.collectionId, score: h.score, snippet: h.snippet })),
    };
  }

  private forecastsAction(): { generatedAt: string; forecasts: ReturnType<typeof forecastAccounts> } {
    const data = this.store.get();
    return {
      generatedAt: nowIso(),
      forecasts: forecastAccounts(data.quotaSnapshots || [], data.accounts || [], data.settings.quotaWarnPercent, new Date()),
    };
  }

  private storageInfo(): StorageStatus {
    this.diskCheck = checkDiskSpace(path.dirname(this.store.filePath), this.minFreeDiskBytes);
    const data = this.store.get();
    return {
      dataFile: this.store.filePath,
      imagesDir: this.imagesDir,
      defaultDataDir: this.info.defaultDataDir || path.dirname(this.store.filePath),
      pointerFile: this.info.pointerFile || '',
      dataDirSource: this.info.dataDirSource || 'default',
      disk: {
        ok: this.diskCheck.ok,
        path: this.diskCheck.path,
        freeBytes: this.diskCheck.freeBytes,
        totalBytes: this.diskCheck.totalBytes,
        minFreeBytes: this.diskCheck.minFreeBytes,
        ...(this.diskCheck.warning ? { warning: this.diskCheck.warning } : {}),
      },
      ...(this.diskCheck.warning ? { warning: this.diskCheck.warning } : {}),
    };
  }

  private gatewayStatus(): GatewayStatus {
    const settings = this.store.get().settings;
    return {
      running: !!this.gateway,
      enabled: settings.gateway.enabled === true,
      port: this.gateway?.port ?? settings.gateway.port,
      url: this.gateway?.url ?? `http://127.0.0.1:${settings.gateway.port}`,
      baseUrl: this.gateway?.baseUrl ?? `http://127.0.0.1:${settings.gateway.port}/v1`,
      token: settings.gateway.token,
      ...(this.gatewayError ? { error: this.gatewayError } : {}),
    };
  }

  private studioBridgeStatus(): StudioBridgeStatus {
    const s = this.store.get().settings.studioBridge;
    const problem = bridgeConfigProblem(s);
    return {
      enabled: s.enabled === true,
      configured: problem === null,
      baseUrl: s.baseUrl,
      tokenSet: !!(s.token || '').trim(),
      problem,
      autoFallbackOnImage: s.autoFallbackOnImage !== false,
      autoFallbackOnVideo: s.autoFallbackOnVideo !== false,
    };
  }

  /** Invoke a provider with API failover, optional PII shield, thinking control, usage & routing logs. */
  private async invokeProvider(
    target: ChatTarget,
    messages: ModelCallInput['messages'],
    opts: InvokeOptions,
  ): Promise<ModelCallOutput> {
    const data = this.store.get();
    const settings = data.settings;
    const startProvider = data.providers.find((p) => p.id === target.providerId);
    const startModel = (target.model || startProvider?.model || '').trim();
    const started = Date.now();

    // v0.4 PII privacy shield: redact before sending to cloud, restore on the way back (including streaming deltas).
    let sendMessages = messages;
    let redactions: PiiVaultEntry[] = [];
    let piiCounts: Record<string, number> | undefined;
    let piiTotal = 0;
    if (settings.pii?.enabled) {
      const red = redactPiiMessages(messages, optionsFromSettings(settings.pii));
      sendMessages = red.messages;
      redactions = red.redactions;
      piiCounts = red.counts;
      piiTotal = red.total;
    }
    const textRestorer = redactions.length > 0 ? createPiiStreamRestorer(redactions) : null;
    const reasoningRestorer = redactions.length > 0 ? createPiiStreamRestorer(redactions) : null;
    const userOnDelta = opts.onDelta;
    const userOnReasoning = opts.onReasoning;
    const wrappedDelta = userOnDelta && textRestorer ? (d: string) => { const r = textRestorer.push(d); if (r) userOnDelta(r); } : userOnDelta;
    const wrappedReasoning = userOnReasoning && reasoningRestorer ? (d: string) => { const r = reasoningRestorer.push(d); if (r) userOnReasoning(r); } : userOnReasoning;

    try {
      const out = await this.invokeProviderOnce(target, sendMessages, { ...opts, onDelta: wrappedDelta, onReasoning: wrappedReasoning });
      if (userOnDelta && textRestorer) {
        const tail = textRestorer.flush();
        if (tail) userOnDelta(tail);
      }
      if (userOnReasoning && reasoningRestorer) {
        const tail = reasoningRestorer.flush();
        if (tail) userOnReasoning(tail);
      }
      const restoredText = redactions.length > 0 ? restorePii(out.text || '', redactions) : out.text || '';
      const restoredReasoning = out.reasoningText && redactions.length > 0 ? restorePii(out.reasoningText, redactions) : out.reasoningText;
      this.recordUsage({
        providerId: out.route?.selectedProviderId || target.providerId,
        providerName: out.providerName || startProvider?.name || target.providerId,
        model: out.model || startModel,
        mode: opts.mode || opts.stage || 'chat',
        stage: opts.stage,
        requestId: opts.requestId,
        usage: out.usage,
        ok: true,
        ms: typeof out.ms === 'number' ? out.ms : Date.now() - started,
        chars: Array.from(restoredText).length,
        ttftMs: out.ttftMs ?? null,
        tps: out.tps ?? null,
        tpsSource: out.tpsSource,
        charsPerSec: out.charsPerSec ?? null,
      });
      return {
        ...out,
        text: restoredText,
        ...(restoredReasoning ? { reasoningText: restoredReasoning } : {}),
        ...(piiTotal > 0 ? { pii: { total: piiTotal, counts: piiCounts || {} } } : {}),
      };
    } catch (err) {
      const msg = (err as Error)?.message || String(err);
      const isAbort = (err as { name?: string })?.name === 'AbortError' || /aborted|已取消/i.test(msg);
      if (!isAbort) {
        this.recordUsage({
          providerId: target.providerId,
          providerName: startProvider?.name || target.providerId,
          model: startModel,
          mode: opts.mode || opts.stage || 'chat',
          stage: opts.stage,
          requestId: opts.requestId,
          ok: false,
          ms: Date.now() - started,
          error: msg,
        });
      }
      throw err;
    }
  }

  private async invokeProviderOnce(
    target: ChatTarget,
    messages: ModelCallInput['messages'],
    opts: InvokeOptions,
  ): Promise<ModelCallOutput> {
    const data = this.store.get();
    const settings = data.settings;
    const startProvider = data.providers.find((p) => p.id === target.providerId);
    if (!startProvider) throw new Error(`端点不存在：${target.providerId}`);
    const startModel = (target.model || startProvider.model || '').trim();
    const auto = settings.autoSwitch;
    const thinkingLevel: ThinkingLevel = normalizeThinkingLevel(opts.thinking, settings.thinking?.defaultLevel || 'auto');
    const extraJson = opts.thinkingExtraJson;
    const sessionKey = opts.sessionKey ? String(opts.sessionKey).slice(0, 120) : null;
    const strategy: AutoSwitchStrategy = opts.strategyOverride || this.strategy();
    const retryStatuses = normalizeRetryStatuses(auto.retryStatuses ?? DEFAULT_RETRY_STATUSES);
    const backoffBaseMs = auto.backoffBaseMs ?? 500;
    const backoffMaxMs = auto.backoffMaxMs ?? 8000;
    const source = opts.source || 'chat';

    const callOnce = async (prov: ApiProvider, model: string) => {
      // v0.4 unified thinking control (mapped per provider/model family, + optional pass-through JSON).
      let thinkParams: Record<string, unknown> = {};
      if (thinkingLevel !== 'auto' || extraJson || opts.invoke?.extraBody) {
        const applied = applyThinking({ presetId: prov.presetId, model, baseUrl: prov.baseUrl }, thinkingLevel, extraJson);
        thinkParams = applied.params;
      }
      const extraBody = { ...(opts.invoke?.extraBody || {}), ...thinkParams };
      try {
        const res = await streamChat({
          baseUrl: prov.baseUrl,
          apiKey: prov.apiKey,
          model,
          messages,
          temperature: opts.invoke?.temperature !== undefined ? opts.invoke.temperature : prov.temperature,
          maxTokens: opts.invoke?.maxTokens !== undefined ? opts.invoke.maxTokens : prov.maxTokens ?? null,
          signal: opts.signal,
          fetchImpl: this.fetchImpl,
          onDelta: opts.onDelta,
          onReasoning: opts.onReasoning,
          extraBody: Object.keys(extraBody).length > 0 ? extraBody : undefined,
        });
        // Any successful call proves the key works → clear the auth-error health flag.
        if (prov.authError || (prov.authErrorCount ?? 0) > 0) this.clearProviderAuthError(prov.id);
        return res;
      } catch (err) {
        // v0.3 health guard: track consecutive 401/403 auth errors.
        if (err instanceof LLMError && (err.status === 401 || err.status === 403)) {
          this.recordProviderAuthError(prov.id, err.message || `HTTP ${err.status}`);
        }
        throw err;
      }
    };

    if (!auto.enabled) {
      const t0 = Date.now();
      try {
        const res = await callOnce(startProvider, startModel);
        this.pushRoutingLog({
          source,
          requestId: opts.requestId,
          sessionKey,
          strategy,
          requestedProviderId: startProvider.id,
          selectedProviderId: startProvider.id,
          selectedProviderName: startProvider.name,
          selectedModel: startModel,
          failoverOccurred: false,
          failoverReason: null,
          attempts: [{ id: startProvider.id, name: startProvider.name, ok: true }],
          retries: 0,
          ms: res.ms,
          ok: true,
          via: 'cloud',
        });
        return {
          text: res.text,
          usage: res.usage,
          ms: res.ms,
          model: startModel,
          providerName: startProvider.name,
          reasoningText: res.reasoningText,
          ttftMs: res.ttftMs,
          tps: res.tps,
          tpsSource: res.tpsSource,
          charsPerSec: res.charsPerSec,
          route: { strategy, selectedProviderId: startProvider.id, selectedProviderName: startProvider.name, failoverOccurred: false, failoverReason: null, sticky: false, attempts: 1, retries: 0 },
        };
      } catch (err) {
        this.pushRoutingLog({
          source,
          requestId: opts.requestId,
          sessionKey,
          strategy,
          requestedProviderId: startProvider.id,
          selectedProviderId: startProvider.id,
          selectedProviderName: startProvider.name,
          selectedModel: startModel,
          failoverOccurred: false,
          failoverReason: null,
          attempts: [{ id: startProvider.id, name: startProvider.name, ok: false, status: getErrorStatus(err), error: errorMessage(err) }],
          retries: 0,
          ms: Date.now() - t0,
          ok: false,
          error: errorMessage(err),
          via: 'cloud',
        });
        throw err;
      }
    }

    // v0.3: endpoints flagged with consecutive auth errors are temporarily excluded from failover attempts.
    const basePool = opts.invoke?.poolOverride ? opts.invoke.poolOverride : buildProviderPool(data.providers, startProvider);
    const poolProviders = basePool.filter((p) => p.authError !== true);
    if (startProvider.authError === true && !poolProviders.some((p) => p.id === startProvider.id) && poolProviders.length === 0) {
      throw new LLMError(
        `端点「${startProvider.name}」已被标记为认证失败（401/403），已暂停自动重试；请在「端点管理」检查 API Key 并重新测试`,
        { status: 401, code: 'AUTH_ERROR' },
      );
    }
    const poolCandidates: FailoverCandidate[] = poolProviders.map((p, i) => providerToCandidate(p, i));
    const poolKey = opts.invoke?.poolKeyOverride || providerPoolKey(startProvider);
    let lastUsedId: string | null = data.settings.rrCursorProviders[poolKey] || null;

    // If the requested endpoint is cooling down (or disabled / auth-flagged), switch to an eligible backup right away.
    let startId = startProvider.id;
    let forcedSwitchReason: string | null = null;
    const startCand = poolCandidates.find((c) => c.id === startProvider.id);
    if (!startCand && poolCandidates.length > 0) {
      const alt = selectCandidate(poolCandidates, { now: new Date(), strategy, lastUsedId });
      if (alt) {
        const reason = '原端点认证失败（401/403），已暂时跳过自动重试';
        if (opts.requestId) {
          this.emitChat({ requestId: opts.requestId, type: 'switch', stage: opts.stage || 'broadcast', participant: opts.participant || 'p0', from: startProvider.name, to: alt.name, reason });
        }
        startId = alt.id;
        forcedSwitchReason = reason;
      }
    } else if (startCand && (startCand.disabled === true || isCoolingDown(startCand, new Date()))) {
      const alt = selectCandidate(poolCandidates, { now: new Date(), strategy, lastUsedId });
      if (alt) {
        const reason = '原端点冷却中，自动改用备用端点';
        if (opts.requestId) {
          this.emitChat({ requestId: opts.requestId, type: 'switch', stage: opts.stage || 'broadcast', participant: opts.participant || 'p0', from: startProvider.name, to: alt.name, reason });
        }
        startId = alt.id;
        forcedSwitchReason = reason;
      }
    }

    // v0.4 Session Affinity: a healthy bound endpoint stays bound to this session.
    const affEnabled = auto.sessionAffinity !== false && !!sessionKey;
    const affKey = affEnabled && sessionKey ? affinityKey(poolKey, sessionKey) : null;
    const affTtl = auto.affinityTtlMinutes ?? 120;
    const boundId = affKey ? getAffinityId(data.sessionAffinity || [], affKey, affTtl, new Date()) : null;

    let outcome: RouteOutcome<FailoverCandidate, { res: Awaited<ReturnType<typeof callOnce>>; prov: ApiProvider; model: string }>;
    try {
      outcome = await runRoute({
        pool: poolCandidates,
        startId,
        requestedId: startProvider.id,
        strategy,
        maxRetries: Math.max(0, Math.min(10, Math.round(auto.maxRetries))),
        cooldownMs: Math.max(1, auto.cooldownMinutes) * 60_000,
        retryStatuses,
        backoffBaseMs,
        backoffMaxMs,
        now: () => new Date(),
        signal: opts.signal,
        attempt: async (candidate) => {
          const prov = poolProviders.find((p) => p.id === candidate.id) || startProvider;
          const model = prov.id === startProvider.id ? startModel : (prov.model || '').trim();
          const res = await callOnce(prov, model);
          return { res, prov, model };
        },
        onCooldown: (candidate, untilIso) => {
          this.store.mutate((draft) => {
            const p = draft.providers.find((x) => x.id === candidate.id);
            if (p) p.cooldownUntil = untilIso;
          });
        },
        onSwitch: ({ from, to, reason }) => {
          if (opts.requestId) {
            this.emitChat({ requestId: opts.requestId, type: 'switch', stage: opts.stage || 'broadcast', participant: opts.participant || 'p0', from: from.name, to: to.name, reason });
          }
        },
        lastUsedId,
        forcedSwitchReason,
        affinity: affKey
          ? {
              enabled: true,
              sessionKey: affKey,
              boundId,
              onBind: (id) => {
                if (!affKey) return;
                this.store.mutate((draft) => {
                  draft.sessionAffinity = setAffinityId(draft.sessionAffinity || [], affKey, id, new Date());
                });
              },
            }
          : undefined,
      });
    } catch (err) {
      const errAttempts = (err as { attempts?: Array<{ candidateId: string; candidateName: string; ok: boolean; error?: string; status?: number }> }).attempts || [];
      this.pushRoutingLog({
        source,
        requestId: opts.requestId,
        sessionKey,
        strategy,
        requestedProviderId: startProvider.id,
        selectedProviderId: null,
        selectedProviderName: null,
        selectedModel: null,
        failoverOccurred: errAttempts.length > 1,
        failoverReason: errAttempts.length > 1 ? errAttempts[errAttempts.length - 1]?.error || null : null,
        attempts: errAttempts.map((a) => ({ id: a.candidateId, name: a.candidateName, ok: a.ok, error: a.error, ...(typeof a.status === 'number' ? { status: a.status } : {}) })),
        retries: Math.max(0, errAttempts.length - 1),
        ms: 0,
        ok: false,
        error: errorMessage(err),
        via: 'cloud',
      });
      throw err;
    }

    const used = outcome.used;
    const usedProv = poolProviders.find((p) => p.id === used.id) || startProvider;
    const sw = outcome.switches[outcome.switches.length - 1];
    if (strategy === 'round_robin' || outcome.switches.length > 0 || startId !== startProvider.id) {
      this.store.mutate((draft) => {
        draft.settings.rrCursorProviders[poolKey] = used.id;
      });
    }
    this.pushRoutingLog({
      source,
      requestId: opts.requestId,
      sessionKey,
      strategy,
      requestedProviderId: startProvider.id,
      selectedProviderId: usedProv.id,
      selectedProviderName: usedProv.name,
      selectedModel: outcome.result.model,
      sticky: outcome.sticky,
      failoverOccurred: outcome.failoverOccurred,
      failoverReason: outcome.failoverReason,
      attempts: outcome.attempts.map((a) => ({ id: a.candidateId, name: a.candidateName, ok: a.ok, ...(a.status !== undefined && a.status !== null ? { status: a.status } : {}), ...(a.error ? { error: a.error } : {}) })),
      retries: outcome.retries,
      ms: outcome.result.res.ms,
      ok: true,
      via: 'cloud',
    });
    return {
      text: outcome.result.res.text,
      usage: outcome.result.res.usage,
      ms: outcome.result.res.ms,
      model: outcome.result.model,
      providerName: usedProv.name,
      switchedFrom: sw ? sw.from.name : startId !== startProvider.id ? startProvider.name : undefined,
      reasoningText: outcome.result.res.reasoningText,
      ttftMs: outcome.result.res.ttftMs,
      tps: outcome.result.res.tps,
      tpsSource: outcome.result.res.tpsSource,
      charsPerSec: outcome.result.res.charsPerSec,
      route: {
        strategy,
        selectedProviderId: usedProv.id,
        selectedProviderName: usedProv.name,
        failoverOccurred: outcome.failoverOccurred,
        failoverReason: outcome.failoverReason,
        sticky: outcome.sticky,
        attempts: outcome.attempts.length,
        retries: outcome.retries,
      },
    };
  }

  private buildCaller(requestId: string, signal?: AbortSignal, mode?: string, extra: { thinking?: ThinkingLevel; thinkingExtraJson?: string; sessionKey?: string | null } = {}) {
    return async (input: ModelCallInput): Promise<ModelCallOutput> => {
      return this.invokeProvider(input.target, input.messages, {
        signal: input.signal || signal,
        onDelta: input.onDelta,
        onReasoning: input.onReasoning,
        requestId,
        stage: input.stage,
        participant: input.participant,
        mode: mode || input.stage || 'chat',
        thinking: extra.thinking,
        thinkingExtraJson: extra.thinkingExtraJson,
        sessionKey: extra.sessionKey || null,
        source: 'chat',
      });
    };
  }

  /** Controlled multi-model broadcast used by the local MCP server and scheduled tasks (non-streaming). */
  private async runBroadcastForMcp(args: { prompt: string; providerIds: string[]; systemPrompt?: string; mode?: string; source?: 'mcp' | 'schedule'; strategy?: string; sessionId?: string }): Promise<Array<ScheduledRunResult & { selectedAccountId?: string; strategy?: AutoSwitchStrategy; failoverOccurred?: boolean; failoverReason?: string | null; ttftMs?: number | null; tps?: number | null; tpsSource?: string }>> {
    const messages: ChatMessage[] = [];
    if (args.systemPrompt && args.systemPrompt.trim()) messages.push({ role: 'system', content: args.systemPrompt.trim() });
    messages.push({ role: 'user', content: args.prompt });
    const strategyOverride: AutoSwitchStrategy | undefined =
      args.strategy === 'remaining_desc' || args.strategy === 'soonest_reset' || args.strategy === 'round_robin' ? args.strategy : undefined;
    const source = args.source || 'mcp';
    return Promise.all(
      args.providerIds.map(async (id) => {
        const p = this.store.get().providers.find((x) => x.id === id);
        if (!p) return { providerId: id, providerName: id, model: '', text: '', error: `端点不存在：${id}` };
        try {
          const out = await this.invokeProvider(
            { providerId: id },
            messages,
            { mode: args.mode || 'mcp', stage: 'broadcast', source, sessionKey: args.sessionId || null, strategyOverride },
          );
          return {
            providerId: id,
            providerName: out.providerName || p.name,
            model: out.model || p.model,
            text: out.text,
            ms: out.ms,
            usage: out.usage,
            selectedAccountId: out.route?.selectedProviderId || id,
            strategy: out.route?.strategy,
            failoverOccurred: out.route?.failoverOccurred === true,
            failoverReason: out.route?.failoverReason ?? null,
            ttftMs: out.ttftMs ?? null,
            tps: out.tps ?? null,
            tpsSource: out.tpsSource,
          };
        } catch (err) {
          return { providerId: id, providerName: p.name, model: p.model, text: '', error: (err as Error)?.message || String(err), selectedAccountId: id, failoverOccurred: false, failoverReason: null };
        }
      }),
    );
  }

  // ---------- MCP ----------

  private mcpStatus(): McpStatus {
    const settings = this.store.get().settings;
    return {
      running: !!this.mcp,
      port: this.mcp?.port ?? settings.mcpPort,
      url: this.mcp?.url ?? `http://127.0.0.1:${settings.mcpPort}/mcp`,
      token: settings.mcpToken,
      ...(this.mcpError ? { error: this.mcpError } : {}),
      tools: MCP_TOOL_SUMMARY,
    };
  }

  /** v0.4: router account pick exposed to MCP (transparent switch info, never any secret). */
  private pickAccountForMcp(args: { platformId: string; strategy?: string; sessionId?: string; fromAccountId?: string; excludeIds?: string[] }): unknown {
    const data = this.store.get();
    const settings = data.settings;
    const now = new Date();
    const strategy: AutoSwitchStrategy =
      args.strategy === 'remaining_desc' || args.strategy === 'soonest_reset' || args.strategy === 'round_robin' ? args.strategy : this.strategy();
    const affEnabled = settings.autoSwitch.sessionAffinity !== false && !!args.sessionId;
    const affKey = affEnabled && args.sessionId ? `account:${args.sessionId}` : null;
    const affinityAccountId = affKey ? getAffinityId(data.sessionAffinity || [], affKey, settings.autoSwitch.affinityTtlMinutes ?? 120, now) : null;
    const excludeIds = Array.isArray(args.excludeIds) ? args.excludeIds.map((x) => String(x)) : [];
    const pick = pickAccountRoute(data.accounts, {
      platformId: args.platformId,
      strategy,
      warnPercent: settings.quotaWarnPercent,
      now,
      excludeIds,
      lastAccountId: settings.rrCursorAccounts[args.platformId] || null,
      affinityAccountId,
      requestedAccountId: args.fromAccountId || null,
    });
    if (pick.selected) {
      this.store.mutate((draft) => {
        draft.settings.rrCursorAccounts[args.platformId] = pick.selected!.accountId;
        if (affKey) draft.sessionAffinity = setAffinityId(draft.sessionAffinity || [], affKey, pick.selected!.accountId, now);
      });
    }
    const sel = pick.selected;
    return {
      ok: !!sel,
      platformId: args.platformId,
      selectedAccountId: sel?.accountId || null,
      selectedAccountName: sel?.name || null,
      quota: sel
        ? {
            remaining: sel.quota.remaining,
            total: sel.quota.total,
            percent: sel.quota.percent,
            unit: sel.quota.unit,
            resetAt: sel.quota.resetAt,
            state: sel.quota.state,
            windows: sel.windows.map((w) => ({ kind: w.kind, remaining: w.remaining, total: w.total, percent: w.percent, resetAt: w.resetAt, state: w.state })),
          }
        : null,
      strategy,
      failoverOccurred: pick.failoverOccurred,
      failoverReason: pick.failoverReason,
      sticky: pick.sticky,
      message: sel ? `已按「${strategy}」选中账号「${sel.name}」` : `平台 ${args.platformId} 没有可用账号`,
      ranked: pick.ranked.slice(0, 10).map((r) => ({
        rank: r.rank,
        accountId: r.accountId,
        name: r.name,
        usable: r.usable,
        state: r.quota.state,
        remaining: r.quota.remaining,
        total: r.quota.total,
        percent: r.quota.percent,
        soonestResetMs: r.soonestResetMs,
      })),
      positiveOrderNote: 'remaining_desc 排行：剩余额度百分比从高到低（rank 1 最高）；绝不打乱为正排',
    };
  }

  private async startMcp(port?: number): Promise<McpStatus> {
    if (this.mcp) return this.mcpStatus();
    const settings = this.store.get().settings;
    const wantPort = typeof port === 'number' && port > 0 ? port : settings.mcpPort;
    try {
      const handle = await startMcpServer({
        token: settings.mcpToken,
        port: wantPort,
        host: '127.0.0.1',
        version: APP_VERSION,
        getAccounts: () => this.store.get().accounts,
        getQuotaSummary: () => this.quotaSummary(),
        getProviders: () =>
          this.store.get().providers.map((p) => ({
            id: p.id,
            name: p.name,
            presetId: p.presetId,
            model: p.model,
            baseUrl: p.baseUrl,
            disabled: p.disabled === true,
            coolingDown: isCoolingDown({ cooldownUntil: p.cooldownUntil }, new Date()),
          })),
        getNotes: () => this.store.get().notes,
        getUsageSummary: () => {
          const u = this.usageData();
          return { summary: u.summary, alerts: u.alerts };
        },
        runBroadcast: (args) => this.runBroadcastForMcp({ ...args, mode: 'mcp', source: 'mcp' }),
        warnPercent: () => this.store.get().settings.quotaWarnPercent,
        // v0.4 MCP 2.0: per-conversation tool toggles + isolated side-thread per call + routing tools
        getConversationTools: (conversationId: string): McpConversationInfo | null => {
          const conv = (this.store.get().conversations || []).find((c) => c.id === conversationId);
          return conv ? { id: conv.id, name: conv.name, mcpToolIds: conv.mcpToolIds || [] } : null;
        },
        createSideThread: (info) => {
          const thread = this.pushSideThread({
            kind: 'mcp',
            title: `MCP · ${info.toolName}`,
            toolName: info.toolName,
            conversationId: info.conversationId ?? null,
            ok: info.ok,
            summary: info.summary,
            selectedAccountId: info.selectedAccountId ?? null,
            selectedAccountName: info.selectedAccountName ?? null,
            strategy: info.strategy ?? null,
            failoverOccurred: info.failoverOccurred === true,
            failoverReason: info.failoverReason ?? null,
            ms: info.ms,
          });
          return thread.id;
        },
        pickAccount: (args) => this.pickAccountForMcp(args),
        getForecasts: () => this.forecastsAction().forecasts,
        searchKnowledge: (args) => this.searchKnowledgeAction(args),
      });
      this.mcp = handle;
      this.mcpError = null;
      this.store.mutate((draft) => {
        draft.settings.mcpEnabled = true;
        draft.settings.mcpPort = handle.port;
      });
      return this.mcpStatus();
    } catch (err) {
      this.mcpError = (err as Error)?.message || String(err);
      this.mcp = null;
      throw new Error(`本地 MCP 启动失败：${this.mcpError}`);
    }
  }

  private async stopMcp(): Promise<McpStatus> {
    if (this.mcp) {
      try {
        await this.mcp.close();
      } catch {
        /* ignore */
      }
      this.mcp = null;
    }
    this.mcpError = null;
    this.store.mutate((draft) => {
      draft.settings.mcpEnabled = false;
    });
    return this.mcpStatus();
  }

  /** Restore MCP server on startup if it was enabled in settings. */
  async resumeMcpIfEnabled(): Promise<void> {
    const settings = this.store.get().settings;
    if (settings.mcpEnabled && !this.mcp) {
      try {
        await this.startMcp(settings.mcpPort);
      } catch {
        /* status reports the error */
      }
    }
  }

  // ---------- v0.4: unified local OpenAI-compatible proxy gateway ----------

  private async startGateway(port?: number): Promise<GatewayStatus> {
    if (this.gateway) return this.gatewayStatus();
    const settings = this.store.get().settings;
    const wantPort = typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : settings.gateway.port;
    try {
      const handle = await startGatewayServer({
        token: settings.gateway.token,
        port: wantPort,
        host: '127.0.0.1',
        version: APP_VERSION,
        getProviders: () =>
          this.store.get().providers.map((p) => ({
            id: p.id,
            name: p.name,
            model: p.model,
            presetId: p.presetId,
            disabled: p.disabled === true,
            coolingDown: isCoolingDown({ cooldownUntil: p.cooldownUntil }, new Date()),
            authError: p.authError === true,
            ready: providerReady(p),
          })),
        runChat: (req) => this.gatewayRunChat(req),
      });
      this.gateway = handle;
      this.gatewayError = null;
      this.store.mutate((draft) => {
        draft.settings.gateway.enabled = true;
        draft.settings.gateway.port = handle.port;
      });
      return this.gatewayStatus();
    } catch (err) {
      this.gatewayError = (err as Error)?.message || String(err);
      this.gateway = null;
      throw new Error(`本机代理网关启动失败：${this.gatewayError}`);
    }
  }

  private async stopGateway(): Promise<GatewayStatus> {
    if (this.gateway) {
      try {
        await this.gateway.close();
      } catch {
        /* ignore */
      }
      this.gateway = null;
    }
    this.gatewayError = null;
    this.store.mutate((draft) => {
      draft.settings.gateway.enabled = false;
    });
    return this.gatewayStatus();
  }

  /** Restore the local gateway on startup if it was enabled. */
  async resumeGatewayIfEnabled(): Promise<void> {
    const settings = this.store.get().settings;
    if (settings.gateway.enabled && !this.gateway) {
      try {
        await this.startGateway(settings.gateway.port);
      } catch {
        /* status reports the error */
      }
    }
  }

  /** One OpenAI-compatible gateway request: resolve the provider pool, call with failover, create a side-thread. */
  private async gatewayRunChat(req: GatewayChatRequest): Promise<GatewayChatOutcome> {
    const started = Date.now();
    const data = this.store.get();
    const model = (req.model || 'auto').trim();
    const lower = model.toLowerCase();
    const strategy = this.strategy();
    const now = new Date();
    const ready = data.providers.filter((p) => providerReady(p) && p.disabled !== true && p.authError !== true);
    let startProvider: ApiProvider | null = null;
    let poolOverride: ApiProvider[] | undefined;
    let poolKeyOverride: string | undefined;

    if (!lower || lower === 'auto' || lower === 'agentdeck-auto') {
      if (ready.length === 0) {
        return { ok: false, text: '', model, providerId: '', providerName: '', ms: Date.now() - started, error: '本机网关当前没有可用的 API 端点（请先在「端点管理」中添加并启用）', status: 503 };
      }
      poolOverride = ready;
      poolKeyOverride = 'gateway:auto';
      const cand = selectCandidate(ready.map((p, i) => providerToCandidate(p, i)), {
        now,
        strategy,
        lastUsedId: data.settings.rrCursorProviders['gateway:auto'] || null,
      });
      startProvider = (cand && ready.find((p) => p.id === cand.id)) || ready[0];
    } else {
      const byId = data.providers.find((p) => p.id === model);
      if (byId) {
        startProvider = byId;
      } else {
        const byModel = data.providers.filter((p) => (p.model || '').trim().toLowerCase() === lower && providerReady(p) && !p.disabled);
        if (byModel.length === 0) {
          return { ok: false, text: '', model, providerId: '', providerName: '', ms: Date.now() - started, error: `本机网关找不到模型或端点：${model}`, status: 404 };
        }
        poolOverride = byModel;
        poolKeyOverride = `gateway:model:${lower}`;
        const cand = selectCandidate(byModel.map((p, i) => providerToCandidate(p, i)), {
          now,
          strategy,
          lastUsedId: data.settings.rrCursorProviders[poolKeyOverride] || null,
        });
        startProvider = (cand && byModel.find((p) => p.id === cand.id)) || byModel[0];
      }
    }
    if (!startProvider) {
      return { ok: false, text: '', model, providerId: '', providerName: '', ms: Date.now() - started, error: '本机网关没有可用的 API 端点', status: 503 };
    }

    const requestId = `gw_${shortId()}`;
    try {
      const out = await this.invokeProvider(
        { providerId: startProvider.id },
        req.messages,
        {
          signal: req.signal,
          onDelta: req.onDelta,
          requestId,
          stage: 'gateway',
          mode: 'gateway',
          source: 'gateway',
          sessionKey: req.sessionKey,
          thinking: 'auto',
          invoke: {
            extraBody: req.extra,
            temperature: req.temperature,
            maxTokens: req.maxTokens ?? null,
            poolOverride,
            poolKeyOverride,
          },
        },
      );
      const thread = this.pushSideThread({
        kind: 'gateway',
        title: `本机网关 · ${model}`,
        conversationId: null,
        ok: true,
        summary: `模型 ${out.model || model}，${out.ms ?? 0}ms${out.route?.failoverOccurred ? `，发生过切号：${out.route.failoverReason || ''}` : ''}`,
        selectedAccountId: out.route?.selectedProviderId || startProvider.id,
        selectedAccountName: out.providerName || startProvider.name,
        strategy: out.route?.strategy || strategy,
        failoverOccurred: out.route?.failoverOccurred === true,
        failoverReason: out.route?.failoverReason ?? null,
        ms: out.ms ?? Date.now() - started,
        requestIds: [requestId],
      });
      this.store.mutate((draft) => {
        const last = (draft.routingLog || []).find((e) => e.requestId === requestId);
        if (last) last.sideThreadId = thread.id;
      });
      return {
        ok: true,
        text: out.text,
        reasoningText: out.reasoningText,
        usage: out.usage,
        model: out.model || model,
        providerId: out.route?.selectedProviderId || startProvider.id,
        providerName: out.providerName || startProvider.name,
        strategy: out.route?.strategy || strategy,
        failoverOccurred: out.route?.failoverOccurred === true,
        failoverReason: out.route?.failoverReason ?? null,
        sticky: out.route?.sticky === true,
        sideThreadId: thread.id,
        ms: out.ms ?? Date.now() - started,
        ttftMs: out.ttftMs ?? null,
        tps: out.tps ?? null,
        tpsSource: out.tpsSource,
      };
    } catch (err) {
      const msg = errorMessage(err);
      const thread = this.pushSideThread({
        kind: 'gateway',
        title: `本机网关 · ${model}`,
        conversationId: null,
        ok: false,
        summary: msg.slice(0, 300),
        selectedAccountId: startProvider.id,
        selectedAccountName: startProvider.name,
        strategy,
        failoverOccurred: false,
        failoverReason: null,
        ms: Date.now() - started,
        requestIds: [requestId],
      });
      this.store.mutate((draft) => {
        const last = (draft.routingLog || []).find((e) => e.requestId === requestId);
        if (last) last.sideThreadId = thread.id;
      });
      const status = getErrorStatus(err);
      return {
        ok: false,
        text: '',
        model,
        providerId: startProvider.id,
        providerName: startProvider.name,
        sideThreadId: thread.id,
        ms: Date.now() - started,
        error: msg,
        status: status && status >= 400 && status < 600 ? status : 502,
      };
    }
  }

  // ---------- images ----------

  private saveImageFile(base64: string, mime: string, nameHint?: string): string {
    fs.mkdirSync(this.imagesDir, { recursive: true });
    const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : mime.includes('gif') ? 'gif' : 'jpg';
    const safeHint = (nameHint || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || `img_${shortId()}`;
    const file = path.join(this.imagesDir, `${safeHint}.${ext}`);
    // v0.4: atomic write (never leave half-written image files behind).
    atomicWriteFileSync(file, Buffer.from(base64, 'base64'), { mode: 0o600 });
    return file;
  }

  private recordImageTask(task: ImageTask): void {
    this.store.mutate((draft) => {
      draft.imageTasks.unshift(task);
      if (draft.imageTasks.length > 100) draft.imageTasks = draft.imageTasks.slice(0, 100);
    });
  }

  private async generateImageAction(payload: Payload): Promise<ImageGenerateResult> {
    const data = this.store.get();
    const channelId = String(payload.channelId || '');
    const channel = data.imageChannels.find((c) => c.id === channelId);
    if (!channel) throw new Error('生图通道不存在');
    const req: ImageGenerateRequest = {
      channelId,
      prompt: String(payload.prompt || '').trim(),
      negativePrompt: payload.negativePrompt ? String(payload.negativePrompt) : undefined,
      width: Number(payload.width) || 1024,
      height: Number(payload.height) || 1024,
      model: payload.model ? String(payload.model) : undefined,
      count: Number(payload.count) || 1,
      seed: payload.seed !== undefined && payload.seed !== null && payload.seed !== '' ? Number(payload.seed) : null,
    };
    if (!req.prompt) throw new Error('请输入生图提示词（Prompt）');

    const auto = data.settings.autoSwitch;
    const bridge = data.settings.studioBridge;
    const attemptWith = async (ch: ImageChannel) => generateImage(req, ch, { fetchImpl: this.fetchImpl });
    const started = Date.now();

    const recordAndSave = (result: ImageGenerateResult): ImageGenerateResult => {
      const savedPaths: string[] = [];
      for (const img of result.images) {
        if (img.base64) {
          try {
            savedPaths.push(this.saveImageFile(img.base64, img.mime, `${result.id}_${savedPaths.length + 1}`));
          } catch {
            /* saving is best-effort */
          }
        }
      }
      if (savedPaths.length > 0) result.savedPaths = savedPaths;
      this.recordImageTask({
        id: result.id,
        mode: 'api',
        prompt: result.prompt,
        channelName: result.channelName,
        status: 'done',
        filePath: savedPaths[0],
        createdAt: result.createdAt,
      });
      return result;
    };

    try {
      let result: ImageGenerateResult;
      let switchedFrom: string | undefined;
      if (auto.enabled) {
        const poolChannels = buildImageChannelPool(data.imageChannels, channel);
        const pool = poolChannels.map((c, i) => imageChannelToCandidate(c, i));
        const outcome = await runWithAutoSwitch({
          pool,
          startId: channel.id,
          strategy: this.strategy(),
          maxRetries: Math.max(0, Math.min(6, Math.round(auto.maxRetries))),
          cooldownMs: Math.max(1, auto.cooldownMinutes) * 60_000,
          attempt: async (cand) => {
            const ch = poolChannels.find((c) => c.id === cand.id) || channel;
            const r = await attemptWith(ch);
            return { r, ch };
          },
          onCooldown: (cand, untilIso) => {
            this.store.mutate((draft) => {
              const c = draft.imageChannels.find((x) => x.id === cand.id);
              if (c) c.cooldownUntil = untilIso;
            });
          },
        });
        result = outcome.result.r;
        if (outcome.switches.length > 0) switchedFrom = outcome.switches[outcome.switches.length - 1].from.name;
      } else {
        result = await attemptWith(channel);
      }
      if (switchedFrom) result.switchedFrom = switchedFrom;
      if (!result.via) result.via = 'cloud';
      this.pushRoutingLog({
        source: 'image',
        strategy: this.strategy(),
        selectedProviderId: null,
        selectedProviderName: result.channelName,
        failoverOccurred: !!switchedFrom,
        failoverReason: switchedFrom ? `生图主通道触发限额，已切换到「${result.channelName}」` : null,
        attempts: [{ id: channel.id, name: result.channelName, ok: true }],
        retries: switchedFrom ? 1 : 0,
        ms: result.ms,
        ok: true,
        via: 'cloud',
      });
      return recordAndSave(result);
    } catch (err) {
      const cloudError = (err as Error)?.message || String(err);
      const status = getErrorStatus(err);
      const quotaFailure = status === 429 || status === 402 || (err instanceof AllEndpointsExhaustedError) || /insufficient_quota|quota|rate.?limit|429|额度|余额不足/i.test(cloudError);
      let localHint: string | null = null;
      let localError: string | null = null;

      // v0.4 local studio fallback: when cloud image APIs hit 429 / quota exhausted / no cloud channel left
      // and the user enabled the local RTX 8GB workbench fallback, fail over to lowvram-ai-studio v2.0.0.
      if (quotaFailure && bridge.enabled === true && bridge.autoFallbackOnImage !== false) {
        const problem = bridgeConfigProblem(bridge);
        if (problem) {
          localError = `本机工作台兜底配置无效：${problem}`;
        } else {
          try {
            const outcome = await runBridgeImage(
              bridge,
              { prompt: req.prompt, negative: req.negativePrompt, width: req.width, height: req.height, model: req.model, seed: req.seed ?? null, count: req.count },
              { fetchImpl: this.fetchImpl },
            );
            if (outcome.status === 'done' && outcome.items.length > 0) {
              const ms = Date.now() - started;
              const viaResult: ImageGenerateResult = {
                id: `img_${shortId()}`,
                channelId: channel.id,
                channelName: '本机工作台 (lowvram-ai-studio)',
                prompt: req.prompt,
                width: req.width,
                height: req.height,
                images: outcome.items.map((it) => ({ mime: it.mime || 'image/png', ...(it.base64 ? { base64: it.base64 } : {}), ...(it.url ? { url: it.url } : {}) })),
                ms,
                createdAt: nowIso(),
                switchedFrom: channel.name,
                via: 'local-studio',
                ...(outcome.jobId ? { bridgeJobId: outcome.jobId } : {}),
                note: `云端生图失败（${cloudError.slice(0, 160)}），已自动 failover 到本机工作台（RTX 8GB 兜底）`,
              };
              this.pushRoutingLog({
                source: 'image',
                strategy: this.strategy(),
                requestedProviderId: null,
                selectedProviderId: null,
                selectedProviderName: '本机工作台 (lowvram-ai-studio)',
                failoverOccurred: true,
                failoverReason: cloudError.slice(0, 300),
                attempts: [
                  { id: channel.id, name: channel.name, ok: false, ...(typeof status === 'number' ? { status } : {}), error: cloudError.slice(0, 300) },
                  { id: 'local-studio', name: '本机工作台', ok: true },
                ],
                retries: 1,
                ms,
                ok: true,
                via: 'local-studio',
              });
              return recordAndSave(viaResult);
            }
            localError = `本机工作台兜底未成功：${outcome.error || `任务状态 ${outcome.status}`}`;
          } catch (bridgeErr) {
            localError = `本机工作台兜底未生效：${bridgeFailureHint(bridgeErr)}`;
          }
        }
      } else if (quotaFailure && bridge.enabled !== true) {
        localHint = '可开启「设置 → 本机工作台兜底」：云端额度不足时会自动改用本机 lowvram-ai-studio v2.0.0 生图。';
      } else if (quotaFailure && bridge.autoFallbackOnImage === false) {
        localHint = '「本机工作台兜底」的生图自动兜底当前已关闭。';
      }

      const message = [cloudError, localError, localHint].filter(Boolean).join(' ');
      const failed: ImageGenerateResult = {
        id: `img_${shortId()}`,
        channelId,
        channelName: channel.name,
        prompt: req.prompt,
        width: req.width,
        height: req.height,
        images: [],
        ms: Date.now() - started,
        error: message,
        createdAt: nowIso(),
        via: 'cloud',
      };
      this.pushRoutingLog({
        source: 'image',
        strategy: this.strategy(),
        failoverOccurred: false,
        failoverReason: null,
        attempts: [{ id: channel.id, name: channel.name, ok: false, ...(typeof status === 'number' ? { status } : {}), error: cloudError.slice(0, 300) }],
        retries: 0,
        ms: failed.ms,
        ok: false,
        error: message.slice(0, 300),
        via: 'cloud',
      });
      this.recordImageTask({
        id: failed.id,
        mode: 'api',
        prompt: req.prompt,
        channelName: channel.name,
        status: 'error',
        error: message,
        createdAt: failed.createdAt,
      });
      return failed;
    }
  }

  // ---------- v0.2 quota probes ----------

  private async refreshAccountQuota(id: string): Promise<{
    ok: boolean;
    accountId: string;
    status: QuotaProbeOutcome['status'];
    supported: boolean;
    adapterId: string;
    checkedAt: string;
    message: string;
    error?: string;
    remaining: number | null;
    total: number | null;
    resetAt: string | null;
    account: Account;
  }> {
    const data = this.store.get();
    const acc = data.accounts.find((a) => a.id === id);
    if (!acc) throw new Error('账号不存在');
    const outcome = await runQuotaProbe(acc, { fetchImpl: this.fetchImpl, providers: data.providers });
    if (outcome.ok) {
      this.store.mutate((d) => {
        const a = d.accounts.find((x) => x.id === id);
        if (!a) return;
        a.quotaRemaining = outcome.remaining ?? null;
        a.quotaTotal = outcome.total ?? null;
        if (outcome.unit) a.quotaUnit = outcome.unit;
        a.quotaResetAt = outcome.resetAt ?? null;
        if (typeof a.quotaRemaining === 'number' && a.quotaRemaining > 0) a.cooldownUntil = null;
        a.quotaCheckedAt = outcome.checkedAt;
        a.quotaProbeError = null;
        a.quotaProbeAdapter = outcome.adapterId;
        a.updatedAt = nowIso();
      });
    } else if (outcome.status === 'error') {
      this.store.mutate((d) => {
        const a = d.accounts.find((x) => x.id === id);
        if (!a) return;
        a.quotaCheckedAt = outcome.checkedAt;
        a.quotaProbeError = outcome.error || outcome.message;
        a.quotaProbeAdapter = outcome.adapterId;
      });
    } else if (outcome.status === 'unsupported') {
      this.store.mutate((d) => {
        const a = d.accounts.find((x) => x.id === id);
        if (!a) return;
        a.quotaCheckedAt = outcome.checkedAt;
        a.quotaProbeError = null;
        a.quotaProbeAdapter = outcome.adapterId;
      });
    }
    const after = this.store.get().accounts.find((a) => a.id === id) || acc;
    return {
      ok: outcome.ok,
      accountId: id,
      status: outcome.status,
      supported: outcome.supported,
      adapterId: outcome.adapterId,
      checkedAt: outcome.checkedAt,
      message: outcome.message,
      ...(outcome.error ? { error: outcome.error } : {}),
      remaining: after.quotaRemaining,
      total: after.quotaTotal,
      resetAt: after.quotaResetAt,
      account: after,
    };
  }

  private usageData(data: AppData = this.store.get()): { summary: UsageSummary; alerts: BudgetAlert[] } {
    const summary = summarizeUsage(data.usageLedger || [], {
      now: new Date(),
      pricing: data.pricing,
      displayCurrency: data.settings.budget.currency,
      usdToCnyRate: data.settings.budget.usdToCnyRate,
    });
    const alerts = evaluateBudget(summary, data.settings.budget, data.settings.language);
    return { summary, alerts };
  }

  // ---------- v0.3 scheduler ----------

  private saveNoteDirect(title: string, content: string, source: string): { id: string } {
    let noteId = '';
    const ts = nowIso();
    this.store.mutate((d) => {
      const note: Note = { id: `note_${shortId()}`, title, content, source, createdAt: ts, updatedAt: ts };
      d.notes.unshift(note);
      noteId = note.id;
    });
    return { id: noteId };
  }

  private async runScheduledBroadcast(args: {
    prompt: string;
    providerIds: string[];
    systemPrompt?: string;
    mode: 'broadcast' | 'discussion';
    hostProviderId?: string;
  }): Promise<ScheduledRunResult[]> {
    const results = await this.runBroadcastForMcp({
      prompt: args.prompt,
      providerIds: args.providerIds,
      systemPrompt: args.systemPrompt,
      mode: 'schedule',
    });
    if (args.mode === 'discussion' && args.hostProviderId) {
      const okAnswers = results.filter((r) => !r.error && r.text.trim().length > 0);
      const host = this.store.get().providers.find((p) => p.id === args.hostProviderId);
      if (okAnswers.length > 0 && host) {
        const messages = buildDiscussionSummaryMessages(
          args.prompt,
          okAnswers.map((r) => ({ label: `${r.providerName}${r.model ? ` · ${r.model}` : ''}`, text: r.text })),
        );
        try {
          const out = await this.invokeProvider({ providerId: host.id }, messages, { mode: 'schedule', stage: 'summary' });
          results.push({
            providerId: host.id,
            providerName: out.providerName || host.name,
            model: out.model || host.model,
            text: out.text,
            ms: out.ms,
            usage: out.usage,
          });
        } catch (err) {
          results.push({ providerId: host.id, providerName: host.name, model: host.model, text: '', error: (err as Error)?.message || String(err) });
        }
      }
    }
    return results;
  }

  private async executeScheduleTask(task: ScheduledTask): Promise<ScheduledRun> {
    const run = await executeScheduledTask(task, {
      now: () => new Date(),
      makeId: () => `run_${shortId()}`,
      resolveProviderIds: (t) => {
        const providers = this.store.get().providers;
        if (t.providerIds && t.providerIds.length > 0) return t.providerIds.filter((id) => providers.some((p) => p.id === id));
        if (t.providerGroup) return providers.filter((p) => p.group === t.providerGroup && !p.disabled).map((p) => p.id);
        return [];
      },
      runBroadcast: (args) => this.runScheduledBroadcast(args),
      saveNote: async (n) => this.saveNoteDirect(n.title, n.content, n.source),
    });
    const now = new Date();
    this.store.mutate((d) => {
      const t = d.schedules.find((x) => x.id === task.id);
      if (t) {
        t.lastRunAt = run.finishedAt;
        t.nextRunAt = computeNextRun(t, now);
      }
      d.scheduleRuns = [run, ...(d.scheduleRuns || [])].slice(0, 200);
    });
    return run;
  }

  /** Run every due scheduled task once (used by the timer and by tests with a controllable clock). */
  async runDueSchedules(now: Date = new Date()): Promise<ScheduledRun[]> {
    if (this.schedulerRunning) return [];
    this.schedulerRunning = true;
    const runs: ScheduledRun[] = [];
    try {
      const due = this.store.get().schedules.filter((t) => isDue(t, now));
      for (const task of due) runs.push(await this.executeScheduleTask(task));
    } finally {
      this.schedulerRunning = false;
    }
    return runs;
  }

  // ---------- v0.3 WebDAV encrypted sync ----------

  private async doSyncPush(conflictPolicy: 'abort' | 'overwrite' = 'abort') {
    const data = this.store.get();
    const res = await syncPush(data, data.settings.sync, { fetchImpl: this.fetchImpl, conflictPolicy });
    this.store.mutate((d) => {
      d.settings.sync.lastSyncAt = nowIso();
      d.settings.sync.lastSyncStatus = res.ok ? `push ok: ${res.message}` : res.conflict ? 'push conflict' : `push failed: ${res.error || res.message}`;
      if (res.ok) {
        d.settings.sync.lastEtag = res.etag ?? d.settings.sync.lastEtag ?? null;
        d.settings.sync.lastRemoteModifiedAt = res.lastModified ?? d.settings.sync.lastRemoteModifiedAt ?? null;
      }
    });
    return res;
  }

  private async doSyncPull(mode: 'merge' | 'overwrite', conflictPolicy: 'abort' | 'overwrite' = 'abort') {
    const data = this.store.get();
    const res = await syncPull(data, data.settings.sync, { fetchImpl: this.fetchImpl, mode, conflictPolicy });
    if (res.ok && res.data) {
      this.store.replace(res.data);
      this.store.mutate((d) => {
        d.settings.sync.lastSyncAt = nowIso();
        d.settings.sync.lastSyncStatus = `pull ok (${mode})`;
        d.settings.sync.lastEtag = res.etag ?? d.settings.sync.lastEtag ?? null;
        d.settings.sync.lastRemoteModifiedAt = res.lastModified ?? d.settings.sync.lastRemoteModifiedAt ?? null;
      });
      this.applyShortcutFromSettings();
      this.syncTimers();
    } else {
      this.store.mutate((d) => {
        d.settings.sync.lastSyncAt = nowIso();
        d.settings.sync.lastSyncStatus = res.conflict ? 'pull conflict' : `pull failed: ${res.error || res.message}`;
      });
    }
    return res;
  }

  private async doAutoSync() {
    const s = this.store.get().settings.sync;
    const pull = await syncPull(this.store.get(), s, { fetchImpl: this.fetchImpl, mode: 'merge', conflictPolicy: 'overwrite' });
    let pulled = false;
    if (pull.ok && pull.data) {
      this.store.replace(pull.data);
      pulled = true;
    }
    const push = await syncPush(this.store.get(), s, { fetchImpl: this.fetchImpl, conflictPolicy: 'overwrite' });
    this.store.mutate((d) => {
      d.settings.sync.lastSyncAt = nowIso();
      d.settings.sync.lastSyncStatus = push.ok ? `auto sync ok${pulled ? ' (pulled+merged)' : ''}` : `auto sync failed: ${push.error || push.message}`;
      if (push.ok) {
        d.settings.sync.lastEtag = push.etag ?? d.settings.sync.lastEtag ?? null;
        d.settings.sync.lastRemoteModifiedAt = push.lastModified ?? d.settings.sync.lastRemoteModifiedAt ?? null;
      }
    });
    return { ok: push.ok, pulled, push };
  }

  // ---------- dispatch ----------

  async dispatch(type: string, payload: Payload = {}): Promise<unknown> {
    const p = payload || {};
    switch (type) {
      case 'state.get': {
        const data = this.store.get();
        const usage = this.usageData(data);
        const forecasts = this.forecastsAction();
        return {
          state: data,
          info: this.info,
          mcp: this.mcpStatus(),
          gateway: this.gatewayStatus(),
          studioBridge: this.studioBridgeStatus(),
          storage: this.storageInfo(),
          quotaSummary: this.quotaSummary(),
          accountForecasts: forecasts.forecasts,
          routingTopology: buildRoutingTopology(data.providers, data.accounts, data.routingLog || [], 100),
          shortcut: this.getShortcutStatus(),
          usageSummary: usage.summary,
          budgetAlerts: usage.alerts,
          proxyCrowding: computeCrowding(data.accounts, data.proxyNodes || []),
        };
      }

      case 'settings.update': {
        const patch = (p.patch || {}) as Partial<Settings> & { globalShortcutAccelerator?: string };
        let shortcutChanged = false;
        this.store.mutate((draft) => {
          const s = draft.settings;
          if (patch.theme === 'dark' || patch.theme === 'light' || patch.theme === 'system') s.theme = patch.theme as ThemeMode;
          if (patch.language === 'zh' || patch.language === 'en') s.language = patch.language as Language;
          if (typeof patch.quotaWarnPercent === 'number' && Number.isFinite(patch.quotaWarnPercent)) {
            s.quotaWarnPercent = Math.max(0, Math.min(100, Math.round(patch.quotaWarnPercent)));
          }
          if (patch.defaultMode === 'broadcast' || patch.defaultMode === 'discussion' || patch.defaultMode === 'review' || patch.defaultMode === 'relay') {
            s.defaultMode = patch.defaultMode as ModeId;
          }
          if (typeof patch.onboarded === 'boolean') s.onboarded = patch.onboarded;
          if (typeof patch.mcpPort === 'number' && Number.isInteger(patch.mcpPort) && patch.mcpPort >= 1024 && patch.mcpPort <= 65535) {
            s.mcpPort = patch.mcpPort;
          }
          if (typeof patch.quotaAutoRefreshMinutes === 'number' && Number.isFinite(patch.quotaAutoRefreshMinutes)) {
            const m = Math.max(0, Math.min(1440, Math.round(patch.quotaAutoRefreshMinutes)));
            s.quotaAutoRefreshMinutes = m === 0 || m >= 1 ? m : 1;
          }
          if (typeof patch.globalShortcutEnabled === 'boolean') {
            if (s.globalShortcutEnabled !== patch.globalShortcutEnabled) shortcutChanged = true;
            s.globalShortcutEnabled = patch.globalShortcutEnabled;
          }
          if (typeof patch.globalShortcutAccelerator === 'string') {
            const v = validateAccelerator(patch.globalShortcutAccelerator);
            if (!v.ok) throw new Error(`快捷键无效：${v.error}`);
            if (s.globalShortcutAccelerator !== v.accelerator) shortcutChanged = true;
            s.globalShortcutAccelerator = v.accelerator;
          }
          if (patch.budget && typeof patch.budget === 'object') {
            const b = patch.budget as Partial<Settings['budget']>;
            if (typeof b.enabled === 'boolean') s.budget.enabled = b.enabled;
            if (b.currency === 'USD' || b.currency === 'CNY') s.budget.currency = b.currency;
            if (typeof b.usdToCnyRate === 'number' && Number.isFinite(b.usdToCnyRate) && b.usdToCnyRate > 0) {
              s.budget.usdToCnyRate = Math.max(0.01, Math.min(1000, b.usdToCnyRate));
            }
            if (b.dailyLimit === null || b.dailyLimit === undefined) {
              if (b.dailyLimit === null) s.budget.dailyLimit = null;
            } else if (typeof b.dailyLimit === 'number' && Number.isFinite(b.dailyLimit)) {
              s.budget.dailyLimit = b.dailyLimit > 0 ? Math.round(b.dailyLimit * 1_000_000) / 1_000_000 : null;
            }
            if (b.monthlyLimit === null || b.monthlyLimit === undefined) {
              if (b.monthlyLimit === null) s.budget.monthlyLimit = null;
            } else if (typeof b.monthlyLimit === 'number' && Number.isFinite(b.monthlyLimit)) {
              s.budget.monthlyLimit = b.monthlyLimit > 0 ? Math.round(b.monthlyLimit * 1_000_000) / 1_000_000 : null;
            }
            if (typeof b.warnPercent === 'number' && Number.isFinite(b.warnPercent)) {
              s.budget.warnPercent = Math.max(1, Math.min(100, Math.round(b.warnPercent)));
            }
            if (typeof b.desktopNotification === 'boolean') s.budget.desktopNotification = b.desktopNotification;
          }
          if (patch.autoSwitch && typeof patch.autoSwitch === 'object') {
            const a = patch.autoSwitch as Partial<Settings['autoSwitch']>;
            if (typeof a.enabled === 'boolean') s.autoSwitch.enabled = a.enabled;
            if (a.strategy === 'remaining_desc' || a.strategy === 'soonest_reset' || a.strategy === 'round_robin') s.autoSwitch.strategy = a.strategy;
            if (typeof a.cooldownMinutes === 'number' && Number.isFinite(a.cooldownMinutes)) {
              s.autoSwitch.cooldownMinutes = Math.max(1, Math.min(1440, Math.round(a.cooldownMinutes)));
            }
            if (typeof a.maxRetries === 'number' && Number.isFinite(a.maxRetries)) {
              s.autoSwitch.maxRetries = Math.max(0, Math.min(10, Math.round(a.maxRetries)));
            }
            if (typeof a.sessionAffinity === 'boolean') s.autoSwitch.sessionAffinity = a.sessionAffinity;
            if (typeof a.affinityTtlMinutes === 'number' && Number.isFinite(a.affinityTtlMinutes)) {
              s.autoSwitch.affinityTtlMinutes = Math.max(1, Math.min(10080, Math.round(a.affinityTtlMinutes)));
            }
            if (a.retryStatuses !== undefined) s.autoSwitch.retryStatuses = normalizeRetryStatuses(a.retryStatuses);
            if (typeof a.backoffBaseMs === 'number' && Number.isFinite(a.backoffBaseMs)) {
              s.autoSwitch.backoffBaseMs = Math.max(0, Math.min(60000, Math.round(a.backoffBaseMs)));
            }
            if (typeof a.backoffMaxMs === 'number' && Number.isFinite(a.backoffMaxMs)) {
              s.autoSwitch.backoffMaxMs = Math.max(0, Math.min(300000, Math.round(a.backoffMaxMs)));
            }
          }
          if (patch.studioBridge && typeof patch.studioBridge === 'object') {
            const b = patch.studioBridge as Partial<LocalStudioBridgeSettings>;
            if (typeof b.enabled === 'boolean') s.studioBridge.enabled = b.enabled;
            if (typeof b.baseUrl === 'string') {
              const v = validateBridgeBaseUrl(b.baseUrl, b.allowNonLoopback === true || s.studioBridge.allowNonLoopback === true);
              if (!v.ok && b.baseUrl.trim()) throw new Error(v.error);
              if (v.ok) s.studioBridge.baseUrl = v.normalized;
            }
            if (typeof b.token === 'string') s.studioBridge.token = b.token.trim().slice(0, 500);
            if (typeof b.autoFallbackOnImage === 'boolean') s.studioBridge.autoFallbackOnImage = b.autoFallbackOnImage;
            if (typeof b.autoFallbackOnVideo === 'boolean') s.studioBridge.autoFallbackOnVideo = b.autoFallbackOnVideo;
            if (typeof b.timeoutMs === 'number' && Number.isFinite(b.timeoutMs)) {
              s.studioBridge.timeoutMs = Math.max(1000, Math.min(120000, Math.round(b.timeoutMs)));
            }
            if (typeof b.allowNonLoopback === 'boolean') s.studioBridge.allowNonLoopback = b.allowNonLoopback;
            if (!s.studioBridge.allowNonLoopback) {
              const check = validateBridgeBaseUrl(s.studioBridge.baseUrl, false);
              if (!check.ok && s.studioBridge.baseUrl.trim()) throw new Error(check.error);
            }
          }
          if (patch.pii && typeof patch.pii === 'object') {
            const x = patch.pii as Partial<PiiSettings>;
            if (typeof x.enabled === 'boolean') s.pii.enabled = x.enabled;
            if (typeof x.phone === 'boolean') s.pii.phone = x.phone;
            if (typeof x.email === 'boolean') s.pii.email = x.email;
            if (typeof x.idCard === 'boolean') s.pii.idCard = x.idCard;
            if (typeof x.apiKey === 'boolean') s.pii.apiKey = x.apiKey;
            if (Array.isArray(x.customTerms)) {
              s.pii.customTerms = Array.from(new Set(x.customTerms.map((t) => String(t).trim()).filter((t) => t.length >= 2))).slice(0, 200).map((t) => t.slice(0, 80));
            }
          }
          if (patch.knowledge && typeof patch.knowledge === 'object') {
            const x = patch.knowledge;
            if (typeof x.enabled === 'boolean') s.knowledge.enabled = x.enabled;
            if (typeof x.topK === 'number' && Number.isFinite(x.topK)) s.knowledge.topK = Math.max(1, Math.min(20, Math.round(x.topK)));
            if (typeof x.maxInjectChars === 'number' && Number.isFinite(x.maxInjectChars)) {
              s.knowledge.maxInjectChars = Math.max(200, Math.min(30000, Math.round(x.maxInjectChars)));
            }
          }
          if (patch.rollingSummary && typeof patch.rollingSummary === 'object') {
            const x = patch.rollingSummary;
            if (typeof x.enabled === 'boolean') s.rollingSummary.enabled = x.enabled;
            if (typeof x.maxTokens === 'number' && Number.isFinite(x.maxTokens)) s.rollingSummary.maxTokens = Math.max(128, Math.min(200000, Math.round(x.maxTokens)));
            if (typeof x.keepRecent === 'number' && Number.isFinite(x.keepRecent)) s.rollingSummary.keepRecent = Math.max(1, Math.min(100, Math.round(x.keepRecent)));
          }
          if (patch.thinking && typeof patch.thinking === 'object') {
            if (patch.thinking.defaultLevel !== undefined) s.thinking.defaultLevel = normalizeThinkingLevel(patch.thinking.defaultLevel, s.thinking.defaultLevel);
          }
        });
        if (shortcutChanged) this.applyShortcutFromSettings();
        this.syncTimers();
        this.store.get();
        return { ok: true, shortcut: this.getShortcutStatus() };
      }

      case 'shortcut.status': {
        return this.getShortcutStatus();
      }

      case 'account.save': {
        const input = (p.account || {}) as Partial<Account>;
        const url = String(input.url ?? '').trim();
        if (!/^https?:\/\//i.test(url)) throw new Error('网址需以 http:// 或 https:// 开头');
        const proxy = String(input.proxy ?? '').trim();
        if (proxy) parseProxyUrl(proxy);
        const platformId = String(input.platformId ?? 'custom').trim() || 'custom';
        const preset = getPlatformPreset(platformId);
        const quotaRemaining = this.optionalNumber(input.quotaRemaining, '剩余额度');
        const quotaTotal = this.optionalNumber(input.quotaTotal, '总额度');
        const probe = this.sanitizeQuotaProbeInput((input as { quotaProbe?: unknown }).quotaProbe);
        const fingerprint = normalizeFingerprintConfig((input as { fingerprint?: unknown }).fingerprint);
        const timezoneAlign = input.timezoneAlign === true;
        const avatarCheck = validateAvatar((input as { avatar?: unknown }).avatar);
        if (!avatarCheck.ok) throw new Error(avatarCheck.error);
        const quotaWindows = this.sanitizeQuotaWindows((input as { quotaWindows?: unknown }).quotaWindows);
        let savedId = '';
        this.store.mutate((draft) => {
          const ts = nowIso();
          const nodeId = typeof input.proxyNodeId === 'string' && input.proxyNodeId ? input.proxyNodeId : null;
          const node = nodeId ? (draft.proxyNodes || []).find((n) => n.id === nodeId) : null;
          const effectiveProxy = node ? node.url : proxy;
          if (input.id) {
            const existing = draft.accounts.find((a) => a.id === input.id);
            if (!existing) throw new Error('账号不存在');
            const platformChanged = existing.platformId !== platformId;
            existing.name = String(input.name ?? existing.name).trim() || existing.name;
            existing.platformId = platformId;
            existing.platformName = preset ? preset.name : String(input.platformName ?? existing.platformName ?? '自定义 AI 网址');
            existing.url = url;
            existing.group = String(input.group ?? existing.group ?? '').trim();
            existing.tags = Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : existing.tags;
            existing.proxy = effectiveProxy;
            existing.proxyNodeId = node ? node.id : null;
            existing.quotaRemaining = quotaRemaining;
            existing.quotaTotal = quotaTotal;
            existing.quotaUnit = String(input.quotaUnit ?? existing.quotaUnit ?? '次').trim() || '次';
            existing.quotaResetAt = this.normalizeIso(input.quotaResetAt);
            existing.priority = input.priority === true;
            existing.disabled = input.disabled === true;
            existing.note = String(input.note ?? existing.note ?? '');
            existing.quotaProbe = probe;
            existing.timezoneAlign = timezoneAlign;
            existing.fingerprint = fingerprint;
            existing.avatar = avatarCheck.avatar || undefined;
            existing.quotaWindows = quotaWindows;
            if (platformChanged) existing.priority = input.priority === true;
            existing.updatedAt = ts;
            if (existing.priority) this.setAccountPriority(draft, existing.id);
            savedId = existing.id;
          } else {
            const acc: Account = {
              id: `acc_${shortId()}`,
              name: String(input.name ?? '').trim() || (preset ? preset.name : '新账号'),
              platformId,
              platformName: preset ? preset.name : String(input.platformName ?? '自定义 AI 网址'),
              url,
              group: String(input.group ?? '').trim(),
              tags: Array.isArray(input.tags) ? input.tags.map((t) => String(t).trim()).filter(Boolean) : [],
              proxy: effectiveProxy,
              proxyNodeId: node ? node.id : null,
              quotaRemaining,
              quotaTotal,
              quotaUnit: String(input.quotaUnit ?? '次').trim() || '次',
              quotaResetAt: this.normalizeIso(input.quotaResetAt),
              cooldownUntil: null,
              disabled: input.disabled === true,
              priority: input.priority === true,
              note: String(input.note ?? ''),
              quotaProbe: probe,
              quotaCheckedAt: null,
              quotaProbeError: null,
              quotaProbeAdapter: null,
              exitIp: null,
              exitRegion: null,
              exitTimezone: null,
              timezoneAlign,
              fingerprint,
              avatar: avatarCheck.avatar || undefined,
              quotaWindows,
              createdAt: ts,
              updatedAt: ts,
              lastOpenedAt: null,
            };
            draft.accounts.push(acc);
            if (acc.priority) this.setAccountPriority(draft, acc.id);
            savedId = acc.id;
          }
        });
        return { ok: true, account: this.store.get().accounts.find((a) => a.id === savedId) };
      }

      case 'account.delete': {
        const id = String(p.id || '');
        const existed = this.store.get().accounts.some((a) => a.id === id);
        this.store.mutate((draft) => {
          draft.accounts = draft.accounts.filter((a) => a.id !== id);
        });
        if (existed) this.hooks.onAccountDeleted?.(id);
        return { ok: true, deleted: existed };
      }

      case 'account.setPriority': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          if (!draft.accounts.some((a) => a.id === id)) throw new Error('账号不存在');
          this.setAccountPriority(draft, id);
        });
        return { ok: true };
      }

      case 'account.quickQuota': {
        const id = String(p.id || '');
        const remaining = this.optionalNumber(p.remaining, '剩余额度');
        const total = this.optionalNumber(p.total, '总额度');
        const unit = p.unit !== undefined ? String(p.unit).trim() || '次' : undefined;
        const resetAt = this.normalizeIso(p.resetAt);
        this.store.mutate((draft) => {
          const a = draft.accounts.find((x) => x.id === id);
          if (!a) throw new Error('账号不存在');
          a.quotaRemaining = remaining;
          if (total !== null) a.quotaTotal = total;
          if (unit !== undefined) a.quotaUnit = unit;
          a.quotaResetAt = resetAt;
          if (remaining !== null && remaining > 0) a.cooldownUntil = null;
          a.updatedAt = nowIso();
        });
        const acc = this.store.get().accounts.find((a) => a.id === id) as Account;
        return { ok: true, account: acc, quota: evaluateQuota(acc, this.store.get().settings.quotaWarnPercent, new Date()) };
      }

      case 'account.setDisabled': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          const a = draft.accounts.find((x) => x.id === id);
          if (!a) throw new Error('账号不存在');
          a.disabled = p.disabled === true;
          a.updatedAt = nowIso();
        });
        return { ok: true };
      }

      case 'account.markExhausted': {
        const id = String(p.id || '');
        const reason = String(p.reason || '额度已用完');
        const data = this.store.get();
        const acc = data.accounts.find((a) => a.id === id);
        if (!acc) throw new Error('账号不存在');
        const now = new Date();
        const resetMs = acc.quotaResetAt ? Date.parse(acc.quotaResetAt) : NaN;
        const cooldownUntil =
          Number.isFinite(resetMs) && resetMs > now.getTime()
            ? new Date(resetMs).toISOString()
            : new Date(now.getTime() + Math.max(1, data.settings.autoSwitch.cooldownMinutes) * 60_000).toISOString();
        this.store.mutate((draft) => {
          const a = draft.accounts.find((x) => x.id === id);
          if (!a) return;
          a.quotaRemaining = 0;
          a.cooldownUntil = cooldownUntil;
          a.updatedAt = now.toISOString();
        });
        const sw = await this.accountAutoSwitch(acc.platformId, id, reason, false);
        return { ok: true, account: this.store.get().accounts.find((a) => a.id === id), switch: sw };
      }

      case 'account.autoSwitch': {
        const platformId = String(p.platformId || '');
        if (!platformId) throw new Error('缺少 platformId');
        const fromId = p.fromId ? String(p.fromId) : null;
        const reason = String(p.reason || '额度不足 / 手动切换');
        const manual = p.manual === true;
        return this.accountAutoSwitch(platformId, fromId, reason, manual);
      }

      case 'account.openWeb': {
        const id = String(p.id || '');
        const acc = this.store.get().accounts.find((a) => a.id === id);
        if (!acc) throw new Error('账号不存在');
        if (!this.hooks.openAccountWeb) {
          return { ok: false, message: '内嵌隔离网页窗口仅在桌面版（Electron）可用；当前为 Node 浏览器模式。' };
        }
        const res = await this.hooks.openAccountWeb(acc);
        if (res.ok) {
          this.store.mutate((draft) => {
            const a = draft.accounts.find((x) => x.id === id);
            if (a) a.lastOpenedAt = nowIso();
          });
        }
        return res;
      }

      case 'provider.save': {
        const input = (p.provider || {}) as Partial<ApiProvider>;
        const baseUrl = String(input.baseUrl ?? '').trim();
        if (!/^https?:\/\//i.test(baseUrl)) throw new Error('API Base URL 需以 http:// 或 https:// 开头');
        const presetId = (getTextProviderPreset(String(input.presetId || 'custom'))?.id || 'custom') as ApiProvider['presetId'];
        const preset = getTextProviderPreset(presetId);
        const temperature = typeof input.temperature === 'number' && Number.isFinite(input.temperature) ? Math.max(0, Math.min(2, input.temperature)) : undefined;
        const maxTokens = typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0 ? Math.round(input.maxTokens) : null;
        const avatarCheck = validateAvatar((input as { avatar?: unknown }).avatar);
        if (!avatarCheck.ok) throw new Error(avatarCheck.error);
        let savedId = '';
        this.store.mutate((draft) => {
          const ts = nowIso();
          if (input.id) {
            const existing = draft.providers.find((x) => x.id === input.id);
            if (!existing) throw new Error('端点不存在');
            existing.name = String(input.name ?? existing.name).trim() || existing.name;
            existing.presetId = presetId;
            existing.baseUrl = baseUrl;
            existing.apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : existing.apiKey;
            existing.model = String(input.model ?? existing.model ?? '').trim();
            existing.group = String(input.group ?? existing.group ?? '').trim();
            existing.temperature = temperature;
            existing.maxTokens = maxTokens;
            existing.disabled = input.disabled === true;
            existing.authError = false;
            existing.authErrorCount = 0;
            existing.authErrorAt = null;
            existing.lastAuthError = null;
            existing.color = String(input.color ?? existing.color ?? preset?.color ?? '#64748b');
            existing.avatar = avatarCheck.avatar || undefined;
            existing.updatedAt = ts;
            savedId = existing.id;
          } else {
            const prov: ApiProvider = {
              id: `pr_${shortId()}`,
              name: String(input.name ?? '').trim() || preset?.name || '新端点',
              presetId,
              baseUrl,
              apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
              model: String(input.model ?? '').trim(),
              group: String(input.group ?? '').trim(),
              temperature,
              maxTokens,
              disabled: input.disabled === true,
              cooldownUntil: null,
              color: String(input.color ?? preset?.color ?? '#64748b'),
              avatar: avatarCheck.avatar || undefined,
              createdAt: ts,
              updatedAt: ts,
            };
            draft.providers.push(prov);
            savedId = prov.id;
          }
        });
        return { ok: true, provider: this.store.get().providers.find((x) => x.id === savedId) };
      }

      case 'provider.delete': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          draft.providers = draft.providers.filter((x) => x.id !== id);
        });
        return { ok: true };
      }

      case 'provider.clearCooldown': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          const prov = draft.providers.find((x) => x.id === id);
          if (prov) prov.cooldownUntil = null;
        });
        return { ok: true };
      }

      case 'provider.clearAuthError': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          const prov = draft.providers.find((x) => x.id === id);
          if (prov) {
            prov.authError = false;
            prov.authErrorCount = 0;
            prov.authErrorAt = null;
            prov.lastAuthError = null;
            prov.updatedAt = nowIso();
          }
        });
        return { ok: true };
      }

      case 'provider.test':
      case 'provider.models': {
        let prov: { baseUrl: string; apiKey: string } | undefined;
        if (p.id) prov = this.store.get().providers.find((x) => x.id === String(p.id));
        else prov = { baseUrl: String(p.baseUrl || ''), apiKey: String(p.apiKey || '') };
        if (!prov) throw new Error('端点不存在');
        const started = Date.now();
        try {
          const models = await listModels({ baseUrl: prov.baseUrl, apiKey: prov.apiKey, fetchImpl: this.fetchImpl });
          if (p.id) this.clearProviderAuthError(String(p.id));
          return { ok: true, ms: Date.now() - started, models, message: `连接成功 · 可用模型 ${models.length} 个` };
        } catch (err) {
          return { ok: false, ms: Date.now() - started, models: [], message: (err as Error)?.message || String(err) };
        }
      }

      case 'provider.balance': {
        const prov = this.store.get().providers.find((x) => x.id === String(p.id || ''));
        if (!prov) throw new Error('端点不存在');
        const result: ProviderBalanceResult = await queryProviderBalance(prov, { fetchImpl: this.fetchImpl });
        return result;
      }

      case 'channel.save': {
        const input = (p.channel || {}) as Partial<ImageChannel>;
        const kind = input.kind;
        if (kind !== 'pollinations' && kind !== 'openai-images' && kind !== 'gemini-imagen') throw new Error('生图通道类型无效');
        const baseUrl = String(input.baseUrl ?? '').trim() || (kind === 'pollinations' ? 'https://image.pollinations.ai' : kind === 'gemini-imagen' ? 'https://generativelanguage.googleapis.com/v1beta' : '');
        if (!/^https?:\/\//i.test(baseUrl)) throw new Error('通道 Base URL 需以 http:// 或 https:// 开头');
        let savedId = '';
        this.store.mutate((draft) => {
          const ts = nowIso();
          if (input.id) {
            const existing = draft.imageChannels.find((x) => x.id === input.id);
            if (!existing) throw new Error('生图通道不存在');
            existing.name = String(input.name ?? existing.name).trim() || existing.name;
            existing.kind = kind;
            existing.baseUrl = baseUrl;
            existing.apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : existing.apiKey;
            existing.model = String(input.model ?? existing.model ?? '').trim();
            existing.group = String(input.group ?? existing.group ?? '').trim();
            existing.disabled = input.disabled === true;
            existing.updatedAt = ts;
            savedId = existing.id;
          } else {
            const ch: ImageChannel = {
              id: `ch_${shortId()}`,
              name: String(input.name ?? '').trim() || '新生图通道',
              kind,
              baseUrl,
              apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
              model: String(input.model ?? '').trim(),
              group: String(input.group ?? '').trim(),
              disabled: input.disabled === true,
              cooldownUntil: null,
              createdAt: ts,
              updatedAt: ts,
            };
            draft.imageChannels.push(ch);
            savedId = ch.id;
          }
        });
        return { ok: true, channel: this.store.get().imageChannels.find((x) => x.id === savedId) };
      }

      case 'channel.delete': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          draft.imageChannels = draft.imageChannels.filter((x) => x.id !== id);
        });
        return { ok: true };
      }

      case 'channel.clearCooldown': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          const c = draft.imageChannels.find((x) => x.id === id);
          if (c) c.cooldownUntil = null;
        });
        return { ok: true };
      }

      case 'image.generate': {
        return this.generateImageAction(p);
      }

      case 'image.recordTask': {
        const task: ImageTask = {
          id: `imt_${shortId()}`,
          mode: 'web',
          prompt: String(p.prompt || '').trim(),
          channelName: String(p.channelName || '网页额度'),
          accountId: p.accountId ? String(p.accountId) : null,
          accountName: p.accountName ? String(p.accountName) : undefined,
          status: 'opened_web',
          createdAt: nowIso(),
        };
        if (!task.prompt) throw new Error('请输入生图提示词（Prompt）');
        this.recordImageTask(task);
        return { ok: true, task };
      }

      case 'image.saveFile': {
        const base64 = String(p.base64 || '');
        if (!base64) throw new Error('缺少图片数据');
        const filePath = this.saveImageFile(base64, String(p.mime || 'image/png'), p.name ? String(p.name) : undefined);
        return { ok: true, path: filePath };
      }

      case 'image.deleteTask': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          draft.imageTasks = draft.imageTasks.filter((t) => t.id !== id);
        });
        return { ok: true };
      }

      case 'image.clearTasks': {
        this.store.mutate((draft) => {
          draft.imageTasks = [];
        });
        return { ok: true };
      }

      case 'chat.start': {
        const req = p.request as OrchestrationRequest | undefined;
        if (!req || typeof req !== 'object') throw new Error('缺少请求内容');
        if (!req.requestId) throw new Error('缺少 requestId');
        if (!req.prompt || !req.prompt.trim()) throw new Error('请输入提示词');
        if (this.activeChats.has(req.requestId)) throw new Error('该请求正在运行中');
        const att = validateAttachments((req as OrchestrationRequest & { attachments?: unknown }).attachments);
        if (!att.ok) throw new Error(att.error);
        // v0.4: thinking level + pass-through params are validated up front (never a silent failure mid-run).
        const thinking = normalizeThinkingLevel(req.thinking, this.store.get().settings.thinking?.defaultLevel || 'auto');
        const extraCheck = parseExtraParams(req.thinkingExtraJson);
        if (!extraCheck.ok) throw new Error(extraCheck.error);
        if (req.conversationId && !this.store.get().conversations.some((c) => c.id === req.conversationId)) {
          throw new Error('对话不存在（conversationId 无效）');
        }
        const reqNorm: OrchestrationRequest = {
          ...req,
          attachments: att.attachments.length > 0 ? att.attachments : undefined,
          thinking,
          ...(req.thinkingExtraJson ? { thinkingExtraJson: String(req.thinkingExtraJson).slice(0, 4000) } : {}),
        };
        const data = this.store.get();
        const describe = (t: ChatTarget) => {
          const prov = data.providers.find((x) => x.id === t.providerId);
          return { providerName: prov?.name || t.providerId, model: t.model || prov?.model || '' };
        };
        const controller = new AbortController();
        this.activeChats.set(req.requestId, controller);

        // v0.4 local knowledge base: retrieve snippets for this request and inject them with citations.
        let citations: Citation[] = [];
        const collIds = Array.isArray(reqNorm.knowledgeCollectionIds) ? reqNorm.knowledgeCollectionIds.map(String).filter(Boolean) : [];
        const kbEnabled = data.settings.knowledge.enabled && collIds.length > 0 && (data.knowledgeDocs || []).length > 0;
        if (kbEnabled) {
          const hits = searchKnowledge(this.getKbIndex(), reqNorm.prompt, { limit: data.settings.knowledge.topK, collectionIds: collIds });
          const ctx = buildKnowledgeContext(hits, data.knowledgeCollections || [], { maxChars: data.settings.knowledge.maxInjectChars });
          if (ctx.citations.length > 0) {
            citations = ctx.citations;
            reqNorm.systemPrompt = [reqNorm.systemPrompt?.trim(), ctx.block].filter(Boolean).join('\n\n');
          }
        }
        if (citations.length > 0) this.emitChat({ requestId: reqNorm.requestId, type: 'citations', citations });

        const sessionKey = reqNorm.sessionKey ? String(reqNorm.sessionKey).slice(0, 120) : reqNorm.conversationId ? `conv:${reqNorm.conversationId}` : null;
        const caller = this.buildCaller(reqNorm.requestId, controller.signal, reqNorm.mode, {
          thinking,
          thinkingExtraJson: reqNorm.thinkingExtraJson,
          sessionKey,
        });
        const run = runOrchestration(reqNorm, caller, (ev) => this.emitChat(ev), { signal: controller.signal, describe }).finally(() => {
          this.activeChats.delete(reqNorm.requestId);
        });
        // Fire and forget; results stream through chat:event.
        void run.catch((err) => {
          this.emitChat({ requestId: reqNorm.requestId, type: 'error', stage: reqNorm.mode, participant: 'orchestrator', label: '编排器', message: (err as Error)?.message || String(err) });
          this.emitChat({ requestId: reqNorm.requestId, type: 'complete', results: [], aborted: false });
        });
        return { ok: true, requestId: reqNorm.requestId, thinking, citations: citations.length };
      }

      case 'chat.abort': {
        const id = String(p.requestId || '');
        const ctrl = this.activeChats.get(id);
        if (ctrl) ctrl.abort();
        return { ok: !!ctrl };
      }

      case 'proxy.test': {
        const proxyUrl = p.proxyUrl === undefined || p.proxyUrl === null ? '' : String(p.proxyUrl);
        if (proxyUrl.trim()) parseProxyUrl(proxyUrl); // validate early → throws ProxyError
        const timeoutMs = typeof p.timeoutMs === 'number' ? p.timeoutMs : 8000;
        const result: ProbeResult = await probeProxy(proxyUrl, {
          targetUrl: p.targetUrl ? String(p.targetUrl) : undefined,
          timeoutMs,
        });
        let geo: { ok: boolean; ip: string | null; region: string | null; timezone: string | null; ms: number; error?: string } | undefined;
        if (result.ok && p.geo === true) {
          geo = await lookupExitGeo(proxyUrl, { timeoutMs, targetUrl: p.geoTarget ? String(p.geoTarget) : undefined });
        }
        if (result.ok && geo && p.accountId) {
          const accId = String(p.accountId);
          this.store.mutate((d) => {
            const a = d.accounts.find((x) => x.id === accId);
            if (!a) return;
            if (geo?.ip || result.exitIp) a.exitIp = geo?.ip || result.exitIp || null;
            a.exitRegion = geo?.region ?? a.exitRegion ?? null;
            a.exitTimezone = geo?.timezone ?? a.exitTimezone ?? null;
          });
        }
        return { ...result, ...(geo ? { geo } : {}), proxy: proxyHostPort(proxyUrl) || 'direct' };
      }

      // ---------- v0.2: quota probes ----------

      case 'quota.refresh': {
        const id = String(p.accountId || p.id || '');
        if (!id) throw new Error('缺少 accountId');
        return this.refreshAccountQuota(id);
      }

      case 'quota.refreshAll': {
        const accounts = this.store.get().accounts;
        const results: Array<Awaited<ReturnType<AgentDeckHost['refreshAccountQuota']>>> = [];
        for (const acc of accounts) results.push(await this.refreshAccountQuota(acc.id));
        const checkedAt = nowIso();
        this.store.mutate((d) => {
          d.settings.lastQuotaRefreshAt = checkedAt;
        });
        return {
          ok: results.some((r) => r.ok),
          checkedAt,
          total: results.length,
          updated: results.filter((r) => r.ok).length,
          unsupported: results.filter((r) => r.status === 'unsupported').length,
          manual: results.filter((r) => r.status === 'manual').length,
          failed: results.filter((r) => r.status === 'error').length,
          results,
        };
      }

      // ---------- v0.2: usage / pricing / ratings ----------

      case 'usage.summary': {
        return this.usageData();
      }

      case 'usage.clear': {
        this.store.mutate((d) => {
          d.usageLedger = [];
        });
        return { ok: true };
      }

      case 'diagnostics.export': {
        const mcp = this.mcpStatus();
        const report = buildDiagnosticReport({
          appVersion: this.info.version,
          platform: this.info.platform,
          isElectron: this.info.isElectron,
          data: this.store.get(),
          shortcut: this.getShortcutStatus(),
          mcp: { running: mcp.running, port: mcp.port },
        });
        return report;
      }

      case 'pricing.save': {
        const input = (p.pricing || {}) as Partial<ModelPricing>;
        const model = String(input.model ?? '').trim();
        if (!model) throw new Error('模型名 / 匹配模式不能为空');
        const inputPer = Number(input.inputPer1M);
        const outputPer = Number(input.outputPer1M);
        if (!Number.isFinite(inputPer) || inputPer < 0) throw new Error('输入价格需为 ≥ 0 的数字');
        if (!Number.isFinite(outputPer) || outputPer < 0) throw new Error('输出价格需为 ≥ 0 的数字');
        const currency = input.currency === 'CNY' ? 'CNY' : 'USD';
        let saved: ModelPricing | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          let row = input.id ? d.pricing.find((x) => x.id === input.id) : d.pricing.find((x) => x.model.trim().toLowerCase() === model.toLowerCase());
          if (row) {
            row.model = model;
            row.inputPer1M = inputPer;
            row.outputPer1M = outputPer;
            row.currency = currency;
            row.note = String(input.note ?? row.note ?? '');
            row.userEdited = true;
            row.updatedAt = ts;
            saved = row;
          } else {
            row = { id: `price_${shortId()}`, model, inputPer1M: inputPer, outputPer1M: outputPer, currency, note: String(input.note ?? ''), userEdited: true, updatedAt: ts };
            d.pricing.push(row);
            saved = row;
          }
        });
        return { ok: true, pricing: saved };
      }

      case 'pricing.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.pricing = d.pricing.filter((x) => x.id !== id);
        });
        return { ok: true };
      }

      case 'pricing.reset': {
        this.store.mutate((d) => {
          d.pricing = defaultPricing();
        });
        return { ok: true, pricing: this.store.get().pricing };
      }

      case 'rating.save': {
        const input = (p.rating || {}) as Partial<AnswerRating>;
        const runId = String(input.runId || '').trim();
        const participant = String(input.participant || '').trim();
        if (!runId || !participant) throw new Error('缺少 runId 或 participant');
        const starsRaw = Number(input.stars ?? 0);
        const stars = Number.isFinite(starsRaw) ? Math.max(0, Math.min(5, Math.round(starsRaw))) : 0;
        const tags = Array.isArray(input.tags)
          ? Array.from(new Set(input.tags.map((t) => String(t).trim().slice(0, 30)).filter(Boolean))).slice(0, 20)
          : [];
        let saved: AnswerRating | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          let row = d.ratings.find((r) => r.id === input.id) || d.ratings.find((r) => r.runId === runId && r.participant === participant);
          if (row) {
            if (input.stars !== undefined) row.stars = stars;
            if (input.favorite !== undefined) row.favorite = input.favorite === true;
            if (input.tags !== undefined) row.tags = tags;
            if (input.text !== undefined) row.text = String(input.text).slice(0, 200_000);
            if (input.prompt !== undefined) row.prompt = String(input.prompt).slice(0, 20_000);
            if (input.label !== undefined) row.label = String(input.label);
            if (input.providerName !== undefined) row.providerName = String(input.providerName);
            if (input.model !== undefined) row.model = String(input.model);
            if (input.stage !== undefined) row.stage = String(input.stage);
            if (input.mode !== undefined) row.mode = String(input.mode);
            if (input.providerId !== undefined) row.providerId = String(input.providerId);
            row.updatedAt = ts;
            saved = row;
          } else {
            row = {
              id: `rt_${shortId()}`,
              runId,
              participant,
              providerId: String(input.providerId || ''),
              providerName: String(input.providerName || ''),
              model: String(input.model || 'unknown'),
              stage: String(input.stage || ''),
              label: String(input.label || ''),
              mode: String(input.mode || 'broadcast'),
              prompt: String(input.prompt || '').slice(0, 20_000),
              text: String(input.text || '').slice(0, 200_000),
              stars,
              favorite: input.favorite === true,
              tags,
              createdAt: ts,
              updatedAt: ts,
            };
            d.ratings.unshift(row);
            saved = row;
          }
        });
        return { ok: true, rating: saved };
      }

      case 'rating.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.ratings = d.ratings.filter((r) => r.id !== id);
        });
        return { ok: true };
      }

      case 'rating.toggleFavorite': {
        const id = String(p.id || '');
        let fav = false;
        this.store.mutate((d) => {
          const r = d.ratings.find((x) => x.id === id);
          if (!r) throw new Error('评分记录不存在');
          r.favorite = p.favorite === undefined ? !r.favorite : p.favorite === true;
          r.updatedAt = nowIso();
          fav = r.favorite;
        });
        return { ok: true, favorite: fav };
      }

      // ---------- v0.3: proxy subscriptions / nodes ----------

      case 'proxy.parseSubscription': {
        const text = String(p.text || '');
        if (!text.trim()) throw new Error('请粘贴订阅内容');
        const name = String(p.name || '本地订阅').trim() || '本地订阅';
        const sourceUrl = p.url ? String(p.url) : '';
        const parsed = parseProxySubscription(text);
        let addedCount = 0;
        this.store.mutate((d) => {
          const merged = mergeProxyNodes(d.proxyNodes || [], parsed.nodes, { source: sourceUrl || name, makeId: () => `pn_${shortId()}` });
          d.proxyNodes = merged.all;
          addedCount = merged.added.length;
          const ts = nowIso();
          const sub = { id: `sub_${shortId()}`, name, url: sourceUrl, nodeCount: parsed.nodes.length, lastFetchedAt: ts, error: null, createdAt: ts, updatedAt: ts };
          d.proxySubscriptions = [sub, ...(d.proxySubscriptions || [])].slice(0, 50);
        });
        return {
          ok: true,
          format: parsed.format,
          parsed: parsed.nodes.length,
          added: addedCount,
          duplicates: parsed.duplicates,
          skipped: parsed.skipped,
          total: this.store.get().proxyNodes.length,
        };
      }

      case 'proxy.fetchSubscription': {
        const url = String(p.url || '').trim();
        const name = String(p.name || '').trim() || url;
        if (!/^https?:\/\//i.test(url)) throw new Error('订阅地址需以 http:// 或 https:// 开头');
        let text = '';
        let fetchError: string | null = null;
        try {
          const res = await this.fetchImpl(url, { headers: { 'User-Agent': `AgentDeck/${APP_VERSION}`, Accept: '*/*' }, signal: AbortSignal.timeout(15000) });
          if (!res.ok) fetchError = `HTTP ${res.status}`;
          else text = await res.text();
        } catch (err) {
          fetchError = (err as Error)?.message || String(err);
        }
        if (fetchError || !text.trim()) {
          this.store.mutate((d) => {
            const ts = nowIso();
            d.proxySubscriptions = [
              { id: `sub_${shortId()}`, name, url, nodeCount: 0, lastFetchedAt: ts, error: fetchError || '空响应', createdAt: ts, updatedAt: ts },
              ...(d.proxySubscriptions || []),
            ].slice(0, 50);
          });
          return { ok: false, error: fetchError || '订阅内容为空', added: 0, parsed: 0, skipped: [], total: this.store.get().proxyNodes.length };
        }
        const parsed = parseProxySubscription(text);
        let addedCount = 0;
        this.store.mutate((d) => {
          const merged = mergeProxyNodes(d.proxyNodes || [], parsed.nodes, { source: name, makeId: () => `pn_${shortId()}` });
          d.proxyNodes = merged.all;
          addedCount = merged.added.length;
          const ts = nowIso();
          d.proxySubscriptions = [
            { id: `sub_${shortId()}`, name, url, nodeCount: parsed.nodes.length, lastFetchedAt: ts, error: null, createdAt: ts, updatedAt: ts },
            ...(d.proxySubscriptions || []),
          ].slice(0, 50);
        });
        return {
          ok: true,
          format: parsed.format,
          parsed: parsed.nodes.length,
          added: addedCount,
          duplicates: parsed.duplicates,
          skipped: parsed.skipped,
          total: this.store.get().proxyNodes.length,
        };
      }

      case 'proxy.probeNode': {
        const id = String(p.id || '');
        const node = this.store.get().proxyNodes.find((n) => n.id === id);
        if (!node) throw new Error('代理节点不存在');
        const timeoutMs = typeof p.timeoutMs === 'number' ? p.timeoutMs : 8000;
        const probe = await probeProxy(node.url, {
          targetUrl: p.targetUrl ? String(p.targetUrl) : undefined,
          timeoutMs,
        });
        let geo: { ok: boolean; ip: string | null; region: string | null; timezone: string | null; ms: number; error?: string } | undefined;
        if (probe.ok) geo = await lookupExitGeo(node.url, { timeoutMs, targetUrl: p.geoTarget ? String(p.geoTarget) : undefined });
        this.store.mutate((d) => {
          const n = d.proxyNodes.find((x) => x.id === id);
          if (!n) return;
          n.checkedAt = nowIso();
          n.latencyMs = probe.ok ? probe.ms : null;
          n.error = probe.ok ? null : probe.error || `HTTP ${probe.status}`;
          if (probe.ok) {
            n.exitIp = geo?.ip || probe.exitIp || n.exitIp || null;
            if (geo?.ok) {
              n.exitRegion = geo.region ?? n.exitRegion ?? null;
              n.exitTimezone = geo.timezone ?? n.exitTimezone ?? null;
            }
          }
          n.updatedAt = nowIso();
        });
        return { ok: probe.ok, node: this.store.get().proxyNodes.find((x) => x.id === id), probe, geo };
      }

      case 'proxy.deleteNode': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.proxyNodes = d.proxyNodes.filter((n) => n.id !== id);
          for (const a of d.accounts) if (a.proxyNodeId === id) a.proxyNodeId = null;
        });
        return { ok: true };
      }

      // ---------- v0.3: video channels + storyboard ----------

      case 'videoChannel.save': {
        const input = (p.channel || {}) as Partial<VideoChannel>;
        const presetId = String(input.presetId || 'custom-rest');
        if (!getVideoPreset(presetId)) throw new Error('未知的视频通道预设');
        let saved: VideoChannel | undefined;
        this.store.mutate((d) => {
          if (input.id) {
            const existing = d.videoChannels.find((c) => c.id === input.id);
            if (!existing) throw new Error('视频通道不存在');
            existing.name = String(input.name ?? existing.name).trim() || existing.name;
            existing.presetId = presetId;
            existing.baseUrl = String(input.baseUrl ?? existing.baseUrl).trim();
            existing.apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : existing.apiKey;
            existing.model = String(input.model ?? existing.model ?? '').trim();
            existing.submitPath = String(input.submitPath ?? existing.submitPath ?? '/video/generations').trim();
            existing.statusPath = input.statusPath !== undefined ? String(input.statusPath).trim() : existing.statusPath;
            existing.taskIdPath = input.taskIdPath !== undefined ? String(input.taskIdPath).trim() : existing.taskIdPath;
            existing.videoUrlPath = input.videoUrlPath !== undefined ? String(input.videoUrlPath).trim() : existing.videoUrlPath;
            existing.disabled = input.disabled === true;
            existing.updatedAt = nowIso();
            saved = existing;
          } else {
            const ch = createVideoChannelFromPreset(presetId, {
              baseUrl: input.baseUrl !== undefined ? String(input.baseUrl) : undefined,
              apiKey: input.apiKey !== undefined ? String(input.apiKey) : undefined,
              model: input.model !== undefined ? String(input.model) : undefined,
              name: input.name !== undefined ? String(input.name) : undefined,
              makeId: () => `vc_${shortId()}`,
            });
            ch.submitPath = input.submitPath !== undefined ? String(input.submitPath) : ch.submitPath;
            ch.statusPath = input.statusPath !== undefined ? String(input.statusPath) : ch.statusPath;
            ch.taskIdPath = input.taskIdPath !== undefined ? String(input.taskIdPath) : ch.taskIdPath;
            ch.videoUrlPath = input.videoUrlPath !== undefined ? String(input.videoUrlPath) : ch.videoUrlPath;
            ch.disabled = input.disabled === true;
            d.videoChannels.push(ch);
            saved = ch;
          }
        });
        return { ok: true, channel: saved };
      }

      case 'videoChannel.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.videoChannels = d.videoChannels.filter((c) => c.id !== id);
        });
        return { ok: true };
      }

      case 'video.generate': {
        const channelId = String(p.channelId || '');
        const channel = this.store.get().videoChannels.find((c) => c.id === channelId);
        if (!channel) throw new Error('视频通道不存在（请先到视频画布中添加通道）');
        const prompt = String(p.prompt || '').trim();
        const referenceImages = Array.isArray(p.referenceImages) ? (p.referenceImages as unknown[]).map((x) => String(x)) : [];
        const storyboardId = p.storyboardId ? String(p.storyboardId) : '';
        const sceneId = p.sceneId ? String(p.sceneId) : '';
        if (sceneId) {
          this.store.mutate((d) => {
            const scene = d.storyboards.find((s) => s.id === storyboardId)?.scenes.find((sc) => sc.id === sceneId);
            if (scene) {
              scene.status = 'running';
              scene.error = null;
              scene.channelId = channelId;
              scene.updatedAt = nowIso();
            }
          });
        }
        let result: VideoGenerationResult;
        const bridge = this.store.get().settings.studioBridge;
        try {
          result = await generateVideo(channel, { prompt, referenceImages }, { fetchImpl: this.fetchImpl, pollIntervalMs: typeof p.pollIntervalMs === 'number' ? p.pollIntervalMs : undefined, maxPolls: typeof p.maxPolls === 'number' ? p.maxPolls : undefined });
          if (!result.via) result.via = 'cloud';
        } catch (err) {
          result = { ok: false, status: 'error', message: (err as Error)?.message || String(err), error: (err as Error)?.message || String(err), ms: 0, via: 'cloud' };
        }
        // v0.4 local studio fallback for video: 429 / quota exhausted / unconfigured cloud channel → local workbench.
        const videoQuotaFailure = result.status === 'unconfigured' || /429|quota|额度|余额|rate.?limit|insufficient/i.test(`${result.message} ${result.error || ''}`);
        if (!result.ok && videoQuotaFailure && bridge.enabled === true && bridge.autoFallbackOnVideo !== false) {
          const problem = bridgeConfigProblem(bridge);
          if (problem) {
            result = { ...result, message: `${result.message}；本机工作台兜底配置无效：${problem}` };
          } else {
            try {
              const job = await runBridgeVideo(
                bridge,
                { prompt, ...(referenceImages.length > 0 ? { image: referenceImages[0], reference_images: referenceImages } : {}) },
                { fetchImpl: this.fetchImpl },
              );
              if (job.status === 'done' && job.videoUrl) {
                result = {
                  ok: true,
                  status: 'done',
                  videoUrl: job.videoUrl,
                  ...(job.jobId ? { taskId: job.jobId } : {}),
                  message: `云端视频失败（${result.message.slice(0, 160)}），已自动 failover 到本机工作台（RTX 8GB 兜底）`,
                  ms: result.ms,
                  via: 'local-studio',
                  ...(job.jobId ? { bridgeJobId: job.jobId } : {}),
                };
              } else {
                result = { ...result, message: `${result.message}；本机工作台兜底未成功：${job.error || `任务状态 ${job.status}`}` };
              }
            } catch (bridgeErr) {
              result = { ...result, message: `${result.message}；本机工作台兜底未生效：${bridgeFailureHint(bridgeErr)}` };
            }
          }
        } else if (!result.ok && videoQuotaFailure && bridge.enabled !== true) {
          result = { ...result, message: `${result.message}（可在「设置 → 本机工作台兜底」开启后自动改用本机 lowvram-ai-studio v2.0.0 生视频）` };
        }
        this.pushRoutingLog({
          source: 'video',
          strategy: this.strategy(),
          selectedProviderId: null,
          selectedProviderName: result.via === 'local-studio' ? '本机工作台 (lowvram-ai-studio)' : channel.name,
          failoverOccurred: result.via === 'local-studio',
          failoverReason: result.via === 'local-studio' ? result.message.slice(0, 300) : null,
          attempts: [{ id: channel.id, name: channel.name, ok: result.ok }],
          retries: result.via === 'local-studio' ? 1 : 0,
          ms: result.ms,
          ok: result.ok,
          ...(result.ok ? {} : { error: result.message.slice(0, 300) }),
          via: result.via === 'local-studio' ? 'local-studio' : 'cloud',
        });
        if (sceneId) {
          this.store.mutate((d) => {
            const scene = d.storyboards.find((s) => s.id === storyboardId)?.scenes.find((sc) => sc.id === sceneId);
            if (scene) {
              scene.status = result.ok ? 'done' : 'error';
              scene.videoUrl = result.ok ? result.videoUrl || null : scene.videoUrl || null;
              scene.error = result.ok ? null : result.message;
              scene.updatedAt = nowIso();
            }
            const board = d.storyboards.find((s) => s.id === storyboardId);
            if (board) board.updatedAt = nowIso();
          });
        }
        return result;
      }

      case 'storyboard.save': {
        const input = (p.storyboard || {}) as Partial<Storyboard>;
        let saved: Storyboard | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          const cleanScenes: VideoScene[] = Array.isArray(input.scenes)
            ? input.scenes.slice(0, 200).map((s, i) => {
                const sc = s as Partial<VideoScene>;
                const refs = Array.isArray(sc.referenceImages)
                  ? sc.referenceImages.filter((r): r is string => typeof r === 'string' && (/^data:image\/[a-z0-9.+-]+;base64,/i.test(r) || /^https?:\/\//i.test(r))).slice(0, 4)
                  : [];
                const x = Number(sc.x);
                const y = Number(sc.y);
                return {
                  id: String(sc.id || `scene_${shortId()}`),
                  title: String(sc.title || `分镜 ${i + 1}`).slice(0, 120),
                  prompt: String(sc.prompt || '').slice(0, 8000),
                  x: Number.isFinite(x) ? Math.round(x) : 40 + i * 220,
                  y: Number.isFinite(y) ? Math.round(y) : 60,
                  referenceImages: refs,
                  channelId: sc.channelId ? String(sc.channelId) : null,
                  status: sc.status === 'done' || sc.status === 'error' || sc.status === 'running' ? sc.status : 'idle',
                  videoUrl: typeof sc.videoUrl === 'string' ? sc.videoUrl : null,
                  error: typeof sc.error === 'string' ? sc.error : null,
                  updatedAt: sc.updatedAt || ts,
                };
              })
            : [];
          const ids = new Set(cleanScenes.map((s) => s.id));
          const connections = Array.isArray(input.connections)
            ? input.connections
                .filter((c) => c && ids.has(String((c as { from?: string }).from)) && ids.has(String((c as { to?: string }).to)))
                .map((c) => ({ from: String(c.from), to: String(c.to) }))
                .slice(0, 400)
            : [];
          if (input.id) {
            const existing = d.storyboards.find((s) => s.id === input.id);
            if (existing) {
              existing.name = String(input.name ?? existing.name).trim() || existing.name;
              existing.scenes = cleanScenes;
              existing.connections = connections;
              existing.updatedAt = ts;
              saved = existing;
              return;
            }
          }
          const board: Storyboard = {
            id: input.id ? String(input.id) : `sb_${shortId()}`,
            name: String(input.name ?? '新画布').trim() || '新画布',
            scenes: cleanScenes,
            connections,
            createdAt: ts,
            updatedAt: ts,
          };
          d.storyboards.push(board);
          saved = board;
        });
        return { ok: true, storyboard: saved };
      }

      case 'storyboard.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.storyboards = d.storyboards.filter((s) => s.id !== id);
        });
        return { ok: true };
      }

      // ---------- v0.3: WebDAV encrypted sync ----------

      case 'sync.update': {
        const patch = (p.patch || {}) as Partial<SyncSettings>;
        let changedSchedule = false;
        this.store.mutate((d) => {
          const s = d.settings.sync;
          if (patch.webdavUrl !== undefined) {
            const u = String(patch.webdavUrl).trim();
            if (u && !/^https?:\/\//i.test(u)) throw new Error('WebDAV 地址需以 http:// 或 https:// 开头');
            s.webdavUrl = u;
          }
          if (patch.username !== undefined) s.username = String(patch.username);
          if (patch.password !== undefined) s.password = String(patch.password);
          if (patch.authMode === 'basic' || patch.authMode === 'bearer') s.authMode = patch.authMode;
          if (patch.fileName !== undefined) s.fileName = safeFileName(String(patch.fileName));
          if (patch.passphrase !== undefined) {
            const pp = String(patch.passphrase);
            if (pp && pp.length < 4) throw new Error('端到端加密口令至少需要 4 位');
            s.passphrase = pp;
          }
          if (typeof patch.autoSyncMinutes === 'number' && Number.isFinite(patch.autoSyncMinutes)) {
            const m = Math.max(0, Math.min(1440, Math.round(patch.autoSyncMinutes)));
            if (s.autoSyncMinutes !== m) changedSchedule = true;
            s.autoSyncMinutes = m;
          }
        });
        if (changedSchedule) this.syncTimers();
        return { ok: true, sync: this.store.get().settings.sync };
      }

      case 'sync.test': {
        const s = this.store.get().settings.sync;
        if (!/^https?:\/\//i.test(s.webdavUrl || '')) throw new Error('请先填写 WebDAV 地址');
        const meta = await webdavStat(s, { authMode: s.authMode === 'bearer' ? 'bearer' : 'basic', username: s.username, password: s.password }, { fetchImpl: this.fetchImpl });
        return {
          ok: meta.ok,
          exists: meta.exists,
          etag: meta.etag,
          lastModified: meta.lastModified,
          status: meta.status,
          ...(meta.error ? { error: meta.error } : {}),
          message: meta.ok ? (meta.exists ? '连接成功：云端已有同步文件' : '连接成功：云端还没有同步文件（可先推送）') : meta.error || '连接失败',
        };
      }

      case 'sync.push': {
        const policy = p.conflictPolicy === 'overwrite' ? 'overwrite' : 'abort';
        return this.doSyncPush(policy);
      }

      case 'sync.pull': {
        const mode = p.mode === 'overwrite' ? 'overwrite' : 'merge';
        const policy = p.conflictPolicy === 'overwrite' ? 'overwrite' : 'abort';
        return this.doSyncPull(mode, policy);
      }

      case 'sync.auto': {
        return this.doAutoSync();
      }

      // ---------- v0.3: scheduled tasks ----------

      case 'schedule.save': {
        const input = (p.task || {}) as Partial<ScheduledTask>;
        const ruleNorm = normalizeRule(input.rule);
        if (!ruleNorm.ok) throw new Error(ruleNorm.error);
        const name = String(input.name ?? '').trim() || '定时任务';
        const prompt = String(input.prompt ?? '').trim();
        if (!prompt) throw new Error('任务提示词不能为空');
        const providerIds = Array.isArray(input.providerIds) ? input.providerIds.map((x) => String(x)).filter(Boolean) : [];
        const mode = input.mode === 'discussion' ? 'discussion' : 'broadcast';
        let saved: ScheduledTask | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          if (input.id) {
            const existing = d.schedules.find((t) => t.id === input.id);
            if (!existing) throw new Error('定时任务不存在');
            existing.name = name;
            existing.prompt = prompt;
            existing.input = String(input.input ?? existing.input ?? '');
            existing.systemPrompt = String(input.systemPrompt ?? existing.systemPrompt ?? '');
            existing.providerIds = providerIds;
            existing.providerGroup = String(input.providerGroup ?? existing.providerGroup ?? '');
            existing.mode = mode;
            existing.hostProviderId = input.hostProviderId ? String(input.hostProviderId) : existing.hostProviderId;
            existing.rule = ruleNorm.rule;
            existing.enabled = input.enabled === undefined ? existing.enabled : input.enabled === true;
            existing.updatedAt = ts;
            existing.nextRunAt = computeNextRun(existing, new Date());
            saved = existing;
          } else {
            const task: ScheduledTask = {
              id: `sch_${shortId()}`,
              name,
              prompt,
              input: String(input.input ?? ''),
              systemPrompt: String(input.systemPrompt ?? ''),
              providerIds,
              providerGroup: String(input.providerGroup ?? ''),
              mode,
              ...(input.hostProviderId ? { hostProviderId: String(input.hostProviderId) } : {}),
              rule: ruleNorm.rule,
              enabled: input.enabled !== false,
              createdAt: ts,
              updatedAt: ts,
              lastRunAt: null,
              nextRunAt: null,
            };
            task.nextRunAt = computeNextRun(task, new Date());
            d.schedules.push(task);
            saved = task;
          }
        });
        this.syncTimers();
        return { ok: true, task: saved };
      }

      case 'schedule.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.schedules = d.schedules.filter((t) => t.id !== id);
        });
        this.syncTimers();
        return { ok: true };
      }

      case 'schedule.toggle': {
        const id = String(p.id || '');
        let updated: ScheduledTask | undefined;
        this.store.mutate((d) => {
          const t = d.schedules.find((x) => x.id === id);
          if (!t) throw new Error('定时任务不存在');
          t.enabled = p.enabled === undefined ? !t.enabled : p.enabled === true;
          t.nextRunAt = computeNextRun(t, new Date());
          t.updatedAt = nowIso();
          updated = t;
        });
        this.syncTimers();
        return { ok: true, task: updated };
      }

      case 'schedule.runNow': {
        const id = String(p.id || '');
        const task = this.store.get().schedules.find((t) => t.id === id);
        if (!task) throw new Error('定时任务不存在');
        const run = await this.executeScheduleTask(task);
        return { ok: run.ok, run };
      }

      case 'schedule.clearHistory': {
        this.store.mutate((d) => {
          d.scheduleRuns = [];
        });
        return { ok: true };
      }

      // ---------- v0.3: local plugins (disabled by default) ----------

      case 'plugin.setEnabled': {
        const id = String(p.id || '');
        let plugin: PluginRecord | undefined;
        this.store.mutate((d) => {
          const pl = d.plugins.find((x) => x.manifest.id === id);
          if (!pl) throw new Error('插件不存在');
          pl.enabled = p.enabled === true;
          pl.updatedAt = nowIso();
          plugin = pl;
        });
        return { ok: true, plugin };
      }

      case 'plugin.save': {
        const manifestNorm = validatePluginManifest(p.manifest || (p.plugin as { manifest?: unknown } | undefined)?.manifest);
        if (!manifestNorm.ok) throw new Error(manifestNorm.error);
        const source = String(p.source ?? (p.plugin as { source?: unknown } | undefined)?.source ?? '');
        if (!source.trim()) throw new Error('插件源码不能为空');
        if (source.length > 20_000) throw new Error('插件源码过长（上限 20000 字符）');
        const denied = scanPluginSource(source);
        if (denied) throw new Error(denied);
        let saved: PluginRecord | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          const existing = d.plugins.find((x) => x.manifest.id === manifestNorm.manifest.id);
          if (existing) {
            existing.manifest = manifestNorm.manifest;
            existing.source = source;
            existing.enabled = false; // source changed → require explicit re-opt-in
            existing.updatedAt = ts;
            saved = existing;
          } else {
            const rec: PluginRecord = { manifest: manifestNorm.manifest, source, enabled: false, builtin: false, createdAt: ts, updatedAt: ts };
            d.plugins.push(rec);
            saved = rec;
          }
        });
        return { ok: true, plugin: saved };
      }

      case 'plugin.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.plugins = d.plugins.filter((x) => x.manifest.id !== id);
        });
        return { ok: true };
      }

      case 'plugin.resetBuiltins': {
        this.store.mutate((d) => {
          const customs = d.plugins.filter((x) => !x.builtin);
          const enabledById = new Map(d.plugins.map((x) => [x.manifest.id, x.enabled] as const));
          d.plugins = [...defaultBuiltinPlugins().map((p) => ({ ...p, enabled: enabledById.get(p.manifest.id) === true })), ...customs];
        });
        return { ok: true, plugins: this.store.get().plugins };
      }

      case 'plugin.run': {
        const id = String(p.id || '');
        const rec = this.store.get().plugins.find((x) => x.manifest.id === id);
        if (!rec) throw new Error('插件不存在');
        const data = this.store.get();
        const usage = this.usageData(data);
        return runPlugin(rec, p.input ?? '', {
          quota: this.quotaSummary(),
          usage: { summary: usage.summary, alerts: usage.alerts },
          notes: (data.notes || []).map((n) => ({ id: n.id, title: n.title, source: n.source || '', updatedAt: n.updatedAt, chars: n.content.length })),
        }, typeof p.timeoutMs === 'number' ? { timeoutMs: p.timeoutMs } : {});
      }

      case 'backup.export': {
        const res = exportBackup(this.store.get(), {
          includeSecrets: p.includeSecrets === true,
          password: p.password ? String(p.password) : undefined,
          appVersion: APP_VERSION,
        });
        return { ...res, bytes: Buffer.byteLength(res.text, 'utf8') };
      }

      case 'backup.import': {
        const text = String(p.text || '');
        if (!text.trim()) throw new Error('请选择或粘贴备份 JSON 文件内容');
        const mode = p.mode === 'replace' ? 'replace' : 'merge';
        const result = restoreBackup(text, {
          password: p.password ? String(p.password) : undefined,
          data: this.store.get(),
          mode,
        });
        this.store.replace(result.data);
        this.applyShortcutFromSettings();
        this.syncTimers();
        const summary: RestoreSummary = result.summary;
        return { ok: true, summary };
      }

      case 'note.save': {
        const input = (p.note || {}) as Partial<Note>;
        let savedId = '';
        this.store.mutate((draft) => {
          const ts = nowIso();
          if (input.id) {
            const existing = draft.notes.find((n) => n.id === input.id);
            if (!existing) throw new Error('笔记不存在');
            if (input.title !== undefined) existing.title = String(input.title);
            if (input.content !== undefined) existing.content = String(input.content);
            if (input.source !== undefined) existing.source = String(input.source || '');
            existing.updatedAt = ts;
            savedId = existing.id;
          } else {
            const note: Note = {
              id: `note_${shortId()}`,
              title: String(input.title ?? '未命名笔记').trim() || '未命名笔记',
              content: String(input.content ?? ''),
              source: input.source ? String(input.source) : '',
              createdAt: ts,
              updatedAt: ts,
            };
            draft.notes.unshift(note);
            savedId = note.id;
          }
        });
        return { ok: true, note: this.store.get().notes.find((n) => n.id === savedId) };
      }

      case 'note.delete': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          draft.notes = draft.notes.filter((n) => n.id !== id);
        });
        return { ok: true };
      }

      case 'template.save': {
        const input = (p.template || {}) as Partial<PromptTemplate>;
        if (!input.content || !String(input.content).trim()) throw new Error('模板内容不能为空');
        let savedId = '';
        this.store.mutate((draft) => {
          const ts = nowIso();
          if (input.id) {
            const existing = draft.templates.find((t) => t.id === input.id);
            if (!existing) throw new Error('模板不存在');
            existing.name = String(input.name ?? existing.name).trim() || existing.name;
            existing.nameEn = input.nameEn !== undefined ? String(input.nameEn) : existing.nameEn;
            existing.description = String(input.description ?? existing.description ?? '');
            existing.descriptionEn = input.descriptionEn !== undefined ? String(input.descriptionEn) : existing.descriptionEn;
            existing.category = String(input.category ?? existing.category ?? '自定义').trim() || '自定义';
            existing.content = String(input.content);
            existing.updatedAt = ts;
            savedId = existing.id;
          } else {
            const tpl = newCustomTemplate({
              name: String(input.name ?? ''),
              description: String(input.description ?? ''),
              category: String(input.category ?? '自定义'),
              content: String(input.content),
            });
            draft.templates.push(tpl);
            savedId = tpl.id;
          }
        });
        return { ok: true, template: this.store.get().templates.find((t) => t.id === savedId) };
      }

      case 'template.delete': {
        const id = String(p.id || '');
        this.store.mutate((draft) => {
          draft.templates = draft.templates.filter((t) => t.id !== id);
        });
        return { ok: true };
      }

      case 'template.reset': {
        this.store.mutate((draft) => {
          const custom = draft.templates.filter((t) => !t.builtin);
          draft.templates = [...buildBuiltinTemplates(), ...custom];
        });
        return { ok: true };
      }

      case 'template.preview': {
        const content = String(p.content || '');
        return { text: renderTemplate(content, { input: String(p.input || '') }) };
      }

      case 'mcp.start': {
        const port = typeof p.port === 'number' && Number.isInteger(p.port) && p.port >= 1024 && p.port <= 65535 ? p.port : undefined;
        return this.startMcp(port);
      }

      case 'mcp.stop': {
        return this.stopMcp();
      }

      case 'mcp.status': {
        return this.mcpStatus();
      }

      case 'mcp.rotate': {
        const wasRunning = !!this.mcp;
        if (this.mcp) await this.stopMcp();
        this.store.mutate((draft) => {
          draft.settings.mcpToken = randomToken(24);
        });
        if (wasRunning) await this.startMcp(this.store.get().settings.mcpPort);
        return this.mcpStatus();
      }

      case 'chat.strategyLabels': {
        return STRATEGY_LABELS;
      }

      // ---------- v0.4: smart routing / forecasts / topology ----------

      case 'routing.topology': {
        const data = this.store.get();
        const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.max(1, Math.min(300, Math.round(p.limit))) : 100;
        return buildRoutingTopology(data.providers, data.accounts, data.routingLog || [], limit);
      }

      case 'routing.log': {
        const data = this.store.get();
        const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.max(1, Math.min(300, Math.round(p.limit))) : 100;
        const source = typeof p.source === 'string' ? p.source : '';
        const list = (data.routingLog || []).filter((e) => !source || e.source === source).slice(0, limit);
        return { count: list.length, entries: list };
      }

      case 'routing.clearLog': {
        this.store.mutate((d) => {
          d.routingLog = [];
        });
        return { ok: true };
      }

      case 'quota.rank': {
        const platformId = String(p.platformId || '');
        if (!platformId) throw new Error('缺少 platformId');
        const data = this.store.get();
        const strategyIn = p.strategy;
        const strategy: AutoSwitchStrategy = strategyIn === 'soonest_reset' || strategyIn === 'round_robin' || strategyIn === 'remaining_desc' ? strategyIn : this.strategy();
        const ranked = rankAccountsByQuota(data.accounts, {
          platformId,
          strategy,
          warnPercent: data.settings.quotaWarnPercent,
          now: new Date(),
          lastAccountId: data.settings.rrCursorAccounts[platformId] || null,
        });
        return { platformId, strategy, ranked };
      }

      case 'quota.pick': {
        const platformId = String(p.platformId || '');
        if (!platformId) throw new Error('缺少 platformId');
        const data = this.store.get();
        const now = new Date();
        const strategyIn = p.strategy;
        const strategy: AutoSwitchStrategy = strategyIn === 'soonest_reset' || strategyIn === 'round_robin' || strategyIn === 'remaining_desc' ? strategyIn : this.strategy();
        const sessionId = p.sessionId ? String(p.sessionId).slice(0, 120) : '';
        const affKey = data.settings.autoSwitch.sessionAffinity !== false && sessionId ? `account:${sessionId}` : null;
        const pick = pickAccountRoute(data.accounts, {
          platformId,
          strategy,
          warnPercent: data.settings.quotaWarnPercent,
          now,
          excludeIds: Array.isArray(p.excludeIds) ? (p.excludeIds as unknown[]).map((x) => String(x)) : [],
          lastAccountId: data.settings.rrCursorAccounts[platformId] || null,
          affinityAccountId: affKey ? getAffinityId(data.sessionAffinity || [], affKey, data.settings.autoSwitch.affinityTtlMinutes ?? 120, now) : null,
          requestedAccountId: p.fromAccountId ? String(p.fromAccountId) : null,
        });
        if (pick.selected) {
          this.store.mutate((d) => {
            d.settings.rrCursorAccounts[platformId] = pick.selected!.accountId;
          });
        }
        return {
          ok: !!pick.selected,
          selectedAccountId: pick.selected?.accountId || null,
          selectedAccountName: pick.selected?.name || null,
          strategy,
          sticky: pick.sticky,
          failoverOccurred: pick.failoverOccurred,
          failoverReason: pick.failoverReason,
          ranked: pick.ranked.map((r) => ({ rank: r.rank, accountId: r.accountId, name: r.name, usable: r.usable, percent: r.percent, soonestResetMs: r.soonestResetMs, state: r.quota.state })),
        };
      }

      case 'quota.forecast': {
        return this.forecastsAction();
      }

      case 'quota.snapshot': {
        const id = String(p.accountId || '');
        const acc = this.store.get().accounts.find((a) => a.id === id);
        if (!acc) throw new Error('账号不存在');
        this.recordQuotaSnapshot(acc);
        return { ok: true, forecast: forecastAccounts(this.store.get().quotaSnapshots || [], [acc], this.store.get().settings.quotaWarnPercent).find((f) => f.accountId === id) || null };
      }

      case 'quota.clearSnapshots': {
        const id = p.accountId ? String(p.accountId) : '';
        this.store.mutate((d) => {
          d.quotaSnapshots = id ? (d.quotaSnapshots || []).filter((s) => s.accountId !== id) : [];
        });
        return { ok: true };
      }

      case 'account.setQuotaWindows': {
        const id = String(p.id || '');
        const windows = this.sanitizeQuotaWindows(p.windows);
        let saved: Account | undefined;
        this.store.mutate((d) => {
          const a = d.accounts.find((x) => x.id === id);
          if (!a) throw new Error('账号不存在');
          a.quotaWindows = windows;
          a.updatedAt = nowIso();
          saved = a;
        });
        if (saved) this.recordQuotaSnapshot(saved);
        return { ok: true, account: saved };
      }

      case 'sessionAffinity.list': {
        return { entries: this.store.get().sessionAffinity || [] };
      }

      case 'sessionAffinity.clear': {
        this.store.mutate((d) => {
          d.sessionAffinity = [];
        });
        return { ok: true };
      }

      // ---------- v0.4: model presets (saved multi-model group chats) ----------

      case 'modelPreset.save': {
        const input = (p.preset || {}) as Partial<ModelPreset>;
        const name = String(input.name ?? '').trim();
        if (!name) throw new Error('预设名称不能为空');
        const mode: ModeId = input.mode === 'discussion' || input.mode === 'review' || input.mode === 'relay' ? input.mode : 'broadcast';
        const targetList = (arr: unknown): ChatTarget[] =>
          Array.isArray(arr)
            ? arr
                .map((x) => x as { providerId?: unknown; model?: unknown })
                .filter((x) => x && typeof x.providerId === 'string' && x.providerId)
                .map((x) => ({ providerId: String(x.providerId), ...(typeof x.model === 'string' && x.model ? { model: String(x.model) } : {}) }))
                .slice(0, 12)
            : [];
        const targets = targetList(input.targets);
        if (mode === 'broadcast' || mode === 'discussion' || mode === 'relay') {
          if (targets.length === 0) throw new Error('请至少选择一个模型');
        }
        const extra = parseExtraParams(input.thinkingExtraJson);
        if (!extra.ok) throw new Error(extra.error);
        const thinking = normalizeThinkingLevel(input.thinking, 'auto');
        let saved: ModelPreset | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          const base = {
            name: name.slice(0, 80),
            mode,
            targets,
            host: input.host && typeof input.host.providerId === 'string' ? { providerId: input.host.providerId, ...(input.host.model ? { model: String(input.host.model) } : {}) } : undefined,
            draft: input.draft && typeof input.draft.providerId === 'string' ? { providerId: input.draft.providerId, ...(input.draft.model ? { model: String(input.draft.model) } : {}) } : undefined,
            reviewers: input.reviewers ? targetList(input.reviewers) : undefined,
            reviser: input.reviser && typeof input.reviser.providerId === 'string' ? { providerId: input.reviser.providerId, ...(input.reviser.model ? { model: String(input.reviser.model) } : {}) } : undefined,
            systemPrompt: String(input.systemPrompt ?? '').slice(0, 20000),
            thinking,
            thinkingExtraJson: input.thinkingExtraJson ? String(input.thinkingExtraJson).slice(0, 4000) : undefined,
            knowledgeCollectionIds: Array.isArray(input.knowledgeCollectionIds) ? input.knowledgeCollectionIds.map(String).slice(0, 20) : [],
            mcpToolIds: Array.isArray(input.mcpToolIds) ? input.mcpToolIds.map(String).slice(0, 30) : [],
            temperature: typeof input.temperature === 'number' && Number.isFinite(input.temperature) ? Math.max(0, Math.min(2, input.temperature)) : undefined,
            maxTokens: typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) && input.maxTokens > 0 ? Math.round(input.maxTokens) : null,
            updatedAt: ts,
          };
          if (input.id) {
            const existing = (d.modelPresets || []).find((x) => x.id === input.id);
            if (!existing) throw new Error('预设不存在');
            Object.assign(existing, base);
            saved = existing;
          } else {
            const preset: ModelPreset = { id: `mp_${shortId()}`, createdAt: ts, ...base };
            d.modelPresets = [preset, ...(d.modelPresets || [])].slice(0, 100);
            saved = preset;
          }
        });
        return { ok: true, preset: saved };
      }

      case 'modelPreset.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.modelPresets = (d.modelPresets || []).filter((x) => x.id !== id);
        });
        return { ok: true };
      }

      case 'modelPreset.apply': {
        const id = String(p.id || '');
        const preset = (this.store.get().modelPresets || []).find((x) => x.id === id);
        if (!preset) throw new Error('预设不存在');
        const providers = new Set(this.store.get().providers.map((x) => x.id));
        const missing = [
          ...preset.targets.map((t) => t.providerId),
          ...(preset.host ? [preset.host.providerId] : []),
          ...(preset.draft ? [preset.draft.providerId] : []),
          ...(preset.reviewers || []).map((t) => t.providerId),
          ...(preset.reviser ? [preset.reviser.providerId] : []),
        ].filter((pid) => !providers.has(pid));
        return { ok: true, preset, missingProviderIds: Array.from(new Set(missing)) };
      }

      // ---------- v0.4: conversations (per-conversation MCP tool toggles + knowledge binding) ----------

      case 'conversation.save': {
        const input = (p.conversation || {}) as Partial<Conversation>;
        const name = String(input.name ?? '').trim() || '新对话';
        let saved: Conversation | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          if (input.id) {
            const existing = (d.conversations || []).find((c) => c.id === input.id);
            if (!existing) throw new Error('对话不存在');
            existing.name = name.slice(0, 80);
            if (Array.isArray(input.mcpToolIds)) existing.mcpToolIds = Array.from(new Set(input.mcpToolIds.map(String))).slice(0, 30);
            if (Array.isArray(input.knowledgeCollectionIds)) existing.knowledgeCollectionIds = Array.from(new Set(input.knowledgeCollectionIds.map(String))).slice(0, 20);
            existing.updatedAt = ts;
            saved = existing;
          } else {
            const conv: Conversation = {
              id: `conv_${shortId()}`,
              name: name.slice(0, 80),
              mcpToolIds: Array.isArray(input.mcpToolIds) ? Array.from(new Set(input.mcpToolIds.map(String))).slice(0, 30) : [],
              knowledgeCollectionIds: Array.isArray(input.knowledgeCollectionIds) ? Array.from(new Set(input.knowledgeCollectionIds.map(String))).slice(0, 20) : [],
              createdAt: ts,
              updatedAt: ts,
            };
            d.conversations = [conv, ...(d.conversations || [])].slice(0, 100);
            saved = conv;
          }
        });
        return { ok: true, conversation: saved };
      }

      case 'conversation.delete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.conversations = (d.conversations || []).filter((c) => c.id !== id);
        });
        return { ok: true };
      }

      case 'mcp.tools': {
        return { tools: MCP_TOOL_SUMMARY, note: '每个对话可单独开启/关闭这些工具；每次调用都会创建独立旁聊会话' };
      }

      case 'sideThreads.list': {
        const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.max(1, Math.min(200, Math.round(p.limit))) : 50;
        return { threads: (this.store.get().sideThreads || []).slice(0, limit) };
      }

      case 'sideThreads.clear': {
        this.store.mutate((d) => {
          d.sideThreads = [];
        });
        return { ok: true };
      }

      // ---------- v0.4: local knowledge base ----------

      case 'knowledge.list': {
        const data = this.store.get();
        return {
          collections: data.knowledgeCollections || [],
          docCounts: (data.knowledgeCollections || []).map((c) => ({ collectionId: c.id, docs: (data.knowledgeDocs || []).filter((doc) => doc.collectionId === c.id).length })),
          totalDocs: (data.knowledgeDocs || []).length,
          enabled: data.settings.knowledge.enabled,
          limits: KB_LIMITS,
        };
      }

      case 'knowledge.collectionSave': {
        const input = (p.collection || {}) as { id?: unknown; name?: unknown; description?: unknown };
        const name = String(input.name ?? '').trim();
        if (!name) throw new Error('知识库名称不能为空');
        let saved: { id: string; name: string; description: string } | undefined;
        this.store.mutate((d) => {
          const ts = nowIso();
          if (typeof input.id === 'string' && input.id) {
            const existing = (d.knowledgeCollections || []).find((c) => c.id === input.id);
            if (!existing) throw new Error('知识库集合不存在');
            existing.name = name.slice(0, 80);
            existing.description = String(input.description ?? existing.description ?? '').slice(0, 500);
            existing.updatedAt = ts;
            saved = { id: existing.id, name: existing.name, description: existing.description };
          } else {
            if ((d.knowledgeCollections || []).length >= KB_LIMITS.maxCollections) throw new Error(`知识库数量已达上限（${KB_LIMITS.maxCollections}）`);
            const col = {
              id: `kb_${shortId()}`,
              name: name.slice(0, 80),
              description: String(input.description ?? '').slice(0, 500),
              createdAt: ts,
              updatedAt: ts,
            };
            d.knowledgeCollections = [col, ...(d.knowledgeCollections || [])];
            saved = { id: col.id, name: col.name, description: col.description };
          }
        });
        this.bumpKb();
        return { ok: true, collection: saved };
      }

      case 'knowledge.collectionDelete': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.knowledgeCollections = (d.knowledgeCollections || []).filter((c) => c.id !== id);
          d.knowledgeDocs = (d.knowledgeDocs || []).filter((doc) => doc.collectionId !== id);
          d.conversations = (d.conversations || []).map((c) => ({ ...c, knowledgeCollectionIds: (c.knowledgeCollectionIds || []).filter((x) => x !== id) }));
        });
        this.bumpKb();
        return { ok: true };
      }

      case 'knowledge.addDoc': {
        const collectionId = String(p.collectionId || '');
        const data = this.store.get();
        if (!(data.knowledgeCollections || []).some((c) => c.id === collectionId)) throw new Error('知识库集合不存在');
        if ((data.knowledgeDocs || []).length >= KB_LIMITS.maxDocs) throw new Error(`知识库文档数量已达上限（${KB_LIMITS.maxDocs}）`);
        const check = validateKnowledgeDocInput({ name: p.name, content: p.content });
        if (!check.ok) throw new Error(check.error);
        const doc = {
          id: `kbd_${shortId()}`,
          collectionId,
          name: check.name,
          source: String(p.source ?? '手动导入').slice(0, 300),
          content: check.content,
          chars: check.chars,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        this.store.mutate((d) => {
          d.knowledgeDocs = [doc, ...(d.knowledgeDocs || [])];
        });
        this.bumpKb();
        return { ok: true, doc: { id: doc.id, name: doc.name, collectionId, chars: doc.chars } };
      }

      case 'knowledge.addDocs': {
        const collectionId = String(p.collectionId || '');
        const data = this.store.get();
        if (!(data.knowledgeCollections || []).some((c) => c.id === collectionId)) throw new Error('知识库集合不存在');
        const list = Array.isArray(p.docs) ? (p.docs as unknown[]).slice(0, KB_LIMITS.maxFolderFiles) : [];
        const accepted: Array<{ id: string; name: string; chars: number }> = [];
        const rejected: Array<{ name: string; reason: string }> = [];
        for (const raw of list) {
          const d = raw as { name?: unknown; content?: unknown; source?: unknown };
          const check = validateKnowledgeDocInput({ name: d.name, content: d.content });
          if (!check.ok) {
            rejected.push({ name: String(d.name ?? '未命名'), reason: check.error });
            continue;
          }
          const doc = {
            id: `kbd_${shortId()}`,
            collectionId,
            name: check.name,
            source: String(d.source ?? '本地文件夹').slice(0, 300),
            content: check.content,
            chars: check.chars,
            createdAt: nowIso(),
            updatedAt: nowIso(),
          };
          this.store.mutate((dd) => {
            dd.knowledgeDocs = [doc, ...(dd.knowledgeDocs || [])].slice(0, KB_LIMITS.maxDocs);
          });
          accepted.push({ id: doc.id, name: doc.name, chars: doc.chars });
        }
        this.bumpKb();
        return { ok: accepted.length > 0, accepted: accepted.length, rejected, docs: accepted };
      }

      case 'knowledge.deleteDoc': {
        const id = String(p.id || '');
        this.store.mutate((d) => {
          d.knowledgeDocs = (d.knowledgeDocs || []).filter((x) => x.id !== id);
        });
        this.bumpKb();
        return { ok: true };
      }

      case 'knowledge.docs': {
        const collectionId = p.collectionId ? String(p.collectionId) : '';
        const docs = (this.store.get().knowledgeDocs || []).filter((d) => !collectionId || d.collectionId === collectionId);
        return {
          count: docs.length,
          docs: docs.map((d) => ({ id: d.id, collectionId: d.collectionId, name: d.name, source: d.source, chars: d.chars, updatedAt: d.updatedAt })),
        };
      }

      case 'knowledge.search': {
        const query = String(p.query || '').trim();
        if (!query) throw new Error('请输入检索关键词');
        return this.searchKnowledgeAction({
          query,
          ...(Array.isArray(p.collectionIds) ? { collectionIds: (p.collectionIds as unknown[]).map(String) } : {}),
          ...(typeof p.limit === 'number' ? { limit: p.limit } : {}),
        });
      }

      // ---------- v0.4: rolling summary / PII ----------

      case 'chat.rollingSummaryPlan': {
        const messages = Array.isArray(p.messages) ? (p.messages as ChatMessage[]).filter((m) => m && (m.role === 'system' || m.role === 'user' || m.role === 'assistant')) : [];
        const cfg = this.store.get().settings.rollingSummary;
        const plan = planRollingSummary(messages, { maxTokens: cfg.maxTokens, keepRecent: cfg.keepRecent });
        return {
          needed: plan.needed,
          totalTokens: plan.totalTokens,
          reason: plan.reason,
          toSummarizeCount: plan.toSummarize.length,
          keptCount: plan.keptMessages.length,
          summaryPrompt: plan.summaryPrompt,
        };
      }

      case 'chat.rollingSummary': {
        const messages = Array.isArray(p.messages) ? (p.messages as ChatMessage[]).filter((m) => m && (m.role === 'system' || m.role === 'user' || m.role === 'assistant')) : [];
        const cfg = this.store.get().settings.rollingSummary;
        if (!cfg.enabled) throw new Error('滚动摘要已在设置中关闭');
        const plan = planRollingSummary(messages, { maxTokens: cfg.maxTokens, keepRecent: cfg.keepRecent });
        if (!plan.needed || !plan.summaryPrompt) return { ok: true, needed: false, reason: plan.reason, summary: '', saving: null };
        const providerId = typeof p.providerId === 'string' ? p.providerId : '';
        if (!providerId) throw new Error('请选择一个用于生成摘要的端点');
        const out = await this.invokeProvider({ providerId }, plan.summaryPrompt, { mode: 'summary', stage: 'rolling-summary', source: 'chat', sessionKey: p.sessionKey ? String(p.sessionKey) : null });
        const saving = summarySaving(plan, out.text);
        return { ok: true, needed: true, reason: plan.reason, summary: out.text, saving, providerName: out.providerName, model: out.model };
      }

      case 'pii.preview': {
        const text = String(p.text || '');
        if (!text.trim()) throw new Error('请输入要检测的文本');
        const opts = optionsFromSettings(this.store.get().settings.pii);
        const res = redactPii(text, opts);
        return {
          total: res.total,
          counts: res.counts,
          masked: res.text,
          restored: restorePii(res.text, res.redactions),
          matches: res.redactions.map((r) => ({ type: r.type, placeholder: r.placeholder, preview: r.original.length > 8 ? `${r.original.slice(0, 3)}***${r.original.slice(-2)}` : '***' })),
        };
      }

      case 'pii.setEnabled': {
        const enabled = p.enabled === true;
        this.store.mutate((d) => {
          d.settings.pii.enabled = enabled;
        });
        return { ok: true, enabled };
      }

      // ---------- v0.4: gateway / studio bridge / storage / windows ----------

      case 'gateway.start': {
        const port = typeof p.port === 'number' ? p.port : undefined;
        return this.startGateway(port);
      }

      case 'gateway.stop': {
        return this.stopGateway();
      }

      case 'gateway.status': {
        return this.gatewayStatus();
      }

      case 'gateway.rotate': {
        const wasRunning = !!this.gateway;
        if (this.gateway) await this.stopGateway();
        this.store.mutate((d) => {
          d.settings.gateway.token = randomToken(24);
        });
        if (wasRunning) await this.startGateway(this.store.get().settings.gateway.port);
        return this.gatewayStatus();
      }

      case 'studioBridge.health': {
        const s = this.store.get().settings.studioBridge;
        return bridgeHealth(s, { fetchImpl: this.fetchImpl, ignoreEnabled: true });
      }

      case 'studioBridge.capabilities': {
        const s = this.store.get().settings.studioBridge;
        return bridgeCapabilities(s, { fetchImpl: this.fetchImpl, ignoreEnabled: true });
      }

      case 'studioBridge.status': {
        return this.studioBridgeStatus();
      }

      case 'storage.info': {
        return this.storageInfo();
      }

      case 'storage.moveDataDir': {
        const target = String(p.dataDir || '').trim();
        if (!target) throw new Error('请填写新的数据目录（例如 D:\\\\AgentDeckData）');
        const abs = path.resolve(expandHome(target));
        const currentDir = path.dirname(this.store.filePath);
        if (abs === currentDir) throw new Error('新目录与当前数据目录相同');
        if (!this.info.pointerFile) throw new Error('当前宿主不支持迁移数据目录（需在桌面版或 Node 模式下使用）');
        const check = checkDiskSpace(abs, this.minFreeDiskBytes);
        if (check.ok && check.freeBytes !== null && check.freeBytes < this.minFreeDiskBytes) {
          throw new Error(check.warning || '目标磁盘剩余空间不足');
        }
        try {
          fs.mkdirSync(abs, { recursive: true });
          fs.accessSync(abs, fs.constants.W_OK);
        } catch (err) {
          throw new Error(`目标目录不可写：${(err as Error)?.message || String(err)}`);
        }
        const stamp = Date.now();
        const oldData = this.store.filePath;
        const newData = path.join(abs, 'agentdeck.json');
        if (fs.existsSync(newData)) throw new Error('目标目录已存在 agentdeck.json，请换一个空目录，以免覆盖已有数据');
        fs.copyFileSync(oldData, `${newData}.tmp-${stamp}`);
        // Atomic rename inside the target dir, preserving the original file.
        fs.renameSync(`${newData}.tmp-${stamp}`, newData);
        const oldImages = this.imagesDir;
        const newImages = path.join(abs, 'images');
        if (fs.existsSync(oldImages)) {
          fs.mkdirSync(newImages, { recursive: true });
          for (const f of fs.readdirSync(oldImages)) {
            const src = path.join(oldImages, f);
            if (fs.statSync(src).isFile() && !fs.existsSync(path.join(newImages, f))) fs.copyFileSync(src, path.join(newImages, f));
          }
        }
        writeDataDirPointer(this.info.pointerFile, abs);
        return {
          ok: true,
          dataDir: abs,
          restartRequired: true,
          message: `数据已复制到 ${abs}，并已写入数据目录指针。请重启 AgentDeck 生效（原目录 ${currentDir} 中的文件已保留，可确认无误后自行清理）。`,
        };
      }

      case 'window.resetLayout': {
        if (!this.hooks.resetWindowLayout) {
          return { ok: false, message: '复位窗口布局仅在桌面版（Electron）可用；当前为 Node 浏览器模式，刷新页面即可复位。' };
        }
        return this.hooks.resetWindowLayout();
      }

      case 'uiOrder.set': {
        const kind = p.kind === 'provider' ? 'provider' : p.kind === 'account' ? 'account' : null;
        if (!kind) throw new Error('排序类型无效');
        const ids = Array.isArray(p.ids) ? Array.from(new Set((p.ids as unknown[]).map((x) => String(x)))) : [];
        this.store.mutate((d) => {
          if (kind === 'account') d.settings.uiOrder.accountOrder = ids;
          else d.settings.uiOrder.providerOrder = ids;
        });
        return { ok: true, ids };
      }

      default:
        throw new Error(`未知操作：${type}`);
    }
  }

  /** v0.4: validate multi-window quotas (5h / day / week), at most one entry per window kind. */
  private sanitizeQuotaWindows(raw: unknown): Account['quotaWindows'] {
    if (!Array.isArray(raw)) return [];
    const out: NonNullable<Account['quotaWindows']> = [];
    const seen = new Set<string>();
    for (const item of raw.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const w = item as { kind?: unknown; remaining?: unknown; total?: unknown; resetAt?: unknown };
      if (w.kind !== '5h' && w.kind !== 'day' && w.kind !== 'week') continue;
      if (seen.has(w.kind)) continue;
      seen.add(w.kind);
      const num = (v: unknown): number | null => {
        if (v === null || v === undefined || v === '') return null;
        const n = typeof v === 'number' ? v : Number(v);
        return Number.isFinite(n) && n >= 0 ? n : null;
      };
      const remaining = num(w.remaining);
      const total = num(w.total);
      const resetAt = this.normalizeIso(w.resetAt);
      // Drop fully empty windows (no remaining, no total, no reset) — they carry no information.
      if (remaining === null && total === null && resetAt === null) continue;
      out.push({ kind: w.kind, remaining, total, resetAt });
    }
    return out.sort((a, b) => ['5h', 'day', 'week'].indexOf(a.kind) - ['5h', 'day', 'week'].indexOf(b.kind));
  }

  /** v0.4: record a quota snapshot for drain-rate forecasting (max 12 / account / window kept in a rolling log). */
  private recordQuotaSnapshot(account: Account): void {
    if (account.quotaRemaining === null && !(account.quotaWindows || []).length) return;
    const ts = nowIso();
    const entries = [
      { window: 'total' as const, remaining: account.quotaRemaining, total: account.quotaTotal, resetAt: account.quotaResetAt },
      ...(account.quotaWindows || []).map((w) => ({ window: w.kind, remaining: w.remaining, total: w.total, resetAt: w.resetAt })),
    ];
    this.store.mutate((draft) => {
      for (const e of entries) {
        if (e.remaining === null && e.total === null) continue;
        const snap = { id: `qs_${shortId()}`, ts, accountId: account.id, window: e.window, remaining: e.remaining, total: e.total, resetAt: e.resetAt };
        draft.quotaSnapshots = [snap, ...(draft.quotaSnapshots || [])];
      }
      // Keep at most 12 snapshots per account+window, newest first.
      const counts = new Map<string, number>();
      draft.quotaSnapshots = draft.quotaSnapshots.filter((snap) => {
        const key = `${snap.accountId}::${snap.window}`;
        const c = counts.get(key) || 0;
        counts.set(key, c + 1);
        return c < 12;
      });
      if (draft.quotaSnapshots.length > 2000) draft.quotaSnapshots = draft.quotaSnapshots.slice(0, 2000);
    });
  }

  private optionalNumber(v: unknown, label: string): number | null {
    if (v === null || v === undefined || v === '') return null;
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${label} 需要是 ≥ 0 的数字`);
    return n;
  }

  private normalizeIso(v: unknown): string | null {
    if (v === null || v === undefined || v === '') return null;
    const d = new Date(String(v));
    if (Number.isNaN(d.getTime())) throw new Error('重置时间格式无效');
    return d.toISOString();
  }

  private recordProviderAuthError(id: string, message: string): void {
    this.store.mutate((d) => {
      const p = d.providers.find((x) => x.id === id);
      if (!p) return;
      p.authErrorCount = (p.authErrorCount ?? 0) + 1;
      p.lastAuthError = message.slice(0, 300);
      if (p.authErrorCount >= 2) {
        p.authError = true;
        p.authErrorAt = nowIso();
      }
      p.updatedAt = nowIso();
    });
  }

  private clearProviderAuthError(id: string): void {
    const p = this.store.get().providers.find((x) => x.id === id);
    if (!p || (!p.authError && !(p.authErrorCount ?? 0))) return;
    this.store.mutate((d) => {
      const x = d.providers.find((y) => y.id === id);
      if (!x) return;
      x.authError = false;
      x.authErrorCount = 0;
      x.authErrorAt = null;
      x.lastAuthError = null;
    });
  }

  private sanitizeQuotaProbeInput(raw: unknown): Account['quotaProbe'] {
    if (!raw || typeof raw !== 'object') return undefined;
    const r = raw as Record<string, unknown>;
    const out: NonNullable<Account['quotaProbe']> = {};
    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const adapterId = str(r.adapterId);
    if (adapterId) out.adapterId = adapterId.slice(0, 60);
    const url = str(r.url);
    if (url) {
      if (!/^https?:\/\//i.test(url)) throw new Error('探针 URL 需以 http:// 或 https:// 开头');
      out.url = url.slice(0, 2000);
    }
    if (r.headers && typeof r.headers === 'object') {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(r.headers as Record<string, unknown>)) {
        const key = String(k).trim();
        const val = String(v ?? '');
        if (!key) continue;
        if (/[\r\n]/.test(key) || /[\r\n]/.test(val)) throw new Error('探针请求头包含非法字符');
        headers[key.slice(0, 100)] = val.slice(0, 2000);
      }
      if (Object.keys(headers).length) out.headers = headers;
    }
    if (str(r.remainingPath)) out.remainingPath = str(r.remainingPath).slice(0, 200);
    if (str(r.totalPath)) out.totalPath = str(r.totalPath).slice(0, 200);
    if (str(r.resetAtPath)) out.resetAtPath = str(r.resetAtPath).slice(0, 200);
    if (str(r.unit)) out.unit = str(r.unit).slice(0, 20);
    if (typeof r.scale === 'number' && Number.isFinite(r.scale) && r.scale > 0) out.scale = r.scale;
    if (r.resetFormat === 'iso' || r.resetFormat === 'unix' || r.resetFormat === 'unix_ms') out.resetFormat = r.resetFormat;
    if (str(r.providerId)) out.providerId = str(r.providerId).slice(0, 80);
    return Object.keys(out).length ? out : undefined;
  }

  async dispose(): Promise<void> {
    if (this.quotaAutoTimer) clearInterval(this.quotaAutoTimer);
    if (this.schedulerTimer) clearInterval(this.schedulerTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    if (this.gateway) {
      try {
        await this.gateway.close();
      } catch {
        /* ignore */
      }
      this.gateway = null;
    }
    this.quotaAutoTimer = null;
    this.schedulerTimer = null;
    this.syncTimer = null;
    for (const ctrl of this.activeChats.values()) ctrl.abort();
    this.activeChats.clear();
    if (this.mcp) {
      try {
        await this.mcp.close();
      } catch {
        /* ignore */
      }
      this.mcp = null;
    }
  }
}

export { AllEndpointsExhaustedError, ImageGenError, formatCountdown };
