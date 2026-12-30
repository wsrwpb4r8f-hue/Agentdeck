import http from 'node:http';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ProxyError, maskProxyUrl, parseProxyUrl, probeProxy, proxyHostPort, toElectronProxyConfig } from '../src/core/proxy';

const closer: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of closer.splice(0)) await c();
});

describe('proxy URL parsing', () => {
  it('parses http / https / socks5 URLs with credentials', () => {
    expect(parseProxyUrl('http://127.0.0.1:7890')).toMatchObject({ scheme: 'http', host: '127.0.0.1', port: 7890 });
    expect(parseProxyUrl('https://user:p%40ss@proxy.example.com:8443')).toMatchObject({
      scheme: 'https',
      host: 'proxy.example.com',
      port: 8443,
      username: 'user',
      password: 'p@ss',
    });
    expect(parseProxyUrl('socks5://alice:secret@10.0.0.2:1080')).toMatchObject({ scheme: 'socks5', host: '10.0.0.2', port: 1080, username: 'alice' });
    expect(parseProxyUrl('socks5h://[::1]:1080')).toMatchObject({ scheme: 'socks5', host: '::1', port: 1080 });
    expect(parseProxyUrl('127.0.0.1:7890')).toMatchObject({ scheme: 'http', host: '127.0.0.1', port: 7890 });
    expect(parseProxyUrl('socks://host')).toMatchObject({ scheme: 'socks5', port: 1080 });
    expect(parseProxyUrl('')).toBeNull();
    expect(parseProxyUrl('   ')).toBeNull();
  });

  it('rejects invalid schemes, ports and empty hosts', () => {
    expect(() => parseProxyUrl('ftp://host:21')).toThrowError(ProxyError);
    expect(() => parseProxyUrl('http://host:99999')).toThrowError(ProxyError);
    expect(() => parseProxyUrl('http://:8080')).toThrowError(ProxyError);
  });

  it('masks credentials for display and copies', () => {
    expect(maskProxyUrl('http://user:secret@127.0.0.1:7890')).toBe('http://user:***@127.0.0.1:7890');
    expect(maskProxyUrl('socks5://127.0.0.1:1080')).toBe('socks5://127.0.0.1:1080');
    expect(maskProxyUrl('')).toBe('');
    expect(maskProxyUrl('garbage :// x')).not.toContain('secret');
    expect(proxyHostPort('http://u:p@1.2.3.4:8080')).toBe('1.2.3.4:8080');
  });

  it('builds Electron session proxy config', () => {
    expect(toElectronProxyConfig(null)).toEqual({ mode: 'direct', proxyRules: '', proxyBypassRules: '' });
    expect(toElectronProxyConfig(parseProxyUrl('http://u:p@127.0.0.1:7890'))).toEqual({
      mode: 'fixed_servers',
      proxyRules: 'http://127.0.0.1:7890',
      proxyBypassRules: '<local>',
    });
    expect(toElectronProxyConfig(parseProxyUrl('socks5://127.0.0.1:1080')).proxyRules).toBe('socks5://127.0.0.1:1080');
  });
});

// ---------- local stub servers for real socket-level probing ----------

interface Stub {
  port: number;
  close: () => Promise<void>;
}

