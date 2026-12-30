import React, { useEffect, useMemo, useState } from 'react';
import type { Language, ThemeMode } from '../../core/types';
import { formatAcceleratorForDisplay } from '../../core/shortcut';
import type { ViewProps } from '../app-types';
import { extractErrorMessage } from '../bridge';
import { Toggle } from '../components/ui';
import { downloadText, maskSecret } from '../lib/format';

export function SettingsView(props: ViewProps) {
  const { state, info, mcp, shortcut, t, bridge, act, dispatchRaw, refresh, toast } = props;
  const settings = state.settings;

  const [portDraft, setPortDraft] = useState(String(settings.mcpPort));
  const [showToken, setShowToken] = useState(false);
  const [exportSecrets, setExportSecrets] = useState(false);
  const [exportPassword, setExportPassword] = useState('');
  const [exporting, setExporting] = useState(false);
  const [importText, setImportText] = useState('');
  const [importPassword, setImportPassword] = useState('');
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [importing, setImporting] = useState(false);
  // v0.2 shortcut
  const [accelDraft, setAccelDraft] = useState(settings.globalShortcutAccelerator);
  useEffect(() => setAccelDraft(settings.globalShortcutAccelerator), [settings.globalShortcutAccelerator]);
  // v0.3 WebDAV sync
  const [syncDraft, setSyncDraft] = useState({
    webdavUrl: settings.sync.webdavUrl,
    username: settings.sync.username,
    password: settings.sync.password,
    authMode: settings.sync.authMode,
    fileName: settings.sync.fileName,
    passphrase: settings.sync.passphrase,
    autoSyncMinutes: String(settings.sync.autoSyncMinutes),
  });
  const [syncBusy, setSyncBusy] = useState('');
  const [syncForce, setSyncForce] = useState(false);
  useEffect(() => {
    const s = settings.sync;
    setSyncDraft({ webdavUrl: s.webdavUrl, username: s.username, password: s.password, authMode: s.authMode, fileName: s.fileName, passphrase: s.passphrase, autoSyncMinutes: String(s.autoSyncMinutes) });
  }, [settings.sync]);
  // v0.3 plugins
  const [pluginInput, setPluginInput] = useState('');
  const [pluginOutput, setPluginOutput] = useState<Record<string, string>>({});
  const [pluginBusy, setPluginBusy] = useState('');
  const [showNewPlugin, setShowNewPlugin] = useState(false);
  const [newPlugin, setNewPlugin] = useState({ id: '', name: '', version: '0.1.0', description: '', permissions: '', source: '' });
  // v0.3 diagnostics
  const [diagBusy, setDiagBusy] = useState(false);

  const updateSettings = async (patch: Record<string, unknown>) => {
    await act('settings.update', { patch });
  };

  const updateAuto = async (patch: Record<string, unknown>) => {
    await act('settings.update', { patch: { autoSwitch: patch } });
  };

  const exportBackup = async () => {
    setExporting(true);
    try {
      const res = await dispatchRaw<{ filename: string; text: string; encrypted: boolean; includesSecrets: boolean; bytes: number }>('backup.export', {
        includeSecrets: exportSecrets,
        password: exportPassword.trim() || undefined,
      });
      downloadText(res.filename, res.text, 'application/json');
      toast(t('settings.backup.exported', { file: res.filename, size: `${(res.bytes / 1024).toFixed(1)} KB` }), 'success');
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    } finally {
      setExporting(false);
    }
  };

  const pickImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      setImportText(text);
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    }
  };

  const importBackup = async () => {
    if (!importText.trim()) {
      toast(t('settings.backup.needData'), 'warn');
      return;
    }
    if (importMode === 'replace' && !window.confirm(t('settings.backup.replaceConfirm'))) return;
    setImporting(true);
    try {
      const res = await dispatchRaw<{ ok: boolean; summary: any }>('backup.import', {
        text: importText,
        password: importPassword || undefined,
        mode: importMode,
      });
      const s = res.summary;
      const modeLabel = importMode === 'replace' ? t('settings.backup.modeReplace').split('（')[0].split(' (')[0] : t('settings.backup.modeMerge').split('（')[0].split(' (')[0];
      toast(
        t('settings.backup.imported', {
          mode: modeLabel,
          aa: s.accountsAdded,
          au: s.accountsUpdated,
          pa: s.providersAdded,
          pu: s.providersUpdated,
          ca: s.channelsAdded,
          cu: s.channelsUpdated,
          ta: s.templatesAdded,
          tu: s.templatesUpdated,
          na: s.notesAdded,
          nu: s.notesUpdated,
        }),
        'success',
      );
      setImportText('');
      setImportPassword('');
      await refresh();
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    } finally {
      setImporting(false);
    }
  };

  const startMcp = async () => {
    const port = Number(portDraft);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      toast(t('settings.mcp.needPort'), 'warn');
      return;
    }
    const res = await act<{ running: boolean; url: string }>('mcp.start', { port });
    if (res?.running) toast(t('settings.mcp.started', { url: res.url }), 'success');
  };

  const stopMcp = async () => {
    const res = await act<{ running: boolean }>('mcp.stop', {});
    if (res && !res.running) toast(t('settings.mcp.stoppedToast'), 'info');
  };

  const rotateToken = async () => {
    if (!window.confirm(t('settings.mcp.rotateConfirm'))) return;
    await act('mcp.rotate', {});
    toast(t('app.toast.saved'), 'success');
  };

  const snippet = useMemo(() => {
    return JSON.stringify(
      {
        mcpServers: {
          agentdeck: {
            type: 'http',
            url: mcp.url,
            headers: { Authorization: `Bearer ${showToken ? mcp.token : '<YOUR_TOKEN>'}` },
          },
        },
      },
      null,
      2,
    );
  }, [mcp.url, mcp.token, showToken]);

  const copyText = async (text: string) => {
    try {
      await bridge.clipboardWrite(text);
      toast(t('app.toast.copied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  };

  const openFolder = async (p: string) => {
    try {
      await bridge.openPath(p);
    } catch (err) {
      toast((err as Error)?.message || t('settings.data.electronOnly'), 'warn');
    }
  };

  // ---- v0.2 shortcut ----
  const saveShortcut = async () => {
    const res = await act<{ ok: boolean; shortcut: { registered: boolean; error?: string } }>('settings.update', {
      patch: { globalShortcutEnabled: settings.globalShortcutEnabled, globalShortcutAccelerator: accelDraft },
    });
    if (res?.ok) {
      if (settings.globalShortcutEnabled && res.shortcut && !res.shortcut.registered) {
        toast(t('settings.shortcut.saveNotRegistered', { error: res.shortcut.error || '—' }), 'warn');
      } else {
        toast(t('common.saved'), 'success');
      }
    }
  };
  const toggleShortcut = async (v: boolean) => {
    await act('settings.update', { patch: { globalShortcutEnabled: v } });
  };

  // ---- v0.3 sync ----
  const saveSync = async () => {
    const res = await act('sync.update', {
      patch: {
        webdavUrl: syncDraft.webdavUrl.trim(),
        username: syncDraft.username,
        password: syncDraft.password,
        authMode: syncDraft.authMode,
        fileName: syncDraft.fileName.trim() || 'agentdeck-sync.agentdeck.json',
        passphrase: syncDraft.passphrase,
        autoSyncMinutes: Number(syncDraft.autoSyncMinutes) || 0,
      },
    });
    if (res) toast(t('common.saved'), 'success');
  };
  const runSync = async (type: 'sync.test' | 'sync.push' | 'sync.pull' | 'sync.auto', extra: Record<string, unknown> = {}, label = '') => {
    await saveSyncSilently();
    setSyncBusy(label || type);
    try {
      const res = await act<{ ok: boolean; message?: string; error?: string; conflict?: boolean; summary?: any }>(type, extra);
      if (res) {
        if (res.ok) toast(t('settings.sync.resultOk', { msg: res.message || t('common.saved') }), 'success');
        else toast(t('settings.sync.resultFail', { msg: res.message || res.error || 'error' }), res.conflict ? 'warn' : 'error');
      }
    } finally {
      setSyncBusy('');
    }
  };
  const saveSyncSilently = async () => {
    try {
      await dispatchRaw('sync.update', {
        patch: {
          webdavUrl: syncDraft.webdavUrl.trim(),
          username: syncDraft.username,
          password: syncDraft.password,
          authMode: syncDraft.authMode,
          fileName: syncDraft.fileName.trim() || 'agentdeck-sync.agentdeck.json',
          passphrase: syncDraft.passphrase,
          autoSyncMinutes: Number(syncDraft.autoSyncMinutes) || 0,
        },
      });
    } catch {
      /* toasts are shown by the action below */
    }
  };

  // ---- v0.3 plugins ----
  const togglePlugin = async (id: string, enabled: boolean) => {
    await act('plugin.setEnabled', { id, enabled });
    toast(t(enabled ? 'settings.plugins.enabledToast' : 'settings.plugins.disabledToast', { id }), 'info');
  };
  const runPluginNow = async (id: string) => {
    setPluginBusy(id);
    try {
      const res = await act<{ ok: boolean; output?: unknown; error?: string; ms?: number }>('plugin.run', { id, input: pluginInput });
      if (res) {
        const text = res.ok ? JSON.stringify(res.output, null, 2) : `⚠️ ${res.error || 'error'}`;
        setPluginOutput((m) => ({ ...m, [id]: res.ok ? `${text}  (${res.ms ?? 0}ms)` : text }));
        if (!res.ok) toast(res.error || t('studio.card.error'), 'error');
      }
    } finally {
      setPluginBusy('');
    }
  };
  const saveNewPlugin = async () => {
    const permissions = newPlugin.permissions.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean);
    const res = await act('plugin.save', {
      manifest: { id: newPlugin.id.trim(), name: newPlugin.name.trim(), version: newPlugin.version.trim() || '0.1.0', description: newPlugin.description.trim(), permissions, entry: 'index.js' },
      source: newPlugin.source,
    });
    if (res) {
      toast(t('common.saved'), 'success');
      setShowNewPlugin(false);
      setNewPlugin({ id: '', name: '', version: '0.1.0', description: '', permissions: '', source: '' });
    }
  };

  const exportDiagnostics = async () => {
    setDiagBusy(true);
    try {
      const res = await dispatchRaw<{ filename: string; text: string; bytes: number }>('diagnostics.export');
      downloadText(res.filename, res.text, 'application/json');
      toast(t('settings.diagnostics.exported', { file: res.filename, size: `${(res.bytes / 1024).toFixed(1)} KB` }), 'success');
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    } finally {
      setDiagBusy(false);
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">⚙️ {t('settings.title')}</h1>
          <div className="page-sub">{t('settings.sub')}</div>
        </div>
      </div>

      <div className="settings-grid">
        {/* Appearance */}
        <div className="settings-card">
          <h3>🎨 {t('settings.appearance.title')}</h3>
          <div className="field">
            <span className="label">{t('settings.appearance.theme')}</span>
            <div className="tabs" style={{ alignSelf: 'flex-start' }}>
              {(['dark', 'light', 'system'] as ThemeMode[]).map((th) => (
                <button key={th} className={`tab ${settings.theme === th ? 'active' : ''}`} onClick={() => void updateSettings({ theme: th })}>
                  {t(`settings.appearance.${th}`)}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <span className="label">{t('settings.appearance.language')}</span>
            <select className="input small-select" value={settings.language} onChange={(e) => void updateSettings({ language: e.target.value as Language })}>
              <option value="zh">{t('settings.language.zh')}</option>
              <option value="en">{t('settings.language.en')}</option>
            </select>
          </div>
        </div>

        {/* Quota & Auto-switch */}
        <div className="settings-card">
          <h3>📈 {t('settings.quota.title')}</h3>
          <div className="field">
            <span className="label">{t('settings.quota.warnPercent')}</span>
            <input
              className="input"
              style={{ width: 110 }}
              type="number"
              min={0}
              max={100}
              value={settings.quotaWarnPercent}
              onChange={(e) => void updateSettings({ quotaWarnPercent: Number(e.target.value) })}
            />
            <span className="hint">{t('settings.quota.warnHint')}</span>
          </div>
          <div className="field">
            <Toggle checked={settings.autoSwitch.enabled} onChange={(v) => void updateAuto({ enabled: v })} label={t('settings.quota.autoEnabled')} />
          </div>
          <div className="grid-3">
            <div className="field">
              <span className="label">{t('settings.quota.strategy')}</span>
              <select className="input" value={settings.autoSwitch.strategy} onChange={(e) => void updateAuto({ strategy: e.target.value })}>
                <option value="remaining_desc">{t('settings.quota.strategy.remaining_desc')}</option>
                <option value="soonest_reset">{t('settings.quota.strategy.soonest_reset')}</option>
                <option value="round_robin">{t('settings.quota.strategy.round_robin')}</option>
              </select>
            </div>
            <div className="field">
              <span className="label">{t('settings.quota.cooldown')}</span>
              <input className="input" type="number" min={1} max={1440} value={settings.autoSwitch.cooldownMinutes} onChange={(e) => void updateAuto({ cooldownMinutes: Number(e.target.value) })} />
            </div>
            <div className="field">
              <span className="label">{t('settings.quota.maxRetries')}</span>
              <input className="input" type="number" min={0} max={10} value={settings.autoSwitch.maxRetries} onChange={(e) => void updateAuto({ maxRetries: Number(e.target.value) })} />
            </div>
          </div>
          <div className="field">
            <span className="label">{t('settings.quota.autoRefresh')}</span>
            <input
              className="input"
              style={{ width: 120 }}
              type="number"
              min={0}
              max={1440}
              value={settings.quotaAutoRefreshMinutes}
              onChange={(e) => void updateSettings({ quotaAutoRefreshMinutes: Number(e.target.value) || 0 })}
            />
            <span className="hint">{t('settings.quota.autoRefreshHint')}</span>
          </div>
          <div className="hint">{t('settings.quota.hint')}</div>
        </div>

        {/* Global shortcut (v0.2) */}
        <div className="settings-card">
          <h3>
            ⌨️ {t('settings.shortcut.title')}{' '}
            <span className={`badge ${shortcut.registered ? 'ok' : shortcut.enabled ? 'warn' : 'muted'}`}>
              {shortcut.registered ? t('settings.shortcut.registered') : shortcut.enabled ? t('settings.shortcut.notRegistered') : t('settings.shortcut.disabled')}
            </span>
          </h3>
          <div className="desc">{t('settings.shortcut.desc')}</div>
          <div className="field">
            <Toggle checked={settings.globalShortcutEnabled} onChange={(v) => void toggleShortcut(v)} label={t('settings.shortcut.enabled')} />
          </div>
          <div className="field">
            <span className="label">{t('settings.shortcut.accelerator')}</span>
            <div className="row">
              <input className="input mono grow" value={accelDraft} onChange={(e) => setAccelDraft(e.target.value)} placeholder="CommandOrControl+Shift+Space" disabled={!settings.globalShortcutEnabled} />
              <button className="btn small primary" disabled={!settings.globalShortcutEnabled} onClick={() => void saveShortcut()}>
                {t('common.save')}
              </button>
            </div>
            <span className="hint">{t('settings.shortcut.display', { accel: formatAcceleratorForDisplay(settings.globalShortcutAccelerator, info.platform) })}</span>
            {shortcut.error && <span className="hint" style={{ color: shortcut.enabled ? 'var(--warn)' : undefined }}>⚠️ {shortcut.error}</span>}
            {!shortcut.supported && <span className="hint">ℹ️ {t('settings.shortcut.desktopOnly')}</span>}
          </div>
          <div className="hint">⌘/Ctrl + K {t('settings.shortcut.inAppHint')}</div>
        </div>

        {/* WebDAV E2E encrypted sync (v0.3) */}
        <div className="settings-card">
          <h3>
            ☁️ {t('settings.sync.title')}{' '}
            <span className={`badge ${settings.sync.webdavUrl ? (settings.sync.lastSyncStatus || '').includes('ok') ? 'ok' : 'accent' : 'muted'}`}>
              {settings.sync.webdavUrl ? t('settings.sync.configured') : t('settings.sync.notConfigured')}
            </span>
          </h3>
          <div className="desc">{t('settings.sync.desc')}</div>
          <div className="field">
            <span className="label">{t('settings.sync.url')}</span>
            <input className="input mono" value={syncDraft.webdavUrl} onChange={(e) => setSyncDraft({ ...syncDraft, webdavUrl: e.target.value })} placeholder="https://dav.example.com/agentdeck/" />
          </div>
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('settings.sync.authMode')}</span>
              <select className="input small-select" value={syncDraft.authMode} onChange={(e) => setSyncDraft({ ...syncDraft, authMode: e.target.value as 'basic' | 'bearer' })}>
                <option value="basic">Basic（用户名 + 密码/应用密码）</option>
                <option value="bearer">Bearer Token</option>
              </select>
            </div>
            <div className="field">
              <span className="label">{t('settings.sync.fileName')}</span>
              <input className="input mono" value={syncDraft.fileName} onChange={(e) => setSyncDraft({ ...syncDraft, fileName: e.target.value })} placeholder="agentdeck-sync.agentdeck.json" />
            </div>
            {syncDraft.authMode === 'basic' ? (
              <div className="field">
                <span className="label">{t('settings.sync.username')}</span>
                <input className="input" value={syncDraft.username} onChange={(e) => setSyncDraft({ ...syncDraft, username: e.target.value })} autoComplete="off" />
              </div>
            ) : null}
            <div className="field">
              <span className="label">{syncDraft.authMode === 'bearer' ? t('settings.sync.token') : t('settings.sync.password')}</span>
              <input className="input" type="password" value={syncDraft.password} onChange={(e) => setSyncDraft({ ...syncDraft, password: e.target.value })} autoComplete="off" />
            </div>
            <div className="field">
              <span className="label">{t('settings.sync.passphrase')}</span>
              <input className="input" type="password" value={syncDraft.passphrase} onChange={(e) => setSyncDraft({ ...syncDraft, passphrase: e.target.value })} placeholder={t('settings.sync.passphrasePlaceholder')} autoComplete="new-password" />
            </div>
            <div className="field">
              <span className="label">{t('settings.sync.autoMinutes')}</span>
              <input className="input" type="number" min={0} max={1440} value={syncDraft.autoSyncMinutes} onChange={(e) => setSyncDraft({ ...syncDraft, autoSyncMinutes: e.target.value })} />
            </div>
          </div>
          <label className="checkbox mb8">
            <input type="checkbox" checked={syncForce} onChange={(e) => setSyncForce(e.target.checked)} />
            {t('settings.sync.forceOverwrite')}
          </label>
          <div className="row wrap mb8">
            <button className="btn primary" onClick={() => void saveSync()}>💾 {t('common.save')}</button>
            <button className="btn small" disabled={!!syncBusy} onClick={() => void runSync('sync.test', {}, 'test')}>
              🔍 {t('settings.sync.test')}
            </button>
            <button className="btn small" disabled={!!syncBusy} onClick={() => void runSync('sync.push', { conflictPolicy: syncForce ? 'overwrite' : 'abort' }, 'push')}>
              ⬆ {t('settings.sync.push')}
            </button>
            <button className="btn small" disabled={!!syncBusy} onClick={() => void runSync('sync.pull', { mode: 'merge', conflictPolicy: 'overwrite' }, 'pull-merge')}>
              ⬇ {t('settings.sync.pullMerge')}
            </button>
            <button className="btn small danger" disabled={!!syncBusy} onClick={() => void runSync('sync.pull', { mode: 'overwrite', conflictPolicy: 'overwrite' }, 'pull-overwrite')}>
              ⬇ {t('settings.sync.pullOverwrite')}
            </button>
          </div>
          {syncBusy && <div className="hint">{t('settings.sync.busy', { op: syncBusy })}</div>}
          <div className="kv">
            <span className="k">{t('settings.sync.lastSync')}</span>
            <span className="v">{settings.sync.lastSyncAt ? `${new Date(settings.sync.lastSyncAt).toLocaleString()} · ${settings.sync.lastSyncStatus || ''}` : '—'}</span>
          </div>
          <div className="kv">
            <span className="k">ETag</span>
            <span className="v mono">{settings.sync.lastEtag || '—'}</span>
          </div>
          <div className="hint mt8">⚠️ {t('settings.sync.secretNote')}</div>
        </div>

        {/* Backup */}
        <div className="settings-card">
          <h3>💾 {t('settings.backup.title')}</h3>
          <div className="desc">{t('settings.backup.desc')}</div>
          <div className="field">
            <Toggle checked={exportSecrets} onChange={setExportSecrets} label={t('settings.backup.includeSecrets')} />
            <span className="hint">{t('settings.backup.includeSecretsHint')}</span>
          </div>
          <div className="field">
            <span className="label">{t('settings.backup.password')}</span>
            <input className="input" type="password" value={exportPassword} onChange={(e) => setExportPassword(e.target.value)} placeholder={t('settings.backup.passwordPlaceholder')} autoComplete="new-password" />
          </div>
          <button className="btn primary" disabled={exporting} onClick={() => void exportBackup()}>
            ⬇ {exporting ? t('settings.backup.exporting') : t('settings.backup.exportBtn')}
          </button>

          <hr style={{ border: 'none', borderTop: '1px solid var(--border-soft)', margin: '16px 0' }} />
          <div className="card-title" style={{ fontSize: 13 }}>📥 {t('settings.backup.importTitle')}</div>
          <div className="hint mb8">{t('settings.backup.importDesc')}</div>
          <div className="field">
            <label className="btn small" style={{ alignSelf: 'flex-start' }}>
              📁 {t('settings.backup.importFile')}
              <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={(e) => void pickImportFile(e.target.files?.[0] || null)} />
            </label>
            <textarea className="input mono" rows={3} value={importText} onChange={(e) => setImportText(e.target.value)} placeholder={t('settings.backup.importPaste')} />
          </div>
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('settings.backup.importPassword')}</span>
              <input className="input" type="password" value={importPassword} onChange={(e) => setImportPassword(e.target.value)} placeholder={t('settings.backup.importPasswordPlaceholder')} autoComplete="off" />
            </div>
            <div className="field">
              <span className="label">{t('settings.backup.mode')}</span>
              <select className="input" value={importMode} onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}>
                <option value="merge">{t('settings.backup.modeMerge')}</option>
                <option value="replace">{t('settings.backup.modeReplace')}</option>
              </select>
            </div>
          </div>
          <button className="btn" disabled={importing || !importText.trim()} onClick={() => void importBackup()}>
            📥 {importing ? t('settings.backup.importing') : t('settings.backup.importBtn')}
          </button>
        </div>

        {/* MCP */}
        <div className="settings-card">
          <h3>
            🔌 {t('settings.mcp.title')} {' '}
            <span className={`badge ${mcp.running ? 'ok' : 'muted'}`}>{mcp.running ? t('settings.mcp.running') : t('settings.mcp.stopped')}</span>
          </h3>
          <div className="desc">{t('settings.mcp.desc')}</div>
          {mcp.error && <div className="banner danger">⚠️ {mcp.error}</div>}
          <div className="row wrap mb12">
            <label className="row small muted" style={{ gap: 6 }}>
              {t('settings.mcp.port')}
              <input className="input" style={{ width: 100 }} type="number" min={1024} max={65535} value={portDraft} onChange={(e) => setPortDraft(e.target.value)} disabled={mcp.running} />
            </label>
            {mcp.running ? (
              <button className="btn danger" onClick={() => void stopMcp()}>
                ⏹ {t('settings.mcp.stop')}
              </button>
            ) : (
              <button className="btn primary" onClick={() => void startMcp()}>
                ▶ {t('settings.mcp.start')}
              </button>
            )}
          </div>
          <div className="kv">
            <span className="k">{t('settings.mcp.endpoint')}</span>
            <span className="v">{mcp.url}</span>
          </div>
          <div className="kv">
            <span className="k">{t('settings.mcp.token')}</span>
            <span className="v" style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <span>{showToken ? mcp.token : maskSecret(mcp.token, 6)}</span>
              <button className="btn small ghost" onClick={() => setShowToken((v) => !v)}>
                {showToken ? t('settings.mcp.hide') : t('settings.mcp.show')}
              </button>
              <button className="btn small ghost" onClick={() => void copyText(mcp.token)}>
                {t('settings.mcp.copy')}
              </button>
              <button className="btn small ghost" onClick={() => void rotateToken()}>
                ♻️ {t('settings.mcp.rotate')}
              </button>
            </span>
          </div>
          <div className="mt12">
            <div className="label mb8">{t('settings.mcp.tools', { n: mcp.tools.length })}</div>
            <div className="row wrap" style={{ gap: 6 }}>
              {mcp.tools.map((tool) => (
                <span key={tool.name} className="chip mono" title={tool.description}>
                  {tool.name}
                </span>
              ))}
            </div>
          </div>
          <div className="mt12">
            <div className="row between mb8">
              <span className="label">{t('settings.mcp.snippet')}</span>
              <button className="btn small ghost" onClick={() => void copyText(snippet)}>
                📋 {t('settings.mcp.copySnippet')}
              </button>
            </div>
            <pre className="mono" style={{ background: 'var(--code-bg)', border: '1px solid var(--border-soft)', borderRadius: 8, padding: '10px 12px', fontSize: 11.5, overflow: 'auto', margin: 0 }}>
              {snippet}
            </pre>
          </div>
        </div>

        {/* Plugins (v0.3, disabled by default) */}
        <div className="settings-card">
          <h3>🧩 {t('settings.plugins.title')} ({state.plugins.length})</h3>
          <div className="desc">{t('settings.plugins.desc')}</div>
          <div className="field">
            <span className="label">{t('settings.plugins.testInput')}</span>
            <textarea className="input" rows={2} value={pluginInput} onChange={(e) => setPluginInput(e.target.value)} placeholder={t('settings.plugins.testInputPlaceholder')} />
          </div>
          {state.plugins.length === 0 && <div className="hint mb8">{t('settings.plugins.empty')}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {state.plugins.map((pl) => (
              <div key={pl.manifest.id} className="card card-pad" style={{ background: 'var(--panel-2)' }}>
                <div className="row between wrap">
                  <div>
                    <b>{pl.manifest.name}</b> <span className="small muted mono">v{pl.manifest.version}</span>{' '}
                    {pl.builtin && <span className="badge muted">{t('templates.builtin')}</span>}{' '}
                    <span className={`badge ${pl.enabled ? 'ok' : 'muted'}`}>{pl.enabled ? t('common.enabled') : t('common.disabled')}</span>
                    <div className="small muted mt8">{pl.manifest.description}</div>
                    <div className="row wrap mt8" style={{ gap: 5 }}>
                      {pl.manifest.permissions.map((pm) => (
                        <span key={pm} className="chip">{pm}</span>
                      ))}
                    </div>
                  </div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <button className="btn small primary" disabled={!pl.enabled || pluginBusy === pl.manifest.id} onClick={() => void runPluginNow(pl.manifest.id)}>
                      ▶ {pluginBusy === pl.manifest.id ? t('studio.prompt.running') : t('settings.plugins.run')}
                    </button>
                    <Toggle checked={pl.enabled} onChange={(v) => void togglePlugin(pl.manifest.id, v)} label={pl.enabled ? t('settings.plugins.disable') : t('settings.plugins.enable')} />
                    {!pl.builtin && (
                      <button className="btn small ghost danger" onClick={() => void act('plugin.delete', { id: pl.manifest.id })}>🗑</button>
                    )}
                  </div>
                </div>
                {pluginOutput[pl.manifest.id] && (
                  <pre className="mono" style={{ margin: '8px 0 0', whiteSpace: 'pre-wrap', fontSize: 11.5, background: 'var(--code-bg)', padding: 8, borderRadius: 8 }}>{pluginOutput[pl.manifest.id]}</pre>
                )}
              </div>
            ))}
          </div>
          <div className="row wrap mt12">
            <button className="btn small" onClick={() => setShowNewPlugin((v) => !v)}>＋ {t('settings.plugins.addCustom')}</button>
            <button className="btn small ghost" onClick={() => void act('plugin.resetBuiltins', {})}>♻️ {t('settings.plugins.resetBuiltins')}</button>
          </div>
          {showNewPlugin && (
            <div className="card card-pad mt8" style={{ background: 'var(--panel-2)' }}>
              <div className="grid-2">
                <div className="field">
                  <span className="label">ID</span>
                  <input className="input mono" value={newPlugin.id} onChange={(e) => setNewPlugin({ ...newPlugin, id: e.target.value })} placeholder="my-plugin" />
                </div>
                <div className="field">
                  <span className="label">{t('templates.modal.name')}</span>
                  <input className="input" value={newPlugin.name} onChange={(e) => setNewPlugin({ ...newPlugin, name: e.target.value })} />
                </div>
                <div className="field">
                  <span className="label">{t('settings.plugins.permissions')}</span>
                  <input className="input mono" value={newPlugin.permissions} onChange={(e) => setNewPlugin({ ...newPlugin, permissions: e.target.value })} placeholder="text:transform, quota:read" />
                </div>
                <div className="field">
                  <span className="label">{t('templates.modal.description')}</span>
                  <input className="input" value={newPlugin.description} onChange={(e) => setNewPlugin({ ...newPlugin, description: e.target.value })} />
                </div>
              </div>
              <div className="field">
                <span className="label">{t('settings.plugins.source')}</span>
                <textarea className="input mono" rows={5} value={newPlugin.source} onChange={(e) => setNewPlugin({ ...newPlugin, source: e.target.value })} placeholder="(function (input, ctx) { return String(input).toUpperCase(); })" />
                <span className="hint">{t('settings.plugins.sourceHint')}</span>
              </div>
              <button className="btn primary small" onClick={() => void saveNewPlugin()}>{t('common.save')}</button>
            </div>
          )}
          <div className="hint mt8">🔒 {t('settings.plugins.sandboxNote')}</div>
        </div>

        {/* Data & privacy */}
        <div className="settings-card">
          <h3>🛡️ {t('settings.data.title')}</h3>
          <div className="kv">
            <span className="k">{t('settings.data.version')}</span>
            <span className="v">v{info.version}</span>
          </div>
          <div className="kv">
            <span className="k">{t('settings.data.mode')}</span>
            <span className="v">{info.isElectron ? t('app.mode.desktop') : t('app.mode.node')}</span>
          </div>
          <div className="kv">
            <span className="k">{t('settings.data.platform')}</span>
            <span className="v">{info.platform}</span>
          </div>
          <div className="kv">
            <span className="k">{t('settings.data.dataFile')}</span>
            <span className="v">{info.dataFile}</span>
          </div>
          <div className="kv">
            <span className="k">{t('settings.data.imagesDir')}</span>
            <span className="v">{info.imagesDir}</span>
          </div>
          <div className="row wrap mt12">
            <button className="btn small" onClick={() => void openFolder(info.dataFile.replace(/[\\/][^\\/]+$/, ''))}>
              📂 {t('settings.data.openDataDir')}
            </button>
            <button className="btn small" onClick={() => void openFolder(info.imagesDir)}>
              🖼️ {t('settings.data.openImagesDir')}
            </button>
            <button className="btn small" disabled={diagBusy} onClick={() => void exportDiagnostics()} title={t('settings.diagnostics.hint')}>
              🩺 {diagBusy ? t('settings.backup.exporting') : t('settings.diagnostics.export')}
            </button>
          </div>
          <div className="hint mt8">{t('settings.diagnostics.hint')}</div>
          <div className="card card-pad mt12" style={{ background: 'var(--panel-2)' }}>
            <div className="card-title" style={{ fontSize: 13 }}>🔒 {t('settings.data.privacyTitle')}</div>
            <div className="hint" style={{ lineHeight: 1.6 }}>{t('settings.data.privacyText')}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
