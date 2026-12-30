import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, Menu, Notification, shell } from 'electron';
import path from 'node:path';
import { AgentDeckHost } from '../core/host';
import { validateAccelerator } from '../core/shortcut';
import { AccountViewManager } from './account-views';
import { resolveDataDir, writeDataDirPointer, expandHome } from '../core/fs-atomic';

let mainWindow: BrowserWindow | null = null;
let host: AgentDeckHost | null = null;
let views: AccountViewManager | null = null;
let registeredShortcut: string | null = null;

/** v0.4: close every floating account window and restore the main window (fixes the "cannot see the main window again" problem). */
function resetWindowLayout(): { ok: boolean; message?: string } {
  try {
    views?.disposeAll();
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.setFullScreen(false);
      mainWindow.setBounds({ width: 1420, height: 900 });
      mainWindow.center();
    }
    return { ok: true, message: '已关闭所有账号浮动窗口并复位主窗口。' };
  } catch (err) {
    return { ok: false, message: (err as Error)?.message || String(err) };
  }
}

/** Register / unregister the global shortcut. Never throws; reports honest registration status. */
function applyGlobalShortcut(settings: { enabled: boolean; accelerator: string }): { registered: boolean; error?: string } {
  try {
    if (registeredShortcut) {
      try {
        globalShortcut.unregister(registeredShortcut);
      } catch {
        /* ignore */
      }
      registeredShortcut = null;
    }
    if (!settings.enabled) return { registered: false };
    const v = validateAccelerator(settings.accelerator);
    if (!v.ok) return { registered: false, error: v.error };
    let ok = false;
    try {
      ok = globalShortcut.register(v.accelerator, () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.send('agentdeck:open-palette');
      });
    } catch (err) {
      return { registered: false, error: (err as Error)?.message || String(err) };
    }
    if (ok) {
      registeredShortcut = v.accelerator;
      return { registered: true };
    }
    return { registered: false, error: `全局快捷键 ${v.accelerator} 注册失败（可能已被系统或其他应用占用）` };
  } catch (err) {
    return { registered: false, error: (err as Error)?.message || String(err) };
  }
}

function cleanUserAgent(ua: string): string {
  return (ua || '')
    .replace(/\s?(Electron|AgentDeck|agentdeck)\/\S+/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

app.setName('AgentDeck');

function createMainWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    title: 'AgentDeck',
    backgroundColor: '#0b0f14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  // Links that try to open a new window from the app shell go to the system browser.
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (/^https?:\/\//i.test(details.url)) void shell.openExternal(details.url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    views?.disposeAll();
    mainWindow = null;
  });

  void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
}

function registerIpc(): void {
  ipcMain.handle('agentdeck:dispatch', async (_event, type: string, payload: unknown) => {
    if (!host) throw new Error('应用尚未初始化');
    return host.dispatch(type, (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>);
  });

  ipcMain.handle('agentdeck:clipboard-write', (_event, text: string) => {
    clipboard.writeText(String(text ?? ''));
    return { ok: true };
  });

  ipcMain.handle('agentdeck:open-external', async (_event, url: string) => {
    if (!/^https?:\/\//i.test(String(url))) throw new Error('仅支持打开 http/https 链接');
    await shell.openExternal(String(url));
    return { ok: true };
  });

  ipcMain.handle('agentdeck:show-item', (_event, p: string) => {
    shell.showItemInFolder(String(p));
    return { ok: true };
  });

  ipcMain.handle('agentdeck:open-path', async (_event, p: string) => {
    const err = await shell.openPath(String(p));
    return { ok: !err, error: err || undefined };
  });

  ipcMain.handle('agentdeck:notify', (_event, title: string, body: string) => {
    try {
      if (!Notification.isSupported()) return { ok: false, error: '系统不支持桌面通知' };
      new Notification({ title: String(title || 'AgentDeck'), body: String(body || ''), silent: false }).show();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error)?.message || String(err) };
    }
  });

  // ---- account isolated web views ----
  ipcMain.handle('agentdeck:view:open', async (_event, accountId: string, url?: string) => {
    if (!views) throw new Error('窗口尚未就绪');
    return views.open(String(accountId), url);
  });
  ipcMain.handle('agentdeck:view:close', () => {
    if (!views) return { accountId: null, url: '', title: '', loading: false, canGoBack: false, canGoForward: false };
    return views.closeActive();
  });
  ipcMain.handle('agentdeck:view:setBounds', (_event, rect: { x: number; y: number; width: number; height: number; visible?: boolean }) => {
    views?.setBounds(rect);
    return { ok: true };
  });
  ipcMain.handle('agentdeck:view:nav', (_event, action: 'back' | 'forward' | 'reload' | 'home') => {
    if (!views) return null;
    return views.nav(action);
  });
  ipcMain.handle('agentdeck:view:state', () => {
    if (!views) return { accountId: null, url: '', title: '', loading: false, canGoBack: false, canGoForward: false };
    return views.viewState();
  });
  ipcMain.handle('agentdeck:view:openWindow', async (_event, accountId: string) => {
    if (!views) throw new Error('窗口尚未就绪');
    return views.openSeparateWindow(String(accountId));
  });
  ipcMain.handle('agentdeck:view:clearSession', async (_event, accountId: string) => {
    if (!views) throw new Error('窗口尚未就绪');
    return views.clearSession(String(accountId));
  });
  ipcMain.handle('agentdeck:view:importCookies', async (_event, accountId: string, text: string) => {
    if (!views) throw new Error('窗口尚未就绪');
    return views.importCookies(String(accountId), String(text ?? ''));
  });
  ipcMain.handle('agentdeck:view:exportCookies', async (_event, accountId: string) => {
    if (!views) throw new Error('窗口尚未就绪');
    return views.exportCookies(String(accountId));
  });
  ipcMain.handle('agentdeck:view:cookieCount', async (_event, accountId: string) => {
    if (!views) throw new Error('窗口尚未就绪');
    return views.cookieCount(String(accountId));
  });

  // v0.4: single-window reset / close floating account windows (menu + command palette + Settings).
  ipcMain.handle('agentdeck:reset-layout', () => resetWindowLayout());
}

function installMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [];
  if (process.platform === 'darwin') template.push({ role: 'appMenu' });
  template.push(
    { role: 'editMenu' },
    { role: 'windowMenu' },
    {
      label: '视图',
      submenu: [
        {
          label: '复位窗口布局 / 关闭浮动子窗',
          accelerator: 'CommandOrControl+Alt+R',
          click: () => resetWindowLayout(),
        },
      ],
    },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (gotLock) {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const cleanUa = cleanUserAgent(app.userAgentFallback);
    app.userAgentFallback = cleanUa;
    installMenu();

    // v0.4: relocatable data directory (pointer file allows moving data to a non-C: drive).
    const defaultDir = path.join(app.getPath('userData'));
    const pointerFile = path.join(defaultDir, 'data-dir.json');
    const envDir = process.env.AGENTDECK_DATA_DIR;
    const resolved = resolveDataDir({ defaultDir, pointerFile, envDir });
    if (resolved.source !== 'default' || resolved.warning) {
      // Persist / repair the pointer so the next launch lands in the same directory.
      try {
        writeDataDirPointer(pointerFile, resolved.dataDir);
      } catch {
        /* best-effort */
      }
    }
    const dataDir = resolved.dataDir;

    host = new AgentDeckHost({
      dataFile: path.join(dataDir, 'agentdeck.json'),
      imagesDir: path.join(dataDir, 'images'),
      info: {
        isElectron: true,
        platform: process.platform,
        defaultDataDir: defaultDir,
        pointerFile,
        dataDirSource: resolved.source,
      },
      hooks: {
        onAccountDeleted: (accountId) => views?.closeAccount(accountId),
        openAccountWeb: async (account) => {
          if (!views || !mainWindow) return { ok: false, message: '窗口尚未就绪' };
          await views.open(account.id);
          if (!mainWindow.isDestroyed()) mainWindow.webContents.send('agentdeck:open-account', account.id);
          return { ok: true };
        },
        applyGlobalShortcut: (settings) => applyGlobalShortcut(settings),
        resetWindowLayout: () => resetWindowLayout(),
      },
    });

    host.on('chat:event', (event) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('agentdeck:chat-event', event);
    });

    createMainWindow();
    if (mainWindow) views = new AccountViewManager(mainWindow, host, cleanUa);
    registerIpc();

    // Register the global shortcut (fails gracefully when occupied by the OS / another app).
    const sc = host.store.get().settings;
    host.setShortcutStatus(applyGlobalShortcut({ enabled: sc.globalShortcutEnabled, accelerator: sc.globalShortcutAccelerator }));

    // Restore the local MCP server and the OpenAI-compatible gateway if they were left enabled.
    void host.resumeMcpIfEnabled();
    void host.resumeGatewayIfEnabled();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    views?.disposeAll();
    if (host) void host.dispose();
  });
}
