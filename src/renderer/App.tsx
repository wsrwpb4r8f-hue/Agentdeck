import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData, ModeId, PlatformQuotaSummary, PromptTemplate, UsageSummary } from '../core/types';
import type { GatewayStatus, HostInfo, McpStatus, ShortcutStatus, StorageStatus, StudioBridgeStatus } from '../core/host';
import type { AccountForecastView, TopologyView } from './app-types';
import { evaluateBudget, summarizeUsage } from '../core/usage';
import { isPaletteHotkey } from '../core/shortcut';
import { createBridge, extractErrorMessage } from './bridge';
import { makeT } from './i18n';
import type { NavId, ToastKind } from './app-types';
import { Toasts, type ToastItem } from './components/ui';
import { AccountModal } from './components/AccountModal';
import { QuotaModal } from './components/QuotaModal';
import { CommandPalette } from './components/CommandPalette';
import { OverviewView } from './views/OverviewView';
import { AccountsView } from './views/AccountsView';
import { StudioView } from './views/StudioView';
import { TemplatesView } from './views/TemplatesView';
import { NotesView } from './views/NotesView';
import { SettingsView } from './views/SettingsView';
import { UsageView } from './views/UsageView';
import { VideoCanvasView } from './views/VideoCanvasView';
import { SchedulerView } from './views/SchedulerView';
import { switchMessage } from './lib/format';
import { RouterView } from './views/RouterView';
import { KnowledgeView } from './views/KnowledgeView';
import type { PaletteHandlers } from './lib/command-palette';

interface CrowdingInfo {
  nodeId: string;
  name: string;
  url: string;
  accountIds: string[];
  accountCount: number;
  crowded: boolean;
}

