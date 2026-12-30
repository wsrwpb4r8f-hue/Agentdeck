// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDefaultData } from '../src/core/store';
import type { AppData } from '../src/core/types';

const data: AppData = createDefaultData();
data.accounts.push(
  {
    id: 'acc_muse1',
    name: 'Muse 主力',
    platformId: 'muse',
    platformName: 'Muse',
    url: 'https://muse.ai',
    group: '主组',
    tags: ['主力'],
    proxy: 'http://user:pass@127.0.0.1:7890',
    quotaRemaining: 80,
    quotaTotal: 100,
    quotaUnit: '次',
    quotaResetAt: new Date(Date.now() + 3600_000).toISOString(),
    priority: true,
    note: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
  {
    id: 'acc_muse2',
    name: 'Muse 小号',
    platformId: 'muse',
    platformName: 'Muse',
    url: 'https://muse.ai',
    group: '',
    tags: [],
    proxy: '',
    quotaRemaining: 10,
    quotaTotal: 100,
    quotaUnit: '次',
    quotaResetAt: null,
    priority: false,
    note: '',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
  },
);
data.providers.push({
  id: 'pr_1',
  name: 'OpenAI 测试端点',
  presetId: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  apiKey: 'sk-smoke-test',
  model: 'gpt-4o-mini',
  group: '',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
});
data.notes.push({ id: 'note_1', title: '欢迎笔记', content: '**你好**', source: 'AgentDeck', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
data.imageTasks.push({ id: 'imt_1', mode: 'web', prompt: '一只猫', channelName: 'Muse · Web', accountId: 'acc_muse1', accountName: 'Muse 主力', status: 'opened_web', createdAt: '2026-12-01T00:00:00.000Z' });

const quotaSummary = [
  {
    platformId: 'muse',
    platformName: 'Muse',
    platformNameEn: 'Muse · Meta',
    color: '#7c5cff',
    accountCount: 2,
    usableCount: 2,
    lowCount: 1,
    emptyCount: 0,
    dueCount: 0,
    unknownCount: 0,
    totalRemaining: 90,
    totalCapacity: 200,
    percent: 45,
    unit: '次',
    nextResetAt: data.accounts[0].quotaResetAt,
    nextResetMs: 3600_000,
    accounts: [
      {
        accountId: 'acc_muse1',
        name: 'Muse 主力',
        platformId: 'muse',
        platformName: 'Muse',
        group: '主组',
        tags: ['主力'],
        priority: true,
        disabled: false,
        quota: { state: 'ok', percent: 80, remaining: 80, total: 100, unit: '次', resetAt: data.accounts[0].quotaResetAt, msToReset: 3600_000, usable: true, cooldownActive: false },
      },
      {
        accountId: 'acc_muse2',
        name: 'Muse 小号',
        platformId: 'muse',
        platformName: 'Muse',
        group: '',
        tags: [],
        priority: false,
        disabled: false,
        quota: { state: 'low', percent: 10, remaining: 10, total: 100, unit: '次', resetAt: null, msToReset: null, usable: true, cooldownActive: false },
      },
    ],
  },
];

const mcpStatus = {
  running: false,
  port: 17861,
  url: 'http://127.0.0.1:17861/mcp',
  token: data.settings.mcpToken,
  tools: [
    { name: 'agentdeck_list_accounts', description: 'list accounts' },
    { name: 'agentdeck_quota_fusion', description: 'quota' },
  ],
};

const emptyViewState = { accountId: null, url: '', title: '', loading: false, canGoBack: false, canGoForward: false };

let root: Root;
let container: HTMLDivElement;

async function flush(ms = 20) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

function clickByText(text: string) {
  const btn = Array.from(container.querySelectorAll('button')).find((b) => (b.textContent || '').includes(text));
  if (!btn) throw new Error(`button not found: ${text}`);
  btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

beforeAll(async () => {
  (window as unknown as { agentdeck: unknown }).agentdeck = {
    isElectron: true,
    dispatch: async (type: string) => {
      if (type === 'state.get') {
        return {
          state: data,
          info: { version: '0.4.0', dataFile: '/tmp/agentdeck.json', imagesDir: '/tmp/images', isElectron: true, platform: 'linux' },
          mcp: mcpStatus,
          quotaSummary,
        };
      }
      return { ok: true };
    },
    onChatEvent: () => () => undefined,
    onOpenAccount: () => () => undefined,
    onOpenPalette: () => () => undefined,
    notify: async () => ({ ok: true }),
    accountView: {
      open: async () => emptyViewState,
      closeActive: async () => emptyViewState,
      setBounds: async () => undefined,
      nav: async () => emptyViewState,
      state: async () => emptyViewState,
      onState: () => () => undefined,
      onError: () => () => undefined,
      openWindow: async () => ({ ok: true }),
      clearSession: async () => ({ ok: true }),
      importCookies: async () => ({ ok: true, imported: 0, failed: 0, rejected: 0, filtered: 0, warnings: [], format: 'json-array' }),
      exportCookies: async () => ({ ok: true, count: 0, json: '[]' }),
      cookieCount: async () => ({ ok: true, count: 0 }),
    },
    clipboardWrite: async () => ({ ok: true }),
    openExternal: async () => ({ ok: true }),
    showItemInFolder: async () => ({ ok: true }),
    openPath: async () => ({ ok: true }),
  };
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
    onchange: null,
  })) as unknown as typeof window.matchMedia;
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const { default: App } = await import('../src/renderer/App');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(App));
  });
  await flush(50);
});

