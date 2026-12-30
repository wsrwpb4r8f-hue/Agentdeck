import http from 'node:http';
import type { AutoSwitchStrategy, ChatContentPart, ChatMessage, TokenUsage } from './types';
import { timingSafeStringEqual } from './crypto';
import { APP_VERSION } from './presets';
import { shortId } from './util';

/**
 * v0.4 unified local OpenAI-compatible proxy gateway.
 *
 * Pools every configured text API endpoint (and each endpoint's failover group) behind ONE local endpoint:
 *   http://127.0.0.1:<port>/v1/chat/completions   (stream & non-stream)
 *   http://127.0.0.1:<port>/v1/models
 *   http://127.0.0.1:<port>/health
 *
 * Security: binds 127.0.0.1 only, requires `Authorization: Bearer <token>` (timing-safe compare),
 * validates Host/Origin (DNS-rebinding guard) and caps body size. The routing/failover/PII/thinking logic
 * runs inside the host callback (`runChat`), so every gateway call is also recorded in the routing log
 * and creates an isolated side-thread.
 */

export interface GatewayProviderInfo {
  id: string;
  name: string;
  model: string;
  presetId: string;
  disabled: boolean;
  coolingDown: boolean;
  authError: boolean;
  ready: boolean;
}

export interface GatewayChatRequest {
  model: string;
  messages: ChatMessage[];
  stream: boolean;
  temperature?: number;
  maxTokens?: number;
  sessionKey: string | null;
  /** Non-reserved top-level fields from the caller's body (e.g. reasoning_effort) passed through upstream. */
  extra: Record<string, unknown>;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}

export interface GatewayChatOutcome {
  ok: boolean;
  text: string;
  reasoningText?: string;
  usage?: TokenUsage;
  model: string;
  providerId: string;
  providerName: string;
  strategy?: AutoSwitchStrategy;
  failoverOccurred?: boolean;
  failoverReason?: string | null;
  sticky?: boolean;
  sideThreadId?: string | null;
  ms: number;
  ttftMs?: number | null;
  tps?: number | null;
  tpsSource?: 'usage' | 'char_estimate' | 'unavailable';
  error?: string;
  status?: number;
}

export interface GatewayServerOptions {
  token: string;
  host?: string;
  port?: number;
  version?: string;
  getProviders: () => GatewayProviderInfo[];
  runChat: (req: GatewayChatRequest) => Promise<GatewayChatOutcome>;
}

export interface GatewayHandle {
  port: number;
  url: string;
  baseUrl: string;
  token: string;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGES = 200;
const RESERVED_BODY_KEYS = new Set(['model', 'messages', 'stream', 'stream_options', 'user', 'temperature', 'max_tokens', 'max_completion_tokens', 'n']);
const ROLES = new Set(['system', 'user', 'assistant', 'tool', 'developer']);

function validHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.trim().toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}` || h === `[::1]:${port}`;
}

function validOrigin(origin: string | undefined, port: number): boolean {
  if (!origin) return true;
  const o = origin.trim().toLowerCase();
  return o === `http://127.0.0.1:${port}` || o === `http://localhost:${port}` || o === `http://[::1]:${port}`;
}

function normalizeContent(content: unknown): string | ChatContentPart[] | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts: ChatContentPart[] = [];
  for (const p of content) {
    if (!p || typeof p !== 'object') return null;
    const part = p as { type?: unknown; text?: unknown; image_url?: { url?: unknown } | string };
    if (part.type === 'text' && typeof part.text === 'string') parts.push({ type: 'text', text: part.text });
    else if (part.type === 'image_url') {
      const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
      if (typeof url !== 'string' || !/^data:image\/[a-z0-9.+-]+;base64,/i.test(url)) return null;
      parts.push({ type: 'image_url', image_url: { url } });
    } else if (part.type === 'input_text' && typeof part.text === 'string') parts.push({ type: 'text', text: part.text });
    else return null;
  }
  return parts;
}

interface ParsedBody {
  model: string;
  messages: ChatMessage[];
  stream: boolean;
  temperature?: number;
  maxTokens?: number;
  sessionKey: string | null;
  extra: Record<string, unknown>;
}

