import React, { useMemo, useState } from 'react';
import { CUSTOM_PLATFORM_ID, PLATFORM_PRESETS } from '../../core/presets';
import type { Account, ApiProvider, ProxyNode } from '../../core/types';
import { FINGERPRINT_PRESETS } from '../../core/fingerprint';
import type { ToastKind } from '../app-types';
import type { Bridge } from '../bridge';
import type { Lang, Translator } from '../i18n';
import { fromLocalInput, toLocalInput, downloadText, formatTime } from '../lib/format';
import { Modal } from './ui';
import { AvatarPicker } from './Avatar';

interface Props {
  state: { accounts: Account[]; providers?: ApiProvider[]; proxyNodes?: ProxyNode[] };
  editing: Account | null;
  presetId?: string;
  t: Translator;
  lang: Lang;
  bridge: Bridge;
  act: <T = any>(type: string, payload?: Record<string, unknown>) => Promise<T | undefined>;
  toast: (text: string, kind?: ToastKind) => void;
  onClose: () => void;
}

export function AccountModal(props: Props) {
  const { editing, presetId, t, lang, bridge, act, toast } = props;
  const initialPreset = editing?.platformId || presetId || PLATFORM_PRESETS[0].id;
  const presetDef = PLATFORM_PRESETS.find((p) => p.id === initialPreset);

  const [platformId, setPlatformId] = useState<string>(initialPreset);
  const [platformName, setPlatformName] = useState<string>(editing?.platformName || '');
  const [name, setName] = useState<string>(editing?.name || '');
  const [url, setUrl] = useState<string>(editing?.url || presetDef?.url || '');
  const [group, setGroup] = useState<string>(editing?.group || '');
  const [tags, setTags] = useState<string>((editing?.tags || []).join(', '));
  const [proxy, setProxy] = useState<string>(editing?.proxy || '');
  const [remaining, setRemaining] = useState<string>(editing?.quotaRemaining !== null && editing?.quotaRemaining !== undefined ? String(editing.quotaRemaining) : '');
  const [total, setTotal] = useState<string>(editing?.quotaTotal !== null && editing?.quotaTotal !== undefined ? String(editing.quotaTotal) : '');
  const [unit, setUnit] = useState<string>(editing?.quotaUnit || '次');
  const [resetAt, setResetAt] = useState<string>(toLocalInput(editing?.quotaResetAt || null));
  const [priority, setPriority] = useState<boolean>(editing?.priority === true);
  const [disabled, setDisabled] = useState<boolean>(editing?.disabled === true);
  const [note, setNote] = useState<string>(editing?.note || '');
  const [avatar, setAvatar] = useState<string>(editing?.avatar || '');
  const [saving, setSaving] = useState(false);
  const [testingProxy, setTestingProxy] = useState(false);
  // v0.2 quota probe config
  const [probeAdapter, setProbeAdapter] = useState<string>(editing?.quotaProbe?.adapterId || 'manual');
  const [probeUrl, setProbeUrl] = useState(editing?.quotaProbe?.url || '');
  const [probeHeaders, setProbeHeaders] = useState(Object.entries(editing?.quotaProbe?.headers || {}).map(([k, v]) => `${k}: ${v}`).join('\n'));
  const [probeRemainingPath, setProbeRemainingPath] = useState(editing?.quotaProbe?.remainingPath || '');
  const [probeTotalPath, setProbeTotalPath] = useState(editing?.quotaProbe?.totalPath || '');
  const [probeResetPath, setProbeResetPath] = useState(editing?.quotaProbe?.resetAtPath || '');
  const [probeUnit, setProbeUnit] = useState(editing?.quotaProbe?.unit || '');
  const [probeScale, setProbeScale] = useState(editing?.quotaProbe?.scale ? String(editing.quotaProbe.scale) : '');
  const [probeResetFormat, setProbeResetFormat] = useState<'iso' | 'unix' | 'unix_ms'>(editing?.quotaProbe?.resetFormat || 'iso');
  const [probeProviderId, setProbeProviderId] = useState(editing?.quotaProbe?.providerId || '');
  // v0.3 proxy node binding + timezone alignment + fingerprint
  const [proxyNodeId, setProxyNodeId] = useState<string>(editing?.proxyNodeId || '');
  const [timezoneAlign, setTimezoneAlign] = useState<boolean>(editing?.timezoneAlign === true);
  const [fpEnabled, setFpEnabled] = useState(editing?.fingerprint?.enabled === true);
  const [fpPreset, setFpPreset] = useState(editing?.fingerprint?.preset || '');
  const [fpUa, setFpUa] = useState(editing?.fingerprint?.userAgent || '');
  const [fpTz, setFpTz] = useState(editing?.fingerprint?.timezone || '');
  const [fpLocale, setFpLocale] = useState(editing?.fingerprint?.locale || '');
  const [fpW, setFpW] = useState(editing?.fingerprint?.screenWidth ? String(editing.fingerprint.screenWidth) : '');
  const [fpH, setFpH] = useState(editing?.fingerprint?.screenHeight ? String(editing.fingerprint.screenHeight) : '');
  const proxyNodes = props.state.proxyNodes || [];
  const providers = props.state.providers || [];

  // Cookie tools (edit mode, desktop only)
  const [cookieText, setCookieText] = useState('');
  const [cookieMsg, setCookieMsg] = useState('');
  const [cookieBusy, setCookieBusy] = useState(false);

  const existingGroups = useMemo(
    () => Array.from(new Set((props.state.accounts || []).map((a) => a.group).filter(Boolean))),
    [props.state.accounts],
  );

  const pickPreset = (id: string) => {
    setPlatformId(id);
    const p = PLATFORM_PRESETS.find((x) => x.id === id);
    if (p) {
      setUrl(p.url);
      setPlatformName(p.name);
    } else {
      setPlatformName('');
      if (!url || PLATFORM_PRESETS.some((x) => x.url === url)) setUrl('');
    }
  };

  const quickReset = (hours: number) => {
    setResetAt(toLocalInput(new Date(Date.now() + hours * 3600_000).toISOString()));
  };

  const testProxy = async () => {
    if (!proxy.trim()) {
      toast(t('accounts.proxyDirect'), 'info');
      return;
    }
    setTestingProxy(true);
    try {
      const res = await act<{ ok: boolean; ms: number; exitIp?: string; error?: string }>('proxy.test', { proxyUrl: proxy.trim() });
      if (res?.ok) {
        toast(t('accounts.proxyOk', { ms: res.ms, ip: res.exitIp ? t('accounts.proxyOkIp', { ip: res.exitIp }) : '' }), 'success');
      } else {
        toast(t('accounts.proxyFail', { error: res?.error || 'unknown' }), 'error');
      }
    } finally {
      setTestingProxy(false);
    }
  };

  const save = async () => {
    const urlTrim = url.trim();
    if (!/^https?:\/\//i.test(urlTrim)) {
      toast(t('accountModal.needUrl'), 'error');
      return;
    }
    setSaving(true);
    try {
      const parsedTags = tags
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const parsedHeaders: Record<string, string> = {};
      for (const line of probeHeaders.split(/\r?\n/)) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          const k = line.slice(0, idx).trim();
          const v = line.slice(idx + 1).trim();
          if (k) parsedHeaders[k] = v;
        }
      }
      const quotaProbe =
        probeAdapter !== 'manual' || probeUrl.trim()
          ? {
              adapterId: probeAdapter,
              ...(probeUrl.trim() ? { url: probeUrl.trim() } : {}),
              ...(Object.keys(parsedHeaders).length ? { headers: parsedHeaders } : {}),
              ...(probeRemainingPath.trim() ? { remainingPath: probeRemainingPath.trim() } : {}),
              ...(probeTotalPath.trim() ? { totalPath: probeTotalPath.trim() } : {}),
              ...(probeResetPath.trim() ? { resetAtPath: probeResetPath.trim() } : {}),
              ...(probeUnit.trim() ? { unit: probeUnit.trim() } : {}),
              ...(probeScale.trim() && Number(probeScale) > 0 ? { scale: Number(probeScale) } : {}),
              resetFormat: probeResetFormat,
              ...(probeProviderId ? { providerId: probeProviderId } : {}),
            }
          : undefined;
      const fingerprint =
        fpEnabled || fpPreset || fpUa.trim() || fpTz.trim() || fpLocale.trim() || fpW || fpH
          ? {
              enabled: fpEnabled,
              ...(fpPreset ? { preset: fpPreset } : {}),
              ...(fpUa.trim() ? { userAgent: fpUa.trim() } : {}),
              ...(fpTz.trim() ? { timezone: fpTz.trim() } : {}),
              ...(fpLocale.trim() ? { locale: fpLocale.trim() } : {}),
              ...(Number(fpW) > 0 ? { screenWidth: Number(fpW) } : {}),
              ...(Number(fpH) > 0 ? { screenHeight: Number(fpH) } : {}),
            }
          : undefined;
      const res = await act<{ ok: boolean; account: Account }>('account.save', {
        account: {
          ...(editing ? { id: editing.id } : {}),
          name: name.trim(),
          platformId,
          platformName: platformId === CUSTOM_PLATFORM_ID ? platformName.trim() || '自定义 AI 网址' : undefined,
          url: urlTrim,
          group: group.trim(),
          tags: parsedTags,
          proxy: proxy.trim(),
          proxyNodeId: proxyNodeId || null,
          quotaRemaining: remaining === '' ? null : Number(remaining),
          quotaTotal: total === '' ? null : Number(total),
          quotaUnit: unit.trim() || '次',
          quotaResetAt: fromLocalInput(resetAt),
          quotaProbe,
          timezoneAlign,
          fingerprint,
          priority,
          disabled,
          note,
          avatar,
        },
      });
      if (res?.ok) {
        toast(editing ? t('accountModal.updated', { name: res.account.name }) : t('accountModal.created', { name: res.account.name }), 'success');
        props.onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const importCookies = async () => {
    if (!editing) return;
    if (!cookieText.trim()) return;
    setCookieBusy(true);
    try {
      const res = await bridge.accountView.importCookies(editing.id, cookieText);
      const msg = t('accountModal.cookieImported', { n: res.imported, rejected: res.rejected, format: res.format });
      setCookieMsg(msg);
      toast(msg, res.imported > 0 ? 'success' : 'warn');
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    } finally {
      setCookieBusy(false);
    }
  };

  const exportCookies = async () => {
    if (!editing) return;
    setCookieBusy(true);
    try {
      const res = await bridge.accountView.exportCookies(editing.id);
      downloadText(`agentdeck-cookies-${editing.platformId}-${editing.id}.json`, res.json, 'application/json');
      toast(t('accountModal.cookieExported', { n: res.count }), 'success');
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    } finally {
      setCookieBusy(false);
    }
  };

  const countCookies = async () => {
    if (!editing) return;
    try {
      const res = await bridge.accountView.cookieCount(editing.id);
      const msg = t('accountModal.cookieCountResult', { n: res.count });
      setCookieMsg(msg);
      toast(msg, 'info');
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    }
  };

  const clearSession = async () => {
    if (!editing) return;
    if (!window.confirm(t('accounts.web.clearConfirm'))) return;
    try {
      await bridge.accountView.clearSession(editing.id);
      toast(t('accounts.web.cleared'), 'success');
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    }
  };

  return (
    <Modal
      title={editing ? t('accountModal.editTitle', { name: editing.name }) : t('accountModal.newTitle')}
      onClose={props.onClose}
      width={720}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>
            {saving ? t('app.loading') : editing ? t('accountModal.save') : t('accountModal.create')}
          </button>
        </>
      }
    >
      <div className="field">
        <span className="label">{t('accountModal.platform')}</span>
        <div className="quick-presets" style={{ justifyContent: 'flex-start', marginTop: 0 }}>
          {PLATFORM_PRESETS.map((p) => (
            <button key={p.id} type="button" className={`btn small ${platformId === p.id ? 'active' : ''}`} onClick={() => pickPreset(p.id)} title={p.url}>
              <span className="dot" style={{ background: p.color }} /> {lang === 'en' ? p.nameEn : p.name}
            </button>
          ))}
          <button type="button" className={`btn small ${platformId === CUSTOM_PLATFORM_ID ? 'active' : ''}`} onClick={() => pickPreset(CUSTOM_PLATFORM_ID)}>
            ✨ {t('accountModal.customPlatform')}
          </button>
        </div>
      </div>

      {platformId === CUSTOM_PLATFORM_ID && (
        <div className="field">
          <span className="label">{t('accountModal.customPlatform')}</span>
          <input className="input" value={platformName} onChange={(e) => setPlatformName(e.target.value)} placeholder={t('accountModal.customUrl')} />
        </div>
      )}

      <div className="grid-2">
        <div className="field">
          <span className="label">{t('accountModal.remark')}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('accountModal.remarkPlaceholder')} />
        </div>
        <div className="field">
          <span className="label">{t('accountModal.url')}</span>
          <input className="input mono" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://…" />
        </div>
      </div>

      <div className="grid-2">
        <div className="field">
          <span className="label">{t('accountModal.group')}</span>
          <input className="input" list="ad-groups" value={group} onChange={(e) => setGroup(e.target.value)} placeholder={t('accountModal.groupPlaceholder')} />
          <datalist id="ad-groups">
            {existingGroups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
        </div>
        <div className="field">
          <span className="label">{t('accountModal.tags')}</span>
          <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} placeholder={t('accountModal.tagsPlaceholder')} />
        </div>
      </div>

      <div className="field">
        <span className="label">{t('accountModal.proxy')}</span>
        {proxyNodes.length > 0 && (
          <select
            className="input small-select mb8"
            value={proxyNodeId}
            onChange={(e) => {
              const id = e.target.value;
              setProxyNodeId(id);
              const node = proxyNodes.find((n) => n.id === id);
              if (node) setProxy(node.url);
            }}
          >
            <option value="">{t('accountModal.proxyNodeNone')}</option>
            {proxyNodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name} ({n.host}:{n.port}){n.exitRegion ? ` · ${n.exitRegion}` : ''}
              </option>
            ))}
          </select>
        )}
        <div className="row">
          <input className="input mono grow" value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="http://user:pass@127.0.0.1:7890 或 socks5://127.0.0.1:1080" />
          <button type="button" className="btn small" disabled={testingProxy} onClick={() => void testProxy()}>
            {testingProxy ? t('accounts.proxyTesting') : t('common.test')}
          </button>
        </div>
        <span className="hint">{t('accountModal.proxyHint')}</span>
        <label className="checkbox mt8">
          <input type="checkbox" checked={timezoneAlign} onChange={(e) => setTimezoneAlign(e.target.checked)} />
          {t('accountModal.timezoneAlign')}
        </label>
        {editing?.exitRegion && (
          <span className="hint">
            📍 {editing.exitRegion} · 🕐 {editing.exitTimezone || '—'}
          </span>
        )}
      </div>

      <div className="card card-pad" style={{ background: 'var(--panel-2)', marginBottom: 12 }}>
        <div className="card-title" style={{ fontSize: 13 }}>📈 {t('quota.quotaLabel')}</div>
        <div className="grid-3">
          <div className="field">
            <span className="label">{t('accountModal.quotaRemaining')}</span>
            <input className="input" type="number" min={0} step="any" value={remaining} onChange={(e) => setRemaining(e.target.value)} placeholder="—" />
          </div>
          <div className="field">
            <span className="label">{t('accountModal.quotaTotal')}</span>
            <input className="input" type="number" min={0} step="any" value={total} onChange={(e) => setTotal(e.target.value)} placeholder="—" />
          </div>
          <div className="field">
            <span className="label">{t('accountModal.quotaUnit')}</span>
            <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} placeholder={t('accountModal.quotaUnitPlaceholder')} />
          </div>
        </div>
        <div className="field" style={{ marginBottom: 6 }}>
          <span className="label">{t('accountModal.quotaReset')}</span>
          <div className="row wrap">
            <input className="input" style={{ width: 220 }} type="datetime-local" value={resetAt} onChange={(e) => setResetAt(e.target.value)} />
            <button type="button" className="btn small" onClick={() => quickReset(1)}>{t('accountModal.reset1h')}</button>
            <button type="button" className="btn small" onClick={() => quickReset(5)}>{t('accountModal.reset5h')}</button>
            <button type="button" className="btn small" onClick={() => quickReset(24)}>{t('accountModal.reset1d')}</button>
            <button type="button" className="btn small" onClick={() => quickReset(168)}>{t('accountModal.reset7d')}</button>
            <button type="button" className="btn small ghost" onClick={() => setResetAt('')}>{t('accountModal.resetClear')}</button>
          </div>
        </div>
        <div className="row wrap" style={{ gap: 16 }}>
          <label className="checkbox">
            <input type="checkbox" checked={priority} onChange={(e) => setPriority(e.target.checked)} />
            {t('accountModal.priority')}
          </label>
          <label className="checkbox">
            <input type="checkbox" checked={disabled} onChange={(e) => setDisabled(e.target.checked)} />
            {t('accountModal.disabled')}
          </label>
        </div>
      </div>

      <div className="card card-pad" style={{ background: 'var(--panel-2)', marginBottom: 12 }}>
        <div className="card-title" style={{ fontSize: 13 }}>🛰️ {t('accountModal.probeTitle')}</div>
        <div className="hint mb8">{t('accountModal.probeHint')}</div>
        <div className="grid-2">
          <div className="field">
            <span className="label">{t('accountModal.probeAdapter')}</span>
            <select className="input" value={probeAdapter} onChange={(e) => setProbeAdapter(e.target.value)}>
              <option value="manual">{t('quota.adapter.manualShort')}</option>
              <option value="http-json">{t('quota.adapter.httpJson')}</option>
              <option value="provider-balance">{t('quota.adapter.providerBalance')}</option>
              <option value="probe-native" disabled>{t('quota.adapter.nativeUnsupported')}</option>
            </select>
          </div>
          {probeAdapter === 'provider-balance' && (
            <div className="field">
              <span className="label">{t('accountModal.probeProvider')}</span>
              <select className="input" value={probeProviderId} onChange={(e) => setProbeProviderId(e.target.value)}>
                <option value="">{t('common.noneSet')}</option>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} · {p.baseUrl}</option>
                ))}
              </select>
            </div>
          )}
        </div>
        {probeAdapter === 'http-json' && (
          <>
            <div className="field">
              <span className="label">{t('accountModal.probeUrl')}</span>
              <input className="input mono" value={probeUrl} onChange={(e) => setProbeUrl(e.target.value)} placeholder="https://example.com/api/quota" />
            </div>
            <div className="grid-3">
              <div className="field">
                <span className="label">{t('accountModal.probeRemainingPath')}</span>
                <input className="input mono" value={probeRemainingPath} onChange={(e) => setProbeRemainingPath(e.target.value)} placeholder="data.remaining" />
              </div>
              <div className="field">
                <span className="label">{t('accountModal.probeTotalPath')}</span>
                <input className="input mono" value={probeTotalPath} onChange={(e) => setProbeTotalPath(e.target.value)} placeholder="data.total" />
              </div>
              <div className="field">
                <span className="label">{t('accountModal.probeResetPath')}</span>
                <input className="input mono" value={probeResetPath} onChange={(e) => setProbeResetPath(e.target.value)} placeholder="data.reset_at" />
              </div>
              <div className="field">
                <span className="label">{t('accountModal.probeUnit')}</span>
                <input className="input" value={probeUnit} onChange={(e) => setProbeUnit(e.target.value)} placeholder="次 / USD" />
              </div>
              <div className="field">
                <span className="label">{t('accountModal.probeScale')}</span>
                <input className="input" type="number" step="any" min="0" value={probeScale} onChange={(e) => setProbeScale(e.target.value)} placeholder="1" />
              </div>
              <div className="field">
                <span className="label">{t('accountModal.probeResetFormat')}</span>
                <select className="input" value={probeResetFormat} onChange={(e) => setProbeResetFormat(e.target.value as 'iso' | 'unix' | 'unix_ms')}>
                  <option value="iso">ISO</option>
                  <option value="unix">Unix (s)</option>
                  <option value="unix_ms">Unix (ms)</option>
                </select>
              </div>
            </div>
            <div className="field">
              <span className="label">{t('accountModal.probeHeaders')}</span>
              <textarea className="input mono" rows={2} value={probeHeaders} onChange={(e) => setProbeHeaders(e.target.value)} placeholder="Authorization: Bearer …" />
              <span className="hint">{t('accountModal.probeHeadersHint')}</span>
            </div>
          </>
        )}
      </div>

      <div className="card card-pad" style={{ background: 'var(--panel-2)', marginBottom: 12 }}>
        <div className="card-title" style={{ fontSize: 13 }}>🧬 {t('accountModal.fingerprintTitle')}</div>
        <div className="hint mb8">{t('accountModal.fingerprintHint')}</div>
        <div className="row wrap mb8">
          <label className="checkbox">
            <input type="checkbox" checked={fpEnabled} onChange={(e) => setFpEnabled(e.target.checked)} />
            {t('accountModal.fingerprintEnabled')}
          </label>
          <select
            className="input small-select"
            value={fpPreset}
            onChange={(e) => {
              const id = e.target.value;
              setFpPreset(id);
              const p = FINGERPRINT_PRESETS.find((x) => x.id === id);
              if (p) {
                setFpEnabled(true);
                setFpUa(p.userAgent);
                setFpTz(p.timezone);
                setFpLocale(p.locale);
                setFpW(String(p.screenWidth));
                setFpH(String(p.screenHeight));
              }
            }}
          >
            <option value="">{t('accountModal.fingerprintPreset')}</option>
            {FINGERPRINT_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{lang === 'en' ? p.nameEn : p.name}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <span className="label">User-Agent</span>
          <input className="input mono" value={fpUa} onChange={(e) => setFpUa(e.target.value)} placeholder="Mozilla/5.0 …" />
        </div>
        <div className="grid-4">
          <div className="field">
            <span className="label">{t('accountModal.fingerprintTimezone')}</span>
            <input className="input" value={fpTz} onChange={(e) => setFpTz(e.target.value)} placeholder="Asia/Shanghai" />
          </div>
          <div className="field">
            <span className="label">{t('accountModal.fingerprintLocale')}</span>
            <input className="input" value={fpLocale} onChange={(e) => setFpLocale(e.target.value)} placeholder="zh-CN" />
          </div>
          <div className="field">
            <span className="label">{t('accountModal.fingerprintWidth')}</span>
            <input className="input" type="number" min={320} max={7680} value={fpW} onChange={(e) => setFpW(e.target.value)} placeholder="1920" />
          </div>
          <div className="field">
            <span className="label">{t('accountModal.fingerprintHeight')}</span>
            <input className="input" type="number" min={240} max={4320} value={fpH} onChange={(e) => setFpH(e.target.value)} placeholder="1080" />
          </div>
        </div>
      </div>

      <div className="field">
        <span className="label">{t('accountModal.note')}</span>
        <textarea className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('accountModal.notePlaceholder')} />
      </div>
      <div className="field">
        <AvatarPicker value={avatar} name={name} t={t} toast={toast} onChange={setAvatar} />
      </div>

      <div className="field">
        <span className="label">{t('accountModal.sessionPartition')}</span>
        <div className="input mono" style={{ background: 'var(--bg-3)' }}>
          {editing ? `persist:${editing.id}` : 'persist:acc_xxxxxxxx（' + t('accountModal.sessionHint') + '）'}
        </div>
        {editing && <span className="hint">{t('accountModal.sessionHint')}</span>}
      </div>

      {editing && (
        <div className="card card-pad" style={{ background: 'var(--panel-2)' }}>
          <div className="card-title" style={{ fontSize: 13 }}>🍪 {t('accountModal.cookieTitle')}</div>
          <div className="hint mb8">{t('accountModal.cookieHint')}</div>
          {bridge.isElectron ? (
            <>
              <textarea className="input mono" rows={4} value={cookieText} onChange={(e) => setCookieText(e.target.value)} placeholder={t('accountModal.cookiePlaceholder')} />
              <div className="row wrap mt8">
                <button type="button" className="btn small primary" disabled={cookieBusy || !cookieText.trim()} onClick={() => void importCookies()}>
                  {t('accountModal.cookieImport')}
                </button>
                <button type="button" className="btn small" disabled={cookieBusy} onClick={() => void exportCookies()}>
                  {t('accountModal.cookieExport')}
                </button>
                <button type="button" className="btn small" disabled={cookieBusy} onClick={() => void countCookies()}>
                  {t('accountModal.cookieCount')}
                </button>
                <button type="button" className="btn small danger" disabled={cookieBusy} onClick={() => void clearSession()}>
                  {t('accountModal.cookieClear')}
                </button>
                <span className="hint">上次打开：{formatTime(editing.lastOpenedAt)}</span>
              </div>
              {cookieMsg && <div className="hint mt8" style={{ color: 'var(--text)' }}>{cookieMsg}</div>}
            </>
          ) : (
            <div className="hint">{t('accountModal.cookieElectronOnly')}</div>
          )}
        </div>
      )}
    </Modal>
  );
}
