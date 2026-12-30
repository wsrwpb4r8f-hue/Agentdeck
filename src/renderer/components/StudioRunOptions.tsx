import React, { useMemo, useState } from 'react';
import type { ViewProps } from '../app-types';
import type { Conversation, ModelPreset, ThinkingLevel } from '../../core/types';
import { THINKING_LEVELS } from '../../core/thinking';
import { formatTime } from '../lib/format';

export interface RunOptions {
  thinking: ThinkingLevel;
  thinkingExtraJson: string;
  knowledgeCollectionIds: string[];
  mcpToolIds: string[];
  conversationId: string;
  presetId: string;
}

export function defaultRunOptions(state: ViewProps['state']): RunOptions {
  return {
    thinking: state.settings.thinking?.defaultLevel || 'auto',
    thinkingExtraJson: '',
    knowledgeCollectionIds: [],
    mcpToolIds: [],
    conversationId: '',
    presetId: '',
  };
}

interface StudioRunOptionsProps {
  state: ViewProps['state'];
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  act: ViewProps['act'];
  toast: ViewProps['toast'];
  value: RunOptions;
  onChange: (next: RunOptions) => void;
  onApplyPreset: (preset: ModelPreset) => void;
  /** Save the current mode + participant selection + options as a reusable preset. */
  onSavePreset: (name: string) => Promise<boolean>;
}

/**
 * v0.4 run options: unified thinking depth, saved model presets, knowledge binding and per-conversation
 * MCP tool toggles. Everything here only changes request options — never global settings behind the user's back.
 */
