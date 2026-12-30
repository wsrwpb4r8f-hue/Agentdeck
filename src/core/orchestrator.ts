import type { ChatAttachment, ChatMessage, ChatResult, ChatTarget, OrchestrationEvent, OrchestrationRequest, TokenUsage } from './types';
import { buildUserMessages } from './attachments';

export interface ModelCallInput {
  stage: string;
  participant: string;
  label: string;
  target: ChatTarget;
  messages: ChatMessage[];
  signal?: AbortSignal;
  onDelta: (delta: string) => void;
  /** v0.4: streaming reasoning/thinking trace (kept separate from the answer). */
  onReasoning?: (delta: string) => void;
}

export interface ModelCallOutput {
  text: string;
  usage?: TokenUsage;
  ms?: number;
  model?: string;
  providerName?: string;
  /** If the failover engine switched endpoints, id/name of the original provider. */
  switchedFrom?: string;
  /** v0.4: reasoning trace + streaming metrics + PII summary + routing info. */
  reasoningText?: string;
  ttftMs?: number | null;
  tps?: number | null;
  tpsSource?: 'usage' | 'char_estimate' | 'unavailable';
  charsPerSec?: number | null;
  pii?: { total: number; counts: Record<string, number> };
  route?: ChatResult['route'];
}

export type ModelCaller = (input: ModelCallInput) => Promise<ModelCallOutput>;

export type EmitFn = (event: OrchestrationEvent) => void;

export interface TargetDescriptor {
  providerName: string;
  model: string;
}

export interface OrchestrationOptions {
  signal?: AbortSignal;
  describe?: (target: ChatTarget) => TargetDescriptor;
}

function isAbortError(err: unknown): boolean {
  const e = err as { name?: string; message?: string };
  return e?.name === 'AbortError' || /aborted|已取消/i.test(e?.message || '');
}

function charCount(text: string): number {
  return Array.from(text).length;
}

function baseMessages(prompt: string, systemPrompt?: string, attachments?: ChatAttachment[]): ChatMessage[] {
  return buildUserMessages(prompt, systemPrompt, attachments);
}

export function buildDiscussionSummaryMessages(prompt: string, answers: Array<{ label: string; text: string }>): ChatMessage[] {
  const body = answers.map((a, i) => `【回答 ${i + 1} · ${a.label}】\n${a.text}`).join('\n\n---\n\n');
  return [
    {
      role: 'system',
      content:
        '你是一场多模型圆桌讨论的主持人。请客观、精炼地汇总各模型的回答，不要新增未经讨论的事实。使用 Markdown 输出。',
    },
    {
      role: 'user',
      content:
        `原始问题：\n${prompt}\n\n以下是各模型的独立回答：\n\n${body}\n\n` +
        '请按以下结构输出总结：\n1. 共识结论\n2. 主要分歧（并指出哪种说法更可信及理由）\n3. 遗漏、风险或需要注意的前提\n4. 综合建议 / 最终答案',
    },
  ];
}

export function buildReviewerMessages(prompt: string, draft: string): ChatMessage[] {
  return [
    {
      role: 'system',
      content: '你是一位严格但建设性的评审专家。请按维度打分并给出可执行的修改意见，使用 Markdown 输出。',
    },
    {
      role: 'user',
      content:
        `原始任务：\n${prompt}\n\n待评审的初稿：\n${draft}\n\n` +
        '请从「正确性、完整性、可执行性、表达清晰度」四个维度各给出 1-10 分，列出必须修改的问题（按严重程度排序）与具体修改建议，最后用一句话给出总体评分与是否可以通过。',
    },
  ];
}

export function buildReviserMessages(prompt: string, draft: string, reviews: Array<{ label: string; text: string }>): ChatMessage[] {
  const reviewText = reviews.map((r, i) => `【评审 ${i + 1} · ${r.label}】\n${r.text}`).join('\n\n---\n\n');
  return [
    {
      role: 'system',
      content: '你是最终修订者。请认真吸收评审意见，保留初稿中正确的部分，修正所有被指出的问题，输出可以直接交付的终稿。',
    },
    {
      role: 'user',
      content:
        `原始任务：\n${prompt}\n\n初稿：\n${draft}\n\n评审意见：\n${reviewText}\n\n` +
        '请输出修订后的终稿（完整内容，不要只给修改片段），并在文末用 3 条要点说明你采纳了哪些关键评审意见。',
    },
  ];
}

