import { afterEach, describe, expect, it } from 'vitest';
import { computeNextRun, executeScheduledTask, isDue, normalizeRule, parseDailyTime, type SchedulerDeps } from '../src/core/scheduler';
import type { ScheduledTask } from '../src/core/types';
import { addProvider, cleanupHosts, createMockFetch, makeHost, sseRes } from './helpers';

afterEach(async () => {
  await cleanupHosts();
});

function task(partial: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: 'sch_1',
    name: 'Daily Brief',
    prompt: '请总结：{{input}}',
    input: '今日新闻',
    systemPrompt: 'be concise',
    providerIds: ['pr_1'],
    mode: 'broadcast',
    rule: { type: 'daily', time: '09:00' },
    enabled: true,
    createdAt: '2026-12-01T00:00:00Z',
    updatedAt: '2026-12-01T00:00:00Z',
    lastRunAt: null,
    nextRunAt: null,
    ...partial,
  };
}

describe('scheduler math (controllable clock)', () => {
  it('parses and validates daily HH:MM times and rules', () => {
    expect(parseDailyTime('09:05')).toEqual({ h: 9, m: 5 });
    expect(parseDailyTime('23:59')).toEqual({ h: 23, m: 59 });
    expect(parseDailyTime('24:00')).toBeNull();
    expect(parseDailyTime('9')).toBeNull();
    expect(normalizeRule({ type: 'interval', minutes: 15 })).toEqual({ ok: true, rule: { type: 'interval', minutes: 15 } });
    expect(normalizeRule({ type: 'interval', minutes: 0 }).ok).toBe(false);
    expect(normalizeRule({ type: 'interval', minutes: 99999 }).ok).toBe(false);
    expect(normalizeRule({ type: 'daily', time: '7:05' })).toEqual({ ok: true, rule: { type: 'daily', time: '07:05' } });
    expect(normalizeRule({ type: 'daily', time: 'bad' }).ok).toBe(false);
    expect(normalizeRule({ type: 'weekly' }).ok).toBe(false);
  });

  it('computes next run for interval and daily rules relative to a given time', () => {
    const from = new Date(2026, 11, 30, 8, 30, 0, 0); // local 08:30
    expect(computeNextRun({ enabled: true, rule: { type: 'daily', time: '09:00' } }, from)).toBe(new Date(2026, 11, 30, 9, 0, 0, 0).toISOString());
    expect(computeNextRun({ enabled: true, rule: { type: 'daily', time: '08:00' } }, from)).toBe(new Date(2026, 11, 31, 8, 0, 0, 0).toISOString());
    expect(computeNextRun({ enabled: true, rule: { type: 'interval', minutes: 30 } }, from)).toBe(new Date(from.getTime() + 30 * 60_000).toISOString());
    expect(computeNextRun({ enabled: false, rule: { type: 'interval', minutes: 30 } }, from)).toBeNull();
    expect(computeNextRun({ enabled: true, rule: { type: 'interval', minutes: 0 } }, from)).toBeNull();
  });

  it('isDue only when enabled and nextRunAt <= now', () => {
    const now = new Date('2026-12-30T09:00:00Z');
    expect(isDue({ enabled: true, nextRunAt: '2026-12-30T08:59:59Z' }, now)).toBe(true);
    expect(isDue({ enabled: true, nextRunAt: '2026-12-30T09:00:01Z' }, now)).toBe(false);
    expect(isDue({ enabled: false, nextRunAt: '2026-12-30T08:00:00Z' }, now)).toBe(false);
    expect(isDue({ enabled: true, nextRunAt: null }, now)).toBe(false);
  });
});

describe('executeScheduledTask (injected deps)', () => {
  it('renders the prompt template, broadcasts, saves a note and reports results/errors', async () => {
    const notes: Array<{ title: string; content: string; source: string }> = [];
    const deps: SchedulerDeps = {
      now: () => new Date('2026-12-30T09:00:00Z'),
      makeId: () => 'run_1',
      resolveProviderIds: () => ['pr_1', 'pr_2'],
      runBroadcast: async (args) => {
        expect(args.prompt).toBe('请总结：今日新闻');
        expect(args.mode).toBe('broadcast');
        expect(args.systemPrompt).toBe('be concise');
        return [
          { providerId: 'pr_1', providerName: 'OpenAI', model: 'gpt-4o-mini', text: 'answer one', ms: 10, usage: { totalTokens: 12 } },
          { providerId: 'pr_2', providerName: 'DeepSeek', model: 'deepseek-chat', text: 'answer two', ms: 20 },
        ];
      },
      saveNote: async (n) => {
        notes.push(n);
        return { id: 'note_1' };
      },
    };
    const run = await executeScheduledTask(task(), deps);
    expect(run).toMatchObject({ id: 'run_1', taskId: 'sch_1', ok: true, noteId: 'note_1', summary: '2/2 个端点成功' });
    expect(run.results).toHaveLength(2);
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toContain('[定时] Daily Brief');
    expect(notes[0].source).toBe('定时任务');
    expect(notes[0].content).toContain('请总结：今日新闻');
    expect(notes[0].content).toContain('answer one');
    expect(notes[0].content).toContain('answer two');
  });

  it('reports failures honestly and does not save a note when all endpoints fail', async () => {
    let saved = 0;
    const deps: SchedulerDeps = {
      now: () => new Date('2026-12-30T09:00:00Z'),
      makeId: () => 'run_2',
      resolveProviderIds: () => ['pr_1'],
      runBroadcast: async () => [{ providerId: 'pr_1', providerName: 'OpenAI', model: 'gpt-4o-mini', text: '', error: 'HTTP 401' }],
      saveNote: async () => {
        saved++;
        return { id: 'n' };
      },
    };
    const run = await executeScheduledTask(task(), deps);
    expect(run.ok).toBe(false);
    expect(run.error).toContain('HTTP 401');
    expect(saved).toBe(0);

    const emptyPrompt = await executeScheduledTask(task({ prompt: '   ', input: '' }), deps);
    expect(emptyPrompt.ok).toBe(false);
    expect(emptyPrompt.summary).toContain('未执行');
  });
});

