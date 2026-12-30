import type { LocalStudioBridgeSettings } from './types';

/**
 * v0.4 bridge adapter for the local `lowvram-ai-studio v2.0.0` workbench (RTX 8GB local fallback).
 *
 * Contract (configuration-driven, disabled by default, loopback-only unless explicitly allowed):
 *   GET  /api/v2/bridge/health
 *   GET  /api/v2/bridge/capabilities
 *   POST /api/v2/bridge/images         → 202 { task_id, status, poll? }  (or immediate items)
 *   POST /api/v2/bridge/videos         → 202 { task_id, status }
 *   GET  /api/v2/bridge/jobs/{id}      → { task_id, status, items | data, error }
 *
 * All requests carry `Authorization: Bearer <token>`. The token is never echoed in errors.
 * When the workbench is not configured / not running we raise a clear Chinese error — never crash,
 * never fabricate images or videos.
 */

export type BridgeErrorCode =
  | 'DISABLED'
  | 'UNCONFIGURED'
  | 'INVALID_URL'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'HTTP'
  | 'BAD_RESPONSE'
  | 'JOB_FAILED'
  | 'JOB_PENDING'
  | 'BAD_JOB_ID';

export class LocalStudioBridgeError extends Error {
  code: BridgeErrorCode;
  status?: number;
  constructor(message: string, info: { code: BridgeErrorCode; status?: number }) {
    super(message);
    this.name = 'LocalStudioBridgeError';
    this.code = info.code;
    this.status = info.status;
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  const h = (hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

/** Validate the bridge base URL. Loopback-only unless allowNonLoopback is explicitly true. */
export function validateBridgeBaseUrl(baseUrl: string, allowNonLoopback = false): { ok: true; normalized: string } | { ok: false; error: string } {
  const raw = (baseUrl || '').trim();
  if (!raw) return { ok: false, error: '未配置本机工作台地址（默认 http://127.0.0.1:8765）' };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: '本机工作台地址不是合法 URL（示例：http://127.0.0.1:8765）' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: '本机工作台地址仅支持 http / https' };
  if (u.username || u.password) return { ok: false, error: '本机工作台地址不能包含账号密码' };
  if (!allowNonLoopback && !isLoopbackHostname(u.hostname)) {
    return { ok: false, error: '为安全起见，本机工作台桥接默认仅允许 127.0.0.1 / localhost（如需局域网地址请显式开启「允许非回环地址」）' };
  }
  const path = u.pathname.replace(/\/+$/, '');
  return { ok: true, normalized: `${u.protocol}//${u.host}${path}` };
}

export function bridgeConfigProblem(config: Partial<LocalStudioBridgeSettings>): string | null {
  const v = validateBridgeBaseUrl(config.baseUrl || '', config.allowNonLoopback === true);
  if (!v.ok) return v.error;
  if (config.enabled && !(config.token || '').trim()) return '已开启本机工作台兜底，但未填写 Bridge Token（请从 lowvram-ai-studio 的桥接设置卡复制）';
  return null;
}

const sleepDefault = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface RequestOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  body?: unknown;
  method?: 'GET' | 'POST';
}

async function bridgeRequest<T = unknown>(config: Partial<LocalStudioBridgeSettings>, path: string, opts: RequestOptions = {}): Promise<{ status: number; data: T; latencyMs: number }> {
  const v = validateBridgeBaseUrl(config.baseUrl || '', config.allowNonLoopback === true);
  if (!v.ok) throw new LocalStudioBridgeError(v.error, { code: 'INVALID_URL' });
  const fetchImpl = opts.fetchImpl || fetch;
  const timeoutMs = Math.max(1000, Math.min(120_000, opts.timeoutMs ?? config.timeoutMs ?? 15_000));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
  const onAbort = () => ctrl.abort();
  if (opts.signal) {
    if (opts.signal.aborted) ctrl.abort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });
  }
  const started = Date.now();
  const headers: Record<string, string> = { Accept: 'application/json' };
  const token = (config.token || '').trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetchImpl(`${v.normalized}${path}`, {
      method: opts.method || (opts.body !== undefined ? 'POST' : 'GET'),
      headers,
      ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
      signal: ctrl.signal,
    });
  } catch (err) {
    const e = err as { name?: string; message?: string };
    if (ctrl.signal.aborted) {
      throw new LocalStudioBridgeError(`连接本机工作台超时（${timeoutMs}ms）：${v.normalized}`, { code: 'TIMEOUT' });
    }
    throw new LocalStudioBridgeError(
      `无法连接本机工作台（${v.normalized}）：${e?.message || String(err)}。请确认 lowvram-ai-studio v2.0.0 已在本机启动，并在其设置中开启 AgentDeck 桥接。`,
      { code: 'NETWORK' },
    );
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
  }
  const latencyMs = Date.now() - started;
  const text = await res.text().catch(() => '');
  let data: unknown = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      if (!res.ok) {
        throw new LocalStudioBridgeError(`本机工作台返回错误：HTTP ${res.status}（${text.slice(0, 120)}）`, { code: 'HTTP', status: res.status });
      }
      throw new LocalStudioBridgeError(`本机工作台返回的不是 JSON：${text.slice(0, 120)}`, { code: 'BAD_RESPONSE', status: res.status });
    }
  }
  if (!res.ok) {
    const msg = extractBridgeError(data) || text.slice(0, 160) || `HTTP ${res.status}`;
    throw new LocalStudioBridgeError(`本机工作台请求失败（${path}）：HTTP ${res.status} ${msg}`, { code: 'HTTP', status: res.status });
  }
  return { status: res.status, data: (data ?? {}) as T, latencyMs };
}

