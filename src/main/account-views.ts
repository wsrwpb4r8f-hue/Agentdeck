import { BrowserWindow, session, WebContentsView, type WebContents } from 'electron';
import type { AgentDeckHost } from '../core/host';
import type { Account } from '../core/types';
import { getPlatformPreset } from '../core/presets';
import { parseCookieImport, sanitizeCookiesForExport, toElectronCookie } from '../core/cookie';
import { parseProxyUrl, toElectronProxyConfig } from '../core/proxy';
import { buildAcceptLanguage, resolveFingerprint, resolveScreenSize } from '../core/fingerprint';

export interface AccountViewState {
  accountId: string | null;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

interface ProxyCred {
  host: string;
  port: number;
  username?: string;
  password?: string;
}

const SAFE_ID = /^[a-zA-Z0-9_-]{1,64}$/;

export function partitionForAccount(accountId: string): string {
  if (!SAFE_ID.test(accountId)) throw new Error('账号 ID 非法');
  return `persist:${accountId}`;
}

/**
 * Manages one persistent, isolated WebContentsView per account.
 * Isolation: Electron `session.fromPartition('persist:acc_xxx')` separates cookies, localStorage,
 * IndexedDB, cache and per-session HTTP/SOCKS5 proxy — the same model Chrome profiles use.
 */
export class AccountViewManager {
  private views = new Map<string, WebContentsView>();
  private attachedId: string | null = null;
  private activeId: string | null = null;
  private bounds = { x: 0, y: 0, width: 0, height: 0 };
  private visible = false;
  private proxyCreds = new Map<string, ProxyCred>();
  private hardened = new WeakSet<object>();
  private separateWindows = new Set<BrowserWindow>();

  constructor(
    private win: BrowserWindow,
    private host: AgentDeckHost,
    private cleanUserAgent: string,
  ) {}

  private getAccount(accountId: string): Account {
    const acc = this.host.store.get().accounts.find((a) => a.id === accountId);
    if (!acc) throw new Error('账号不存在');
    return acc;
  }

  private accountForPartition(partition: string): Account | undefined {
    if (!partition.startsWith('persist:')) return undefined;
    const id = partition.slice('persist:'.length);
    return this.host.store.get().accounts.find((a) => a.id === id);
  }

  /** Configure a partition session: user agent / locale, proxy, permissions, hardening (once per session). */
  private async prepareSession(account: Account): Promise<string> {
    const partition = partitionForAccount(account.id);
    const ses = session.fromPartition(partition);
    const fp = resolveFingerprint(account);
    const ua = fp.enabled && fp.userAgent ? fp.userAgent : this.cleanUserAgent;
    const acceptLang = fp.enabled ? buildAcceptLanguage(fp.locale) : null;
    try {
      ses.setUserAgent(ua, acceptLang || undefined);
    } catch {
      ses.setUserAgent(ua);
    }

    let parsed = null;
    try {
      parsed = parseProxyUrl(account.proxy || '');
    } catch {
      parsed = null;
    }
    const config = toElectronProxyConfig(parsed);
    try {
      // Chromium resolves an empty rules string as direct; explicit config keeps state deterministic.
      await ses.setProxy(config.mode === 'direct' ? { mode: 'direct' } : config);
      const anySes = ses as unknown as { closeAllConnections?: () => Promise<void> };
      if (typeof anySes.closeAllConnections === 'function') await anySes.closeAllConnections();
    } catch {
      /* proxy errors are surfaced when loading the page */
    }
    if (parsed && parsed.username !== undefined) {
      this.proxyCreds.set(partition, {
        host: parsed.host,
        port: parsed.port,
        username: parsed.username,
        password: parsed.password,
      });
    } else {
      this.proxyCreds.delete(partition);
    }

    if (!this.hardened.has(ses)) {
      this.hardened.add(ses);
      ses.setPermissionRequestHandler((_wc, permission, callback) => {
        // Only harmless permissions for AI web apps; deny camera/mic/geolocation/notifications by default.
        const allowed = new Set(['clipboard-sanitized-write', 'fullscreen', 'pointerLock']);
        callback(allowed.has(permission));
      });
    }
    return partition;
  }