describe('host scheduled tasks lifecycle', () => {
  it('creates, runs now (saving to Notes + history), pauses/resumes, resolves groups/discussion host, and cleans up', async () => {
    const m = createMockFetch();
    m.addRoute('https://mock.local/v1/chat/completions', (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      const sys = body.messages.find((x: any) => x.role === 'system')?.content || '';
      return sseRes(sys.includes('主持人') ? 'SUMMARY: consensus' : `reply from ${body.model}`, { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 });
    });
    const { host } = makeHost({ fetchImpl: m.fetchImpl });
    const p1 = await addProvider(host, { name: 'A', baseUrl: 'https://mock.local/v1', model: 'model-a', group: 'team' });
    const p2 = await addProvider(host, { name: 'B', baseUrl: 'https://mock.local/v1', model: 'model-b', group: 'team' });
    await addProvider(host, { name: 'C', baseUrl: 'https://other.local/v1', model: 'model-c', group: 'other' });

    const saved = (await host.dispatch('schedule.save', {
      task: { name: 'Morning', prompt: 'Q: {{input}}', input: 'hello', providerIds: [p1.id], mode: 'broadcast', rule: { type: 'daily', time: '09:00' } },
    })) as any;
    expect(saved.ok).toBe(true);
    expect(saved.task.id.startsWith('sch_')).toBe(true);
    expect(saved.task.nextRunAt).toBeTruthy();
    expect(saved.task.enabled).toBe(true);

    const runNow = (await host.dispatch('schedule.runNow', { id: saved.task.id })) as any;
    expect(runNow.ok).toBe(true);
    expect(runNow.run.ok).toBe(true);
    expect(runNow.run.noteId).toBeTruthy();
    expect(host.store.get().notes[0].content).toContain('reply from model-a');
    expect(host.store.get().notes[0].content).toContain('Q: hello');
    expect(host.store.get().scheduleRuns).toHaveLength(1);
    expect(host.store.get().schedules[0].lastRunAt).toBe(runNow.run.finishedAt);
    // usage ledger recorded for scheduled calls too
    expect(host.store.get().usageLedger.some((e) => e.mode === 'schedule' && e.usageAvailable)).toBe(true);

    // pause → nextRunAt null; resume → recomputed
    const paused = (await host.dispatch('schedule.toggle', { id: saved.task.id, enabled: false })) as any;
    expect(paused.task.enabled).toBe(false);
    expect(paused.task.nextRunAt).toBeNull();
    const resumed = (await host.dispatch('schedule.toggle', { id: saved.task.id, enabled: true })) as any;
    expect(resumed.task.enabled).toBe(true);
    expect(resumed.task.nextRunAt).toBeTruthy();

    // due runner: not due in the future, due at/after nextRunAt
    expect(await host.runDueSchedules(new Date(Date.parse(resumed.task.nextRunAt) - 1000))).toHaveLength(0);
    const dueRuns = await host.runDueSchedules(new Date(Date.parse(resumed.task.nextRunAt) + 1000));
    expect(dueRuns).toHaveLength(1);
    expect(host.store.get().scheduleRuns).toHaveLength(2);
    expect(host.store.get().schedules[0].nextRunAt).toBeTruthy();

    // group select + discussion mode with host summarizer
    await host.dispatch('schedule.save', {
      task: { name: 'Team Discussion', prompt: 'Discuss this', providerGroup: 'team', mode: 'discussion', hostProviderId: p2.id, rule: { type: 'interval', minutes: 30 } },
    });
    const teamTask = host.store.get().schedules.find((t) => t.name === 'Team Discussion')!;
    const teamRun = (await host.dispatch('schedule.runNow', { id: teamTask.id })) as any;
    expect(teamRun.ok).toBe(true);
    expect(teamRun.run.results.length).toBe(3); // A + B answers + host B summary
    expect(teamRun.run.results.some((r: any) => r.text.includes('SUMMARY: consensus'))).toBe(true);

    // validation + delete + clear history
    await expect(host.dispatch('schedule.save', { task: { name: 'X', prompt: '', rule: { type: 'daily', time: '09:00' } } })).rejects.toThrow(/提示词/);
    await expect(host.dispatch('schedule.save', { task: { name: 'X', prompt: 'p', rule: { type: 'daily', time: '99:99' } } })).rejects.toThrow(/HH:MM/);
    await host.dispatch('schedule.delete', { id: teamTask.id });
    expect(host.store.get().schedules).toHaveLength(1);
    await host.dispatch('schedule.clearHistory', {});
    expect(host.store.get().scheduleRuns).toHaveLength(0);
  }, 20000);
});
