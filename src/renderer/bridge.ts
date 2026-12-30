import type { OrchestrationEvent } from '../core/types';

export interface AccountViewState {
  accountId: string | null;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface CookieImportResult {
  ok: boolean;
  imported: number;
  failed: number;
  rejected: number;
  filtered: number;
  warnings: string[];
  format: string;
}

export interface Bridge {
  isElectron: boolean;
  nodeMode: boolean;
  dispatch<T = unknown>(type: string, payload?: Record<string, unknown>): Promise<T>;
  onChatEvent(cb: (ev: OrchestrationEvent) => void): () => void;
  onOpenAccount(cb: (accountId: string) => void): () => void;
  onOpenPalette(cb: () => void): () => void;
  notify(title: string, body: string): Promise<{ ok: boolean; error?: string }>;
  clipboardWrite(text: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  showItemInFolder(p: string): Promise<void>;
  openPath(p: string): Promise<void>;
  supportsAccountView: boolean;
  accountView: {
    open(accountId: string, url?: string): Promise<AccountViewState>;
    closeActive(): Promise<AccountViewState>;
    setBounds(rect: { x: number; y: number; width: number; height: number; visible: boolean }): Promise<void>;
    nav(action: 'back' | 'forward' | 'reload' | 'home'): Promise<AccountViewState>;
    state(): Promise<AccountViewState>;
    onState(cb: (state: AccountViewState) => void): () => void;
    onError(cb: (info: { accountId: string; code: number; description: string; url: string }) => void): () => void;
    openWindow(accountId: string): Promise<{ ok: boolean }>;
    clearSession(accountId: string): Promise<{ ok: boolean }>;
    importCookies(accountId: string, text: string): Promise<CookieImportResult>;
    exportCookies(accountId: string): Promise<{ ok: boolean; count: number; json: string }>;
    cookieCount(accountId: string): Promise<{ ok: boolean; count: number }>;
  };
}

interface PreloadApi {
  isElectron: true;
  dispatch<T = unknown>(type: string, payload?: Record<string, unknown>): Promise<T>;
  onChatEvent(cb: (ev: OrchestrationEvent) => void): () => void;
  onOpenAccount(cb: (accountId: string) => void): () => void;
  onOpenPalette: (cb: () => void) => () => void;
  notify: (title: string, body: string) => Promise<{ ok: boolean; error?: string }>;
  accountView: Bridge['accountView'];
  clipboardWrite(text: string): Promise<{ ok: boolean }>;
  openExternal(url: string): Promise<{ ok: boolean }>;
  showItemInFolder(p: string): Promise<{ ok: boolean }>;
  openPath(p: string): Promise<{ ok: boolean; error?: string }>;
}

declare global {
  interface Window {
    agentdeck?: PreloadApi;
    __AGENTDECK__?: { token: string; isElectron: boolean; nodeMode: boolean; version: string };
  }
}

const EMPTY_VIEW_STATE: AccountViewState = { accountId: null, url: '', title: '', loading: false, canGoBack: false, canGoForward: false };

class NodeBridge implements Bridge {
  isElectron = false;
  nodeMode = true;
  supportsAccountView = false;
  private token: string;
  private eventSource: EventSource | null = null;
  private chatListeners = new Set<(ev: OrchestrationEvent) => void>();

  constructor(token: string) {
    this.token = token;
    this.ensureEvents();
  }

  private ensureEvents(): void {
    if (this.eventSource) return;
    const es = new EventSource(`/api/events?token=${encodeURIComponent(this.token)}`);
    es.addEventListener('chat', (msg) => {
      try {
        const ev = JSON.parse((msg as MessageEvent).data) as OrchestrationEvent;
        for (const cb of this.chatListeners) cb(ev);
      } catch {
        /* ignore malformed */
      }
    });
    this.eventSource = es;
  }

  async dispatch<T = unknown>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
    const res = await fetch('/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-AgentDeck-Token': this.token },
      body: JSON.stringify({ type, payload }),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; error?: string };
    if (!res.ok || !json.ok) throw new Error(json.error || `请求失败（HTTP ${res.status}）`);
    return json.result as T;
  }

  onChatEvent(cb: (ev: OrchestrationEvent) => void): () => void {
    this.ensureEvents();
    this.chatListeners.add(cb);
    return () => this.chatListeners.delete(cb);
  }

  onOpenAccount(): () => void {
    return () => undefined;
  }

  onOpenPalette(): () => void {
    return () => undefined;
  }

