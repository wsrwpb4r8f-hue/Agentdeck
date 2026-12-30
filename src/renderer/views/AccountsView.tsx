import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PLATFORM_PRESETS } from '../../core/presets';
import type { Account, QuotaState } from '../../core/types';
import type { ViewProps } from '../app-types';
import type { AccountViewState } from '../bridge';
import { EmptyState, QuotaBar } from '../components/ui';
import { MemberAvatar } from '../components/Avatar';
import { applyOrder, buildOrderAfterDrag, reorderIds } from '../lib/reorder';
import {
  buildLaunchInfo,
  capCountdown,
  formatNumber,
  maskProxy,
  platformColor,
  platformLabel,
  stateBadge,
} from '../lib/format';

interface CrowdingItem {
  nodeId: string;
  name: string;
  url: string;
  accountIds: string[];
  accountCount: number;
  crowded: boolean;
}

interface AccountsProps extends ViewProps {
  activeAccountId: string | null;
  viewMode: 'list' | 'web';
  modalOpen: boolean;
  crowding: CrowdingItem[];
  setViewMode: (m: 'list' | 'web') => void;
  openWeb: (id: string) => void;
  openAccountModal: (acc: Account | null, presetId?: string) => void;
  openQuotaModal: (id: string) => void;
  onRefreshQuota: (id: string) => void;
}

interface ProbeInfo {
  ok: boolean;
  ms: number;
  exitIp?: string;
  error?: string;
}

