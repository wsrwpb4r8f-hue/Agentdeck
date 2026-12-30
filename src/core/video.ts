import type { VideoChannel, VideoGenerationResult } from './types';
import { extractJsonPath } from './quota-probe';

/**
 * Pluggable video generation adapters (v0.3) — OpenAI-compatible / custom REST presets.
 * Honest behavior: no API key or no base URL → `unconfigured` with a clear message, never fake output.
 * Third-party presets (Kling / Jimeng / Runway) expose editable REST paths; vendor signing schemes may require
 * custom adapter fields — unverified against live vendor APIs in this sandbox.
 */

export interface VideoProviderPreset {
  id: string;
  name: string;
  nameEn: string;
  baseUrl: string;
  submitPath: string;
  statusPath: string;
  taskIdPath: string;
  videoUrlPath: string;
  model: string;
  requiresKey: boolean;
  hint: string;
  hintEn: string;
}

export const VIDEO_PROVIDER_PRESETS: VideoProviderPreset[] = [
  {
    id: 'custom-rest',
    name: '自定义 REST 视频接口',
    nameEn: 'Custom REST video endpoint',
    baseUrl: 'https://your-video-gateway.example.com/v1',
    submitPath: '/video/generations',
    statusPath: '/video/generations/{taskId}',
    taskIdPath: 'task_id',
    videoUrlPath: 'data[0].url',
    model: '',
    requiresKey: false,
    hint: '任何支持 POST JSON 的视频网关；可自定义提交/查询路径与 JSON 字段路径',
    hintEn: 'Any gateway accepting POST JSON; submit/status paths and JSON field paths are editable',
  },
  {
    id: 'openai-video',
    name: 'OpenAI 兼容视频网关',
    nameEn: 'OpenAI-compatible video gateway',
    baseUrl: 'https://api.openai.com/v1',
    submitPath: '/video/generations',
    statusPath: '/video/generations/{taskId}',
    taskIdPath: 'task_id',
    videoUrlPath: 'data[0].url',
    model: '',
    requiresKey: true,
    hint: '按 OpenAI 风格返回 data[0].url 或 task_id 的兼容网关（以实际网关文档为准）',
    hintEn: 'Gateway returning OpenAI-style data[0].url or task_id (follow your gateway docs)',
  },
  {
    id: 'kling',
    name: '可灵 Kling（预设路径）',
    nameEn: 'Kling (preset paths)',
    baseUrl: 'https://api.klingai.com',
    submitPath: '/v1/videos/text2video',
    statusPath: '/v1/videos/text2video/{taskId}',
    taskIdPath: 'data.task_id',
    videoUrlPath: 'data.task_result.videos[0].url',
    model: 'kling-v1',
    requiresKey: true,
    hint: '可灵官方使用 AK/SK 签发 JWT，非简单 Bearer；本预设仅提供默认路径，若鉴权/字段不同会返回明确错误，不会伪造视频',
    hintEn: 'Kling uses AK/SK JWT signing, not plain Bearer. Preset paths only; mismatches return a clear error — no fake video',
  },
  {
    id: 'jimeng',
    name: '即梦 Jimeng（预设路径）',
    nameEn: 'Jimeng (preset paths)',
    baseUrl: 'https://visual.volcengineapi.com',
    submitPath: '/api/v1/video/generation',
    statusPath: '/api/v1/video/generation/{taskId}',
    taskIdPath: 'data.task_id',
    videoUrlPath: 'data.video_url',
    model: '',
    requiresKey: true,
    hint: '火山引擎即梦需要官方签名（AK/SK）；本预设提供可编辑路径，未通过真实接口验证，失败时不会伪造结果',
    hintEn: 'Volcengine Jimeng requires vendor signing (AK/SK); preset paths are editable and unverified — failures never fake results',
  },
  {
    id: 'runway',
    name: 'Runway（预设路径）',
    nameEn: 'Runway (preset paths)',
    baseUrl: 'https://api.dev.runwayml.com',
    submitPath: '/v1/image_to_video',
    statusPath: '/v1/tasks/{taskId}',
    taskIdPath: 'id',
    videoUrlPath: 'output[0]',
    model: 'gen3a_turbo',
    requiresKey: true,
    hint: 'Runway API 版本头/字段可能调整；本预设可编辑，未配置 Key 时不会发出请求或伪造视频',
    hintEn: 'Runway API headers/fields may change; preset is editable and never sends without a key or fakes output',
  },
];

