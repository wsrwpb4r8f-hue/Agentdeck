import http from 'node:http';
import net from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CROWDING_THRESHOLD,
  computeCrowding,
  crowdedNodes,
  lookupExitGeo,
  mergeProxyNodes,
  parseGeoJson,
  parseProxySubscription,
} from '../src/core/proxy-subscription';
import type { Account, ProxyNode } from '../src/core/types';
import { cleanupHosts, createMockFetch, jsonRes, makeHost } from './helpers';

function node(partial: Partial<ProxyNode> & { id: string; url: string }): ProxyNode {
  return {
    name: partial.id,
    protocol: 'http',
    host: '127.0.0.1',
    port: 8080,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    ...partial,
  };
}

function acc(id: string, partial: Partial<Account> = {}): Account {
  return {
    id, name: id, platformId: 'muse', url: 'https://muse.ai', group: '', tags: [], proxy: '', quotaRemaining: null, quotaTotal: null, quotaUnit: '次', quotaResetAt: null, note: '', createdAt: '', updatedAt: '', ...partial,
  };
}

afterEach(async () => {
  await cleanupHosts();
});

describe('proxy subscription parser', () => {
  const plain = [
    '# my subscription',
    'http://user:pass@1.2.3.4:8080#Tokyo-1',
    'https://5.6.7.8:443',
    'socks5://9.9.9.9:1080',
    'socks5h://user:pw@10.0.0.1:1080#Socks',
    'vmess://eyJhZGQiOiIxLjIuMy40In0=',
    'trojan://pass@host.example:443#T',
    'not-a-line',
    'http://user:pass@1.2.3.4:8080#dup', // exact duplicate of first (remark stripped)
    'http://1.2.3.4:99999', // invalid port
  ].join('\n');

  it('parses plain URI lists for http/https/socks5, skips unsupported protocols and duplicates', () => {
    const p = parseProxySubscription(plain);
    expect(p.format).toBe('plain');
    expect(p.nodes.map((n) => `${n.protocol}://${n.host}:${n.port}`)).toEqual([
      'http://1.2.3.4:8080',
      'https://5.6.7.8:443',
      'socks5://9.9.9.9:1080',
      'socks5://10.0.0.1:1080',
    ]);
    expect(p.nodes[0].name).toBe('Tokyo-1');
    expect(p.nodes[3].name).toBe('Socks');
    expect(p.duplicates).toBe(1);
    expect(p.skipped.some((s) => s.reason.includes('vmess'))).toBe(true);
    expect(p.skipped.some((s) => s.reason.includes('trojan'))).toBe(true);
    expect(p.skipped.some((s) => s.reason.includes('缺少协议前缀'))).toBe(true);
    expect(p.skipped.some((s) => s.reason.includes('端口') || s.reason.includes('格式'))).toBe(true);
  });

  it('decodes base64 subscriptions automatically', () => {
    const b64 = Buffer.from('socks5://1.1.1.1:1080#A\nhttp://2.2.2.2:8888#B\n', 'utf8').toString('base64');
    const p = parseProxySubscription(b64);
    expect(p.format).toBe('base64');
    expect(p.nodes).toHaveLength(2);
    expect(p.nodes[0]).toMatchObject({ protocol: 'socks5', host: '1.1.1.1', port: 1080, name: 'A' });
  });

  it('merges nodes with dedupe by url', () => {
    const existing = [node({ id: 'pn_1', url: 'http://1.2.3.4:8080' })];
    const parsed = parseProxySubscription('http://1.2.3.4:8080\nsocks5://5.5.5.5:1080#New').nodes;
    const merged = mergeProxyNodes(existing, parsed, { source: 'sub', makeId: () => 'pn_new', now: new Date('2026-12-30T00:00:00Z') });
    expect(merged.added).toHaveLength(1);
    expect(merged.added[0]).toMatchObject({ id: 'pn_new', url: 'socks5://5.5.5.5:1080', source: 'sub', name: 'New' });
    expect(merged.all).toHaveLength(2);
    expect(merged.skippedDuplicates).toBe(1);
  });
});

describe('node crowding warning', () => {
  it(`flags nodes shared by >= ${CROWDING_THRESHOLD} accounts (by nodeId or raw url) and ignores direct accounts`, () => {
    const nodes = [node({ id: 'pn_a', url: 'http://1.1.1.1:8080', name: 'A' }), node({ id: 'pn_b', url: 'http://2.2.2.2:8080', name: 'B' })];
    const accounts = [
      acc('a1', { proxyNodeId: 'pn_a', proxy: 'http://1.1.1.1:8080' }),
      acc('a2', { proxyNodeId: 'pn_a', proxy: 'http://1.1.1.1:8080' }),
      acc('a3', { proxy: 'http://1.1.1.1:8080' }), // same url but not bound by id → still counted on node A
      acc('b1', { proxyNodeId: 'pn_b', proxy: 'http://2.2.2.2:8080' }),
      acc('d1'),
      acc('d2'),
    ];
    const c = computeCrowding(accounts, nodes);
    const a = c.find((x) => x.nodeId === 'pn_a')!;
    expect(a.accountCount).toBe(3);
    expect(a.crowded).toBe(true);
    expect(a.accountIds).toEqual(['a1', 'a2', 'a3']);
    expect(c.find((x) => x.nodeId === 'pn_b')).toMatchObject({ accountCount: 1, crowded: false });
    expect(c.some((x) => x.url === '')).toBe(false); // direct connections ignored
    expect(crowdedNodes(accounts, nodes).map((x) => x.name)).toEqual(['A']);

    // unknown shared raw url (>=3 accounts, not from subscription) is flagged too
    const rawAccounts = [acc('r1', { proxy: 'socks5://9.9.9.9:1080' }), acc('r2', { proxy: 'socks5://9.9.9.9:1080' }), acc('r3', { proxy: 'socks5://9.9.9.9:1080' })];
    const rawCrowd = crowdedNodes(rawAccounts, []);
    expect(rawCrowd).toHaveLength(1);
    expect(rawCrowd[0]).toMatchObject({ crowded: true, accountCount: 3 });
  });
});

