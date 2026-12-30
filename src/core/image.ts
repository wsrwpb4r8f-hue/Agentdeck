import type { ImageChannel, ImageGenerateRequest, ImageGenerateResult, ImageResultItem } from './types';
import { nowIso, shortId } from './util';

export class ImageGenError extends Error {
  status?: number;
  code?: string;
  body?: string;
  constructor(message: string, info: { status?: number; code?: string; body?: string } = {}) {
    super(message);
    this.name = 'ImageGenError';
    this.status = info.status;
    this.code = info.code;
    this.body = info.body;
  }
}

export function buildPollinationsUrl(channel: Pick<ImageChannel, 'baseUrl' | 'model'>, req: Pick<ImageGenerateRequest, 'prompt' | 'negativePrompt' | 'width' | 'height' | 'seed' | 'model'>): string {
  const base = (channel.baseUrl || 'https://image.pollinations.ai').trim().replace(/\/+$/, '');
  const params = new URLSearchParams();
  params.set('width', String(Math.round(req.width)));
  params.set('height', String(Math.round(req.height)));
  params.set('model', (req.model || channel.model || 'flux').trim() || 'flux');
  params.set('nologo', 'true');
  if (req.seed !== null && req.seed !== undefined && Number.isFinite(req.seed)) params.set('seed', String(Math.round(req.seed)));
  if (req.negativePrompt && req.negativePrompt.trim()) params.set('negative_prompt', req.negativePrompt.trim());
  return `${base}/prompt/${encodeURIComponent(req.prompt)}?${params.toString()}`;
}

export function normalizeImagesEndpoint(baseUrl: string): string {
  let b = (baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) return '';
  if (b.endsWith('/images/generations')) return b;
  if (/\/v\d+[a-z0-9]*(\/openai)?$/i.test(b) || /\/openai$/i.test(b) || /\/api\/v\d+$/i.test(b)) return `${b}/images/generations`;
  return `${b}/v1/images/generations`;
}

function geminiRoot(baseUrl: string): string {
  return ((baseUrl || 'https://generativelanguage.googleapis.com/v1beta').trim().replace(/\/+$/, '') || 'https://generativelanguage.googleapis.com/v1beta');
}

export function aspectRatioFor(width: number, height: number): string {
  const r = width / Math.max(1, height);
  if (r > 1.6) return '16:9';
  if (r > 1.2) return '4:3';
  if (r < 0.625) return '9:16';
  if (r < 0.8) return '3:4';
  return '1:1';
}

async function errorFromResponse(res: Response): Promise<ImageGenError> {
  const bodyText = await res.text().catch(() => '');
  let message = '';
  let code: string | undefined;
  try {
    const j = JSON.parse(bodyText) as { error?: { message?: string; code?: string | number; status?: string }; message?: string };
    if (j?.error) {
      message = j.error.message || '';
      const c = j.error.code ?? j.error.status;
      if (c !== undefined) code = String(c);
    } else if (typeof j?.message === 'string') message = j.message;
  } catch {
    /* not JSON */
  }
  if (!message) message = bodyText.trim().slice(0, 300) || `HTTP ${res.status}`;
  return new ImageGenError(message, { status: res.status, code, body: bodyText.slice(0, 2000) });
}

function limitCount(n: number | undefined): number {
  if (typeof n !== 'number' || !Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(4, Math.round(n)));
}

/**
 * Generate images via an API channel. Throws ImageGenError on failure
 * (quota/429 errors carry `status` so the failover engine can switch channels).
 */