export default function App() {
  const bridge = useMemo(() => createBridge(), []);
  const [state, setState] = useState<AppData | null>(null);
  const [info, setInfo] = useState<HostInfo | null>(null);
  const [mcp, setMcp] = useState<McpStatus | null>(null);
  const [gateway, setGateway] = useState<GatewayStatus | null>(null);
  const [studioBridge, setStudioBridge] = useState<StudioBridgeStatus | null>(null);
  const [storage, setStorage] = useState<StorageStatus | null>(null);
  const [forecasts, setForecasts] = useState<AccountForecastView[]>([]);
  const [topology, setTopology] = useState<TopologyView | undefined>(undefined);
  const [quotas, setQuotas] = useState<PlatformQuotaSummary[]>([]);
  const [shortcut, setShortcut] = useState<ShortcutStatus>({ enabled: true, accelerator: 'CommandOrControl+Shift+Space', registered: false, supported: false });
  const [crowding, setCrowding] = useState<CrowdingInfo[]>([]);
  const [nav, setNav] = useState<NavId>('overview');
  const [activeAccountId, setActiveAccountId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'web'>('list');
  const [accountModal, setAccountModal] = useState<{ editing: import('../core/types').Account | null; presetId?: string } | null>(null);
  const [quotaModalId, setQuotaModalId] = useState<string | null>(null);
  const [pendingTemplate, setPendingTemplate] = useState<PromptTemplate | null>(null);
  const [pendingNoteId, setPendingNoteId] = useState<string | null>(null);
  const [studioIntent, setStudioIntent] = useState<{ tab: 'chat' | 'image' | 'endpoints' | 'saved'; mode?: ModeId; nonce: number } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(1);
  const notifiedBudgetKeys = useRef<Set<string>>(new Set());

  const toast = useCallback((text: string, kind: ToastKind = 'info') => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-4), { id, text, kind }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((x) => x.id !== id));
    }, kind === 'error' ? 8000 : 5000);
  }, []);

  const refresh = useCallback(async () => {
    const res = await bridge.dispatch<{
      state: AppData;
      info: HostInfo;
      mcp: McpStatus;
      gateway?: GatewayStatus;
      studioBridge?: StudioBridgeStatus;
      storage?: StorageStatus;
      quotaSummary: PlatformQuotaSummary[];
      accountForecasts?: AccountForecastView[];
      routingTopology?: TopologyView;
      shortcut?: ShortcutStatus;
      proxyCrowding?: CrowdingInfo[];
    }>('state.get');
    setState(res.state);
    setInfo(res.info);
    setMcp(res.mcp);
    setGateway(res.gateway || null);
    setStudioBridge(res.studioBridge || null);
    setStorage(res.storage || null);
    setForecasts(res.accountForecasts || []);
    setTopology(res.routingTopology);
    setQuotas(res.quotaSummary || []);
    if (res.shortcut) setShortcut(res.shortcut);
    if (res.proxyCrowding) setCrowding(res.proxyCrowding);
  }, [bridge]);

  useEffect(() => {
    refresh().catch((err) => toast(extractErrorMessage(err), 'error'));
  }, [refresh, toast]);

  const dispatchRaw = useCallback(
    async <T = unknown,>(type: string, payload: Record<string, unknown> = {}): Promise<T> => bridge.dispatch<T>(type, payload),
    [bridge],
  );

  const act = useCallback(
    async <T = any,>(type: string, payload: Record<string, unknown> = {}): Promise<T | undefined> => {
      try {
        const res = await bridge.dispatch<T>(type, payload);
        await refresh();
        return res;
      } catch (err) {
        toast(extractErrorMessage(err), 'error');
        return undefined;
      }
    },
    [bridge, refresh, toast],
  );

  const lang = state?.settings.language || 'zh';
  const t = useMemo(() => makeT(lang), [lang]);

  const usageSummary: UsageSummary = useMemo(() => {
    if (!state) {
      return {
        generatedAt: new Date().toISOString(),
        displayCurrency: 'USD',
        total: { calls: 0, callsWithUsage: 0, callsMissingUsage: 0, failedCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null, pricedCalls: 0, unpricedCalls: 0 },
        today: { calls: 0, callsWithUsage: 0, callsMissingUsage: 0, failedCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null, pricedCalls: 0, unpricedCalls: 0 },
        last7Days: { calls: 0, callsWithUsage: 0, callsMissingUsage: 0, failedCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null, pricedCalls: 0, unpricedCalls: 0 },
        month: { calls: 0, callsWithUsage: 0, callsMissingUsage: 0, failedCalls: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCost: null, pricedCalls: 0, unpricedCalls: 0 },
        byDay: [],
        byModel: [],
        byEndpoint: [],
        byMode: [],
      };
    }
    return summarizeUsage(state.usageLedger || [], {
      pricing: state.pricing,
      displayCurrency: state.settings.budget.currency,
      usdToCnyRate: state.settings.budget.usdToCnyRate,
    });
  }, [state]);

  const budgetAlerts = useMemo(() => (state ? evaluateBudget(usageSummary, state.settings.budget, lang) : []), [state, usageSummary, lang]);

  // desktop notifications for budget alerts (deduped per period/level/day)
  useEffect(() => {
    if (!state || !state.settings.budget.desktopNotification || budgetAlerts.length === 0) return;
    const day = new Date().toISOString().slice(0, 10);
    for (const a of budgetAlerts) {
      const key = `${a.period}:${a.level}:${day}`;
      if (notifiedBudgetKeys.current.has(key)) continue;
      notifiedBudgetKeys.current.add(key);
      void bridge.notify(t('notify.budget.title'), t(a.period === 'daily' ? 'usage.alert.daily' : 'usage.alert.monthly', { pct: a.percent, spent: a.spent.toFixed(4), limit: a.limit, currency: a.currency })).catch(() => undefined);
    }
  }, [budgetAlerts, state, bridge, t]);

  // theme
  useEffect(() => {
    if (!state) return;
    const pref = state.settings.theme;
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    };
    apply();
    if (pref === 'system') {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      mq.addEventListener('change', apply);
      return () => mq.removeEventListener('change', apply);
    }
  }, [state?.settings.theme]);

  // main process asks to show an account view
  useEffect(() => {
    return bridge.onOpenAccount((accountId) => {
      setActiveAccountId(accountId);
      setNav('accounts');
      setViewMode('web');
    });
  }, [bridge]);

  // palette global hotkey (Ctrl/Cmd+K) + Electron globalShortcut IPC
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isPaletteHotkey(e)) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === 'Escape' && paletteOpen) {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteOpen]);
  useEffect(() => bridge.onOpenPalette(() => setPaletteOpen(true)), [bridge]);

  const openWeb = useCallback(
    (accountId: string) => {
      if (!bridge.isElectron) {
        toast(t('accounts.notElectronHint'), 'warn');
        return;
      }
      setActiveAccountId(accountId);
      setNav('accounts');
      setViewMode('web');
    },
    [bridge, t, toast],
  );

  const openAccountModal = useCallback((acc: import('../core/types').Account | null, presetId?: string) => {
    setAccountModal({ editing: acc, presetId });
  }, []);

  const markExhausted = useCallback(
    async (id: string) => {
      setQuotaModalId(null);
      const reason = lang === 'en' ? 'quota exhausted' : '额度已用完';
      const res = await act<any>('account.markExhausted', { id, reason });
      if (!res) return;
      toast(switchMessage({ ...res.switch, reason }, lang, t), res.switch.ok ? 'success' : 'warn');
      if (res.switch.to) openWeb(res.switch.to.id);
    },
    [act, lang, t, toast, openWeb],
  );

  const smartPickGlobal = useCallback(async () => {
    const candidates = quotas.filter((s) => s.usableCount > 0);
    if (candidates.length === 0) {
      toast(t('quota.noUsable'), 'warn');
      return;
    }
    const target = candidates.find((s) => s.lowCount + s.emptyCount > 0) || candidates[0];
    const reason = lang === 'en' ? 'smart pick' : '智能选号';
    try {
      const res = await dispatchRaw<any>('account.autoSwitch', { platformId: target.platformId, manual: true, reason });
      await refresh();
      toast(switchMessage(res, lang, t), res.ok ? 'success' : 'warn');
      if (res.to) openWeb(res.to.id);
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    }
  }, [quotas, dispatchRaw, refresh, lang, t, toast, openWeb]);

  const autoSwitchPlatform = useCallback(
    async (platformId: string) => {
      const reason = lang === 'en' ? 'command palette' : '命令面板';
      try {
        const res = await dispatchRaw<any>('account.autoSwitch', { platformId, manual: true, reason });
        await refresh();
        toast(switchMessage(res, lang, t), res.ok ? 'success' : 'warn');
        if (res.to) openWeb(res.to.id);
      } catch (err) {
        toast(extractErrorMessage(err), 'error');
      }
    },
    [dispatchRaw, refresh, lang, t, toast, openWeb],
  );

  const refreshQuota = useCallback(
    async (accountId?: string) => {
      if (accountId) {
        const res = await act<any>('quota.refresh', { accountId });
        if (res) toast(res.message, res.ok ? 'success' : res.status === 'unsupported' || res.status === 'manual' ? 'warn' : 'error');
      } else {
        const res = await act<any>('quota.refreshAll', {});
        if (res) toast(t('quota.refreshAllDone', { updated: res.updated, total: res.total, failed: res.failed }), res.updated > 0 ? 'success' : res.failed > 0 ? 'warn' : 'info');
      }
    },
    [act, toast, t],
  );

  const paletteHandlers: PaletteHandlers = useMemo(
    () => ({
      nav: (n) => setNav(n as NavId),
      openAccount: (id) => openWeb(id),
      autoSwitch: (platformId) => void autoSwitchPlatform(platformId),
      openStudio: (tab, mode) => {
        setStudioIntent({ tab, mode, nonce: Date.now() });
        setNav('studio');
      },
      openNote: (id) => {
        setPendingNoteId(id);
        setNav('notes');
      },
      applyTemplate: (id) => {
        const tpl = state?.templates.find((x) => x.id === id);
        if (tpl) {
          setPendingTemplate(tpl);
          setNav('studio');
        }
      },
      refreshQuota: (id) => void refreshQuota(id),
      openQuota: (id) => setQuotaModalId(id),
    }),
    [openWeb, autoSwitchPlatform, state, refreshQuota],
  );

  if (!state || !info || !mcp) {
    return (
      <div className="app" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ textAlign: 'center', color: 'var(--muted)' }}>
          <div className="brand-logo" style={{ margin: '0 auto 12px', width: 48, height: 48, fontSize: 18 }}>AD</div>
          <div>{t('app.loading')}</div>
        </div>
      </div>
    );
  }

  const viewProps = {
    state,
    info,
    mcp,
    gateway: gateway || undefined,
    studioBridge: studioBridge || undefined,
    storage: storage || undefined,
    accountForecasts: forecasts,
    routingTopology: topology,
    quotaSummary: quotas,
    usageSummary,
    budgetAlerts,
    shortcut,
    t,
    lang,
    bridge,
    act,
    dispatchRaw,
    refresh,
    toast,
    goTo: (n: NavId) => setNav(n),
  };

  const modalOpen = !!accountModal || !!quotaModalId || paletteOpen;
  const quotaAccount = quotaModalId ? state.accounts.find((a) => a.id === quotaModalId) || null : null;
  const quotaState = quotaModalId
    ? quotas.flatMap((s) => s.accounts).find((a) => a.accountId === quotaModalId)?.quota
    : undefined;

  const navItems: Array<{ id: NavId; icon: string; label: string; count?: number }> = [
    { id: 'overview', icon: '📊', label: t('app.nav.overview') },
    { id: 'accounts', icon: '🗂️', label: t('app.nav.accounts'), count: state.accounts.length },
    { id: 'studio', icon: '🧪', label: t('app.nav.studio') },
    { id: 'router', icon: '🛰️', label: t('app.nav.router') },
    { id: 'canvas', icon: '🎬', label: t('app.nav.canvas') },
    { id: 'knowledge', icon: '📚', label: t('app.nav.knowledge'), count: (state.knowledgeDocs || []).length },
    { id: 'usage', icon: '📈', label: t('app.nav.usage') },
    { id: 'schedules', icon: '⏰', label: t('app.nav.schedules'), count: state.schedules.length },
    { id: 'templates', icon: '📝', label: t('app.nav.templates'), count: state.templates.length },
    { id: 'notes', icon: '📒', label: t('app.nav.notes'), count: state.notes.length },
    { id: 'settings', icon: '⚙️', label: t('app.nav.settings') },
  ];

  const accountsInWeb = nav === 'accounts' && viewMode === 'web' && !!activeAccountId;

  const cycleTheme = () => {
    const order: Array<AppData['settings']['theme']> = ['dark', 'light', 'system'];
    const next = order[(order.indexOf(state.settings.theme) + 1) % order.length];
    void act('settings.update', { patch: { theme: next } });
  };
  const toggleLang = () => {
    void act('settings.update', { patch: { language: lang === 'zh' ? 'en' : 'zh' } });
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-logo">AD</div>
          <div>
            <div className="brand-name">AgentDeck</div>
            <div className="brand-sub">{t('app.tagline')}</div>
          </div>
        </div>
        {navItems.map((item) => (
          <button key={item.id} className={`nav-item ${nav === item.id ? 'active' : ''}`} onClick={() => setNav(item.id)}>
            <span className="nav-ico">{item.icon}</span>
            <span>{item.label}</span>
            {item.count !== undefined && item.count > 0 && <span className="nav-count">{item.count}</span>}
          </button>
        ))}
        <button className="nav-item nav-palette-btn" onClick={() => setPaletteOpen(true)} title={t('palette.title')}>
          <span className="nav-ico">⌘</span>
          <span>{t('palette.title')}</span>
          <span className="nav-kbd">⌘K</span>
        </button>
        <div className="sidebar-spacer" />
        <div className="sidebar-foot">
          <div className="row">
            <span title={t('app.privacy')}>🔒 {t('app.privacy')}</span>
          </div>
          <div className="row">
            <button className="btn small ghost" onClick={cycleTheme} title={t('settings.appearance.theme')}>
              {state.settings.theme === 'dark' ? '🌙' : state.settings.theme === 'light' ? '☀️' : '🖥'} {t(`settings.appearance.${state.settings.theme}`)}
            </button>
            <button className="btn small ghost" onClick={toggleLang} title={t('settings.appearance.language')}>
              {lang === 'zh' ? 'EN' : '中'}
            </button>
          </div>
          <div className="row">
            <span>v{info.version}</span>
            <span>{info.isElectron ? t('app.mode.desktop') : t('app.mode.node')}</span>
          </div>
        </div>
      </aside>

      <main className="main">
        {budgetAlerts.length > 0 && nav !== 'usage' && (
          <div className={`banner ${budgetAlerts.some((a) => a.level === 'exceeded') ? 'danger' : 'warn'}`} style={{ margin: '12px 18px 0', cursor: 'pointer' }} onClick={() => setNav('usage')}>
            {budgetAlerts.some((a) => a.level === 'exceeded') ? '🚨' : '⚠️'}{' '}
            {budgetAlerts
              .map((a) => t(a.period === 'daily' ? 'usage.alert.daily' : 'usage.alert.monthly', { pct: a.percent, spent: a.spent.toFixed(4), limit: a.limit, currency: a.currency }))
              .join(' · ')}
          </div>
        )}
        {storage?.warning && (
          <div className="banner warn" style={{ margin: '12px 18px 0' }}>
            💽 {storage.warning}
          </div>
        )}
        {nav === 'overview' && (
          <div className="content">
            <OverviewView
              {...viewProps}
              onAddAccount={(presetId) => openAccountModal(null, presetId)}
              onOpenQuota={(id) => setQuotaModalId(id)}
              onOpenWeb={openWeb}
              onActivate={() => void smartPickGlobal()}
              onRefreshQuota={(id) => void refreshQuota(id)}
              onEditAccount={(acc) => openAccountModal(acc)}
            />
          </div>
        )}
        {nav === 'accounts' && (
          <div className={accountsInWeb ? 'content no-scroll' : 'content'}>
            <AccountsView
              {...viewProps}
              crowding={crowding}
              activeAccountId={activeAccountId}
              viewMode={viewMode}
              modalOpen={modalOpen}
              setViewMode={(m) => setViewMode(m)}
              openWeb={openWeb}
              openAccountModal={openAccountModal}
              openQuotaModal={(id) => setQuotaModalId(id)}
              onRefreshQuota={(id) => void refreshQuota(id)}
            />
          </div>
        )}
        {nav === 'studio' && (
          <StudioView
            {...viewProps}
            pendingTemplate={pendingTemplate}
            onTemplateConsumed={() => setPendingTemplate(null)}
            openWeb={openWeb}
            studioIntent={studioIntent}
            onIntentConsumed={() => setStudioIntent(null)}
          />
        )}
        {nav === 'router' && (
          <div className="content">
            <RouterView {...viewProps} />
          </div>
        )}
        {nav === 'knowledge' && (
          <div className="content">
            <KnowledgeView {...viewProps} />
          </div>
        )}
        {nav === 'canvas' && (
          <div className="content no-scroll">
            <VideoCanvasView {...viewProps} />
          </div>
        )}
        {nav === 'usage' && (
          <div className="content">
            <UsageView {...viewProps} />
          </div>
        )}
        {nav === 'schedules' && (
          <div className="content">
            <SchedulerView {...viewProps} />
          </div>
        )}
        {nav === 'templates' && (
          <div className="content">
            <TemplatesView
              {...viewProps}
              onApply={(tpl) => {
                setPendingTemplate(tpl);
                setNav('studio');
              }}
            />
          </div>
        )}
        {nav === 'notes' && (
          <div className="content">
            <NotesView {...viewProps} pendingNoteId={pendingNoteId} onPendingNoteConsumed={() => setPendingNoteId(null)} />
          </div>
        )}
        {nav === 'settings' && (
          <div className="content">
            <SettingsView {...viewProps} />
          </div>
        )}
      </main>

      {accountModal && (
        <AccountModal
          state={state}
          editing={accountModal.editing}
          presetId={accountModal.presetId}
          t={t}
          lang={lang}
          bridge={bridge}
          act={act}
          toast={toast}
          onClose={() => setAccountModal(null)}
        />
      )}

      {quotaAccount && (
        <QuotaModal
          account={quotaAccount}
          quota={quotaState}
          t={t}
          lang={lang}
          act={act}
          toast={toast}
          onRefreshQuota={(id) => void refreshQuota(id)}
          onClose={() => setQuotaModalId(null)}
          onMarkExhausted={(id) => void markExhausted(id)}
        />
      )}

      <CommandPalette open={paletteOpen} state={state} lang={lang} t={t} handlers={paletteHandlers} onClose={() => setPaletteOpen(false)} />

      <Toasts items={toasts} onClose={(id) => setToasts((prev) => prev.filter((x) => x.id !== id))} />
    </div>
  );
}
