import os from 'node:os';
import type { AppData } from './types';

/**
 * Redacted diagnostic export (v0.3).
 * Safe support bundle: version / OS / feature counts / error codes & timings only.
 * NEVER includes prompts, replies, notes, API keys, cookies, bearer tokens or passwords.
 * A final regex redaction guard runs over the whole output as defense-in-depth.
 */

const SECRET_KEY_PATTERN =
  '(?:"|\')?(?:api[_-]?key|apikey|authorization|proxy-authorization|cookie|set-cookie|password|passphrase|secret|token|x-agentdeck-token|access[_-]?token|refresh[_-]?token)(?:"|\')?';

export function redactSecrets(text: string): string {
  let out = String(text ?? '');
  // 1) Header values: Cookie / Set-Cookie / Authorization / Proxy-Authorization (stop before newlines or JSON quotes)
  out = out.replace(/\b(cookie|set-cookie)\s*:\s*[^\r\n"]+/gi, '$1: [REDACTED]');
  out = out.replace(/\b(authorization|proxy-authorization)\s*:\s*[^\r\n"]+/gi, '$1: [REDACTED]');
  // 2) Bearer / Basic credentials anywhere
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{4,}/gi, '$1 [REDACTED]');
  // 3) OpenAI / Anthropic / DeepSeek style API keys (sk-…, sk-proj-…, sk-ant-…)
  out = out.replace(/\bsk-[A-Za-z0-9._-]{6,}/gi, '[REDACTED_KEY]');
  // 4) key: value / key=value pairs for known secret field names (JSON or query style).
  //    Quoted values keep their quotes so the surrounding JSON stays valid.
  const pairRe = new RegExp(`(${SECRET_KEY_PATTERN}\\s*[:=]\\s*)("[^"]*"|'[^']*'|[^\\s,;}\\]"'\\r\\n]+)`, 'gi');
  out = out.replace(pairRe, (_m, key: string, val: string) => {
    if (val.startsWith('"')) return `${key}"[REDACTED]"`;
    if (val.startsWith("'")) return `${key}'[REDACTED]'`;
    return `${key}[REDACTED]`;
  });
  // 5) Long hex tokens (e.g. 48-char MCP tokens)
  out = out.replace(/\b[a-f0-9]{40,}\b/gi, '[REDACTED_TOKEN]');
  return out;
}

export interface DiagnosticInput {
  appVersion: string;
  platform: string;
  isElectron: boolean;
  data: AppData;
  shortcut?: { enabled: boolean; accelerator?: string; registered: boolean; supported: boolean; error?: string };
  mcp?: { running: boolean; port: number };
  now?: Date;
}

export interface DiagnosticReport {
  filename: string;
  text: string;
  bytes: number;
}

export function buildDiagnosticReport(input: DiagnosticInput): DiagnosticReport {
  const { data } = input;
  const now = input.now || new Date();
  const settings = data.settings;
  const failures = (data.usageLedger || [])
    .filter((e) => e.ok === false)
    .slice(0, 20)
    .map((e) => ({
      ts: e.ts,
      model: e.model,
      mode: e.mode,
      stage: e.stage || '',
      ms: e.ms ?? null,
      error: redactSecrets(e.error || '').slice(0, 200),
    }));
  const probeErrors = (data.accounts || [])
    .filter((a) => a.quotaProbeError)
    .slice(0, 20)
    .map((a) => ({ accountId: a.id.slice(0, 8), adapter: a.quotaProbeAdapter || '', error: redactSecrets(a.quotaProbeError || '').slice(0, 200) }));

  const report = {
    kind: 'agentdeck-diagnostics',
    generatedAt: now.toISOString(),
    notice: 'Redacted support bundle: no prompts, replies, notes, cookies, API keys, bearer tokens or passwords are included.',
    app: {
      version: input.appVersion,
      platform: input.platform,
      isElectron: input.isElectron,
      node: process.version,
      os: `${os.type()} ${os.release()} ${os.arch()}`,
    },
    counts: {
      accounts: data.accounts.length,
      providers: data.providers.length,
      imageChannels: data.imageChannels.length,
      videoChannels: (data.videoChannels || []).length,
      notes: data.notes.length,
      templates: data.templates.length,
      usageLedger: (data.usageLedger || []).length,
      ratings: (data.ratings || []).length,
      schedules: (data.schedules || []).length,
      scheduleRuns: (data.scheduleRuns || []).length,
      proxyNodes: (data.proxyNodes || []).length,
      plugins: (data.plugins || []).length,
      pluginsEnabled: (data.plugins || []).filter((p) => p.enabled).length,
    },
    features: {
      language: settings.language,
      theme: settings.theme,
      quotaWarnPercent: settings.quotaWarnPercent,
      autoSwitch: { enabled: settings.autoSwitch.enabled, strategy: settings.autoSwitch.strategy, cooldownMinutes: settings.autoSwitch.cooldownMinutes, maxRetries: settings.autoSwitch.maxRetries },
      quotaAutoRefreshMinutes: settings.quotaAutoRefreshMinutes,
      globalShortcut: input.shortcut
        ? { enabled: input.shortcut.enabled, registered: input.shortcut.registered, supported: input.shortcut.supported, error: input.shortcut.error ? redactSecrets(input.shortcut.error) : undefined }
        : undefined,
      mcp: input.mcp ? { running: input.mcp.running, port: input.mcp.port } : undefined,
      budget: { enabled: settings.budget.enabled, currency: settings.budget.currency, hasDailyLimit: settings.budget.dailyLimit !== null, hasMonthlyLimit: settings.budget.monthlyLimit !== null },
      sync: { configured: !!settings.sync.webdavUrl, autoSyncMinutes: settings.sync.autoSyncMinutes, lastSyncAt: settings.sync.lastSyncAt || null, lastSyncStatus: settings.sync.lastSyncStatus ? redactSecrets(settings.sync.lastSyncStatus) : null },
      secretsPresent: {
        providers: data.providers.filter((p) => !!p.apiKey).length,
        imageChannels: data.imageChannels.filter((c) => !!c.apiKey).length,
        videoChannels: (data.videoChannels || []).filter((c) => !!c.apiKey).length,
      },
    },
    recentFailures: failures,
    quotaProbeErrors: probeErrors,
    providerHealth: data.providers.slice(0, 30).map((p) => ({
      id: p.id.slice(0, 8),
      presetId: p.presetId,
      model: p.model,
      disabled: p.disabled === true,
      authError: p.authError === true,
      authErrorCount: p.authErrorCount ?? 0,
    })),
  };
  const stamp = now.toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const text = redactSecrets(JSON.stringify(report, null, 2));
  return { filename: `agentdeck-diagnostics-${stamp}.json`, text, bytes: Buffer.byteLength(text, 'utf8') };
}