export function parseGatewayChatBody(raw: unknown, headerSession: string | null): { ok: true; body: ParsedBody } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: '请求体必须是 JSON 对象' };
  const b = raw as Record<string, unknown>;
  const model = typeof b.model === 'string' && b.model.trim() ? b.model.trim().slice(0, 200) : 'auto';
  if (!Array.isArray(b.messages) || b.messages.length === 0) return { ok: false, error: 'messages 必须是非空数组' };
  if (b.messages.length > MAX_MESSAGES) return { ok: false, error: `messages 过多（上限 ${MAX_MESSAGES} 条）` };
  const messages: ChatMessage[] = [];
  for (const m of b.messages) {
    if (!m || typeof m !== 'object') return { ok: false, error: 'messages 中存在无效消息' };
    const msg = m as { role?: unknown; content?: unknown };
    if (typeof msg.role !== 'string' || !ROLES.has(msg.role)) return { ok: false, error: `不支持的消息角色：${String(msg.role)}` };
    const content = normalizeContent(msg.content);
    if (content === null) return { ok: false, error: '消息 content 必须是字符串或受支持的 content parts 数组' };
    messages.push({ role: msg.role === 'assistant' ? 'assistant' : msg.role === 'system' || msg.role === 'developer' ? 'system' : 'user', content });
  }
  const stream = b.stream === true;
  const temperature = typeof b.temperature === 'number' && Number.isFinite(b.temperature) ? Math.max(0, Math.min(2, b.temperature)) : undefined;
  const maxRaw = b.max_tokens ?? b.max_completion_tokens;
  const maxTokens = typeof maxRaw === 'number' && Number.isFinite(maxRaw) && maxRaw > 0 ? Math.round(maxRaw) : undefined;
  const userField = typeof b.user === 'string' ? b.user.trim() : '';
  const sessionKey = (headerSession || userField || '').slice(0, 120) || null;
  const extra: Record<string, unknown> = {};
  for (const k of Object.keys(b)) {
    if (RESERVED_BODY_KEYS.has(k) || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    extra[k] = b[k];
  }
  return { ok: true, body: { model, messages, stream, temperature, maxTokens, sessionKey, extra } };
}