export function buildRelayMessages(prompt: string, previous: { label: string; text: string } | null, stepIndex: number): ChatMessage[] {
  if (!previous) return baseMessages(prompt);
  return [
    {
      role: 'system',
      content: '你是接力协作中的第 ' + (stepIndex + 1) + ' 位专家。请基于上一步的输出继续推进，不要简单复述。',
    },
    {
      role: 'user',
      content:
        `原始任务：\n${prompt}\n\n上一步（${previous.label}）的输出：\n${previous.text}\n\n` +
        '请在此基础上继续推进：检查、纠错、补充遗漏并完善结果，输出更新后的完整内容（而不是只写增量）。',
    },
  ];
}

/**
 * Orchestrate the 4 collaboration modes on top of an injected ModelCaller:
 * - broadcast: one prompt to all targets in parallel
 * - discussion: parallel answers, then a host model summarizes and cross-reviews
 * - review: draft → parallel reviewers → reviser produces the final version
 * - relay: sequential chain where each step builds on the previous output
 */
export async function runOrchestration(
  request: OrchestrationRequest,
  caller: ModelCaller,
  emit: EmitFn,
  opts: OrchestrationOptions = {},
): Promise<ChatResult[]> {
  const signal = opts.signal;
  const results: ChatResult[] = [];
  const describe = (t: ChatTarget): TargetDescriptor => {
    const d = opts.describe?.(t);
    return { providerName: d?.providerName || t.providerId, model: d?.model || t.model || '' };
  };

  const runOne = async (stage: string, participant: string, target: ChatTarget, messages: ChatMessage[], labelOverride?: string): Promise<ChatResult> => {
    const desc = describe(target);
    const label = labelOverride || (desc.model ? `${desc.providerName} · ${desc.model}` : desc.providerName);
    emit({
      requestId: request.requestId,
      type: 'start',
      stage,
      participant,
      label,
      providerId: target.providerId,
      providerName: desc.providerName,
      model: desc.model,
    });
    const started = Date.now();
    let acc = '';
    let reasoningAcc = '';
    try {
      const out = await caller({
        stage,
        participant,
        label,
        target,
        messages,
        signal,
        onDelta: (delta: string) => {
          if (!delta) return;
          acc += delta;
          emit({ requestId: request.requestId, type: 'delta', stage, participant, text: delta });
        },
        onReasoning: (delta: string) => {
          if (!delta) return;
          reasoningAcc += delta;
          emit({ requestId: request.requestId, type: 'reasoning', stage, participant, text: delta });
        },
      });
      const text = out.text || acc;
      const reasoningText = out.reasoningText || reasoningAcc || undefined;
      const result: ChatResult = {
        stage,
        participant,
        providerId: target.providerId,
        providerName: out.providerName || desc.providerName,
        model: out.model || desc.model,
        label: labelOverride || `${out.providerName || desc.providerName}${out.model || desc.model ? ` · ${out.model || desc.model}` : ''}`,
        text,
        ms: typeof out.ms === 'number' ? out.ms : Date.now() - started,
        chars: charCount(text),
        usage: out.usage,
        switchedFrom: out.switchedFrom,
        ...(reasoningText ? { reasoningText } : {}),
        ...(out.ttftMs !== undefined ? { ttftMs: out.ttftMs } : {}),
        ...(out.tps !== undefined ? { tps: out.tps } : {}),
        ...(out.tpsSource ? { tpsSource: out.tpsSource } : {}),
        ...(out.charsPerSec !== undefined ? { charsPerSec: out.charsPerSec } : {}),
        ...(out.pii ? { pii: out.pii } : {}),
        ...(out.route ? { route: out.route } : {}),
      };
      emit({ requestId: request.requestId, type: 'done', result });
      return result;
    } catch (err) {
      const message = isAbortError(err) || signal?.aborted ? '已取消' : (err as Error)?.message || String(err);
      const result: ChatResult = {
        stage,
        participant,
        providerId: target.providerId,
        providerName: desc.providerName,
        model: desc.model,
        label,
        text: acc,
        ms: Date.now() - started,
        chars: charCount(acc),
        error: message,
      };
      emit({ requestId: request.requestId, type: 'error', stage, participant, label, message });
      return result;
    }
  };

  const mode = request.mode;
  try {
    if (mode === 'broadcast') {
      emit({ requestId: request.requestId, type: 'stage', stage: 'broadcast', title: '一键群发' });
      const targets = request.targets;
      const rs = await Promise.all(
        targets.map((t, i) => runOne('broadcast', `p${i}`, t, baseMessages(request.prompt, request.systemPrompt, request.attachments))),
      );
      results.push(...rs);
    } else if (mode === 'discussion') {
      emit({ requestId: request.requestId, type: 'stage', stage: 'answers', title: '并行回答' });
      const targets = request.targets;
      const answers = await Promise.all(
        targets.map((t, i) => runOne('answers', `p${i}`, t, baseMessages(request.prompt, request.systemPrompt, request.attachments))),
      );
      results.push(...answers);
      const ok = answers.filter((r) => !r.error && r.text.trim().length > 0);
      if (ok.length > 0 && !signal?.aborted) {
        const host = request.host || targets[0];
        emit({ requestId: request.requestId, type: 'stage', stage: 'summary', title: '主持总结' });
        const hostDesc = describe(host);
        const summary = await runOne(
          'summary',
          'host',
          host,
          buildDiscussionSummaryMessages(request.prompt, ok.map((r) => ({ label: r.label, text: r.text }))),
          `${hostDesc.providerName}${hostDesc.model ? ` · ${hostDesc.model}` : ''} · 主持总结`,
        );
        results.push(summary);
      }
    } else if (mode === 'review') {
      const draftTarget = request.draft || request.targets[0];
      if (!draftTarget) throw new Error('评审流需要至少一个主答模型');
      emit({ requestId: request.requestId, type: 'stage', stage: 'draft', title: '主答初稿' });
      const draft = await runOne('draft', 'draft', draftTarget, baseMessages(request.prompt, request.systemPrompt, request.attachments), undefined);
      results.push(draft);
      if (!draft.error && draft.text.trim().length > 0 && !signal?.aborted) {
        const reviewers = (request.reviewers && request.reviewers.length > 0 ? request.reviewers : request.targets.slice(1)).filter(Boolean);
        if (reviewers.length > 0) {
          emit({ requestId: request.requestId, type: 'stage', stage: 'review', title: '评审打分' });
          const reviews = await Promise.all(
            reviewers.map((t, i) => runOne('review', `review${i}`, t, buildReviewerMessages(request.prompt, draft.text))),
          );
          results.push(...reviews);
          const okReviews = reviews.filter((r) => !r.error && r.text.trim().length > 0);
          if (okReviews.length > 0 && !signal?.aborted) {
            const reviser = request.reviser || draftTarget;
            emit({ requestId: request.requestId, type: 'stage', stage: 'revise', title: '修订终稿' });
            const revised = await runOne(
              'revise',
              'revise',
              reviser,
              buildReviserMessages(
                request.prompt,
                draft.text,
                okReviews.map((r) => ({ label: r.label, text: r.text })),
              ),
            );
            results.push(revised);
          }
        }
      }
    } else if (mode === 'relay') {
      const chain = request.targets;
      if (chain.length === 0) throw new Error('A2A 接力需要至少一个模型');
      emit({ requestId: request.requestId, type: 'stage', stage: 'relay', title: 'A2A 接力' });
      let previous: { label: string; text: string } | null = null;
      for (let i = 0; i < chain.length; i++) {
        if (signal?.aborted) break;
        const messages: ChatMessage[] = previous
          ? buildRelayMessages(request.prompt, previous, i)
          : baseMessages(request.prompt, request.systemPrompt, request.attachments);
        const r = await runOne('relay', `step${i}`, chain[i], messages);
        results.push(r);
        if (r.error || !r.text.trim()) break;
        previous = { label: r.label, text: r.text };
      }
    }
  } catch (err) {
    if (!isAbortError(err)) {
      emit({
        requestId: request.requestId,
        type: 'error',
        stage: mode,
        participant: 'orchestrator',
        label: '编排器',
        message: (err as Error)?.message || String(err),
      });
    }
  }

  emit({ requestId: request.requestId, type: 'complete', results, aborted: signal?.aborted === true });
  return results;
}
