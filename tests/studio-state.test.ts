import { describe, expect, it } from 'vitest';
import {
  buildConsensusPrompt,
  buildReportMarkdown,
  buildRetryRequest,
  clearStudioDraft,
  failedCardParticipants,
  loadStudioDraft,
  saveStudioDraft,
  STUDIO_DRAFT_KEY,
  type DraftStorage,
  type ReportRunLike,
} from '../src/renderer/lib/studio-state';
import { makeT } from '../src/renderer/i18n';
import type { AnswerRating } from '../src/core/types';

function fakeStorage(): DraftStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe('studio draft autosave', () => {
  it('saves, restores and clears the composer draft (survives view switch)', () => {
    const s = fakeStorage();
    expect(loadStudioDraft(s)).toBeNull();
    saveStudioDraft(s, { prompt: 'hello draft', systemPrompt: 'be brief' });
    expect(s.data.has(STUDIO_DRAFT_KEY)).toBe(true);
    expect(loadStudioDraft(s)).toMatchObject({ prompt: 'hello draft', systemPrompt: 'be brief' });
    // saving an empty draft clears the key
    saveStudioDraft(s, { prompt: '   ', systemPrompt: '' });
    expect(s.data.has(STUDIO_DRAFT_KEY)).toBe(false);
    saveStudioDraft(s, { prompt: 'again' });
    clearStudioDraft(s);
    expect(loadStudioDraft(s)).toBeNull();
  });

  it('tolerates corrupt storage / missing storage', () => {
    const s = fakeStorage();
    s.setItem(STUDIO_DRAFT_KEY, '{bad json');
    expect(loadStudioDraft(s)).toBeNull();
    expect(loadStudioDraft(null)).toBeNull();
    expect(() => saveStudioDraft(null, { prompt: 'x' })).not.toThrow();
    const throwing: DraftStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadStudioDraft(throwing)).toBeNull();
    expect(() => saveStudioDraft(throwing, { prompt: 'x' })).not.toThrow();
  });
});

describe('per-model retry state logic', () => {
  const cards = [
    { participant: 'p0', status: 'error', providerId: 'pr_a', providerName: 'A', model: 'gpt-4o', stage: 'broadcast', label: 'A · gpt-4o' },
    { participant: 'p1', status: 'done', providerId: 'pr_b', providerName: 'B', model: 'deepseek-chat', stage: 'broadcast', label: 'B · deepseek-chat', text: 'ok' },
    { participant: 'p2', status: 'error', providerId: 'pr_c', providerName: 'C', model: 'claude-sonnet-4', stage: 'broadcast', label: 'C · claude-sonnet-4' },
  ];

  it('collects only failed retryable participants', () => {
    expect(failedCardParticipants(cards)).toEqual(['p0', 'p2']);
    expect(failedCardParticipants(cards.map((c) => ({ ...c, status: 'error', providerId: '' })))).toEqual([]);
  });

  it('builds a single-target retry request that preserves exact provider + model identity', () => {
    const req = buildRetryRequest({ requestId: 'retry_1', prompt: 'question', systemPrompt: 'sys', card: { providerId: 'pr_c', model: 'claude-sonnet-4' } });
    expect(req.mode).toBe('broadcast');
    expect(req.targets).toEqual([{ providerId: 'pr_c', model: 'claude-sonnet-4' }]);
    expect(req.requestId).toBe('retry_1');
    expect(req.prompt).toBe('question');
    expect(req.systemPrompt).toBe('sys');
    expect(req.attachments).toBeUndefined();
    // empty model → undefined so endpoint default stays, never another active model
    expect(buildRetryRequest({ requestId: 'r2', prompt: 'p', card: { providerId: 'pr_a', model: '' } }).targets).toEqual([{ providerId: 'pr_a', model: undefined }]);
  });

  it('builds the one-click consensus / disagreements / unique insights prompt', () => {
    const p = buildConsensusPrompt('原始问题', [
      { label: 'A · gpt-4o', text: 'answer A' },
      { label: 'B · deepseek-chat', text: 'answer B' },
    ]);
    expect(p).toContain('原始问题');
    expect(p).toContain('answer A');
    expect(p).toContain('B · deepseek-chat');
    expect(p).toContain('共识');
    expect(p).toContain('分歧');
    expect(p).toContain('独特见解');
  });
});

describe('markdown comparison report with summary table', () => {
  const t = makeT('zh');
  const run: ReportRunLike = {
    requestId: 'req_1',
    mode: 'broadcast',
    prompt: 'compare this',
    startedAt: '2026-12-30T08:00:00.000Z',
    order: ['p0', 'p1', 'p2'],
    cards: {
      p0: { participant: 'p0', stage: 'broadcast', label: 'OpenAI · gpt-4o', providerName: 'OpenAI', model: 'gpt-4o', text: 'Answer zero', ms: 1234, chars: 11, usage: { totalTokens: 150 }, status: 'done' },
      p1: { participant: 'p1', stage: 'broadcast', label: 'DeepSeek · deepseek-chat', providerName: 'DeepSeek', model: 'deepseek-chat', text: '', ms: 500, status: 'error', error: 'HTTP 500' },
      p2: { participant: 'p2', stage: 'broadcast', label: 'Gemini · gemini-2.5-flash', providerName: 'Gemini', model: 'gemini-2.5-flash', text: 'Answer two', ms: 900, chars: 11, status: 'done', switchedFrom: 'Old' },
    },
  };
  const ratings: AnswerRating[] = [
    { id: 'rt1', runId: 'req_1', participant: 'p0', providerId: 'pr_1', providerName: 'OpenAI', model: 'gpt-4o', stage: 'broadcast', label: 'OpenAI · gpt-4o', mode: 'broadcast', prompt: 'q', text: 'a', stars: 5, favorite: true, tags: ['准确'], createdAt: '', updatedAt: '' },
  ];

  it('places a clean summary table (Model | Latency | Tokens | Rating | Status) at the top', () => {
    const md = buildReportMarkdown(run, { t, lang: 'zh', ratings });
    const lines = md.split('\n');
    const tableHeaderIdx = lines.findIndex((l) => l.startsWith('| # | Model |'));
    expect(tableHeaderIdx).toBeGreaterThan(0);
    expect(tableHeaderIdx).toBeLessThan(lines.findIndex((l) => l.startsWith('## 1.')));
    expect(lines[tableHeaderIdx]).toBe('| # | Model | 耗时 | Tokens | 评分 | 状态 |');
    const rows = lines.slice(tableHeaderIdx + 2, tableHeaderIdx + 5);
    expect(rows[0]).toContain('OpenAI · gpt-4o');
    expect(rows[0]).toContain('1.23s');
    expect(rows[0]).toContain('150');
    expect(rows[0]).toContain('⭐ 5/5');
    expect(rows[0]).toContain('收藏');
    expect(rows[0]).toContain('准确');
    expect(rows[0]).toContain('完成');
    // missing usage → em dash (never 0); error status
    expect(rows[1]).toContain('—');
    expect(rows[1]).toContain('失败');
    expect(md).toContain('Answer two');
  });

  it('includes rating lines and switched-from notes in the detail sections', () => {
    const md = buildReportMarkdown(run, { t, lang: 'zh', ratings });
    expect(md).toContain('> 评分: ⭐ 5/5 · 收藏 · 标签: 准确');
    expect(md).toContain('已从「Old」自动切换至「Gemini」');
    expect(md).toContain('**失败**: HTTP 500');
  });
});
