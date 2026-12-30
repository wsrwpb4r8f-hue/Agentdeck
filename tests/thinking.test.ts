import { describe, expect, it } from 'vitest';
import { applyThinking, detectThinkingFamily, parseExtraParams, THINKING_LEVELS, normalizeThinkingLevel, ThinkingConfigError } from '../src/core/thinking';

describe('thinking: provider/model family detection', () => {
  it('detects families by model name and base URL', () => {
    expect(detectThinkingFamily({ model: 'deepseek-reasoner' })).toBe('deepseek');
    expect(detectThinkingFamily({ model: 'glm-4.6' })).toBe('glm');
    expect(detectThinkingFamily({ model: 'glm-4-air' })).toBe('glm');
    expect(detectThinkingFamily({ model: 'kimi-k2-thinking' })).toBe('kimi');
    expect(detectThinkingFamily({ model: 'qwen3-max' })).toBe('qwen');
    expect(detectThinkingFamily({ presetId: 'openrouter' })).toBe('openrouter');
    expect(detectThinkingFamily({ baseUrl: 'http://127.0.0.1:11434/v1' })).toBe('ollama');
    expect(detectThinkingFamily({ model: 'o3-mini' })).toBe('openai');
    expect(detectThinkingFamily({ model: 'gemini-2.5-pro' })).toBe('gemini');
    expect(detectThinkingFamily({ model: 'claude-sonnet-4' })).toBe('anthropic');
    expect(detectThinkingFamily({ model: 'some-unknown-model' })).toBe('unknown');
  });
});

describe('thinking: parameter mapping', () => {
  it('off → DeepSeek thinking.type=disabled, high → enabled (degraded with warning)', () => {
    const off = applyThinking({ model: 'deepseek-chat', presetId: 'deepseek' }, 'off');
    expect(off.applied).toBe(true);
    expect(off.params).toEqual({ thinking: { type: 'disabled' } });
    expect(off.degraded).toBe(false);

    const high = applyThinking({ model: 'deepseek-chat', presetId: 'deepseek' }, 'high');
    expect(high.params).toEqual({ thinking: { type: 'enabled' } });
    expect(high.degraded).toBe(true);
    expect(high.warnings.length).toBeGreaterThan(0);
  });

  it('OpenAI reasoning models map to reasoning_effort; off degrades to the minimal floor', () => {
    const low = applyThinking({ model: 'o3-mini', presetId: 'openai' }, 'low');
    expect(low.params).toEqual({ reasoning_effort: 'low' });
    const off = applyThinking({ model: 'gpt-5', presetId: 'openai' }, 'off');
    expect(off.params).toEqual({ reasoning_effort: 'minimal' });
    expect(off.degraded).toBe(true);
    expect(off.warnings.length).toBeGreaterThan(0);
  });

  it('non-reasoning OpenAI models never receive reasoning_effort', () => {
    const r = applyThinking({ model: 'gpt-4o-mini', presetId: 'openai' }, 'medium');
    expect(r.applied).toBe(false);
    expect(r.params).toEqual({});
    expect(r.degraded).toBe(true);
  });

  it('OpenRouter: off → reasoning.enabled=false, otherwise effort', () => {
    expect(applyThinking({ presetId: 'openrouter', model: 'x' }, 'off').params).toEqual({ reasoning: { enabled: false } });
    expect(applyThinking({ presetId: 'openrouter', model: 'x' }, 'medium').params).toEqual({ reasoning: { effort: 'medium' } });
  });

  it('GLM/Kimi/Qwen only map supported models; others skip honestly', () => {
    expect(applyThinking({ model: 'glm-4.6' }, 'off').params).toEqual({ thinking: { type: 'disabled' } });
    expect(applyThinking({ model: 'glm-4-air' }, 'off').applied).toBe(false);
    expect(applyThinking({ model: 'kimi-k2-thinking' }, 'off').params).toEqual({ thinking: { type: 'disabled' } });
    expect(applyThinking({ model: 'moonshot-v1-8k' }, 'off').applied).toBe(false);
    expect(applyThinking({ model: 'qwen3-max' }, 'off').params).toEqual({ enable_thinking: false });
    expect(applyThinking({ model: 'qwen2.5-72b' }, 'off').applied).toBe(false);
  });

  it('Ollama maps to think true/false', () => {
    expect(applyThinking({ presetId: 'ollama', model: 'llama3.2' }, 'off').params).toEqual({ think: false });
    expect(applyThinking({ presetId: 'ollama', model: 'llama3.2' }, 'high').params).toEqual({ think: true });
  });

  it('unknown family: no auto mapping, honest note', () => {
    const r = applyThinking({ model: 'mystery' }, 'medium');
    expect(r.family).toBe('unknown');
    expect(r.applied).toBe(false);
    expect(r.degraded).toBe(true);
    expect(r.note).toContain('透传附加参数');
  });

  it('auto level never adds parameters', () => {
    expect(applyThinking({ model: 'deepseek-chat' }, 'auto').applied).toBe(false);
    expect(applyThinking({ model: 'deepseek-chat' }, 'auto').params).toEqual({});
  });
});

