import { afterEach, describe, expect, it } from 'vitest';
import { defaultBuiltinPlugins, runPlugin, scanPluginSource, validatePluginManifest, PLUGIN_PERMISSIONS } from '../src/core/plugins';
import type { PluginRecord } from '../src/core/types';
import { addAccount, cleanupHosts, makeHost } from './helpers';

afterEach(async () => {
  await cleanupHosts();
});

function plugin(source: string, permissions: string[] = [], enabled = true): PluginRecord {
  return {
    manifest: { id: 'test-plugin', name: 'Test', version: '1.0.0', description: 'd', permissions, entry: 'index.js' },
    source,
    enabled,
    createdAt: '',
    updatedAt: '',
  };
}

describe('local plugin sandbox (disabled by default, restricted vm context)', () => {
  it('ships two harmless built-in example plugins, both disabled by default', () => {
    const builtins = defaultBuiltinPlugins();
    expect(builtins.map((p) => p.manifest.id)).toEqual(['quota-formatter', 'word-counter']);
    expect(builtins.every((p) => p.enabled === false && p.builtin === true)).toBe(true);
    expect(builtins[0].manifest.permissions).toEqual(['quota:read']);
    expect(builtins[1].manifest.permissions).toEqual(['text:transform']);
  });

  it('refuses to run a disabled plugin', () => {
    const rec = plugin('(function (input) { return input; })', ['text:transform'], false);
    const res = runPlugin(rec, 'hi', {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('未启用');
  });

  it('validates manifests and permissions', () => {
    expect(validatePluginManifest({ id: 'my-plugin', name: 'My Plugin', permissions: ['text:transform'] })).toMatchObject({ ok: true, manifest: { id: 'my-plugin', entry: 'index.js' } });
    expect(validatePluginManifest({ id: 'x', name: 'Bad id' }).ok).toBe(false);
    expect(validatePluginManifest({ id: 'ok-id', name: '' }).ok).toBe(false);
    expect(validatePluginManifest({ id: 'ok-id', name: 'N', permissions: ['fs:write'] }).ok).toBe(false);
    expect(validatePluginManifest(null).ok).toBe(false);
    expect(PLUGIN_PERMISSIONS).toContain('quota:read');
  });

  it('runs built-in examples: word-counter on input and quota-formatter on read-only ctx data', () => {
    const [formatter, counter] = defaultBuiltinPlugins().map((p) => ({ ...p, enabled: true }));
    const wc = runPlugin(counter, 'hello world\n你好', {});
    expect(wc.ok).toBe(true);
    expect(wc.output).toEqual({ chars: 14, lines: 2, words: 4 });

    const qf = runPlugin(formatter, '', { quota: [{ platformId: 'muse', platformName: 'Muse', totalRemaining: 90, totalCapacity: 100, unit: '次', accountCount: 3, usableCount: 2 }] });
    expect(qf.ok).toBe(true);
    expect(String(qf.output)).toContain('Muse: 90/100 次 · 可用 2/3');
    // empty quota data → honest message
    expect(runPlugin(formatter, '', {}).output).toBe('暂无额度数据');
  });

  it('only injects data allowed by manifest permissions', () => {
    const noPerm = plugin('(function (input, ctx) { return Object.keys(ctx); })', [], true);
    expect(runPlugin(noPerm, '', { quota: [1], usage: {}, notes: [] }).output).toEqual([]);
    const withPerm = plugin('(function (input, ctx) { return Object.keys(ctx); })', ['quota:read', 'usage:read'], true);
    expect((runPlugin(withPerm, '', { quota: [1], usage: {}, notes: [] }).output as string[]).sort()).toEqual(['quota', 'usage']);
  });

  it('enforces a strict timeout for runaway plugins', () => {
    const spin = plugin('(function () { while (true) {} })', [], true);
    const res = runPlugin(spin, '', {}, { timeoutMs: 60 });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('超时');
    expect(res.ms).toBeLessThan(2000);
  });

  it('blocks fs / child_process / network / eval attempts (static deny-list + missing globals in vm)', () => {
    for (const src of [
      "(function () { return require('node:fs'); })",
      "(function () { return process.env; })",
      "(function () { return fetch('https://example.com'); })",
      "(function () { return globalThis.process; })",
      "(function () { return eval('1+1'); })",
      "(function () { return import('node:fs'); })",
    ]) {
      expect(scanPluginSource(src)).toBeTruthy();
      const r = runPlugin(plugin(src, [], true), '', {});
      expect(r.ok).toBe(false);
      expect(r.error).toContain('沙箱权限被拒绝');
    }
    // even if the deny-list were bypassed, the vm context has no process/Buffer/require/fetch
    const probe = plugin("(function () { return [typeof globalThis['pro'+'cess'], typeof globalThis['requ'+'ire'], typeof globalThis['fet'+'ch'], typeof globalThis['Buf'+'fer']].join(','); })", [], true);
    expect(runPlugin(probe, '', {}).output).toBe('undefined,undefined,undefined,undefined');
  });

  it('rejects non-function entries and non-serializable output', () => {
    expect(runPlugin(plugin('42', [], true), '', {}).ok).toBe(false);
    const circular = plugin('(function () { var a = {}; a.self = a; return a; })', [], true);
    const res = runPlugin(circular, '', {});
    expect(res.ok).toBe(false);
    expect(res.error).toContain('JSON');
  });
});

describe('host plugin actions', () => {
  it('keeps plugins disabled by default, enables explicitly, runs with read-only data, and resets built-ins', async () => {
    const { host } = makeHost();
    await addAccount(host, { name: 'Muse A', platformId: 'muse', quotaRemaining: 80, quotaTotal: 100, quotaUnit: '次' });
    const state = host.store.get();
    expect(state.plugins.every((p) => !p.enabled)).toBe(true);

    // run before enabling → refused
    const denied = (await host.dispatch('plugin.run', { id: 'quota-formatter' })) as any;
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('未启用');

    // enable + run
    await host.dispatch('plugin.setEnabled', { id: 'quota-formatter', enabled: true });
    const ran = (await host.dispatch('plugin.run', { id: 'quota-formatter' })) as any;
    expect(ran.ok).toBe(true);
    expect(String(ran.output)).toContain('Muse: 80/100 次');

    await host.dispatch('plugin.setEnabled', { id: 'word-counter', enabled: true });
    const wc = (await host.dispatch('plugin.run', { id: 'word-counter', input: 'one two' })) as any;
    expect(wc.output).toEqual({ chars: 7, lines: 1, words: 2 });

    // saving a custom plugin: validated, source scanned, disabled by default; editing source disables again
    const saved = (await host.dispatch('plugin.save', {
      manifest: { id: 'upper-case', name: 'Upper', version: '1.0.0', description: 'uppercase text', permissions: ['text:transform'], entry: 'index.js' },
      source: '(function (input) { return String(input).toUpperCase(); })',
    })) as any;
    expect(saved.ok).toBe(true);
    expect(saved.plugin.enabled).toBe(false);
    await host.dispatch('plugin.setEnabled', { id: 'upper-case', enabled: true });
    expect(((await host.dispatch('plugin.run', { id: 'upper-case', input: 'abc' })) as any).output).toBe('ABC');
    await host.dispatch('plugin.save', {
      manifest: { id: 'upper-case', name: 'Upper', version: '1.0.1', description: 'v2', permissions: ['text:transform'], entry: 'index.js' },
      source: '(function (input) { return String(input).toLowerCase(); })',
    });
    expect(host.store.get().plugins.find((p) => p.manifest.id === 'upper-case')?.enabled).toBe(false);
    await expect(host.dispatch('plugin.save', { manifest: { id: 'bad', name: 'Bad' }, source: "(function(){ return require('fs'); })" })).rejects.toThrow(/沙箱/);

    await host.dispatch('plugin.delete', { id: 'upper-case' });
    expect(host.store.get().plugins.some((p) => p.manifest.id === 'upper-case')).toBe(false);

    await host.dispatch('plugin.resetBuiltins', {});
    expect(host.store.get().plugins.filter((p) => p.builtin)).toHaveLength(2);
  });
});
