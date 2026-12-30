import type { ThinkingLevel } from './types';

/**
 * v0.4: unified "thinking depth / turn thinking off" control.
 *
 * Maps one user-facing level (off / low / medium / high / auto) onto the parameter names used by
 * different providers / model families, all with the OpenAI-compatible Chat Completions body:
 *
 *   - DeepSeek            thinking: { type: 'enabled' | 'disabled' }
 *   - OpenAI reasoning    reasoning_effort: minimal | low | medium | high
 *   - OpenRouter          reasoning: { effort } / reasoning: { enabled: false }
 *   - Gemini (OpenAI)     reasoning_effort: low | medium | high
 *   - GLM (Zhipu)         thinking: { type: 'enabled' | 'disabled' }
 *   - Kimi (Moonshot)     thinking: { type: 'enabled' | 'disabled' }
 *   - Qwen (DashScope)    enable_thinking: true | false
 *   - Claude gateway      thinking: { type: 'enabled' | 'disabled' }
 *   - Ollama (local)      think: true | false
 *
 * Unknown custom endpoints are never guessed: the caller can pass an explicit JSON object of extra
 * body parameters that is merged into the request body (and overrides the auto mapping).
 *
 * NOTE: the parameter mapping is based on public API documentation; it is unit-tested against a local
 * mock upstream only — it has NOT been verified against live vendor endpoints in this sandbox.
 */

export const THINKING_LEVELS: ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'auto'];

export type ThinkingFamily = 'deepseek' | 'openai' | 'openrouter' | 'gemini' | 'glm' | 'kimi' | 'qwen' | 'anthropic' | 'ollama' | 'unknown';

export interface ThinkingTarget {
  presetId?: string;
  model?: string;
  baseUrl?: string;
}

export interface ThinkingApplyResult {
  level: ThinkingLevel;
  family: ThinkingFamily;
  /** True when a thinking-related parameter (or explicit extra params) was actually added to the body. */
  applied: boolean;
  params: Record<string, unknown>;
  note: string;
  warnings: string[];
  /** True when the level was not representable and was downgraded/collapsed to something else. */
  degraded: boolean;
}

export class ThinkingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ThinkingConfigError';
  }
}

export function normalizeThinkingLevel(v: unknown, fallback: ThinkingLevel = 'auto'): ThinkingLevel {
  return typeof v === 'string' && (THINKING_LEVELS as string[]).includes(v) ? (v as ThinkingLevel) : fallback;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_BODY_KEYS = new Set(['model', 'messages', 'stream', 'stream_options']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
}

function validateExtraValue(value: unknown, depth: number, path: string): string | null {
  if (depth > 4) return `透传参数嵌套过深（${path}）`;
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return null;
  if (Array.isArray(value)) {
    if (value.length > 100) return `透传参数数组过长（${path}）`;
    for (let i = 0; i < value.length; i++) {
      const err = validateExtraValue(value[i], depth + 1, `${path}[${i}]`);
      if (err) return err;
    }
    return null;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > 60) return `透传参数键过多（${path}）`;
    for (const k of keys) {
      if (FORBIDDEN_KEYS.has(k)) return `透传参数包含非法键：${k}`;
      const err = validateExtraValue(value[k], depth + 1, path ? `${path}.${k}` : k);
      if (err) return err;
    }
    return null;
  }
  return `透传参数包含不支持的值类型（${path}）`;
}

/** Parse + validate the pass-through extra params JSON (must be a plain JSON object). */
export function parseExtraParams(json: string | undefined | null): { ok: true; params: Record<string, unknown> } | { ok: false; error: string } {
  if (json === undefined || json === null) return { ok: true, params: {} };
  const raw = String(json).trim();
  if (!raw) return { ok: true, params: {} };
  if (raw.length > 4000) return { ok: false, error: '透传附加参数 JSON 过长（上限 4000 字符）' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: `透传附加参数不是合法 JSON：${(err as Error)?.message || String(err)}` };
  }
  if (!isPlainObject(parsed)) return { ok: false, error: '透传附加参数必须是一个 JSON 对象（例如 {"reasoning_effort":"low"}）' };
  for (const k of Object.keys(parsed)) {
    if (FORBIDDEN_KEYS.has(k)) return { ok: false, error: `透传附加参数包含非法键：${k}` };
    if (RESERVED_BODY_KEYS.has(k)) return { ok: false, error: `透传附加参数不能覆盖保留字段：${k}` };
    const err = validateExtraValue(parsed[k], 0, k);
    if (err) return { ok: false, error: err };
  }
  return { ok: true, params: parsed };
}

/** Recursively clone plain JSON data into a prototype-safe object. */
function cloneSafe(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (Array.isArray(value)) return value.map((v) => cloneSafe(v, depth + 1));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = cloneSafe(value[k], depth + 1);
    }
    return out;
  }
  return value;
}

