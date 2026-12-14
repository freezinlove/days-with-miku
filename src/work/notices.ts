import { taskEndPrefix, taskStatuses } from '../companion/index.js';
import type { RunRecord, TaskRecord } from './types.js';

export function batchNotice(tasks: TaskRecord[], results: Map<string, string>) {
  const noticeOffsets: number[] = [];
  let input = '';
  for (const task of tasks) {
    if (input) input += '\n\n';
    noticeOffsets.push(input.length);
    input += results.get(task.runId)!;
  }
  return { input, taskIds: tasks.map(task => task.id), noticeOffsets,
    reportedRuns: Object.fromEntries(tasks.map(task => [task.id, task.runId])) };
}

// Use only the header sent at the time. A task may already be on a later run.
export function reviewNotice(run: RunRecord) {
  return noticeParts(run.input, run).flatMap(({ id, text }) => {
    const [header, state] = text.split(/\r?\n/, 2);
    const prefix = taskEndPrefix + '「', suffix = '」（taskId: ' + id + '）';
    if (!id || !header?.startsWith(prefix) || !header.endsWith(suffix)) return [];
    const status = Object.values(taskStatuses).find(value => state === '状态：' + value);
    return status ? ['「' + header.slice(prefix.length, -suffix.length) + '」 · ' + status] : [];
  });
}

// Old batches lack offsets. A header in a worker's prose may look just like a
// delimiter. Only trust a complete, unambiguous sequence in the recorded order.
export function noticeParts(text: string, run?: RunRecord) {
  const ids = [...new Set([...run?.taskIds ?? [], ...Object.keys(run?.reportedRuns ?? {})])];
  let offsets = run?.noticeOffsets;
  if (!offsets) {
    const heads = [...text.matchAll(/(?:^|\n\n)任务结束：「[^\n]*?」（taskId: ([^）\n]+)）(?=\r?\n|$)/g)];
    if (!heads.length && !text.startsWith(taskEndPrefix)) return ids.length > 1 ? [] : [{ id: ids[0], text }];
    if (!ids.length && heads.length === 1) ids.push(heads[0]![1]!);
    if (ids.length !== heads.length || heads.some((h, i) => h[1] !== ids[i])) return [];
    offsets = heads.map(h => h.index + (h.index ? 2 : 0));
  }
  if (offsets.length !== ids.length || offsets[0] !== 0) return [];
  const parts = [];
  for (const [i, start] of offsets.entries()) {
    const next = offsets[i + 1];
    const block = text.slice(start, next === undefined ? undefined : next - 2);
    if (!block.startsWith(taskEndPrefix) || !block.split('\n', 1)[0]!.trimEnd().endsWith('（taskId: ' + ids[i] + '）')) return [];
    // A quoted header is just reply text, never a second task reference in the snippet.
    parts.push({ id: ids[i], text: block.replace(/\n任务结束：「([^\n]*?)」（taskId: [^）\n]+）/g, '\n任务结束：「$1」') });
  }
  return parts;
}
