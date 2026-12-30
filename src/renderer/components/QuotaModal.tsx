import React, { useState } from 'react';
import type { Account, QuotaState } from '../../core/types';
import type { ToastKind } from '../app-types';
import type { Lang, Translator } from '../i18n';
import { fromLocalInput, toLocalInput, formatTime, stateBadge } from '../lib/format';
import { Modal, QuotaBar } from './ui';

interface Props {
  account: Account;
  quota?: QuotaState;
  t: Translator;
  lang: Lang;
  act: <T = any>(type: string, payload?: Record<string, unknown>) => Promise<T | undefined>;
  toast: (text: string, kind?: ToastKind) => void;
  onClose: () => void;
  onMarkExhausted: (id: string) => void;
  onRefreshQuota: (id: string) => void;
}

export function QuotaModal(props: Props) {
  const { account, t, lang, act, toast } = props;
  const [remaining, setRemaining] = useState<string>(account.quotaRemaining !== null ? String(account.quotaRemaining) : '');
  const [total, setTotal] = useState<string>(account.quotaTotal !== null ? String(account.quotaTotal) : '');
  const [unit, setUnit] = useState<string>(account.quotaUnit || '次');
  const [resetAt, setResetAt] = useState<string>(toLocalInput(account.quotaResetAt));
  const [busy, setBusy] = useState(false);

  const quickReset = (hours: number) => setResetAt(toLocalInput(new Date(Date.now() + hours * 3600_000).toISOString()));

  const save = async () => {
    setBusy(true);
    try {
      const res = await act('account.quickQuota', {
        id: account.id,
        remaining: remaining === '' ? null : Number(remaining),
        total: total === '' ? null : Number(total),
        unit: unit.trim() || '次',
        resetAt: fromLocalInput(resetAt),
      });
      if (res) {
        toast(t('quotaModal.saved'), 'success');
        props.onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const badge = props.quota ? stateBadge(props.quota, t) : null;

  return (
    <Modal
      title={t('quotaModal.title', { name: account.name })}
      onClose={props.onClose}
      width={520}
      footer={
        <>
          <button className="btn danger" onClick={() => props.onMarkExhausted(account.id)}>
            🚫 {t('quotaModal.markExhausted')}
          </button>
          <button className="btn" onClick={() => props.onRefreshQuota(account.id)} title={t('quota.refreshHint')}>
            🔄 {t('quota.refresh')}
          </button>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            {t('quotaModal.save')}
          </button>
        </>
      }
    >
      <div className="hint mb12">{t('quotaModal.hint')}</div>
      {(account.quotaCheckedAt || account.quotaProbeError) && (
        <div className="hint mb8">
          🕒 {account.quotaCheckedAt ? formatTime(account.quotaCheckedAt) : '—'}
          {account.quotaProbeError ? <span style={{ color: 'var(--danger)' }}> · ⚠️ {account.quotaProbeError}</span> : null}
        </div>
      )}
      {props.quota && (
        <div className="agg mb12">
          <div className="agg-top">
            <span className="muted small">{t('quotaModal.current')}</span>
            {badge && <span className={badge.cls}>{badge.text}</span>}
          </div>
          <QuotaBar percent={props.quota.percent} state={props.quota.state} />
          <div className="agg-meta">
            <span>
              {props.quota.remaining ?? '—'} / {props.quota.total ?? '—'} {props.quota.unit}
            </span>
            {props.quota.resetAt && <span>⏱ {formatTime(props.quota.resetAt)}</span>}
          </div>
        </div>
      )}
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
          <input className="input" value={unit} onChange={(e) => setUnit(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <span className="label">{t('accountModal.quotaReset')}</span>
        <div className="row wrap">
          <input className="input" style={{ width: 210 }} type="datetime-local" value={resetAt} onChange={(e) => setResetAt(e.target.value)} />
          <button type="button" className="btn small" onClick={() => quickReset(1)}>{t('accountModal.reset1h')}</button>
          <button type="button" className="btn small" onClick={() => quickReset(5)}>{t('accountModal.reset5h')}</button>
          <button type="button" className="btn small" onClick={() => quickReset(24)}>{t('accountModal.reset1d')}</button>
          <button type="button" className="btn small" onClick={() => quickReset(168)}>{t('accountModal.reset7d')}</button>
          <button type="button" className="btn small ghost" onClick={() => setResetAt('')}>{t('accountModal.resetClear')}</button>
        </div>
      </div>
      <div className="hint">{lang === 'en' ? 'Tip: after reset time passes the account becomes "due" and usable again.' : '提示：重置时间到达后账号会变为「待刷新」，自动重新可用。'}</div>
    </Modal>
  );
}