function mergeParams(base: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(base)) {
    if (!FORBIDDEN_KEYS.has(k) && !RESERVED_BODY_KEYS.has(k)) out[k] = cloneSafe(base[k]);
  }
  for (const k of Object.keys(extra)) {
    if (FORBIDDEN_KEYS.has(k) || RESERVED_BODY_KEYS.has(k)) continue;
    const prev = out[k];
    const next = extra[k];
    if (isPlainObject(prev) && isPlainObject(next)) out[k] = mergeParams(prev, next);
    else out[k] = cloneSafe(next);
  }
  return out;
}

export function detectThinkingFamily(t: ThinkingTarget): ThinkingFamily {
  const model = (t.model || '').trim().toLowerCase();
  const base = (t.baseUrl || '').toLowerCase();
  const preset = (t.presetId || '').trim().toLowerCase();
  if (/^deepseek/.test(model)) return 'deepseek';
  if (/^(glm|chatglm|zhipu)/.test(model) || /bigmodel\.cn|z\.ai/.test(base)) return 'glm';
  if (/^(kimi|moonshot)/.test(model)) return 'kimi';
  if (/^(qwen|qwq)/.test(model) || /dashscope/.test(base)) return 'qwen';
  if (preset === 'openrouter' || /openrouter\.ai/.test(base)) return 'openrouter';
  if (preset === 'ollama' || /:11434\b/.test(base)) return 'ollama';
  if (/^(gpt-|o[1-4](\b|-)|codex|chatgpt)/.test(model) || preset === 'openai') return 'openai';
  if (/^gemini/.test(model) || preset === 'gemini') return 'gemini';
  if (preset === 'anthropic-gateway' || /^claude/.test(model)) return 'anthropic';
  if (preset === 'deepseek') return 'deepseek';
  if (preset === 'kimi') return 'kimi';
  if (preset === 'openai') return 'openai';
  if (preset === 'gemini') return 'gemini';
  return 'unknown';
}

function isOpenAIReasoningModel(model: string): boolean {
  return /^(gpt-5|o1|o3|o4|codex)/.test(model);
}

function isGlmThinkingModel(model: string): boolean {
  // GLM-4.5 / 4.6 / 4.7 / GLM-5 and Z1 series support thinking.type; GLM-4 and earlier do not.
  return /^(glm-4\.[5-9]|glm-5|glm-z1)/.test(model);
}

function isKimiThinkingModel(model: string): boolean {
  return /kimi-k2-thinking|kimi-k2\.5|kimi-thinking|kimi-k2-thinking-turbo/.test(model);
}

function isQwenThinkingModel(model: string): boolean {
  return /^(qwen3|qwq)/.test(model);
}