export async function generateImage(
  req: ImageGenerateRequest,
  channel: ImageChannel,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ImageGenerateResult> {
  const fetchImpl = opts.fetchImpl || fetch;
  const started = Date.now();
  const prompt = (req.prompt || '').trim();
  if (!prompt) throw new ImageGenError('请输入生图提示词（Prompt）', { code: 'BAD_INPUT' });
  const width = Math.max(64, Math.min(2048, Math.round(req.width || 1024)));
  const height = Math.max(64, Math.min(2048, Math.round(req.height || 1024)));
  const count = limitCount(req.count);
  const model = (req.model || channel.model || '').trim();

  let images: ImageResultItem[] = [];

  if (channel.kind === 'pollinations') {
    const url = buildPollinationsUrl(channel, { ...req, width, height, prompt });
    let res: Response;
    try {
      res = await fetchImpl(url, { signal: opts.signal, headers: { Accept: 'image/*' } });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      throw new ImageGenError(`网络请求失败：${(err as Error)?.message || String(err)}`, { code: 'NETWORK' });
    }
    if (!res.ok) throw await errorFromResponse(res);
    const ct = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
    if (!ct.startsWith('image/')) {
      const text = await res.text().catch(() => '');
      throw new ImageGenError(`免费生图接口返回了非图片内容：${text.slice(0, 160) || ct}`);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    images = [{ mime: ct, base64: bytes.toString('base64') }];
  } else if (channel.kind === 'openai-images') {
    const endpoint = normalizeImagesEndpoint(channel.baseUrl);
    if (!endpoint) throw new ImageGenError('未配置生图通道的 Base URL', { code: 'BAD_CONFIG' });
    if (!model) throw new ImageGenError('未配置生图模型名', { code: 'BAD_CONFIG' });
    if (!channel.apiKey.trim()) throw new ImageGenError('未配置生图通道的 API Key', { code: 'BAD_CONFIG' });
    const fullPrompt = req.negativePrompt?.trim() ? `${prompt}. Avoid: ${req.negativePrompt.trim()}` : prompt;
    const isDallE = /^dall-e/i.test(model);
    const makeBody = (withResponseFormat: boolean) => {
      const body: Record<string, unknown> = {
        model,
        prompt: fullPrompt,
        n: count,
        size: `${width}x${height}`,
      };
      if (withResponseFormat && isDallE) body.response_format = 'b64_json';
      return JSON.stringify(body);
    };
    let res: Response | null = null;
    let withFormat = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${channel.apiKey.trim()}` },
          body: makeBody(withFormat),
          signal: opts.signal,
        });
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') throw err;
        throw new ImageGenError(`网络请求失败：${(err as Error)?.message || String(err)}`, { code: 'NETWORK' });
      }
      if (res.ok) break;
      const errBody = await res.clone().text().catch(() => '');
      if (res.status === 400 && withFormat && /response_format/i.test(errBody)) {
        withFormat = false;
        continue;
      }
      throw await errorFromResponse(res);
    }
    if (!res) throw new ImageGenError('请求失败', { code: 'BAD_CONFIG' });
    const json = (await res.json()) as {
      data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
    };
    const items = json.data || [];
    if (items.length === 0) throw new ImageGenError('生图接口未返回任何图片');
    images = items.slice(0, count).map((it) => {
      const item: ImageResultItem = { mime: 'image/png' };
      if (it.b64_json) item.base64 = it.b64_json;
      if (it.url) item.url = it.url;
      if (it.revised_prompt) item.revisedPrompt = it.revised_prompt;
      return item;
    });
  } else if (channel.kind === 'gemini-imagen') {
    const root = geminiRoot(channel.baseUrl);
    const key = channel.apiKey.trim();
    if (!key) throw new ImageGenError('未配置 Gemini API Key', { code: 'BAD_CONFIG' });
    if (!model) throw new ImageGenError('未配置 Gemini 生图模型名', { code: 'BAD_CONFIG' });
    const isImagen = /^imagen/i.test(model);
    const promptWithNeg = req.negativePrompt?.trim() ? `${prompt}\n\nAvoid: ${req.negativePrompt.trim()}` : prompt;
    if (isImagen) {
      const endpoint = `${root}/models/${encodeURIComponent(model)}:predict?key=${encodeURIComponent(key)}`;
      let res: Response;
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instances: [{ prompt: promptWithNeg }],
            parameters: { sampleCount: count, aspectRatio: aspectRatioFor(width, height) },
          }),
          signal: opts.signal,
        });
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') throw err;
        throw new ImageGenError(`网络请求失败：${(err as Error)?.message || String(err)}`, { code: 'NETWORK' });
      }
      if (!res.ok) {
        const e = await errorFromResponse(res);
        // Some API versions expose Imagen under the root without /v1beta duplication; surface the message as-is.
        throw e;
      }
      const json = (await res.json()) as {
        predictions?: Array<{ bytesBase64Encoded?: string; mimeType?: string }>;
      };
      const preds = json.predictions || [];
      if (preds.length === 0) throw new ImageGenError('Gemini Imagen 未返回任何图片');
      images = preds.slice(0, count).map((p) => ({
        mime: p.mimeType || 'image/png',
        base64: p.bytesBase64Encoded || '',
      }));
    } else {
      const endpoint = `${root}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
      let res: Response;
      try {
        res = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: promptWithNeg }] }],
            generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
          }),
          signal: opts.signal,
        });
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') throw err;
        throw new ImageGenError(`网络请求失败：${(err as Error)?.message || String(err)}`, { code: 'NETWORK' });
      }
      if (!res.ok) throw await errorFromResponse(res);
      const json = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }> } }>;
      };
      const parts = json.candidates?.[0]?.content?.parts || [];
      for (const p of parts) {
        const inline = (p.inlineData || p.inline_data) as { mimeType?: string; mime_type?: string; data?: string } | undefined;
        let mime = 'image/png';
        if (inline) {
          if (inline.mimeType) mime = inline.mimeType;
          else if (inline.mime_type) mime = inline.mime_type;
        }
        const data = inline?.data;
        if (data) images.push({ mime, base64: data });
        if (p.text) images.push({ mime: 'text/plain', base64: Buffer.from(p.text, 'utf8').toString('base64'), revisedPrompt: p.text });
      }
      if (!images.some((i) => i.mime.startsWith('image/'))) throw new ImageGenError('Gemini 未返回图片（请确认模型支持图像输出）');
      images = images.filter((i) => i.mime.startsWith('image/'));
    }
  } else {
    throw new ImageGenError(`不支持的生图通道类型：${String((channel as ImageChannel).kind)}`);
  }

  return {
    id: `img_${shortId()}`,
    channelId: channel.id,
    channelName: channel.name,
    prompt,
    width,
    height,
    images: images.filter((i) => (i.base64 && i.base64.length > 0) || i.url),
    ms: Date.now() - started,
    createdAt: nowIso(),
  };
}
