import React, { useEffect, useMemo, useState } from 'react';
import type { ModelPricing, UsageBucket, UsageTotals } from '../../core/types';
import type { ViewProps } from '../app-types';
import { formatNumber } from '../lib/format';

function fmtCost(cost: number | null, currency: string, lang: string): string {
  if (cost === null || cost === undefined) return lang === 'en' ? 'unavailable' : '不可用';
  const v = cost < 0.01 ? cost.toFixed(6) : cost.toFixed(4);
  return `${currency === 'CNY' ? '¥' : '$'}${v}`;
}

function fmtPct(n: number | null): string {
  return n === null || n === undefined ? '—' : `${n}%`;
}

function pct(part: number, total: number): number {
  if (!total || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((part / total) * 1000) / 10));
}

export function UsageView(props: ViewProps) {
  const { state, usageSummary: sum, t, lang, act, toast } = props;
  const budget = state.settings.budget;

  const [budgetDraft, setBudgetDraft] = useState({
    enabled: budget.enabled,
    currency: budget.currency,
    usdToCnyRate: String(budget.usdToCnyRate),
    dailyLimit: budget.dailyLimit === null ? '' : String(budget.dailyLimit),
    monthlyLimit: budget.monthlyLimit === null ? '' : String(budget.monthlyLimit),
    warnPercent: String(budget.warnPercent),
    desktopNotification: budget.desktopNotification,
  });
  useEffect(() => {
    setBudgetDraft({
      enabled: budget.enabled,
      currency: budget.currency,
      usdToCnyRate: String(budget.usdToCnyRate),
      dailyLimit: budget.dailyLimit === null ? '' : String(budget.dailyLimit),
      monthlyLimit: budget.monthlyLimit === null ? '' : String(budget.monthlyLimit),
      warnPercent: String(budget.warnPercent),
      desktopNotification: budget.desktopNotification,
    });
  }, [budget]);

  const saveBudget = async () => {
    const res = await act('settings.update', {
      patch: {
        budget: {
          enabled: budgetDraft.enabled,
          currency: budgetDraft.currency,
          usdToCnyRate: Number(budgetDraft.usdToCnyRate) || 7.2,
          dailyLimit: budgetDraft.dailyLimit.trim() === '' ? null : Number(budgetDraft.dailyLimit),
          monthlyLimit: budgetDraft.monthlyLimit.trim() === '' ? null : Number(budgetDraft.monthlyLimit),
          warnPercent: Number(budgetDraft.warnPercent) || 80,
          desktopNotification: budgetDraft.desktopNotification,
        },
      },
    });
    if (res) toast(t('common.saved'), 'success');
  };

  // pricing table editing
  const [editing, setEditing] = useState<ModelPricing | null>(null);
  const [newRow, setNewRow] = useState({ model: '', inputPer1M: '', outputPer1M: '', currency: budget.currency });

  const savePricing = async (row: Partial<ModelPricing>) => {
    const res = await act('pricing.save', { pricing: row });
    if (res) {
      toast(t('common.saved'), 'success');
      setEditing(null);
      setNewRow({ model: '', inputPer1M: '', outputPer1M: '', currency: budget.currency });
    }
  };
  const deletePricing = async (id: string) => {
    if (!window.confirm(t('usage.pricing.deleteConfirm'))) return;
    await act('pricing.delete', { id });
  };
  const resetPricing = async () => {
    if (!window.confirm(t('usage.pricing.resetConfirm'))) return;
    await act('pricing.reset', {});
    toast(t('usage.pricing.resetDone'), 'success');
  };
  const clearLedger = async () => {
    if (!window.confirm(t('usage.clearConfirm'))) return;
    await act('usage.clear', {});
    toast(t('usage.cleared'), 'success');
  };

  const dayMax = useMemo(() => Math.max(1, ...sum.byDay.map((b) => b.totals.estimatedCost ?? b.totals.totalTokens)), [sum.byDay]);
  const recentDays = useMemo(() => sum.byDay.slice(-14), [sum.byDay]);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">📈 {t('usage.title')}</h1>
          <div className="page-sub">{t('usage.sub')}</div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => void props.refresh()}>
            🔄 {t('common.refresh')}
          </button>
          <button className="btn danger" onClick={() => void clearLedger()}>
            🗑 {t('usage.clear')}
          </button>
        </div>
      </div>

      {state.usageLedger.length === 0 && <div className="banner info">ℹ️ {t('usage.emptyHint')}</div>}

      <div className="stats">
        <StatCard label={t('usage.stat.calls')} value={String(sum.total.calls)} hint={t('usage.stat.callsHint', { withUsage: sum.total.callsWithUsage, missing: sum.total.callsMissingUsage, failed: sum.total.failedCalls })} />
        <StatCard label={t('usage.stat.tokens')} value={formatNumber(sum.total.totalTokens)} hint={t('usage.stat.tokensHint', { p: formatNumber(sum.total.promptTokens), c: formatNumber(sum.total.completionTokens) })} />
        <StatCard label={t('usage.stat.cost')} value={fmtCost(sum.total.estimatedCost, sum.displayCurrency, lang)} hint={t('usage.stat.costHint', { priced: sum.total.pricedCalls, unpriced: sum.total.unpricedCalls })} />
        <StatCard label={t('usage.stat.today')} value={fmtCost(sum.today.estimatedCost, sum.displayCurrency, lang)} hint={t('usage.stat.month', { cost: fmtCost(sum.month.estimatedCost, sum.displayCurrency, lang), calls: sum.month.calls })} />
      </div>

      {props.budgetAlerts.length > 0 && (
        <div className="mb12">
          {props.budgetAlerts.map((a) => (
            <div key={`${a.period}-${a.level}`} className={`banner ${a.level === 'exceeded' ? 'danger' : 'warn'} mb8`}>
              {a.level === 'exceeded' ? '🚨' : '⚠️'} {t(a.period === 'daily' ? 'usage.alert.daily' : 'usage.alert.monthly', { pct: a.percent, spent: a.spent.toFixed(4), limit: a.limit, currency: a.currency })}
            </div>
          ))}
        </div>
      )}

      <div className="card card-pad mb12">
        <div className="row between wrap mb8">
          <div className="card-title" style={{ marginBottom: 0 }}>📅 {t('usage.chart.title')}</div>
          <span className="hint">{t('usage.chart.hint')}</span>
        </div>
        {recentDays.length === 0 ? (
          <div className="hint">{t('common.noData')}</div>
        ) : (
          <div className="usage-bars">
            {recentDays.map((b) => {
              const val = b.totals.estimatedCost ?? b.totals.totalTokens;
              const h = Math.max(3, Math.round((val / dayMax) * 100));
              return (
                <div key={b.key} className="usage-bar-col" title={`${b.key} · ${fmtCost(b.totals.estimatedCost, sum.displayCurrency, lang)} · Tokens ${b.totals.totalTokens} · ${b.totals.calls} calls`}>
                  <div className={`usage-bar ${b.totals.callsMissingUsage > 0 && b.totals.callsWithUsage === 0 ? 'missing' : ''}`} style={{ height: `${h}%` }} />
                  <div className="usage-bar-label">{b.key.slice(5)}</div>
                </div>
              );
            })}
          </div>
        )}
        <div className="grid-4 mt12">
          <MiniStat label={t('usage.period.today')} totals={sum.today} currency={sum.displayCurrency} lang={lang} t={t} />
          <MiniStat label={t('usage.period.week')} totals={sum.last7Days} currency={sum.displayCurrency} lang={lang} t={t} />
          <MiniStat label={t('usage.period.month')} totals={sum.month} currency={sum.displayCurrency} lang={lang} t={t} />
          <MiniStat label={t('usage.period.total')} totals={sum.total} currency={sum.displayCurrency} lang={lang} t={t} />
        </div>
      </div>

      <div className="grid-2 mb12">
        <BreakdownTable title={t('usage.byModel')} buckets={sum.byModel} currency={sum.displayCurrency} lang={lang} t={t} />
        <BreakdownTable title={t('usage.byEndpoint')} buckets={sum.byEndpoint} currency={sum.displayCurrency} lang={lang} t={t} labelOf={(b) => b.label || b.key} />
        <BreakdownTable title={t('usage.byMode')} buckets={sum.byMode} currency={sum.displayCurrency} lang={lang} t={t} />
        <div className="card card-pad">
          <div className="card-title">💰 {t('usage.budget.title')}</div>
          <div className="hint mb8">{t('usage.budget.hint')}</div>
          <div className="grid-2">
            <label className="checkbox">
              <input type="checkbox" checked={budgetDraft.enabled} onChange={(e) => setBudgetDraft({ ...budgetDraft, enabled: e.target.checked })} />
              {t('usage.budget.enabled')}
            </label>
            <label className="checkbox">
              <input type="checkbox" checked={budgetDraft.desktopNotification} onChange={(e) => setBudgetDraft({ ...budgetDraft, desktopNotification: e.target.checked })} />
              {t('usage.budget.notify')}
            </label>
          </div>
          <div className="grid-2 mt8">
            <div className="field">
              <span className="label">{t('usage.budget.currency')}</span>
              <select className="input small-select" value={budgetDraft.currency} onChange={(e) => setBudgetDraft({ ...budgetDraft, currency: e.target.value as 'USD' | 'CNY' })}>
                <option value="USD">USD ($)</option>
                <option value="CNY">CNY (¥)</option>
              </select>
            </div>
            <div className="field">
              <span className="label">{t('usage.budget.rate')}</span>
              <input className="input" type="number" step="0.01" min="0.01" value={budgetDraft.usdToCnyRate} onChange={(e) => setBudgetDraft({ ...budgetDraft, usdToCnyRate: e.target.value })} />
            </div>
            <div className="field">
              <span className="label">{t('usage.budget.daily')}</span>
              <input className="input" type="number" min="0" step="0.01" value={budgetDraft.dailyLimit} onChange={(e) => setBudgetDraft({ ...budgetDraft, dailyLimit: e.target.value })} placeholder={t('common.noneSet')} />
            </div>
            <div className="field">
              <span className="label">{t('usage.budget.monthly')}</span>
              <input className="input" type="number" min="0" step="0.01" value={budgetDraft.monthlyLimit} onChange={(e) => setBudgetDraft({ ...budgetDraft, monthlyLimit: e.target.value })} placeholder={t('common.noneSet')} />
            </div>
            <div className="field">
              <span className="label">{t('usage.budget.warnPercent')}</span>
              <input className="input" type="number" min="1" max="100" value={budgetDraft.warnPercent} onChange={(e) => setBudgetDraft({ ...budgetDraft, warnPercent: e.target.value })} />
            </div>
          </div>
          <button className="btn primary mt8" onClick={() => void saveBudget()}>
            💾 {t('common.save')}
          </button>
        </div>
      </div>

      <div className="card card-pad mb12">
        <div className="row between wrap mb8">
          <div className="card-title" style={{ marginBottom: 0 }}>🏷️ {t('usage.pricing.title')}</div>
          <button className="btn small ghost" onClick={() => void resetPricing()}>
            ♻️ {t('usage.pricing.reset')}
          </button>
        </div>
        <div className="hint mb8">{t('usage.pricing.hint')}</div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{t('usage.pricing.model')}</th>
                <th>{t('usage.pricing.input')}</th>
                <th>{t('usage.pricing.output')}</th>
                <th>{t('usage.pricing.currency')}</th>
                <th>{t('usage.pricing.note')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {state.pricing.map((row) => {
                const isEdit = editing?.id === row.id;
                return (
                  <tr key={row.id}>
                    {isEdit ? (
                      <>
                        <td><input className="input" value={editing.model} onChange={(e) => setEditing({ ...editing, model: e.target.value })} /></td>
                        <td><input className="input" type="number" step="0.01" min="0" value={editing.inputPer1M} onChange={(e) => setEditing({ ...editing, inputPer1M: Number(e.target.value) })} /></td>
                        <td><input className="input" type="number" step="0.01" min="0" value={editing.outputPer1M} onChange={(e) => setEditing({ ...editing, outputPer1M: Number(e.target.value) })} /></td>
                        <td>
                          <select className="input small-select" value={editing.currency} onChange={(e) => setEditing({ ...editing, currency: e.target.value as 'USD' | 'CNY' })}>
                            <option value="USD">USD</option>
                            <option value="CNY">CNY</option>
                          </select>
                        </td>
                        <td><input className="input" value={editing.note || ''} onChange={(e) => setEditing({ ...editing, note: e.target.value })} /></td>
                        <td>
                          <button className="btn small primary" onClick={() => void savePricing(editing)}>{t('common.save')}</button>{' '}
                          <button className="btn small ghost" onClick={() => setEditing(null)}>{t('common.cancel')}</button>
                        </td>
                      </>
                    ) : (
                      <>
                        <td className="mono">{row.model}</td>
                        <td>{row.inputPer1M}</td>
                        <td>{row.outputPer1M}</td>
                        <td>{row.currency}</td>
                        <td className="small muted">{row.userEdited ? '✓ ' : ''}{row.note || ''}</td>
                        <td>
                          <button className="btn small ghost" onClick={() => setEditing(row)}>✏️</button>{' '}
                          <button className="btn small ghost danger" onClick={() => void deletePricing(row.id)}>🗑</button>
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
              <tr>
                <td><input className="input" placeholder={t('usage.pricing.newModel')} value={newRow.model} onChange={(e) => setNewRow({ ...newRow, model: e.target.value })} /></td>
                <td><input className="input" type="number" step="0.01" min="0" placeholder="0" value={newRow.inputPer1M} onChange={(e) => setNewRow({ ...newRow, inputPer1M: e.target.value })} /></td>
                <td><input className="input" type="number" step="0.01" min="0" placeholder="0" value={newRow.outputPer1M} onChange={(e) => setNewRow({ ...newRow, outputPer1M: e.target.value })} /></td>
                <td>
                  <select className="input small-select" value={newRow.currency} onChange={(e) => setNewRow({ ...newRow, currency: e.target.value as 'USD' | 'CNY' })}>
                    <option value="USD">USD</option>
                    <option value="CNY">CNY</option>
                  </select>
                </td>
                <td />
                <td>
                  <button
                    className="btn small primary"
                    disabled={!newRow.model.trim()}
                    onClick={() => void savePricing({ model: newRow.model, inputPer1M: Number(newRow.inputPer1M) || 0, outputPer1M: Number(newRow.outputPer1M) || 0, currency: newRow.currency })}
                  >
                    ＋ {t('common.add')}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div className="card card-pad">
        <div className="card-title">🧾 {t('usage.recent.title')}</div>
        <div className="hint mb8">{t('usage.recent.hint')}</div>
        {state.usageLedger.length === 0 ? (
          <div className="hint">{t('common.noData')}</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('usage.recent.time')}</th>
                  <th>{t('usage.recent.model')}</th>
                  <th>{t('usage.recent.mode')}</th>
                  <th>Tokens</th>
                  <th>{t('usage.recent.status')}</th>
                </tr>
              </thead>
              <tbody>
                {state.usageLedger.slice(0, 60).map((e) => (
                  <tr key={e.id}>
                    <td className="small muted">{e.ts.slice(0, 19).replace('T', ' ')}</td>
                    <td className="mono small">{e.providerName} · {e.model}</td>
                    <td className="small">{e.mode}{e.stage ? ` / ${e.stage}` : ''}</td>
                    <td className="small">{e.usageAvailable ? `${e.promptTokens ?? '—'} + ${e.completionTokens ?? '—'} = ${e.totalTokens ?? '—'}` : <span className="badge muted">{t('usage.missingUsage')}</span>}</td>
                    <td>{e.ok ? <span className="badge ok">{t('usage.recent.ok')}</span> : <span className="badge danger" title={e.error}>{t('studio.card.error')}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard(props: { label: string; value: string; hint: string }) {
  return (
    <div className="stat">
      <div className="stat-label">{props.label}</div>
      <div className="stat-value">{props.value}</div>
      <div className="stat-hint">{props.hint}</div>
    </div>
  );
}

function MiniStat(props: { label: string; totals: UsageTotals; currency: string; lang: string; t: ViewProps['t'] }) {
  const { totals, t } = props;
  return (
    <div className="card card-pad" style={{ background: 'var(--panel-2)' }}>
      <div className="label">{props.label}</div>
      <div style={{ fontSize: 18, fontWeight: 700, margin: '4px 0' }}>{fmtCost(totals.estimatedCost, props.currency, props.lang)}</div>
      <div className="hint">
        {t('usage.stat.callsShort', { calls: totals.calls, tokens: formatNumber(totals.totalTokens) })} · {t('usage.missingShort', { n: totals.callsMissingUsage })}
      </div>
    </div>
  );
}

function BreakdownTable(props: {
  title: string;
  buckets: UsageBucket[];
  currency: string;
  lang: string;
  t: ViewProps['t'];
  labelOf?: (b: UsageBucket) => string;
}) {
  const { buckets, currency, lang, t } = props;
  const max = Math.max(1, ...buckets.map((b) => b.totals.estimatedCost ?? b.totals.totalTokens));
  return (
    <div className="card card-pad">
      <div className="card-title">{props.title}</div>
      {buckets.length === 0 ? (
        <div className="hint">{t('common.noData')}</div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {buckets.slice(0, 12).map((b) => {
            const val = b.totals.estimatedCost ?? b.totals.totalTokens;
            return (
              <div key={b.key}>
                <div className="row between small">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{props.labelOf ? props.labelOf(b) : b.key}</span>
                  <span className="muted">
                    {fmtCost(b.totals.estimatedCost, currency, lang)} · {formatNumber(b.totals.totalTokens)} tok · {b.totals.calls}
                  </span>
                </div>
                <div className="bar">
                  <div className="bar-fill accent" style={{ width: `${pct(val, max)}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export { fmtPct };