export async function startGatewayServer(opts: GatewayServerOptions): Promise<GatewayHandle> {
  const host = opts.host || '127.0.0.1';
  const version = opts.version || APP_VERSION;
  let boundPort = opts.port ?? 17862;

  const sendJson = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
    const payload = JSON.stringify(body);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(payload),
      ...headers,
    });
    res.end(payload);
  };
  const sendError = (res: http.ServerResponse, status: number, message: string, type = 'invalid_request_error', code?: string) => {
    sendJson(res, status, { error: { message, type, ...(code ? { code } : {}) } });
  };

  const handleChat = async (req: http.IncomingMessage, res: http.ServerResponse, body: ParsedBody) => {
    const id = `chatcmpl-${shortId()}`;
    const created = Math.floor(Date.now() / 1000);
    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    if (!body.stream) {
      let outcome: GatewayChatOutcome;
      try {
        outcome = await opts.runChat({ ...body, signal: controller.signal });
      } catch (err) {
        const status = typeof (err as { status?: number })?.status === 'number' ? (err as { status: number }).status : 502;
        sendError(res, status >= 400 && status < 600 ? status : 502, (err as Error)?.message || String(err), 'upstream_error', 'upstream_failed');
        return;
      }
      if (!outcome.ok) {
        const st = typeof outcome.status === 'number' && outcome.status >= 400 && outcome.status < 600 ? outcome.status : 502;
        sendError(res, st, outcome.error || '上游调用失败', 'upstream_error', 'upstream_failed');
        return;
      }
      const payload: Record<string, unknown> = {
        id,
        object: 'chat.completion',
        created,
        model: outcome.model || body.model,
        choices: [{ index: 0, message: { role: 'assistant', content: outcome.text }, finish_reason: 'stop' }],
      };
      if (outcome.usage && (outcome.usage.totalTokens !== undefined || outcome.usage.completionTokens !== undefined || outcome.usage.promptTokens !== undefined)) {
        payload.usage = {
          ...(outcome.usage.promptTokens !== undefined ? { prompt_tokens: outcome.usage.promptTokens } : {}),
          ...(outcome.usage.completionTokens !== undefined ? { completion_tokens: outcome.usage.completionTokens } : {}),
          ...(outcome.usage.totalTokens !== undefined ? { total_tokens: outcome.usage.totalTokens } : {}),
        };
      }
      payload.agentdeck = {
        providerId: outcome.providerId,
        providerName: outcome.providerName,
        strategy: outcome.strategy || null,
        failoverOccurred: outcome.failoverOccurred === true,
        failoverReason: outcome.failoverReason || null,
        sticky: outcome.sticky === true,
        ttftMs: outcome.ttftMs ?? null,
        tps: outcome.tps ?? null,
        tpsSource: outcome.tpsSource || 'unavailable',
        sideThreadId: outcome.sideThreadId || null,
      };
      sendJson(res, 200, payload, {
        'X-AgentDeck-Provider': encodeURIComponent(outcome.providerName || ''),
        'X-AgentDeck-Failover': outcome.failoverOccurred ? '1' : '0',
        ...(outcome.sideThreadId ? { 'X-AgentDeck-Side-Thread': outcome.sideThreadId } : {}),
      });
      return;
    }

    // ---- Streaming (SSE) ----
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const sendChunk = (delta: Record<string, unknown>, finishReason: string | null = null) => {
      const chunk = {
        id,
        object: 'chat.completion.chunk',
        created,
        model: body.model === 'auto' ? 'agentdeck-auto' : body.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    };
    sendChunk({ role: 'assistant', content: '' });
    let outcome: GatewayChatOutcome;
    try {
      outcome = await opts.runChat({
        ...body,
        signal: controller.signal,
        onDelta: (delta: string) => {
          if (delta) sendChunk({ content: delta });
        },
      });
    } catch (err) {
      res.write(`data: ${JSON.stringify({ error: { message: (err as Error)?.message || String(err), type: 'upstream_error' } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    if (!outcome.ok) {
      res.write(`data: ${JSON.stringify({ error: { message: outcome.error || '上游调用失败', type: 'upstream_error' } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    sendChunk({}, 'stop');
    if (outcome.usage && (outcome.usage.totalTokens !== undefined || outcome.usage.promptTokens !== undefined || outcome.usage.completionTokens !== undefined)) {
      res.write(
        `data: ${JSON.stringify({
          id,
          object: 'chat.completion.chunk',
          created,
          model: outcome.model || body.model,
          choices: [],
          usage: {
            ...(outcome.usage.promptTokens !== undefined ? { prompt_tokens: outcome.usage.promptTokens } : {}),
            ...(outcome.usage.completionTokens !== undefined ? { completion_tokens: outcome.usage.completionTokens } : {}),
            ...(outcome.usage.totalTokens !== undefined ? { total_tokens: outcome.usage.totalTokens } : {}),
          },
        })}\n\n`,
      );
    }
    res.write('data: [DONE]\n\n');
    res.end();
  };

  const server = http.createServer((req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${host}:${boundPort}`);
    const pathname = parsedUrl.pathname;
    if (!validHost(req.headers.host, boundPort) || !validOrigin(req.headers.origin, boundPort)) {
      sendError(res, 403, 'Forbidden: invalid Host or Origin (DNS rebinding protection)');
      return;
    }
    if (req.method === 'GET' && pathname === '/health') {
      const providers = opts.getProviders();
      sendJson(res, 200, { ok: true, service: 'agentdeck-gateway', version, endpoints: providers.length });
      return;
    }
    const auth = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (!m || !timingSafeStringEqual(m[1].trim(), opts.token)) {
      sendError(res, 401, 'Unauthorized: missing or invalid bearer token', 'authentication_error', 'invalid_api_key');
      res.setHeader('WWW-Authenticate', 'Bearer realm="agentdeck"');
      return;
    }
    if (req.method === 'GET' && (pathname === '/v1/models' || pathname === '/models')) {
      const providers = opts.getProviders();
      const ids = new Set<string>(['auto', 'agentdeck-auto']);
      for (const p of providers) {
        if (p.model) ids.add(p.model);
        ids.add(p.id);
      }
      sendJson(res, 200, {
        object: 'list',
        data: [...ids].map((id) => ({ id, object: 'model', created: 0, owned_by: 'agentdeck' })),
      });
      return;
    }
    const chatPaths = new Set(['/v1/chat/completions', '/chat/completions']);
    if (pathname === '/v1/chat/completions' && req.method !== 'POST') {
      sendError(res, 405, 'Method Not Allowed');
      return;
    }
    if (!chatPaths.has(pathname)) {
      sendError(res, 404, `Not found: ${pathname}`);
      return;
    }
    if (req.method !== 'POST') {
      sendError(res, 405, 'Method Not Allowed');
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let aborted = false;
    req.on('data', (c: Buffer) => {
      if (aborted) return;
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        aborted = true;
        sendError(res, 413, 'Payload Too Large');
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (aborted) return;
      let raw: unknown;
      try {
        raw = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        sendError(res, 400, '请求体不是合法 JSON');
        return;
      }
      const headerSession = typeof req.headers['x-agentdeck-session'] === 'string' ? String(req.headers['x-agentdeck-session']).trim().slice(0, 120) : null;
      const parsed = parseGatewayChatBody(raw, headerSession);
      if (!parsed.ok) {
        sendError(res, 400, parsed.error);
        return;
      }
      void handleChat(req, res, parsed.body).catch((err) => {
        if (!res.headersSent) sendError(res, 500, (err as Error)?.message || String(err), 'server_error');
        else {
          try {
            res.write(`data: ${JSON.stringify({ error: { message: (err as Error)?.message || String(err), type: 'server_error' } })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          } catch {
            /* socket already closed */
          }
        }
      });
    });
    req.on('error', () => {
      /* client disconnected */
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err) => reject(err));
    server.listen(opts.port ?? 17862, host, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') boundPort = addr.port;
      resolve();
    });
  });

  return {
    port: boundPort,
    url: `http://${host}:${boundPort}`,
    baseUrl: `http://${host}:${boundPort}/v1`,
    token: opts.token,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