  private attachHardening(wc: WebContents, partition: string): void {
    wc.on('login', (event, _details, authInfo, callback) => {
      const cred = this.proxyCreds.get(partition);
      if (authInfo.isProxy && cred && cred.username !== undefined && authInfo.host === cred.host && authInfo.port === cred.port) {
        event.preventDefault();
        callback(cred.username, cred.password ?? '');
      }
    });
    wc.setWindowOpenHandler((details) => {
      if (!/^https?:\/\//i.test(details.url)) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          autoHideMenuBar: true,
          parent: this.win,
          webPreferences: {
            partition,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    });
    wc.on('did-create-window', (popup) => {
      this.attachHardening(popup.webContents, partition);
    });
  }

  /**
   * Apply per-account fingerprint overrides (v0.3): UA, timezone (CDP Emulation.setTimezoneOverride) and
   * screen size (CDP Emulation.setDeviceMetricsOverride). All CDP calls are guarded with try/catch; if the
   * platform rejects them the web view still works with the session UA / Accept-Language only.
   */
  private async applyFingerprint(wc: WebContents, account: Account): Promise<void> {
    const fp = resolveFingerprint(account);
    if (!fp.enabled) return;
    try {
      if (fp.userAgent) wc.setUserAgent(fp.userAgent);
    } catch {
      /* ignore */
    }
    if (!fp.timezone && !resolveScreenSize(fp)) return;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      if (fp.timezone) await wc.debugger.sendCommand('Emulation.setTimezoneOverride', { timezoneId: fp.timezone });
      const screen = resolveScreenSize(fp);
      if (screen) {
        const width = Math.max(320, Math.round(this.bounds.width || screen.width));
        const height = Math.max(240, Math.round(this.bounds.height || screen.height));
        await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride', {
          width,
          height,
          screenWidth: screen.width,
          screenHeight: screen.height,
          deviceScaleFactor: 1,
          mobile: false,
        });
      }
    } catch {
      /* CDP emulation unavailable — fingerprint partly applied (UA / Accept-Language) */
    }
  }

  viewState(): AccountViewState {
    const view = this.activeId ? this.views.get(this.activeId) : undefined;
    if (!view || view.webContents.isDestroyed()) {
      return { accountId: this.activeId, url: '', title: '', loading: false, canGoBack: false, canGoForward: false };
    }
    const wc = view.webContents;
    let canGoBack = false;
    let canGoForward = false;
    try {
      canGoBack = wc.navigationHistory.canGoBack();
      canGoForward = wc.navigationHistory.canGoForward();
    } catch {
      /* navigationHistory unavailable */
    }
    return {
      accountId: this.activeId,
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack,
      canGoForward,
    };
  }

  private broadcastState(): void {
    if (!this.win.isDestroyed()) this.win.webContents.send('agentdeck:view:state', this.viewState());
  }

  async open(accountId: string, urlOverride?: string): Promise<AccountViewState> {
    const account = this.getAccount(accountId);
    const partition = await this.prepareSession(account);
    let view = this.views.get(accountId);
    if (view && view.webContents.isDestroyed()) {
      this.views.delete(accountId);
      view = undefined;
    }
    if (!view) {
      view = new WebContentsView({
        webPreferences: {
          partition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
        },
      });
      view.setBackgroundColor('#ffffff');
      this.views.set(accountId, view);
      this.attachHardening(view.webContents, partition);
      const wc = view.webContents;
      wc.on('did-start-loading', () => this.broadcastState());
      wc.on('did-stop-loading', () => this.broadcastState());
      wc.on('did-navigate', () => this.broadcastState());
      wc.on('did-navigate-in-page', () => this.broadcastState());
      wc.on('page-title-updated', () => this.broadcastState());
      wc.on('did-fail-load', (_e, code, desc, validatedUrl, isMainFrame) => {
        if (isMainFrame && code !== -3) {
          this.broadcastState();
          if (!this.win.isDestroyed()) {
            this.win.webContents.send('agentdeck:view:error', { accountId, code, description: desc, url: validatedUrl });
          }
        }
      });
      await this.applyFingerprint(view.webContents, account);
      await view.webContents.loadURL(urlOverride || account.url).catch(() => undefined);
    } else if (urlOverride && urlOverride !== view.webContents.getURL()) {
      await view.webContents.loadURL(urlOverride).catch(() => undefined);
    } else {
      await this.applyFingerprint(view.webContents, account);
    }
    this.activeId = accountId;
    if (this.visible) this.applyBounds();
    this.broadcastState();
    return this.viewState();
  }

  private detachAll(): void {
    if (this.attachedId) {
      const v = this.views.get(this.attachedId);
      if (v) {
        try {
          (this.win as unknown as { contentView: { removeChildView: (v: WebContentsView) => void } }).contentView.removeChildView(v);
        } catch {
          /* ignore */
        }
      }
      this.attachedId = null;
    }
  }

  private applyBounds(): void {
    if (!this.activeId) return;
    const view = this.views.get(this.activeId);
    if (!view || view.webContents.isDestroyed()) return;
    if (this.attachedId !== this.activeId) {
      this.detachAll();
      const cv = (this.win as unknown as { contentView: { addChildView: (v: WebContentsView) => void } }).contentView;
      cv.addChildView(view);
      this.attachedId = this.activeId;
    }
    view.setBounds({
      x: Math.max(0, Math.round(this.bounds.x)),
      y: Math.max(0, Math.round(this.bounds.y)),
      width: Math.max(0, Math.round(this.bounds.width)),
      height: Math.max(0, Math.round(this.bounds.height)),
    });
  }