function extractBridgeError(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const o = data as { error?: unknown; message?: unknown; detail?: unknown };
  if (typeof o.error === 'string' && o.error.trim()) return o.error.trim();
  if (o.error && typeof o.error === 'object') {
    const m = (o.error as { message?: unknown }).message;
    if (typeof m === 'string' && m.trim()) return m.trim();
  }
  if (typeof o.message === 'string' && o.message.trim()) return o.message.trim();
  if (typeof o.detail === 'string' && o.detail.trim()) return o.detail.trim();
  return null;
}

function requireEnabled(config: Partial<LocalStudioBridgeSettings>): void {
  if (config.enabled !== true) {
    throw new LocalStudioBridgeError('本机工作台兜底未开启（设置 → 本机工作台兜底）', { code: 'DISABLED' });
  }
}

export interface BridgeHealth {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  message: string;
  data: Record<string, unknown>;
}

export async function bridgeHealth(config: Partial<LocalStudioBridgeSettings>, opts: { fetchImpl?: typeof fetch; ignoreEnabled?: boolean } = {}): Promise<BridgeHealth> {
  if (!opts.ignoreEnabled) requireEnabled(config);
  try {
    const { status, data, latencyMs } = await bridgeRequest<Record<string, unknown>>(config, '/api/v2/bridge/health', { fetchImpl: opts.fetchImpl, timeoutMs: 8000 });
    const raw = data && typeof data === 'object' ? data : {};
    const state = String((raw as { status?: unknown }).status ?? '').toLowerCase();
    const explicitlyDown = (raw as { ok?: unknown }).ok === false || state === 'error' || state === 'unhealthy';
    return {
      ok: !explicitlyDown,
      status,
      latencyMs,
      message: explicitlyDown ? `本机工作台报告不健康：${extractBridgeError(raw) || state || 'unknown'}` : `本机工作台在线（${latencyMs}ms）`,
      data: raw,
    };
  } catch (err) {
    if (err instanceof LocalStudioBridgeError) {
      return { ok: false, status: err.status ?? null, latencyMs: 0, message: err.message, data: {} };
    }
    return { ok: false, status: null, latencyMs: 0, message: (err as Error)?.message || String(err), data: {} };
  }
}

export interface BridgeCapabilities {
  ok: boolean;
  capabilities: Record<string, unknown>;
  message: string;
}

export async function bridgeCapabilities(config: Partial<LocalStudioBridgeSettings>, opts: { fetchImpl?: typeof fetch; ignoreEnabled?: boolean } = {}): Promise<BridgeCapabilities> {
  if (!opts.ignoreEnabled) requireEnabled(config);
  try {
    const { data } = await bridgeRequest<Record<string, unknown>>(config, '/api/v2/bridge/capabilities', { fetchImpl: opts.fetchImpl, timeoutMs: 8000 });
    return { ok: true, capabilities: data && typeof data === 'object' ? data : {}, message: '已获取本机工作台能力列表' };
  } catch (err) {
    return { ok: false, capabilities: {}, message: (err as Error)?.message || String(err) };
  }
}