describe('exit IP geo lookup', () => {
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/geo') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, ip: '203.0.113.9', city: 'Tokyo', region: 'Tokyo', country: 'Japan', timezone: { id: 'Asia/Tokyo' } }));
        return;
      }
      if (req.url === '/ip') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ip: '203.0.113.9' }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('parses ipwho.is-style JSON and returns null fields on failure', () => {
    expect(parseGeoJson({ success: true, ip: '1.2.3.4', city: 'Osaka', region: 'Osaka', country: 'Japan', timezone: { id: 'Asia/Tokyo' } })).toEqual({ ip: '1.2.3.4', region: 'Osaka, Osaka, Japan', timezone: 'Asia/Tokyo' });
    expect(parseGeoJson({ success: false, message: 'reserved range' })).toEqual({ ip: null, region: null, timezone: null });
    expect(parseGeoJson(null)).toEqual({ ip: null, region: null, timezone: null });
  });

  it('looks up geo through a local target (default geo target is documented as ipwho.is)', async () => {
    const geo = await lookupExitGeo('', { targetUrl: `${base}/geo`, timeoutMs: 4000 });
    expect(geo).toMatchObject({ ok: true, ip: '203.0.113.9', region: 'Tokyo, Tokyo, Japan', timezone: 'Asia/Tokyo' });
    const bad = await lookupExitGeo('', { targetUrl: `${base}/nope`, timeoutMs: 4000 });
    expect(bad.ok).toBe(false);
  });

  it('host: parse subscription, fetch subscription via injected fetch, and probe a node through a real local HTTP proxy', async () => {
    // minimal CONNECT proxy piping to the local target
    const proxy = http.createServer((_req, res) => {
      res.writeHead(405);
      res.end();
    });
    proxy.on('connect', (req, clientSocket, head) => {
      const [host, port] = String(req.url).split(':');
      const upstream = net.connect(Number(port), host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstream.destroy());
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', () => r()));
    const pAddr = proxy.address();
    const proxyUrl = `http://127.0.0.1:${typeof pAddr === 'object' && pAddr ? pAddr.port : 0}`;

    const m = createMockFetch();
    m.addRoute('https://sub.example/list', () => new Response(`http://127.0.0.1:1\n${proxyUrl}#Local`, { status: 200 }));
    const { host } = makeHost({ fetchImpl: m.fetchImpl });

    const parsed = (await host.dispatch('proxy.parseSubscription', { text: 'socks5://4.4.4.4:1080#S1\nvmess://x\nhttp://5.5.5.5:8080', name: 'manual' })) as any;
    expect(parsed).toMatchObject({ ok: true, added: 2, parsed: 2, total: 2 });
    expect(parsed.skipped).toHaveLength(1);

    const fetched = (await host.dispatch('proxy.fetchSubscription', { url: 'https://sub.example/list', name: 'my-sub' })) as any;
    expect(fetched.ok).toBe(true);
    expect(fetched.added).toBe(2);
    expect(host.store.get().proxyNodes).toHaveLength(4);
    expect(host.store.get().proxySubscriptions[0]).toMatchObject({ name: 'my-sub', nodeCount: 2 });

    const localNode = host.store.get().proxyNodes.find((n) => n.url === proxyUrl)!;
    const probed = (await host.dispatch('proxy.probeNode', { id: localNode.id, targetUrl: `${base}/ip`, geoTarget: `${base}/geo`, timeoutMs: 4000 })) as any;
    expect(probed.ok).toBe(true);
    expect(probed.node).toMatchObject({ exitIp: '203.0.113.9', exitRegion: 'Tokyo, Tokyo, Japan', exitTimezone: 'Asia/Tokyo' });
    expect(probed.node.latencyMs).toBeGreaterThanOrEqual(0);
    expect(probed.node.error).toBeNull();

    // bind node to accounts + crowding via host state
    await host.dispatch('account.save', { account: { name: 'A1', platformId: 'muse', url: 'https://muse.ai', proxyNodeId: localNode.id, quotaRemaining: null, quotaTotal: null, quotaUnit: '次' } });
    await host.dispatch('account.save', { account: { name: 'A2', platformId: 'muse', url: 'https://muse.ai', proxyNodeId: localNode.id, quotaRemaining: null, quotaTotal: null, quotaUnit: '次' } });
    await host.dispatch('account.save', { account: { name: 'A3', platformId: 'muse', url: 'https://muse.ai', proxyNodeId: localNode.id, quotaRemaining: null, quotaTotal: null, quotaUnit: '次' } });
    expect(host.store.get().accounts.every((a) => a.proxy === proxyUrl && a.proxyNodeId === localNode.id)).toBe(true);
    const state = (await host.dispatch('state.get')) as any;
    expect(state.proxyCrowding.find((c: any) => c.nodeId === localNode.id)).toMatchObject({ accountCount: 3, crowded: true });

    // deleting the node clears bindings
    await host.dispatch('proxy.deleteNode', { id: localNode.id });
    expect(host.store.get().accounts.every((a) => a.proxyNodeId === null)).toBe(true);

    await new Promise<void>((r) => proxy.close(() => r()));
  }, 15000);
});
