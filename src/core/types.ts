// AgentDeck core types — shared by Electron main, Node server and tests.

export type ModeId = 'broadcast' | 'discussion' | 'review' | 'relay';
export type Language = 'zh' | 'en';
export type ThemeMode = 'dark' | 'light' | 'system';
export type AutoSwitchStrategy = 'remaining_desc' | 'soonest_reset' | 'round_robin';
export type ThinkingLevel = 'off' | 'low' | 'medium' | 'high' | 'auto';
export type QuotaWindowKind = '5h' | 'day' | 'week';

/** v0.4: one quota window (5h / daily / weekly) reported for an account. */
export interface QuotaWindow {
  kind: QuotaWindowKind;
  remaining: number | null;
  total: number | null;
  resetAt: string | null;
}

export interface PlatformPreset {
  id: string;
  name: string;
  nameEn: string;
  url: string;
  color: string;
  /** Domains used for optional cookie filtering on import. */
  hosts: string[];
  kind: 'web';
  note?: string;
  noteEn?: string;
}

export interface QuotaProbeConfig {
  /** Adapter id: 'manual' (default) | 'http-json' | 'provider-balance' | native probe ids (unsupported). */
  adapterId?: string;
  /** For http-json: a read-only GET endpoint returning JSON. */
  url?: string;
  /** Optional extra headers for the probe URL (stored locally only). */
  headers?: Record<string, string>;
  /** JSON paths (dot / bracket), e.g. data.balance or data[0].remaining. */
  remainingPath?: string;
  totalPath?: string;
  resetAtPath?: string;
  unit?: string;
  /** Multiply extracted numbers (e.g. cents → units). */
  scale?: number;
  /** How to interpret the resetAt value. */
  resetFormat?: 'iso' | 'unix' | 'unix_ms';
  /** For provider-balance: linked API provider id whose official read-only balance API is reused. */
  providerId?: string;
}

export interface FingerprintConfig {
  enabled?: boolean;
  /** Preset id from src/core/fingerprint.ts (e.g. 'chrome-win', 'safari-mac', 'custom'). */
  preset?: string;
  userAgent?: string;
  /** IANA timezone, e.g. Asia/Tokyo. */
  timezone?: string;
  locale?: string;
  screenWidth?: number;
  screenHeight?: number;
}

export interface Account {
  id: string;
  /** 备注名 */
  name: string;
  platformId: string;
  platformName?: string;
  url: string;
  group: string;
  tags: string[];
  /** Empty string = direct connection. Supports http/https/socks5 with optional user:pass. */
  proxy: string;
  quotaRemaining: number | null;
  quotaTotal: number | null;
  quotaUnit: string;
  /** ISO datetime or null */
  quotaResetAt: string | null;
  /** 已用完 / 限额时写入，到期后自动恢复可用 */
  cooldownUntil?: string | null;
  disabled?: boolean;
  /** 同一平台内「当前优先」账号（每平台最多一个） */
  priority?: boolean;
  note: string;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt?: string | null;
  /** v0.2: per-account read-only quota probe config. */
  quotaProbe?: QuotaProbeConfig;
  /** v0.2: last quota probe timestamp / error / adapter used. */
  quotaCheckedAt?: string | null;
  quotaProbeError?: string | null;
  quotaProbeAdapter?: string | null;
  /** v0.3: proxy node binding + exit region/timezone metadata. */
  proxyNodeId?: string | null;
  exitIp?: string | null;
  exitRegion?: string | null;
  exitTimezone?: string | null;
  /** v0.3: align this account's web-view timezone with its proxy exit region. */
  timezoneAlign?: boolean;
  /** v0.3: per-account browser fingerprint overrides (UA / timezone / locale / screen). */
  fingerprint?: FingerprintConfig;
  /** v0.4: multi-window quotas (5h / day / week) used by the Soonest-Reset-First router. */
  quotaWindows?: QuotaWindow[];
  /** v0.4: validated local image data URL or public http(s) URL (never a local file path). */
  avatar?: string;
}

