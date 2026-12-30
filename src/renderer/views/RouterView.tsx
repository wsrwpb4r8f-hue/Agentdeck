import React, { useEffect, useMemo, useState } from 'react';
import type { AccountForecastView, TopologyView, ViewProps } from '../app-types';
import type { RankingRow } from './RouterTypes';
import { PLATFORM_PRESETS } from '../../core/presets';
import { evaluateQuota } from '../../core/quota';
import { platformColor, platformLabel, formatTime } from '../lib/format';
import { QuotaBar } from '../components/ui';

const STRATEGY_KEYS: Record<string, string> = {
  remaining_desc: 'settings.auto.strategy.remaining',
  soonest_reset: 'settings.auto.strategy.soonest',
  round_robin: 'settings.auto.strategy.rr',
};

export function RouterView(props: ViewProps) {
  const { state, t, lang, act, toast, dispatchRaw, refresh } = props;
  const [platformId, setPlatformId] = useState('');
  const [ranking, setRanking] = useState<RankingRow[]>([]);
  const [busy, setBusy] = useState('');
  const [logSource, setLogSource] = useState('');

  const platforms = useMemo(() => {
    const ids = Array.from(new Set(state.accounts.map((a) => a.platformId)));
    return PLATFORM_PRESETS.filter((p) => ids.includes(p.id)).concat(
      ids.filter((id) => !PLATFORM_PRESETS.some((p) => p.id === id)).map((id) => ({ id, name: id, nameEn: id, color: '#64748b' }) as never),
    );
  }, [state.accounts]);

  const effectivePlatform = platformId || platforms[0]?.id || '';

  const loadRanking = async (pid: string) => {
    if (!pid) {
      setRanking([]);
      return;
    }
    try {
      const res = await dispatchRaw<{ ranked: RankingRow[] }>('quota.rank', { platformId: pid });
      setRanking(res.ranked || []);
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    }
  };

  useEffect(() => {
    void loadRanking(effectivePlatform);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectivePlatform, state.accounts.length, state.settings.autoSwitch.strategy]);

  const pickNow = async () => {
    if (!effectivePlatform) return;
    setBusy('pick');
    try {
      const res = await act<{ ok: boolean; selectedAccountName: string | null; failoverReason: string | null; sticky: boolean }>('quota.pick', {
        platformId: effectivePlatform,
        sessionId: 'preview',
      });
      if (res) {
        toast(
          res.selectedAccountName
            ? t('router.picked', { name: res.selectedAccountName, reason: res.failoverReason || (res.sticky ? t('router.sticky') : t('router.byStrategy')) })
            : t('quota.noUsable'),
          res.ok ? 'success' : 'warn',
        );
      }
      await loadRanking(effectivePlatform);
    } finally {
      setBusy('');
    }
  };

  const topology: TopologyView | undefined = props.routingTopology;
  const forecasts: AccountForecastView[] = props.accountForecasts || [];
  const log = (state.routingLog || []).filter((e) => !logSource || e.source === logSource);

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">🛰️ {t('router.title')}</h1>
          <div className="page-sub">{t('router.sub')}</div>
        </div>
        <div className="page-actions">
          <button className="btn small" onClick={() => void refresh()}>
            🔄 {t('common.refresh')}
          </button>
          <button
            className="btn small ghost danger"
            onClick={() => {
              if (!window.confirm(t('router.clearLogConfirm'))) return;
              void act('routing.clearLog', {}).then(() => toast(t('common.saved'), 'success'));
            }}
          >
            🧹 {t('router.clearLog')}
          </button>
        </div>
      </div>

      <div className="card card-pad mb12">
        <div className="row between wrap mb8">
          <div>
            <div className="card-title" style={{ marginBottom: 4 }}>🗺️ {t('router.map.title')}</div>
            <div className="hint">{t('router.map.hint', { n: topology?.total ?? 0, fail: topology?.failovers ?? 0, err: topology?.failed ?? 0 })}</div>
          </div>
          {state.settings.autoSwitch.sessionAffinity !== false && (
            <span className="badge accent">🧷 {t('router.affinityOn', { min: state.settings.autoSwitch.affinityTtlMinutes ?? 120 })}</span>
          )}
        </div>
        {!topology || topology.nodes.length === 0 ? (
          <div className="hint">{t('router.map.empty')}</div>
        ) : (
          <div className="topo">
            {topology.nodes.map((n) => (
              <div key={n.id} className={`topo-node topo-${n.kind}`} title={`${n.label} · ${n.count}`}>
                <div className="topo-label">
                  {n.kind === 'client' ? '🧑‍💻' : n.kind === 'provider' ? '🔌' : n.kind === 'account' ? '🌐' : '🖥️'} {n.label}
                </div>
                <div className="topo-meta small muted">
                  {n.count} 次 · {n.ok} ✓ {n.failed ? `· ${n.failed} ✗` : ''} {n.failovers ? `· 🔁 ${n.failovers}` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
        {topology && topology.edges.length > 0 && (
          <div className="table-wrap mt12">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('router.map.from')}</th>
                  <th>{t('router.map.to')}</th>
                  <th>{t('router.map.count')}</th>
                  <th>{t('router.map.failover')}</th>
                  <th>{t('router.map.failed')}</th>
                </tr>
              </thead>
              <tbody>
                {topology.edges.slice(0, 12).map((e) => (
                  <tr key={`${e.from}-${e.to}`}>
                    <td className="mono small">{e.from.replace(/^(client|provider|account):/, '')}</td>
                    <td className="mono small">{e.to.replace(/^(client|provider|account):/, '')}</td>
                    <td>{e.count}</td>
                    <td>{e.failovers || '—'}</td>
                    <td>{e.failed || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card card-pad mb12">
        <div className="row between wrap mb8">
          <div>
            <div className="card-title" style={{ marginBottom: 4 }}>⚖️ {t('router.rank.title')}</div>
            <div className="hint">{t('router.rank.hint')}</div>
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            <select className="input small-select" value={effectivePlatform} onChange={(e) => setPlatformId(e.target.value)}>
              {platforms.length === 0 && <option value="">{t('common.noData')}</option>}
              {platforms.map((p) => (
                <option key={p.id} value={p.id}>
                  {lang === 'en' ? (p as { nameEn?: string }).nameEn || p.name : p.name}
                </option>
              ))}
            </select>
            <span className="badge muted">{t(STRATEGY_KEYS[state.settings.autoSwitch.strategy] || 'settings.auto.strategy.remaining')}</span>
            <button className="btn small primary" disabled={!effectivePlatform || busy === 'pick'} onClick={() => void pickNow()}>
              ⚡ {t('router.pick')}
            </button>
          </div>
        </div>
        {ranking.length === 0 ? (
          <div className="hint">{t('router.rank.empty')}</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t('router.rank.account')}</th>
                  <th>{t('router.rank.state')}</th>
                  <th>{t('router.rank.remaining')}</th>
                  <th>{t('router.rank.soonestReset')}</th>
                </tr>
              </thead>
              <tbody>
                {ranking.map((r) => (
                  <tr key={r.accountId} className={r.usable ? '' : 'muted'}>
                    <td>{r.rank}</td>
                    <td>
                      <span className="dot" style={{ background: platformColor(r.platformId), display: 'inline-block', width: 8, height: 8, borderRadius: 4, marginRight: 6 }} />
                      {r.name}
                    </td>
                    <td>{t(`quota.state.${r.quota.state}`)}</td>
                    <td style={{ minWidth: 140 }}>
                      <QuotaBar percent={r.quota.percent} state={r.quota.state} />
                      <span className="small muted">
                        {r.quota.remaining ?? '—'} / {r.quota.total ?? '—'} {r.quota.unit}
                        {r.windows.length > 0 && ` · ${r.windows.length} 窗口`}
                      </span>
                    </td>
                    <td className="small">{r.soonestResetMs !== null ? formatDuration(r.soonestResetMs) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {ranking.some((r) => r.windows.length > 0) && (
          <div className="mt12">
            <div className="label">{t('router.windows.title')}</div>
            <div className="row wrap" style={{ gap: 8 }}>
              {ranking
                .filter((r) => r.windows.length > 0)
                .map((r) => (
                  <div key={r.accountId} className="chip" title={r.name}>
                    <b>{r.name}</b>
                    {r.windows.map((w) => (
                      <span key={w.kind} className="ml8">
                        {w.kind === '5h' ? '5h' : w.kind === 'day' ? t('router.windows.day') : t('router.windows.week')} {w.percent ?? '—'}%
                      </span>
                    ))}
                  </div>
                ))}
            </div>
          </div>
        )}
      </div>

      <div className="card card-pad mb12">
        <div className="card-title" style={{ marginBottom: 4 }}>🔮 {t('router.forecast.title')}</div>
        <div className="hint mb8">{t('router.forecast.hint')}</div>
        {forecasts.length === 0 ? (
          <div className="hint">{t('common.noData')}</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('router.rank.account')}</th>
                  <th>{t('router.forecast.remaining')}</th>
                  <th>{t('router.forecast.rate')}</th>
                  <th>{t('router.forecast.eta')}</th>
                  <th>{t('router.forecast.note')}</th>
                </tr>
              </thead>
              <tbody>
                {forecasts.map((f) => (
                  <tr key={f.accountId}>
                    <td>{f.name}</td>
                    <td>
                      {f.total.remaining ?? '—'}
                      {f.total.unit ? ` ${f.total.unit}` : ''}
                    </td>
                    <td>{f.total.ratePerHour !== null ? `${f.total.ratePerHour}/h` : '—'}</td>
                    <td className="small">{f.total.sufficient && f.total.etaAt ? formatTime(f.total.etaAt) : '—'}</td>
                    <td className="small muted" style={{ maxWidth: 380 }}>
                      {f.total.sufficient ? f.total.message : `⚠️ ${f.total.message}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card card-pad">
        <div className="row between wrap mb8">
          <div>
            <div className="card-title" style={{ marginBottom: 4 }}>🧾 {t('router.log.title')}</div>
            <div className="hint">{t('router.log.hint')}</div>
          </div>
          <select className="input small-select" value={logSource} onChange={(e) => setLogSource(e.target.value)}>
            <option value="">{t('common.all')}</option>
            {['chat', 'mcp', 'gateway', 'schedule', 'image', 'video'].map((s) => (
              <option key={s} value={s}>
                {t(`router.source.${s}`)}
              </option>
            ))}
          </select>
        </div>
        {log.length === 0 ? (
          <div className="hint">{t('router.log.empty')}</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{t('router.log.time')}</th>
                  <th>{t('router.log.source')}</th>
                  <th>{t('router.log.target')}</th>
                  <th>{t('router.log.strategy')}</th>
                  <th>{t('router.log.ms')}</th>
                  <th>{t('router.log.result')}</th>
                </tr>
              </thead>
              <tbody>
                {log.slice(0, 40).map((e) => (
                  <tr key={e.id}>
                    <td className="small mono">{formatTime(e.ts)}</td>
                    <td className="small">{t(`router.source.${e.source}`)}</td>
                    <td className="small">
                      {e.selectedProviderName || e.selectedAccountName || (e.via === 'local-studio' ? '本机工作台' : '—')}
                      {e.selectedModel ? <span className="muted"> · {e.selectedModel}</span> : null}
                      {e.sticky ? <span className="badge accent" style={{ marginLeft: 6 }}>🧷</span> : null}
                    </td>
                    <td className="small">{t(STRATEGY_KEYS[e.strategy] || 'settings.auto.strategy.remaining')}</td>
                    <td className="small">{e.ms}ms</td>
                    <td className="small">
                      {e.ok ? '✅' : '❌'}
                      {e.failoverOccurred ? (
                        <span className="badge warn" style={{ marginLeft: 6 }} title={e.failoverReason || ''}>
                          🔁 {t('router.log.failover')}
                        </span>
                      ) : null}
                      {e.error ? <div className="muted" style={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{e.error}</div> : null}
                      {e.failoverReason && !e.error ? <div className="muted" style={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{e.failoverReason}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="hint mt12">ⓘ {t('router.footer', { n: state.sessionAffinity?.length ?? 0 })}</div>
    </div>
  );
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms <= 0) return '已到重置时间';
  const totalMin = Math.floor(ms / 60000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d}天${h}小时`;
  if (h > 0) return `${h}小时${m}分`;
  return `${m}分钟`;
}

export function evaluateAccountNow(account: Parameters<typeof evaluateQuota>[0], warn: number) {
  return evaluateQuota(account, warn, new Date());
}

export function platformTitle(platformId: string, lang: 'zh' | 'en'): string {
  return platformLabel(platformId, undefined, lang);
}
