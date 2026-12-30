import React from 'react';
import { PLATFORM_PRESETS, STRATEGY_LABELS } from '../../core/presets';
import type { Account, AutoSwitchStrategy, PlatformQuotaSummary, QuotaAccountView } from '../../core/types';
import type { SwitchResult } from '../../core/host';
import type { ViewProps } from '../app-types';
import { EmptyState, QuotaBar, Toggle } from '../components/ui';
import { capCountdown, clockTime, formatNumber, platformColor, platformLabel, stateBadge, switchMessage } from '../lib/format';

interface OverviewProps extends ViewProps {
  onAddAccount: (presetId?: string) => void;
  onOpenQuota: (accountId: string) => void;
  onOpenWeb: (accountId: string) => void;
  onActivate: () => void;
  onRefreshQuota: (accountId?: string) => void;
  onEditAccount: (acc: Account) => void;
}

export function OverviewView(props: OverviewProps) {
  const { state, quotaSummary, t, lang, act, toast } = props;
  const settings = state.settings;

  const totalAccounts = state.accounts.length;
  const usableAccounts = quotaSummary.reduce((s, p) => s + p.usableCount, 0);
  const alertCount = quotaSummary.reduce((s, p) => s + p.lowCount + p.emptyCount, 0);
  const dueCount = quotaSummary.reduce((s, p) => s + p.dueCount, 0);
  const platformCount = quotaSummary.length;

  const updateAuto = async (patch: Record<string, unknown>) => {
    await act('settings.update', { patch: { autoSwitch: patch } });
  };

  const doAutoSwitch = async (summary: PlatformQuotaSummary, fromId: string | null, manual: boolean, reason: string) => {
    const res = await act<SwitchResult>('account.autoSwitch', { platformId: summary.platformId, fromId: fromId || undefined, manual, reason });
    if (!res) return;
    toast(switchMessage(res, lang, t), res.ok ? 'success' : 'warn');
    if (res.to) props.onOpenWeb(res.to.id);
  };

  const markExhausted = async (acc: QuotaAccountView) => {
    const reason = lang === 'en' ? 'quota exhausted' : '额度已用完';
    const res = await act<{ ok: boolean; account: Account; switch: SwitchResult }>('account.markExhausted', { id: acc.accountId, reason });
    if (!res) return;
    toast(switchMessage({ ...res.switch, reason }, lang, t), res.switch.ok ? 'success' : 'warn');
    if (res.switch.to) props.onOpenWeb(res.switch.to.id);
  };

  const setPriority = async (acc: QuotaAccountView) => {
    await act('account.setPriority', { id: acc.accountId });
    toast(t('common.saved'), 'success');
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">📊 {t('overview.title')}</h1>
          <div className="page-sub">{t('overview.sub')}</div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => props.onRefreshQuota()} title={t('quota.refreshAllHint')}>
            🔄 {t('quota.refreshAll')}
          </button>
          <button className="btn" onClick={props.onActivate}>
            ⚡ {t('quota.smartPick')}
          </button>
          <button className="btn primary" onClick={() => props.onAddAccount()}>
            ＋ {t('accounts.add')}
          </button>
        </div>
      </div>

      {totalAccounts === 0 ? (
        <>
          <EmptyState
            emoji="🎛️"
            title={t('overview.empty.title')}
            desc={
              <>
                {t('overview.empty.desc')}
                <br />
                <br />
                <span>{t('overview.empty.step1')}</span>
                <br />
                <span>{t('overview.empty.step2')}</span>
                <br />
                <span>{t('overview.empty.step3')}</span>
              </>
            }
          >
            <div className="quick-presets">
              {PLATFORM_PRESETS.slice(0, 8).map((p) => (
                <button key={p.id} className="btn small" onClick={() => props.onAddAccount(p.id)}>
                  <span className="dot" style={{ background: p.color }} /> {lang === 'en' ? p.nameEn : p.name}
                </button>
              ))}
            </div>
            <div className="hint mt12">{t('overview.empty.quickAdd')}</div>
            <p className="hint mt8">{t('overview.empty.noFake')}</p>
          </EmptyState>
        </>
      ) : (
        <>
          <div className="stats">
            <div className="stat">
              <div className="stat-label">{t('overview.stat.accounts')}</div>
              <div className="stat-value">{totalAccounts}</div>
              <div className="stat-hint">{t('overview.stat.platforms')}: {platformCount}</div>
            </div>
            <div className="stat">
              <div className="stat-label">{t('overview.stat.usable')}</div>
              <div className="stat-value" style={{ color: 'var(--ok)' }}>{usableAccounts}</div>
              <div className="stat-hint">/ {totalAccounts}</div>
            </div>
            <div className={`stat ${alertCount > 0 ? 'warn' : ''}`}>
              <div className="stat-label">{t('overview.stat.low')}</div>
              <div className="stat-value">{alertCount}</div>
              <div className="stat-hint">{t('overview.stat.due')}: {dueCount}</div>
            </div>
            <div className="stat">
              <div className="stat-label">{t('overview.stat.api')}</div>
              <div className="stat-value">{state.providers.length} / {state.imageChannels.length}</div>
              <div className="stat-hint">{t('studio.tab.endpoints')} / {t('studio.tab.image')}</div>
            </div>
          </div>

          {alertCount > 0 && (
            <div className="banner warn">
              ⚠️ {t('overview.alert.low', { n: alertCount })}
            </div>
          )}
          {state.settings.lastQuotaRefreshAt && (
            <div className="hint mb8">🕒 {t('quota.lastRefreshAt', { time: clockTime(state.settings.lastQuotaRefreshAt, lang) })}</div>
          )}

          <div className="card card-pad mb12">
            <div className="row between wrap">
              <div>
                <div className="card-title" style={{ marginBottom: 4 }}>
                  🔁 {t('overview.autoSwitch.title')}{' '}
                  {settings.autoSwitch.enabled ? ''.trim() : <span className="badge muted">{t('quota.autoSwitchOff')}</span>}
                </div>
                <div className="hint" style={{ maxWidth: 680 }}>{t('overview.autoSwitch.desc')}</div>
              </div>
              <div className="row wrap">
                <Toggle checked={settings.autoSwitch.enabled} onChange={(v) => void updateAuto({ enabled: v })} label={t('overview.autoSwitch.enabled')} />
                <select
                  className="input small-select"
                  value={settings.autoSwitch.strategy}
                  onChange={(e) => void updateAuto({ strategy: e.target.value })}
                  title={t('overview.autoSwitch.strategy')}
                >
                  {(Object.keys(STRATEGY_LABELS) as AutoSwitchStrategy[]).map((s) => (
                    <option key={s} value={s}>
                      {t(`settings.quota.strategy.${s}`)}
                    </option>
                  ))}
                </select>
                <label className="row small muted" style={{ gap: 5 }}>
                  {t('overview.autoSwitch.cooldown')}
                  <input
                    className="input"
                    style={{ width: 68 }}
                    type="number"
                    min={1}
                    max={1440}
                    value={settings.autoSwitch.cooldownMinutes}
                    onChange={(e) => void updateAuto({ cooldownMinutes: Number(e.target.value) || 1 })}
                  />
                </label>
                <label className="row small muted" style={{ gap: 5 }}>
                  {t('overview.autoSwitch.maxRetries')}
                  <input
                    className="input"
                    style={{ width: 60 }}
                    type="number"
                    min={0}
                    max={10}
                    value={settings.autoSwitch.maxRetries}
                    onChange={(e) => void updateAuto({ maxRetries: Number(e.target.value) || 0 })}
                  />
                </label>
              </div>
            </div>
          </div>

          <div className="platform-grid">
            {quotaSummary.map((s) => (
              <PlatformCard
                key={s.platformId}
                summary={s}
                stateAccounts={state.accounts}
                warnPercent={settings.quotaWarnPercent}
                t={t}
                lang={lang}
                onOpenWeb={props.onOpenWeb}
                onOpenQuota={props.onOpenQuota}
                onRefreshQuota={props.onRefreshQuota}
                onEditAccount={props.onEditAccount}
                onSetPriority={(a) => void setPriority(a)}
                onMarkExhausted={(a) => void markExhausted(a)}
                onSmartPick={() => {
                  void doAutoSwitch(s, null, true, lang === 'en' ? 'smart pick' : '智能选号');
                }}
                onNext={() => {
                  const current = s.accounts.find((a) => a.priority)?.accountId || null;
                  void doAutoSwitch(s, current, true, lang === 'en' ? 'manual switch' : '手动切换');
                }}
              />
            ))}
          </div>

          <div className="card card-pad mt12">
            <div className="card-title">📌 {t('quota.adapter.title')}</div>
            <div className="hint">• {t('quota.adapter.manual')}</div>
            <div className="hint mt8">• {t('quota.adapter.reserved')}</div>
            <div className="hint mt8">• {t('quota.adapter.apiBalance')}</div>
          </div>
        </>
      )}
    </div>
  );
}

