import { describe, expect, it } from 'vitest';
import type { ChatTarget, OrchestrationEvent, OrchestrationRequest } from '../src/core/types';
import { runOrchestration, type ModelCallInput, type ModelCaller } from '../src/core/orchestrator';

const names: Record<string, { providerName: string; model: string }> = {
  p1: { providerName: 'ModelOne', model: 'm1' },
  p2: { providerName: 'ModelTwo', model: 'm2' },
  p3: { providerName: 'ModelThree', model: 'm3' },
};
const describeTarget = (t: ChatTarget) => names[t.providerId] || { providerName: t.providerId, model: '' };

function collect() {
  const events: OrchestrationEvent[] = [];
  return { events, emit: (e: OrchestrationEvent) => events.push(e) };
}

function rec(requestId: string, partial: Partial<OrchestrationRequest>): OrchestrationRequest {
  return { requestId, mode: 'broadcast', prompt: '问题', targets: [], ...partial };
}

const t = (providerId: string): ChatTarget => ({ providerId });

describe('runOrchestration', () => {
  it('broadcast: sends the same prompt to all targets in parallel and streams deltas', async () => {
    const calls: ModelCallInput[] = [];
    let resolveBarrier!: () => void;
    let arrived = 0;
    const barrier = new Promise<void>((r) => (resolveBarrier = r));
    const caller: ModelCaller = async (input) => {
      calls.push(input);
      arrived++;
      if (arrived === 3) resolveBarrier();
      await barrier; // would deadlock if calls were sequential
      input.onDelta('你好');
      input.onDelta('，世界');
      return { text: '你好，世界', usage: { totalTokens: 4 }, ms: 12, model: input.target.providerId === 'p1' ? 'm1' : undefined };
    };
    const { events, emit } = collect();
    const results = await runOrchestration(rec('r1', { targets: [t('p1'), t('p2'), t('p3')] }), caller, emit, { describe: describeTarget });
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.messages[c.messages.length - 1].content === '问题')).toBe(true);
    expect(results).toHaveLength(3);
    expect(results.every((r) => r.text === '你好，世界' && r.chars === 5 && r.error === undefined)).toBe(true);
    expect(results[0].providerName).toBe('ModelOne');
    expect(results[0].label).toBe('ModelOne · m1');
    expect(results[1].model).toBe('m2');
    expect(events.filter((e) => e.type === 'start')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'done')).toHaveLength(3);
    expect(events.filter((e) => e.type === 'delta')).toHaveLength(6);
    expect(events[events.length - 1]).toMatchObject({ type: 'complete', aborted: false });
    // the complete event carries the same results
    const complete = events[events.length - 1] as Extract<OrchestrationEvent, { type: 'complete' }>;
    expect(complete.results).toHaveLength(3);
  });

  it('discussion: runs parallel answers then a host summary containing every answer', async () => {
    const calls: ModelCallInput[] = [];
    const caller: ModelCaller = async (input) => {
      calls.push(input);
      const text = input.stage === 'summary' ? '汇总结论' : `答案-${input.target.providerId}`;
      input.onDelta(text);
      return { text, ms: 5 };
    };
    const { events, emit } = collect();
    const results = await runOrchestration(
      rec('r2', { mode: 'discussion', targets: [t('p1'), t('p2')], host: t('p3') }),
      caller,
      emit,
      { describe: describeTarget },
    );
    expect(results).toHaveLength(3);
    expect(results.map((r) => r.stage)).toEqual(['answers', 'answers', 'summary']);
    expect(results[2].participant).toBe('host');
    expect(results[2].providerName).toBe('ModelThree');
    expect(results[2].text).toBe('汇总结论');
    const summaryCall = calls.find((c) => c.stage === 'summary')!;
    const summaryPrompt = summaryCall.messages.map((m) => m.content).join('\n');
    expect(summaryPrompt).toContain('答案-p1');
    expect(summaryPrompt).toContain('答案-p2');
    expect(summaryPrompt).toContain('问题');
    expect(events.some((e) => e.type === 'stage' && e.stage === 'summary')).toBe(true);
  });

  it('review: draft → parallel reviewers → reviser with all review feedback', async () => {
    const calls: ModelCallInput[] = [];
    const caller: ModelCaller = async (input) => {
      calls.push(input);
      const text = `${input.stage}:${input.participant}`;
      input.onDelta(text);
      return { text, ms: 3 };
    };
    const { events, emit } = collect();
    const results = await runOrchestration(
      rec('r3', {
        mode: 'review',
        draft: t('p1'),
        reviewers: [t('p2'), t('p3')],
        reviser: t('p1'),
      }),
      caller,
      emit,
      { describe: describeTarget },
    );
    expect(results.map((r) => [r.stage, r.participant])).toEqual([
      ['draft', 'draft'],
      ['review', 'review0'],
      ['review', 'review1'],
      ['revise', 'revise'],
    ]);
    const reviewCalls = calls.filter((c) => c.stage === 'review');
    expect(reviewCalls).toHaveLength(2);
    expect(reviewCalls[0].messages.map((m) => m.content).join('\n')).toContain('draft:draft');
    const reviseCall = calls.find((c) => c.stage === 'revise')!;
    const revisePrompt = reviseCall.messages.map((m) => m.content).join('\n');
    expect(revisePrompt).toContain('review:review0');
    expect(revisePrompt).toContain('review:review1');
    expect(events.some((e) => e.type === 'stage' && e.stage === 'revise')).toBe(true);
    // reviser defaults to draft when omitted
    const second = await runOrchestration(
      rec('r3b', { mode: 'review', draft: t('p2'), reviewers: [t('p1')] }),
      caller,
      collect().emit,
      { describe: describeTarget },
    );
    expect(second[second.length - 1].providerId).toBe('p2');
  });

  it('relay: passes each step output as context to the next step sequentially', async () => {
    const order: string[] = [];
    const calls: ModelCallInput[] = [];
    const caller: ModelCaller = async (input) => {
      order.push(input.participant);
      calls.push(input);
      await new Promise((r) => setTimeout(r, 5));
      const text = `step-output-${input.target.providerId}`;
      input.onDelta(text);
      return { text, ms: 1 };
    };
    const { emit } = collect();
    const results = await runOrchestration(rec('r4', { mode: 'relay', targets: [t('p1'), t('p2'), t('p3')] }), caller, emit, {
      describe: describeTarget,
    });
    expect(order).toEqual(['step0', 'step1', 'step2']);
    expect(calls[0].messages[calls[0].messages.length - 1].content).toBe('问题');
    expect(calls[1].messages.map((m) => m.content).join('\n')).toContain('step-output-p1');
    expect(calls[2].messages.map((m) => m.content).join('\n')).toContain('step-output-p2');
    expect(results.map((r) => r.text)).toEqual(['step-output-p1', 'step-output-p2', 'step-output-p3']);
  });

  it('records errors for failing participants without killing the others', async () => {
    const caller: ModelCaller = async (input) => {
      if (input.target.providerId === 'p2') throw new Error('HTTP 500 服务器错误');
      input.onDelta('ok');
      return { text: 'ok' };
    };
    const { events, emit } = collect();
    const results = await runOrchestration(rec('r5', { targets: [t('p1'), t('p2'), t('p3')] }), caller, emit, { describe: describeTarget });
    expect(results).toHaveLength(3);
    expect(results[1].error).toContain('HTTP 500');
    expect(results[0].text).toBe('ok');
    expect(results[2].text).toBe('ok');
    expect(events.filter((e) => e.type === 'error')).toHaveLength(1);
    expect(events[events.length - 1].type).toBe('complete');
  });

  it('abort: stops streaming and completes with aborted=true', async () => {
    const controller = new AbortController();
    const caller: ModelCaller = async (input) => {
      input.onDelta('部分');
      controller.abort();
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    };
    const { events, emit } = collect();
    const results = await runOrchestration(rec('r6', { targets: [t('p1')] }), caller, emit, {
      describe: describeTarget,
      signal: controller.signal,
    });
    expect(results[0].error).toBe('已取消');
    expect(events[events.length - 1]).toMatchObject({ type: 'complete', aborted: true });
  });

  it('includes the optional system prompt in first-round messages', async () => {
    const calls: ModelCallInput[] = [];
    const caller: ModelCaller = async (input) => {
      calls.push(input);
      return { text: 'x' };
    };
    await runOrchestration(rec('r7', { systemPrompt: '你是专家', targets: [t('p1')] }), caller, collect().emit, {
      describe: describeTarget,
    });
    expect(calls[0].messages[0]).toEqual({ role: 'system', content: '你是专家' });
  });
});
