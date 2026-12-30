import type { AnswerRating, ChatAttachment, ModeId, OrchestrationRequest } from '../../core/types';

/** Pure helpers for Studio draft autosave, per-model retry, consensus summary and comparison export (v0.3). */

export const STUDIO_DRAFT_KEY = 'agentdeck.studio.draft.v1';

export interface StudioDraft {
  prompt: string;
  systemPrompt?: string;
  updatedAt?: string;
}

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function loadStudioDraft(storage: DraftStorage | null | undefined): StudioDraft | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STUDIO_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StudioDraft>;
    const prompt = typeof parsed.prompt === 'string' ? parsed.prompt : '';
    const systemPrompt = typeof parsed.systemPrompt === 'string' ? parsed.systemPrompt : '';
    if (!prompt.trim() && !systemPrompt.trim()) return null;
    return { prompt, systemPrompt, updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : undefined };
  } catch {
    return null;
  }
}

export function saveStudioDraft(storage: DraftStorage | null | undefined, draft: StudioDraft): void {
  if (!storage) return;
  try {
    if (!draft.prompt.trim() && !(draft.systemPrompt || '').trim()) {
      storage.removeItem(STUDIO_DRAFT_KEY);
      return;
    }
    storage.setItem(STUDIO_DRAFT_KEY, JSON.stringify({ prompt: draft.prompt, systemPrompt: draft.systemPrompt || '', updatedAt: new Date().toISOString() }));
  } catch {
    /* storage unavailable / quota exceeded — draft autosave is best-effort */
  }
}

