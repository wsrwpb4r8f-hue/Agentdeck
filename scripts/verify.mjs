// End-to-end smoke test for the built Node-mode server (AgentDeck Lite): spawns dist/server/server.cjs,
// exercises the token-protected API, quota auto-switch, backup export, SSE stream and local MCP server.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverFile = path.join(root, 'dist/server/server.cjs');
const rendererIndex = path.join(root, 'dist/renderer/index.html');

function assert(cond, msg) {
  if (!cond) {
    console.error('verify: FAILED —', msg);
    process.exitCode = 1;
    throw new Error(msg);
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(base, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(`${base}/`);
      if (res.ok) return await res.text();
    } catch {
      /* not ready */
    }
    await sleep(150);
  }
  throw new Error('server did not start');
}

async function main() {
  for (const f of [serverFile, rendererIndex]) assert(fs.existsSync(f), `missing build artifact ${path.relative(root, f)} (run npm run build && node scripts/build-server.mjs)`);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-verify-'));
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [serverFile], {
    env: { ...process.env, AGENTDECK_PORT: String(port), AGENTDECK_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (d) => (logs += d.toString()));
  child.stderr.on('data', (d) => (logs += d.toString()));

  try {
    const html = await waitForServer(base);
    const m = /window\.__AGENTDECK__=(\{.*?\});<\/script>/.exec(html);
    assert(m, 'index.html must inject the local API token');
    const meta = JSON.parse(m[1]);
    assert(meta.isElectron === false && meta.token && meta.token.length >= 16, 'injected meta must contain a local token');
    assert(html.includes('<div id="root">'), 'index.html must serve the React root');
    const token = meta.token;

    // unauthorized requests are rejected
    const noAuth = await fetch(`${base}/api/action`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'state.get' }) });
    assert(noAuth.status === 401, 'API action without token must return 401');

    const action = async (type, payload = {}) => {
      const res = await fetch(`${base}/api/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-AgentDeck-Token': token },
        body: JSON.stringify({ type, payload }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(`${type} failed: ${json.error || res.status}`);
      return json.result;
    };

    const st = await action('state.get');
    assert(st.info.version === '0.4.0' && st.info.isElectron === false, 'state.get must report version 0.4.0 / node mode');
    assert(Array.isArray(st.state.templates) && st.state.templates.length === 5, '5 builtin templates must be seeded');
    assert(st.state.imageChannels.length >= 4, 'image channel presets must be seeded');
    console.log('verify: ✓ static renderer + token-protected API + default state');

    // accounts + quota fusion + auto-switch (web account mode)
    const addAcc = (name, remaining, total, resetH) =>
      action('account.save', {
        account: {
          name,
          platformId: 'muse',
          url: 'https://muse.ai',
          quotaRemaining: remaining,
          quotaTotal: total,
          quotaUnit: '次',
          quotaResetAt: resetH ? new Date(Date.now() + resetH * 3600_000).toISOString() : null,
        },
      });
    const a = (await addAcc('Muse A', 95, 100, 5)).account;
    const b = (await addAcc('Muse B', 60, 100, 1)).account;
    const c = (await addAcc('Muse C', 80, 100, 3)).account;
    assert(a.id.startsWith('acc_') && b.id !== a.id, 'account.save must create unique accounts');

    const fuse = (await action('state.get')).quotaSummary;
    assert(fuse.length === 1 && fuse[0].platformId === 'muse' && fuse[0].totalRemaining === 235 && fuse[0].totalCapacity === 300, 'quota fusion must aggregate accounts per platform');

    const sw = await action('account.markExhausted', { id: a.id, reason: '额度已用完' });
    assert(sw.switch.ok && sw.switch.to.id === c.id && sw.switch.message.includes('已从「Muse A」自动切换至「Muse C」'), 'markExhausted must auto-switch to the best remaining account (C)');
    const sw2 = await action('account.autoSwitch', { platformId: 'muse', fromId: c.id, manual: true, reason: '手动切换' });
    assert(sw2.ok && sw2.to.id === b.id, 'manual autoSwitch must pick the next usable account (B)');
    console.log('verify: ✓ quota fusion + web-account auto-switch');

    // provider + redacted backup
    const prov = await action('provider.save', { provider: { name: 'OpenAI', presetId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-verify-secret-123', model: 'gpt-4o-mini' } });
    assert(prov.provider.id.startsWith('pr_'), 'provider.save must create endpoint');
    const backup = await action('backup.export', { includeSecrets: false });
    assert(backup.text.includes('agentdeck-backup') && !backup.text.includes('sk-verify-secret-123'), 'redacted backup must not contain API keys');
    const enc = await action('backup.export', { includeSecrets: true, password: 'verify-pass-123' });
    assert(enc.encrypted && !enc.text.includes('sk-verify-secret-123') && !enc.text.includes('Muse A'), 'encrypted backup must not contain plaintext secrets');
    const restored = await action('backup.import', { text: enc.text, password: 'verify-pass-123', mode: 'merge' });
    assert(restored.ok && restored.summary.accountsUpdated === 3, 'encrypted backup must decrypt and merge');
    console.log('verify: ✓ redacted + AES-256-GCM encrypted backup round-trip');

    // notes & templates
    const note = await action('note.save', { note: { title: 'verify note', content: 'hello **world**' } });
    assert(note.note.id.startsWith('note_'), 'note.save must create note');
    const tpl = await action('template.save', { template: { name: 'verify tpl', content: 'Q: {{input}}' } });
    assert(tpl.template.id.startsWith('tpl_'), 'template.save must create template');
    console.log('verify: ✓ notes + templates');

    // ----- v0.2 / v0.3: quota probe honesty, ratings, usage ledger, scheduler, diagnostics -----
    const qManual = await action('quota.refresh', { accountId: a.id });
    assert(qManual.ok === false && qManual.status === 'manual', 'quota.refresh must report manual mode honestly for unconfigured accounts');
    const nativeAcc = (await action('account.save', {
      account: { name: 'Probe Native', platformId: 'muse', url: 'https://muse.ai', quotaRemaining: null, quotaTotal: null, quotaUnit: '次', quotaProbe: { adapterId: 'probe-muse' } },
    })).account;
    const qUnsupported = await action('quota.refresh', { accountId: nativeAcc.id });
    assert(qUnsupported.status === 'unsupported' && qUnsupported.supported === false, 'native platform probes must report unsupported (never fabricated)');
    await action('account.save', {
      account: {
        name: 'Probe Acc',
        platformId: 'muse',
        url: 'https://muse.ai',
        quotaRemaining: 1,
        quotaTotal: 10,
        quotaUnit: '次',
        quotaProbe: { adapterId: 'http-json', url: 'https://probe.invalid/quota', remainingPath: 'data.remaining' },
      },
    });
    const qFail = await action('quota.refreshAll', {});
    assert(qFail.total === 5 && qFail.manual === 3 && qFail.unsupported === 1 && qFail.failed === 1, 'quota.refreshAll must summarize manual/unsupported/failed honestly');
    console.log('verify: ✓ quota probe runner (manual / unsupported / failure paths)');

    const rating = await action('rating.save', { rating: { runId: 'verify_run', participant: 'p0', providerId: prov.provider.id, providerName: 'OpenAI', model: 'gpt-4o-mini', stage: 'broadcast', label: 'OpenAI · gpt-4o-mini', mode: 'broadcast', prompt: 'q', text: 'answer', stars: 4, favorite: true, tags: ['准确'] } });
    assert(rating.ok && rating.rating.stars === 4 && rating.rating.favorite === true, 'rating.save must persist stars/favorite/tags');
    const stR = await action('state.get');
    assert(stR.state.ratings.length === 1 && stR.state.ratings[0].tags[0] === '准确', 'ratings must be stored in local state');
    console.log('verify: ✓ answer ratings / tags / favorites');

    // local mock LLM (SSE with usage) to verify ledger + scheduler + diagnostics end-to-end
    const llmPort = await freePort();
    const llmServer = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'mock-model' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'mock reply' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } })}\n\n`);
          res.write('data: [DONE]\n\n');
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((r) => llmServer.listen(llmPort, '127.0.0.1', () => r()));
    let mockLlmOk = true;
    try {
      const mockProv = await action('provider.save', { provider: { name: 'Local Mock LLM', presetId: 'custom', baseUrl: `http://127.0.0.1:${llmPort}/v1`, apiKey: 'sk-mock-secret-verify-987654', model: 'mock-model', group: 'verify' } });
      const mockPid = mockProv.provider.id;
      const chatReqId = 'req_verify_1';
      await action('chat.start', { request: { requestId: chatReqId, mode: 'broadcast', prompt: 'VERIFY_SECRET_PROMPT_TEXT', targets: [{ providerId: mockPid }] } });
      let ledgerEntry = null;
      for (let i = 0; i < 40 && !ledgerEntry; i++) {
        await sleep(100);
        const s = await action('state.get');
        ledgerEntry = s.state.usageLedger.find((e) => e.requestId === chatReqId);
      }
      assert(ledgerEntry && ledgerEntry.usageAvailable === true && ledgerEntry.totalTokens === 7 && ledgerEntry.mode === 'broadcast', 'chat call must record real returned usage in the local ledger');
      const usageSum = await action('usage.summary', {});
      assert(usageSum.summary.total.calls >= 1 && usageSum.summary.total.totalTokens >= 7, 'usage.summary must aggregate ledger totals');
      console.log('verify: ✓ usage ledger + cost summary (real usage only)');

      const sch = await action('schedule.save', { task: { name: 'Verify Daily', prompt: 'Summarize: {{input}}', input: 'VERIFY_INPUT', providerIds: [mockPid], mode: 'broadcast', rule: { type: 'daily', time: '09:00' } } });
      assert(sch.ok && sch.task.nextRunAt, 'schedule.save must compute nextRunAt');
      const ran = await action('schedule.runNow', { id: sch.task.id });
      assert(ran.ok && ran.run.ok && ran.run.noteId, 'schedule.runNow must run and save a note');
      const stS = await action('state.get');
      assert(stS.state.notes.some((n) => n.source === '定时任务' && n.content.includes('mock reply')), 'scheduled task result must be saved into local Notes');
      assert(stS.state.scheduleRuns.length === 1, 'schedule run history must be recorded');
      await action('schedule.toggle', { id: sch.task.id, enabled: false });
      console.log('verify: ✓ scheduled task (run now → note + history, pause)');

      const diag = await action('diagnostics.export', {});
      assert(diag.text.includes('"kind": "agentdeck-diagnostics"'), 'diagnostics.export must return a JSON report');
      assert(!diag.text.includes('sk-verify-secret-123') && !diag.text.includes('sk-mock-secret-verify-987654') && !diag.text.includes('VERIFY_SECRET_PROMPT_TEXT') && !diag.text.includes('VERIFY_INPUT'), 'diagnostics export must not leak API keys or prompts');
      JSON.parse(diag.text);
      console.log('verify: ✓ redacted diagnostic export');

      const plugDenied = await action('plugin.run', { id: 'quota-formatter' });
      assert(plugDenied.ok === false && /未启用/.test(plugDenied.error), 'plugins must be disabled by default');
      await action('plugin.setEnabled', { id: 'word-counter', enabled: true });
      const plugRan = await action('plugin.run', { id: 'word-counter', input: 'one two three' });
      assert(plugRan.ok && plugRan.output.words === 3, 'enabled built-in plugin must run in the vm sandbox');
      console.log('verify: ✓ local plugin sandbox (disabled by default)');
    } finally {
      mockLlmOk = true;
      await new Promise((r) => llmServer.close(() => r()));
    }
    void mockLlmOk;

    // SSE events endpoint
    const ac = new AbortController();
    const sseRes = await fetch(`${base}/api/events?token=${token}`, { signal: ac.signal });
    assert(sseRes.ok && (sseRes.headers.get('content-type') || '').includes('text/event-stream'), 'SSE endpoint must stream events');
    const reader = sseRes.body.getReader();
    const first = await Promise.race([reader.read(), sleep(2000).then(() => null)]);
    assert(first && new TextDecoder().decode(first.value).includes('connected'), 'SSE endpoint must send an initial comment');
    ac.abort();
    console.log('verify: ✓ SSE event stream');

    // local MCP server via the host
    const mcpPort = await freePort();
    const mcp = await action('mcp.start', { port: mcpPort });
    assert(mcp.running && mcp.port === mcpPort && mcp.url === `http://127.0.0.1:${mcpPort}/mcp`, 'mcp.start must expose the local endpoint');
    const mcpToken = mcp.token;
    const mcpNoAuth = await fetch(mcp.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert(mcpNoAuth.status === 401, 'MCP must reject requests without bearer token');
    const rpc = async (method, params = {}) => {
      const res = await fetch(mcp.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${mcpToken}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    };
    const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
    assert(init.json.result.serverInfo.name === 'agentdeck' && init.json.result.protocolVersion === '2025-06-18', 'MCP initialize must succeed');
    const tools = await rpc('tools/list');
    assert(tools.json.result.tools.length === 11, 'MCP must expose 11 tools (v0.4: + pick_account / forecast_quota / search_knowledge)');
    const accountsCall = await rpc('tools/call', { name: 'agentdeck_list_accounts', arguments: {} });
    const accountsText = accountsCall.json.result.content[0].text;
    assert(accountsText.includes('Muse A') && !accountsText.includes('sk-verify-secret-123') && !accountsText.includes('apiKey'), 'MCP list_accounts must return accounts without secrets');
    const providersCall = await rpc('tools/call', { name: 'agentdeck_list_providers', arguments: {} });
    assert(!providersCall.json.result.content[0].text.includes('sk-verify-secret-123'), 'MCP list_providers must never expose API keys');
    const fusionCall = await rpc('tools/call', { name: 'agentdeck_quota_fusion', arguments: {} });
    assert(fusionCall.json.result.content[0].text.includes('"totalRemaining"'), 'MCP quota_fusion tool must return aggregated quota');
    const usageCall = await rpc('tools/call', { name: 'agentdeck_usage_summary', arguments: {} });
    const usageText = usageCall.json.result.content[0].text;
    assert(usageText.includes('"total"') && usageText.includes('"calls"') && !usageText.includes('sk-verify-secret-123') && !usageText.includes('apiKey'), 'MCP usage_summary must return aggregates without secrets');
    const diagMcp = await action('diagnostics.export', {});
    assert(!diagMcp.text.includes(mcpToken), 'diagnostics export must not contain the MCP token');
    await action('mcp.stop', {});
    console.log('verify: ✓ local MCP server (auth, tools, secrets never exposed)');

    // data persisted to disk
    const dataFile = path.join(dataDir, 'agentdeck.json');
    assert(fs.existsSync(dataFile), 'data file must be persisted');
    const parsed = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
    assert(parsed.accounts.length === 5 && parsed.providers.length === 2 && parsed.providers[0].apiKey === 'sk-verify-secret-123', 'persisted data must contain accounts and local API key');
    console.log('verify: ✓ local persistence', dataFile);
    console.log('\nverify: ALL CHECKS PASSED (AgentDeck Lite / Node mode)');
  } catch (err) {
    console.error('verify: error:', err.message);
    console.error('--- server logs ---\n' + logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    if (!child.killed) child.kill('SIGKILL');
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
