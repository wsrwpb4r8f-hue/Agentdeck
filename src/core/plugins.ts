import vm from 'node:vm';
import type { PluginManifest, PluginRecord } from './types';

/**
 * Local plugin / script system (v0.3).
 *
 * - Plugins are local JS snippets stored in the local data file; DISABLED by default and require explicit opt-in.
 * - Execution uses Node `vm` with a restricted context (no fs / child_process / require / network), a strict
 *   timeout, and a static deny-list as defense-in-depth. `vm` is NOT an OS-level security boundary — only run
 *   plugins you have reviewed (documented in README).
 * - Supported permissions gate which read-only data is injected into the sandbox (`quota:read`, `usage:read`,
 *   `notes:read`, `text:transform`). Plugins cannot write to app state.
 */

export const PLUGIN_PERMISSIONS = ['quota:read', 'usage:read', 'notes:read', 'text:transform'] as const;
export type PluginPermission = (typeof PLUGIN_PERMISSIONS)[number];

export const PLUGIN_DEFAULT_TIMEOUT_MS = 500;
export const PLUGIN_MAX_TIMEOUT_MS = 2000;
export const PLUGIN_MAX_SOURCE_CHARS = 20_000;

export function validatePluginManifest(raw: unknown): { ok: true; manifest: PluginManifest } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, error: '插件 manifest 格式无效' };
  const r = raw as Record<string, unknown>;
  const id = String(r.id ?? '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,40}$/i.test(id)) return { ok: false, error: '插件 id 需为 2-41 位字母/数字/-/_' };
  const name = String(r.name ?? '').trim();
  if (!name) return { ok: false, error: '插件名称不能为空' };
  const version = String(r.version ?? '0.1.0').trim() || '0.1.0';
  const description = String(r.description ?? '').trim().slice(0, 500);
  const entry = String(r.entry ?? 'index.js').trim() || 'index.js';
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(entry)) return { ok: false, error: 'entry 文件名无效' };
  const permsRaw = Array.isArray(r.permissions) ? r.permissions : [];
  const permissions: string[] = [];
  for (const p of permsRaw) {
    const s = String(p).trim();
    if (!(PLUGIN_PERMISSIONS as readonly string[]).includes(s)) return { ok: false, error: `未知权限：${s}（支持：${PLUGIN_PERMISSIONS.join(', ')}）` };
    if (!permissions.includes(s)) permissions.push(s);
  }
  return { ok: true, manifest: { id, name, version, description, permissions, entry } };
}