export type TextProviderPresetId =
  | 'openai'
  | 'deepseek'
  | 'anthropic-gateway'
  | 'gemini'
  | 'kimi'
  | 'openrouter'
  | 'siliconflow'
  | 'ollama'
  | 'custom';

export interface ApiProvider {
  id: string;
  name: string;
  presetId: TextProviderPresetId;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 同组端点会在触发限额时互为备用（自动切号 / Failover） */
  group?: string;
  temperature?: number;
  maxTokens?: number | null;
  /** 跳过自动切换（手动禁用该端点） */
  disabled?: boolean;
  /** 触发 429 / 限额后的冷却截止时间（ISO），到期自动恢复可用 */
  cooldownUntil?: string | null;
  /** v0.3 health guard: consecutive 401/403 auth errors temporarily exclude this endpoint from auto-failover. */
  authError?: boolean;
  authErrorCount?: number;
  authErrorAt?: string | null;
  lastAuthError?: string | null;
  color?: string;
  /** v0.4: validated avatar (data URL or public http(s) URL). */
  avatar?: string;
  createdAt: string;
  updatedAt: string;
}

export type ImageChannelKind = 'pollinations' | 'openai-images' | 'gemini-imagen';

export interface ImageChannel {
  id: string;
  name: string;
  kind: ImageChannelKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 同组通道互为生图 Failover 备用 */
  group?: string;
  disabled?: boolean;
  cooldownUntil?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PromptTemplate {
  id: string;
  name: string;
  nameEn?: string;
  description: string;
  descriptionEn?: string;
  category: string;
  content: string;
  builtin?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Note {
  id: string;
  title: string;
  content: string;
  /** e.g. "ChatGPT · gpt-4o" */
  source?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ImageTask {
  id: string;
  mode: 'api' | 'web';
  prompt: string;
  channelName: string;
  accountId?: string | null;
  accountName?: string;
  status: 'done' | 'error' | 'opened_web';
  error?: string;
  filePath?: string;
  createdAt: string;
}

export interface AutoSwitchSettings {
  enabled: boolean;
  strategy: AutoSwitchStrategy;
  /** 429 / 限额后冷却分钟数 */
  cooldownMinutes: number;
  /** 单次调用最多重试/切换次数 */
  maxRetries: number;
  /** v0.4: Session Affinity — keep routing a session to the same healthy endpoint/account. */
  sessionAffinity?: boolean;
  /** v0.4: how long a sticky session binding stays valid (minutes). */
  affinityTtlMinutes?: number;
  /** v0.4: HTTP statuses that trigger automatic failover (429 is always included). */
  retryStatuses?: number[];
  /** v0.4: exponential backoff base delay (ms) for transient failures. */
  backoffBaseMs?: number;
  /** v0.4: exponential backoff cap (ms). */
  backoffMaxMs?: number;
}

/** v0.4: unified local OpenAI-compatible proxy gateway (127.0.0.1 + Bearer Token). */
export interface GatewaySettings {
  enabled: boolean;
  port: number;
  token: string;
}

/** v0.4: bridge to local lowvram-ai-studio v2.0.0 (disabled by default, loopback-only). */
export interface LocalStudioBridgeSettings {
  enabled: boolean;
  baseUrl: string;
  token: string;
  autoFallbackOnImage: boolean;
  autoFallbackOnVideo: boolean;
  timeoutMs: number;
  /** Escape hatch: allow non-loopback bridge URLs (off by default for SSRF safety). */
  allowNonLoopback: boolean;
}

/** v0.4: local PII shield before sending text to cloud LLMs (off by default). */
export interface PiiSettings {
  enabled: boolean;
  phone: boolean;
  email: boolean;
  idCard: boolean;
  apiKey: boolean;
  customTerms: string[];
}

/** v0.4: local knowledge base (RAG) settings. */
export interface KnowledgeSettings {
  enabled: boolean;
  topK: number;
  maxInjectChars: number;
}

/** v0.4: rolling summary compression settings. */
export interface RollingSummarySettings {
  enabled: boolean;
  maxTokens: number;
  keepRecent: number;
}

/** v0.4: default chat thinking controls. */
export interface ThinkingSettings {
  defaultLevel: ThinkingLevel;
}

/** v0.4: UI ordering preferences (drag-sorted sidebar lists, persisted). */
export interface UiOrderSettings {
  accountOrder: string[];
  providerOrder: string[];
}

export interface BudgetSettings {
  enabled: boolean;
  /** Display currency for the dashboard / alerts. */
  currency: 'USD' | 'CNY';
  usdToCnyRate: number;
  dailyLimit: number | null;
  monthlyLimit: number | null;
  /** Warn when spend reaches this % of a limit (default 80). */
  warnPercent: number;
  /** Optional desktop notification when a threshold is reached. */
  desktopNotification: boolean;
}

export interface SyncSettings {
  /** WebDAV folder URL, e.g. https://dav.example.com/agentdeck/ */
  webdavUrl: string;
  username: string;
  password: string;
  authMode: 'basic' | 'bearer';
  fileName: string;
  /** E2E encryption passphrase (scrypt + AES-256-GCM via backup.ts). */
  passphrase: string;
  autoSyncMinutes: number;
  lastSyncAt?: string | null;
  lastSyncStatus?: string | null;
  lastEtag?: string | null;
  lastRemoteModifiedAt?: string | null;
}

export interface Settings {
  theme: ThemeMode;
  language: Language;
  mcpEnabled: boolean;
  mcpPort: number;
  mcpToken: string;
  quotaWarnPercent: number;
  defaultMode: ModeId;
  autoSwitch: AutoSwitchSettings;
  /** 轮询策略游标：platformId -> 上一次使用的 accountId */
  rrCursorAccounts: Record<string, string>;
  /** 轮询策略游标：分组键 -> 上一次使用的 providerId */
  rrCursorProviders: Record<string, string>;
  onboarded: boolean;
  /** v0.2: auto quota refresh interval in minutes (0 = off). */
  quotaAutoRefreshMinutes: number;
  lastQuotaRefreshAt?: string | null;
  /** v0.2: global shortcut show/focus + command palette. */
  globalShortcutEnabled: boolean;
  globalShortcutAccelerator: string;
  budget: BudgetSettings;
  /** v0.3: E2E encrypted WebDAV sync config (secrets stay device-local). */
  sync: SyncSettings;
  /** v0.4: local OpenAI-compatible proxy gateway. */
  gateway: GatewaySettings;
  /** v0.4: local lowvram-ai-studio bridge (fallback). */
  studioBridge: LocalStudioBridgeSettings;
  /** v0.4: PII privacy shield. */
  pii: PiiSettings;
  /** v0.4: knowledge base retrieval settings. */
  knowledge: KnowledgeSettings;
  /** v0.4: rolling summary settings. */
  rollingSummary: RollingSummarySettings;
  /** v0.4: thinking defaults. */
  thinking: ThinkingSettings;
  /** v0.4: persisted sidebar ordering. */
  uiOrder: UiOrderSettings;
}

export interface ModelPricing {
  id: string;
  /** Model name / pattern (supports '*' wildcard) or '*' fallback. */
  model: string;
  /** Price per 1M prompt tokens in `currency`. */
  inputPer1M: number;
  /** Price per 1M completion tokens in `currency`. */
  outputPer1M: number;
  currency: 'USD' | 'CNY';
  note?: string;
  /** True once the user edited it (built-in rows are marked estimates). */
  userEdited?: boolean;
  updatedAt?: string;
}

export interface UsageEntry {
  id: string;
  ts: string;
  providerId: string;
  providerName: string;
  model: string;
  mode: string;
  stage?: string;
  requestId?: string;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  /** False when the API did not return real usage — never counted as 0. */
  usageAvailable: boolean;
  ok: boolean;
  ms?: number;
  chars?: number;
  /** v0.4: streaming timing metrics (measured from real stream events). */
  ttftMs?: number | null;
  tps?: number | null;
  tpsSource?: 'usage' | 'char_estimate' | 'unavailable';
  charsPerSec?: number | null;
  error?: string;
}

export interface UsageTotals {
  calls: number;
  callsWithUsage: number;
  callsMissingUsage: number;
  failedCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Estimated spend in `displayCurrency` (null when nothing could be priced). */
  estimatedCost: number | null;
  pricedCalls: number;
  unpricedCalls: number;
}

export interface UsageBucket {
  key: string;
  label?: string;
  totals: UsageTotals;
}

export interface UsageSummary {
  generatedAt: string;
  displayCurrency: 'USD' | 'CNY';
  total: UsageTotals;
  today: UsageTotals;
  last7Days: UsageTotals;
  month: UsageTotals;
  byDay: UsageBucket[];
  byModel: UsageBucket[];
  byEndpoint: UsageBucket[];
  byMode: UsageBucket[];
}

export type BudgetLevel = 'ok' | 'warning' | 'exceeded';

export interface BudgetAlert {
  period: 'daily' | 'monthly';
  level: BudgetLevel;
  limit: number;
  spent: number;
  percent: number;
  currency: 'USD' | 'CNY';
  message: string;
}

export interface AnswerRating {
  id: string;
  runId: string;
  participant: string;
  providerId: string;
  providerName: string;
  model: string;
  stage: string;
  label: string;
  mode: string;
  prompt: string;
  text: string;
  /** 0 = not rated, 1-5 stars. */
  stars: number;
  favorite: boolean;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ModelLeaderboardRow {
  model: string;
  providerNames: string[];
  ratedCount: number;
  avgStars: number | null;
  favoriteCount: number;
  topTags: Array<{ tag: string; count: number }>;
}

export interface ProxyNode {
  id: string;
  name: string;
  url: string;
  protocol: 'http' | 'https' | 'socks5';
  host: string;
  port: number;
  source?: string;
  latencyMs?: number | null;
  exitIp?: string | null;
  exitRegion?: string | null;
  exitTimezone?: string | null;
  checkedAt?: string | null;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProxySubscription {
  id: string;
  name: string;
  url: string;
  nodeCount: number;
  lastFetchedAt?: string | null;
  error?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface VideoChannel {
  id: string;
  name: string;
  presetId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  submitPath: string;
  statusPath?: string;
  taskIdPath?: string;
  videoUrlPath?: string;
  disabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VideoScene {
  id: string;
  title: string;
  prompt: string;
  x: number;
  y: number;
  /** Reference image data URLs (already size-checked). */
  referenceImages: string[];
  channelId?: string | null;
  status: 'idle' | 'running' | 'done' | 'error';
  videoUrl?: string | null;
  error?: string | null;
  updatedAt: string;
}

export interface Storyboard {
  id: string;
  name: string;
  scenes: VideoScene[];
  connections: Array<{ from: string; to: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface VideoGenerationResult {
  ok: boolean;
  status: 'done' | 'pending' | 'error' | 'unconfigured';
  videoUrl?: string;
  taskId?: string;
  message: string;
  error?: string;
  ms: number;
  /** v0.4: which backend produced the video. */
  via?: 'cloud' | 'local-studio';
  /** v0.4: bridge job id when the local studio fallback produced the result. */
  bridgeJobId?: string;
}

export type ScheduleRule =
  | { type: 'interval'; minutes: number }
  | { type: 'daily'; time: string };

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  input?: string;
  systemPrompt?: string;
  /** Selected endpoints; if empty and providerGroup set, all endpoints in that group are used. */
  providerIds: string[];
  providerGroup?: string;
  mode: 'broadcast' | 'discussion';
  hostProviderId?: string;
  rule: ScheduleRule;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
}

export interface ScheduledRunResult {
  providerId: string;
  providerName: string;
  model: string;
  text: string;
  error?: string;
  ms?: number;
  usage?: TokenUsage;
}

export interface ScheduledRun {
  id: string;
  taskId: string;
  taskName: string;
  startedAt: string;
  finishedAt: string;
  ok: boolean;
  noteId?: string;
  summary: string;
  error?: string;
  results?: ScheduledRunResult[];
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  permissions: string[];
  entry: string;
}

export interface PluginRecord {
  manifest: PluginManifest;
  source: string;
  enabled: boolean;
  builtin?: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AttachmentKind = 'image' | 'text';

export interface ChatAttachment {
  id: string;
  name: string;
  kind: AttachmentKind;
  mime: string;
  /** For images: data URL (data:image/...;base64,...). For text docs: extracted text. */
  data: string;
  bytes: number;
}

export type ChatContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export interface AppData {
  schemaVersion: 1;
  appVersion: string;
  accounts: Account[];
  providers: ApiProvider[];
  imageChannels: ImageChannel[];
  templates: PromptTemplate[];
  notes: Note[];
  imageTasks: ImageTask[];
  usageLedger: UsageEntry[];
  pricing: ModelPricing[];
  ratings: AnswerRating[];
  proxyNodes: ProxyNode[];
  proxySubscriptions: ProxySubscription[];
  videoChannels: VideoChannel[];
  storyboards: Storyboard[];
  schedules: ScheduledTask[];
  scheduleRuns: ScheduledRun[];
  plugins: PluginRecord[];
  settings: Settings;
  /** v0.4: saved multi-model chat presets. */
  modelPresets: ModelPreset[];
  /** v0.4: per-conversation config (MCP tool toggles, bound knowledge collections). */
  conversations: Conversation[];
  /** v0.4: live routing log (ring buffer, never contains secrets). */
  routingLog: RoutingLogEntry[];
  /** v0.4: quota snapshots for drain-rate forecasting. */
  quotaSnapshots: QuotaSnapshot[];
  /** v0.4: MCP / gateway side-threads (isolated from main chats). */
  sideThreads: SideThread[];
  /** v0.4: local knowledge base collections + documents. */
  knowledgeCollections: KnowledgeCollection[];
  knowledgeDocs: KnowledgeDoc[];
  /** v0.4: session affinity table (sessionKey → provider/account binding). */
  sessionAffinity: SessionAffinityEntry[];
  meta: { createdAt: string; updatedAt: string };
}

/** v0.4: saved multi-model group-chat preset. */
export interface ModelPreset {
  id: string;
  name: string;
  mode: ModeId;
  targets: ChatTarget[];
  host?: ChatTarget;
  draft?: ChatTarget;
  reviewers?: ChatTarget[];
  reviser?: ChatTarget;
  systemPrompt: string;
  thinking: ThinkingLevel;
  thinkingExtraJson?: string;
  knowledgeCollectionIds: string[];
  mcpToolIds: string[];
  temperature?: number;
  maxTokens?: number | null;
  createdAt: string;
  updatedAt: string;
}

/** v0.4: per-conversation settings (MCP tool toggles live here — per chat, not global). */
export interface Conversation {
  id: string;
  name: string;
  mcpToolIds: string[];
  knowledgeCollectionIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** v0.4: one live routing record (strategy, chosen endpoint/account, latency, failover). */
export interface RoutingLogEntry {
  id: string;
  ts: string;
  source: 'chat' | 'mcp' | 'gateway' | 'schedule' | 'image' | 'video';
  requestId?: string;
  sessionKey?: string | null;
  strategy: AutoSwitchStrategy;
  requestedProviderId?: string | null;
  selectedProviderId?: string | null;
  selectedProviderName?: string | null;
  selectedModel?: string | null;
  selectedAccountId?: string | null;
  selectedAccountName?: string | null;
  sticky?: boolean;
  failoverOccurred: boolean;
  failoverReason?: string | null;
  attempts: Array<{ id: string; name: string; ok: boolean; status?: number | null; error?: string }>;
  retries: number;
  ms: number;
  ok: boolean;
  error?: string | null;
  via?: 'cloud' | 'local-studio';
  sideThreadId?: string | null;
}

/** v0.4: recorded quota sample used for drain-rate / depletion forecast. */
export interface QuotaSnapshot {
  id: string;
  ts: string;
  accountId: string;
  window: QuotaWindowKind | 'total';
  remaining: number | null;
  total: number | null;
  resetAt: string | null;
}

/** v0.4: isolated side-thread created for each MCP / gateway call (never mixed into main chats). */
export interface SideThread {
  id: string;
  kind: 'mcp' | 'gateway';
  title: string;
  toolName?: string;
  conversationId?: string | null;
  createdAt: string;
  finishedAt?: string | null;
  ok: boolean;
  summary: string;
  selectedAccountId?: string | null;
  selectedAccountName?: string | null;
  strategy?: AutoSwitchStrategy | null;
  failoverOccurred?: boolean;
  failoverReason?: string | null;
  ms?: number;
  requestIds?: string[];
}

export interface KnowledgeCollection {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface KnowledgeDoc {
  id: string;
  collectionId: string;
  name: string;
  source: string;
  content: string;
  chars: number;
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  index: number;
  docId: string;
  docName: string;
  collectionId: string;
  collectionName: string;
  score: number;
  snippet: string;
}

export interface SessionAffinityEntry {
  key: string;
  providerId: string;
  ts: string;
}

export interface QuotaState {
  state: 'unknown' | 'ok' | 'low' | 'empty' | 'due';
  percent: number | null;
  remaining: number | null;
  total: number | null;
  unit: string;
  resetAt: string | null;
  msToReset: number | null;
  usable: boolean;
  cooldownActive: boolean;
}

export interface QuotaAccountView {
  accountId: string;
  name: string;
  platformId: string;
  platformName: string;
  group: string;
  tags: string[];
  priority: boolean;
  disabled: boolean;
  quota: QuotaState;
}

export interface PlatformQuotaSummary {
  platformId: string;
  platformName: string;
  platformNameEn: string;
  color: string;
  accountCount: number;
  usableCount: number;
  lowCount: number;
  emptyCount: number;
  dueCount: number;
  unknownCount: number;
  totalRemaining: number | null;
  totalCapacity: number | null;
  percent: number | null;
  unit: string;
  nextResetAt: string | null;
  nextResetMs: number | null;
  accounts: QuotaAccountView[];
}

/** Pluggable read-only quota refresh adapter (v0.1 ships `manual`; future native probes implement this). */
export interface QuotaAdapter {
  id: string;
  label: string;
  labelEn: string;
  /** 'manual' = user-entered, 'probe' = auto via local/API probe, 'api' = provider balance API */
  kind: 'manual' | 'probe' | 'api';
  supported: boolean;
  platformIds: string[];
  description: string;
  descriptionEn: string;
  refresh?: (
    account: Account,
    ctx: { fetchImpl: typeof fetch; signal?: AbortSignal },
  ) => Promise<Pick<Account, 'quotaRemaining' | 'quotaTotal' | 'quotaResetAt'> | null>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface ChatTarget {
  providerId: string;
  model?: string;
}

export interface OrchestrationRequest {
  requestId: string;
  mode: ModeId;
  prompt: string;
  systemPrompt?: string;
  /** v0.3: optional images / text documents passed as multimodal user content. */
  attachments?: ChatAttachment[];
  temperature?: number;
  maxTokens?: number;
  /** v0.4: unified thinking depth control (off / low / medium / high / auto). */
  thinking?: ThinkingLevel;
  /** v0.4: pass-through extra body params (JSON object string) for custom endpoints. */
  thinkingExtraJson?: string;
  /** v0.4: conversation id (per-conversation MCP tool toggles + knowledge bindings live here). */
  conversationId?: string;
  /** v0.4: MCP tools enabled for this conversation (validated on host). */
  mcpToolIds?: string[];
  /** v0.4: knowledge collections bound to this request. */
  knowledgeCollectionIds?: string[];
  /** v0.4: session key for Session Affinity (defaults to conversationId / requestId). */
  sessionKey?: string;
  /** broadcast / discussion: all participants; relay: ordered chain; review: unused */
  targets: ChatTarget[];
  /** discussion: host summarizer */
  host?: ChatTarget;
  /** review: draft, reviewers, reviser (reviser defaults to draft) */
  draft?: ChatTarget;
  reviewers?: ChatTarget[];
  reviser?: ChatTarget;
}

export interface ChatResult {
  stage: string;
  participant: string;
  providerId: string;
  providerName: string;
  model: string;
  label: string;
  text: string;
  ms: number;
  chars: number;
  usage?: TokenUsage;
  error?: string;
  switchedFrom?: string;
  /** v0.4: streaming metrics + reasoning trace + PII shield summary + route info. */
  reasoningText?: string;
  ttftMs?: number | null;
  tps?: number | null;
  tpsSource?: 'usage' | 'char_estimate' | 'unavailable';
  charsPerSec?: number | null;
  pii?: { total: number; counts: Record<string, number> };
  route?: {
    strategy: AutoSwitchStrategy;
    selectedProviderId: string;
    selectedProviderName: string;
    failoverOccurred: boolean;
    failoverReason?: string | null;
    sticky?: boolean;
    attempts?: number;
    retries?: number;
  };
}

export type OrchestrationEvent =
  | { requestId: string; type: 'stage'; stage: string; title: string }
  | {
      requestId: string;
      type: 'start';
      stage: string;
      participant: string;
      label: string;
      providerId: string;
      providerName: string;
      model: string;
    }
  | { requestId: string; type: 'delta'; stage: string; participant: string; text: string }
  | { requestId: string; type: 'reasoning'; stage: string; participant: string; text: string }
  | { requestId: string; type: 'switch'; stage: string; participant: string; from: string; to: string; reason: string }
  | { requestId: string; type: 'citations'; citations: Citation[] }
  | { requestId: string; type: 'done'; result: ChatResult }
  | { requestId: string; type: 'error'; stage: string; participant: string; label: string; message: string }
  | { requestId: string; type: 'complete'; results: ChatResult[]; aborted?: boolean };

export interface ImageGenerateRequest {
  channelId: string;
  prompt: string;
  negativePrompt?: string;
  width: number;
  height: number;
  model?: string;
  count?: number;
  seed?: number | null;
}

export interface ImageResultItem {
  mime: string;
  base64?: string;
  url?: string;
  revisedPrompt?: string;
}

export interface ImageGenerateResult {
  id: string;
  channelId: string;
  channelName: string;
  prompt: string;
  width: number;
  height: number;
  images: ImageResultItem[];
  ms: number;
  error?: string;
  createdAt: string;
  /** Name of the original channel if auto-switch moved to a backup channel. */
  switchedFrom?: string;
  /** Local file paths where generated images were saved. */
  savedPaths?: string[];
  /** v0.4: which backend produced the images. */
  via?: 'cloud' | 'local-studio';
  /** v0.4: bridge job id when the local studio fallback produced the result. */
  bridgeJobId?: string;
  /** v0.4: extra honest note shown to the user (e.g. fallback explanation). */
  note?: string;
}
