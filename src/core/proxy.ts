import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { APP_VERSION } from './presets';

export type ProxyScheme = 'http' | 'https' | 'socks5';

export interface ParsedProxy {
  scheme: ProxyScheme;
  host: string;
  port: number;
  username?: string;
  password?: string;
  raw: string;
}

export class ProxyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProxyError';
  }
}

const DEFAULT_PORTS: Record<ProxyScheme, number> = { http: 80, https: 443, socks5: 1080 };

export function parseProxyUrl(input: string): ParsedProxy | null {
  const raw = (input || '').trim();
  if (!raw) return null;
  let s = raw;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new ProxyError('代理地址格式不正确（示例：http://user:pass@host:port 或 socks5://host:port）');
  }
  const proto = u.protocol.replace(':', '').toLowerCase();
  let scheme: ProxyScheme;
  if (proto === 'http' || proto === 'https') scheme = proto;
  else if (proto === 'socks5' || proto === 'socks5h' || proto === 'socks') scheme = 'socks5';
  else throw new ProxyError(`不支持的代理协议：${proto}`);
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new ProxyError('代理地址缺少主机名');
  const port = u.port ? Number(u.port) : DEFAULT_PORTS[scheme];
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ProxyError('代理端口无效（应为 1-65535）');
  return {
    scheme,
    host,
    port,
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    raw,
  };
}

export function maskProxyUrl(input: string): string {
  if (!input || !input.trim()) return '';
  try {
    const p = parseProxyUrl(input);
    if (!p) return '';
    const auth = p.username ? `${encodeURIComponent(p.username)}:***@` : '';
    const host = p.host.includes(':') ? `[${p.host}]` : p.host;
    return `${p.scheme}://${auth}${host}:${p.port}`;
  } catch {
    return input.replace(/:\/\/([^:@/]+):([^@/]+)@/, '://$1:***@');
  }
}

export function proxyHostPort(input: string): string {
  if (!input || !input.trim()) return '';
  try {
    const p = parseProxyUrl(input);
    if (!p) return '';
    return `${p.host}:${p.port}`;
  } catch {
    return '';
  }
}

export interface ElectronProxyConfig {
  mode: 'direct' | 'fixed_servers';
  proxyRules: string;
  proxyBypassRules: string;
}

/** Translate a proxy URL into Electron session.setProxy() config (credentials are handled via the login event). */
export function toElectronProxyConfig(parsed: ParsedProxy | null): ElectronProxyConfig {
  if (!parsed) return { mode: 'direct', proxyRules: '', proxyBypassRules: '' };
  const host = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host;
  return {
    mode: 'fixed_servers',
    proxyRules: `${parsed.scheme}://${host}:${parsed.port}`,
    proxyBypassRules: '<local>',
  };
}

// ---------- Connectivity probe (pure Node: works in Electron main and the Node server) ----------

export interface ProbeOptions {
  targetUrl?: string;
  timeoutMs?: number;
  /** Also return the raw response body (used for JSON geo lookups). */
  includeBody?: boolean;
}

export interface ProbeResult {
  ok: boolean;
  ms: number;
  via: 'direct' | 'proxy';
  target: string;
  exitIp?: string;
  status?: number;
  error?: string;
  body?: string;
}

export const DEFAULT_PROBE_TARGET = 'https://api.ipify.org/?format=json';

function buildHttpRequest(target: URL): Buffer {
  const path = `${target.pathname || '/'}${target.search || ''}`;
  const req =
    `GET ${path} HTTP/1.1\r\n` +
    `Host: ${target.host}\r\n` +
    `User-Agent: AgentDeck/${APP_VERSION}\r\n` +
    `Accept: application/json, text/plain, */*\r\n` +
    `Connection: close\r\n\r\n`;
  return Buffer.from(req, 'utf8');
}

