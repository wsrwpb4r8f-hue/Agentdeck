import { afterEach, describe, expect, it } from 'vitest';
import { buildDiagnosticReport, redactSecrets } from '../src/core/diagnostics';
import { cleanupHosts, createMockFetch, jsonRes, makeHost, addProvider, addAccount, waitComplete } from './helpers';

afterEach(async () => {
  await cleanupHosts();
});

describe('diagnostic redaction guard', () => {
  it('strips sk- API keys, Bearer tokens, cookie/authorization headers and apiKey fields', () => {
    const dirty = [
      'error calling endpoint: invalid key sk-proj-abcDEF1234567890XYZ',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig',
      'Cookie: session=abc123; other=deadbeef',
      'Set-Cookie: token=secretvalue; Path=/; HttpOnly',
      '{"apiKey":"sk-live-9988776655","api_key": "another-secret", "note":"safe"}',
      'proxy=http://user:p@ss@1.2.3.4:8080?apiKey=super-secret-value&x=1',
      'x-agentdeck-token: 0123456789abcdef0123456789abcdef0123456789abcdef',
      'password=myP@ssw0rd! passphrase: "hello-pass"',
      'Bearer short-tok-1234',
    ].join('\n');
    const clean = redactSecrets(dirty);
    expect(clean).not.toContain('sk-proj-abcDEF1234567890XYZ');
    expect(clean).not.toContain('sk-live-9988776655');
    expect(clean).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(clean).not.toContain('session=abc123');
    expect(clean).not.toContain('other=deadbeef');
    expect(clean).not.toContain('token=secretvalue');
    expect(clean).not.toContain('another-secret');
    expect(clean).not.toContain('super-secret-value');
    expect(clean).not.toContain('myP@ssw0rd!');
    expect(clean).not.toContain('hello-pass');
    expect(clean).not.toContain('short-tok-1234');
    expect(clean).not.toContain('0123456789abcdef0123456789abcdef');
    // non-secret content survives
    expect(clean).toContain('safe');
    expect(clean).toContain('invalid key');
    expect(clean).toContain('[REDACTED]');
    expect(clean).toContain('Bearer [REDACTED]');
    expect(clean).toContain('[REDACTED_KEY]');
  });

  it('builds a diagnostic report with counts and redacted error info only (no prompts/replies/secrets)', async () => {
    const data = (await import('../src/core/store')).createDefaultData();
    data.accounts.push({ id: 'acc_1', name: 'Secret account name', platformId: 'muse', url: 'https://muse.ai', group: '', tags: [], proxy: 'http://user:pass@1.2.3.4:8080', quotaRemaining: 1, quotaTotal: 2, quotaUnit: '次', quotaResetAt: null, quotaProbeError: 'probe failed with sk-leak-1234567890', note: 'private note', createdAt: '', updatedAt: '' });
    data.providers.push({ id: 'pr_1', name: 'OpenAI', presetId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-provider-secret-123456', model: 'gpt-4o', authError: true, authErrorCount: 2, createdAt: '', updatedAt: '' });
    data.notes.push({ id: 'n1', title: 'Private note title', content: 'VERY_PRIVATE_NOTE_CONTENT', createdAt: '', updatedAt: '' });
    data.usageLedger.push({ id: 'u1', ts: '2026-12-30T00:00:00Z', providerId: 'pr_1', providerName: 'OpenAI', model: 'gpt-4o', mode: 'broadcast', promptTokens: null, completionTokens: null, totalTokens: null, usageAvailable: false, ok: false, ms: 321, error: 'HTTP 401 Authorization: Bearer leaky.bearer.token sk-error-leak-99999' });
    const report = buildDiagnosticReport({ appVersion: '0.4.0', platform: 'linux', isElectron: true, data, shortcut: { enabled: true, registered: false, supported: true, error: 'occupied by sk-shortcut-leak-123' }, mcp: { running: false, port: 17861 }, now: new Date('2026-12-30T01:02:00Z') });
    expect(report.filename).toBe('agentdeck-diagnostics-2026-12-30-01-02.json');
    const parsed = JSON.parse(report.text);
    expect(parsed.app).toMatchObject({ version: '0.4.0', platform: 'linux', isElectron: true });
    expect(parsed.counts).toMatchObject({ accounts: 1, providers: 1, notes: 1, usageLedger: 1 });
    expect(parsed.recentFailures[0]).toMatchObject({ model: 'gpt-4o', mode: 'broadcast', ms: 321 });
    expect(parsed.providerHealth[0]).toMatchObject({ presetId: 'openai', model: 'gpt-4o', authError: true, authErrorCount: 2 });
    expect(parsed.features.globalShortcut.error).not.toContain('sk-shortcut-leak-123');

    for (const secret of ['sk-provider-secret-123456', 'VERY_PRIVATE_NOTE_CONTENT', 'Private note title', 'Secret account name', 'private note', 'sk-error-leak-99999', 'leaky.bearer.token', 'sk-leak-1234567890', 'sk-shortcut-leak-123', 'user:pass']) {
      expect(report.text, `diagnostics leaked: ${secret}`).not.toContain(secret);
    }
  });

  it('host diagnostics.export never leaks API keys, prompts or replies from a real failed call', async () => {
    const m = createMockFetch();
    m.addRoute('https://fail.local/v1/chat/completions', () => jsonRes({ error: { message: 'Incorrect API key provided: sk-live-secret-abcdef123456' } }, 401));
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p = await addProvider(host, { name: 'SecretEndpointName', baseUrl: 'https://fail.local/v1', model: 'gpt-4o', apiKey: 'sk-live-secret-abcdef123456' });
    await addAccount(host, { name: 'PrivateAcc' });
    const done = waitComplete(host, 'd1');
    await host.dispatch('chat.start', { request: { requestId: 'd1', mode: 'broadcast', prompt: 'TOP_SECRET_PROMPT_TEXT', targets: [{ providerId: p.id }] } });
    await done;

    const res = (await host.dispatch('diagnostics.export', {})) as any;
    expect(res.filename).toMatch(/^agentdeck-diagnostics-.*\.json$/);
    expect(res.text).not.toContain('sk-live-secret-abcdef123456');
    expect(res.text).not.toContain('TOP_SECRET_PROMPT_TEXT');
    expect(res.text).not.toContain('PrivateAcc');
    expect(res.text).not.toContain('SecretEndpointName');
    expect(res.text).toContain('Incorrect API key');
  });
});
