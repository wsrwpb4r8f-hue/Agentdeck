import type { ChatMessage, TokenUsage } from './types';
import { readChatStream } from './sse';

export class LLMError extends Error {
  status?: number;
  code?: string;
  body?: string;
  constructor(message: string, info: { status?: number; code?: string; body?: string } = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = info.status;
    this.code = info.code;
    this.body = info.body;
  }
}

/** Normalize a user-entered base URL to the OpenAI-compatible API root (without trailing slash). */
export function normalizeBaseUrl(baseUrl: string): string {
  let url = (baseUrl || '').trim();
  while (url.endsWith('/')) url = url.slice(0, -1);
  if (url.endsWith('/chat/completions')) url = url.slice(0, -'/chat/completions'.length);
  if (url.endsWith('/models')) url = url.slice(0, -'/models'.length);
  while (url.endsWith('/')) url = url.slice(0, -1);
  return url;
}

const VERSIONED_ROOT = /\/v\d+[a-z0-9]*(\/openai)?$/i;
const API_VERSIONED_ROOT = /\/api\/v\d+$/i;

/** Build the chat completions endpoint from a base URL. */
export function buildChatEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  if (base.endsWith('/chat/completions')) return base;
  if (VERSIONED_ROOT.test(base) || API_VERSIONED_ROOT.test(base) || /\/openai$/i.test(base)) {
    return `${base}/chat/completions`;
  }
  return `${base}/v1/chat/completions`;
}

export function buildModelsEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  if (base.endsWith('/models')) return base;
  if (VERSIONED_ROOT.test(base) || API_VERSIONED_ROOT.test(base) || /\/openai$/i.test(base)) {
    return `${base}/models`;
  }
  return `${base}/v1/models`;
}

function authHeaders(apiKey: string | undefined, extra: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (apiKey && apiKey.trim()) headers.Authorization = `Bearer ${apiKey.trim()}`;
  return headers;
}

function extractErrorMessage(status: number, bodyText: string): { message: string; code?: string } {
  let message = '';
  let code: string | undefined;
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { message?: string; code?: string | number; type?: string };
      message?: string;
    };
    if (parsed?.error) {
      message = parsed.error.message || '';
      const c = parsed.error.code ?? parsed.error.type;
      if (c !== undefined) code = String(c);
    } else if (typeof parsed?.message === 'string') {
      message = parsed.message;
    }
  } catch {
    /* not JSON */
  }
  if (!message) message = bodyText.trim().slice(0, 300) || `HTTP ${status}`;
  return { message, code };
}

export interface StreamChatOptions {
  baseUrl: string;
  apiKey?: string;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number | null;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** v0.4: extra body parameters merged into the request (thinking control / custom pass-through). */
  extraBody?: Record<string, unknown>;
}

export interface ChatCallResult {
  text: string;
  usage?: TokenUsage;
  ms: number;
  finishReason?: string;
  /** v0.4: reasoning/thinking trace returned separately by reasoning models. */
  reasoningText?: string;
  /** v0.4: time to first token in ms (null when the response was not streamed → not measurable). */
  ttftMs: number | null;
  /** v0.4: output tokens per second (from real streaming timing + returned completion_tokens; null when unavailable). */
  tps: number | null;
  tpsSource: 'usage' | 'char_estimate' | 'unavailable';
  /** v0.4: characters per second over the generation phase (when no usage is returned we show this instead). */
  charsPerSec: number | null;
}

const RESERVED_BODY_KEYS = new Set(['model', 'messages', 'stream', 'stream_options']);

function safeExtraBody(extra: Record<string, unknown> | undefined): Record<string, unknown> | null {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null;
  let hasAny = false;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(extra)) {
    if (RESERVED_BODY_KEYS.has(k) || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    out[k] = extra[k];
    hasAny = true;
  }
  return hasAny ? out : null;
}

