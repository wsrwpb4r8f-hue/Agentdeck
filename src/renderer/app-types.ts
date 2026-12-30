import type { AppData, BudgetAlert, PlatformQuotaSummary, UsageSummary } from '../core/types';
import type { HostInfo, McpStatus, ShortcutStatus, GatewayStatus, StorageStatus, StudioBridgeStatus } from '../core/host';
import type { Bridge } from './bridge';
import type { Lang, Translator } from './i18n';

export type ToastKind = 'info' | 'success' | 'warn' | 'error';

export type NavId =
  | 'overview'
  | 'accounts'
  | 'studio'
  | 'canvas'
  | 'router'
  | 'knowledge'
  | 'usage'
  | 'schedules'
  | 'templates'
  | 'notes'
  | 'settings';

export interface AccountForecastView {
  accountId: string;
  name: string;
  platformId: string;
  total: {
    accountId: string;
    window: string;
    sufficient: boolean;
    reason?: string;
    message: string;
    samples: number;
    spanMs: number;
    ratePerHour: number | null;
    etaMs: number | null;
    etaAt: string | null;
    remaining: number | null;
    unit: string;
  };
  windows: AccountForecastView['total'][];
}

export interface TopologyView {
  nodes: Array<{ id: string; kind: 'client' | 'provider' | 'account' | 'local-studio'; label: string; count: number; ok: number; failed: number; failovers: number }>;
  edges: Array<{ from: string; to: string; count: number; failovers: number; failed: number }>;
  total: number;
  failovers: number;
  failed: number;
}

export interface ViewProps {
  state: AppData;
  info: HostInfo;
  mcp: McpStatus;
  gateway?: GatewayStatus;
  studioBridge?: StudioBridgeStatus;
  storage?: StorageStatus;
  quotaSummary: PlatformQuotaSummary[];
  accountForecasts?: AccountForecastView[];
  routingTopology?: TopologyView;
  usageSummary: UsageSummary;
  budgetAlerts: BudgetAlert[];
  shortcut: ShortcutStatus;
  t: Translator;
  lang: Lang;
  bridge: Bridge;
  act: <T = any>(type: string, payload?: Record<string, unknown>) => Promise<T | undefined>;
  dispatchRaw: <T = any>(type: string, payload?: Record<string, unknown>) => Promise<T>;
  refresh: () => Promise<void>;
  toast: (text: string, kind?: ToastKind) => void;
  goTo: (nav: NavId) => void;
}
