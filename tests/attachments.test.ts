import { afterEach, describe, expect, it } from 'vitest';
import {
  ATTACHMENT_LIMITS,
  buildUserContent,
  buildUserMessages,
  createImageAttachment,
  createTextAttachment,
  dataUrlBytes,
  isTextDocument,
  textBytes,
  validateAttachments,
} from '../src/core/attachments';
import { addProvider, cleanupHosts, createMockFetch, jsonRes, makeHost, sseRes, waitComplete } from './helpers';

const PNG_1PX =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

afterEach(async () => {
  await cleanupHosts();
});

describe('attachments (images + text docs)', () => {
  it('computes data URL byte size and validates images', () => {
    const bytes = dataUrlBytes(PNG_1PX);
    expect(bytes).toBeGreaterThan(50);
    expect(bytes).toBeLessThan(100);
    const ok = createImageAttachment('dot.png', PNG_1PX);
    expect(ok.ok).toBe(true);
    expect(ok.attachment).toMatchObject({ name: 'dot.png', kind: 'image', mime: 'image/png', data: PNG_1PX });
    expect(createImageAttachment('x.png', 'data:image/svg+xml;base64,AAAA').ok).toBe(false); // svg not allowed
    expect(createImageAttachment('x.txt', 'hello').ok).toBe(false);
    const huge = 'data:image/png;base64,' + 'A'.repeat(Math.ceil(((ATTACHMENT_LIMITS.maxImageBytes + 1024) * 4) / 3));
    expect(createImageAttachment('huge.png', huge)).toMatchObject({ ok: false, errorCode: 'image_too_large' });
  });

  it('accepts text documents and clearly rejects binary content without a parser', () => {
    expect(isTextDocument('a.md', '')).toBe(true);
    expect(isTextDocument('a.json', 'application/json')).toBe(true);
    expect(isTextDocument('a.csv', 'text/csv')).toBe(true);
    expect(isTextDocument('a.pdf', 'application/pdf')).toBe(false);
    expect(isTextDocument('a.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(false);

    const doc = createTextAttachment('notes.md', 'text/markdown', '# Title\nhello');
    expect(doc.ok).toBe(true);
    expect(doc.attachment).toMatchObject({ kind: 'text', name: 'notes.md', data: '# Title\nhello' });
    const binary = createTextAttachment('scan.pdf', 'application/pdf', '%PDF\u0000\u0001binary');
    expect(binary.ok).toBe(false);
    expect(binary.errorCode).toBe('unsupported_binary');
    expect(binary.error).toContain('没有本地解析器');
    expect(createTextAttachment('big.txt', 'text/plain', 'x'.repeat(ATTACHMENT_LIMITS.maxTextChars + 1)).ok).toBe(false);
    expect(textBytes('你好')).toBe(6);
  });

  it('builds string content for text-only docs and OpenAI multimodal parts when images are present', () => {
    const img = createImageAttachment('a.png', PNG_1PX).attachment!;
    const doc = createTextAttachment('a.txt', 'text/plain', 'doc body').attachment!;
    const textOnly = buildUserContent('question', [doc]);
    expect(typeof textOnly).toBe('string');
    expect(textOnly as string).toContain('question');
    expect(textOnly as string).toContain('--- 附件：a.txt ---');
    expect(textOnly as string).toContain('doc body');

    const parts = buildUserContent('describe', [doc, img]);
    expect(Array.isArray(parts)).toBe(true);
    const arr = parts as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    expect(arr[0].type).toBe('text');
    expect(arr[0].text).toContain('doc body');
    expect(arr[1]).toEqual({ type: 'image_url', image_url: { url: PNG_1PX } });

    expect(buildUserContent('plain')).toBe('plain');
    const msgs = buildUserMessages('q', 'sys', [img]);
    expect(msgs[0]).toEqual({ role: 'system', content: 'sys' });
    expect(Array.isArray(msgs[1].content)).toBe(true);
  });

  it('validates attachment lists on the host boundary', () => {
    const img = createImageAttachment('a.png', PNG_1PX).attachment!;
    expect(validateAttachments(undefined)).toEqual({ ok: true, attachments: [] });
    expect(validateAttachments([img]).ok).toBe(true);
    expect(validateAttachments([{ kind: 'image', data: 'not-data-url', name: 'x' }]).ok).toBe(false);
    expect(validateAttachments([{ kind: 'text', data: 'a\u0000b', name: 'x' }]).ok).toBe(false);
    expect(validateAttachments([{ kind: 'weird' }]).ok).toBe(false);
    const five = Array.from({ length: 5 }, () => img);
    expect(validateAttachments(five).ok).toBe(false);
  });

  it('host chat.start passes image attachments as multimodal content parts and rejects invalid ones', async () => {
    const m = createMockFetch();
    let captured: any = null;
    m.addRoute('https://mm.local/v1/chat/completions', (_url, init) => {
      captured = JSON.parse(String(init?.body || '{}'));
      return sseRes('seen', { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 });
    });
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p = await addProvider(host, { name: 'MM', baseUrl: 'https://mm.local/v1', model: 'vision-1' });
    const img = createImageAttachment('dot.png', PNG_1PX).attachment!;
    const done = waitComplete(host, 'mm1');
    await host.dispatch('chat.start', {
      request: { requestId: 'mm1', mode: 'broadcast', prompt: 'what is this', targets: [{ providerId: p.id }], attachments: [img] },
    });
    const res = await done;
    expect(res.results[0].text).toBe('seen');
    const userMsg = captured.messages.find((x: any) => x.role === 'user');
    expect(Array.isArray(userMsg.content)).toBe(true);
    expect(userMsg.content[0]).toEqual({ type: 'text', text: 'what is this' });
    expect(userMsg.content[1]).toEqual({ type: 'image_url', image_url: { url: PNG_1PX } });

    await expect(
      host.dispatch('chat.start', { request: { requestId: 'mm2', mode: 'broadcast', prompt: 'x', targets: [{ providerId: p.id }], attachments: [{ kind: 'image', data: 'bad' }] } }),
    ).rejects.toThrow(/data URL/);
    void jsonRes;
  });
});
