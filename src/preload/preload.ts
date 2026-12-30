import { contextBridge, ipcRenderer } from 'electron';

type Unsub = () => void;

function subscribe(channel: string, cb: (payload: unknown) => void): Unsub {
  const listener = (_event: unknown, payload: unknown) => cb(payload);
  ipcRenderer.on(channel, listener as never);
  return () => {
    ipcRenderer.removeListener(channel, listener as never);
  };
}

const api = {
  isElectron: true as const,

  /** Generic action dispatcher → AgentDeckHost.dispatch(type, payload) */
  dispatch: (type: string, payload: unknown = {}): Promise<unknown> => ipcRenderer.invoke('agentdeck:dispatch', type, payload),

  /** Streaming orchestration events (chat: delta / switch / done / complete …) */
  onChatEvent: (cb: (event: unknown) => void): Unsub => subscribe('agentdeck:chat-event', cb),

  /** Main process asks the renderer to open an account's embedded web workspace */
  onOpenAccount: (cb: (accountId: string) => void): Unsub => subscribe('agentdeck:open-account', (p) => cb(String(p))),

  /** Global shortcut triggered → show the command palette */
  onOpenPalette: (cb: () => void): Unsub => subscribe('agentdeck:open-palette', () => cb()),

  /** Desktop notification (budget alerts / scheduled results) */
  notify: (title: string, body: string) => ipcRenderer.invoke('agentdeck:notify', title, body),

  accountView: {
    open: (accountId: string, url?: string) => ipcRenderer.invoke('agentdeck:view:open', accountId, url),
    closeActive: () => ipcRenderer.invoke('agentdeck:view:close'),
    setBounds: (rect: { x: number; y: number; width: number; height: number; visible: boolean }) =>
      ipcRenderer.invoke('agentdeck:view:setBounds', rect),
    nav: (action: 'back' | 'forward' | 'reload' | 'home') => ipcRenderer.invoke('agentdeck:view:nav', action),
    state: () => ipcRenderer.invoke('agentdeck:view:state'),
    onState: (cb: (state: unknown) => void): Unsub => subscribe('agentdeck:view:state', cb),
    onError: (cb: (info: unknown) => void): Unsub => subscribe('agentdeck:view:error', cb),
    openWindow: (accountId: string) => ipcRenderer.invoke('agentdeck:view:openWindow', accountId),
    clearSession: (accountId: string) => ipcRenderer.invoke('agentdeck:view:clearSession', accountId),
    importCookies: (accountId: string, text: string) => ipcRenderer.invoke('agentdeck:view:importCookies', accountId, text),
    exportCookies: (accountId: string) => ipcRenderer.invoke('agentdeck:view:exportCookies', accountId),
    cookieCount: (accountId: string) => ipcRenderer.invoke('agentdeck:view:cookieCount', accountId),
  },

  clipboardWrite: (text: string) => ipcRenderer.invoke('agentdeck:clipboard-write', text),
  openExternal: (url: string) => ipcRenderer.invoke('agentdeck:open-external', url),
  showItemInFolder: (p: string) => ipcRenderer.invoke('agentdeck:show-item', p),
  openPath: (p: string) => ipcRenderer.invoke('agentdeck:open-path', p),
};

export type AgentDeckPreloadApi = typeof api;

contextBridge.exposeInMainWorld('agentdeck', api);
