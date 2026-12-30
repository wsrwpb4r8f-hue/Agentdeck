import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentDeckStore, createDefaultData } from '../src/core/store';

const dirs: string[] = [];
function tmpFile(name = 'agentdeck.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentdeck-store-'));
  dirs.push(dir);
  return path.join(dir, name);
}

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('AgentDeckStore (local JSON persistence)', () => {
  it('creates a fresh store with seeded templates, image channels and MCP token', () => {
    const file = tmpFile();
    const store = new AgentDeckStore(file);
    const data = store.get();
    expect(fs.existsSync(file)).toBe(true);
    expect(data.schemaVersion).toBe(1);
    expect(data.templates).toHaveLength(5);
    expect(data.imageChannels.length).toBeGreaterThanOrEqual(4);
    expect(data.settings.mcpToken).toMatch(/^[0-9a-f]{48}$/);
    expect(data.settings.autoSwitch.enabled).toBe(true);
    expect(data.settings.autoSwitch.strategy).toBe('remaining_desc');
    expect(data.accounts).toEqual([]);
    expect(data.providers).toEqual([]);
  });

  it('persists mutations atomically and reloads from disk', () => {
    const file = tmpFile();
    const store = new AgentDeckStore(file);
    store.mutate((d) => {
      d.accounts.push({
        id: 'acc_x',
        name: 'Test',
        platformId: 'muse',
        url: 'https://muse.ai',
        group: '',
        tags: [],
        proxy: '',
        quotaRemaining: 5,
        quotaTotal: 10,
        quotaUnit: '次',
        quotaResetAt: null,
        note: '',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      });
    });
    const reloaded = new AgentDeckStore(file);
    expect(reloaded.get().accounts).toHaveLength(1);
    expect(reloaded.get().accounts[0].name).toBe('Test');
    // no leftover temp files
    const leftovers = fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.tmp-'));
    expect(leftovers).toHaveLength(0);
  });

  it('does not change state when a mutator throws (copy-on-write)', () => {
    const file = tmpFile();
    const store = new AgentDeckStore(file);
    const before = JSON.stringify(store.get());
    expect(() =>
      store.mutate((d) => {
        d.accounts.push({ id: 'nope' } as never);
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(JSON.stringify(store.get())).toBe(before);
  });

  it('backs up corrupt data files and recovers with defaults', () => {
    const file = tmpFile();
    fs.writeFileSync(file, '{ this is not json');
    const store = new AgentDeckStore(file);
    expect(store.get().accounts).toEqual([]);
    const files = fs.readdirSync(path.dirname(file));
    expect(files.some((f) => f.includes('.corrupt-'))).toBe(true);
    // new valid file written
    expect(() => JSON.parse(fs.readFileSync(file, 'utf8'))).not.toThrow();
  });

  it('coerces older/partial data to current schema defaults', () => {
    const file = tmpFile();
    const partial = {
      schemaVersion: 1,
      accounts: null,
      settings: { theme: 'light', autoSwitch: { strategy: 'round_robin' } },
    };
    fs.writeFileSync(file, JSON.stringify(partial));
    const store = new AgentDeckStore(file);
    const data = store.get();
    expect(data.settings.theme).toBe('light');
    expect(data.settings.language).toBe('zh');
    expect(data.settings.autoSwitch.strategy).toBe('round_robin');
    expect(data.settings.autoSwitch.enabled).toBe(true);
    expect(data.settings.autoSwitch.maxRetries).toBe(3);
    expect(data.settings.mcpToken).toMatch(/^[0-9a-f]{48}$/);
    expect(data.templates).toHaveLength(5);
    expect(data.accounts).toEqual([]);
  });

  it('notifies change listeners', () => {
    const file = tmpFile();
    const store = new AgentDeckStore(file);
    let calls = 0;
    const off = store.onChange(() => calls++);
    store.mutate((d) => {
      d.settings.theme = 'light';
    });
    off();
    store.mutate((d) => {
      d.settings.theme = 'dark';
    });
    expect(calls).toBe(1);
    expect(createDefaultData().settings.theme).toBe('dark');
  });
});
