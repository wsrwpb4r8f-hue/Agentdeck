import type { Account, ProxyNode } from './types';
import { parseProxyUrl, probeProxy } from './proxy';

/**
 * Proxy subscription parser + node crowding warning + exit-region geo lookup (v0.3).
 * Supported node schemes: http://, https://, socks5:// (plain line list or base64-encoded URI list).
 * vmess / vless / trojan / ss / wireguard lines are skipped honestly (unsupported by Chromium proxy settings).
 */

export interface ParsedSubscriptionNode {
  name: string;
  url: string;
  protocol: 'http' | 'https' | 'socks5';
  host: string;
  port: number;
}

export interface SkippedLine {
  line: string;
  reason: string;
}

export interface ParsedSubscription {
  format: 'plain' | 'base64';
  nodes: ParsedSubscriptionNode[];
  skipped: SkippedLine[];
  duplicates: number;
}

const MAX_NODES = 200;
const B64_RE = /^[A-Za-z0-9+/=\s]+$/;

function decodeBase64IfNeeded(text: string): { format: 'plain' | 'base64'; text: string } {
  const trimmed = (text || '').trim();
  if (!trimmed) return { format: 'plain', text: '' };
  const hasScheme = /[a-z][a-z0-9+.-]*:\/\//i.test(trimmed);
  if (hasScheme) return { format: 'plain', text: trimmed };
  if (trimmed.length >= 8 && B64_RE.test(trimmed)) {
    try {
      const decoded = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf8');
      if (decoded && /[a-z][a-z0-9+.-]*:\/\//i.test(decoded)) return { format: 'base64', text: decoded };
    } catch {
      /* fall through */
    }
  }
  return { format: 'plain', text: trimmed };
}

function nameFromRaw(rawLine: string, fallback: string): string {
  const hashIdx = rawLine.indexOf('#');
  if (hashIdx >= 0 && hashIdx < rawLine.length - 1) {
    try {
      return decodeURIComponent(rawLine.slice(hashIdx + 1)).trim() || fallback;
    } catch {
      return rawLine.slice(hashIdx + 1).trim() || fallback;
    }
  }
  return fallback;
}

/** Parse a subscription payload (plain or base64 URI list) into validated http/https/socks5 nodes. */
export function parseProxySubscription(input: string): ParsedSubscription {
  const { format, text } = decodeBase64IfNeeded(input);
  const nodes: ParsedSubscriptionNode[] = [];
  const skipped: SkippedLine[] = [];
  const seen = new Set<string>();
  let duplicates = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    if (nodes.length >= MAX_NODES) {
      skipped.push({ line: line.slice(0, 80), reason: '超过 200 个节点上限，已忽略其余行' });
      continue;
    }
    const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(line);
    if (!schemeMatch) {
      skipped.push({ line: line.slice(0, 80), reason: '缺少协议前缀（支持 http:// https:// socks5://）' });
      continue;
    }
    const scheme = schemeMatch[1].toLowerCase();
    const mapped = scheme === 'socks5h' || scheme === 'socks' ? 'socks5' : scheme;
    if (mapped !== 'http' && mapped !== 'https' && mapped !== 'socks5') {
      skipped.push({ line: line.slice(0, 80), reason: `暂不支持的协议：${scheme}（仅支持 HTTP / HTTPS / SOCKS5）` });
      continue;
    }
    try {
      // Strip the #remark fragment before parsing so credentials/host stay clean.
      const hashIdx = line.indexOf('#');
      const uriPart = mapped === scheme ? line.split('#')[0] : `socks5://${line.slice(schemeMatch[0].length).split('#')[0]}`;
      const parsed = parseProxyUrl(uriPart);
      if (!parsed) throw new Error('empty');
      const normalizedUrl = urlWithScheme(parsed.scheme, uriPart);
      if (seen.has(normalizedUrl)) {
        duplicates++;
        continue;
      }
      seen.add(normalizedUrl);
      const hostPort = `${parsed.host}:${parsed.port}`;
      nodes.push({
        name: nameFromRaw(line, `${parsed.scheme.toUpperCase()} ${hostPort}`),
        url: normalizedUrl,
        protocol: parsed.scheme,
        host: parsed.host,
        port: parsed.port,
      });
    } catch (err) {
      skipped.push({ line: line.slice(0, 80), reason: (err as Error)?.message || '代理地址格式无效' });
    }
  }
  return { format, nodes, skipped, duplicates };
}

function urlWithScheme(scheme: string, uri: string): string {
  const rest = uri.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  return `${scheme}://${rest}`;
}

