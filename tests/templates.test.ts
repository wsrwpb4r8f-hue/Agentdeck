import { describe, expect, it } from 'vitest';
import { buildBuiltinTemplates, newCustomTemplate, renderTemplate } from '../src/core/templates';
import { PLATFORM_PRESETS, TEXT_PROVIDER_PRESETS, IMAGE_CHANNEL_PRESETS, getPlatformPreset } from '../src/core/presets';

describe('prompt templates', () => {
  it('ships the 5 required built-in templates', () => {
    const tpls = buildBuiltinTemplates();
    expect(tpls).toHaveLength(5);
    const names = tpls.map((t) => t.name);
    expect(names).toEqual(['比价排雷', '代码评审', '翻译润色', '头脑风暴', '文档总结']);
    for (const t of tpls) {
      expect(t.builtin).toBe(true);
      expect(t.content).toContain('{{input}}');
      expect(t.nameEn).toBeTruthy();
      expect(t.description).toBeTruthy();
    }
  });

  it('renders {{input}} and appends when placeholder is missing', () => {
    expect(renderTemplate('请处理：{{input}}', { input: '内容' })).toBe('请处理：内容');
    expect(renderTemplate('固定模板', { input: '补充' })).toBe('固定模板\n\n补充');
    expect(renderTemplate('固定模板', {})).toBe('固定模板');
    expect(renderTemplate('a{{input}}b{{input}}', { input: 'X' })).toBe('aXbX');
  });

  it('creates custom templates with unique ids', () => {
    const a = newCustomTemplate({ name: '我的模板', content: 'hi' });
    const b = newCustomTemplate({ name: '我的模板', content: 'hi' });
    expect(a.id).not.toBe(b.id);
    expect(a.builtin).toBe(false);
    expect(a.category).toBe('自定义');
  });
});

describe('presets', () => {
  it('includes all required web platforms', () => {
    const ids = PLATFORM_PRESETS.map((p) => p.id);
    for (const id of ['muse', 'hark', 'cue', 'chatgpt', 'claude', 'gemini', 'deepseek', 'kimi', 'grok', 'doubao', 'perplexity']) {
      expect(ids).toContain(id);
    }
    for (const p of PLATFORM_PRESETS) {
      expect(p.url).toMatch(/^https:\/\//);
      expect(p.hosts.length).toBeGreaterThan(0);
      expect(p.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(getPlatformPreset('muse')?.url).toBe('https://muse.ai');
    expect(getPlatformPreset('hark')?.hosts).toContain('hark.com');
    expect(getPlatformPreset('cue')?.url).toBe('https://cue.im');
  });

  it('includes required API text provider presets including free tiers', () => {
    const ids = TEXT_PROVIDER_PRESETS.map((p) => p.id);
    for (const id of ['openai', 'deepseek', 'anthropic-gateway', 'gemini', 'kimi', 'openrouter', 'siliconflow', 'ollama', 'custom']) {
      expect(ids).toContain(id);
    }
    const freeTier = TEXT_PROVIDER_PRESETS.filter((p) => p.freeTier).map((p) => p.id);
    expect(freeTier).toContain('openrouter');
    expect(freeTier).toContain('gemini');
    expect(freeTier).toContain('siliconflow');
    expect(TEXT_PROVIDER_PRESETS.find((p) => p.id === 'ollama')?.keyless).toBe(true);
  });

  it('includes image channel presets (free Pollinations, OpenAI Images, Gemini Imagen)', () => {
    const ids = IMAGE_CHANNEL_PRESETS.map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['pollinations', 'openai-images', 'gemini-imagen']));
    const poll = IMAGE_CHANNEL_PRESETS.find((p) => p.id === 'pollinations');
    expect(poll?.freeTier).toBe(true);
    expect(poll?.apiKey).toBe('');
  });
});
