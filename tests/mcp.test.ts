import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startMcpServer, type McpHandle } from '../src/core/mcp';
import type { Account, Note, PlatformQuotaSummary } from '../src/core/types';

const TOKEN = 'mcp-test-token-0123456789';

const accounts: Account[] = [
  {
    id: 'acc_m1',
    name: 'Muse 主力',
    platformId: 'muse',
    platformName: 'Muse',
    url: 'https://muse.ai',
    group: 'A',
    tags: ['主力'],
    proxy: 'http://user:supersecret@127.0.0.1:7890',
    quotaRemaining: 80,
    quotaTotal: 100,
    quotaUnit: '次',
    quotaResetAt: null,
    priority: true,
    note: '个人号',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'acc_m2',
    name: 'Muse 小号',
    platformId: 'muse',
    platformName: 'Muse',
    url: 'https://muse.ai',
    group: 'B',
    tags: [],
    proxy: '',
    quotaRemaining: 0,
    quotaTotal: 100,
    quotaUnit: '次',
    quotaResetAt: null,
    priority: false,
    note: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
];

const notes: Note[] = [
  { id: 'note_1', title: '购物对比', content: 'A 比 B 便宜 20 元，注意运费', source: 'ChatGPT', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'note_2', title: '周报', content: '本周完成额度看板', createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' },
];

const summary: PlatformQuotaSummary[] = [
  {
    platformId: 'muse',
    platformName: 'Muse',
    platformNameEn: 'Muse · Meta',
    color: '#7c5cff',
    accountCount: 2,
    usableCount: 1,
    lowCount: 0,
    emptyCount: 1,
    dueCount: 0,
    unknownCount: 0,
    totalRemaining: 80,
    totalCapacity: 200,
    percent: 40,
    unit: '次',
    nextResetAt: null,
    nextResetMs: null,
    accounts: [],
  },
];

let mcp: McpHandle;
let base = '';

beforeAll(async () => {
  mcp = await startMcpServer({
    token: TOKEN,
    host: '127.0.0.1',
    port: 0,
    getAccounts: () => accounts,
    getQuotaSummary: () => summary,
    getProviders: () => [
      { id: 'pr_1', name: 'OpenAI', presetId: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1', coolingDown: false },
    ],
    getNotes: () => notes,
    getUsageSummary: () => ({
      summary: { total: { calls: 2, callsWithUsage: 1, callsMissingUsage: 1, totalTokens: 12, estimatedCost: 0.001 }, today: {}, last7Days: {}, month: {} },
      alerts: [],
    }),
    runBroadcast: async (args) => args.providerIds.map((id) => ({ providerId: id, providerName: 'OpenAI', model: 'gpt-4o-mini', text: `echo:${args.prompt}`, ms: 5 })),
  });
  base = `http://127.0.0.1:${mcp.port}`;
});

afterAll(async () => {
  await mcp.close();
});

async function rpc(body: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, json: json as Record<string, any>, text };
}

function rawRequest(opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port: mcp.port, method: opts.method || 'POST', path: opts.path || '/mcp', headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

const TOOLS = [
  'agentdeck_list_accounts',
  'agentdeck_quota_fusion',
  'agentdeck_list_providers',
  'agentdeck_list_notes',
  'agentdeck_get_note',
  'agentdeck_search_notes',
  'agentdeck_usage_summary',
  'agentdeck_run_broadcast',
  // v0.4 MCP 2.0 additions: account routing, drain forecast, local knowledge search
  'agentdeck_pick_account',
  'agentdeck_forecast_quota',
  'agentdeck_search_knowledge',
];

describe('local MCP server: security boundary', () => {
  it('requires the bearer token (401 with WWW-Authenticate)', async () => {
    const res = await fetch(`${base}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('Bearer');
    const wrong = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: 'Bearer wrong-token' });
    expect(wrong.status).toBe(401);
  });

  it('rejects non-loopback Host headers (DNS rebinding protection) and foreign Origins', async () => {
    const badHost = await rawRequest({
      headers: { Host: `evil.example:${mcp.port}`, Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(badHost.status).toBe(403);
    const badOrigin = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.example' });
    expect(badOrigin.status).toBe(403);
    const good = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: `http://127.0.0.1:${mcp.port}` });
    expect(good.status).toBe(200);
  });

  it('only exposes POST /mcp', async () => {
    const notFound = await rawRequest({ path: '/other', headers: { Host: `127.0.0.1:${mcp.port}`, Authorization: `Bearer ${TOKEN}` } });
    expect(notFound.status).toBe(404);
    const get = await rawRequest({ method: 'GET', headers: { Host: `127.0.0.1:${mcp.port}`, Authorization: `Bearer ${TOKEN}` } });
    expect(get.status).toBe(405);
  });

  it('speaks JSON-RPC 2.0: initialize, notifications, errors', async () => {
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(init.status).toBe(200);
    expect(init.json.result.protocolVersion).toBe('2025-06-18');
    expect(init.json.result.serverInfo.name).toBe('agentdeck');
    expect(init.json.result.capabilities.tools).toBeDefined();

    const fallback = await rpc({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } });
    expect(fallback.json.result.protocolVersion).toBe('2025-06-18');

    const notif = await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notif.status).toBe(202);
    expect(notif.text).toBe('');

    const unknownMethod = await rpc({ jsonrpc: '2.0', id: 3, method: 'does/not/exist' });
    expect(unknownMethod.json.error.code).toBe(-32601);

    const invalid = await rpc('not json');
    expect(invalid.status).toBe(400);
    expect(invalid.json.error.code).toBe(-32700);

    const batch = await rpc([
      { jsonrpc: '2.0', id: 'a', method: 'ping' },
      { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
    ]);
    expect(batch.status).toBe(200);
    expect(Array.isArray(batch.json)).toBe(true);
    expect(batch.json[0].result).toEqual({});
  });
});

describe('local MCP server: tools', () => {
  it('lists all safe tools with JSON schemas (v0.4: 11 tools)', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
    const tools = res.json.result.tools as Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
    expect(tools.map((t) => t.name)).toEqual(TOOLS);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe('object');
      const schemaText = JSON.stringify(t.inputSchema).toLowerCase();
      expect(schemaText).not.toContain('cookie');
      expect(schemaText).not.toContain('apikey');
    }
  });

  async function callTool(name: string, args: Record<string, unknown> = {}) {
    const res = await rpc({ jsonrpc: '2.0', id: 20, method: 'tools/call', params: { name, arguments: args } });
    const result = res.json.result as { content: Array<{ type: string; text: string }>; isError?: boolean };
    return { ...result, data: (() => { try { return JSON.parse(result.content[0].text); } catch { return null; } })() };
  }

  it('list_accounts returns sanitized metadata without secrets', async () => {
    const r = await callTool('agentdeck_list_accounts');
    expect(r.isError).toBeUndefined();
    expect(r.data.count).toBe(2);
    const text = r.content[0].text;
    expect(text).not.toContain('supersecret');
    expect(text).not.toContain('apiKey');
    expect(r.data.accounts[0]).toMatchObject({ id: 'acc_m1', name: 'Muse 主力', priority: true });
    expect(r.data.accounts[0].proxy).toBe('http://user:***@127.0.0.1:7890');
    expect(r.data.accounts[1].quota).toMatchObject({ state: 'empty', usable: false });
    const filtered = await callTool('agentdeck_list_accounts', { platformId: 'muse', group: 'A' });
    expect(filtered.data.count).toBe(1);
  });

  it('quota_fusion returns the platform aggregation', async () => {
    const r = await callTool('agentdeck_quota_fusion');
    expect(r.data.platforms[0]).toMatchObject({ platformId: 'muse', totalRemaining: 80, totalCapacity: 200, percent: 40, emptyCount: 1 });
  });

  it('list_providers never exposes API keys', async () => {
    const r = await callTool('agentdeck_list_providers');
    expect(r.data.providers[0]).toMatchObject({ id: 'pr_1', name: 'OpenAI', model: 'gpt-4o-mini' });
    expect(r.content[0].text).not.toContain('apiKey');
  });

  it('notes tools: list (metadata only), get, search', async () => {
    const list = await callTool('agentdeck_list_notes');
    expect(list.data.count).toBe(2);
    expect(list.data.notes[0].content).toBeUndefined();
    expect(list.content[0].text).not.toContain('运费');
    const get = await callTool('agentdeck_get_note', { id: 'note_1' });
    expect(get.data.content).toContain('运费');
    const missing = await callTool('agentdeck_get_note', { id: 'nope' });
    expect(missing.isError).toBe(true);
    const search = await callTool('agentdeck_search_notes', { query: '额度' });
    expect(search.data.count).toBe(1);
    expect(search.data.matches[0].id).toBe('note_2');
  });

  it('run_broadcast is a controlled action with validation', async () => {
    const ok = await callTool('agentdeck_run_broadcast', { prompt: '你好', providerIds: ['pr_1'] });
    expect(ok.isError).toBeUndefined();
    expect(ok.data.results[0].text).toBe('echo:你好');
    const empty = await callTool('agentdeck_run_broadcast', { prompt: '  ', providerIds: ['pr_1'] });
    expect(empty.isError).toBe(true);
    const badIds = await callTool('agentdeck_run_broadcast', { prompt: 'x', providerIds: [] });
    expect(badIds.isError).toBe(true);
  });

  it('returns -32602 for unknown tools', async () => {
    const res = await rpc({ jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'agentdeck_drop_database', arguments: {} } });
    expect(res.json.error.code).toBe(-32602);
  });

  it('returns isError when the host has no broadcast capability', async () => {
    const noBroadcast = await startMcpServer({
      token: TOKEN,
      port: 0,
      getAccounts: () => [],
      getQuotaSummary: () => [],
      getProviders: () => [],
      getNotes: () => [],
    });
    try {
      const res = await fetch(`http://127.0.0.1:${noBroadcast.port}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'agentdeck_run_broadcast', arguments: { prompt: 'hi', providerIds: ['p'] } } }),
      });
      const json = (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
      expect(json.result.isError).toBe(true);
      expect(json.result.content[0].text).toContain('未启用');
    } finally {
      await noBroadcast.close();
    }
  });
});
