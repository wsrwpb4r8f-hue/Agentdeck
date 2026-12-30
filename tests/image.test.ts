import { describe, expect, it } from 'vitest';
import { ImageGenError, aspectRatioFor, buildPollinationsUrl, generateImage, normalizeImagesEndpoint } from '../src/core/image';
import type { ImageChannel } from '../src/core/types';

function channel(partial: Partial<ImageChannel>): ImageChannel {
  return {
    id: 'ch_1',
    name: 'Channel',
    kind: 'pollinations',
    baseUrl: 'https://image.pollinations.ai',
    apiKey: '',
    model: 'flux',
    group: '',
    disabled: false,
    cooldownUntil: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...partial,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('image helpers', () => {
  it('builds Pollinations URLs with encoded prompt and params', () => {
    const url = buildPollinationsUrl(channel({}), { prompt: '一只 红色 苹果', negativePrompt: 'blur', width: 512, height: 768, seed: 42 });
    expect(url.startsWith('https://image.pollinations.ai/prompt/')).toBe(true);
    expect(url).toContain(encodeURIComponent('一只 红色 苹果'));
    expect(url).toContain('width=512');
    expect(url).toContain('height=768');
    expect(url).toContain('seed=42');
    expect(url).toContain('model=flux');
    expect(url).toContain('nologo=true');
    expect(url).toContain('negative_prompt=blur');
  });

  it('normalizes OpenAI Images endpoints and aspect ratios', () => {
    expect(normalizeImagesEndpoint('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/images/generations');
    expect(normalizeImagesEndpoint('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1/images/generations');
    expect(normalizeImagesEndpoint('https://api.openai.com/v1/images/generations')).toBe('https://api.openai.com/v1/images/generations');
    expect(normalizeImagesEndpoint('https://api.gateway.com')).toBe('https://api.gateway.com/v1/images/generations');
    expect(normalizeImagesEndpoint('https://openrouter.ai/api/v1')).toBe('https://openrouter.ai/api/v1/images/generations');
    expect(aspectRatioFor(1024, 1024)).toBe('1:1');
    expect(aspectRatioFor(1792, 1024)).toBe('16:9');
    expect(aspectRatioFor(1024, 1792)).toBe('9:16');
    expect(aspectRatioFor(1024, 1536)).toBe('3:4');
  });
});

describe('generateImage', () => {
  const req = { channelId: 'ch_1', prompt: 'a cat', width: 512, height: 512, count: 1 };

  it('pollinations: fetches image bytes and returns base64', async () => {
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    let calledUrl = '';
    const fetchImpl = (async (url: string | URL | Request) => {
      calledUrl = String(url);
      return new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/png' } });
    }) as typeof fetch;
    const res = await generateImage(req, channel({}), { fetchImpl });
    expect(calledUrl).toContain('image.pollinations.ai/prompt/a%20cat');
    expect(res.error).toBeUndefined();
    expect(res.images).toHaveLength(1);
    expect(res.images[0].mime).toBe('image/png');
    expect(Buffer.from(res.images[0].base64 as string, 'base64').equals(bytes)).toBe(true);
    expect(res.id).toMatch(/^img_/);
  });

  it('pollinations: non-image response becomes an ImageGenError', async () => {
    const fetchImpl = (async () => new Response('{"error":"rate limited"}', { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    await expect(generateImage(req, channel({}), { fetchImpl })).rejects.toThrowError(ImageGenError);
  });

  it('openai-images: sends POST /images/generations with auth and parses b64_json', async () => {
    let captured: { url: string; headers: Record<string, string>; body: Record<string, unknown> } | null = null;
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), headers: (init?.headers || {}) as Record<string, string>, body: JSON.parse(String(init?.body)) };
      return jsonResponse({ data: [{ b64_json: 'QUJD', revised_prompt: 'a cute cat' }] });
    }) as typeof fetch;
    const res = await generateImage(
      { ...req, width: 1024, height: 1024, count: 2 },
      channel({ kind: 'openai-images', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-img', model: 'dall-e-3' }),
      { fetchImpl },
    );
    expect(captured!.url).toBe('https://api.openai.com/v1/images/generations');
    expect(captured!.headers.Authorization).toBe('Bearer sk-img');
    expect(captured!.body).toMatchObject({ model: 'dall-e-3', prompt: 'a cat', n: 2, size: '1024x1024', response_format: 'b64_json' });
    expect(res.images[0]).toMatchObject({ mime: 'image/png', base64: 'QUJD', revisedPrompt: 'a cute cat' });
  });

  it('openai-images: omits response_format for gpt-image models and supports url results', async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse({ data: [{ url: 'https://cdn.example.com/img.png' }] });
    }) as typeof fetch;
    const res = await generateImage(req, channel({ kind: 'openai-images', apiKey: 'sk', model: 'gpt-image-1' }), { fetchImpl });
    expect(body.response_format).toBeUndefined();
    expect(res.images[0].url).toBe('https://cdn.example.com/img.png');
  });

  it('openai-images: retries without response_format when the gateway rejects it', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(b);
      if (b.response_format) return jsonResponse({ error: { message: 'Unknown parameter: response_format', code: 'invalid_request' } }, 400);
      return jsonResponse({ data: [{ b64_json: 'QUJD' }] });
    }) as typeof fetch;
    const res = await generateImage(req, channel({ kind: 'openai-images', apiKey: 'sk', model: 'dall-e-3' }), { fetchImpl });
    expect(bodies).toHaveLength(2);
    expect(bodies[0].response_format).toBe('b64_json');
    expect(bodies[1].response_format).toBeUndefined();
    expect(res.images).toHaveLength(1);
  });

  it('openai-images: 429 surfaces status for failover', async () => {
    const fetchImpl = (async () => jsonResponse({ error: { message: 'rate limit exceeded', code: 'rate_limit_exceeded' } }, 429)) as typeof fetch;
    const err = await generateImage(req, channel({ kind: 'openai-images', apiKey: 'sk', model: 'gpt-image-1' }), { fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(ImageGenError);
    expect((err as ImageGenError).status).toBe(429);
  });

  it('openai-images: requires API key and model', async () => {
    await expect(generateImage(req, channel({ kind: 'openai-images', apiKey: '', model: 'gpt-image-1' }))).rejects.toThrow(/API Key/);
    await expect(generateImage(req, channel({ kind: 'openai-images', apiKey: 'sk', model: '' }))).rejects.toThrow(/模型/);
  });

  it('gemini-imagen: Imagen :predict returns bytesBase64Encoded', async () => {
    let url = '';
    const fetchImpl = (async (u: string | URL | Request, init?: RequestInit) => {
      url = String(u);
      const body = JSON.parse(String(init?.body));
      expect(body.instances[0].prompt).toBe('a cat');
      expect(body.parameters).toMatchObject({ sampleCount: 1, aspectRatio: '1:1' });
      return jsonResponse({ predictions: [{ bytesBase64Encoded: 'QUJD', mimeType: 'image/png' }] });
    }) as typeof fetch;
    const res = await generateImage(
      req,
      channel({ kind: 'gemini-imagen', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'gk', model: 'imagen-3.0-generate-002' }),
      { fetchImpl },
    );
    expect(url).toContain('/models/imagen-3.0-generate-002:predict?key=gk');
    expect(res.images[0]).toMatchObject({ mime: 'image/png', base64: 'QUJD' });
  });

  it('gemini-imagen: gemini-*-image models use generateContent inlineData', async () => {
    const fetchImpl = (async (u: string | URL | Request, init?: RequestInit) => {
      expect(String(u)).toContain('gemini-2.5-flash-image:generateContent?key=gk');
      const body = JSON.parse(String(init?.body));
      expect(body.generationConfig.responseModalities).toEqual(['TEXT', 'IMAGE']);
      return jsonResponse({ candidates: [{ content: { parts: [{ text: 'prompt note' }, { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } }] } }] });
    }) as typeof fetch;
    const res = await generateImage(
      req,
      channel({ kind: 'gemini-imagen', apiKey: 'gk', model: 'gemini-2.5-flash-image' }),
      { fetchImpl },
    );
    expect(res.images).toHaveLength(1);
    expect(res.images[0]).toMatchObject({ mime: 'image/jpeg', base64: 'QUJD' });
  });

  it('rejects empty prompts', async () => {
    await expect(generateImage({ ...req, prompt: '   ' }, channel({}))).rejects.toThrow(/提示词/);
  });
});