export function StudioRunOptions(props: StudioRunOptionsProps) {
  const { state, t, act, toast, value, onChange, onApplyPreset, onSavePreset } = props;
  const [open, setOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [showJson, setShowJson] = useState(!!value.thinkingExtraJson);
  const [newConvName, setNewConvName] = useState('');

  const collections = state.knowledgeCollections || [];
  const conversations = state.conversations || [];
  const presets = state.modelPresets || [];
  const activeConv: Conversation | undefined = conversations.find((c) => c.id === value.conversationId);

  const toolList = useMemo(
    () => [
      { id: 'agentdeck_list_accounts', label: t('mcp.tool.listAccounts') },
      { id: 'agentdeck_quota_fusion', label: t('mcp.tool.quotaFusion') },
      { id: 'agentdeck_list_providers', label: t('mcp.tool.listProviders') },
      { id: 'agentdeck_list_notes', label: t('mcp.tool.listNotes') },
      { id: 'agentdeck_get_note', label: t('mcp.tool.getNote') },
      { id: 'agentdeck_search_notes', label: t('mcp.tool.searchNotes') },
      { id: 'agentdeck_usage_summary', label: t('mcp.tool.usageSummary') },
      { id: 'agentdeck_run_broadcast', label: t('mcp.tool.runBroadcast') },
      { id: 'agentdeck_pick_account', label: t('mcp.tool.pickAccount') },
      { id: 'agentdeck_forecast_quota', label: t('mcp.tool.forecastQuota') },
      { id: 'agentdeck_search_knowledge', label: t('mcp.tool.searchKnowledge') },
    ],
    [t],
  );

  const setConv = async (patch: Partial<Pick<Conversation, 'mcpToolIds' | 'knowledgeCollectionIds' | 'name'>>) => {
    const next = { ...value, ...patch };
    onChange(next);
    if (value.conversationId) {
      await act('conversation.save', { conversation: { id: value.conversationId, name: activeConv?.name || '新对话', mcpToolIds: next.mcpToolIds, knowledgeCollectionIds: next.knowledgeCollectionIds } });
    }
  };

  const createConversation = async () => {
    const name = newConvName.trim() || t('studio.conv.defaultName');
    const res = await act<{ conversation: Conversation }>('conversation.save', {
      conversation: { name, mcpToolIds: value.mcpToolIds, knowledgeCollectionIds: value.knowledgeCollectionIds },
    });
    if (res?.conversation) {
      onChange({ ...value, conversationId: res.conversation.id });
      setNewConvName('');
      toast(t('studio.conv.created', { name: res.conversation.name }), 'success');
    }
  };

  const savePreset = async () => {
    const name = presetName.trim();
    if (!name) {
      toast(t('studio.preset.needName'), 'warn');
      return;
    }
    const ok = await onSavePreset(name);
    if (ok) {
      setPresetName('');
      toast(t('studio.preset.saved', { name }), 'success');
    }
  };

  const deletePreset = async (id: string) => {
    if (!window.confirm(t('studio.preset.deleteConfirm'))) return;
    await act('modelPreset.delete', { id });
    if (value.presetId === id) onChange({ ...value, presetId: '' });
  };

  const thinkingNote = useMemo(() => {
    const map: Record<ThinkingLevel, string> = {
      off: t('thinking.off.hint'),
      low: t('thinking.low.hint'),
      medium: t('thinking.medium.hint'),
      high: t('thinking.high.hint'),
      auto: t('thinking.auto.hint'),
    };
    return map[value.thinking];
  }, [value.thinking, t]);

  return (
    <div className="card card-pad mb12">
      <div className="row between wrap">
        <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
          <span className="label" style={{ margin: 0 }}>
            🧠 {t('thinking.label')}
          </span>
          <select className="input small-select" value={value.thinking} onChange={(e) => onChange({ ...value, thinking: e.target.value as ThinkingLevel })}>
            {THINKING_LEVELS.map((lvl) => (
              <option key={lvl} value={lvl}>
                {t(`thinking.level.${lvl}`)}
              </option>
            ))}
          </select>
          <span className="small muted">{thinkingNote}</span>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          {collections.length > 0 && (
            <select
              className="input small-select"
              value=""
              onChange={(e) => {
                const id = e.target.value;
                if (!id) return;
                const next = value.knowledgeCollectionIds.includes(id)
                  ? value.knowledgeCollectionIds.filter((x) => x !== id)
                  : [...value.knowledgeCollectionIds, id];
                onChange({ ...value, knowledgeCollectionIds: next });
                if (value.conversationId) void setConv({ knowledgeCollectionIds: next });
              }}
            >
              <option value="">📚 {t('studio.kb.bind')} ({value.knowledgeCollectionIds.length})</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {value.knowledgeCollectionIds.includes(c.id) ? '✓ ' : ''}
                  {c.name}
                </option>
              ))}
            </select>
          )}
          <button className="btn small ghost" onClick={() => setOpen((v) => !v)}>
            ⚙️ {t('studio.runOptions')}
          </button>
        </div>
      </div>

      {value.knowledgeCollectionIds.length > 0 && (
        <div className="row wrap mt8" style={{ gap: 5 }}>
          {value.knowledgeCollectionIds.map((id) => {
            const c = collections.find((x) => x.id === id);
            return (
              <span key={id} className="chip">
                📚 {c?.name || id}
                <button
                  className="chip-x"
                  onClick={() => {
                    const next = value.knowledgeCollectionIds.filter((x) => x !== id);
                    onChange({ ...value, knowledgeCollectionIds: next });
                    if (value.conversationId) void setConv({ knowledgeCollectionIds: next });
                  }}
                >
                  ✕
                </button>
              </span>
            );
          })}
        </div>
      )}

      {open && (
        <div className="mt12">
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('studio.conv.label')}</span>
              <div className="row" style={{ gap: 6 }}>
                <select
                  className="input small-select grow"
                  value={value.conversationId}
                  onChange={(e) => {
                    const conv = conversations.find((c) => c.id === e.target.value);
                    onChange({
                      ...value,
                      conversationId: e.target.value,
                      mcpToolIds: conv?.mcpToolIds || [],
                      knowledgeCollectionIds: conv?.knowledgeCollectionIds || [],
                    });
                  }}
                >
                  <option value="">{t('studio.conv.none')}</option>
                  {conversations.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} · {formatTime(c.updatedAt)}
                    </option>
                  ))}
                </select>
                <button className="btn small" onClick={() => void createConversation()} title={t('studio.conv.create')}>
                  ＋
                </button>
              </div>
              <div className="row mt8" style={{ gap: 6 }}>
                <input className="input grow" value={newConvName} onChange={(e) => setNewConvName(e.target.value)} placeholder={t('studio.conv.namePlaceholder')} />
                <button className="btn small primary" onClick={() => void createConversation()}>
                  {t('studio.conv.create')}
                </button>
              </div>
            </div>
            <div className="field">
              <span className="label">{t('studio.preset.label')}</span>
              <div className="row" style={{ gap: 6 }}>
                <select
                  className="input small-select grow"
                  value={value.presetId}
                  onChange={(e) => {
                    const preset = presets.find((p) => p.id === e.target.value);
                    onChange({ ...value, presetId: e.target.value });
                    if (preset) onApplyPreset(preset);
                  }}
                >
                  <option value="">{t('studio.preset.none')}</option>
                  {presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.mode} · {p.targets.length}
                    </option>
                  ))}
                </select>
                {value.presetId && (
                  <button className="btn small ghost danger" onClick={() => void deletePreset(value.presetId)}>
                    🗑
                  </button>
                )}
              </div>
              <div className="row mt8" style={{ gap: 6 }}>
                <input className="input grow" value={presetName} onChange={(e) => setPresetName(e.target.value)} placeholder={t('studio.preset.namePlaceholder')} />
                <button className="btn small" onClick={() => void savePreset()} title={t('studio.preset.saveHint')} disabled={!presetName.trim()}>
                  💾 {t('studio.preset.save')}
                </button>
              </div>
            </div>
          </div>

          <div className="field mt12">
            <span className="label">{t('studio.mcp.tools')}</span>
            <div className="hint mb8">{t('studio.mcp.toolsHint')}</div>
            <div className="row wrap" style={{ gap: 6 }}>
              {toolList.map((tool) => {
                const on = value.mcpToolIds.includes(tool.id);
                return (
                  <button
                    key={tool.id}
                    className={`chip-btn ${on ? 'on' : ''}`}
                    onClick={() => {
                      const next = on ? value.mcpToolIds.filter((x) => x !== tool.id) : [...value.mcpToolIds, tool.id];
                      onChange({ ...value, mcpToolIds: next });
                      if (value.conversationId) void setConv({ mcpToolIds: next });
                    }}
                    title={tool.id}
                  >
                    {on ? '✓' : '○'} {tool.label}
                  </button>
                );
              })}
            </div>
            {!value.conversationId && <div className="hint mt8">{t('studio.mcp.needConversation')}</div>}
          </div>

          <div className="field mt12">
            <div className="row between wrap">
              <span className="label">{t('thinking.extra.label')}</span>
              <button className="btn small ghost" onClick={() => setShowJson((v) => !v)}>
                {showJson ? t('common.close') : t('common.open')}
              </button>
            </div>
            {showJson && (
              <>
                <textarea
                  className="input mono"
                  rows={3}
                  value={value.thinkingExtraJson}
                  onChange={(e) => onChange({ ...value, thinkingExtraJson: e.target.value })}
                  placeholder='{"reasoning_effort":"low"}'
                />
                <div className="hint mt8">{t('thinking.extra.hint')}</div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