const DENY_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\brequire\s*\(/, label: 'require()' },
  { re: /\bimport\s*\(/, label: 'import()' },
  { re: /\bprocess\b/, label: 'process' },
  { re: /\bchild_process\b/, label: 'child_process' },
  { re: /\bnode:(fs|child_process|net|http|https|vm|worker_threads)\b/, label: 'Node 内置模块' },
  { re: /\b(fetch|XMLHttpRequest|WebSocket)\s*\(/, label: '网络请求' },
  { re: /\bglobalThis\s*\.\s*process\b/, label: 'globalThis.process' },
  { re: /\beval\s*\(|\bnew\s+Function\s*\(/, label: 'eval / new Function' },
];

export function scanPluginSource(source: string): string | null {
  for (const p of DENY_PATTERNS) {
    if (p.re.test(source)) return `沙箱权限被拒绝：插件代码包含不允许的 ${p.label}`;
  }
  return null;
}

export interface PluginRunContext {
  quota?: unknown;
  usage?: unknown;
  notes?: unknown;
}

export interface PluginRunResult {
  ok: boolean;
  output?: unknown;
  error?: string;
  ms: number;
}

function sandboxContext(input: unknown, ctx: Record<string, unknown>): vm.Context {
  const safe: Record<string, unknown> = {
    Math,
    JSON,
    Date,
    String,
    Number,
    Boolean,
    Array,
    Object,
    RegExp,
    Map,
    Set,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    console: { log: () => undefined, warn: () => undefined, error: () => undefined },
    input,
    ctx,
  };
  return vm.createContext(safe);
}

function cloneSafe(value: unknown): unknown {
  if (value === undefined) return undefined;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    throw new Error('插件返回值无法序列化为 JSON（可能包含循环引用）');
  }
}

/** Execute an enabled plugin in a restricted vm context with a strict timeout. */
export function runPlugin(
  record: PluginRecord,
  input: unknown,
  data: PluginRunContext = {},
  opts: { timeoutMs?: number } = {},
): PluginRunResult {
  const started = Date.now();
  if (!record || !record.manifest) return { ok: false, error: '插件不存在', ms: 0 };
  if (record.enabled !== true) {
    return { ok: false, error: '插件未启用：本地插件默认禁用，请在插件面板中显式开启后再运行', ms: 0 };
  }
  const source = String(record.source || '');
  if (!source.trim()) return { ok: false, error: '插件源码为空', ms: 0 };
  if (source.length > PLUGIN_MAX_SOURCE_CHARS) return { ok: false, error: '插件源码过长', ms: 0 };
  const denied = scanPluginSource(source);
  if (denied) return { ok: false, error: denied, ms: 0 };

  const perms = record.manifest.permissions || [];
  const ctx: Record<string, unknown> = {};
  if (perms.includes('quota:read') && data.quota !== undefined) ctx.quota = data.quota;
  if (perms.includes('usage:read') && data.usage !== undefined) ctx.usage = data.usage;
  if (perms.includes('notes:read') && data.notes !== undefined) ctx.notes = data.notes;

  const timeout = Math.max(1, Math.min(PLUGIN_MAX_TIMEOUT_MS, opts.timeoutMs ?? PLUGIN_DEFAULT_TIMEOUT_MS));
  const wrapped = `(function () {\n  "use strict";\n  const fn = (${source});\n  if (typeof fn !== 'function') throw new Error('插件入口必须是一个函数表达式：(input, ctx) => ...');\n  return fn(input, ctx);\n})()`;
  try {
    const script = new vm.Script(wrapped, { filename: `plugin-${record.manifest.id}.js` });
    const context = sandboxContext(input, ctx);
    const raw = script.runInContext(context, { timeout, displayErrors: true });
    const output = cloneSafe(raw);
    return { ok: true, output, ms: Date.now() - started };
  } catch (err) {
    const e = err as Error;
    const msg = /timed out/i.test(e?.message || '') ? `插件执行超时（>${timeout}ms）` : e?.message || String(err);
    return { ok: false, error: msg, ms: Date.now() - started };
  }
}

/** Two harmless built-in example plugins (disabled by default — user must opt in). */
export function defaultBuiltinPlugins(ts = '2026-01-01T00:00:00.000Z'): PluginRecord[] {
  const quotaFormatter: PluginRecord = {
    manifest: {
      id: 'quota-formatter',
      name: '额度格式化器',
      version: '1.0.0',
      description: '把当前额度概览格式化为简洁文本清单（只读，示例插件）',
      permissions: ['quota:read'],
      entry: 'index.js',
    },
    source:
      "(function (input, ctx) {\n" +
      "  var q = (ctx && ctx.quota) || [];\n" +
      "  if (!q.length) return '暂无额度数据';\n" +
      "  return q.map(function (p) {\n" +
      "    var total = p.totalRemaining === null || p.totalRemaining === undefined ? '未知' : String(p.totalRemaining);\n" +
      "    return String(p.platformName || p.platformId) + ': ' + total + (p.totalCapacity ? '/' + p.totalCapacity : '') + ' ' + (p.unit || '') + ' · 可用 ' + (p.usableCount || 0) + '/' + (p.accountCount || 0);\n" +
      "  }).join('\\n');\n" +
      "})",
    enabled: false,
    builtin: true,
    createdAt: ts,
    updatedAt: ts,
  };
  const wordCounter: PluginRecord = {
    manifest: {
      id: 'word-counter',
      name: '文本统计器',
      version: '1.0.0',
      description: '统计输入文本的字符数、词数与行数（示例插件）',
      permissions: ['text:transform'],
      entry: 'index.js',
    },
    source:
      "(function (input) {\n" +
      "  var text = typeof input === 'string' ? input : String((input && input.text) || '');\n" +
      "  var chars = Array.from(text).length;\n" +
      "  var words = (text.trim().match(/[A-Za-z0-9_]+|[\\u4e00-\\u9fff]/g) || []).length;\n" +
      "  var lines = text ? text.split(/\\r?\\n/).length : 0;\n" +
      "  return { chars: chars, words: words, lines: lines };\n" +
      "})",
    enabled: false,
    builtin: true,
    createdAt: ts,
    updatedAt: ts,
  };
  return [quotaFormatter, wordCounter];
}