/** Merge parsed nodes into the existing node pool (dedupe by url), returning added nodes + the combined list. */
export function mergeProxyNodes(
  existing: ProxyNode[],
  parsedNodes: ParsedSubscriptionNode[],
  opts: { source?: string; now?: Date; makeId: () => string },
): { added: ProxyNode[]; all: ProxyNode[]; skippedDuplicates: number } {
  const ts = (opts.now || new Date()).toISOString();
  const byUrl = new Map(existing.map((n) => [n.url, n] as const));
  const added: ProxyNode[] = [];
  let skippedDuplicates = 0;
  for (const p of parsedNodes) {
    if (byUrl.has(p.url)) {
      skippedDuplicates++;
      continue;
    }
    const node: ProxyNode = {
      id: opts.makeId(),
      name: p.name,
      url: p.url,
      protocol: p.protocol,
      host: p.host,
      port: p.port,
      source: opts.source || '',
      latencyMs: null,
      exitIp: null,
      exitRegion: null,
      exitTimezone: null,
      checkedAt: null,
      error: null,
      createdAt: ts,
      updatedAt: ts,
    };
    byUrl.set(p.url, node);
    added.push(node);
  }
  return { added, all: [...existing, ...added], skippedDuplicates };
}

export interface NodeCrowding {
  nodeId: string;
  name: string;
  url: string;
  accountIds: string[];
  accountCount: number;
  crowded: boolean;
}

export const CROWDING_THRESHOLD = 3;

/** Count accounts sharing each proxy node; flag nodes shared by >= 3 accounts as crowded. */
export function computeCrowding(accounts: Account[], nodes: ProxyNode[]): NodeCrowding[] {
  const byNodeId = new Map<string, ProxyNode>(nodes.map((n) => [n.id, n] as const));
  const byUrl = new Map<string, ProxyNode>(nodes.map((n) => [n.url, n] as const));
  const groups = new Map<string, { node?: ProxyNode; key: string; url: string; accountIds: string[] }>();

  for (const acc of accounts) {
    let node: ProxyNode | undefined;
    if (acc.proxyNodeId) node = byNodeId.get(acc.proxyNodeId);
    if (!node && acc.proxy) node = byUrl.get(acc.proxy.trim());
    if (!node && !acc.proxy) continue; // direct connection is not a shared proxy node
    const key = node ? `node:${node.id}` : `url:${acc.proxy.trim()}`;
    let g = groups.get(key);
    if (!g) {
      g = { node, key, url: node ? node.url : acc.proxy.trim(), accountIds: [] };
      groups.set(key, g);
    }
    g.accountIds.push(acc.id);
  }

  return [...groups.values()]
    .map((g) => ({
      nodeId: g.node?.id || '',
      name: g.node?.name || g.url.replace(/:\/\/.*@/, '://'),
      url: g.url,
      accountIds: g.accountIds,
      accountCount: g.accountIds.length,
      crowded: g.accountIds.length >= CROWDING_THRESHOLD,
    }))
    .sort((a, b) => b.accountCount - a.accountCount || a.name.localeCompare(b.name));
}

export function crowdedNodes(accounts: Account[], nodes: ProxyNode[]): NodeCrowding[] {
  return computeCrowding(accounts, nodes).filter((c) => c.crowded);
}

export interface ExitGeoInfo {
  ip: string | null;
  region: string | null;
  timezone: string | null;
}

/** Parse ipwho.is-style JSON: { success, ip, city, region, country, timezone: { id } }. */
export function parseGeoJson(json: unknown): ExitGeoInfo {
  if (!json || typeof json !== 'object') return { ip: null, region: null, timezone: null };
  const j = json as {
    success?: boolean;
    ip?: string;
    query?: string;
    city?: string;
    region?: string;
    country?: string;
    timezone?: { id?: string } | string;
    timezone_id?: string;
  };
  if (j.success === false) return { ip: null, region: null, timezone: null };
  const ip = typeof j.ip === 'string' ? j.ip : typeof j.query === 'string' ? j.query : null;
  const parts = [j.city, j.region, j.country].filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
  const region = parts.length ? parts.join(', ') : null;
  const tz = typeof j.timezone === 'string' ? j.timezone : j.timezone?.id || j.timezone_id || null;
  return { ip, region, timezone: tz };
}

export const DEFAULT_GEO_TARGET = 'https://ipwho.is/';

export interface GeoLookupResult extends ExitGeoInfo {
  ok: boolean;
  ms: number;
  error?: string;
}

/** Look up exit IP region + timezone through the given proxy (or direct). Read-only GET to ipwho.is. */
export async function lookupExitGeo(proxyUrl: string | null | undefined, opts: { timeoutMs?: number; targetUrl?: string } = {}): Promise<GeoLookupResult> {
  const target = opts.targetUrl || DEFAULT_GEO_TARGET;
  const res = await probeProxy(proxyUrl, { targetUrl: target, timeoutMs: opts.timeoutMs ?? 8000, includeBody: true });
  if (!res.ok) return { ok: false, ms: res.ms, ip: null, region: null, timezone: null, error: res.error || `HTTP ${res.status || 'error'}` };
  try {
    const json = JSON.parse(res.body || '{}');
    const geo = parseGeoJson(json);
    return { ok: true, ms: res.ms, ip: geo.ip || res.exitIp || null, region: geo.region, timezone: geo.timezone };
  } catch {
    return { ok: false, ms: res.ms, ip: res.exitIp || null, region: null, timezone: null, error: '地区信息响应不是有效 JSON' };
  }
}
