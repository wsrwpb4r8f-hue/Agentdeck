import React, { useMemo, useState } from 'react';
import { TEXT_PROVIDER_PRESETS, getTextProviderPreset } from '../../core/presets';
import type { ApiProvider, TextProviderPresetId } from '../../core/types';
import type { ViewProps } from '../app-types';
import { Modal, Spinner, Toggle } from '../components/ui';
import { clockTime, formatMs, maskSecret } from '../lib/format';
import { MemberAvatar } from '../components/Avatar';
import { applyOrder, buildOrderAfterDrag, reorderIds } from '../lib/reorder';

export function EndpointsPanel(props: ViewProps) {
  const { state, t, lang, act, toast } = props;
  const [editing, setEditing] = useState<ApiProvider | null>(null);
  const [creatingPreset, setCreatingPreset] = useState<TextProviderPresetId | null>(null);
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testingMsg, setTestingMsg] = useState<Record<string, string>>({});
  const [balancing, setBalancing] = useState<Record<string, boolean>>({});

  const openNew = (presetId?: TextProviderPresetId) => {
    setEditing(null);
    setCreatingPreset(presetId || 'openai');
  };

  const testProvider = async (p: ApiProvider) => {
    setTesting((m) => ({ ...m, [p.id]: true }));
    try {
      const res = await act<{ ok: boolean; ms: number; models: string[]; message: string }>('provider.test', { id: p.id });
      if (res) {
        const msg = res.ok ? t('endpoints.testOk', { n: res.models.length, ms: res.ms }) : t('endpoints.testFail', { msg: res.message });
        setTestingMsg((m) => ({ ...m, [p.id]: msg }));
        toast(msg, res.ok ? 'success' : 'error');
      }
    } finally {
      setTesting((m) => ({ ...m, [p.id]: false }));
    }
  };

  const queryBalance = async (p: ApiProvider) => {
    setBalancing((m) => ({ ...m, [p.id]: true }));
    try {
      const res = await act<{ ok: boolean; supported: boolean; currency?: string; amount?: number; text: string }>('provider.balance', { id: p.id });
      if (res) {
        const msg = res.ok ? `${t('endpoints.balanceOk', { currency: res.currency || '', amount: res.amount ?? '' })} · ${res.text}` : res.text;
        toast(msg, res.ok ? 'success' : 'warn');
      }
    } finally {
      setBalancing((m) => ({ ...m, [p.id]: false }));
    }
  };

  const remove = async (p: ApiProvider) => {
    if (!window.confirm(t('endpoints.deleteConfirm', { name: p.name }))) return;
    await act('provider.delete', { id: p.id });
  };

  const now = Date.now();
  const list = useMemo(() => applyOrder(state.providers, state.settings.uiOrder?.providerOrder), [state.providers, state.settings.uiOrder?.providerOrder]);

  const persistOrder = (ids: string[]) => {
    void act('uiOrder.set', { kind: 'provider', ids });
  };
  const onDragStart = (id: string) => (e: React.DragEvent) => {
    e.dataTransfer.setData('text/agentdeck-provider-id', id);
    e.dataTransfer.effectAllowed = 'move';
  };
  const onDropOn = (targetId: string) => (e: React.DragEvent) => {
    e.preventDefault();
    const from = e.dataTransfer.getData('text/agentdeck-provider-id') || '';
    if (!from || from === targetId) return;
    persistOrder(buildOrderAfterDrag(state.providers, state.settings.uiOrder?.providerOrder, from, targetId));
  };
  const moveProvider = (id: string, dir: -1 | 1) => {
    const full = applyOrder(state.providers, state.settings.uiOrder?.providerOrder).map((x) => x.id);
    const idx = full.indexOf(id);
    const target = full[idx + dir];
    persistOrder(reorderIds(full, id, dir === 1 ? (full[idx + 2] ?? null) : target));
  };

  return (
    <div>
      <div className="row between wrap mb12">
        <div>
          <div className="card-title" style={{ marginBottom: 4 }}>🔌 {t('endpoints.title')}</div>
          <div className="hint" style={{ maxWidth: 760 }}>{t('endpoints.desc')}</div>
        </div>
        <button className="btn primary" onClick={() => openNew()}>
          ＋ {t('endpoints.add')}
        </button>
      </div>

      <div className="row wrap mb12">
        <span className="hint">{t('endpoints.empty.quick')}</span>
        {TEXT_PROVIDER_PRESETS.filter((p) => p.id !== 'custom').map((p) => (
          <button key={p.id} className="btn small" onClick={() => openNew(p.id)} title={p.hint}>
            <span className="dot" style={{ background: p.color }} /> {lang === 'en' ? p.nameEn : p.name}
            {p.freeTier && <span className="badge free">{t('endpoints.freeTier')}</span>}
          </button>
        ))}
      </div>

      {list.length === 0 ? (
        <div className="empty">
          <div className="empty-emoji">🔌</div>
          <h3>{t('endpoints.empty.title')}</h3>
          <p>{t('endpoints.empty.desc')}</p>
          <p className="hint">{t('endpoints.freeTierNote')}</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {list.map((p) => {
            const preset = getTextProviderPreset(p.presetId);
            const cooling = !!p.cooldownUntil && Date.parse(p.cooldownUntil) > now;
            return (
              <div
                key={p.id}
                className="card card-pad reorderable"
                draggable
                onDragStart={onDragStart(p.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={onDropOn(p.id)}
              >
                <div className="row wrap" style={{ gap: 8 }}>
                  <span className="drag-handle" title={t('reorder.dragHint')}>⠿</span>
                  <MemberAvatar avatar={p.avatar} name={p.name} color={p.color || preset?.color} size={30} />
                  <span style={{ fontWeight: 720, fontSize: 14 }}>{p.name}</span>
                  {preset && (
                    <span className="chip">
                      {lang === 'en' ? preset.nameEn : preset.name}
                      {preset.freeTier && <> · {t('endpoints.freeTier')}</>}
                    </span>
                  )}
                  {p.group && <span className="chip">🧩 {t('endpoints.groupLabel')}: {p.group}</span>}
                  {p.disabled && <span className="badge muted">{t('endpoints.disabledTag')}</span>}
                  {cooling && <span className="badge warn">❄ {t('endpoints.cooldown', { time: clockTime(p.cooldownUntil || null, lang) })}</span>}
                  {p.authError && (
                    <span className="badge danger" title={p.lastAuthError || ''}>
                      🔑 {t('endpoints.authError')}
                    </span>
                  )}
                  <span className="badge muted">{p.apiKey ? t('endpoints.keySet') : preset?.keyless ? 'keyless' : t('endpoints.keyNone')}</span>
                  <span style={{ flex: 1 }} />
                  <button className="btn small ghost" disabled={list.length < 2} onClick={() => moveProvider(p.id, -1)} title={t('reorder.up')}>↑</button>
                  <button className="btn small ghost" disabled={list.length < 2} onClick={() => moveProvider(p.id, 1)} title={t('reorder.down')}>↓</button>
                  <button className="btn small" disabled={testing[p.id]} onClick={() => void testProvider(p)}>
                    {testing[p.id] ? <Spinner /> : '🔍'} {testing[p.id] ? t('endpoints.testing') : t('endpoints.test')}
                  </button>
                  <button className="btn small" disabled={balancing[p.id]} onClick={() => void queryBalance(p)}>
                    {balancing[p.id] ? <Spinner /> : '💰'} {t('endpoints.balance')}
                  </button>
                  {cooling && (
                    <button className="btn small" onClick={() => void act('provider.clearCooldown', { id: p.id })}>
                      ♻️ {t('endpoints.clearCooldown')}
                    </button>
                  )}
                  {p.authError && (
                    <button className="btn small" onClick={() => void act('provider.clearAuthError', { id: p.id })}>
                      ♻️ {t('endpoints.clearAuthError')}
                    </button>
                  )}
                  <button className="btn small" onClick={() => { setEditing(p); setCreatingPreset(null); }}>
                    ⚙️ {t('common.edit')}
                  </button>
                  <button className="btn small danger" onClick={() => void remove(p)}>
                    🗑
                  </button>
                </div>
                <div className="small muted mt8" style={{ overflowWrap: 'anywhere' }}>
                  {p.baseUrl} · <span className="mono">{p.model || '—'}</span> · API Key: <span className="mono">{p.apiKey ? maskSecret(p.apiKey) : '—'}</span>
                  {preset?.freeTier && <span> · {t('endpoints.freeTierNote')}</span>}
                </div>
                {p.authError && (
                  <div className="small mt8" style={{ color: 'var(--danger)' }}>
                    ⚠️ {t('endpoints.authErrorHint', { n: p.authErrorCount ?? 0 })}
                    {p.lastAuthError ? ` · ${p.lastAuthError.slice(0, 120)}` : ''}
                  </div>
                )}
                {testingMsg[p.id] && <div className="small mt8" style={{ color: 'var(--text)' }}>{testingMsg[p.id]}</div>}
              </div>
            );
          })}
        </div>
      )}

      {(editing || creatingPreset) && (
        <ProviderModal
          provider={editing}
          presetId={creatingPreset || 'custom'}
          t={t}
          lang={lang}
          act={act}
          toast={toast}
          onClose={() => {
            setEditing(null);
            setCreatingPreset(null);
          }}
        />
      )}
    </div>
  );
}

function ProviderModal(props: {
  provider: ApiProvider | null;
  presetId: TextProviderPresetId;
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  act: ViewProps['act'];
  toast: ViewProps['toast'];
  onClose: () => void;
}) {
  const { provider, t, lang, act, toast } = props;
  const startPreset = getTextProviderPreset(provider?.presetId || props.presetId) || TEXT_PROVIDER_PRESETS[0];
  const [presetId, setPresetId] = useState<TextProviderPresetId>(startPreset.id);
  const [name, setName] = useState(provider?.name || startPreset.name);
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl || startPreset.baseUrl);
  const [apiKey, setApiKey] = useState(provider?.apiKey || '');
  const [model, setModel] = useState(provider?.model || startPreset.model);
  const [group, setGroup] = useState(provider?.group || '');
  const [temperature, setTemperature] = useState(provider?.temperature !== undefined && provider?.temperature !== null ? String(provider.temperature) : '');
  const [maxTokens, setMaxTokens] = useState(provider?.maxTokens !== undefined && provider?.maxTokens !== null ? String(provider.maxTokens) : '');
  const [disabled, setDisabled] = useState(provider?.disabled === true);
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [fetching, setFetching] = useState(false);
  const [fetchMsg, setFetchMsg] = useState('');
  const [saving, setSaving] = useState(false);

  const preset = useMemo(() => getTextProviderPreset(presetId), [presetId]);

  const pickPreset = (id: TextProviderPresetId) => {
    setPresetId(id);
    const p = getTextProviderPreset(id);
    if (!p) return;
    if (!provider) {
      setName(p.name);
      setBaseUrl(p.baseUrl);
      setModel(p.model);
    } else {
      setBaseUrl(p.baseUrl);
      setModel(p.model);
      if (!name || name === preset?.name) setName(p.name);
    }
    setModels([]);
    setFetchMsg('');
  };

  const fetchModels = async () => {
    setFetching(true);
    setFetchMsg('');
    try {
      const res = await act<{ ok: boolean; models: string[]; message: string }>('provider.models', { baseUrl, apiKey });
      if (res?.ok) {
        setModels(res.models);
        setFetchMsg(t('endpoints.modal.modelsFound', { n: res.models.length }));
      } else {
        setFetchMsg(t('endpoints.testFail', { msg: res?.message || 'unknown' }));
      }
    } finally {
      setFetching(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await act<{ ok: boolean; provider: ApiProvider }>('provider.save', {
        provider: {
          ...(provider ? { id: provider.id } : {}),
          name: name.trim() || preset?.name || '端点',
          presetId,
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim(),
          model: model.trim(),
          group: group.trim(),
          temperature: temperature === '' ? undefined : Number(temperature),
          maxTokens: maxTokens === '' ? null : Number(maxTokens),
          disabled,
          color: preset?.color,
        },
      });
      if (res?.ok) {
        toast(t('endpoints.modal.saved', { name: res.provider.name }), 'success');
        props.onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={provider ? t('endpoints.modal.edit', { name: provider.name }) : t('endpoints.modal.new')}
      onClose={props.onClose}
      width={640}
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
      <div className="field">
        <span className="label">{t('endpoints.modal.preset')}</span>
        <div className="quick-presets" style={{ justifyContent: 'flex-start', marginTop: 0 }}>
          {TEXT_PROVIDER_PRESETS.map((p) => (
            <button key={p.id} type="button" className={`btn small ${presetId === p.id ? 'active' : ''}`} onClick={() => pickPreset(p.id)} title={p.hint}>
              <span className="dot" style={{ background: p.color }} /> {lang === 'en' ? p.nameEn : p.name}
            </button>
          ))}
        </div>
        {preset && (
          <span className="hint mt8">
            {lang === 'en' ? preset.hintEn : preset.hint}
            {preset.freeTier && <> · {t('endpoints.freeTierNote')}</>}
          </span>
        )}
      </div>

      <div className="grid-2">
        <div className="field">
          <span className="label">{t('endpoints.modal.name')}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <span className="label">{t('endpoints.modal.group')}</span>
          <input className="input" value={group} onChange={(e) => setGroup(e.target.value)} placeholder={t('endpoints.groupNone')} />
          <span className="hint">{t('endpoints.modal.groupHint')}</span>
        </div>
      </div>

      <div className="field">
        <span className="label">{t('endpoints.modal.baseUrl')}</span>
        <input className="input mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" />
      </div>

      <div className="field">
        <span className="label">{t('endpoints.modal.apiKey')}</span>
        <div className="row">
          <input className="input mono grow" type={showKey ? 'text' : 'password'} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={t('endpoints.modal.apiKeyPlaceholder')} autoComplete="off" />
          <button type="button" className="btn small" onClick={() => setShowKey((v) => !v)}>
            {showKey ? t('settings.mcp.hide') : t('settings.mcp.show')}
          </button>
        </div>
      </div>

      <div className="field">
        <span className="label">{t('endpoints.modal.model')}</span>
        <div className="row">
          <input className="input mono grow" value={model} onChange={(e) => setModel(e.target.value)} list="ad-model-list" placeholder="gpt-4o-mini / deepseek-chat / …" />
          <button type="button" className="btn small" disabled={fetching || !baseUrl.trim()} onClick={() => void fetchModels()}>
            {fetching ? <Spinner /> : '🔄'} {fetching ? t('endpoints.modal.fetching') : t('endpoints.modal.fetchModels')}
          </button>
        </div>
        <datalist id="ad-model-list">
          {models.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        {fetchMsg && <span className="hint mt8">{fetchMsg}</span>}
        {models.length > 0 && (
          <select className="input small-select mt8" style={{ width: '100%' }} value={models.includes(model) ? model : ''} onChange={(e) => e.target.value && setModel(e.target.value)}>
            <option value="">— {t('endpoints.modal.model')} —</option>
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="grid-2">
        <div className="field">
          <span className="label">{t('endpoints.modal.temperature')}</span>
          <input className="input" type="number" step="0.1" min="0" max="2" value={temperature} onChange={(e) => setTemperature(e.target.value)} placeholder="—" />
        </div>
        <div className="field">
          <span className="label">{t('endpoints.modal.maxTokens')}</span>
          <input className="input" type="number" min="1" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} placeholder="—" />
        </div>
      </div>

      <Toggle checked={disabled} onChange={setDisabled} label={t('endpoints.modal.disabled')} />
    </Modal>
  );
}
