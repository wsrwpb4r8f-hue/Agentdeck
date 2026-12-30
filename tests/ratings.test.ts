import { afterEach, describe, expect, it } from 'vitest';
import { exportBackup, restoreBackup } from '../src/core/backup';
import { createDefaultData } from '../src/core/store';
import type { AppData } from '../src/core/types';
import { addAccount, addProvider, cleanupHosts, makeHost } from './helpers';

afterEach(async () => {
  await cleanupHosts();
});

describe('answer ratings / tags / favorites (host persistence)', () => {
  it('saves, updates, toggles favorite and deletes a rating keyed by runId + participant', async () => {
    const { host } = makeHost();
    const base = {
      runId: 'req_1',
      participant: 'p0',
      providerId: 'pr_1',
      providerName: 'OpenAI',
      model: 'gpt-4o',
      stage: 'broadcast',
      label: 'OpenAI · gpt-4o',
      mode: 'broadcast',
      prompt: 'hello',
      text: 'answer text',
    };
    const r1 = (await host.dispatch('rating.save', { rating: { ...base, stars: 4, favorite: true, tags: ['准确', '简洁', ' 准确 '] } })) as any;
    expect(r1.ok).toBe(true);
    expect(r1.rating).toMatchObject({ stars: 4, favorite: true, tags: ['准确', '简洁'] });
    expect(host.store.get().ratings).toHaveLength(1);

    // same runId+participant updates in place
    const r2 = (await host.dispatch('rating.save', { rating: { ...base, stars: 5, tags: ['有幻觉'] } })) as any;
    expect(r2.rating.id).toBe(r1.rating.id);
    expect(r2.rating.stars).toBe(5);
    expect(r2.rating.favorite).toBe(true); // untouched field preserved
    expect(r2.rating.tags).toEqual(['有幻觉']);
    expect(host.store.get().ratings).toHaveLength(1);

    // stars clamp 0-5
    const r3 = (await host.dispatch('rating.save', { rating: { ...base, stars: 99 } })) as any;
    expect(r3.rating.stars).toBe(5);

    const fav = (await host.dispatch('rating.toggleFavorite', { id: r1.rating.id })) as any;
    expect(fav.favorite).toBe(false);

    await host.dispatch('rating.delete', { id: r1.rating.id });
    expect(host.store.get().ratings).toHaveLength(0);

    await expect(host.dispatch('rating.save', { rating: { stars: 3 } })).rejects.toThrow(/runId/);
  });

  it('persists ratings across store reload', async () => {
    const { host, dataFile } = makeHost();
    await host.dispatch('rating.save', { rating: { runId: 'req_x', participant: 'p1', model: 'deepseek-chat', providerName: 'DeepSeek', providerId: 'pr_2', stars: 4, favorite: true, tags: ['详细'], text: 'ok', prompt: 'q', stage: 'broadcast', label: 'DeepSeek' } });
    await host.dispose();
    const { AgentDeckStore } = await import('../src/core/store');
    const reloaded = new AgentDeckStore(dataFile);
    expect(reloaded.get().ratings).toHaveLength(1);
    expect(reloaded.get().ratings[0]).toMatchObject({ model: 'deepseek-chat', stars: 4, favorite: true, tags: ['详细'] });
  });
});

