import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentDeckHost } from '../core/host';
import { timingSafeStringEqual } from '../core/crypto';
import { randomToken } from '../core/util';
import { APP_VERSION } from '../core/presets';
import { resolveDataDir } from '../core/fs-atomic';

// AgentDeck Lite — pure Node web server (no Electron required).
// Serves the built renderer and exposes the same core actions over a token-protected localhost API.
// Note: isolated account web windows, cookie import/export and proxy isolation require the Electron desktop app.

function argValue(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

const PORT = Number(process.env.AGENTDECK_PORT || argValue('port') || 17860);
const BIND_HOST = '127.0.0.1';
// v0.4: relocatable data directory (env / --data-dir / pointer file), falls back safely.
const DEFAULT_DATA_DIR = path.join(os.homedir(), '.agentdeck');
const DATA_DIR_RESOLVED = resolveDataDir({
  defaultDir: DEFAULT_DATA_DIR,
  pointerFile: path.join(DEFAULT_DATA_DIR, 'data-dir.json'),
  envDir: process.env.AGENTDECK_DATA_DIR || argValue('data-dir'),
});
const DATA_DIR = DATA_DIR_RESOLVED.dataDir;
const RENDERER_DIR = path.resolve(__dirname, '../renderer');
const API_TOKEN = randomToken(16);
const MAX_BODY = 8 * 1024 * 1024;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
};

async function main(): Promise<void> {
  if (!fs.existsSync(path.join(RENDERER_DIR, 'index.html'))) {
    console.error('[AgentDeck Lite] 找不到前端构建产物 dist/renderer/index.html，请先运行 `npm run build:web`。');
    process.exit(1);
  }

  const host = new AgentDeckHost({
    dataFile: path.join(DATA_DIR, 'agentdeck.json'),
    imagesDir: path.join(DATA_DIR, 'images'),
    info: {
      isElectron: false,
      platform: process.platform,
      defaultDataDir: DEFAULT_DATA_DIR,
      pointerFile: path.join(DEFAULT_DATA_DIR, 'data-dir.json'),
      dataDirSource: DATA_DIR_RESOLVED.source,
    },
    hooks: {
      openAccountWeb: () => ({
        ok: false,
        message: '当前为 Node 浏览器模式（AgentDeck Lite）：隔离网页窗口需在桌面版使用；请复制账号网址到浏览器打开，或安装桌面版。',
      }),
    },
  });
  await host.resumeMcpIfEnabled();
  await host.resumeGatewayIfEnabled();
  const mcpStatus = (await host.dispatch('mcp.status', {})) as { running: boolean; url?: string };
  const mcpPort = (mcpStatus as unknown as { port?: number })?.port ?? host.store.get().settings.mcpPort;
  const mcpToken = host.store.get().settings.mcpToken;

  const injectToken = `<script>window.__AGENTDECK__=${JSON.stringify({ token: API_TOKEN, isElectron: false, nodeMode: true, version: APP_VERSION })};</script>`;

  const server = http.createServer((req, res) => {
    const sendJson = (status: number, body: unknown) => {
      const payload = JSON.stringify(body);
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(payload) });
      res.end(payload);
    };
    const url = new URL(req.url || '/', `http://${BIND_HOST}:${PORT}`);
    const pathname = decodeURIComponent(url.pathname);

    // Reject foreign Host headers (DNS rebinding) — only loopback access is allowed.
    const hostHeader = (req.headers.host || '').toLowerCase();
    const hostOk = hostHeader === `127.0.0.1:${PORT}` || hostHeader === `localhost:${PORT}` || hostHeader === `[::1]:${PORT}`;
    if (!hostOk) {
      sendJson(403, { ok: false, error: 'Forbidden host' });
      return;
    }

    if (pathname === '/api/action' && req.method === 'POST') {
      const token = String(req.headers['x-agentdeck-token'] || '');
      if (!timingSafeStringEqual(token, API_TOKEN)) {
        sendJson(401, { ok: false, error: '未授权的本地请求（token 无效）' });
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      req.on('data', (c: Buffer) => {
        total += c.length;
        if (total > MAX_BODY) {
          sendJson(413, { ok: false, error: 'Payload too large' });
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        void (async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { type?: string; payload?: Record<string, unknown> };
            if (!body.type) throw new Error('缺少 type');
            const result = await host.dispatch(body.type, body.payload || {});
            sendJson(200, { ok: true, result });
          } catch (err) {
            sendJson(400, { ok: false, error: (err as Error)?.message || String(err) });
          }
        })();
      });
      return;
    }

    if (pathname === '/api/events' && req.method === 'GET') {
      const token = url.searchParams.get('token') || '';
      if (!timingSafeStringEqual(token, API_TOKEN)) {
        sendJson(401, { ok: false, error: '未授权的本地请求（token 无效）' });
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      res.write(': connected\n\n');
      const onChat = (ev: unknown) => {
        res.write(`event: chat\ndata: ${JSON.stringify(ev)}\n\n`);
      };
      host.on('chat:event', onChat);
      const heartbeat = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => {
        clearInterval(heartbeat);
        host.off('chat:event', onChat);
      });
      return;
    }

    // --- static renderer ---
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(405, { ok: false, error: 'Method Not Allowed' });
      return;
    }
    let rel = pathname === '/' ? '/index.html' : pathname;
    let file = path.resolve(RENDERER_DIR, '.' + rel);
    if (!file.startsWith(RENDERER_DIR + path.sep) && file !== RENDERER_DIR) {
      sendJson(403, { ok: false, error: 'Forbidden' });
      return;
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      // SPA fallback
      file = path.join(RENDERER_DIR, 'index.html');
      rel = '/index.html';
    }
    const ext = path.extname(file).toLowerCase();
    let content = fs.readFileSync(file);
    if (rel === '/index.html') {
      content = Buffer.from(content.toString('utf8').replace('</head>', `${injectToken}</head>`), 'utf8');
    }
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': content.length,
      'Cache-Control': rel === '/index.html' ? 'no-store' : 'public, max-age=3600',
    });
    res.end(req.method === 'HEAD' ? undefined : content);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, BIND_HOST, () => resolve());
  });
  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : PORT;

  console.log(`\n  AgentDeck Lite (Node 模式) 已启动: http://${BIND_HOST}:${actualPort}`);
  console.log(`  数据目录: ${DATA_DIR}${DATA_DIR_RESOLVED.source !== 'default' ? `（来源：${DATA_DIR_RESOLVED.source}）` : ''}`);
  if (DATA_DIR_RESOLVED.warning) console.log(`  ⚠️ ${DATA_DIR_RESOLVED.warning}`);
  console.log(`  本地 MCP (${mcpStatus.running ? '运行中' : '未启动'}): ${mcpStatus.running ? `http://127.0.0.1:${mcpPort}/mcp · token: ${mcpToken}` : '可在「设置 → 本地 MCP」中开启'}`);
  console.log('  提示：账号隔离网页窗口、Cookie 导入导出与代理隔离请使用桌面版（npm run dev / 安装包）。\n');

  const shutdown = () => {
    server.close(() => {
      void host.dispose().finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[AgentDeck Lite] 启动失败:', err);
  process.exit(1);
});