describe('thinking: pass-through extra params (custom endpoints)', () => {
  it('merges extra params over the auto mapping (extra wins)', () => {
    const r = applyThinking({ model: 'deepseek-chat' }, 'high', '{"thinking":{"type":"disabled","custom_flag":true}}');
    expect(r.applied).toBe(true);
    expect(r.params).toEqual({ thinking: { type: 'disabled', custom_flag: true } });
    expect(r.note).toContain('透传附加参数');
  });

  it('works for unknown endpoints without any auto mapping', () => {
    const r = applyThinking({ model: 'mystery' }, 'auto', '{"reasoning_effort":"low"}');
    expect(r.params).toEqual({ reasoning_effort: 'low' });
    expect(r.applied).toBe(true);
  });

  it('rejects invalid JSON, non-objects, reserved keys, prototype pollution and oversized input', () => {
    expect(parseExtraParams('{not json').ok).toBe(false);
    expect(parseExtraParams('[1,2,3]').ok).toBe(false);
    expect(parseExtraParams('{"messages":"hack"}').ok).toBe(false);
    expect(parseExtraParams('{"model":"x"}').ok).toBe(false);
    expect(parseExtraParams('{"__proto__":{"x":1}}').ok).toBe(false);
    expect(parseExtraParams('{"constructor":1}').ok).toBe(false);
    expect(parseExtraParams('{"stream":true}').ok).toBe(false);
    expect(parseExtraParams('{"a":{"__proto__":{}}}').ok).toBe(false);
    expect(parseExtraParams('x'.repeat(5000)).ok).toBe(false);
    expect(parseExtraParams('{"nested":{"deep":{"deeper":{"too":{"far":{"down":{}}}}}}}').ok).toBe(false);
  });

  it('accepts valid nested JSON payloads and empty strings', () => {
    expect(parseExtraParams('')).toEqual({ ok: true, params: {} });
    expect(parseExtraParams(undefined)).toEqual({ ok: true, params: {} });
    const ok = parseExtraParams('{"reasoning_effort":"low","tags":["a","b"],"n":3,"flag":true,"obj":{"x":1}}');
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.params).toEqual({ reasoning_effort: 'low', tags: ['a', 'b'], n: 3, flag: true, obj: { x: 1 } });
  });

  it('throws ThinkingConfigError from applyThinking on invalid extra JSON', () => {
    expect(() => applyThinking({ model: 'x' }, 'auto', '{bad')).toThrow(ThinkingConfigError);
  });

  it('normalizeThinkingLevel falls back for unknown values', () => {
    expect(normalizeThinkingLevel('high')).toBe('high');
    expect(normalizeThinkingLevel('nope')).toBe('auto');
    expect(normalizeThinkingLevel('nope', 'off')).toBe('off');
    expect(THINKING_LEVELS).toEqual(['off', 'low', 'medium', 'high', 'auto']);
  });

  it('never lets extra params override reserved request fields', () => {
    expect(() => applyThinking({ model: 'deepseek-chat' }, 'off', '{"model":"evil","messages":[],"stream":false}')).toThrow(/保留字段/);
  });
});
