import type { ApiProvider } from './types';

export interface ProviderBalanceResult {
  supported: boolean;
  ok: boolean;
  currency?: string;
  amount?: number;
  text: string;
  error?: string;
}

interface BalanceEndpoint {
  path: string;
  parse: (json: unknown) => { currency: string; amount: number; detail?: string } | null;
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

const ENDPOINTS: Record<string, BalanceEndpoint> = {
  'api.deepseek.com': {
    path: '/user/balance',
    parse: (json) => {
      const j = json as { is_available?: boolean; balance_infos?: Array<{ currency?: string; total_balance?: string | number; granted_balance?: string; topped_up_balance?: string }> };
      const info = j?.balance_infos?.[0];
      if (!info) return null;
      const amount = num(info.total_balance);
      if (amount === null) return null;
      return {
        currency: info.currency || 'CNY',
        amount,
        detail: `赠送 ${info.granted_balance ?? '-'} / 充值 ${info.topped_up_balance ?? '-'}${j.is_available === false ? '（当前不可用）' : ''}`,
      };
    },
  },
  'api.moonshot.cn': {
    path: '/v1/users/me/balance',
    parse: (json) => {
      const d = (json as { data?: { available_balance?: number; voucher_balance?: number; cash_balance?: number } })?.data;
      const amount = num(d?.available_balance);
      if (amount === null) return null;
      return { currency: 'CNY', amount, detail: `代金券 ${d?.voucher_balance ?? '-'} / 现金 ${d?.cash_balance ?? '-'}` };
    },
  },
  'api.moonshot.ai': {
    path: '/v1/users/me/balance',
    parse: (json) => {
      const d = (json as { data?: { available_balance?: number } })?.data;
      const amount = num(d?.available_balance);
      if (amount === null) return null;
      return { currency: 'USD', amount };
    },
  },
  'openrouter.ai': {
    path: '/api/v1/credits',
    parse: (json) => {
      const d = (json as { data?: { total_credits?: number; total_usage?: number } })?.data;
      const total = num(d?.total_credits);
      const usage = num(d?.total_usage);
      if (total === null || usage === null) return null;
      return { currency: 'USD', amount: Math.round((total - usage) * 10000) / 10000, detail: `总额 ${total} / 已用 ${usage}` };
    },
  },
  'api.siliconflow.cn': {
    path: '/v1/user/info',
    parse: (json) => {
      const d = (json as { data?: { balance?: string | number; chargeBalance?: string | number; totalBalance?: string | number } })?.data;
      const amount = num(d?.totalBalance) ?? num(d?.balance);
      if (amount === null) return null;
      return { currency: 'CNY', amount, detail: d?.chargeBalance !== undefined ? `充值余额 ${d.chargeBalance}` : undefined };
    },
  },
};

export function balanceEndpointSupported(baseUrl: string): boolean {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENDPOINTS, host);
  } catch {
    return false;
  }
}

/** Semi-automatic provider balance query (DeepSeek / Kimi / OpenRouter / SiliconFlow). Read-only. */
export async function queryProviderBalance(
  provider: Pick<ApiProvider, 'baseUrl' | 'apiKey' | 'name'>,
  opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
): Promise<ProviderBalanceResult> {
  const fetchImpl = opts.fetchImpl || fetch;
  let origin: string;
  let host: string;
  try {
    const u = new URL(provider.baseUrl);
    origin = u.origin;
    host = u.hostname.toLowerCase();
  } catch {
    return { supported: false, ok: false, text: 'Base URL 无效，无法查询余额' };
  }
  const ep = ENDPOINTS[host];
  if (!ep) {
    return {
      supported: false,
      ok: false,
      text: '该端点未内置余额查询接口（v0.1 支持 DeepSeek / Kimi / OpenRouter / SiliconFlow），请手动记录额度',
    };
  }
  if (!provider.apiKey || !provider.apiKey.trim()) {
    return { supported: true, ok: false, text: '请先填写 API Key 再查询余额' };
  }
  try {
    const res = await fetchImpl(`${origin}${ep.path}`, {
      headers: { Authorization: `Bearer ${provider.apiKey.trim()}`, Accept: 'application/json' },
      signal: opts.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      return { supported: true, ok: false, text: `查询失败：HTTP ${res.status} ${text.slice(0, 160)}`, error: `HTTP ${res.status}` };
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { supported: true, ok: false, text: '查询失败：返回内容不是 JSON' };
    }
    const parsed = ep.parse(json);
    if (!parsed) return { supported: true, ok: false, text: '查询失败：无法解析余额字段（接口可能已调整）' };
    return {
      supported: true,
      ok: true,
      currency: parsed.currency,
      amount: parsed.amount,
      text: `可用余额：${parsed.currency} ${parsed.amount}${parsed.detail ? `（${parsed.detail}）` : ''}`,
    };
  } catch (err) {
    return { supported: true, ok: false, text: `查询失败：${(err as Error)?.message || String(err)}`, error: (err as Error)?.message };
  }
}