function decodeChunked(buf: Buffer): Buffer {
  const out: Buffer[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const lineEnd = buf.indexOf('\r\n', offset);
    if (lineEnd < 0) break;
    const sizeLine = buf.subarray(offset, lineEnd).toString('utf8').split(';')[0].trim();
    const size = parseInt(sizeLine, 16);
    if (!Number.isFinite(size) || size === 0) break;
    const start = lineEnd + 2;
    const end = Math.min(start + size, buf.length);
    out.push(buf.subarray(start, end));
    offset = end + 2;
  }
  return Buffer.concat(out);
}

function parseHttpResponse(raw: Buffer): { status: number; headers: Record<string, string>; body: string } {
  const idx = raw.indexOf('\r\n\r\n');
  if (idx < 0) throw new Error('代理返回了无效的 HTTP 响应');
  const head = raw.subarray(0, idx).toString('utf8');
  const bodyBuf = raw.subarray(idx + 4);
  const lines = head.split('\r\n');
  const status = Number(lines[0].split(' ')[1]);
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  const chunked = (headers['transfer-encoding'] || '').toLowerCase().includes('chunked');
  const body = (chunked ? decodeChunked(bodyBuf) : bodyBuf).toString('utf8');
  return { status, headers, body };
}

function isSocksSuccess(code: number): boolean {
  return code === 0x00;
}

class SocketReader {
  private chunks: Buffer[] = [];
  private len = 0;
  private ended = false;
  private failure?: Error;
  private waiters: Array<() => void> = [];

  constructor(private socket: net.Socket, private timeoutMs: number) {
    socket.on('data', (d: Buffer) => {
      this.chunks.push(d);
      this.len += d.length;
      this.wake();
    });
    const finish = () => {
      this.ended = true;
      this.wake();
    };
    socket.on('end', finish);
    socket.on('close', finish);
    socket.on('error', (err: Error) => {
      this.failure = err;
      this.wake();
    });
  }

  private wake(): void {
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  private async waitUntil(pred: () => boolean): Promise<void> {
    const deadline = Date.now() + this.timeoutMs;
    while (!pred()) {
      if (this.failure) throw this.failure;
      if (this.ended) return;
      const remain = deadline - Date.now();
      if (remain <= 0) throw new Error('等待代理响应超时');
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiters = this.waiters.filter((w) => w !== onWake);
          reject(new Error('等待代理响应超时'));
        }, remain);
        const onWake = () => {
          clearTimeout(timer);
          resolve();
        };
        this.waiters.push(onWake);
      });
    }
  }

  async readExact(n: number): Promise<Buffer> {
    await this.waitUntil(() => this.len >= n || this.ended || !!this.failure);
    if (this.failure) throw this.failure;
    if (this.len < n) throw new Error('代理连接提前关闭');
    const all = Buffer.concat(this.chunks);
    const out = all.subarray(0, n);
    const rest = Buffer.from(all.subarray(n));
    this.chunks = rest.length ? [rest] : [];
    this.len = rest.length;
    return out;
  }

  async readUntilClose(): Promise<Buffer> {
    await this.waitUntil(() => this.ended || !!this.failure);
    if (this.failure) throw this.failure;
    const all = Buffer.concat(this.chunks);
    this.chunks = [];
    this.len = 0;
    return all;
  }
}

