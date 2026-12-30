import http from 'node:http';
import type { Account, Note, PlatformQuotaSummary } from './types';
import { timingSafeStringEqual } from './crypto';
import { APP_VERSION } from './presets';
import { evaluateQuota } from './quota';
import { maskProxyUrl } from './proxy';

export interface McpProviderMeta {
  id: string;
  name: string;
  presetId: string;
  model: string;
  baseUrl: string;
  disabled?: boolean;
  coolingDown?: boolean;
}

export interface McpBroadcastItem {
  providerId: string;
  providerName: string;
  model: string;
  text: string;
  error?: string;
  ms?: number;
  /** v0.4: transparent routing info (never contains keys / cookies / tokens). */
  selectedAccountId?: string;
  strategy?: string;
  failoverOccurred?: boolean;
  failoverReason?: string | null;
  ttftMs?: number | null;
  tps?: number | null;
  tpsSource?: string;
}

export interface McpConversationInfo {
  id: string;
  name: string;
  mcpToolIds: string[];
}

export interface McpSideThreadInfo {
  toolName: string;
  conversationId?: string | null;
  ok: boolean;
  summary: string;
  selectedAccountId?: string | null;
  selectedAccountName?: string | null;
  strategy?: string | null;
  failoverOccurred?: boolean;
  failoverReason?: string | null;
  ms?: number;
  requestIds?: string[];
}

export interface McpServerOptions {
  token: string;
  host?: string;
  port?: number;
  version?: string;
  getAccounts: () => Account[];
  getQuotaSummary: () => PlatformQuotaSummary[];
  getProviders: () => McpProviderMeta[];
  getNotes: () => Note[];
  /** v0.2: read-only usage summary (aggregates only, zero secrets). */
  getUsageSummary?: () => { summary: unknown; alerts: unknown[] };
  runBroadcast?: (args: { prompt: string; providerIds: string[]; systemPrompt?: string; strategy?: string; sessionId?: string }) => Promise<McpBroadcastItem[]>;
  /** v0.4: per-conversation MCP tool toggles (returns null when the conversation does not exist). */
  getConversationTools?: (conversationId: string) => McpConversationInfo | null;
  /** v0.4: create an isolated side-thread for each MCP tool call; returns its id. */
  createSideThread?: (info: McpSideThreadInfo) => string;
  /** v0.4: account routing pick (returns routing metadata, no secrets). */
  pickAccount?: (args: { platformId: string; strategy?: string; sessionId?: string; fromAccountId?: string; excludeIds?: string[] }) => unknown;
  /** v0.4: drain forecasts (honest data-insufficient messages). */
  getForecasts?: () => unknown;
  /** v0.4: local knowledge base search. */
  searchKnowledge?: (args: { query: string; collectionIds?: string[]; limit?: number }) => unknown;
  now?: () => Date;
  warnPercent?: () => number;
}