export function AccountsView(props: AccountsProps) {
  const { state, info, t, lang, bridge, act, toast, quotaSummary } = props;
  const [search, setSearch] = useState('');
  const [platformFilter, setPlatformFilter] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [probes, setProbes] = useState<Record<string, ProbeInfo>>({});
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [showNodes, setShowNodes] = useState(false);
  const [subUrl, setSubUrl] = useState('');
  const [subName, setSubName] = useState('');
  const [subText, setSubText] = useState('');
  const [nodeBusy, setNodeBusy] = useState<string>('');

  const crowdingByNode = useMemo(() => {
    const m = new Map<string, CrowdingItem>();
    for (const c of props.crowding || []) m.set(c.nodeId || c.url, c);
    return m;
  }, [props.crowding]);
  const crowdedList = (props.crowding || []).filter((c) => c.crowded);

  const fetchSubscription = async () => {
    if (!/^https?:\/\//i.test(subUrl.trim())) {
      toast(t('accounts.nodes.needUrl'), 'warn');
      return;
    }
    setNodeBusy('fetch');
    try {
      const res = await act<{ ok: boolean; added?: number; parsed?: number; error?: string; skipped?: unknown[] }>('proxy.fetchSubscription', { url: subUrl.trim(), name: subName.trim() || undefined });
      if (res) {
        if (res.ok) toast(t('accounts.nodes.fetched', { added: res.added || 0, parsed: res.parsed || 0 }), 'success');
        else toast(t('accounts.nodes.fetchFail', { error: res.error || 'unknown' }), 'error');
      }
    } finally {
      setNodeBusy('');
    }
  };

  const parseSubscription = async () => {
    if (!subText.trim()) return;
    setNodeBusy('parse');
    try {
      const res = await act<{ ok: boolean; added?: number; parsed?: number; format?: string; duplicates?: number }>('proxy.parseSubscription', { text: subText, name: subName.trim() || undefined });
      if (res?.ok) {
        toast(t('accounts.nodes.parsed', { added: res.added || 0, parsed: res.parsed || 0, format: res.format || 'plain' }), 'success');
        setSubText('');
      }
    } finally {
      setNodeBusy('');
    }
  };

  const probeNode = async (nodeId: string) => {
    setNodeBusy(nodeId);
    try {
      const res = await act<{ ok: boolean; probe?: { ms?: number; exitIp?: string; error?: string }; geo?: { region?: string | null; timezone?: string | null } }>('proxy.probeNode', { id: nodeId });
      if (res) {
        toast(res.ok ? t('accounts.nodes.probeOk', { ms: res.probe?.ms ?? 0, region: res.geo?.region || '—', tz: res.geo?.timezone || '—' }) : t('accounts.proxyFail', { error: res.probe?.error || 'unknown' }), res.ok ? 'success' : 'error');
      }
    } finally {
      setNodeBusy('');
    }
  };

  const deleteNode = async (nodeId: string, name: string) => {
    if (!window.confirm(t('accounts.nodes.deleteConfirm', { name }))) return;
    await act('proxy.deleteNode', { id: nodeId });
    toast(t('common.saved'), 'success');
  };

  const quotaByAccount = useMemo(() => {
    const map = new Map<string, QuotaState>();
    for (const s of quotaSummary) for (const a of s.accounts) map.set(a.accountId, a.quota);
    return map;
  }, [quotaSummary]);

  const groups = useMemo(() => Array.from(new Set(state.accounts.map((a) => a.group).filter(Boolean))), [state.accounts]);

  const orderedAccounts = useMemo(
    () => applyOrder(state.accounts, state.settings.uiOrder?.accountOrder),
    [state.accounts, state.settings.uiOrder?.accountOrder],
  );

  const persistOrder = (ids: string[]) => {
    void act('uiOrder.set', { kind: 'account', ids });
  };
  const onDragStart = (id: string) => (e: React.DragEvent) => {
    e.dataTransfer.setData('text/agentdeck-account-id', id);
    e.dataTransfer.effectAllowed = 'move';
  };
  const onDropOn = (targetId: string) => (e: React.DragEvent) => {
    e.preventDefault();
    const from = e.dataTransfer.getData('text/agentdeck-account-id') || '';
    if (!from || from === targetId) return;
    persistOrder(buildOrderAfterDrag(state.accounts, state.settings.uiOrder?.accountOrder, from, targetId));
  };
  const moveAccount = (id: string, dir: -1 | 1) => {
    const full = applyOrder(state.accounts, state.settings.uiOrder?.accountOrder).map((x) => x.id);
    const idx = full.indexOf(id);
    const target = full[idx + dir];
    persistOrder(reorderIds(full, id, dir === 1 ? (full[idx + 2] ?? null) : target));
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orderedAccounts.filter((a) => {
      if (platformFilter && a.platformId !== platformFilter) return false;
      if (groupFilter && a.group !== groupFilter) return false;
      if (!q) return true;
      const hay = [a.name, a.platformName || '', a.platformId, a.group, a.note, ...a.tags].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [orderedAccounts, search, platformFilter, groupFilter]);

  const testProxy = async (acc: Account) => {
    setTesting((m) => ({ ...m, [acc.id]: true }));
    try {
      const res = await act<ProbeInfo & { ok: boolean; ms: number; exitIp?: string; error?: string; geo?: { ok: boolean; ip: string | null; region: string | null; timezone: string | null; error?: string } }>('proxy.test', { proxyUrl: acc.proxy || '', geo: true, accountId: acc.id });
      if (res) {
        setProbes((m) => ({ ...m, [acc.id]: res }));
        toast(
          res.ok
            ? t('accounts.proxyOk', { ms: res.ms, ip: res.exitIp ? t('accounts.proxyOkIp', { ip: res.exitIp }) : '' }) + (res.geo?.region ? ` · ${res.geo.region}${res.geo.timezone ? ` (${res.geo.timezone})` : ''}` : '')
            : t('accounts.proxyFail', { error: res.error || 'unknown' }),
          res.ok ? 'success' : 'error',
        );
      }
    } finally {
      setTesting((m) => ({ ...m, [acc.id]: false }));
    }
  };

  const copyLaunch = async (acc: Account) => {
    try {
      await bridge.clipboardWrite(buildLaunchInfo(acc, lang));
      toast(t('accounts.launchCopied'), 'success');
    } catch (err) {
      toast((err as Error)?.message || t('common.copyFailed'), 'error');
    }
  };

  const openWindow = async (acc: Account) => {
    if (!bridge.isElectron) {
      toast(t('accounts.notElectronHint'), 'warn');
      return;
    }
    try {
      await bridge.accountView.openWindow(acc.id);
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    }
  };

  const removeAccount = async (acc: Account) => {
    if (!window.confirm(t('accounts.deleteConfirm', { name: acc.name }))) return;
    await act('account.delete', { id: acc.id });
    toast(t('common.saved'), 'success');
  };

  if (props.viewMode === 'web' && props.activeAccountId) {
    const active = state.accounts.find((a) => a.id === props.activeAccountId) || null;
    if (active) {
      return (
        <WebWorkspace
          account={active}
          accounts={state.accounts}
          quotaByAccount={quotaByAccount}
          t={t}
          lang={lang}
          bridge={bridge}
          modalOpen={props.modalOpen}
          onSelect={(id) => props.openWeb(id)}
          onExit={() => {
            props.setViewMode('list');
          }}
          onEdit={() => props.openAccountModal(active)}
          onOpenWindow={() => void openWindow(active)}
        />
      );
    }
  }

  const platformOptions = PLATFORM_PRESETS.filter((p) => state.accounts.some((a) => a.platformId === p.id));

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">🗂️ {t('accounts.title')}</h1>
          <div className="page-sub">{t('accounts.sub')}</div>
        </div>
        <div className="page-actions">
          <button className="btn primary" onClick={() => props.openAccountModal(null)}>
            ＋ {t('accounts.add')}
          </button>
        </div>
      </div>

      {!bridge.isElectron && <div className="banner info">ℹ️ {t('accounts.notElectronHint')}</div>}

      {crowdedList.length > 0 && (
        <div className="banner warn">
          ⚠️ {t('accounts.crowding.banner', { n: crowdedList.length, names: crowdedList.map((c) => `${c.name}(${c.accountCount})`).join('、') })}
        </div>
      )}

      <div className="card card-pad mb12">
        <div className="row between wrap">
          <div>
            <div className="card-title" style={{ marginBottom: 4 }}>🛰️ {t('accounts.nodes.title')} ({state.proxyNodes.length})</div>
            <div className="hint">{t('accounts.nodes.hint')}</div>
          </div>
          <button className="btn small" onClick={() => setShowNodes((v) => !v)}>
            {showNodes ? t('accounts.nodes.hide') : t('accounts.nodes.show')}
          </button>
        </div>
        {showNodes && (
          <>
            <div className="grid-2 mt12">
              <div className="field">
                <span className="label">{t('accounts.nodes.subUrl')}</span>
                <div className="row">
                  <input className="input mono grow" value={subUrl} onChange={(e) => setSubUrl(e.target.value)} placeholder="https://…/sub" />
                  <input className="input" style={{ width: 140 }} value={subName} onChange={(e) => setSubName(e.target.value)} placeholder={t('accounts.nodes.subName')} />
                  <button className="btn small primary" disabled={nodeBusy === 'fetch'} onClick={() => void fetchSubscription()}>
                    {nodeBusy === 'fetch' ? t('app.loading') : `⬇ ${t('accounts.nodes.fetch')}`}
                  </button>
                </div>
              </div>
              <div className="field">
                <span className="label">{t('accounts.nodes.paste')}</span>
                <div className="row">
                  <textarea className="input mono grow" rows={2} value={subText} onChange={(e) => setSubText(e.target.value)} placeholder={t('accounts.nodes.pastePlaceholder')} />
                  <button className="btn small" disabled={nodeBusy === 'parse' || !subText.trim()} onClick={() => void parseSubscription()}>
                    {nodeBusy === 'parse' ? t('app.loading') : `＋ ${t('accounts.nodes.parse')}`}
                  </button>
                </div>
              </div>
            </div>
            {state.proxyNodes.length === 0 ? (
              <div className="hint mt12">{t('accounts.nodes.empty')}</div>
            ) : (
              <div className="mt12" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {state.proxyNodes.map((n) => {
                  const crowd = crowdingByNode.get(n.id);
                  return (
                    <div key={n.id} className="acc-row" style={{ padding: 10 }}>
                      <div className="row between wrap">
                        <div>
                          <b>{n.name}</b>{' '}
                          <span className="mono small muted">{maskProxy(n.url)}</span>{' '}
                          {crowd && crowd.accountCount > 0 && (
                            <span className={`badge ${crowd.crowded ? 'danger' : 'muted'}`}>{t('accounts.crowding.badge', { n: crowd.accountCount })}</span>
                          )}
                          {n.latencyMs !== null && n.latencyMs !== undefined && <span className="badge ok">✓ {n.latencyMs}ms</span>}
                          {n.exitRegion && <span className="chip">📍 {n.exitRegion}</span>}
                          {n.exitTimezone && <span className="chip">🕐 {n.exitTimezone}</span>}
                        </div>
                        <div className="row" style={{ gap: 6 }}>
                          <button className="btn small" disabled={nodeBusy === n.id} onClick={() => void probeNode(n.id)}>
                            {nodeBusy === n.id ? t('accounts.proxyTesting') : `📡 ${t('accounts.nodes.probe')}`}
                          </button>
                          <button className="btn small ghost danger" onClick={() => void deleteNode(n.id, n.name)}>🗑</button>
                        </div>
                      </div>
                      {n.error && <div className="small mt8" style={{ color: 'var(--danger)' }}>⚠️ {n.error}</div>}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>

      {state.accounts.length === 0 ? (
        <EmptyState emoji="🧩" title={t('accounts.empty.title')} desc={t('accounts.empty.desc')}>
          <div className="quick-presets">
            {PLATFORM_PRESETS.slice(0, 8).map((p) => (
              <button key={p.id} className="btn small" onClick={() => props.openAccountModal(null, p.id)}>
                <span className="dot" style={{ background: p.color }} /> {lang === 'en' ? p.nameEn : p.name}
              </button>
            ))}
          </div>
        </EmptyState>
      ) : (
        <>
          <div className="toolbar">
            <input className="input grow" style={{ minWidth: 240 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('accounts.searchPlaceholder')} />
            <select className="input small-select" value={platformFilter} onChange={(e) => setPlatformFilter(e.target.value)}>
              <option value="">{t('accounts.filterPlatform')}</option>
              {platformOptions.map((p) => (
                <option key={p.id} value={p.id}>
                  {lang === 'en' ? p.nameEn : p.name}
                </option>
              ))}
            </select>
            {groups.length > 0 && (
              <select className="input small-select" value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)}>
                <option value="">{t('accounts.filterGroup')}</option>
                {groups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            )}
            <span className="muted small">{filtered.length} / {state.accounts.length}</span>
          </div>

          <div className="acc-grid">
            {filtered.map((acc) => {
              const q = quotaByAccount.get(acc.id);
              const badge = q ? stateBadge(q, t) : null;
              const probe = probes[acc.id];
              const color = platformColor(acc.platformId);
              const platformName = platformLabel(acc.platformId, acc.platformName, lang);
              return (
                <div
                  key={acc.id}
                  className={`acc-card ${acc.priority ? 'priority' : ''} reorderable`}
                  draggable
                  onDragStart={onDragStart(acc.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={onDropOn(acc.id)}
                >
                  <div className="acc-card-head">
                    <MemberAvatar avatar={acc.avatar} name={acc.name} color={color} size={40} />
                    <span className="drag-handle" title={t('reorder.dragHint')}>⠿</span>
                    <div className="grow">
                      <div className="acc-card-name">
                        {acc.priority && '⭐ '}
                        {acc.name}
                      </div>
                      <div className="acc-card-sub">
                        {platformName} · persist:{acc.id.slice(0, 10)}…
                      </div>
                    </div>
                    {badge && <span className={badge.cls}>{badge.text}</span>}
                  </div>

                  {(acc.group || acc.tags.length > 0 || acc.disabled) && (
                    <div className="row wrap" style={{ gap: 5 }}>
                      {acc.group && <span className="chip">📁 {acc.group}</span>}
                      {acc.tags.map((tg) => (
                        <span key={tg} className="chip">#{tg}</span>
                      ))}
                      {acc.disabled && <span className="badge muted">{t('quota.disabledTag')}</span>}
                    </div>
                  )}

                  <div>
                    <QuotaBar percent={q?.percent ?? null} state={q?.state ?? 'unknown'} />
                    <div className="row between small muted" style={{ marginTop: 4 }}>
                      <span>
                        {q?.remaining !== null && q?.remaining !== undefined ? formatNumber(q.remaining) : '—'} / {q?.total !== null && q?.total !== undefined ? formatNumber(q.total) : '—'} {q?.unit || acc.quotaUnit}
                      </span>
                      <span>{q?.resetAt ? `⏱ ${capCountdown(q.msToReset, lang)}` : t('quota.noReset')}</span>
                    </div>
                  </div>

                  <div className="small muted" style={{ overflowWrap: 'anywhere' }}>
                    🌐 {acc.url}
                    <br />
                    🛰 {acc.proxy ? maskProxy(acc.proxy) : t('accounts.proxyDirect')}
                    {acc.exitRegion && <span> · 📍 {acc.exitRegion}</span>}
                    {acc.exitTimezone && <span> · 🕐 {acc.exitTimezone}{acc.timezoneAlign ? ' ✓' : ''}</span>}
                    {acc.quotaCheckedAt && <span> · 🕒 {capCountdown(Date.parse(acc.quotaCheckedAt) - Date.now(), lang)}</span>}
                    {acc.quotaProbeError && (
                      <>
                        <br />
                        <span style={{ color: 'var(--danger)' }}>⚠️ {acc.quotaProbeError}</span>
                      </>
                    )}
                    {probe && (
                      <>
                        {' · '}
                        <span style={{ color: probe.ok ? 'var(--ok)' : 'var(--danger)' }}>
                          {probe.ok ? `✓ ${probe.ms}ms${probe.exitIp ? ` · ${probe.exitIp}` : ''}` : `✗ ${probe.error || ''}`}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="acc-card-actions">
                    <button className="btn small primary" onClick={() => props.openWeb(acc.id)}>
                      🌐 {t('accounts.openWeb')}
                    </button>
                    <button className="btn small" onClick={() => void openWindow(acc)}>
                      🪟 {t('accounts.openWindow')}
                    </button>
                    <button className="btn small" onClick={() => props.openQuotaModal(acc.id)}>
                      ✏️ {t('accounts.updateQuota')}
                    </button>
                    <button className="btn small" onClick={() => props.onRefreshQuota(acc.id)} title={t('quota.refreshHint')}>
                      🔄 {t('quota.refresh')}
                    </button>
                  </div>
                  <div className="acc-card-actions">
                    <button className="btn small ghost" disabled={state.accounts.length < 2} onClick={() => moveAccount(acc.id, -1)} title={t('reorder.up')}>↑</button>
                    <button className="btn small ghost" disabled={state.accounts.length < 2} onClick={() => moveAccount(acc.id, 1)} title={t('reorder.down')}>↓</button>
                    <button className="btn small ghost" disabled={testing[acc.id]} onClick={() => void testProxy(acc)}>
                      {testing[acc.id] ? t('accounts.proxyTesting') : `🛰 ${t('accounts.testProxy')}`}
                    </button>
                    <button className="btn small ghost" onClick={() => void copyLaunch(acc)}>
                      📋 {t('accounts.copyLaunch')}
                    </button>
                    <button className="btn small ghost" onClick={() => props.openAccountModal(acc)}>
                      ⚙️ {t('common.edit')}
                    </button>
                    <button className="btn small ghost danger" onClick={() => void removeAccount(acc)}>
                      🗑
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
          {filtered.length === 0 && <div className="hint mt12">{t('common.noData')}</div>}
        </>
      )}
      <div className="hint mt12">ⓘ {info.isElectron ? t('accounts.sub') : t('accounts.notElectronHint')}</div>
    </div>
  );
}

function WebWorkspace(props: {
  account: Account;
  accounts: Account[];
  quotaByAccount: Map<string, QuotaState>;
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  bridge: ViewProps['bridge'];
  modalOpen: boolean;
  onSelect: (id: string) => void;
  onExit: () => void;
  onEdit: () => void;
  onOpenWindow: () => void;
}) {
  const { account, t, lang, bridge, modalOpen } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const [viewState, setViewState] = useState<AccountViewState>({ accountId: account.id, url: account.url, title: '', loading: true, canGoBack: false, canGoForward: false });
  const [viewError, setViewError] = useState<string>('');

  // open the isolated view & subscribe to navigation state
  useEffect(() => {
    if (!bridge.isElectron) return;
    let cancelled = false;
    setViewError('');
    bridge.accountView
      .open(account.id)
      .then((s) => {
        if (!cancelled) setViewState(s);
      })
      .catch((err) => {
        if (!cancelled) setViewError((err as Error)?.message || String(err));
      });
    const offState = bridge.accountView.onState((s) => {
      setViewState(s);
    });
    const offError = bridge.accountView.onError((info) => {
      setViewError(t('accounts.web.error', { desc: info.description, code: info.code }));
    });
    return () => {
      cancelled = true;
      offState();
      offError();
    };
  }, [account.id, bridge, t]);

  // keep the native WebContentsView aligned with the container rect
  useEffect(() => {
    if (!bridge.isElectron) return;
    const el = containerRef.current;
    if (!el) return;
    let hidden = modalOpen;
    let raf = 0;
    const send = (visible: boolean) => {
      const rect = el.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) visible = false;
      void bridge.accountView.setBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        visible: visible && !modalOpen,
      });
    };
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => send(!hidden));
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      void bridge.accountView.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false });
    };
  }, [bridge, modalOpen, account.id]);

  // hide when a modal opens, reshow afterwards
  useEffect(() => {
    if (!bridge.isElectron) return;
    const el = containerRef.current;
    if (!el) return;
    if (modalOpen) {
      void bridge.accountView.setBounds({ x: 0, y: 0, width: 0, height: 0, visible: false });
    } else {
      const rect = el.getBoundingClientRect();
      void bridge.accountView.setBounds({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        visible: rect.width >= 8 && rect.height >= 8,
      });
    }
  }, [modalOpen, bridge]);

  const nav = useCallback(
    async (action: 'back' | 'forward' | 'reload' | 'home') => {
      try {
        const s = await bridge.accountView.nav(action);
        if (s) setViewState(s);
      } catch (err) {
        void err;
      }
    },
    [bridge],
  );

  const closeView = async () => {
    try {
      await bridge.accountView.closeActive();
    } catch {
      /* ignore */
    }
    props.onExit();
  };

  const platformName = platformLabel(account.platformId, account.platformName, lang);

  return (
    <div className="workspace">
      <div className="workspace-list">
        <div className="row between" style={{ padding: '0 4px 6px' }}>
          <span className="label">{t('studio.webStrip.title')}</span>
          <button className="btn small ghost" onClick={props.onExit}>
            ☰
          </button>
        </div>
        {props.accounts.map((a) => {
          const q = props.quotaByAccount.get(a.id);
          const active = a.id === account.id;
          return (
            <button key={a.id} className={`ws-acc ${active ? 'active' : ''}`} onClick={() => props.onSelect(a.id)}>
              <div className="ws-acc-top">
                <span className="dot" style={{ background: platformColor(a.platformId) }} />
                <span className="grow" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {a.priority ? '⭐ ' : ''}
                  {a.name}
                </span>
                {q && <span className={`badge ${q.state === 'ok' ? 'ok' : q.state === 'low' ? 'warn' : q.state === 'empty' ? 'danger' : q.state === 'due' ? 'accent' : 'muted'}`}>{q.percent !== null ? `${q.percent}%` : t(`quota.state.${q.state}`)}</span>}
              </div>
              <QuotaBar percent={q?.percent ?? null} state={q?.state ?? 'unknown'} />
              <div className="small muted">
                {platformLabel(a.platformId, a.platformName, lang)} · {q?.remaining ?? '—'}/{q?.total ?? '—'} {q?.unit || a.quotaUnit}
              </div>
            </button>
          );
        })}
      </div>

      <div className="web-panel">
        <div className="web-toolbar">
          <button className="btn small icon" disabled={!viewState.canGoBack} onClick={() => void nav('back')} title={t('accounts.web.back')}>
            ←
          </button>
          <button className="btn small icon" disabled={!viewState.canGoForward} onClick={() => void nav('forward')} title={t('accounts.web.forward')}>
            →
          </button>
          <button className="btn small icon" onClick={() => void nav('reload')} title={t('accounts.web.reload')}>
            ⟳
          </button>
          <button className="btn small icon" onClick={() => void nav('home')} title={t('accounts.web.home')}>
            ⌂
          </button>
          <div className="web-url" title={viewState.url || account.url}>
            {viewState.loading ? '⏳ ' : ''}
            {viewState.url || account.url}
          </div>
          <button className="btn small" onClick={props.onOpenWindow} title={t('accounts.web.openWindow')}>
            🪟
          </button>
          <button
            className="btn small"
            onClick={() => void bridge.openExternal(viewState.url || account.url).catch(() => undefined)}
            title={t('accounts.web.openExternal')}
          >
            ↗
          </button>
          <button className="btn small" onClick={props.onEdit} title={t('common.edit')}>
            ⚙️
          </button>
          <button className="btn small danger" onClick={() => void closeView()} title={t('accounts.web.close')}>
            ✕
          </button>
        </div>
        {viewState.loading && bridge.isElectron && <div className="loading-bar" />}
        {viewError && (
          <div className="banner danger" style={{ margin: '8px 10px 0' }}>
            ⚠️ {viewError}
          </div>
        )}
        <div className="web-container" ref={containerRef}>
          <div className="web-placeholder">
            {bridge.isElectron ? (
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>
                  {account.priority ? '⭐ ' : ''}
                  {account.name} · {platformName}
                </div>
                <div>{viewState.loading ? t('accounts.web.loading') : t('accounts.web.placeholder')}</div>
                <div className="mono mt8">{t('accounts.web.partitionLabel', { id: account.id })}</div>
                <div className="mt8">{account.proxy ? maskProxy(account.proxy) : t('accounts.proxyDirect')}</div>
              </div>
            ) : (
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text)', marginBottom: 6 }}>
                  {account.name} · {platformName}
                </div>
                <div>{t('accounts.notElectronHint')}</div>
                <div className="mt12">
                  <button className="btn primary small" onClick={() => void bridge.openExternal(account.url).catch(() => undefined)}>
                    ↗ {t('accounts.web.openExternal')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
