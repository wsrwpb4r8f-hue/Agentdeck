import { describe, expect, it } from 'vitest';
import { buildPaletteItems, executePaletteAction, fuzzyScore, searchPaletteItems, scorePaletteItem, type PaletteHandlers } from '../src/renderer/lib/command-palette';
import { formatAcceleratorForDisplay, isPaletteHotkey, validateAccelerator, DEFAULT_GLOBAL_SHORTCUT } from '../src/core/shortcut';
import { createDefaultData } from '../src/core/store';

const t = (key: string, vars?: Record<string, string | number>) => {
  let s = key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, String(v));
  return s;
};

function sampleState() {
  const d = createDefaultData();
  d.accounts.push({
    id: 'acc_1', name: 'Muse 主力', platformId: 'muse', platformName: 'Muse', url: 'https://muse.ai', group: '工作', tags: ['主力'], proxy: '', quotaRemaining: 80, quotaTotal: 100, quotaUnit: '次', quotaResetAt: null, priority: true, note: '', createdAt: '', updatedAt: '',
  });
  d.accounts.push({
    id: 'acc_2', name: 'Hark 备用', platformId: 'hark', platformName: 'Hark', url: 'https://app.hark.com', group: '', tags: [], proxy: '', quotaRemaining: null, quotaTotal: null, quotaUnit: '次', quotaResetAt: null, priority: false, note: '', createdAt: '', updatedAt: '',
  });
  d.notes.push({ id: 'note_1', title: '购物对比', content: 'A 比 B 便宜', source: 'ChatGPT', createdAt: '', updatedAt: '' });
  return d;
}

describe('command palette search & dispatch', () => {
  it('builds view, account, platform, studio, note and template items from state', () => {
    const items = buildPaletteItems(sampleState(), 'zh', t);
    const ids = items.map((i) => i.id);
    expect(ids).toContain('nav:usage');
    expect(ids).toContain('nav:canvas');
    expect(ids).toContain('nav:schedules');
    expect(ids).toContain('account:acc_1');
    expect(ids).toContain('quota:acc_2');
    expect(ids).toContain('switch:muse');
    expect(ids).toContain('switch:hark');
    expect(ids).not.toContain('switch:chatgpt'); // no accounts on that platform
    expect(ids).toContain('studio:chat:broadcast');
    expect(ids).toContain('studio:image');
    expect(ids).toContain('studio:saved');
    expect(ids).toContain('note:note_1');
    expect(items.some((i) => i.id.startsWith('template:'))).toBe(true);
    expect(ids).toContain('action:refresh-quota-all');
    expect(items.find((i) => i.id === 'account:acc_1')?.keywords).toEqual(expect.arrayContaining(['Muse 主力', 'muse', '工作', '主力']));
  });

  it('filters with substring and subsequence fuzzy matching and ranks best matches first', () => {
    const items = buildPaletteItems(sampleState(), 'zh', t);
    expect(fuzzyScore('muse', 'Muse 主力')).toBeGreaterThan(0);
    expect(fuzzyScore('muse', 'Hark')).toBe(0);
    expect(fuzzyScore('ms力', 'Muse 主力')).toBeGreaterThan(0); // subsequence on mixed text
    expect(fuzzyScore('', 'anything')).toBe(1);

    const muse = searchPaletteItems(items, 'muse');
    expect(muse.length).toBeGreaterThan(0);
    expect(muse[0].id === 'account:acc_1' || muse[0].id === 'switch:muse').toBe(true);
    expect(muse.some((i) => i.id === 'account:acc_1')).toBe(true);
    expect(muse.every((i) => scorePaletteItem('muse', i) > 0)).toBe(true);

    const byKeyword = searchPaletteItems(items, '额度');
    expect(byKeyword.some((i) => i.action.type === 'refreshQuota')).toBe(true);
    expect(searchPaletteItems(items, 'zzzzzz-nope')).toEqual([]);
    expect(searchPaletteItems(items, '', 5)).toHaveLength(5);
  });

  it('executes each action through injected handlers', () => {
    const calls: string[] = [];
    const handlers: PaletteHandlers = {
      nav: (n) => calls.push(`nav:${n}`),
      openAccount: (id) => calls.push(`open:${id}`),
      autoSwitch: (p) => calls.push(`switch:${p}`),
      openStudio: (tab, mode) => calls.push(`studio:${tab}:${mode || ''}`),
      openNote: (id) => calls.push(`note:${id}`),
      applyTemplate: (id) => calls.push(`tpl:${id}`),
      refreshQuota: (id) => calls.push(`refresh:${id || 'all'}`),
      openQuota: (id) => calls.push(`quota:${id}`),
    };
    const items = buildPaletteItems(sampleState(), 'zh', t);
    const run = (id: string) => executePaletteAction(items.find((i) => i.id === id)!.action, handlers);
    expect(run('nav:usage')).toBe('nav:usage');
    expect(run('account:acc_1')).toBe('openAccount:acc_1');
    expect(run('switch:muse')).toBe('autoSwitch:muse');
    expect(run('studio:chat:discussion')).toBe('studio:chat:discussion');
    expect(run('note:note_1')).toBe('openNote:note_1');
    expect(run('action:refresh-quota-all')).toBe('refreshQuota:all');
    expect(run('quota:acc_2')).toBe('openQuota:acc_2');
    expect(calls).toEqual(['nav:usage', 'open:acc_1', 'switch:muse', 'studio:chat:discussion', 'note:note_1', 'refresh:all', 'quota:acc_2']);
  });
});

describe('shortcut helpers', () => {
  it('validates + normalizes Electron accelerators', () => {
    expect(validateAccelerator(DEFAULT_GLOBAL_SHORTCUT)).toEqual({ ok: true, accelerator: 'CommandOrControl+Shift+Space' });
    expect(validateAccelerator('ctrl + alt + k')).toEqual({ ok: true, accelerator: 'Control+Alt+K' });
    expect(validateAccelerator('cmdorctrl+shift+f5')).toEqual({ ok: true, accelerator: 'CommandOrControl+Shift+F5' });
    expect(validateAccelerator('').ok).toBe(false);
    expect(validateAccelerator('Ctrl').ok).toBe(false);
    expect(validateAccelerator('Ctrl+Shift').ok).toBe(false);
    expect(validateAccelerator('Ctrl+A+B').ok).toBe(false);
    expect(validateAccelerator('Ctrl+Shift+Space+F1').ok).toBe(false);
    expect(validateAccelerator('Ctrl+NotAKey').ok).toBe(false);
  });

  it('formats accelerators per platform and detects the in-app palette hotkey', () => {
    expect(formatAcceleratorForDisplay('CommandOrControl+Shift+Space', 'darwin')).toBe('⌘ ⇧ Space');
    expect(formatAcceleratorForDisplay('CommandOrControl+Shift+Space', 'linux')).toBe('Ctrl + Shift + Space');
    expect(isPaletteHotkey({ key: 'k', ctrlKey: true, metaKey: false })).toBe(true);
    expect(isPaletteHotkey({ key: 'K', ctrlKey: false, metaKey: true })).toBe(true);
    expect(isPaletteHotkey({ key: 'k', ctrlKey: true, metaKey: false, shiftKey: true })).toBe(false);
    expect(isPaletteHotkey({ key: 'j', ctrlKey: true, metaKey: false })).toBe(false);
  });
});