async function startTarget(): Promise<Stub> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
    res.end(JSON.stringify({ ip: '203.0.113.9' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const close = () => new Promise<void>((r) => server.close(() => r()));
  closer.push(close);
  return { port, close };
}

async function startHttpProxy(auth?: { user: string; pass: string }): Promise<Stub> {
  const server = http.createServer((_req, res) => {
    res.writeHead(405);
    res.end();
  });
  server.on('connect', (req, clientSocket: net.Socket, head: Buffer) => {
    if (auth) {
      const expected = 'Basic ' + Buffer.from(`${auth.user}:${auth.pass}`).toString('base64');
      if (req.headers['proxy-authorization'] !== expected) {
        clientSocket.write('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\nContent-Length: 0\r\n\r\n');
        clientSocket.end();
        return;
      }
    }
    const [host, portStr] = (req.url || '').split(':');
    const upstream = net.connect(Number(portStr), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.end());
    clientSocket.on('error', () => upstream.destroy());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const close = () => new Promise<void>((r) => server.close(() => r()));
  closer.push(close);
  return { port, close };
}

class BSock {
  buf = Buffer.alloc(0);
  ended = false;
  private waiters: Array<() => void> = [];
  constructor(private s: net.Socket) {
    s.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      this.wake();
    });
    const done = () => {
      this.ended = true;
      this.wake();
    };
    s.on('close', done);
    s.on('error', done);
  }
  private wake() {
    const w = this.waiters;
    this.waiters = [];
    w.forEach((f) => f());
  }
  async read(n: number): Promise<Buffer> {
    while (this.buf.length < n) {
      if (this.ended) throw new Error('socket closed');
      await new Promise<void>((r) => this.waiters.push(r));
    }
    const out = this.buf.subarray(0, n);
    this.buf = Buffer.from(this.buf.subarray(n));
    return out;
  }
}

async function startSocks5Proxy(auth?: { user: string; pass: string }): Promise<Stub> {
  const server = net.createServer((sock) => {
    void (async () => {
      try {
        const r = new BSock(sock);
        const w = (b: Buffer) => sock.write(b);
        const greet = await r.read(2);
        if (greet[0] !== 0x05) return sock.end();
        const methods = await r.read(greet[1]);
        if (auth) {
          if (!methods.includes(0x02)) {
            w(Buffer.from([0x05, 0xff]));
            return sock.end();
          }
          w(Buffer.from([0x05, 0x02]));
          const ah = await r.read(2);
          const user = (await r.read(ah[1])).toString();
          const plen = (await r.read(1))[0];
          const pass = (await r.read(plen)).toString();
          if (user !== auth.user || pass !== auth.pass) {
            w(Buffer.from([0x01, 0x01]));
            return sock.end();
          }
          w(Buffer.from([0x01, 0x00]));
        } else {
          w(Buffer.from([0x05, 0x00]));
        }
        const head = await r.read(4);
        const atyp = head[3];
        let host: string;
        if (atyp === 0x01) {
          const ip = await r.read(4);
          host = [...ip].join('.');
        } else if (atyp === 0x03) {
          const l = (await r.read(1))[0];
          host = (await r.read(l)).toString();
        } else {
          await r.read(16);
          host = '::1';
        }
        const pb = await r.read(2);
        const port = pb.readUInt16BE(0);
        const upstream = net.connect(port, host, () => {
          w(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
          if (r.buf.length) upstream.write(r.buf);
          sock.pipe(upstream);
          upstream.pipe(sock);
        });
        upstream.on('error', () => {
          w(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
          sock.end();
        });
        sock.on('error', () => upstream.destroy());
      } catch {
        sock.end();
      }
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const close = () => new Promise<void>((r) => server.close(() => r()));
  closer.push(close);
  return { port, close };
}

describe('probeProxy (real socket-level connectivity test)', () => {
  it('probes directly without a proxy', async () => {
    const target = await startTarget();
    const res = await probeProxy('', { targetUrl: `http://127.0.0.1:${target.port}/ip`, timeoutMs: 3000 });
    expect(res).toMatchObject({ ok: true, via: 'direct', exitIp: '203.0.113.9', status: 200 });
    expect(res.ms).toBeGreaterThanOrEqual(0);
  });

  it('probes through an authenticated HTTP CONNECT proxy', async () => {
    const target = await startTarget();
    const proxy = await startHttpProxy({ user: 'alice', pass: 's3cret' });
    const ok = await probeProxy(`http://alice:s3cret@127.0.0.1:${proxy.port}`, {
      targetUrl: `http://127.0.0.1:${target.port}/ip`,
      timeoutMs: 3000,
    });
    expect(ok).toMatchObject({ ok: true, via: 'proxy', exitIp: '203.0.113.9' });
  });

  it('reports HTTP 407 for wrong proxy credentials', async () => {
    const target = await startTarget();
    const proxy = await startHttpProxy({ user: 'alice', pass: 's3cret' });
    const res = await probeProxy(`http://alice:wrong@127.0.0.1:${proxy.port}`, {
      targetUrl: `http://127.0.0.1:${target.port}/ip`,
      timeoutMs: 3000,
    });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('407');
  });

  it('probes through a SOCKS5 proxy with username/password auth', async () => {
    const target = await startTarget();
    const proxy = await startSocks5Proxy({ user: 'bob', pass: 'pw' });
    const ok = await probeProxy(`socks5://bob:pw@127.0.0.1:${proxy.port}`, {
      targetUrl: `http://127.0.0.1:${target.port}/ip`,
      timeoutMs: 3000,
    });
    expect(ok).toMatchObject({ ok: true, via: 'proxy', exitIp: '203.0.113.9' });
    const bad = await probeProxy(`socks5://bob:nope@127.0.0.1:${proxy.port}`, {
      targetUrl: `http://127.0.0.1:${target.port}/ip`,
      timeoutMs: 3000,
    });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/认证|用户名或密码/);
  });

  it('probes through a no-auth SOCKS5 proxy', async () => {
    const target = await startTarget();
    const proxy = await startSocks5Proxy();
    const res = await probeProxy(`socks5://127.0.0.1:${proxy.port}`, {
      targetUrl: `http://127.0.0.1:${target.port}/ip`,
      timeoutMs: 3000,
    });
    expect(res).toMatchObject({ ok: true, exitIp: '203.0.113.9' });
  });

  it('returns ok=false with an error for unreachable proxies and invalid URLs', async () => {
    const target = await startTarget();
    const res = await probeProxy('http://127.0.0.1:9', { targetUrl: `http://127.0.0.1:${target.port}/ip`, timeoutMs: 800 });
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
    const invalid = await probeProxy('ftp://x:1', { targetUrl: `http://127.0.0.1:${target.port}/ip`, timeoutMs: 800 });
    expect(invalid.ok).toBe(false);
    expect(invalid.error).toMatch(/不支持/);
  });
});