  async notify(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    try {
      if (typeof Notification === 'undefined') return { ok: false, error: '当前环境不支持桌面通知' };
      if (Notification.permission === 'granted') {
        new Notification(title, { body });
        return { ok: true };
      }
      if (Notification.permission === 'default' && Notification.requestPermission) {
        const p = await Notification.requestPermission();
        if (p === 'granted') {
          new Notification(title, { body });
          return { ok: true };
        }
      }
      return { ok: false, error: '通知权限未授予' };
    } catch (err) {
      return { ok: false, error: (err as Error)?.message || String(err) };
    }
  }

  async clipboardWrite(text: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return;
      } catch {
        /* fall through */
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } finally {
      document.body.removeChild(ta);
    }
  }

  async openExternal(url: string): Promise<void> {
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async showItemInFolder(): Promise<void> {
    throw new Error('打开文件夹仅在桌面版可用');
  }

  async openPath(): Promise<void> {
    throw new Error('打开目录仅在桌面版可用');
  }

  accountView: Bridge['accountView'] = {
    open: async () => {
      throw new Error('内嵌隔离网页窗口仅在桌面版可用');
    },
    closeActive: async () => EMPTY_VIEW_STATE,
    setBounds: async () => undefined,
    nav: async () => EMPTY_VIEW_STATE,
    state: async () => EMPTY_VIEW_STATE,
    onState: () => () => undefined,
    onError: () => () => undefined,
    openWindow: async () => {
      throw new Error('独立网页窗口仅在桌面版可用');
    },
    clearSession: async () => {
      throw new Error('清除登录数据仅在桌面版可用');
    },
    importCookies: async () => {
      throw new Error('导入 Cookie 仅在桌面版可用');
    },
    exportCookies: async () => {
      throw new Error('导出 Cookie 仅在桌面版可用');
    },
    cookieCount: async () => ({ ok: true, count: 0 }),
  };
}

class ElectronBridge implements Bridge {
  isElectron = true;
  nodeMode = false;
  supportsAccountView = true;
  constructor(private api: PreloadApi) {}

  dispatch<T = unknown>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
    return this.api.dispatch<T>(type, payload);
  }

  onChatEvent(cb: (ev: OrchestrationEvent) => void): () => void {
    return this.api.onChatEvent(cb as (ev: unknown) => void);
  }

  onOpenAccount(cb: (accountId: string) => void): () => void {
    return this.api.onOpenAccount(cb);
  }

  onOpenPalette(cb: () => void): () => void {
    if (typeof this.api.onOpenPalette !== 'function') return () => undefined;
    return this.api.onOpenPalette(cb);
  }

  notify(title: string, body: string): Promise<{ ok: boolean; error?: string }> {
    if (typeof this.api.notify !== 'function') return Promise.resolve({ ok: false, error: 'not supported by preload' });
    return this.api.notify(title, body);
  }

  async clipboardWrite(text: string): Promise<void> {
    await this.api.clipboardWrite(text);
  }

  async openExternal(url: string): Promise<void> {
    await this.api.openExternal(url);
  }

  async showItemInFolder(p: string): Promise<void> {
    await this.api.showItemInFolder(p);
  }

  async openPath(p: string): Promise<void> {
    const res = await this.api.openPath(p);
    if (!res.ok) throw new Error(res.error || '无法打开目录');
  }

  accountView: Bridge['accountView'] = {
    open: (accountId, url) => this.api.accountView.open(accountId, url),
    closeActive: () => this.api.accountView.closeActive(),
    setBounds: (rect) => this.api.accountView.setBounds(rect),
    nav: (action) => this.api.accountView.nav(action),
    state: () => this.api.accountView.state(),
    onState: (cb) => this.api.accountView.onState(cb as (s: unknown) => void),
    onError: (cb) => this.api.accountView.onError(cb as (i: unknown) => void),
    openWindow: (accountId) => this.api.accountView.openWindow(accountId),
    clearSession: (accountId) => this.api.accountView.clearSession(accountId),
    importCookies: (accountId, text) => this.api.accountView.importCookies(accountId, text),
    exportCookies: (accountId) => this.api.accountView.exportCookies(accountId),
    cookieCount: (accountId) => this.api.accountView.cookieCount(accountId),
  };
}

export function createBridge(): Bridge {
  if (typeof window !== 'undefined' && window.agentdeck?.isElectron) {
    return new ElectronBridge(window.agentdeck);
  }
  const meta = typeof window !== 'undefined' ? window.__AGENTDECK__ : undefined;
  return new NodeBridge(meta?.token || '');
}

export function extractErrorMessage(err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err);
  // Strip Electron IPC wrapper prefixes like: Error invoking remote method 'agentdeck:dispatch': Error: real message
  const idx = msg.lastIndexOf('Error: ');
  if (msg.startsWith('Error invoking remote method') && idx >= 0) msg = msg.slice(idx + 'Error: '.length);
  return msg.trim();
}