export function clearStudioDraft(storage: DraftStorage | null | undefined): void {
  if (!storage) return;
  try {
    storage.removeItem(STUDIO_DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

export interface RetryCardLike {
  participant: string;
  status: string;
  providerId: string;
  providerName: string;
  model: string;
  stage: string;
  label: string;
  text?: string;
}

/** Participants of failed cards that have a providerId (retryable). */
export function failedCardParticipants(cards: RetryCardLike[]): string[] {
  return cards.filter((c) => c.status === 'error' && !!c.providerId).map((c) => c.participant);
}

/** Build a single-target retry request that preserves the failed card's exact provider + model identity. */
export function buildRetryRequest(opts: {
  requestId: string;
  prompt: string;
  systemPrompt?: string;
  attachments?: ChatAttachment[];
  card: { providerId: string; model: string };
  mode?: ModeId;
}): OrchestrationRequest {
  const req: OrchestrationRequest = {
    requestId: opts.requestId,
    // Single-target broadcast guarantees we only re-run this exact model/endpoint.
    mode: 'broadcast',
    prompt: opts.prompt,
    targets: [{ providerId: opts.card.providerId, model: opts.card.model || undefined }],
  };
  if (opts.systemPrompt && opts.systemPrompt.trim()) req.systemPrompt = opts.systemPrompt.trim();
  if (opts.attachments && opts.attachments.length > 0) req.attachments = opts.attachments;
  return req;
}

/** One-click consensus / disagreements / unique insights prompt across current broadcast results. */
export function buildConsensusPrompt(prompt: string, answers: Array<{ label: string; text: string }>): string {
  const body = answers.map((a, i) => `【回答 ${i + 1} · ${a.label}】\n${a.text}`).join('\n\n---\n\n');
  return (
    `原始问题：\n${prompt}\n\n以下是多个模型的回答：\n\n${body}\n\n` +
    '请汇总这些回答，使用 Markdown 输出，结构必须包含：\n' +
    '1. **共识**：各模型一致认同的结论（列出关键点）\n' +
    '2. **分歧**：模型之间不一致的地方，并说明哪种说法更可信及理由\n' +
    '3. **独特见解**：只有个别模型提到但有价值的观点或信息\n' +
    '4. **最终建议**：综合后的简明答案'
  );
}

export interface ReportCardLike {
  participant: string;
  stage: string;
  label: string;
  providerName: string;
  model: string;
  text: string;
  ms?: number;
  chars?: number;
  usage?: { totalTokens?: number; promptTokens?: number; completionTokens?: number };
  status?: string;
  error?: string;
  switchedFrom?: string;
}

export interface ReportRunLike {
  requestId: string;
  mode: string;
  prompt: string;
  startedAt: string;
  order: string[];
  cards: Record<string, ReportCardLike>;
}

type T = (key: string, vars?: Record<string, string | number>) => string;

function fmtLatency(ms: number | undefined): string {
  if (ms === undefined) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function statusLabel(card: ReportCardLike, t: T): string {
  if (card.error || card.status === 'error') return t('studio.card.error');
  if (card.status === 'done') return t('studio.card.done');
  if (card.status === 'streaming') return t('studio.card.streaming');
  return t('studio.card.pending');
}

/** Markdown comparison report with a clean summary table (Model | Latency | Tokens | Rating | Status) at the top. */
export function buildReportMarkdown(run: ReportRunLike, opts: { t: T; lang: 'zh' | 'en'; ratings?: AnswerRating[]; timeLabel?: string }): string {
  const { t, lang } = opts;
  const ratings = opts.ratings || [];
  const L = (zh: string, en: string) => (lang === 'en' ? en : zh);
  const lines: string[] = [];
  lines.push(`# ${t('studio.report.title')}`);
  lines.push('');
  lines.push(`- ${L('时间', 'Time')}: ${opts.timeLabel || run.startedAt}`);
  lines.push(`- ${L('模式', 'Mode')}: ${t(`studio.mode.${run.mode}.name`)}`);
  lines.push(`- ${L('提示词', 'Prompt')}:`);
  lines.push('');
  lines.push('> ' + run.prompt.split('\n').join('\n> '));
  lines.push('');

  // ---- summary comparison table ----
  lines.push(`## ${L('对比总览', 'Comparison Summary')}`);
  lines.push('');
  lines.push(`| # | Model | ${L('耗时', 'Latency')} | Tokens | ${L('评分', 'Rating')} | ${L('状态', 'Status')} |`);
  lines.push('| --- | --- | --- | --- | --- | --- |');
  run.order.forEach((pid, idx) => {
    const c = run.cards[pid];
    if (!c) return;
    const rt = ratings.find((r) => r.runId === run.requestId && r.participant === pid);
    let ratingText = '—';
    if (rt && (rt.stars > 0 || rt.favorite || rt.tags.length > 0)) {
      const bits: string[] = [];
      if (rt.stars > 0) bits.push(`⭐ ${rt.stars}/5`);
      if (rt.favorite) bits.push(L('收藏', 'fav'));
      if (rt.tags.length) bits.push(rt.tags.join(', '));
      ratingText = bits.join(' ');
    }
    const modelCell = `${c.label || c.providerName}${c.model && !String(c.label || '').includes(c.model) ? ` · ${c.model}` : ''}`.replace(/\|/g, '/');
    const tokens = c.usage?.totalTokens !== undefined ? String(c.usage.totalTokens) : '—';
    lines.push(`| ${idx + 1} | ${modelCell} | ${fmtLatency(c.ms)} | ${tokens} | ${ratingText} | ${statusLabel(c, t)} |`);
  });
  lines.push('');
  lines.push('---');
  lines.push('');

  // ---- detailed sections ----
  run.order.forEach((pid, idx) => {
    const c = run.cards[pid];
    if (!c) return;
    lines.push(`## ${idx + 1}. ${c.label}`);
    lines.push('');
    const meta: string[] = [];
    if (c.ms !== undefined) meta.push(fmtLatency(c.ms));
    if (c.chars !== undefined) meta.push(`${c.chars} ${t('common.characters')}`);
    if (c.usage?.totalTokens) meta.push(`Tokens ${c.usage.totalTokens}`);
    if (meta.length) {
      lines.push(`*${meta.join(' · ')}*`);
      lines.push('');
    }
    if (c.switchedFrom) {
      lines.push(`> ${t('image.switched', { from: c.switchedFrom, to: c.providerName })}`);
      lines.push('');
    }
    const rt = ratings.find((r) => r.runId === run.requestId && r.participant === pid);
    if (rt && (rt.stars > 0 || rt.favorite || rt.tags.length > 0)) {
      const parts: string[] = [];
      if (rt.stars > 0) parts.push(`⭐ ${rt.stars}/5`);
      if (rt.favorite) parts.push(L('收藏', 'favorite'));
      if (rt.tags.length > 0) parts.push(`${L('标签', 'tags')}: ${rt.tags.join(', ')}`);
      lines.push(`> ${L('评分', 'Rating')}: ${parts.join(' · ')}`);
      lines.push('');
    }
    if (c.error) {
      lines.push(`**${t('studio.card.error')}**: ${c.error}`);
    } else {
      lines.push(c.text || '');
    }
    lines.push('');
    lines.push('---');
    lines.push('');
  });
  return lines.join('\n');
}
