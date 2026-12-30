import React, { useMemo, useState } from 'react';
import type { ScheduledTask } from '../../core/types';
import type { ViewProps } from '../app-types';
import { formatTime } from '../lib/format';

interface Draft {
  id?: string;
  name: string;
  prompt: string;
  input: string;
  systemPrompt: string;
  providerIds: string[];
  providerGroup: string;
  mode: 'broadcast' | 'discussion';
  hostProviderId: string;
  ruleType: 'interval' | 'daily';
  minutes: string;
  time: string;
  enabled: boolean;
}

function emptyDraft(): Draft {
  return {
    name: '',
    prompt: '',
    input: '',
    systemPrompt: '',
    providerIds: [],
    providerGroup: '',
    mode: 'broadcast',
    hostProviderId: '',
    ruleType: 'daily',
    minutes: '60',
    time: '09:00',
    enabled: true,
  };
}

export function SchedulerView(props: ViewProps) {
  const { state, t, lang, act, toast } = props;
  const tasks = state.schedules;
  const runs = state.scheduleRuns || [];
  const providers = state.providers;
  const groups = useMemo(() => Array.from(new Set(providers.map((p) => p.group || '').filter(Boolean))), [providers]);

  const [draft, setDraft] = useState<Draft | null>(null);
  const [showHistory, setShowHistory] = useState(true);
  const [busyId, setBusyId] = useState<string>('');

  const startNew = () => setDraft(emptyDraft());
  const startEdit = (task: ScheduledTask) =>
    setDraft({
      id: task.id,
      name: task.name,
      prompt: task.prompt,
      input: task.input || '',
      systemPrompt: task.systemPrompt || '',
      providerIds: [...task.providerIds],
      providerGroup: task.providerGroup || '',
      mode: task.mode,
      hostProviderId: task.hostProviderId || '',
      ruleType: task.rule.type,
      minutes: task.rule.type === 'interval' ? String(task.rule.minutes) : '60',
      time: task.rule.type === 'daily' ? task.rule.time : '09:00',
      enabled: task.enabled,
    });

  const save = async () => {
    if (!draft) return;
    if (!draft.prompt.trim()) {
      toast(t('schedules.needPrompt'), 'warn');
      return;
    }
    const rule = draft.ruleType === 'interval' ? { type: 'interval', minutes: Number(draft.minutes) } : { type: 'daily', time: draft.time };
    const res = await act('schedule.save', {
      task: {
        ...(draft.id ? { id: draft.id } : {}),
        name: draft.name.trim() || t('schedules.defaultName'),
        prompt: draft.prompt,
        input: draft.input,
        systemPrompt: draft.systemPrompt,
        providerIds: draft.providerIds,
        providerGroup: draft.providerGroup,
        mode: draft.mode,
        hostProviderId: draft.hostProviderId || undefined,
        rule,
        enabled: draft.enabled,
      },
    });
    if (res) {
      toast(t('common.saved'), 'success');
      setDraft(null);
    }
  };

  const toggle = async (task: ScheduledTask) => {
    await act('schedule.toggle', { id: task.id, enabled: !task.enabled });
  };

  const remove = async (task: ScheduledTask) => {
    if (!window.confirm(t('schedules.deleteConfirm', { name: task.name }))) return;
    await act('schedule.delete', { id: task.id });
  };

  const runNow = async (task: ScheduledTask) => {
    setBusyId(task.id);
    try {
      const res = await act<{ ok: boolean; run: { ok: boolean; summary: string; error?: string; noteId?: string } }>('schedule.runNow', { id: task.id });
      if (res?.run) {
        toast(res.run.ok ? t('schedules.runOk', { summary: res.run.summary }) : t('schedules.runFail', { error: res.run.error || res.run.summary }), res.run.ok ? 'success' : 'error');
      }
    } finally {
      setBusyId('');
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">⏰ {t('schedules.title')}</h1>
          <div className="page-sub">{t('schedules.sub')}</div>
        </div>
        <div className="page-actions">
          <button className="btn primary" onClick={startNew}>＋ {t('schedules.add')}</button>
        </div>
      </div>

      {draft && (
        <div className="card card-pad mb12">
          <div className="card-title">{draft.id ? t('schedules.editTitle') : t('schedules.newTitle')}</div>
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('schedules.name')}</span>
              <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={t('schedules.namePlaceholder')} />
            </div>
            <div className="field">
              <span className="label">{t('schedules.mode')}</span>
              <select className="input small-select" value={draft.mode} onChange={(e) => setDraft({ ...draft, mode: e.target.value as 'broadcast' | 'discussion' })}>
                <option value="broadcast">{t('studio.mode.broadcast.name')}</option>
                <option value="discussion">{t('studio.mode.discussion.name')}</option>
              </select>
            </div>
          </div>
          <div className="field">
            <span className="label">{t('schedules.prompt')}</span>
            <textarea className="input" rows={3} value={draft.prompt} onChange={(e) => setDraft({ ...draft, prompt: e.target.value })} placeholder={t('schedules.promptPlaceholder')} />
            <span className="hint">{t('schedules.promptHint')}</span>
          </div>
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('schedules.input')}</span>
              <textarea className="input" rows={2} value={draft.input} onChange={(e) => setDraft({ ...draft, input: e.target.value })} placeholder={t('schedules.inputPlaceholder')} />
            </div>
            <div className="field">
              <span className="label">{t('studio.prompt.system')}</span>
              <textarea className="input" rows={2} value={draft.systemPrompt} onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })} />
            </div>
          </div>
          <div className="field">
            <span className="label">{t('schedules.providers')}</span>
            <div className="participants">
              {providers.length === 0 && <span className="hint">{t('studio.participants.empty')}</span>}
              {providers.map((p) => {
                const idx = draft.providerIds.indexOf(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`pchip ${idx >= 0 ? 'selected' : ''}`}
                    onClick={() => setDraft({ ...draft, providerIds: idx >= 0 ? draft.providerIds.filter((x) => x !== p.id) : [...draft.providerIds, p.id] })}
                  >
                    <span className="dot" style={{ background: p.color || '#64748b' }} />
                    {p.name} <span className="muted small">{p.model || '—'}</span>
                    {idx >= 0 && <span className="order">{idx + 1}</span>}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('schedules.group')}</span>
              <select className="input small-select" value={draft.providerGroup} onChange={(e) => setDraft({ ...draft, providerGroup: e.target.value })}>
                <option value="">{t('common.noneSet')}</option>
                {groups.map((g) => (
                  <option key={g} value={g}>{g}</option>
                ))}
              </select>
              <span className="hint">{t('schedules.groupHint')}</span>
            </div>
            {draft.mode === 'discussion' && (
              <div className="field">
                <span className="label">{t('schedules.host')}</span>
                <select className="input small-select" value={draft.hostProviderId} onChange={(e) => setDraft({ ...draft, hostProviderId: e.target.value })}>
                  <option value="">{t('common.noneSet')}</option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>{p.name} · {p.model}</option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="grid-4">
            <div className="field">
              <span className="label">{t('schedules.rule')}</span>
              <select className="input small-select" value={draft.ruleType} onChange={(e) => setDraft({ ...draft, ruleType: e.target.value as 'interval' | 'daily' })}>
                <option value="daily">{t('schedules.rule.daily')}</option>
                <option value="interval">{t('schedules.rule.interval')}</option>
              </select>
            </div>
            {draft.ruleType === 'daily' ? (
              <div className="field">
                <span className="label">{t('schedules.time')}</span>
                <input className="input" type="time" value={draft.time} onChange={(e) => setDraft({ ...draft, time: e.target.value })} />
              </div>
            ) : (
              <div className="field">
                <span className="label">{t('schedules.minutes')}</span>
                <input className="input" type="number" min={1} max={10080} value={draft.minutes} onChange={(e) => setDraft({ ...draft, minutes: e.target.value })} />
              </div>
            )}
            <label className="checkbox" style={{ alignSelf: 'end', marginBottom: 8 }}>
              <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
              {t('schedules.enabled')}
            </label>
          </div>
          <div className="row mt8">
            <button className="btn primary" onClick={() => void save()}>💾 {t('common.save')}</button>
            <button className="btn" onClick={() => setDraft(null)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}

      {tasks.length === 0 ? (
        <div className="empty">
          <div className="empty-emoji">⏰</div>
          <h3>{t('schedules.emptyTitle')}</h3>
          <p>{t('schedules.emptyDesc')}</p>
          <button className="btn primary" onClick={startNew}>＋ {t('schedules.add')}</button>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {tasks.map((task) => (
            <div key={task.id} className="card card-pad">
              <div className="row between wrap">
                <div>
                  <div className="card-title" style={{ marginBottom: 4 }}>
                    {task.enabled ? '▶️' : '⏸'} {task.name}{' '}
                    <span className={`badge ${task.enabled ? 'ok' : 'muted'}`}>{task.enabled ? t('schedules.enabled') : t('schedules.paused')}</span>{' '}
                    <span className="badge muted">{task.mode === 'discussion' ? t('studio.mode.discussion.name') : t('studio.mode.broadcast.name')}</span>
                  </div>
                  <div className="hint">
                    {task.rule.type === 'daily'
                      ? t('schedules.desc.daily', { time: task.rule.time })
                      : t('schedules.desc.interval', { minutes: task.rule.minutes })}
                    {' · '}
                    {t('schedules.next', { time: task.nextRunAt ? formatTime(task.nextRunAt) : '—' })}
                    {' · '}
                    {t('schedules.last', { time: task.lastRunAt ? formatTime(task.lastRunAt) : '—' })}
                  </div>
                  <div className="hint">
                    {t('schedules.targets', { n: task.providerIds.length })}
                    {task.providerGroup ? ` · ${t('schedules.group')}: ${task.providerGroup}` : ''}
                  </div>
                  <div className="small muted mt8" style={{ whiteSpace: 'pre-wrap', maxWidth: 760 }}>{task.prompt.length > 220 ? task.prompt.slice(0, 220) + '…' : task.prompt}</div>
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button className="btn small primary" disabled={busyId === task.id} onClick={() => void runNow(task)}>
                    ▶ {busyId === task.id ? t('studio.prompt.running') : t('schedules.runNow')}
                  </button>
                  <button className="btn small" onClick={() => void toggle(task)}>
                    {task.enabled ? `⏸ ${t('schedules.pause')}` : `▶ ${t('schedules.resume')}`}
                  </button>
                  <button className="btn small" onClick={() => startEdit(task)}>✏️ {t('common.edit')}</button>
                  <button className="btn small ghost danger" onClick={() => void remove(task)}>🗑</button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card card-pad mt12">
        <div className="row between wrap mb8">
          <div className="card-title" style={{ marginBottom: 0 }}>📜 {t('schedules.history.title')} ({runs.length})</div>
          <div className="row">
            <button className="btn small ghost" onClick={() => setShowHistory((v) => !v)}>{showHistory ? t('schedules.history.hide') : t('schedules.history.show')}</button>
            {runs.length > 0 && (
              <button className="btn small ghost danger" onClick={() => void act('schedule.clearHistory', {})}>{t('image.tasks.clear')}</button>
            )}
          </div>
        </div>
        {showHistory && (runs.length === 0 ? (
          <div className="hint">{t('schedules.history.empty')}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {runs.slice(0, 30).map((run) => (
              <div key={run.id} className="card card-pad" style={{ background: 'var(--panel-2)' }}>
                <div className="row between wrap">
                  <span className="small">
                    <span className={`badge ${run.ok ? 'ok' : 'danger'}`}>{run.ok ? t('usage.recent.ok') : t('studio.card.error')}</span>{' '}
                    <b>{run.taskName}</b> · {formatTime(run.startedAt)} · {lang === 'en' ? run.summary : run.summary}
                    {run.noteId ? ` · ${t('schedules.history.savedNote')}` : ''}
                  </span>
                  <span className="hint">{Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt))}ms</span>
                </div>
                {run.error && <div className="small mt8" style={{ color: 'var(--danger)' }}>⚠️ {run.error}</div>}
                {(run.results || []).map((r, i) => (
                  <div key={i} className="small mt8">
                    <b>{r.providerName}{r.model ? ` · ${r.model}` : ''}</b>{' '}
                    {r.error ? <span style={{ color: 'var(--danger)' }}>✗ {r.error}</span> : <span className="muted">{(r.text || '').slice(0, 160)}{(r.text || '').length > 160 ? '…' : ''}</span>}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="hint mt8">ⓘ {t('schedules.honesty')}</div>
    </div>
  );
}
