import http from 'node:http';
import { describe, expect, it } from 'vitest';
import { SSEParser, readChatStream } from '../src/core/sse';

describe('SSEParser', () => {
  it('parses events split across arbitrary chunks', () => {
    const parser = new SSEParser();
    const events = [...parser.push('data: {"a":'), ...parser.push('1}\n\ndata: {"b":2}\n\n'), ...parser.flush()];
    expect(events.map((e) => e.data)).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('handles CRLF, comments, event names and multi-line data', () => {
    const parser = new SSEParser();
    const input = ': keep-alive\r\nevent: message\r\ndata: line1\r\ndata: line2\r\nid: 7\r\n\r\ndata: [DONE]\r\n\r\n';
    const events = parser.push(input);
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ event: 'message', data: 'line1\nline2', id: '7' });
    expect(events[1].data).toBe('[DONE]');
  });

  it('flushes a trailing event without the final blank line', () => {
    const parser = new SSEParser();
    expect(parser.push('data: tail')).toEqual([]);
    expect(parser.flush().map((e) => e.data)).toEqual(['tail']);
  });
});

async function startServer(handler: http.RequestListener): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    port: addr.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('readChatStream', () => {
  it('assembles streamed deltas, usage and finish_reason', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunks = [
        { choices: [{ delta: { content: '你' }, finish_reason: null }] },
        { choices: [{ delta: { content: '好' } }] },
        { choices: [{ delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } },
      ];
      let i = 0;
      const tick = () => {
        if (i < chunks.length) {
          res.write(`data: ${JSON.stringify(chunks[i++])}\n\n`);
          setTimeout(tick, 5);
        } else {
          res.write('data: [DONE]\n\n');
          res.end();
        }
      };
      tick();
    });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/chat`);
      const deltas: string[] = [];
      const out = await readChatStream(res, (d) => deltas.push(d));
      expect(deltas).toEqual(['你', '好']);
      expect(out.text).toBe('你好');
      expect(out.finishReason).toBe('stop');
      expect(out.usage).toEqual({ promptTokens: 10, completionTokens: 2, totalTokens: 12 });
    } finally {
      await srv.close();
    }
  });

  it('handles non-streaming JSON responses from gateways', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '完整回答' }, finish_reason: 'stop' }], usage: { total_tokens: 5 } }));
    });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/chat`);
      const deltas: string[] = [];
      const out = await readChatStream(res, (d) => deltas.push(d));
      expect(deltas).toEqual(['完整回答']);
      expect(out.text).toBe('完整回答');
      expect(out.usage?.totalTokens).toBe(5);
    } finally {
      await srv.close();
    }
  });

  it('ignores malformed keep-alive data lines without crashing', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: not-json\n\n');
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/chat`);
      const out = await readChatStream(res, () => undefined);
      expect(out.text).toBe('ok');
    } finally {
      await srv.close();
    }
  });
});