async function openHttpTunnel(proxy: ParsedProxy, destHost: string, destPort: number, timeoutMs: number, signal?: AbortSignal): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: `${destHost}:${destPort}` };
    if (proxy.username !== undefined) {
      const cred = Buffer.from(`${proxy.username}:${proxy.password || ''}`, 'utf8').toString('base64');
      headers['Proxy-Authorization'] = `Basic ${cred}`;
    }
    const mod = proxy.scheme === 'https' ? https : http;
    const req = mod.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${destHost}:${destPort}`,
      headers,
      timeout: timeoutMs,
      rejectUnauthorized: false,
    } as https.RequestOptions);
    const onAbort = () => req.destroy(new Error('已取消'));
    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('connect', (res, socket) => {
      signal?.removeEventListener('abort', onAbort);
      if (res.statusCode === 200) {
        socket.setTimeout(0);
        resolve(socket as net.Socket);
      } else {
        socket.destroy();
        reject(new Error(res.statusCode === 407 ? 'HTTP 代理认证失败（407）' : `HTTP 代理 CONNECT 失败（HTTP ${res.statusCode}）`));
      }
    });
    req.on('timeout', () => req.destroy(new Error('HTTP 代理连接超时')));
    req.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.end();
  });
}

export async function openSocks5Tunnel(proxy: ParsedProxy, destHost: string, destPort: number, timeoutMs: number, signal?: AbortSignal): Promise<net.Socket> {
  const socket = net.connect({ host: proxy.host, port: proxy.port });
  const onAbort = () => socket.destroy(new Error('已取消'));
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('SOCKS5 连接超时')), timeoutMs);
      socket.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    const reader = new SocketReader(socket, timeoutMs);
    const methods = proxy.username !== undefined ? [0x00, 0x02] : [0x00];
    socket.write(Buffer.from([0x05, methods.length, ...methods]));
    const greet = await reader.readExact(2);
    if (greet[0] !== 0x05) throw new Error('SOCKS5 握手失败（非 SOCKS5 代理）');
    if (greet[1] === 0x02) {
      if (proxy.username === undefined) throw new Error('SOCKS5 代理要求用户名密码认证');
      const u = Buffer.from(proxy.username, 'utf8');
      const p = Buffer.from(proxy.password || '', 'utf8');
      socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
      const authRes = await reader.readExact(2);
      if (authRes[1] !== 0x00) throw new Error('SOCKS5 用户名或密码错误');
    } else if (greet[1] !== 0x00) {
      throw new Error('SOCKS5 代理不支持所需认证方式');
    }
    const host = destHost.replace(/^\[|\]$/g, '');
    let addrPart: Buffer;
    if (net.isIPv4(host)) {
      addrPart = Buffer.from([0x01, ...host.split('.').map((n) => Number(n))]);
    } else if (net.isIPv6(host)) {
      const packed = ipv6ToBuffer(host);
      addrPart = Buffer.concat([Buffer.from([0x04]), packed]);
    } else {
      const nameBuf = Buffer.from(host, 'utf8');
      if (nameBuf.length > 255) throw new Error('目标域名过长');
      addrPart = Buffer.concat([Buffer.from([0x03, nameBuf.length]), nameBuf]);
    }
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(destPort);
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrPart, portBuf]));
    const head = await reader.readExact(4);
    if (head[0] !== 0x05) throw new Error('SOCKS5 响应无效');
    if (!isSocksSuccess(head[1])) {
      const reasonMap: Record<number, string> = {
        1: '通用失败',
        2: '规则不允许',
        3: '网络不可达',
        4: '主机不可达',
        5: '连接被拒绝',
        6: 'TTL 过期',
        7: '不支持的命令',
        8: '不支持的地址类型',
      };
      throw new Error(`SOCKS5 CONNECT 失败（${reasonMap[head[1]] || `code ${head[1]}`}）`);
    }
    let skip = 0;
    if (head[3] === 0x01) skip = 4;
    else if (head[3] === 0x04) skip = 16;
    else if (head[3] === 0x03) {
      const l = await reader.readExact(1);
      skip = l[0];
    }
    await reader.readExact(skip + 2);
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

function ipv6ToBuffer(addr: string): Buffer {
  const [left, right] = addr.split('::');
  const leftParts = left ? left.split(':') : [];
  const rightParts = right !== undefined ? (right ? right.split(':') : []) : [];
  const missing = 8 - (leftParts.length + rightParts.length);
  const parts = [...leftParts, ...Array(right !== undefined ? Math.max(0, missing) : 0).fill('0'), ...rightParts];
  const buf = Buffer.alloc(16);
  parts.forEach((p, i) => {
    buf.writeUInt16BE(parseInt(p || '0', 16) & 0xffff, i * 2);
  });
  return buf;
}

async function wrapTls(socket: net.Socket, host: string, timeoutMs: number): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const options: tls.ConnectionOptions = { socket, host };
    if (!net.isIP(host)) options.servername = host;
    const tlsSocket = tls.connect(options, () => {
      tlsSocket.removeListener('error', onError);
      resolve(tlsSocket);
    });
    const onError = (err: Error) => reject(err);
    tlsSocket.once('error', onError);
    tlsSocket.setTimeout(timeoutMs, () => tlsSocket.destroy(new Error('TLS 握手超时')));
  });
}

function extractExitIp(body: string): string | undefined {
  const t = (body || '').trim();
  if (!t) return undefined;
  try {
    const j = JSON.parse(t) as { ip?: string; origin?: string };
    if (j && typeof j.ip === 'string') return j.ip.trim();
    if (j && typeof j.origin === 'string') return j.origin.split(',')[0].trim();
  } catch {
    /* plain text */
  }
  const m = t.match(/^ip=(.+)$/m);
  if (m) return m[1].trim();
  const m2 = t.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  return m2 ? m2[0] : undefined;
}

/**
 * Probe connectivity (and optionally the exit IP) through an HTTP/HTTPS/SOCKS5 proxy or directly.
 * Never throws; returns { ok: false, error } on failure.
 */
export async function probeProxy(proxyUrl: string | null | undefined, opts: ProbeOptions = {}): Promise<ProbeResult> {
  const targetStr = opts.targetUrl || DEFAULT_PROBE_TARGET;
  const timeoutMs = opts.timeoutMs ?? 8000;
  const via: 'direct' | 'proxy' = proxyUrl && proxyUrl.trim() ? 'proxy' : 'direct';
  const started = Date.now();
  let target: URL;
  try {
    target = new URL(targetStr);
  } catch {
    return { ok: false, ms: 0, via, target: targetStr, error: '测速目标地址无效' };
  }
  const port = target.port ? Number(target.port) : target.protocol === 'https:' ? 443 : 80;

  try {
    if (via === 'direct') {
      const res = await fetch(target.toString(), {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': `AgentDeck/${APP_VERSION}`, Accept: '*/*' },
      });
      const body = await res.text();
      const ms = Date.now() - started;
      if (!res.ok) return { ok: false, ms, via, target: targetStr, status: res.status, error: `HTTP ${res.status}` };
      return { ok: true, ms, via, target: targetStr, status: res.status, exitIp: extractExitIp(body), ...(opts.includeBody ? { body } : {}) };
    }

    const parsed = parseProxyUrl(proxyUrl as string);
    if (!parsed) throw new ProxyError('代理地址为空');
    const tunnel =
      parsed.scheme === 'socks5'
        ? await openSocks5Tunnel(parsed, target.hostname, port, timeoutMs)
        : await openHttpTunnel(parsed, target.hostname, port, timeoutMs);
    try {
      const socket = target.protocol === 'https:' ? await wrapTls(tunnel, target.hostname, timeoutMs) : tunnel;
      try {
        const reader = new SocketReader(socket, timeoutMs);
        socket.write(buildHttpRequest(target));
        const raw = await reader.readUntilClose();
        const res = parseHttpResponse(raw);
        const ms = Date.now() - started;
        if (res.status < 200 || res.status >= 400) {
          return { ok: false, ms, via, target: targetStr, status: res.status, error: `HTTP ${res.status}` };
        }
        return { ok: true, ms, via, target: targetStr, status: res.status, exitIp: extractExitIp(res.body), ...(opts.includeBody ? { body: res.body } : {}) };
      } finally {
        socket.destroy();
      }
    } finally {
      tunnel.destroy();
    }
  } catch (err) {
    const e = err as Error;
    const msg = e?.name === 'TimeoutError' || /aborted|timeout/i.test(e?.message || '') ? `连接超时（${timeoutMs}ms）` : e?.message || String(err);
    return { ok: false, ms: Date.now() - started, via, target: targetStr, error: msg };
  }
}