/** Stream an OpenAI-compatible chat completion, forwarding incremental text deltas. */
export async function streamChat(opts: StreamChatOptions & { onDelta?: (delta: string) => void; onReasoning?: (delta: string) => void }): Promise<ChatCallResult> {
  const fetchImpl = opts.fetchImpl || fetch;
  const endpoint = buildChatEndpoint(opts.baseUrl);
  if (!endpoint) throw new LLMError('未配置 API Base URL', { code: 'BAD_CONFIG' });
  if (!opts.model || !opts.model.trim()) throw new LLMError('未配置模型名（Model）', { code: 'BAD_CONFIG' });
  const started = Date.now();
  const rawOnDelta = opts.onDelta || (() => undefined);
  const rawOnReasoning = opts.onReasoning;
  let firstTokenAt: number | null = null;
  const onDelta = (delta: string) => {
    if (firstTokenAt === null) firstTokenAt = Date.now();
    rawOnDelta(delta);
  };
  const onReasoning = rawOnReasoning
    ? (delta: string) => {
        if (firstTokenAt === null) firstTokenAt = Date.now();
        rawOnReasoning(delta);
      }
    : undefined;
  const extra = safeExtraBody(opts.extraBody);

  const makeBody = (includeUsage: boolean) => {
    const body: Record<string, unknown> = {
      ...(extra || {}),
      model: opts.model.trim(),
      messages: opts.messages,
      stream: true,
    };
    if (includeUsage) body.stream_options = { include_usage: true };
    if (typeof opts.temperature === 'number' && Number.isFinite(opts.temperature)) body.temperature = opts.temperature;
    if (typeof opts.maxTokens === 'number' && opts.maxTokens > 0) body.max_tokens = opts.maxTokens;
    return JSON.stringify(body);
  };

  let includeUsage = true;
  for (let attempt = 0; attempt < 2; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(endpoint, {
        method: 'POST',
        headers: authHeaders(opts.apiKey, { 'Content-Type': 'application/json', Accept: 'text/event-stream' }),
        body: makeBody(includeUsage),
        signal: opts.signal,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') throw err;
      throw new LLMError(`网络请求失败：${(err as Error)?.message || String(err)}`, { code: 'NETWORK' });
    }

    if (!res.ok) {
      const bodyText = await res.text().catch(() => '');
      const { message, code } = extractErrorMessage(res.status, bodyText);
      // Some gateways reject the OpenAI `stream_options` field with 400 → retry once without it.
      if (res.status === 400 && includeUsage && /stream_options/i.test(bodyText)) {
        includeUsage = false;
        continue;
      }
      throw new LLMError(message, { status: res.status, code, body: bodyText.slice(0, 2000) });
    }

    const out = await readChatStream(res, onDelta, onReasoning);
    const ended = Date.now();
    const streamed = out.streamed !== false;
    const ttftMs = streamed && firstTokenAt !== null ? Math.max(0, firstTokenAt - started) : null;
    const genMs = firstTokenAt !== null ? Math.max(1, ended - firstTokenAt) : Math.max(1, ended - started);
    const chars = Array.from(out.text || '').length;
    const charsPerSec = chars > 0 ? Math.round((chars / (genMs / 1000)) * 10) / 10 : null;
    const completionTokens = typeof out.usage?.completionTokens === 'number' && out.usage.completionTokens > 0 ? out.usage.completionTokens : null;
    let tps: number | null = null;
    let tpsSource: ChatCallResult['tpsSource'] = 'unavailable';
    if (streamed && completionTokens !== null) {
      tps = Math.round((completionTokens / (genMs / 1000)) * 10) / 10;
      tpsSource = 'usage';
    } else if (streamed && chars > 0) {
      tpsSource = 'char_estimate';
    }
    return {
      text: out.text,
      usage: out.usage,
      reasoningText: out.reasoningText,
      finishReason: out.finishReason,
      ms: ended - started,
      ttftMs,
      tps,
      tpsSource,
      charsPerSec,
    };
  }
  throw new LLMError('请求失败：网关不接受流式参数', { code: 'BAD_CONFIG' });
}

/** Convenience wrapper when incremental deltas are not needed. */
export async function streamChatCompletion(opts: StreamChatOptions): Promise<ChatCallResult> {
  return streamChat(opts);
}

export interface ModelListOptions {
  baseUrl: string;
  apiKey?: string;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export async function listModels(opts: ModelListOptions): Promise<string[]> {
  const fetchImpl = opts.fetchImpl || fetch;
  const endpoint = buildModelsEndpoint(opts.baseUrl);
  if (!endpoint) throw new LLMError('未配置 API Base URL', { code: 'BAD_CONFIG' });
  let res: Response;
  try {
    res = await fetchImpl(endpoint, { headers: authHeaders(opts.apiKey), signal: opts.signal });
  } catch (err) {
    throw new LLMError(`网络请求失败：${(err as Error)?.message || String(err)}`, { code: 'NETWORK' });
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => '');
    const { message, code } = extractErrorMessage(res.status, bodyText);
    throw new LLMError(message, { status: res.status, code });
  }
  const json = (await res.json()) as { data?: Array<{ id?: string; name?: string }>; models?: Array<{ name?: string; id?: string }> };
  const list = (json.data || json.models || []) as Array<{ id?: string; name?: string }>;
  return list
    .map((m) => (typeof m.id === 'string' ? m.id : typeof m.name === 'string' ? m.name : ''))
    .filter((s): s is string => s.length > 0)
    .sort((a, b) => a.localeCompare(b));
}
