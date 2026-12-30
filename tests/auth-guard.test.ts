import { afterEach, describe, expect, it } from 'vitest';
import { addProvider, cleanupHosts, createMockFetch, jsonRes, makeHost, sseRes, waitComplete } from './helpers';

afterEach(async () => {
  await cleanupHosts();
});

describe('API key 401/403 health guard', () => {
  it('marks an endpoint auth_error after 2 consecutive 401/403s and excludes it from failover until re-tested or edited', async () => {
    const m = createMockFetch();
    let aModelsStatus = 401;
    let aChatStatus = 401;
    m.addRoute('https://a.local/v1/models', () => (aModelsStatus === 200 ? jsonRes({ data: [{ id: 'm1' }] }) : jsonRes({ error: { message: 'invalid api key' } }, aModelsStatus)));
    m.addRoute('https://a.local/v1/chat/completions', () => jsonRes({ error: { message: 'incorrect api key provided' } }, aChatStatus));
    m.addRoute('https://b.local/v1/chat/completions', () => sseRes('from backup', { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 }));
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p1 = await addProvider(host, { name: 'A', baseUrl: 'https://a.local/v1', model: 'm1', group: 'g', apiKey: 'sk-bad-000000' });
    const p2 = await addProvider(host, { name: 'B', baseUrl: 'https://b.local/v1', model: 'm2', group: 'g', apiKey: 'sk-good-00000' });

    const run = async (requestId: string, providerId: string) => {
      const done = waitComplete(host, requestId);
      await host.dispatch('chat.start', { request: { requestId, mode: 'broadcast', prompt: 'hi', targets: [{ providerId }] } });
      return done;
    };

    // 1st 401 → count 1, not flagged yet
    const r1 = await run('r1', p1.id);
    expect(r1.results[0].error).toContain('incorrect api key');
    expect(host.store.get().providers.find((p) => p.id === p1.id)).toMatchObject({ authErrorCount: 1 });
    expect(host.store.get().providers.find((p) => p.id === p1.id)?.authError).toBeFalsy();

    // 2nd 401 → flagged auth_error
    await run('r2', p1.id);
    const afterTwo = host.store.get().providers.find((p) => p.id === p1.id)!;
    expect(afterTwo.authError).toBe(true);
    expect(afterTwo.authErrorCount).toBe(2);
    expect(afterTwo.authErrorAt).toBeTruthy();
    expect(afterTwo.lastAuthError).toContain('incorrect api key');

    // 3rd call: p1 is skipped, auto-switches to backup B without hitting p1 again
    const aHitsBefore = m.routes.find((r) => r.match('https://a.local/v1/chat/completions'))!.hits;
    const r3 = await run('r3', p1.id);
    expect(r3.results[0].error).toBeUndefined();
    expect(r3.results[0].text).toBe('from backup');
    expect(r3.results[0].providerName).toBe('B');
    expect(m.routes.find((r) => r.match('https://a.local/v1/chat/completions'))!.hits).toBe(aHitsBefore);
    expect(r3.events.some((e) => e.type === 'switch' && e.to === 'B' && e.reason.includes('认证失败'))).toBe(true);

    // manual re-test (provider.test) succeeds → clears auth_error
    aModelsStatus = 200;
    const test = (await host.dispatch('provider.test', { id: p1.id })) as any;
    expect(test.ok).toBe(true);
    expect(host.store.get().providers.find((p) => p.id === p1.id)).toMatchObject({ authError: false, authErrorCount: 0, lastAuthError: null });

    // editing & saving the endpoint also clears the flag
    await host.dispatch('provider.save', { provider: { id: p1.id, name: 'A', presetId: 'custom', baseUrl: 'https://a.local/v1', apiKey: 'sk-new-0000000', model: 'm1', group: 'g' } });
    expect(host.store.get().providers.find((p) => p.id === p1.id)).toMatchObject({ authError: false, authErrorCount: 0 });

    // once fixed, A works again
    aChatStatus = 200;
    m.routes.find((r) => r.match('https://a.local/v1/chat/completions'))!.handler = () => sseRes('from A fixed', { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 });
    const r4 = await run('r4', p1.id);
    expect(r4.results[0].text).toBe('from A fixed');
  });

  it('fails honestly (clear error) when the only endpoint is flagged auth_error, and provider.clearAuthError resets it', async () => {
    const m = createMockFetch();
    m.addRoute('https://only.local/v1/chat/completions', () => jsonRes({ error: { message: 'forbidden' } }, 403));
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p = await addProvider(host, { name: 'Only', baseUrl: 'https://only.local/v1', model: 'm1' });
    const run = async (requestId: string) => {
      const done = waitComplete(host, requestId);
      await host.dispatch('chat.start', { request: { requestId, mode: 'broadcast', prompt: 'hi', targets: [{ providerId: p.id }] } });
      return done;
    };
    await run('o1');
    await run('o2');
    expect(host.store.get().providers[0]).toMatchObject({ authError: true, authErrorCount: 2 });

    const r3 = await run('o3');
    expect(r3.results[0].error).toContain('认证失败');
    expect(r3.results[0].error).toContain('重新测试');

    await host.dispatch('provider.clearAuthError', { id: p.id });
    expect(host.store.get().providers[0]).toMatchObject({ authError: false, authErrorCount: 0 });
  });
});