function mapFamily(family: ThinkingFamily, level: ThinkingLevel, model: string): { applied: boolean; params: Record<string, unknown>; note: string; warnings: string[]; degraded: boolean } {
  const none = (note: string, warnings: string[] = [], degraded = false) => ({ applied: false, params: {} as Record<string, unknown>, note, warnings, degraded });

  if (level === 'auto') return none('auto：不附加思考参数，由提供商按模型默认设置决定');

  switch (family) {
    case 'deepseek': {
      if (level === 'off') {
        return { applied: true, params: { thinking: { type: 'disabled' } }, note: 'DeepSeek：thinking.type = disabled', warnings: [], degraded: false };
      }
      return {
        applied: true,
        params: { thinking: { type: 'enabled' } },
        note: 'DeepSeek：thinking.type = enabled',
        warnings: ['DeepSeek 只支持开/关思考，不支持低/中/高分档：已按「开启思考」处理'],
        degraded: true,
      };
    }
    case 'openai': {
      if (!isOpenAIReasoningModel(model)) {
        if (level === 'off') return none('该 OpenAI 模型不是推理模型，无需思考参数');
        return none('该 OpenAI 模型不是推理模型，不发送 reasoning_effort（发送会被接口拒绝）', ['非推理模型不支持思考深度设置'], true);
      }
      const floor = /^gpt-5|^o4|^codex/.test(model) ? 'minimal' : 'low';
      const effort = level === 'off' ? floor : level;
      return {
        applied: true,
        params: { reasoning_effort: effort },
        note: `OpenAI 推理模型：reasoning_effort = ${effort}`,
        warnings: level === 'off' ? [`OpenAI 推理模型通常无法完全关闭思考，off 已映射为最低档「${floor}」`] : [],
        degraded: level === 'off',
      };
    }
    case 'openrouter': {
      if (level === 'off') {
        return { applied: true, params: { reasoning: { enabled: false } }, note: 'OpenRouter：reasoning.enabled = false', warnings: [], degraded: false };
      }
      return { applied: true, params: { reasoning: { effort: level } }, note: `OpenRouter：reasoning.effort = ${level}`, warnings: [], degraded: false };
    }
    case 'gemini': {
      if (level === 'off') {
        return none('Gemini（OpenAI 兼容接口）没有可靠的关闭思考参数，未发送思考参数', ['Gemini 未能关闭思考：接口未提供可靠的关闭开关'], true);
      }
      return { applied: true, params: { reasoning_effort: level }, note: `Gemini（OpenAI 兼容）：reasoning_effort = ${level}`, warnings: [], degraded: false };
    }
    case 'glm': {
      if (!isGlmThinkingModel(model)) {
        return none('该 GLM 模型（如 glm-4 / glm-4-air）不支持 thinking 参数，未发送', ['GLM 4.5 之前的模型不支持思考开关'], true);
      }
      if (level === 'off') return { applied: true, params: { thinking: { type: 'disabled' } }, note: 'GLM：thinking.type = disabled', warnings: [], degraded: false };
      return {
        applied: true,
        params: { thinking: { type: 'enabled' } },
        note: 'GLM：thinking.type = enabled',
        warnings: ['GLM 只支持开/关思考，不支持低/中/高分档：已按「开启思考」处理'],
        degraded: true,
      };
    }
    case 'kimi': {
      if (!isKimiThinkingModel(model)) {
        return none('该 Kimi 模型不是思考模型（如 moonshot-v1 / kimi-k2-instruct），未发送思考参数', ['该 Kimi 模型不支持思考开关'], true);
      }
      if (level === 'off') return { applied: true, params: { thinking: { type: 'disabled' } }, note: 'Kimi：thinking.type = disabled', warnings: [], degraded: false };
      return {
        applied: true,
        params: { thinking: { type: 'enabled' } },
        note: 'Kimi：thinking.type = enabled',
        warnings: ['Kimi 只支持开/关思考，不支持低/中/高分档：已按「开启思考」处理'],
        degraded: true,
      };
    }
    case 'qwen': {
      if (!isQwenThinkingModel(model)) {
        return none('该 Qwen 模型（qwen2.5 等）不支持 enable_thinking，未发送', ['Qwen3 / QwQ 之前的模型不支持思考开关'], true);
      }
      if (level === 'off') return { applied: true, params: { enable_thinking: false }, note: 'Qwen：enable_thinking = false', warnings: [], degraded: false };
      return {
        applied: true,
        params: { enable_thinking: true },
        note: 'Qwen：enable_thinking = true',
        warnings: ['Qwen 只支持 enable_thinking 开关，不支持低/中/高分档：已按「开启思考」处理'],
        degraded: true,
      };
    }
    case 'anthropic': {
      if (level === 'off') return { applied: true, params: { thinking: { type: 'disabled' } }, note: 'Claude 兼容网关：thinking.type = disabled', warnings: [], degraded: false };
      return {
        applied: true,
        params: { thinking: { type: 'enabled' } },
        note: 'Claude 兼容网关：thinking.type = enabled',
        warnings: [
          'Claude 原生 thinking 通常需要 budget_tokens 且小于 max_tokens；若网关报错，请用「透传附加参数 JSON」补充（如 {"thinking":{"type":"enabled","budget_tokens":4096}}）',
          'Claude 兼容网关不统一支持低/中/高分档：已按「开启思考」处理',
        ],
        degraded: true,
      };
    }
    case 'ollama': {
      if (level === 'off') return { applied: true, params: { think: false }, note: 'Ollama：think = false', warnings: [], degraded: false };
      return {
        applied: true,
        params: { think: true },
        note: 'Ollama：think = true',
        warnings: ['Ollama 的 think 是布尔开关，不支持低/中/高分档：已按「开启思考」处理'],
        degraded: true,
      };
    }
    default: {
      return none('未知模型族：未自动映射思考参数，可在「透传附加参数 JSON」中手动指定（例如 {"reasoning_effort":"low"}）', ['未知模型族：思考深度未自动映射'], true);
    }
  }
}

/** Apply the thinking level + optional pass-through params for one request. Throws ThinkingConfigError on invalid extra JSON. */
export function applyThinking(target: ThinkingTarget, level: ThinkingLevel, extraJson?: string): ThinkingApplyResult {
  const family = detectThinkingFamily(target);
  const model = (target.model || '').trim().toLowerCase();
  const mapped = mapFamily(family, level, model);
  const extraParsed = parseExtraParams(extraJson);
  if (!extraParsed.ok) throw new ThinkingConfigError(extraParsed.error);
  const params = Object.keys(extraParsed.params).length > 0 ? mergeParams(mapped.params, extraParsed.params) : mapped.params;
  const applied = mapped.applied || Object.keys(params).length > 0;
  const note = Object.keys(extraParsed.params).length > 0 ? `${mapped.note}；已合并透传附加参数 ${Object.keys(extraParsed.params).join(', ')}` : mapped.note;
  return { level, family, applied, params, note, warnings: mapped.warnings, degraded: mapped.degraded };
}
