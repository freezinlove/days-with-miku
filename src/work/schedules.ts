import { Cron } from 'croner';
import { workingDirectory } from './directory.js';
import type { ScheduleInput } from './types.js';

const duration = (value: string) => {
  const match = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)$/.exec(value);
  if (!match) throw new Error('间隔格式示例：every 30m、every 2h');
  const milliseconds = Number(match[1]) * ({ s: 1000, m: 60000, h: 3600000, d: 86400000 }[match[2]!]!);
  if (!Number.isFinite(milliseconds) || milliseconds < 1000) throw new Error('间隔至少为 1 秒');
  return milliseconds;
};

export function nextSchedule(when: string, timezone: string, after: number): number | undefined {
  if (when.startsWith('every ')) return after + duration(when.slice(6));
  if (/^\d{4}-\d\d-\d\dT/.test(when)) {
    if (!/(Z|[+-]\d\d:\d\d)$/i.test(when)) throw new Error('一次性时间必须包含时区偏移，例如 2026-12-01T09:00:00+08:00');
    const at = Date.parse(when);
    if (!Number.isFinite(at)) throw new Error('一次性时间无效');
    return at > after ? at : undefined;
  }
  const cron = new Cron(when, { timezone, paused: true });
  try { return cron.nextRun(new Date(after))?.getTime(); } finally { cron.stop(); }
}

export function prepareSchedule(input: ScheduleInput, now: number) {
  for (const key of ['title', 'goal', 'cwd', 'when'] as const) {
    if (typeof input[key] !== 'string' || !input[key].trim()) throw new Error(`${key} 必须为非空文本`);
  }
  const cwd = workingDirectory(input.cwd), timezone = input.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  new Intl.DateTimeFormat('en', { timeZone: timezone }).format();
  let when = input.when.trim();
  if (when.startsWith('in ')) when = new Date(now + duration(when.slice(3))).toISOString();
  const nextRunAt = nextSchedule(when, timezone, now);
  if (nextRunAt === undefined || !Number.isFinite(new Date(nextRunAt).getTime())) throw new Error('安排没有有效的未来执行时间，请更新 when');
  return { title: input.title.trim(), goal: input.goal, cwd, when, timezone, nextRunAt };
}