function PlatformCard(props: {
  summary: PlatformQuotaSummary;
  warnPercent: number;
  stateAccounts: Account[];
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  onOpenWeb: (id: string) => void;
  onOpenQuota: (id: string) => void;
  onRefreshQuota: (id?: string) => void;
  onEditAccount: (acc: Account) => void;
  onSetPriority: (acc: QuotaAccountView) => void;
  onMarkExhausted: (acc: QuotaAccountView) => void;
  onSmartPick: () => void;
  onNext: () => void;
}) {
  const { summary: s, t, lang, stateAccounts } = props;
  const now = Date.now();
  const name = lang === 'en' ? s.platformNameEn : s.platformName;
  const totalText =
    s.totalRemaining !== null && s.totalCapacity !== null
      ? t('quota.totalLine', { remaining: formatNumber(s.totalRemaining), total: formatNumber(s.totalCapacity), unit: s.unit })
      : s.totalRemaining !== null
        ? t('quota.totalRemainOnly', { remaining: formatNumber(s.totalRemaining), unit: s.unit })
        : t('quota.emptyQuota');

  return (
    <div className="platform-card">
      <div className="platform-head">
        <span className="dot" style={{ background: s.color, width: 12, height: 12 }} />
        <div className="grow">
          <div className="pname">{name}</div>
          <div className="pmeta">
            {t('quota.accountsCount', { n: s.accountCount })} · {t('quota.usableCount', { n: s.usableCount })}
            {s.lowCount > 0 && ` · ${t('quota.state.low')} ${s.lowCount}`}
            {s.emptyCount > 0 && ` · ${t('quota.state.empty')} ${s.emptyCount}`}
            {s.dueCount > 0 && ` · ${t('quota.state.due')} ${s.dueCount}`}
          </div>
        </div>
        <button className="btn small primary" onClick={props.onSmartPick} title={t('quota.smartPick')}>
          ⚡ {t('quota.smartPick')}
        </button>
        <button className="btn small" onClick={props.onNext} title={t('quota.nextAvailable')}>
          ⏭
        </button>
      </div>

      <div className="agg">
        <div className="agg-top">
          <div className="agg-num">
            {s.totalRemaining !== null ? formatNumber(s.totalRemaining) : '—'}
            {s.totalCapacity !== null && <small> / {formatNumber(s.totalCapacity)} {s.unit}</small>}
          </div>
          {s.percent !== null && <span className="badge accent">{t('quota.percent', { p: s.percent })}</span>}
        </div>
        <QuotaBar percent={s.percent} state={s.percent === null ? 'unknown' : s.percent <= props.warnPercent ? 'low' : 'ok'} />
        <div className="agg-meta">
          <span>{totalText}</span>
          {s.nextResetMs !== null && (
            <span>
              ⏱ {t('quota.fastestReset', { time: clockTime(s.nextResetAt, lang), countdown: capCountdown(s.nextResetMs, lang) })}
            </span>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        {s.accounts.map((a) => {
          const badge = stateBadge(a.quota, t);
          const msToReset = a.quota.resetAt ? Date.parse(a.quota.resetAt) - now : null;
          const cooling = a.quota.cooldownActive;
          const accFull = stateAccounts.find((x) => x.id === a.accountId);
          return (
            <div key={a.accountId} className={`acc-row ${a.priority ? 'priority' : ''}`}>
              <div className="acc-row-top">
                {a.priority && <span title={t('common.priority')}>⭐</span>}
                <span className="aname">{a.name}</span>
                {a.group && <span className="chip">{a.group}</span>}
                {a.disabled && <span className="badge muted">{t('quota.disabledTag')}</span>}
                {cooling && <span className="badge warn">{t('quota.cooldownActive')}</span>}
                <span className="spacer" />
                <span className={badge.cls}>{badge.text}</span>
              </div>
              <QuotaBar percent={a.quota.percent} state={a.quota.state} />
              <div className="acc-row-meta">
                <span>
                  {a.quota.remaining !== null ? formatNumber(a.quota.remaining) : '—'} / {a.quota.total !== null ? formatNumber(a.quota.total) : '—'} {a.quota.unit}
                </span>
                {a.quota.resetAt && (
                  <span>
                    ⏱ {capCountdown(msToReset, lang)}
                  </span>
                )}
                {a.tags.length > 0 && <span>{a.tags.map((x) => `#${x}`).join(' ')}</span>}
                {accFull?.quotaCheckedAt && <span title={accFull.quotaProbeError || ''}>🕒 {t('quota.checkedAt', { time: clockTime(accFull.quotaCheckedAt, lang) })}</span>}
              </div>
              {accFull?.quotaProbeError && (
                <div className="small" style={{ color: 'var(--danger)', marginTop: 2 }}>⚠️ {t('quota.probeError', { error: accFull.quotaProbeError })}</div>
              )}
              <div className="acc-row-actions">
                <button className="btn small" onClick={() => props.onOpenWeb(a.accountId)}>
                  🌐 {t('quota.openWeb')}
                </button>
                <button className="btn small" onClick={() => props.onRefreshQuota(a.accountId)} title={t('quota.refreshHint')}>
                  🔄 {t('quota.refresh')}
                </button>
                {!a.priority && (
                  <button className="btn small" onClick={() => props.onSetPriority(a)}>
                    ⭐ {t('quota.setPriority')}
                  </button>
                )}
                <button className="btn small" onClick={() => props.onOpenQuota(a.accountId)}>
                  ✏️ {t('quota.updateQuota')}
                </button>
                {accFull && (
                  <button className="btn small ghost" onClick={() => props.onEditAccount(accFull)} title={t('quota.probeConfig')}>
                    ⚙️ {t('quota.probeConfig')}
                  </button>
                )}
                {a.quota.state !== 'empty' && (
                  <button className="btn small danger" onClick={() => props.onMarkExhausted(a)}>
                    🚫 {t('quota.markExhausted')}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