export function getVideoPreset(id: string | undefined): VideoProviderPreset | undefined {
  return VIDEO_PROVIDER_PRESETS.find((p) => p.id === id);
}

export function createVideoChannelFromPreset(presetId: string, opts: { baseUrl?: string; apiKey?: string; model?: string; name?: string; makeId: () => string; now?: Date }): VideoChannel {
  const preset = getVideoPreset(presetId) || (VIDEO_PROVIDER_PRESETS[0] as VideoProviderPreset);
  const ts = (opts.now || new Date()).toISOString();
  return {
    id: opts.makeId(),
    name: opts.name?.trim() || preset.name,
    presetId: preset.id,
    baseUrl: (opts.baseUrl ?? preset.baseUrl).trim(),
    apiKey: (opts.apiKey ?? '').trim(),
    model: (opts.model ?? preset.model).trim(),
    submitPath: preset.submitPath,
    statusPath: preset.statusPath,
    taskIdPath: preset.taskIdPath,
    videoUrlPath: preset.videoUrlPath,
    disabled: false,
    createdAt: ts,
    updatedAt: ts,
  };
}

function joinUrl(baseUrl: string, path: string): string {
  const b = (baseUrl || '').replace(/\/+$/, '');
  const p = (path || '').trim();
  if (/^https?:\/\//i.test(p)) return p;
  return `${b}${p.startsWith('/') ? '' : '/'}${p}`;
}

function pickUrl(json: unknown, path: string | undefined): string | null {
  const candidates = [path, 'data[0].url', 'video_url', 'videoUrl', 'url', 'output[0]', 'data.video_url'].filter((x): x is string => !!x && x.trim().length > 0);
  for (const c of candidates) {
    const v = extractJsonPath(json, c);
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) return v;
  }
  return null;
}

