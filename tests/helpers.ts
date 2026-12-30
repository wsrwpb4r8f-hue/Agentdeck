import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentDeckHost, type HostHooks } from '../src/core/host';
import type { ChatResult, OrchestrationEvent } from '../src/core/types';

export interface Route {
  match: (url: string) => boolean;
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>;
  hits: number;
}

export function createMockFetch() {
  const routes: Route[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    for (const r of routes) {
      if (r.match(url)) {
        r.hits++;
        return r.handler(url, init);
      }
    }
    return new Response(JSON.stringify({ error: { message: `unrouted mock url: ${url}` } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  const addRoute = (match: string | ((url: string) => boolean), handler: Route['handler']): Route => {
    const r: Route = { match: typeof match === 'string' ? (u) => u.startsWith(match) : match, handler, hits: 0 };
    routes.push(r);
    return r;
  };
  return { fetchImpl, addRoute, routes, clear: () => routes.splice(0) };
}

export function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

export function sseRes(text: string, usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null = { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 }): Response {
  let sse = '';
  for (const ch of Array.from(text)) sse += `data: ${JSON.stringify({ choices: [{ delta: { content: ch } }] })}\n\n`;
  sse += `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`;
  if (usage) sse += `data: ${JSON.stringify({ choices: [], usage })}\n\n`;
  sse += 'data: [DONE]\n\n';
  return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const hosts: AgentDeckHost[] = [];
const dirs: string[] = [];

export function makeHost(opts: { fetchImpl?: typeof fetch; hooks?: HostHooks; isElectron?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-v03-'));
  dirs.push(dir);
  const dataFile = path.join(dir, 'agentdeck.json');
  const host = new AgentDeckHost({
    dataFile,
    imagesDir: path.join(dir, 'images'),
    info: { isElectron: opts.isElectron !== false, platform: 'linux', defaultDataDir: dir, pointerFile: path.join(dir, 'data-dir.json'), dataDirSource: 'default' },
    fetchImpl: opts.fetchImpl,
    hooks: opts.hooks || {},
  });
  hosts.push(host);
  return { host, dataFile, dir };
}

export async function cleanupHosts() {
  for (const h of hosts.splice(0)) await h.dispose();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
}

export function waitComplete(host: AgentDeckHost, requestId: string, timeoutMs = 6000) {
  return new Promise<{ events: OrchestrationEvent[]; results: ChatResult[] }>((resolve, reject) => {
    const events: OrchestrationEvent[] = [];
    const timer = setTimeout(() => {
      host.off('chat:event', on);
      reject(new Error('waitComplete timeout'));
    }, timeoutMs);
    const on = (ev: OrchestrationEvent) => {
      if (ev.requestId !== requestId) return;
      events.push(ev);
      if (ev.type === 'complete') {
        clearTimeout(timer);
        host.off('chat:event', on);
        resolve({ events, results: ev.results });
      }
    };
    host.on('chat:event', on);
  });
}

export async function addProvider(host: AgentDeckHost, partial: Record<string, unknown>) {
  const res = (await host.dispatch('provider.save', { provider: { name: 'P', presetId: 'custom', baseUrl: 'https://mock.local/v1', apiKey: 'sk-test-key', model: 'test-model', ...partial } })) as { provider: any };
  return res.provider;
}

export async function addAccount(host: AgentDeckHost, partial: Record<string, unknown>) {
  const res = (await host.dispatch('account.save', {
    account: { name: 'Acc', platformId: 'muse', url: 'https://muse.ai', group: '', tags: [], quotaUnit: '次', note: '', ...partial },
  })) as { account: any };
  return res.account;
}