  setBounds(rect: { x: number; y: number; width: number; height: number; visible?: boolean }): void {
    this.bounds = { x: rect.x || 0, y: rect.y || 0, width: rect.width || 0, height: rect.height || 0 };
    this.visible = rect.visible === true && this.bounds.width > 0 && this.bounds.height > 0;
    if (this.visible) this.applyBounds();
    else this.detachAll();
  }

  hide(): void {
    this.visible = false;
    this.detachAll();
  }

  nav(action: 'back' | 'forward' | 'reload' | 'home'): AccountViewState {
    const view = this.activeId ? this.views.get(this.activeId) : undefined;
    if (view && !view.webContents.isDestroyed()) {
      const wc = view.webContents;
      try {
        if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
        else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
        else if (action === 'reload') wc.reload();
        else if (action === 'home') {
          const acc = this.accountForPartition(partitionForAccount(this.activeId as string));
          if (acc) void wc.loadURL(acc.url).catch(() => undefined);
        }
      } catch {
        /* ignore */
      }
    }
    return this.viewState();
  }

  closeActive(): AccountViewState {
    if (this.activeId) this.closeAccount(this.activeId);
    return this.viewState();
  }

  closeAccount(accountId: string): void {
    const view = this.views.get(accountId);
    if (view) {
      if (this.attachedId === accountId) this.detachAll();
      this.views.delete(accountId);
      try {
        if (!view.webContents.isDestroyed()) view.webContents.close();
      } catch {
        /* ignore */
      }
    }
    if (this.activeId === accountId) this.activeId = null;
    this.broadcastState();
  }

  async clearSession(accountId: string): Promise<{ ok: boolean }> {
    const partition = partitionForAccount(accountId);
    const ses = session.fromPartition(partition);
    await ses.clearStorageData();
    await ses.clearCache();
    const view = this.views.get(accountId);
    if (view && !view.webContents.isDestroyed()) view.webContents.reload();
    return { ok: true };
  }

  async importCookies(
    accountId: string,
    text: string,
  ): Promise<{ ok: boolean; imported: number; failed: number; rejected: number; filtered: number; warnings: string[]; format: string }> {
    const account = this.getAccount(accountId);
    const preset = getPlatformPreset(account.platformId);
    const defaultDomain = (() => {
      try {
        return new URL(account.url).hostname;
      } catch {
        return undefined;
      }
    })();
    const parsed = parseCookieImport(text, {
      defaultDomain,
      allowedDomains: preset?.hosts && preset.hosts.length > 0 ? preset.hosts : undefined,
    });
    const partition = partitionForAccount(accountId);
    const ses = session.fromPartition(partition);
    let imported = 0;
    let failed = 0;
    for (const c of parsed.cookies) {
      try {
        await ses.cookies.set(toElectronCookie(c));
        imported++;
      } catch {
        failed++;
      }
    }
    const view = this.views.get(accountId);
    if (view && !view.webContents.isDestroyed() && imported > 0) view.webContents.reload();
    return { ok: true, imported, failed, rejected: parsed.rejected, filtered: parsed.filtered, warnings: parsed.warnings, format: parsed.format };
  }

  async exportCookies(accountId: string): Promise<{ ok: boolean; count: number; json: string }> {
    const partition = partitionForAccount(accountId);
    const ses = session.fromPartition(partition);
    const cookies = await ses.cookies.get({});
    const sanitized = sanitizeCookiesForExport(cookies as never);
    return { ok: true, count: sanitized.length, json: JSON.stringify(sanitized, null, 2) };
  }

  async cookieCount(accountId: string): Promise<{ ok: boolean; count: number }> {
    const partition = partitionForAccount(accountId);
    const ses = session.fromPartition(partition);
    const cookies = await ses.cookies.get({});
    return { ok: true, count: cookies.length };
  }

  async openSeparateWindow(accountId: string): Promise<{ ok: boolean }> {
    const account = this.getAccount(accountId);
    const partition = await this.prepareSession(account);
    const win = new BrowserWindow({
      width: 1200,
      height: 840,
      title: `${account.name} — ${account.platformName || account.platformId}`,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.separateWindows.add(win);
    this.attachHardening(win.webContents, partition);
    win.on('closed', () => this.separateWindows.delete(win));
    void this.applyFingerprint(win.webContents, account);
    void win.loadURL(account.url).catch(() => undefined);
    return { ok: true };
  }

  disposeAll(): void {
    this.detachAll();
    for (const v of this.views.values()) {
      try {
        if (!v.webContents.isDestroyed()) v.webContents.close();
      } catch {
        /* ignore */
      }
    }
    this.views.clear();
    this.activeId = null;
    for (const w of this.separateWindows) {
      try {
        if (!w.isDestroyed()) w.close();
      } catch {
        /* ignore */
      }
    }
    this.separateWindows.clear();
  }
}