function pickTaskId(json: unknown, path: string | undefined): string | null {
  const candidates = [path, 'task_id', 'id', 'data.task_id', 'data.id'].filter((x): x is string => !!x && x.trim().length > 0);
  for (const c of candidates) {
    const v = extractJsonPath(json, c);
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

function pickStatus(json: unknown): string | null {
  for (const c of ['status', 'state', 'data.status', 'data.state']) {
    const v = extractJsonPath(json, c);
    if (typeof v === 'string' && v.trim()) return v.trim().toLowerCase();
  }
  return null;
}

const FAILED_STATUS = /^(failed|error|cancelled|canceled|rejected)$/i;

export interface VideoRequest {
  prompt: string;
  referenceImages?: string[];
}

export interface VideoCallOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  pollIntervalMs?: number;
  maxPolls?: number;
  timeoutMs?: number;
}

export const MAX_REFERENCE_IMAGES = 4;

function validateReferenceImages(imgs: string[] | undefined): string | null {
  const list = imgs || [];
  if (list.length > MAX_REFERENCE_IMAGES) return `最多 ${MAX_REFERENCE_IMAGES} 张参考图`;
  for (const img of list) {
    if (!/^data:image\/[a-z0-9.+-]+;base64,/i.test(img) && !/^https?:\/\//i.test(img)) return '参考图必须是图片 data URL 或 http(s) URL';
  }
  return null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Call the configured video channel. Never fabricates video output: when no key/base URL is configured it
 * returns status `unconfigured`; errors are reported verbatim.
 */
export async function generateVideo(channel: VideoChannel, req: VideoRequest, opts: VideoCallOptions = {}): Promise<VideoGenerationResult> {
  const started = Date.now();
  const fetchImpl = opts.fetchImpl || fetch;
  const preset = getVideoPreset(channel.presetId);
  const base = (channel.baseUrl || '').trim();
  const prompt = (req.prompt || '').trim();
  if (channel.disabled) return { ok: false, status: 'error', message: '该视频通道已停用', error: 'disabled', ms: 0 };
  if (!prompt) return { ok: false, status: 'error', message: '请输入视频提示词', error: 'empty prompt', ms: 0 };
  if (!/^https?:\/\//i.test(base)) {
    return { ok: false, status: 'unconfigured', message: '未配置视频接口 Base URL：不会生成或伪造视频', error: 'no baseUrl', ms: 0 };
  }
  const requiresKey = preset ? preset.requiresKey : true;
  if (requiresKey && !(channel.apiKey || '').trim()) {
    return { ok: false, status: 'unconfigured', message: '未配置 API Key：不会生成或伪造视频（请先在视频通道中填写密钥）', error: 'no api key', ms: 0 };
  }
  const refErr = validateReferenceImages(req.referenceImages);
  if (refErr) return { ok: false, status: 'error', message: refErr, error: refErr, ms: 0 };

  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (channel.apiKey?.trim()) headers.Authorization = `Bearer ${channel.apiKey.trim()}`;

  const submitUrl = joinUrl(base, channel.submitPath || '/video/generations');
  const body: Record<string, unknown> = { prompt };
  if (channel.model?.trim()) body.model = channel.model.trim();
  const refs = req.referenceImages || [];
  if (refs.length > 0) {
    body.image = refs[0];
    body.reference_images = refs;
  }
  const timeoutMs = opts.timeoutMs ?? 30000;
  const timeoutSignal = () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeoutMs);
    if (opts.signal) opts.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    return { signal: ctrl.signal, clear: () => clearTimeout(timer) };
  };

  try {
    const t = timeoutSignal();
    let res: Response;
    try {
      res = await fetchImpl(submitUrl, { method: 'POST', headers, body: JSON.stringify(body), signal: t.signal });
    } finally {
      t.clear();
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      const msg = `视频接口请求失败：HTTP ${res.status}${text ? ` ${text.slice(0, 160)}` : ''}`;
      return { ok: false, status: 'error', message: msg, error: `HTTP ${res.status}`, ms: Date.now() - started };
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, status: 'error', message: '视频接口返回的不是 JSON', error: 'invalid json', ms: Date.now() - started };
    }
    const directUrl = pickUrl(json, channel.videoUrlPath);
    if (directUrl) {
      return { ok: true, status: 'done', videoUrl: directUrl, message: '视频已生成（异步/同步任务已完成）', ms: Date.now() - started };
    }
    const taskId = pickTaskId(json, channel.taskIdPath);
    if (!taskId) {
      return { ok: false, status: 'error', message: '视频接口响应中未找到视频 URL 或任务 ID（请检查字段路径配置）', error: 'no url/taskId', ms: Date.now() - started };
    }
    if (!channel.statusPath?.trim()) {
      return { ok: false, status: 'pending', taskId, message: `任务已提交（ID: ${taskId}），但未配置状态查询路径，无法自动获取视频链接`, ms: Date.now() - started };
    }
    const pollInterval = opts.pollIntervalMs ?? 1500;
    const maxPolls = Math.max(1, opts.maxPolls ?? 10);
    const statusUrl = joinUrl(base, channel.statusPath.replace('{taskId}', encodeURIComponent(taskId)));
    for (let i = 0; i < maxPolls; i++) {
      await sleep(pollInterval);
      const t2 = timeoutSignal();
      let sres: Response;
      try {
        sres = await fetchImpl(statusUrl, { method: 'GET', headers, signal: t2.signal });
      } finally {
        t2.clear();
      }
      if (!sres.ok) {
        return { ok: false, status: 'error', taskId, message: `查询视频任务失败：HTTP ${sres.status}`, error: `HTTP ${sres.status}`, ms: Date.now() - started };
      }
      let sjson: unknown;
      try {
        sjson = await sres.json();
      } catch {
        return { ok: false, status: 'error', taskId, message: '视频任务查询响应不是 JSON', error: 'invalid json', ms: Date.now() - started };
      }
      const status = pickStatus(sjson);
      if (status && FAILED_STATUS.test(status)) {
        return { ok: false, status: 'error', taskId, message: `视频任务失败（状态：${status}）`, error: status, ms: Date.now() - started };
      }
      const url = pickUrl(sjson, channel.videoUrlPath);
      if (url) return { ok: true, status: 'done', videoUrl: url, taskId, message: '视频已生成', ms: Date.now() - started };
    }
    return { ok: false, status: 'pending', taskId, message: `任务仍在处理中（ID: ${taskId}），已查询 ${maxPolls} 次仍未完成`, ms: Date.now() - started };
  } catch (err) {
    const e = err as { name?: string; message?: string };
    const msg = e?.name === 'AbortError' || /timeout/i.test(e?.message || '') ? `视频接口请求超时（${timeoutMs}ms）` : `视频接口请求失败：${e?.message || String(err)}`;
    return { ok: false, status: 'error', message: msg, error: e?.message || String(err), ms: Date.now() - started };
  }
}