export interface BridgeImageItem {
  mime: string;
  base64?: string;
  url?: string;
}

export interface BridgeImageRequest {
  prompt: string;
  negative?: string;
  width?: number;
  height?: number;
  model?: string;
  seed?: number | null;
  count?: number;
}

export interface BridgeVideoRequest {
  prompt: string;
  model?: string;
  image?: string;
  reference_images?: string[];
  resolution?: string;
  frames?: number;
  steps?: number;
  seed?: number | null;
}

export type BridgeJobStatus = 'queued' | 'running' | 'done' | 'error' | 'unknown';

export function normalizeBridgeStatus(raw: unknown): BridgeJobStatus {
  const s = String(raw ?? '').toLowerCase().trim();
  if (['done', 'succeeded', 'success', 'completed', 'finished'].includes(s)) return 'done';
  if (['error', 'failed', 'failure', 'cancelled', 'canceled', 'rejected'].includes(s)) return 'error';
  if (['running', 'processing', 'in_progress', 'generating'].includes(s)) return 'running';
  if (['queued', 'pending', 'waiting', 'submitted'].includes(s)) return 'queued';
  return 'unknown';
}

function pickItems(obj: unknown): BridgeImageItem[] {
  if (!obj || typeof obj !== 'object') return [];
  const o = obj as Record<string, unknown>;
  const containers: unknown[] = [];
  if (Array.isArray(o.items)) containers.push(o.items);
  if (Array.isArray(o.data)) containers.push(o.data);
  if (Array.isArray(o.images)) containers.push(o.images);
  if (Array.isArray(o.results)) containers.push(o.results);
  if (o.result && typeof o.result === 'object') {
    const r = o.result as Record<string, unknown>;
    if (Array.isArray(r.items)) containers.push(r.items);
    if (Array.isArray(r.images)) containers.push(r.images);
    if (Array.isArray(r.data)) containers.push(r.data);
  }
  const out: BridgeImageItem[] = [];
  for (const list of containers) {
    for (const it of list as unknown[]) {
      if (typeof it === 'string') {
        if (/^https?:\/\//i.test(it)) out.push({ mime: 'image/png', url: it });
        else if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(it)) out.push({ mime: it.slice(5, it.indexOf(';')), base64: it.slice(it.indexOf(',') + 1) });
        continue;
      }
      if (!it || typeof it !== 'object') continue;
      const r = it as Record<string, unknown>;
      const b64Candidate = [r.b64_json, r.base64, r.image_b64, r.base64_data].find((v) => typeof v === 'string' && v.length > 0) as string | undefined;
      const dataUrl = typeof r.data_url === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(r.data_url) ? r.data_url : undefined;
      const url = [r.url, r.image_url, r.file_url].find((v) => typeof v === 'string' && /^https?:\/\//i.test(v)) as string | undefined;
      const mime = typeof r.mime === 'string' && r.mime.startsWith('image/') ? r.mime : typeof r.mime_type === 'string' ? String(r.mime_type) : 'image/png';
      if (dataUrl) out.push({ mime: dataUrl.slice(5, dataUrl.indexOf(';')), base64: dataUrl.slice(dataUrl.indexOf(',') + 1) });
      else if (b64Candidate) out.push({ mime, base64: b64Candidate });
      else if (url) out.push({ mime, url });
    }
    if (out.length > 0) break;
  }
  return out;
}

export function pickVideoUrl(obj: unknown): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as Record<string, unknown>;
  const candidates: unknown[] = [o.video_url, o.videoUrl, o.url, o.output];
  if (Array.isArray(o.data)) candidates.push(...o.data.map((d) => (d && typeof d === 'object' ? (d as Record<string, unknown>).url ?? (d as Record<string, unknown>).video_url : d)));
  if (Array.isArray(o.items)) candidates.push(...o.items.map((d) => (d && typeof d === 'object' ? (d as Record<string, unknown>).url ?? (d as Record<string, unknown>).video_url : d)));
  if (o.result && typeof o.result === 'object') {
    const r = o.result as Record<string, unknown>;
    candidates.push(r.video_url, r.videoUrl, r.url);
  }
  for (const c of candidates) {
    if (typeof c === 'string' && /^https?:\/\//i.test(c)) return c;
  }
  return null;
}

export interface BridgeJobResult {
  jobId: string;
  status: BridgeJobStatus;
  items: BridgeImageItem[];
  videoUrl: string | null;
  error: string | null;
  raw: Record<string, unknown>;
  polls: number;
}

function parseJob(jobId: string, data: unknown): BridgeJobResult {
  const raw = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
  const status = normalizeBridgeStatus(raw.status ?? raw.state);
  return {
    jobId,
    status,
    items: pickItems(raw),
    videoUrl: pickVideoUrl(raw),
    error: extractBridgeError(raw),
    raw,
    polls: 0,
  };
}

export function validateBridgeJobId(jobId: string): boolean {
  return /^[A-Za-z0-9_-]{1,80}$/.test(String(jobId || ''));
}

export async function getBridgeJob(config: Partial<LocalStudioBridgeSettings>, jobId: string, opts: { fetchImpl?: typeof fetch; ignoreEnabled?: boolean } = {}): Promise<BridgeJobResult> {
  if (!opts.ignoreEnabled) requireEnabled(config);
  if (!validateBridgeJobId(jobId)) throw new LocalStudioBridgeError('本机工作台任务 ID 无效（仅允许字母、数字、下划线、短横线）', { code: 'BAD_JOB_ID' });
  const { data } = await bridgeRequest<Record<string, unknown>>(config, `/api/v2/bridge/jobs/${encodeURIComponent(jobId)}`, { fetchImpl: opts.fetchImpl, timeoutMs: 8000 });
  return parseJob(jobId, data);
}

export interface WaitJobOptions {
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPolls?: number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  ignoreEnabled?: boolean;
}

export async function waitBridgeJob(config: Partial<LocalStudioBridgeSettings>, jobId: string, opts: WaitJobOptions = {}): Promise<BridgeJobResult> {
  const sleep = opts.sleep || sleepDefault;
  const pollInterval = Math.max(0, opts.pollIntervalMs ?? 1500);
  const maxPolls = Math.max(1, opts.maxPolls ?? 40);
  let polls = 0;
  let last: BridgeJobResult | null = null;
  for (let i = 0; i < maxPolls; i++) {
    if (opts.signal?.aborted) throw new LocalStudioBridgeError('已取消等待本机工作台任务', { code: 'TIMEOUT' });
    if (pollInterval > 0) await sleep(pollInterval);
    polls += 1;
    last = await getBridgeJob(config, jobId, { fetchImpl: opts.fetchImpl, ignoreEnabled: opts.ignoreEnabled });
    last.polls = polls;
    if (last.status === 'done' || last.status === 'error') return last;
  }
  return {
    ...(last || { jobId, status: 'unknown' as BridgeJobStatus, items: [], videoUrl: null, error: null, raw: {}, polls }),
    status: 'running',
    error: `本机工作台任务仍在处理中（已查询 ${polls} 次仍未完成，任务 ID：${jobId}）`,
    polls,
  };
}

function pickTaskId(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const o = data as Record<string, unknown>;
  for (const k of ['task_id', 'job_id', 'id', 'taskId', 'jobId']) {
    const v = o[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  const inner = o.data && typeof o.data === 'object' ? (o.data as Record<string, unknown>) : null;
  if (inner) {
    for (const k of ['task_id', 'job_id', 'id']) {
      const v = inner[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  return null;
}

export interface BridgeImageOutcome {
  jobId: string | null;
  status: BridgeJobStatus;
  items: BridgeImageItem[];
  error: string | null;
  raw: Record<string, unknown>;
}

/** Submit an image job to the local workbench and (if async) poll its job endpoint until done. */
export async function runBridgeImage(
  config: Partial<LocalStudioBridgeSettings>,
  req: BridgeImageRequest,
  opts: WaitJobOptions = {},
): Promise<BridgeImageOutcome> {
  requireEnabled(config);
  const prompt = (req.prompt || '').trim();
  if (!prompt) throw new LocalStudioBridgeError('本机工作台生图需要提示词（prompt）', { code: 'BAD_RESPONSE' });
  const body: Record<string, unknown> = { prompt };
  if (req.negative) body.negative = req.negative;
  if (typeof req.width === 'number') body.width = Math.round(req.width);
  if (typeof req.height === 'number') body.height = Math.round(req.height);
  if (req.model) body.model = req.model;
  if (req.seed !== null && req.seed !== undefined && Number.isFinite(req.seed)) body.seed = Math.round(req.seed);
  if (typeof req.count === 'number') body.count = Math.max(1, Math.min(4, Math.round(req.count)));
  const { data } = await bridgeRequest<Record<string, unknown>>(config, '/api/v2/bridge/images', { fetchImpl: opts.fetchImpl, body, timeoutMs: 30_000 });
  const raw = data && typeof data === 'object' ? data : {};
  let status = normalizeBridgeStatus((raw as { status?: unknown }).status);
  let items = pickItems(raw);
  const taskId = pickTaskId(raw);
  if (status === 'error') return { jobId: taskId, status, items, error: extractBridgeError(raw) || '本机工作台报告任务失败', raw };
  if (items.length > 0) return { jobId: taskId, status: 'done', items, error: null, raw };
  if (!taskId) {
    throw new LocalStudioBridgeError('本机工作台已响应，但未返回任务 ID 或图片结果（请确认 lowvram-ai-studio 桥接版本为 v2.0.0）', { code: 'BAD_RESPONSE' });
  }
  if (!validateBridgeJobId(taskId)) throw new LocalStudioBridgeError('本机工作台返回的任务 ID 无效', { code: 'BAD_JOB_ID' });
  const job = await waitBridgeJob(config, taskId, opts);
  if (job.status === 'done') {
    if (job.items.length === 0) {
      return { jobId: taskId, status: 'error', items: [], error: '本机工作台任务已完成，但未返回可识别的图片结果', raw: job.raw };
    }
    return { jobId: taskId, status: 'done', items: job.items, error: null, raw: job.raw };
  }
  return { jobId: taskId, status: job.status, items: job.items, error: job.error || (job.status === 'error' ? '本机工作台任务失败' : null), raw: job.raw };
}

/** Submit a video job to the local workbench and poll its job endpoint until done. */
export async function runBridgeVideo(
  config: Partial<LocalStudioBridgeSettings>,
  req: BridgeVideoRequest,
  opts: WaitJobOptions = {},
): Promise<BridgeJobResult> {
  requireEnabled(config);
  const prompt = (req.prompt || '').trim();
  if (!prompt) throw new LocalStudioBridgeError('本机工作台生视频需要提示词（prompt）', { code: 'BAD_RESPONSE' });
  const body: Record<string, unknown> = { prompt };
  if (req.model) body.model = req.model;
  if (req.image) body.image = req.image;
  if (Array.isArray(req.reference_images) && req.reference_images.length > 0) body.reference_images = req.reference_images.slice(0, 4);
  if (req.resolution) body.resolution = req.resolution;
  if (typeof req.frames === 'number') body.frames = Math.round(req.frames);
  if (typeof req.steps === 'number') body.steps = Math.round(req.steps);
  if (req.seed !== null && req.seed !== undefined && Number.isFinite(req.seed)) body.seed = Math.round(req.seed);
  const { data } = await bridgeRequest<Record<string, unknown>>(config, '/api/v2/bridge/videos', { fetchImpl: opts.fetchImpl, body, timeoutMs: 30_000 });
  const raw = data && typeof data === 'object' ? data : {};
  const status = normalizeBridgeStatus((raw as { status?: unknown }).status);
  const taskId = pickTaskId(raw);
  if (status === 'error') return { jobId: taskId || '', status, items: [], videoUrl: null, error: extractBridgeError(raw) || '本机工作台报告任务失败', raw, polls: 0 };
  const directUrl = pickVideoUrl(raw);
  if (directUrl) return { jobId: taskId || '', status: 'done', items: [], videoUrl: directUrl, error: null, raw, polls: 0 };
  if (!taskId) throw new LocalStudioBridgeError('本机工作台已响应，但未返回视频任务 ID', { code: 'BAD_RESPONSE' });
  if (!validateBridgeJobId(taskId)) throw new LocalStudioBridgeError('本机工作台返回的任务 ID 无效', { code: 'BAD_JOB_ID' });
  const job = await waitBridgeJob(config, taskId, opts);
  if (job.status === 'done' && !job.videoUrl) {
    return { ...job, status: 'error', error: '本机工作台任务已完成，但未返回可识别的视频链接' };
  }
  return job;
}

/** Short Chinese message for a bridge failure (used to append honest hints to cloud-failure results). */
export function bridgeFailureHint(err: unknown): string {
  if (err instanceof LocalStudioBridgeError) return err.message;
  return (err as Error)?.message || String(err);
}
