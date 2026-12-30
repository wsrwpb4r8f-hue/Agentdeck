import type { ScheduledRun, ScheduledRunResult, ScheduledTask, ScheduleRule } from './types';
import { renderTemplate } from './templates';

/**
 * Scheduled tasks / automated broadcast (v0.3).
 * Pure scheduling math + a runner with injected dependencies so tests can use a controllable clock and mock fetch.
 */

export function parseDailyTime(time: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((time || '').trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(min) || min < 0 || min > 59) return null;
  return { h, m: min };
}

export function normalizeRule(rule: unknown): { ok: true; rule: ScheduleRule } | { ok: false; error: string } {
  if (!rule || typeof rule !== 'object') return { ok: false, error: '缺少调度规则' };
  const r = rule as Partial<ScheduleRule> & { minutes?: unknown; time?: unknown };
  if (r.type === 'interval') {
    const minutes = Number(r.minutes);
    if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080) return { ok: false, error: '间隔分钟数需在 1-10080 之间' };
    return { ok: true, rule: { type: 'interval', minutes: Math.round(minutes) } };
  }
  if (r.type === 'daily') {
    const t = parseDailyTime(String(r.time || ''));
    if (!t) return { ok: false, error: '每日时间格式应为 HH:MM（00:00-23:59）' };
    return { ok: true, rule: { type: 'daily', time: `${String(t.h).padStart(2, '0')}:${String(t.m).padStart(2, '0')}` } };
  }
  return { ok: false, error: '调度类型仅支持 interval 或 daily' };
}

/** Next run time (ISO) strictly after `from`; null when the task is disabled or rule invalid. */
export function computeNextRun(task: Pick<ScheduledTask, 'enabled' | 'rule'>, from: Date): string | null {
  if (!task.enabled) return null;
  const rule = task.rule;
  if (!rule) return null;
  if (rule.type === 'interval') {
    const minutes = Number(rule.minutes);
    if (!Number.isFinite(minutes) || minutes < 1) return null;
    return new Date(from.getTime() + Math.round(minutes) * 60_000).toISOString();
  }
  if (rule.type === 'daily') {
    const t = parseDailyTime(rule.time);
    if (!t) return null;
    const candidate = new Date(from.getFullYear(), from.getMonth(), from.getDate(), t.h, t.m, 0, 0);
    if (candidate.getTime() <= from.getTime()) candidate.setDate(candidate.getDate() + 1);
    return candidate.toISOString();
  }
  return null;
}

export function isDue(task: Pick<ScheduledTask, 'enabled' | 'nextRunAt'>, now: Date): boolean {
  if (!task.enabled) return false;
  if (!task.nextRunAt) return false;
  const ms = Date.parse(task.nextRunAt);
  return Number.isFinite(ms) && ms <= now.getTime();
}

export interface SchedulerDeps {
  now: () => Date;
  makeId: () => string;
  resolveProviderIds: (task: ScheduledTask) => string[];
  runBroadcast: (args: {
    prompt: string;
    providerIds: string[];
    systemPrompt?: string;
    mode: 'broadcast' | 'discussion';
    hostProviderId?: string;
  }) => Promise<ScheduledRunResult[]>;
  saveNote: (note: { title: string; content: string; source: string }) => Promise<{ id: string } | null>;
}

function markdownForRun(task: ScheduledTask, prompt: string, run: ScheduledRun): string {
  const lines: string[] = [];
  lines.push(`# 定时任务：${task.name}`);
  lines.push('');
  lines.push(`- 运行时间：${run.startedAt}`);
  lines.push(`- 模式：${task.mode === 'discussion' ? '并行讨论' : '一键群发'}`);
  lines.push(`- 结果：${run.summary}`);
  lines.push('');
  lines.push('## 提示词');
  lines.push('');
  lines.push('> ' + prompt.split('\n').join('\n> '));
  lines.push('');
  const results = run.results || [];
  results.forEach((r, i) => {
    lines.push(`## ${i + 1}. ${r.providerName}${r.model ? ` · ${r.model}` : ''}`);
    lines.push('');
    if (r.ms !== undefined) lines.push(`*耗时 ${r.ms}ms${r.usage?.totalTokens ? ` · Tokens ${r.usage.totalTokens}` : ''}*`);
    lines.push('');
    if (r.error) lines.push(`**失败**：${r.error}`);
    else lines.push(r.text || '（空回答）');
    lines.push('');
    lines.push('---');
    lines.push('');
  });
  if (run.error) {
    lines.push(`**错误**：${run.error}`);
    lines.push('');
  }
  return lines.join('\n');
}

/** Execute one scheduled task: run the prompt against the selected endpoints and save the result to Notes. */
export async function executeScheduledTask(task: ScheduledTask, deps: SchedulerDeps): Promise<ScheduledRun> {
  const started = deps.now();
  const startedAt = started.toISOString();
  const providerIds = deps.resolveProviderIds(task);
  const prompt = renderTemplate(task.prompt || '', { input: task.input || '' }).trim();
  const base: ScheduledRun = {
    id: deps.makeId(),
    taskId: task.id,
    taskName: task.name,
    startedAt,
    finishedAt: startedAt,
    ok: false,
    summary: '',
    results: [],
  };
  if (!prompt) {
    return { ...base, finishedAt: deps.now().toISOString(), error: '任务提示词为空', summary: '未执行：提示词为空' };
  }
  if (providerIds.length === 0) {
    return { ...base, finishedAt: deps.now().toISOString(), error: '未选择任何端点（或端点组为空）', summary: '未执行：没有可用端点' };
  }
  let results: ScheduledRunResult[] = [];
  try {
    results = await deps.runBroadcast({ prompt, providerIds, systemPrompt: task.systemPrompt, mode: task.mode, hostProviderId: task.hostProviderId });
  } catch (err) {
    const msg = (err as Error)?.message || String(err);
    return { ...base, finishedAt: deps.now().toISOString(), error: msg, summary: `调用失败：${msg}`, results };
  }
  const okCount = results.filter((r) => !r.error && (r.text || '').trim().length > 0).length;
  const ok = okCount > 0;
  const firstError = results.find((r) => r.error)?.error;
  const run: ScheduledRun = {
    ...base,
    finishedAt: deps.now().toISOString(),
    ok,
    summary: ok ? `${okCount}/${results.length} 个端点成功` : `全部失败：${firstError || '无有效回答'}`,
    error: ok ? undefined : firstError || '无有效回答',
    results,
  };
  if (ok) {
    try {
      const dateLabel = startedAt.slice(0, 16).replace('T', ' ').replace(/:/g, '-');
      const note = await deps.saveNote({
        title: `[定时] ${task.name} · ${dateLabel}`,
        content: markdownForRun(task, prompt, run),
        source: '定时任务',
      });
      if (note?.id) run.noteId = note.id;
    } catch (err) {
      run.error = `结果已生成，但保存笔记失败：${(err as Error)?.message || String(err)}`;
    }
  }
  return run;
}