describe('backup / restore round-trip for v0.2 / v0.3 data', () => {
  function richData(): AppData {
    const d = createDefaultData();
    d.settings.sync.webdavUrl = 'https://dav.secret.example/agentdeck/';
    d.settings.sync.password = 'dav-super-secret-password';
    d.settings.sync.passphrase = 'sync-passphrase-secret';
    d.accounts.push({
      id: 'acc_1', name: 'Muse', platformId: 'muse', url: 'https://muse.ai', group: '', tags: [], proxy: 'http://u:p%40ss@1.2.3.4:8080', quotaRemaining: 10, quotaTotal: 100, quotaUnit: '次', quotaResetAt: null, note: '', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      quotaProbe: { adapterId: 'http-json', url: 'https://example.com/q', headers: { Authorization: 'Bearer abc123' }, remainingPath: 'data.r' }, timezoneAlign: true, fingerprint: { enabled: true, preset: 'chrome-win' },
    });
    d.providers.push({ id: 'pr_1', name: 'OpenAI', presetId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-backup-secret-123', model: 'gpt-4o', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
    d.videoChannels.push({ id: 'vc_1', name: 'V', presetId: 'custom-rest', baseUrl: 'https://v.example', apiKey: 'vk-secret-999', model: '', submitPath: '/video', statusPath: '', taskIdPath: '', videoUrlPath: '', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
    d.usageLedger.push({ id: 'use_1', ts: '2026-12-30T00:00:00Z', providerId: 'pr_1', providerName: 'OpenAI', model: 'gpt-4o', mode: 'broadcast', promptTokens: 10, completionTokens: 5, totalTokens: 15, usageAvailable: true, ok: true });
    d.ratings.push({ id: 'rt_1', runId: 'r1', participant: 'p0', providerId: 'pr_1', providerName: 'OpenAI', model: 'gpt-4o', stage: 'broadcast', label: 'OpenAI · gpt-4o', mode: 'broadcast', prompt: 'q', text: 'a', stars: 5, favorite: true, tags: ['准确'], createdAt: '2026-12-30T00:00:00Z', updatedAt: '2026-12-30T00:00:00Z' });
    d.proxyNodes.push({ id: 'pn_1', name: 'Node1', url: 'http://1.2.3.4:8080', protocol: 'http', host: '1.2.3.4', port: 8080, exitRegion: 'Tokyo, Japan', exitTimezone: 'Asia/Tokyo', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
    d.storyboards[0].scenes.push({ id: 'sc_1', title: 'S1', prompt: 'p', x: 10, y: 20, referenceImages: [], status: 'idle', updatedAt: '2026-12-01T00:00:00Z' });
    d.storyboards[0].connections.push({ from: 'sc_1', to: 'sc_1' });
    // Deterministic (not wall-clock dependent): the backup copy must be newer than the local default storyboard.
    d.storyboards[0].updatedAt = new Date(Date.now() + 3_600_000).toISOString();
    d.schedules.push({ id: 'sch_1', name: 'Daily', prompt: 'p {{input}}', input: 'x', providerIds: ['pr_1'], mode: 'broadcast', rule: { type: 'daily', time: '09:00' }, enabled: true, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });
    d.plugins[0].enabled = true; // quota-formatter enabled locally
    return d;
  }

  it('redacts API keys, video keys, sync credentials & forces plugins disabled on export', () => {
    const d = richData();
    const exported = exportBackup(d, { includeSecrets: false });
    expect(exported.text).not.toContain('sk-backup-secret-123');
    expect(exported.text).not.toContain('vk-secret-999');
    expect(exported.text).not.toContain('dav-super-secret-password');
    expect(exported.text).not.toContain('sync-passphrase-secret');
    expect(exported.text).not.toContain('dav.secret.example');
    const payload = JSON.parse(exported.text);
    expect(payload.data.plugins.every((p: any) => p.enabled === false)).toBe(true);
    expect(payload.data.usageLedger).toHaveLength(1);
    expect(payload.data.ratings).toHaveLength(1);
    expect(payload.data.proxyNodes).toHaveLength(1);
    expect(payload.data.storyboards[0].scenes).toHaveLength(1);
    expect(payload.data.schedules).toHaveLength(1);
  });

  it('round-trips encrypted backup: merge updates, replace keeps local keys & sync secrets', () => {
    const src = richData();
    const exported = exportBackup(src, { includeSecrets: true, password: 'pass-1234' });
    expect(exported.text).not.toContain('sk-backup-secret-123');

    const target = createDefaultData();
    target.settings.sync.webdavUrl = 'https://local.dav/agentdeck/';
    target.settings.sync.password = 'local-dav-secret';
    const merged = restoreBackup(exported.text, { password: 'pass-1234', data: target, mode: 'merge' });
    expect(merged.summary.usageAdded).toBe(1);
    expect(merged.summary.ratingsAdded).toBe(1);
    expect(merged.summary.proxyNodesAdded).toBeGreaterThanOrEqual(1);
    expect(merged.summary.schedulesAdded).toBe(1);
    expect(merged.data.ratings[0].stars).toBe(5);
    expect(merged.data.usageLedger[0].totalTokens).toBe(15);
    expect(merged.data.storyboards[0].scenes[0].prompt).toBe('p');
    expect(merged.data.settings.sync.password).toBe('local-dav-secret'); // never overwritten from backup
    // plugin opt-in state is NOT taken from backup when newly added
    expect(merged.data.plugins.find((p) => p.manifest.id === 'quota-formatter')?.enabled).toBe(false);

    const replaced = restoreBackup(exported.text, { password: 'pass-1234', data: target, mode: 'replace' });
    expect(replaced.data.accounts[0].quotaProbe?.remainingPath).toBe('data.r');
    expect(replaced.data.settings.sync.webdavUrl).toBe('https://local.dav/agentdeck/');
    expect(replaced.data.settings.sync.password).toBe('local-dav-secret');
    expect(replaced.data.plugins.find((p) => p.manifest.id === 'quota-formatter')?.enabled).toBe(false);
    const ids = replaced.data.videoChannels.map((c) => c.id);
    expect(ids).toEqual(['vc_1']);
  });

  it('host backup.import triggers plugin/shortcut/scheduler sync and keeps sync settings', async () => {
    const { host } = makeHost();
    const a = await addAccount(host, { name: 'A' });
    await addProvider(host, { name: 'P' });
    await host.dispatch('sync.update', { patch: { webdavUrl: 'https://dav.local/agentdeck/', password: 'pw', passphrase: 'pass1234' } });
    const exp = (await host.dispatch('backup.export', { includeSecrets: true, password: 'op-pass-1' })) as any;
    await host.dispatch('backup.import', { text: exp.text, password: 'op-pass-1', mode: 'merge' });
    expect(host.store.get().settings.sync.webdavUrl).toBe('https://dav.local/agentdeck/');
    expect(host.store.get().settings.sync.passphrase).toBe('pass1234');
    expect(host.store.get().accounts[0].id).toBe(a.id);
  });
});
