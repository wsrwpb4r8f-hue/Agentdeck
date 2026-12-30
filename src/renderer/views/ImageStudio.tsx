import React, { useEffect, useMemo, useRef, useState } from 'react';
import { IMAGE_CHANNEL_PRESETS, PLATFORM_PRESETS, getPlatformPreset } from '../../core/presets';
import type { ImageChannel, ImageChannelKind, ImageGenerateResult } from '../../core/types';
import type { ViewProps } from '../app-types';
import { extractErrorMessage } from '../bridge';
import { EmptyState, Modal, Spinner, Toggle } from '../components/ui';
import { clockTime, formatMs, formatTime, maskSecret, platformLabel } from '../lib/format';

interface ImageProps extends ViewProps {
  openWeb: (accountId: string) => void;
}

const SIZES = ['512x512', '1024x1024', '1024x1536', '1536x1024', '1792x1024', '1024x1792'];

export function ImageStudio(props: ImageProps) {
  const { state, t, lang, bridge, act, dispatchRaw, refresh, toast } = props;
  const [mode, setMode] = useState<'api' | 'web'>('api');
  const channels = state.imageChannels;
  const [channelId, setChannelId] = useState<string>(() => channels.find((c) => !c.disabled)?.id || channels[0]?.id || '');
  const [prompt, setPrompt] = useState('');
  const [negative, setNegative] = useState('');
  const [size, setSize] = useState('1024x1024');
  const [count, setCount] = useState(1);
  const [seed, setSeed] = useState('');
  const [modelOverride, setModelOverride] = useState('');
  const [generating, setGenerating] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<ImageGenerateResult | null>(null);
  const [showChannels, setShowChannels] = useState(false);
  const [editingChannel, setEditingChannel] = useState<ImageChannel | 'new' | null>(null);
  const [webPlatform, setWebPlatform] = useState<string>(PLATFORM_PRESETS[0].id);
  const [webAccountId, setWebAccountId] = useState<string>('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!channels.some((c) => c.id === channelId)) {
      setChannelId(channels.find((c) => !c.disabled)?.id || channels[0]?.id || '');
    }
  }, [channels, channelId]);

  const webAccounts = useMemo(() => state.accounts.filter((a) => a.platformId === webPlatform), [state.accounts, webPlatform]);
  useEffect(() => {
    if (webAccounts.length === 0) {
      setWebAccountId('');
      return;
    }
    if (!webAccounts.some((a) => a.id === webAccountId)) {
      const preferred = webAccounts.find((a) => a.priority) || webAccounts[0];
      setWebAccountId(preferred.id);
    }
  }, [webAccounts, webAccountId]);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const selectedChannel = channels.find((c) => c.id === channelId) || null;

  const generate = async () => {
    if (generating) return;
    if (!prompt.trim()) {
      toast(t('image.needPrompt'), 'warn');
      return;
    }
    if (!selectedChannel) {
      toast(t('image.channels.empty'), 'warn');
      return;
    }
    const [w, h] = size.split('x').map((n) => Number(n));
    setGenerating(true);
    setElapsed(0);
    setResult(null);
    timerRef.current = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    try {
      const res = await dispatchRaw<ImageGenerateResult>('image.generate', {
        channelId: selectedChannel.id,
        prompt: prompt.trim(),
        negativePrompt: negative.trim() || undefined,
        width: w,
        height: h,
        count,
        seed: seed === '' ? null : Number(seed),
        model: modelOverride.trim() || undefined,
      });
      setResult(res);
      if (res.error) {
        toast(res.error, 'error');
      } else if (res.switchedFrom) {
        toast(t('image.switched', { from: res.switchedFrom, to: res.channelName }), 'warn');
      } else {
        toast(t('common.saved'), 'success');
      }
      await refresh();
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    } finally {
      if (timerRef.current) window.clearInterval(timerRef.current);
      timerRef.current = null;
      setGenerating(false);
    }
  };

  const saveImage = async (base64: string, mime: string, idx: number) => {
    try {
      const res = await dispatchRaw<{ ok: boolean; path: string }>('image.saveFile', { base64, mime, name: `agentdeck_${Date.now()}_${idx + 1}` });
      toast(t('image.saved', { path: res.path }), 'success');
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    }
  };

  const launchWeb = async () => {
    if (!prompt.trim()) {
      toast(t('image.web.needPrompt'), 'warn');
      return;
    }
    const preset = getPlatformPreset(webPlatform) || PLATFORM_PRESETS[0];
    const acc = webAccounts.find((a) => a.id === webAccountId) || null;
    const platformName = lang === 'en' ? preset.nameEn : preset.name;
    try {
      await act('image.recordTask', {
        prompt: prompt.trim(),
        channelName: `${platformName} · Web`,
        accountId: acc?.id || null,
        accountName: acc?.name,
      });
      if (acc && bridge.isElectron) {
        toast(t('image.web.recorded', { name: acc.name }), 'success');
        props.openWeb(acc.id);
      } else {
        await bridge.openExternal(acc?.url || preset.url).catch(() => undefined);
        toast(t('image.web.external'), 'info');
      }
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    }
  };

  const removeChannel = async (c: ImageChannel) => {
    if (!window.confirm(t('image.channels.deleteConfirm', { name: c.name }))) return;
    await act('channel.delete', { id: c.id });
  };

  const addPresetChannel = async (presetId: string) => {
    const p = IMAGE_CHANNEL_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    const res = await act('channel.save', {
      channel: { name: p.name, kind: p.kind, baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model, group: '' },
    });
    if (res) toast(t('image.channels.saved', { name: p.name }), 'success');
  };

  const now = Date.now();
  const tasks = state.imageTasks.slice(0, 20);

  return (
    <div>
      <div className="row between wrap mb12">
        <div className="tabs">
          <button className={`tab ${mode === 'api' ? 'active' : ''}`} onClick={() => setMode('api')}>
            🎨 {t('image.mode.api')}
          </button>
          <button className={`tab ${mode === 'web' ? 'active' : ''}`} onClick={() => setMode('web')}>
            🌐 {t('image.mode.web')}
          </button>
        </div>
        <button className="btn small" onClick={() => setShowChannels((v) => !v)}>
          🧰 {t('image.manageChannels')} ({channels.length})
        </button>
      </div>

      {mode === 'api' && (
        <div className="image-form">
          <div className="card card-pad">
            <div className="field">
              <span className="label">{t('image.channel')}</span>
              <div className="row">
                <select className="input grow" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
                  {channels.length === 0 && <option value="">{t('image.channels.empty')}</option>}
                  {channels.map((c) => {
                    const cooling = !!c.cooldownUntil && Date.parse(c.cooldownUntil) > now;
                    return (
                      <option key={c.id} value={c.id}>
                        {c.name} · {c.model || '—'}
                        {c.disabled ? ` (${t('endpoints.disabledTag')})` : cooling ? ` (${t('quota.cooldownActive')})` : ''}
                      </option>
                    );
                  })}
                </select>
                <button className="btn small" onClick={() => setEditingChannel('new')}>
                  ＋ {t('image.channels.add')}
                </button>
              </div>
              {selectedChannel && (
                <span className="hint">
                  {selectedChannel.baseUrl} · {selectedChannel.apiKey ? maskSecret(selectedChannel.apiKey) : 'no key'}
                </span>
              )}
            </div>

            <div className="field">
              <span className="label">{t('image.prompt')}</span>
              <textarea className="input" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={t('image.promptPlaceholder')} />
            </div>
            <div className="field">
              <span className="label">{t('image.negative')}</span>
              <input className="input" value={negative} onChange={(e) => setNegative(e.target.value)} placeholder={t('image.negativePlaceholder')} />
            </div>
            <div className="grid-3">
              <div className="field">
                <span className="label">{t('image.size')}</span>
                <select className="input" value={size} onChange={(e) => setSize(e.target.value)}>
                  {SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <span className="label">{t('image.count')}</span>
                <select className="input" value={count} onChange={(e) => setCount(Number(e.target.value))}>
                  {[1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <span className="label">{t('image.seed')}</span>
                <input className="input" value={seed} onChange={(e) => setSeed(e.target.value)} placeholder={t('image.seedPlaceholder')} />
              </div>
            </div>
            <div className="field">
              <span className="label">{t('image.modelOverride')}</span>
              <input className="input mono" value={modelOverride} onChange={(e) => setModelOverride(e.target.value)} placeholder={selectedChannel?.model || t('image.modelPlaceholder')} />
            </div>
            <div className="row">
              <button className="btn primary" disabled={generating || !selectedChannel} onClick={() => void generate()}>
                {generating ? (
                  <>
                    <Spinner /> {t('image.generating', { s: elapsed })}
                  </>
                ) : (
                  <>🎨 {t('image.generate')}</>
                )}
              </button>
              <span className="hint">
                {selectedChannel?.kind === 'pollinations' ? 'Pollinations · free' : selectedChannel?.kind === 'gemini-imagen' ? 'Gemini Imagen API' : 'OpenAI Images API'}
              </span>
            </div>
          </div>

          <div className="card card-pad">
            <div className="card-title">🖼️ {t('image.resultTitle')}</div>
            {result?.switchedFrom && <div className="banner warn">🔁 {t('image.switched', { from: result.switchedFrom, to: result.channelName })}</div>}
            {result?.error && <div className="banner danger">⚠️ {result.error}</div>}
            {result && !result.error && result.images.length > 0 ? (
              <>
                <div className="hint mb8">{t('image.createdIn', { ms: formatMs(result.ms), channel: result.channelName })}</div>
                <div className="image-grid" style={{ marginTop: 0 }}>
                  {result.images.map((img, idx) => {
                    const src = img.base64 ? `data:${img.mime};base64,${img.base64}` : img.url || '';
                    return (
                      <div key={idx} className="image-card">
                        {src && <img src={src} alt={result.prompt} loading="lazy" />}
                        <div className="img-meta">
                          {img.revisedPrompt && <span>✎ {img.revisedPrompt}</span>}
                          <div className="img-actions">
                            {img.base64 && (
                              <button className="btn small" onClick={() => void saveImage(img.base64 as string, img.mime, idx)}>
                                💾 {t('image.save')}
                              </button>
                            )}
                            {img.url && (
                              <button className="btn small" onClick={() => void bridge.openExternal(img.url as string).catch(() => undefined)}>
                                ↗ {t('common.open')}
                              </button>
                            )}
                            <button
                              className="btn small ghost"
                              onClick={() => void bridge.clipboardWrite(result.prompt).then(() => toast(t('app.toast.copied'), 'success')).catch(() => undefined)}
                            >
                              📋 {t('image.copyPrompt')}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {result.savedPaths && result.savedPaths.length > 0 && (
                  <div className="hint mt8">
                    💾 {t('image.saved', { path: result.savedPaths[0] })}
                    {bridge.isElectron && (
                      <button className="btn small ghost" style={{ marginLeft: 8 }} onClick={() => void bridge.showItemInFolder(result.savedPaths![0]).catch(() => undefined)}>
                        {t('common.openFolder')}
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : (
              !result?.error && <div className="hint">{t('image.emptyResult')}</div>
            )}
          </div>
        </div>
      )}

      {mode === 'web' && (
        <div className="card card-pad">
          <div className="card-title">🌐 {t('image.web.title')}</div>
          <div className="hint mb12">{t('image.web.desc')}</div>
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('image.web.platform')}</span>
              <select className="input" value={webPlatform} onChange={(e) => setWebPlatform(e.target.value)}>
                {PLATFORM_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {lang === 'en' ? p.nameEn : p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <span className="label">{t('image.web.account')}</span>
              <select className="input" value={webAccountId} onChange={(e) => setWebAccountId(e.target.value)} disabled={webAccounts.length === 0}>
                {webAccounts.length === 0 && <option value="">—</option>}
                {webAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.priority ? '⭐ ' : ''}
                    {a.name} · {a.quotaRemaining ?? '—'}/{a.quotaTotal ?? '—'} {a.quotaUnit}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {webAccounts.length === 0 ? (
            <div className="banner warn">
              ⚠️ {t('image.web.noAccount')}{' '}
              <button className="btn small" onClick={() => props.goTo('accounts')}>
                {t('accounts.title')}
              </button>
            </div>
          ) : null}
          <div className="field">
            <span className="label">{t('image.prompt')}</span>
            <textarea className="input" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={t('image.promptPlaceholder')} />
          </div>
          <div className="row wrap">
            <button className="btn primary" onClick={() => void launchWeb()}>
              🪟 {t('image.web.open')}
            </button>
            <button
              className="btn"
              onClick={() => {
                const preset = getPlatformPreset(webPlatform) || PLATFORM_PRESETS[0];
                void bridge.openExternal(preset.url).catch(() => undefined);
              }}
            >
              ↗ {t('image.web.openExternal')}
            </button>
          </div>
          <div className="hint mt8">ⓘ {t('image.web.hint')}</div>
        </div>
      )}

      {showChannels && (
        <div className="card card-pad mt12">
          <div className="row between wrap mb8">
            <div className="card-title" style={{ marginBottom: 0 }}>🧰 {t('image.channels.title')}</div>
            <button className="btn small primary" onClick={() => setEditingChannel('new')}>
              ＋ {t('image.channels.add')}
            </button>
          </div>
          <div className="hint mb12">{t('image.channels.desc')}</div>
          <div className="row wrap mb12">
            <span className="hint">{t('image.channels.presets')}</span>
            {IMAGE_CHANNEL_PRESETS.map((p) => (
              <button key={p.id} className="btn small" onClick={() => void addPresetChannel(p.id)} title={lang === 'en' ? p.hintEn : p.hint}>
                ＋ {lang === 'en' ? p.nameEn : p.name}
              </button>
            ))}
          </div>
          {channels.length === 0 ? (
            <div className="hint">{t('image.channels.empty')}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {channels.map((c) => {
                const cooling = !!c.cooldownUntil && Date.parse(c.cooldownUntil) > now;
                return (
                  <div key={c.id} className="card card-pad" style={{ padding: '10px 12px' }}>
                    <div className="row wrap" style={{ gap: 8 }}>
                      <span style={{ fontWeight: 650 }}>{c.name}</span>
                      <span className="chip">{c.kind}</span>
                      {c.group && <span className="chip">🧩 {c.group}</span>}
                      {c.disabled && <span className="badge muted">{t('endpoints.disabledTag')}</span>}
                      {cooling && <span className="badge warn">❄ {t('quota.cooldownUntil', { time: clockTime(c.cooldownUntil || null, lang) })}</span>}
                      <span className="badge muted">{c.apiKey ? t('endpoints.keySet') : c.kind === 'pollinations' ? 'no key needed' : t('endpoints.keyNone')}</span>
                      <span style={{ flex: 1 }} />
                      {cooling && (
                        <button className="btn small" onClick={() => void act('channel.clearCooldown', { id: c.id })}>
                          ♻️ {t('endpoints.clearCooldown')}
                        </button>
                      )}
                      <button className="btn small" onClick={() => setEditingChannel(c)}>
                        ⚙️ {t('common.edit')}
                      </button>
                      <button className="btn small danger" onClick={() => void removeChannel(c)}>
                        🗑
                      </button>
                    </div>
                    <div className="small muted mt8" style={{ overflowWrap: 'anywhere' }}>
                      {c.baseUrl} · <span className="mono">{c.model || '—'}</span> · {c.apiKey ? maskSecret(c.apiKey) : '—'}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="card card-pad mt12">
        <div className="row between mb8">
          <div className="card-title" style={{ marginBottom: 0 }}>🗒️ {t('image.tasks.title')} ({state.imageTasks.length})</div>
          {state.imageTasks.length > 0 && (
            <button
              className="btn small ghost"
              onClick={() => {
                if (window.confirm(t('image.tasks.clearConfirm'))) void act('image.clearTasks', {});
              }}
            >
              {t('image.tasks.clear')}
            </button>
          )}
        </div>
        {tasks.length === 0 ? (
          <div className="hint">{t('image.tasks.empty')}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {tasks.map((tk) => (
              <div key={tk.id} className="row wrap" style={{ gap: 8, padding: '6px 8px', borderRadius: 8, background: 'var(--panel-2)', border: '1px solid var(--border-soft)' }}>
                <span className={`badge ${tk.status === 'done' ? 'ok' : tk.status === 'error' ? 'danger' : 'accent'}`}>{t(`image.tasks.status.${tk.status}`)}</span>
                <span className="small muted nowrap">{formatTime(tk.createdAt)}</span>
                <span className="chip">{tk.channelName}</span>
                {tk.accountName && <span className="chip">👤 {tk.accountName}</span>}
                <span className="grow small" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={tk.prompt}>
                  {tk.prompt}
                </span>
                {tk.error && <span className="small" style={{ color: 'var(--danger)' }}>{tk.error}</span>}
                {tk.filePath && bridge.isElectron && (
                  <button className="btn small ghost" onClick={() => void bridge.showItemInFolder(tk.filePath as string).catch(() => undefined)}>
                    📂 {t('image.tasks.openFile')}
                  </button>
                )}
                <button className="btn small ghost" onClick={() => void act('image.deleteTask', { id: tk.id })}>
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {editingChannel && (
        <ChannelModal
          channel={editingChannel === 'new' ? null : editingChannel}
          t={t}
          lang={lang}
          act={act}
          toast={toast}
          onClose={() => setEditingChannel(null)}
        />
      )}
    </div>
  );
}

function ChannelModal(props: {
  channel: ImageChannel | null;
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  act: ViewProps['act'];
  toast: ViewProps['toast'];
  onClose: () => void;
}) {
  const { channel, t, lang, act, toast } = props;
  const first = IMAGE_CHANNEL_PRESETS[0];
  const [name, setName] = useState(channel?.name || first.name);
  const [kind, setKind] = useState<ImageChannelKind>(channel?.kind || 'pollinations');
  const [baseUrl, setBaseUrl] = useState(channel?.baseUrl || first.baseUrl);
  const [apiKey, setApiKey] = useState(channel?.apiKey || '');
  const [model, setModel] = useState(channel?.model || first.model);
  const [group, setGroup] = useState(channel?.group || '');
  const [disabled, setDisabled] = useState(channel?.disabled === true);
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);

  const applyPreset = (presetId: string) => {
    const p = IMAGE_CHANNEL_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    setName(p.name);
    setKind(p.kind);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setApiKey(p.apiKey);
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await act<{ ok: boolean; channel: ImageChannel }>('channel.save', {
        channel: {
          ...(channel ? { id: channel.id } : {}),
          name: name.trim() || 'Image channel',
          kind,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          group: group.trim(),
          disabled,
        },
      });
      if (res?.ok) {
        toast(t('image.channels.saved', { name: res.channel.name }), 'success');
        props.onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const presetHint = IMAGE_CHANNEL_PRESETS.find((p) => p.id === (kind === 'pollinations' ? 'pollinations' : kind === 'gemini-imagen' ? 'gemini-imagen' : 'openai-images'));

  return (
    <Modal
      title={channel ? t('image.channels.modal.edit', { name: channel.name }) : t('image.channels.modal.new')}
      onClose={props.onClose}
      width={620}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={saving} onClick={() => void save()}>
            {saving ? t('app.loading') : t('common.save')}
          </button>
        </>
      }
    >
      {!channel && (
        <div className="field">
          <span className="label">{t('image.channels.presets')}</span>
          <div className="quick-presets" style={{ justifyContent: 'flex-start', marginTop: 0 }}>
            {IMAGE_CHANNEL_PRESETS.map((p) => (
              <button key={p.id} type="button" className="btn small" onClick={() => applyPreset(p.id)}>
                {lang === 'en' ? p.nameEn : p.name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="grid-2">
        <div className="field">
          <span className="label">{t('image.channels.name')}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <span className="label">{t('image.channels.kind')}</span>
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as ImageChannelKind)}>
            <option value="pollinations">{t('image.channels.kind.pollinations')}</option>
            <option value="openai-images">{t('image.channels.kind.openai-images')}</option>
            <option value="gemini-imagen">{t('image.channels.kind.gemini-imagen')}</option>
          </select>
        </div>
      </div>
      <div className="field">
        <span className="label">{t('image.channels.baseUrl')}</span>
        <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
        {presetHint && <span className="hint">{lang === 'en' ? presetHint.hintEn : presetHint.hint}</span>}
      </div>
      <div className="field">
        <span className="label">{t('image.channels.apiKey')}</span>
        <div className="row">
          <input className="input mono grow" type={showKey ? 'text' : 'password'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" />
          <button type="button" className="btn small" onClick={() => setShowKey((v) => !v)}>
            {showKey ? t('settings.mcp.hide') : t('settings.mcp.show')}
          </button>
        </div>
      </div>
      <div className="grid-2">
        <div className="field">
          <span className="label">{t('image.channels.model')}</span>
          <input className="input mono" value={model} onChange={(e) => setModel(e.target.value)} placeholder="flux / gpt-image-1 / imagen-3.0-generate-002" />
        </div>
        <div className="field">
          <span className="label">{t('image.channels.group')}</span>
          <input className="input" value={group} onChange={(e) => setGroup(e.target.value)} />
          <span className="hint">{t('image.channels.groupHint')}</span>
        </div>
      </div>
      <Toggle checked={disabled} onChange={setDisabled} label={t('image.channels.disabled')} />
    </Modal>
  );
}
