import { describe, expect, it } from 'vitest';
import { createDefaultData } from '../src/core/store';
import { buildBackup, exportBackup, parseBackup, restoreBackup, BackupError } from '../src/core/backup';
import type { AppData } from '../src/core/types';

function sampleData(): AppData {
  const d = createDefaultData();
  d.accounts.push({
    id: 'acc_1',
    name: 'Muse 主力',
    platformId: 'muse',
    platformName: 'Muse',
    url: 'https://muse.ai',
    group: 'A',
    tags: ['主力'],
    proxy: 'http://user:pass@127.0.0.1:7890',
    quotaRemaining: 80,
    quotaTotal: 100,
    quotaUnit: '次',
    quotaResetAt: '2027-01-01T00:00:00.000Z',
    priority: true,
    note: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  });
  d.providers.push({
    id: 'pr_1',
    name: 'OpenAI',
    presetId: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-secret-123',
    model: 'gpt-4o-mini',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  });
  d.imageChannels[0].apiKey = 'img-secret-999';
  d.notes.push({ id: 'note_1', title: '笔记', content: '你好', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
  return d;
}

describe('backup export / import', () => {
  it('redacts API keys and MCP token when secrets are excluded', () => {
    const data = sampleData();
    const payload = buildBackup(data, { includeSecrets: false });
    expect(payload.includesSecrets).toBe(false);
    expect(payload.data.providers[0].apiKey).toBe('');
    expect(payload.data.imageChannels[0].apiKey).toBe('');
    const text = JSON.stringify(payload);
    expect(text).not.toContain('sk-secret-123');
    expect(text).not.toContain('img-secret-999');
    expect(text).not.toContain(data.settings.mcpToken);
    expect(text).not.toContain('"mcpToken"');
    // Account metadata is still present
    expect(payload.data.accounts).toHaveLength(1);
  });

  it('includes secrets only when explicitly requested', () => {
    const data = sampleData();
    const res = exportBackup(data, { includeSecrets: true });
    expect(res.encrypted).toBe(false);
    expect(res.filename).toContain('with-secrets');
    expect(res.text).toContain('sk-secret-123');
    expect(res.text).not.toContain(data.settings.mcpToken);
    expect(res.filename.endsWith('.agentdeck.json')).toBe(true);
  });

  it('encrypts backups with a password (AES-256-GCM) and restores them', () => {
    const data = sampleData();
    const res = exportBackup(data, { includeSecrets: true, password: 'my-pass-123' });
    expect(res.encrypted).toBe(true);
    expect(res.filename).toContain('encrypted');
    expect(res.text).not.toContain('sk-secret-123');
    expect(res.text).not.toContain('Muse 主力');
    const parsed = parseBackup(res.text);
    expect(parsed.encrypted).toBe(true);
    const target = createDefaultData();
    const snapshot = JSON.stringify(target);
    const { data: restored, summary } = restoreBackup(res.text, { password: 'my-pass-123', data: target, mode: 'merge' });
    expect(summary.accountsAdded).toBe(1);
    expect(summary.providersAdded).toBe(1);
    expect(restored.providers[0].apiKey).toBe('sk-secret-123');
    expect(restored.accounts[0].name).toBe('Muse 主力');
    // original target object is not mutated
    expect(JSON.stringify(target)).toBe(snapshot);
  });

  it('rejects wrong password and invalid files with clear errors', () => {
    const data = sampleData();
    const res = exportBackup(data, { includeSecrets: true, password: 'right-pass' });
    expect(() => restoreBackup(res.text, { password: 'wrong-pass', data: createDefaultData(), mode: 'merge' })).toThrowError(BackupError);
    expect(() => restoreBackup(res.text, { data: createDefaultData(), mode: 'merge' })).toThrowError(/口令/);
    expect(() => parseBackup('not json')).toThrowError(BackupError);
    expect(() => parseBackup(JSON.stringify({ format: 'other', schemaVersion: 1 }))).toThrowError(BackupError);
    expect(() => parseBackup(JSON.stringify({ format: 'agentdeck-backup', schemaVersion: 99, data: {} }))).toThrowError(BackupError);
    expect(() => exportBackup(data, { password: 'abc' })).toThrowError(BackupError);
  });

  it('merge keeps local API keys when the backup is redacted, and reports counts', () => {
    const local = sampleData();
    const backupSource = sampleData();
    backupSource.accounts[0].name = 'Muse 主力（改名）';
    backupSource.accounts[0].quotaRemaining = 42;
    backupSource.accounts.push({ ...backupSource.accounts[0], id: 'acc_2', name: 'Muse 小号', priority: true, quotaRemaining: 10 });
    backupSource.providers[0].name = 'OpenAI 更新';
    backupSource.notes.push({ id: 'note_2', title: '新笔记', content: 'abc', createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z' });
    const redacted = exportBackup(backupSource, { includeSecrets: false });

    const { data, summary } = restoreBackup(redacted.text, { data: local, mode: 'merge' });
    expect(summary.accountsUpdated).toBe(1);
    expect(summary.accountsAdded).toBe(1);
    expect(summary.providersUpdated).toBe(1);
    expect(summary.notesAdded).toBe(1);
    const acc1 = data.accounts.find((a) => a.id === 'acc_1');
    expect(acc1?.name).toBe('Muse 主力（改名）');
    expect(acc1?.quotaRemaining).toBe(42);
    // local API key preserved even though backup was redacted
    expect(data.providers[0].apiKey).toBe('sk-secret-123');
    expect(data.providers[0].name).toBe('OpenAI 更新');
    // exactly one priority account per platform after merge
    const priorities = data.accounts.filter((a) => a.platformId === 'muse' && a.priority);
    expect(priorities).toHaveLength(1);
    // local settings/mcp token untouched in merge
    expect(data.settings.mcpToken).toBe(local.settings.mcpToken);
  });

  it('replace swaps account/note sets while preserving local device secrets', () => {
    const local = sampleData();
    const backupSource = createDefaultData();
    backupSource.providers.push({ ...local.providers[0], apiKey: '', name: 'OpenAI 备份名' });
    backupSource.accounts.push({
      id: 'acc_9',
      name: 'Hark 1',
      platformId: 'hark',
      url: 'https://app.hark.com',
      group: '',
      tags: [],
      proxy: '',
      quotaRemaining: null,
      quotaTotal: null,
      quotaUnit: '次',
      quotaResetAt: null,
      note: '',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });
    const res = exportBackup(backupSource, { includeSecrets: false });
    const { data } = restoreBackup(res.text, { data: local, mode: 'replace' });
    expect(data.accounts.map((a) => a.id)).toEqual(['acc_9']);
    expect(data.notes).toHaveLength(0);
    expect(data.settings.mcpToken).toBe(local.settings.mcpToken);
    expect(data.providers[0].apiKey).toBe('sk-secret-123');
  });
});
