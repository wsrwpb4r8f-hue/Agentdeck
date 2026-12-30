import type { Account, QuotaState } from '../../core/types';

/** Shared view models for the v0.4 router screens (kept separate so views import only types). */

export interface RankingWindow {
  kind: '5h' | 'day' | 'week';
  remaining: number | null;
  total: number | null;
  percent: number | null;
  resetAt: string | null;
  msToReset: number | null;
  state: string;
}

export interface RankingRow {
  rank: number;
  accountId: string;
  name: string;
  platformId: string;
  usable: boolean;
  priority: boolean;
  quota: QuotaState;
  windows: RankingWindow[];
  percent: number;
  soonestResetMs: number | null;
  orderIndex: number;
}

export type AccountRef = Account;