export interface McpHandle {
  port: number;
  url: string;
  token: string;
  close: () => Promise<void>;
}

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY_BYTES = 1_000_000;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const TOOLS = [
  {
    name: 'agentdeck_list_accounts',
    description:
      '列出 AgentDeck 中的网页 AI 账号元数据（备注名、平台、分组、标签、额度状态、是否优先）。绝不会返回 Cookie、密码或 API Key。',
    inputSchema: {
      type: 'object',
      properties: {
        platformId: { type: 'string', description: '可选：按平台过滤，例如 muse / hark / chatgpt' },
        group: { type: 'string', description: '可选：按分组过滤' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'agentdeck_quota_fusion',
    description: '多账号额度融合总览：按平台聚合剩余额度 / 容量 / 可用账号数 / 最快重置时间，以及低额度与已用完账号列表。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'agentdeck_list_providers',
    description: '列出已配置的 OpenAI 兼容文本 API 端点（名称、模型、Base URL、是否冷却中），不返回 API Key。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'agentdeck_list_notes',
    description: '列出本地 Markdown 笔记的标题与元数据（不返回全文）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'agentdeck_get_note',
    description: '按 id 读取一篇本地笔记的完整 Markdown 内容。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '笔记 id' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'agentdeck_search_notes',
    description: '在本地笔记的标题与正文中搜索关键词，返回匹配的笔记摘要。',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: '搜索关键词' } },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'agentdeck_usage_summary',
    description:
      '只读用量账本摘要：调用次数、含/缺失 usage 的调用数、token 合计、按本地可编辑价格表估算的花费（仅估算）与预算告警。绝不返回 API Key、Cookie 或笔记正文。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'agentdeck_run_broadcast',
    description: '受控动作：把同一提示词并发发送给指定的多个已配置 API 端点，返回各模型的回答（会消耗对应 API 额度）。返回体包含 selectedAccountId、strategy、failoverOccurred、failoverReason 与 sideThreadId；绝不包含 Key / Cookie / Token。',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '提示词内容' },
        providerIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 8,
          description: '要并发的端点 id 列表（来自 agentdeck_list_providers）',
        },
        systemPrompt: { type: 'string', description: '可选系统提示词' },
        strategy: { type: 'string', enum: ['remaining_desc', 'soonest_reset', 'round_robin'], description: '可选：切号策略' },
        sessionId: { type: 'string', description: '可选：会话 ID（启用 Session Affinity 时保持固定路由）' },
      },
      required: ['prompt', 'providerIds'],
      additionalProperties: false,
    },
  },
  {
    name: 'agentdeck_pick_account',
    description:
      '按策略为指定平台挑选下一个可用网页 AI 账号：返回 selectedAccountId、selectedAccountName、strategy、failoverOccurred、failoverReason、sticky 与正序额度排行（剩余额度多的排在前面）。绝不返回 Cookie / 密码。',
    inputSchema: {
      type: 'object',
      properties: {
        platformId: { type: 'string', description: '平台 id，例如 muse / hark / chatgpt' },
        strategy: { type: 'string', enum: ['remaining_desc', 'soonest_reset', 'round_robin'], description: '可选：覆盖默认切号策略' },
        sessionId: { type: 'string', description: '可选：会话 ID（Session Affinity 黏性会话）' },
        fromAccountId: { type: 'string', description: '可选：当前账号 id（用于判断是否发生切号及原因）' },
        excludeIds: { type: 'array', items: { type: 'string' }, maxItems: 50, description: '可选：排除的账号 id' },
      },
      required: ['platformId'],
      additionalProperties: false,
    },
  },
  {
    name: 'agentdeck_forecast_quota',
    description: '额度消耗速率与耗尽时间预测（5h / 日 / 周窗口）：基于真实记录的额度快照估算；历史数据不足时诚实返回「数据不足，暂不预测」。',
    inputSchema: {
      type: 'object',
      properties: {
        platformId: { type: 'string', description: '可选：按平台过滤' },
        accountId: { type: 'string', description: '可选：只看某一个账号' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'agentdeck_search_knowledge',
    description: '在本地知识库（BM25 关键词检索）中搜索相关片段，返回文档名、所属集合、得分与片段，绝不返回无关文件。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        collectionIds: { type: 'array', items: { type: 'string' }, maxItems: 20, description: '可选：限定知识库集合 id' },
        limit: { type: 'number', description: '可选：返回条数（1-20，默认 5）' },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
];

export const MCP_TOOL_SUMMARY: Array<{ name: string; description: string }> = TOOLS.map((t) => ({ name: t.name, description: t.description }));

function sanitizeAccount(a: Account, warnPercent: number, now: Date) {
  return {
    id: a.id,
    name: a.name,
    platformId: a.platformId,
    platformName: a.platformName,
    group: a.group,
    tags: a.tags,
    url: a.url,
    proxy: a.proxy ? maskProxyUrl(a.proxy) : '',
    priority: a.priority === true,
    disabled: a.disabled === true,
    quota: evaluateQuota(a, warnPercent, now),
    note: a.note,
    lastOpenedAt: a.lastOpenedAt || null,
  };
}

function validateLoopbackHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.trim().toLowerCase();
  const allowed = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  if (allowed.includes(h)) return true;
  // Host without port is only valid if the server listens on 80 (never the case here).
  return false;
}

function validateOrigin(origin: string | undefined, port: number): boolean {
  if (!origin) return true;
  const o = origin.trim().toLowerCase();
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`].includes(o);
}

function rpcError(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function toolText(text: string, isError = false) {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
}

export async function startMcpServer(opts: McpServerOptions): Promise<McpHandle> {
  const host = opts.host || '127.0.0.1';
  const warnPercent = () => (opts.warnPercent ? opts.warnPercent() : 20);
  const now = () => (opts.now ? opts.now() : new Date());
  const version = opts.version || APP_VERSION;
  let boundPort = opts.port ?? 17861;

  const dispatchTool = async (name: string, args: Record<string, unknown>, allowedTools: string[] | null): Promise<{ content: Array<{ type: string; text: string }>; isError?: boolean }> => {
    const currentNow = now();
    const warn = warnPercent();
    if (allowedTools && !allowedTools.includes(name)) {
      return toolText(`工具 ${name} 未在当前对话中启用（按对话 MCP 开关：请到 AgentDeck 该对话的 MCP 工具开关中启用后再调用）`, true);
    }
    switch (name) {
      case 'agentdeck_list_accounts': {
        let accounts = opts.getAccounts();
        const platformId = typeof args.platformId === 'string' ? args.platformId.trim() : '';
        const group = typeof args.group === 'string' ? args.group.trim() : '';
        if (platformId) accounts = accounts.filter((a) => a.platformId === platformId);
        if (group) accounts = accounts.filter((a) => a.group === group);
        return toolText(JSON.stringify({ count: accounts.length, accounts: accounts.map((a) => sanitizeAccount(a, warn, currentNow)) }, null, 2));
      }
      case 'agentdeck_quota_fusion': {
        const summary = opts.getQuotaSummary();
        return toolText(
          JSON.stringify(
            {
              warnPercent: warn,
              platforms: summary.map((p) => ({
                platformId: p.platformId,
                platformName: p.platformName,
                accountCount: p.accountCount,
                usableCount: p.usableCount,
                lowCount: p.lowCount,
                emptyCount: p.emptyCount,
                totalRemaining: p.totalRemaining,
                totalCapacity: p.totalCapacity,
                percent: p.percent,
                unit: p.unit,
                nextResetAt: p.nextResetAt,
                accounts: p.accounts.map((a) => ({
                  accountId: a.accountId,
                  name: a.name,
                  priority: a.priority,
                  state: a.quota.state,
                  remaining: a.quota.remaining,
                  total: a.quota.total,
                  percent: a.quota.percent,
                  resetAt: a.quota.resetAt,
                  usable: a.quota.usable,
                })),
              })),
            },
            null,
            2,
          ),
        );
      }
      case 'agentdeck_list_providers': {
        const providers = opts.getProviders().map((p) => ({
          id: p.id,
          name: p.name,
          presetId: p.presetId,
          model: p.model,
          baseUrl: p.baseUrl,
          disabled: p.disabled === true,
          coolingDown: p.coolingDown === true,
        }));
        return toolText(JSON.stringify({ count: providers.length, providers }, null, 2));
      }
      case 'agentdeck_list_notes': {
        const notes = opts.getNotes().map((n) => ({
          id: n.id,
          title: n.title,
          source: n.source || '',
          updatedAt: n.updatedAt,
          chars: n.content.length,
        }));
        return toolText(JSON.stringify({ count: notes.length, notes }, null, 2));
      }
      case 'agentdeck_get_note': {
        const id = typeof args.id === 'string' ? args.id : '';
        const note = opts.getNotes().find((n) => n.id === id);
        if (!note) return toolText(`未找到笔记：${id}`, true);
        return toolText(JSON.stringify(note, null, 2));
      }
      case 'agentdeck_search_notes': {
        const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
        if (!query) return toolText('请提供非空的 query', true);
        const matches = opts
          .getNotes()
          .filter((n) => n.title.toLowerCase().includes(query) || n.content.toLowerCase().includes(query))
          .slice(0, 20)
          .map((n) => {
            const idx = n.content.toLowerCase().indexOf(query);
            const snippet = idx >= 0 ? n.content.slice(Math.max(0, idx - 60), idx + 140) : n.content.slice(0, 140);
            return { id: n.id, title: n.title, updatedAt: n.updatedAt, snippet };
          });
        return toolText(JSON.stringify({ query, count: matches.length, matches }, null, 2));
      }
      case 'agentdeck_usage_summary': {
        if (!opts.getUsageSummary) return toolText('当前宿主未提供用量摘要', true);
        try {
          const data = opts.getUsageSummary();
          return toolText(JSON.stringify(data, null, 2));
        } catch (err) {
          return toolText(`读取用量摘要失败：${(err as Error)?.message || String(err)}`, true);
        }
      }
      case 'agentdeck_run_broadcast': {
        const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
        if (!prompt) return toolText('prompt 不能为空', true);
        if (prompt.length > 8000) return toolText('prompt 过长（上限 8000 字符）', true);
        const idsRaw = args.providerIds;
        if (!Array.isArray(idsRaw) || idsRaw.length === 0 || !idsRaw.every((x) => typeof x === 'string')) {
          return toolText('providerIds 必须是非空字符串数组', true);
        }
        const providerIds = [...new Set(idsRaw as string[])].slice(0, 8);
        if (!opts.runBroadcast) return toolText('当前宿主未启用广播调用能力', true);
        const strategy = typeof args.strategy === 'string' ? args.strategy : undefined;
        const sessionId = typeof args.sessionId === 'string' ? args.sessionId.slice(0, 120) : undefined;
        try {
          const results = await opts.runBroadcast({
            prompt,
            providerIds,
            systemPrompt: typeof args.systemPrompt === 'string' ? args.systemPrompt.slice(0, 4000) : undefined,
            ...(strategy ? { strategy } : {}),
            ...(sessionId ? { sessionId } : {}),
          });
          const first = results.find((r) => !r.error);
          return toolText(
            JSON.stringify(
              {
                strategy: first?.strategy || null,
                failoverOccurred: results.some((r) => r.failoverOccurred === true),
                failoverReason: results.find((r) => r.failoverReason)?.failoverReason || null,
                results: results.map((r) => ({
                  providerId: r.providerId,
                  providerName: r.providerName,
                  model: r.model,
                  text: r.text,
                  ...(r.error ? { error: r.error } : {}),
                  ...(typeof r.ms === 'number' ? { ms: r.ms } : {}),
                  selectedAccountId: r.selectedAccountId || r.providerId,
                  strategy: r.strategy || null,
                  failoverOccurred: r.failoverOccurred === true,
                  failoverReason: r.failoverReason || null,
                  ...(r.ttftMs !== undefined ? { ttftMs: r.ttftMs } : {}),
                  ...(r.tps !== undefined ? { tps: r.tps } : {}),
                })),
              },
              null,
              2,
            ),
          );
        } catch (err) {
          return toolText(`广播失败：${(err as Error)?.message || String(err)}`, true);
        }
      }
      case 'agentdeck_pick_account': {
        const platformId = typeof args.platformId === 'string' ? args.platformId.trim() : '';
        if (!platformId) return toolText('platformId 不能为空', true);
        if (!opts.pickAccount) return toolText('当前宿主未提供账号选路能力', true);
        try {
          const res = opts.pickAccount({
            platformId,
            ...(typeof args.strategy === 'string' ? { strategy: args.strategy } : {}),
            ...(typeof args.sessionId === 'string' ? { sessionId: args.sessionId } : {}),
            ...(typeof args.fromAccountId === 'string' ? { fromAccountId: args.fromAccountId } : {}),
            ...(Array.isArray(args.excludeIds) ? { excludeIds: args.excludeIds.map((x) => String(x)) } : {}),
          });
          return toolText(JSON.stringify(res, null, 2));
        } catch (err) {
          return toolText(`选号失败：${(err as Error)?.message || String(err)}`, true);
        }
      }
      case 'agentdeck_forecast_quota': {
        if (!opts.getForecasts) return toolText('当前宿主未提供额度预测', true);
        try {
          const all = opts.getForecasts() as Array<{ accountId?: string; platformId?: string }>;
          const platformId = typeof args.platformId === 'string' ? args.platformId.trim() : '';
          const accountId = typeof args.accountId === 'string' ? args.accountId.trim() : '';
          const list = Array.isArray(all) ? all : [];
          const filtered = list.filter((f) => (!platformId || f.platformId === platformId) && (!accountId || f.accountId === accountId));
          return toolText(JSON.stringify({ count: filtered.length, note: '历史数据不足时返回「数据不足，暂不预测」，绝不编造预测值', forecasts: filtered }, null, 2));
        } catch (err) {
          return toolText(`读取额度预测失败：${(err as Error)?.message || String(err)}`, true);
        }
      }
      case 'agentdeck_search_knowledge': {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) return toolText('query 不能为空', true);
        if (!opts.searchKnowledge) return toolText('当前宿主未提供本地知识库', true);
        try {
          const res = opts.searchKnowledge({
            query,
            ...(Array.isArray(args.collectionIds) ? { collectionIds: args.collectionIds.map((x) => String(x)) } : {}),
            ...(typeof args.limit === 'number' && Number.isFinite(args.limit) ? { limit: Math.max(1, Math.min(20, Math.round(args.limit))) } : {}),
          });
          return toolText(JSON.stringify(res, null, 2));
        } catch (err) {
          return toolText(`知识库检索失败：${(err as Error)?.message || String(err)}`, true);
        }
      }
      default:
        return toolText(`未知工具：${name}`, true);
    }
  };

  const handleRpc = async (msg: JsonRpcRequest, conversation: McpConversationInfo | null, conversationId: string | null): Promise<JsonRpcResponse | null> => {
    const id = msg.id === undefined ? null : msg.id;
    const hasId = msg.id !== undefined && msg.id !== null;
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return hasId ? rpcError(id, -32600, 'Invalid Request') : null;
    }
    const method = msg.method;
    const params = (msg.params || {}) as Record<string, unknown>;
    const allowedTools = conversation ? conversation.mcpToolIds : null;

    if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
      return null;
    }
    if (method === 'initialize') {
      const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'agentdeck', version },
          instructions:
            'AgentDeck local MCP server. Read-only tools for accounts/quotas/notes/knowledge plus a controlled multi-model broadcast tool. Cookies and API keys are never exposed. Every call runs in its own side-thread.',
        },
      };
    }
    if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (method === 'tools/list') {
      const tools = allowedTools ? TOOLS.filter((t) => allowedTools.includes(t.name)) : TOOLS;
      return { jsonrpc: '2.0', id, result: { tools } };
    }
    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!TOOLS.some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
      if (allowedTools && !allowedTools.includes(name)) {
        return { jsonrpc: '2.0', id, result: toolText(`工具 ${name} 未在对话${conversation ? `「${conversation.name}」` : ''}中启用（按对话 MCP 开关）`, true) };
      }
      const toolArgs = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;
      const startedAt = Date.now();
      const result = await dispatchTool(name, toolArgs, allowedTools);
      const elapsed = Date.now() - startedAt;
      const rawText = result.content[0]?.text || '';
      let parsed: Record<string, unknown> | null = null;
      try {
        const p = JSON.parse(rawText);
        if (p && typeof p === 'object' && !Array.isArray(p)) parsed = p as Record<string, unknown>;
      } catch {
        /* plain-text tool output */
      }
      let sideThreadId: string | null = null;
      if (opts.createSideThread) {
        const routeSource = (parsed?.results as Array<Record<string, unknown>> | undefined)?.[0] || parsed || {};
        sideThreadId = opts.createSideThread({
          toolName: name,
          conversationId,
          ok: result.isError !== true,
          summary: result.isError ? `失败：${rawText.slice(0, 200)}` : parsed ? `${name} 返回 ${rawText.length} 字符` : rawText.slice(0, 160),
          selectedAccountId: typeof routeSource.selectedAccountId === 'string' ? routeSource.selectedAccountId : typeof parsed?.selectedAccountId === 'string' ? (parsed.selectedAccountId as string) : null,
          selectedAccountName: typeof parsed?.selectedAccountName === 'string' ? (parsed.selectedAccountName as string) : null,
          strategy: typeof parsed?.strategy === 'string' ? (parsed.strategy as string) : typeof routeSource.strategy === 'string' ? (routeSource.strategy as string) : null,
          failoverOccurred: parsed?.failoverOccurred === true || routeSource.failoverOccurred === true,
          failoverReason: (typeof parsed?.failoverReason === 'string' ? (parsed.failoverReason as string) : typeof routeSource.failoverReason === 'string' ? (routeSource.failoverReason as string) : null),
          ms: elapsed,
        });
      }
      let finalResult: { content: Array<{ type: string; text: string }>; isError?: boolean; _meta?: Record<string, unknown> } = result;
      if (sideThreadId) {
        if (parsed) {
          const withSide = { ...parsed, sideThreadId };
          finalResult = { ...result, content: [{ type: 'text', text: JSON.stringify(withSide, null, 2) }] };
        }
        finalResult = { ...finalResult, _meta: { sideThreadId } };
      }
      return { jsonrpc: '2.0', id, result: finalResult };
    }
    if (method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
    if (method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };
    return hasId ? rpcError(id, -32601, `Method not found: ${method}`) : null;
  };

  const server = http.createServer((req, res) => {
    const sendJson = (status: number, body: unknown, headers: Record<string, string> = {}) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': Buffer.byteLength(payload),
        ...headers,
      });
      res.end(payload);
    };

    const parsedUrl = new URL(req.url || '/', `http://${(opts.host || '127.0.0.1')}:${boundPort}`);
    const urlPath = parsedUrl.pathname;
    if (!validateLoopbackHost(req.headers.host, boundPort) || !validateOrigin(req.headers.origin, boundPort)) {
      sendJson(403, { error: 'Forbidden: invalid Host or Origin (DNS rebinding protection)' });
      return;
    }
    if (urlPath !== '/mcp') {
      sendJson(404, { error: 'Not found. MCP endpoint is POST /mcp' });
      return;
    }
    if (req.method === 'GET' || req.method === 'DELETE' || req.method === 'OPTIONS') {
      sendJson(405, { error: 'Method Not Allowed. Use POST /mcp with JSON-RPC 2.0' }, { Allow: 'POST' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(405, { error: 'Method Not Allowed' }, { Allow: 'POST' });
      return;
    }

    const auth = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(auth);
    if (!m || !timingSafeStringEqual(m[1].trim(), opts.token)) {
      sendJson(401, { error: 'Unauthorized: missing or invalid bearer token' }, { 'WWW-Authenticate': 'Bearer realm="agentdeck"' });
      return;
    }

    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        sendJson(413, { error: 'Payload Too Large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      void (async () => {
        let conversation: McpConversationInfo | null = null;
        const conversationId = parsedUrl.searchParams.get('conversation');
        if (conversationId) {
          conversation = opts.getConversationTools ? opts.getConversationTools(conversationId) : null;
          if (!conversation) {
            sendJson(404, { error: `Unknown conversation: ${conversationId}` });
            return;
          }
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          sendJson(400, rpcError(null, -32700, 'Parse error: invalid JSON'));
          return;
        }
        try {
          if (Array.isArray(parsed)) {
            if (parsed.length === 0) {
              sendJson(400, rpcError(null, -32600, 'Invalid Request: empty batch'));
              return;
            }
            const responses: JsonRpcResponse[] = [];
            for (const item of parsed) {
              if (item && typeof item === 'object') {
                const r = await handleRpc(item as JsonRpcRequest, conversation, conversationId);
                if (r) responses.push(r);
              } else {
                responses.push(rpcError(null, -32600, 'Invalid Request'));
              }
            }
            if (responses.length === 0) {
              res.writeHead(202, { 'Cache-Control': 'no-store' });
              res.end();
            } else {
              sendJson(200, responses);
            }
            return;
          }
          if (!parsed || typeof parsed !== 'object') {
            sendJson(400, rpcError(null, -32600, 'Invalid Request'));
            return;
          }
          const response = await handleRpc(parsed as JsonRpcRequest, conversation, conversationId);
          if (!response) {
            res.writeHead(202, { 'Cache-Control': 'no-store' });
            res.end();
          } else {
            sendJson(200, response);
          }
        } catch (err) {
          sendJson(500, rpcError(null, -32603, `Internal error: ${(err as Error)?.message || String(err)}`));
        }
      })();
    });
    req.on('error', () => {
      /* client disconnected */
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', (err) => reject(err));
    server.listen(opts.port ?? 17861, host, () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') boundPort = addr.port;
      resolve();
    });
  });

  return {
    port: boundPort,
    url: `http://${host}:${boundPort}/mcp`,
    token: opts.token,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
