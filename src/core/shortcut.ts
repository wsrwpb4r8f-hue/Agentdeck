/**
 * Global shortcut helpers (v0.2). Pure functions shared by Electron main, host validation and the renderer.
 * Electron's globalShortcut.register() returns false and never throws when a shortcut is occupied by the OS;
 * the main process reports the outcome through AgentDeckHost so the Settings UI can show it honestly.
 */

export const DEFAULT_GLOBAL_SHORTCUT = 'CommandOrControl+Shift+Space';

const NAMED_KEYS = new Set([
  'Space',
  'Tab',
  'Backspace',
  'Delete',
  'Insert',
  'Enter',
  'Return',
  'Esc',
  'Escape',
  'Up',
  'Down',
  'Left',
  'Right',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Plus',
  'Comma',
  'Minus',
  'Period',
  'Slash',
  'Semicolon',
  'Quote',
  'BracketLeft',
  'BracketRight',
  'Backslash',
  'Backquote',
]);

function isKeyToken(token: string): boolean {
  if (!token) return false;
  if (NAMED_KEYS.has(token)) return true;
  if (/^[a-z0-9]$/i.test(token)) return true;
  if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(token)) return true;
  if (/^(num|numpad)[0-9]$/i.test(token)) return true;
  return false;
}

export interface ShortcutValidation {
  ok: boolean;
  accelerator: string;
  error?: string;
}

/** Validate + normalize an Electron accelerator string (must have ≥1 modifier and exactly one key). */
export function validateAccelerator(input: string | undefined | null): ShortcutValidation {
  const raw = (input || '').trim();
  if (!raw) return { ok: false, accelerator: DEFAULT_GLOBAL_SHORTCUT, error: '快捷键不能为空' };
  const tokens = raw.split(/\s*\+\s*/).filter(Boolean);
  if (tokens.length < 2) return { ok: false, accelerator: raw, error: '需要至少一个修饰键 + 一个主键（例如 CommandOrControl+Shift+Space）' };
  const mods: string[] = [];
  let key = '';
  for (const tk of tokens) {
    const canon = canonModifier(tk);
    if (canon) {
      if (mods.includes(canon)) return { ok: false, accelerator: raw, error: '修饰键重复' };
      mods.push(canon);
    } else if (isKeyToken(tk)) {
      if (key) return { ok: false, accelerator: raw, error: '只能有一个主键' };
      key = /^f\d+$/i.test(tk) ? tk.toUpperCase() : tk.length === 1 ? tk.toUpperCase() : tk;
    } else {
      return { ok: false, accelerator: raw, error: `无法识别的按键：${tk}` };
    }
  }
  if (mods.length === 0) return { ok: false, accelerator: raw, error: '需要至少一个修饰键' };
  if (!key) return { ok: false, accelerator: raw, error: '缺少主键' };
  return { ok: true, accelerator: [...mods, key].join('+') };
}

function canonModifier(tk: string): string | null {
  const lower = tk.toLowerCase();
  if (lower === 'commandorcontrol' || lower === 'cmdorctrl') return 'CommandOrControl';
  if (lower === 'control' || lower === 'ctrl') return 'Control';
  if (lower === 'command' || lower === 'cmd') return 'Command';
  if (lower === 'alt' || lower === 'option') return 'Alt';
  if (lower === 'shift') return 'Shift';
  if (lower === 'super' || lower === 'meta') return 'Super';
  return null;
}

export function formatAcceleratorForDisplay(accel: string, platform: string): string {
  const isMac = platform === 'darwin';
  return accel
    .split('+')
    .map((tk) => {
      const t = tk.trim();
      if (t === 'CommandOrControl' || t === 'CmdOrCtrl') return isMac ? '⌘' : 'Ctrl';
      if (t === 'Command' || t === 'Cmd') return '⌘';
      if (t === 'Control' || t === 'Ctrl') return isMac ? '⌃' : 'Ctrl';
      if (t === 'Alt' || t === 'Option') return isMac ? '⌥' : 'Alt';
      if (t === 'Shift') return isMac ? '⇧' : 'Shift';
      if (t === 'Super' || t === 'Meta') return 'Super';
      if (t === 'Space') return 'Space';
      return t;
    })
    .join(isMac ? ' ' : ' + ');
}

/** Palette shortcut inside the app (Ctrl/Cmd + K) — always available in the renderer. */
export function isPaletteHotkey(e: { key: string; ctrlKey: boolean; metaKey: boolean; altKey?: boolean; shiftKey?: boolean }): boolean {
  if (!e || typeof e.key !== 'string') return false;
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return false;
  return e.key.toLowerCase() === 'k';
}
