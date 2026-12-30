import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { LLMError, buildChatEndpoint, buildModelsEndpoint, listModels, normalizeBaseUrl, streamChat } from '../src/core/llm';

const closer: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closer.splice(0)) await c();
});

async function startMock(handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void): Promise<{ port: number; url: string }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => handler(req, Buffer.concat(chunks).toString('utf8'), res));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  closer.push(() => new Promise<void>((r) => server.close(() => r())));
  return { port, url: `http://127.0.0.1:${port}` };
}

describe('endpoint builders', () => {
  it('normalizes base URLs', () => {
    expect(normalizeBaseUrl('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1');
    expect(normalizeBaseUrl('https://api.openai.com/v1/chat/completions')).toBe('https://api.openai.com/v1');
    expect(normalizeBaseUrl('https://api.openai.com/v1/models')).toBe('https://api.openai.com/v1');
    expect(normalizeBaseUrl('  ')).toBe('');
  });

  it('builds chat and models endpoints for common providers', () => {
    expect(buildChatEndpoint('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/chat/completions');
    expect(buildChatEndpoint('https://api.deepseek.com/v1')).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(buildChatEndpoint('https://generativelanguage.googleapis.com/v1beta/openai')).toBe(
      'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    );
    expect(buildChatEndpoint('https://openrouter.ai/api/v1')).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(buildChatEndpoint('http://127.0.0.1:11434/v1')).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(buildChatEndpoint('https://api.example.com')).toBe('https://api.example.com/v1/chat/completions');
    expect(buildChatEndpoint('https://api.example.com/v1/chat/completions')).toBe('https://api.example.com/v1/chat/completions');
    expect(buildChatEndpoint('')).toBe('');
    expect(buildModelsEndpoint('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/models');
    expect(buildModelsEndpoint('https://openrouter.ai/api/v1')).toBe('https://openrouter.ai/api/v1/models');
  });
});

describe('streamChat (OpenAI-compatible SSE)', () => {
  it('sends OpenAI-compatible request with auth and streams deltas', async () => {
    let captured: { url?: string; auth?: string; body?: Record<string, unknown> } = {};
    const mock = await startMock((req, body, res) => {
      captured = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body) };
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hel' } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    const deltas: string[] = [];
    const out = await streamChat({
      baseUrl: `${mock.url}/v1`,
      apiKey: 'sk-test',
      model: 'gpt-x',
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
      maxTokens: 100,
      onDelta: (d) => deltas.push(d),
    });
    expect(captured.url).toBe('/v1/chat/completions');
    expect(captured.auth).toBe('Bearer sk-test');
    expect(captured.body).toMatchObject({ model: 'gpt-x', stream: true, temperature: 0.2, max_tokens: 100, stream_options: { include_usage: true } });
    expect(deltas).toEqual(['Hel', 'lo']);
    expect(out.text).toBe('Hello');
    expect(out.usage).toEqual({ promptTokens: 3, completionTokens: 2, totalTokens: 5 });
    expect(out.finishReason).toBe('stop');
    expect(out.ms).toBeGreaterThanOrEqual(0);
  });

  it('surfaces 429 quota errors as LLMError with status and code', async () => {
    const mock = await startMock((_req, _body, res) => {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'You exceeded your current quota', type: 'insufficient_quota', code: 'insufficient_quota' } }));
    });
    const err = await streamChat({ baseUrl: `${mock.url}/v1`, apiKey: 'sk', model: 'm', messages: [{ role: 'user', content: 'x' }] }).catch((e) => e);
    expect(err).toBeInstanceOf(LLMError);
    expect(err.status).toBe(429);
    expect(err.code).toBe('insufficient_quota');
    expect(err.message).toContain('quota');
  });

  it('retries once without stream_options when a gateway rejects it with 400', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const mock = await startMock((_req, body, res) => {
      const b = JSON.parse(body) as Record<string, unknown>;
      bodies.push(b);
      if (b.stream_options) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Unrecognized request argument supplied: stream_options' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    const out = await streamChat({ baseUrl: `${mock.url}/v1`, model: 'm', messages: [{ role: 'user', content: 'x' }] });
    expect(bodies).toHaveLength(2);
    expect(bodies[0].stream_options).toBeDefined();
    expect(bodies[1].stream_options).toBeUndefined();
    expect(out.text).toBe('ok');
  });

  it('rejects with BAD_CONFIG when baseUrl or model is missing', async () => {
    await expect(streamChat({ baseUrl: '', model: 'm', messages: [] })).rejects.toMatchObject({ code: 'BAD_CONFIG' });
    await expect(streamChat({ baseUrl: 'https://x.com/v1', model: '  ', messages: [] })).rejects.toMatchObject({ code: 'BAD_CONFIG' });
  });

  it('honours AbortSignal (throws AbortError)', async () => {
    const mock = await startMock((_req, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'first' } }] })}\n\n`);
      // never ends on its own
      const timer = setInterval(() => res.write(': ping\n\n'), 50);
      res.on('close', () => clearInterval(timer));
    });
    const controller = new AbortController();
    const p = streamChat({
      baseUrl: `${mock.url}/v1`,
      model: 'm',
      messages: [{ role: 'user', content: 'x' }],
      signal: controller.signal,
      onDelta: () => controller.abort(),
    });
    const err = await p.catch((e) => e);
    expect(err).toBeTruthy();
    expect(err.name === 'AbortError' || /abort/i.test(String(err.message))).toBe(true);
  });

  it('maps network failures to LLMError NETWORK', async () => {
    const err = await streamChat({ baseUrl: 'http://127.0.0.1:9/v1', model: 'm', messages: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(LLMError);
    expect(err.code).toBe('NETWORK');
  });
});

describe('listModels', () => {
  it('lists and sorts model ids', async () => {
    const mock = await startMock((req, _body, res) => {
      expect(req.url).toBe('/v1/models');
      expect(req.headers.authorization).toBe('Bearer k');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'z-model' }, { id: 'a-model' }] }));
    });
    const models = await listModels({ baseUrl: `${mock.url}/v1`, apiKey: 'k' });
    expect(models).toEqual(['a-model', 'z-model']);
  });

  it('throws LLMError on 401', async () => {
    const mock = await startMock((_req, _body, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
    });
    const err = await listModels({ baseUrl: `${mock.url}/v1`, apiKey: 'bad' }).catch((e) => e);
    expect(err).toBeInstanceOf(LLMError);
    expect(err.status).toBe(401);
    expect(err.message).toContain('Invalid API key');
  });
});