afterAll(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe('renderer smoke test (all 6 views mount without crashing)', () => {
  it('renders the quota overview with fused platform data', () => {
    const text = container.textContent || '';
    expect(text).toContain('AgentDeck');
    expect(text).toContain('额度总览');
    expect(text).toContain('Muse 主力');
    expect(text).toContain('Muse 小号');
    expect(text).toContain('90');
    expect(text).toContain('45%');
    // auto-switch controls exist
    expect(container.querySelectorAll('select').length).toBeGreaterThan(0);
  });

  it('renders the accounts view with cards and actions', async () => {
    await act(async () => {
      clickByText('账号工作台');
    });
    await flush();
    const text = container.textContent || '';
    expect(text).toContain('Muse 主力');
    expect(text).toContain('打开网页');
    expect(text).toContain('Muse 小号');
    expect(text).toContain('低额度');
  });

  it('renders the account edit modal and closes it', async () => {
    await act(async () => {
      clickByText('新增账号');
    });
    await flush();
    expect(document.body.textContent).toContain('新增账号');
    expect(document.body.textContent).toContain('隔离 Session 分区');
    const closeBtn = document.body.querySelector('.modal-head button');
    expect(closeBtn).toBeTruthy();
    await act(async () => {
      closeBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await flush();
    expect(document.body.querySelector('.modal')).toBeNull();
  });

  it('renders the studio (chat + image + endpoints tabs)', async () => {
    await act(async () => {
      clickByText('创作工作台');
    });
    await flush();
    let text = container.textContent || '';
    expect(text).toContain('一键群发');
    expect(text).toContain('并行讨论');
    expect(text).toContain('评审流');
    expect(text).toContain('A2A 接力');
    expect(text).toContain('OpenAI 测试端点');
    await act(async () => {
      clickByText('生图工坊');
    });
    await flush();
    text = container.textContent || '';
    expect(text).toContain('开始生图');
    expect(text).toContain('网页额度生图');
    await act(async () => {
      clickByText('端点管理');
    });
    await flush();
    text = container.textContent || '';
    expect(text).toContain('API 文本端点');
    expect(text).toContain('OpenAI 测试端点');
  });

  it('renders templates view with built-in templates', async () => {
    await act(async () => {
      clickByText('提示词模板');
    });
    await flush();
    const text = container.textContent || '';
    expect(text).toContain('比价排雷');
    expect(text).toContain('代码评审');
    expect(text).toContain('文档总结');
  });

  it('renders notes view with autosave editor', async () => {
    await act(async () => {
      clickByText('笔记');
    });
    await flush();
    const text = container.textContent || '';
    expect(text).toContain('欢迎笔记');
    expect(container.querySelector('textarea')).toBeTruthy();
  });

  it('renders settings view including MCP, backup, shortcut, sync, plugins and diagnostics', async () => {
    await act(async () => {
      clickByText('设置');
    });
    await flush();
    const text = container.textContent || '';
    expect(text).toContain('本地 MCP Server');
    expect(text).toContain('备份与恢复');
    expect(text).toContain('额度与自动切号');
    expect(text).toContain('http://127.0.0.1:17861/mcp');
    expect(text).toContain('全局快捷键');
    expect(text).toContain('端到端加密云同步');
    expect(text).toContain('本地插件');
    expect(text).toContain('导出脱敏诊断包');
  });

  it('renders the new v0.2 / v0.3 views (usage, video canvas, schedules)', async () => {
    await act(async () => {
      clickByText('用量账本');
    });
    await flush();
    expect(container.textContent || '').toContain('本地价格表');
    expect(container.textContent || '').toContain('预算与告警');

    await act(async () => {
      clickByText('视频画布');
    });
    await flush();
    expect(container.textContent || '').toContain('添加分镜');
    expect(container.textContent || '').toContain('视频通道');

    await act(async () => {
      clickByText('定时任务');
    });
    await flush();
    expect(container.textContent || '').toContain('运行历史');
    expect(container.textContent || '').toContain('新建定时任务');
  });

  it('opens the command palette with Ctrl/Cmd+K and searches commands', async () => {
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    await flush(30);
    const input = document.body.querySelector('.palette-input') as HTMLInputElement | null;
    expect(input).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input, 'Muse');
      input!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await flush(30);
    expect(document.body.textContent || '').toContain('Muse');
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush(30);
    expect(document.body.querySelector('.palette')).toBeNull();
  });
});
