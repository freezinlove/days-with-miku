import { stat } from 'node:fs/promises';
import { isAbsolute, sep } from 'node:path';
import type { AppTool } from '../harness/index.js';
import type { RunStatus, ScheduleRecord, WorkService } from '../work/index.js';
import { duration, localTime } from './life.js';
export { companionRole, loadCompanionPrompt } from './prompt.js';
export { firstHello, environmentLine, parseRoomAction, ownTimeRole, ownTimeInput, outreachInput, outreachOpening, arcadeInput, greetingInput, focusInput, stepText, localTime, duration,
  type EnvironmentFacts, type OwnTimeMood, type PendingItem, type ItemProject, type FocusNode } from './life.js';
export { journalDay, journalEntry, journalSections } from './journal.js';
export { diaryMaterial, diaryTools, type DiaryUpdate } from './diary.js';
export { reviewConversation, reviewMaterial } from './review.js';
export { PersonalNotes, reflectionPrompt, contextSummaryPrompt, contextSummaryShorten, contextSummaryLimit,
  contextSummaryInput, contextSummaryNote, contextSummaryFallback, contextSources } from './memory.js';

/** What the desktop attaches when the user speaks about an open task: a quoted step and inline annotations. */
export interface MessageContext { taskId: string; file?: string; step?: number; notes?: string[]; }

// The companion receives the task reference and the user's original words together and forwards them.
export function contextMessage(task: { id: string; title: string }, context: MessageContext, text: string, step?: { tool: string; detail: string }): string {
  const lines = [`（用户在看任务「${task.title}」，taskId：${task.id}。）`];
  if (context.file) lines.push('用户引用的文件：' + context.file);
  if (context.step !== undefined && step) lines.push(`引用第 ${context.step + 1} 步：${step.tool} ${step.detail}`.trimEnd());
  if (context.notes?.length) lines.push('成果上的批注：', ...context.notes.map((note, i) => `${i + 1}. ${note || '（没写说明，见截图）'}`));
  lines.push(text.trim() ? `用户原话：${text}` : '用户没有另外说话。');
  return lines.join('\n');
}

function string(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${key} 必须为非空文本`);
  return value;
}

const text = { type: 'string' };
const field = (description: string) => ({ ...text, description });
const taskId = field('任务标识。');
const title = field('任务列表里显示的名字，十个字左右。');
const cwd = field('任务工作的目录，绝对路径。要改用户的项目时用项目目录，不知道在哪就先问用户；新做的东西用户没指定放哪，用你私人目录下的 projects/<英文名>/，不存在会自动创建；查资料这类不涉及项目的事，用 research/。');
const brief = field('给任务的完整交代：要做成什么、为什么，已经定下了什么，你已经知道或排除了什么。任务看不到你们的对话。');
const paths = (description: string) => ({ type: 'array', items: text, description });
const sameAsStart = paths('（可选）同 task_start。');
export const taskStatuses: Record<RunStatus, string> = {
  queued: '排队中', steered: '已引导', running: '进行中', returned: '已回复', failed: '失败', stopped: '已停止', interrupted: '已中断',
};
const progress = (run: { status: RunStatus; stopRequested?: boolean }) =>
  run.status === 'running' && run.stopRequested ? '正在停止' : taskStatuses[run.status];
export const taskEndPrefix = '任务结束：';
export const workerBackground = 'Miku 的交代：';
export const scheduledUserWords = '用户的原话（设定时说的）：';
export const changedFilesLabel = '用 write/edit 改过的文件：';
const taskReference = (id: string, title: string) => `「${title}」（taskId: ${id}）`;

function schema(properties: Record<string, unknown>, required: string[] = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}

function inDirectory<T>(cwd: string, action: () => T): T {
  try { return action(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR'
      || (error instanceof Error && error.message === '工作路径必须是目录')) {
      throw new Error(`目录不存在：${cwd}`);
    }
    throw error;
  }
}

function scheduleLine(job: ScheduleRecord) {
  return `「${job.title}」（id: ${job.id}）：${job.when}（${job.timezone}），${job.enabled ? '已启用' : '已暂停'}。
目录：${job.cwd}
任务背景：${job.goal}`
    + (job.userWords ? '\n' + scheduledUserWords + '\n' + job.userWords : '')
    + (job.lastTaskId ? '\n上次任务的 taskId：' + job.lastTaskId : '')
    + (job.lastError ? '\n出错：' + job.lastError : '');
}

export function companionTools(work: WorkService): AppTool[] {
  async function workerInput(instruction: string, args: Record<string, unknown>, taskId?: string) {
    const attachmentKey = (path: string) => sep === '\\' ? path.replaceAll('/', '\\') : path;
    const selected = args.attachments as string[] | undefined;
    const missing = (await Promise.all((selected ?? []).map(async path => {
      const normalized = attachmentKey(path);
      if (!isAbsolute(normalized)) return; // WorkService still validates absolute paths.
      const file = await stat(normalized).catch(() => undefined);
      if (!file?.isFile()) return '找不到文件：' + path;
    }))).filter(Boolean);
    if (missing.length) throw new Error(missing.join('\n'));

    const input = work.companionInputFor(taskId);
    const quotes = await work.companionQuotes((args.quotes as string[] | undefined) ?? [], taskId);
    const attached = [...(input?.attachments ?? []), ...quotes.flatMap(quote => quote.attachments ?? [])];
    // On Windows the model can repeat an attachment path with forward slashes. Keep the original path on a match.
    const attachments = attached.length ? [...new Map([...(selected ?? []), ...attached]
      .map(path => [attachmentKey(path), path])).values()] : selected;
    const sections: string[] = [];
    if (input?.prompt.trim()) sections.push('用户的原话：\n' + input.prompt);
    const contexts = new Set([input?.context, ...quotes.map(quote => quote.context)]);
    const background = [instruction, ...contexts].filter(part => part?.trim()).join('\n\n');
    if (background) sections.push(workerBackground + '\n' + background);
    const text = sections.join('\n\n');
    const quoted = [...new Set(quotes.map(quote => quote.prompt).filter(prompt => prompt.trim() && !text.includes(prompt)))];
    if (quoted.length) sections.push('用户之前说的原话：\n' + quoted.join('\n\n'));
    return { text: sections.join('\n\n'), attachments };
  }

  function reviewSources<T extends { sources: { sessionId: string; title: string }[] }>(candidate: T) {
    const { sources, ...details } = candidate;
    const taskIds = new Map(work.companionTasks().map(({ task }) => [task.sessionId, task.id]));
    return { ...details, sources: sources.map(({ sessionId, title }) => ({ taskId: taskIds.get(sessionId), title })) };
  }

  return [
    {
      name: 'task_start',
      description: '把一件新的事交给一个新任务。任务能读写文件、跑命令、上网，在 cwd 里工作。这一轮用户的原话和附件会原样附上，任务最先看到的就是它们。返回 taskId；任务结束时结果会以通知回到对话里，不用等，也不用查。',
      parameters: schema({ title, cwd, brief,
        quotes: paths('（可选）前几轮用户说过、这件事还要用的原话：填消息前 [u…] 里的 ID。用户之前发过、这件事要用的图和文件，要引用发它的那条才会交过去，附件随那条一起带上。'),
        attachments: paths('（可选）你自己写的、要一起交过去的文件（比如方案），绝对路径。用户之前发的图和文件用 quotes 带；这一轮的附件会自动带上。'),
      }, ['title', 'cwd', 'brief']),
      execute: async args => {
        const input = await workerInput(string(args, 'brief'), args);
        const cwd = string(args, 'cwd');
        const task = inDirectory(cwd, () => work.delegate(string(args, 'title'), input.text, cwd, { attachments: input.attachments }));
        const run = work.getRun(task.runId);
        return `${run.status === 'running' ? '已开始' : progress(run)}：${task.title}（${task.id}）。做完会通知你。`;
      },
    },
    {
      name: 'task_send',
      description: '给已有的任务发消息，接着做：追加、修改、返工、批注，或者回答任务的问题。任务保留着之前的全部上下文。这一轮用户的原话和附件会原样附上。',
      parameters: schema({ taskId, message: field('这次要做什么、为什么，讲到任务不用猜。'),
        when: { ...field('now：插进任务正在做的这一轮；after：等这一轮做完再处理。默认 now。任务已经结束时两者一样，直接开始新的一轮。'),
          enum: ['now', 'after'], default: 'now' },
        quotes: sameAsStart, attachments: sameAsStart,
      }, ['taskId', 'message']),
      execute: async args => {
        const { task } = work.companionTask(string(args, 'taskId'));
        const when = args.when ?? 'now';
        if (when !== 'now' && when !== 'after') throw new Error('when 必须为 now 或 after。');
        const input = await workerInput(string(args, 'message'), args, task.id);
        await work.send(task.sessionId, input.text, when === 'now' ? 'steer' : 'followUp', 'delegation', input.attachments);
        return `已发给：${task.title}。`;
      },
    },
    {
      name: 'task_status',
      description: '看任务现在怎么样。不填 taskId 时列出最近的 20 个任务。填了 taskId 时，看任务的状态、已运行多久、最新答复和改过的文件。更早的任务用 chat_search 找任务的结束通知，里面有 taskId。',
      parameters: schema({ taskId: field('（可选）任务标识。') }, []),
      execute: async args => {
        if (args.taskId === undefined) return work.companionTasks().reverse()
          .sort((a, b) => Number(b.run.status === 'running') - Number(a.run.status === 'running')).slice(0, 20)
          .map(({ task, run, startedAt }) =>
          `${taskReference(task.id, task.title)}：${progress(run)}，${startedAt ? '开始时间：' + localTime(new Date(startedAt)) : '尚未开始'}。`).join('\n')
          || '对话里还没有任务。';
        const { task, run, elapsed, preview, reply } = work.companionTask(string(args, 'taskId'));
        const { steps, changes } = await work.taskSteps(task.id, run.id);
        const current = preview?.tool && [preview.tool, preview.toolDetail].filter(Boolean).join(' ');
        const last = steps.at(-1);
        const step = steps.length + (last && last.tool === preview?.tool && last.isError === undefined ? 0 : 1);
        const status = progress(run) + (elapsed === undefined ? '' : '，已做 ' + duration(elapsed))
          + (current ? `，第 ${step} 步在跑 ${current}` : '');
        return `${task.title}：${status}。`
          + (changes.length ? changedFilesLabel + changes.map(change => change.path).join('、') + '。' : '')
          + ((run.status === 'failed' || run.status === 'interrupted') && run.error ? '出错：' + run.error + '。' : '')
          + (reply ? '答复：' + reply : '');
      },
    },
    {
      name: 'task_stop',
      description: '停下正在进行的任务。用户说不做了、方向变了，或者任务明显跑偏时用。停下的结果会以通知回来。',
      parameters: schema({ taskId }),
      execute: async args => {
        const { task } = work.companionTask(string(args, 'taskId'));
        void work.stop(task.sessionId).catch(() => { /* Acceptance is recorded separately from the stopped run. */ });
        return `已请求停止：${task.title}。`;
      },
    },
    {
      name: 'task_schedule',
      description: '定时或周期性的事。用户要你以后某个时间做、或者定期做某件事时用。每到时间会开始一个新任务，结果照常以通知回来。',
      parameters: schema({
        action: { ...field('list、create、update、pause、resume、remove。'), enum: ['list', 'create', 'update', 'pause', 'resume', 'remove'] },
        id: field('update、pause、resume、remove 时必填。'),
        title: field('create、update 时必填，含义同 task_start。'), cwd: field('create、update 时必填，含义同 task_start。'),
        brief: field('create、update 时必填，含义同 task_start。'),
        when: field('时间。带时区的 ISO 时间、in 30m、every 2h 或 cron 表达式。'),
        timezone: field('（可选）IANA 时区，默认系统时区。'),
      }, ['action']),
      execute: async args => {
        if (args.action === 'list') return work.listSchedules().map(scheduleLine).join('\n\n') || '没有定时安排。';
        if (args.action === 'create' || args.action === 'update') {
          const cwd = string(args, 'cwd');
          return scheduleLine(inDirectory(cwd, () => work.saveSchedule({
            title: string(args, 'title'), goal: string(args, 'brief'), cwd, when: string(args, 'when'),
            userWords: work.companionInputFor()?.prompt,
            timezone: args.timezone === undefined ? undefined : string(args, 'timezone'),
          }, args.action === 'update' ? string(args, 'id') : undefined)));
        }
        if (args.action !== 'pause' && args.action !== 'resume' && args.action !== 'remove') throw new Error('未知定时操作');
        const id = string(args, 'id');
        work.controlSchedule(id, args.action);
        return ({ pause: '已暂停', resume: '已恢复', remove: '已移除' })[args.action] + `定时安排（id: ${id}）。`;
      },
    },
    {
      name: 'chat_search',
      description: '在你和用户的对话记录里找以前说过的话。用户想核对原话、时间或先后顺序，或者要引用很早之前的原话时用。',
      parameters: schema({
        query: field('（可选）要找的词，几个词用空格隔开。'),
        from: field('（可选）从哪天开始，如 2026-12-01。'),
        to: field('（可选）到哪天为止。'),
        limit: { type: 'integer', minimum: 1, default: 20, description: '（可选）最多返回几条，默认 20。' },
      }, []),
      execute: args => work.searchCompanionChat(args as { query?: string; from?: string; to?: string; limit?: number }),
    },
    {
      name: 'skill_review',
      description: '工作做法的复盘和候选。用户说某类事以后都要怎么做，而这句话没有随消息交给任何任务时，用 review 让相关任务复盘，focus 填用户原话。启用、拒绝、撤回候选只在用户明确说了以后。',
      parameters: schema({
        action: { ...field('review、list、diff、approve、reject、undo。'), enum: ['review', 'list', 'diff', 'approve', 'reject', 'undo'] },
        taskId: field('review 时：从哪个任务复盘。'), id: field('diff、approve、reject、undo 时：候选标识。'),
        focus: field('（可选）review 时：用户的原话。'),
      }, ['action']),
      execute: async args => {
        if (args.action === 'list') {
          const taskIds = new Map(work.companionTasks().map(({ task }) => [task.sessionId, task.id]));
          const reviews = work.skills.status().map(({ sourceId, id, ...review }) => ({ ...review, taskId: taskIds.get(sourceId) }));
          return { candidates: work.skills.list(true).map(reviewSources), reviews };
        }
        if (args.action === 'review') {
          const { task } = work.companionTask(string(args, 'taskId'));
          const receipt = work.skills.request(task.sessionId, true, args.focus as string | undefined);
          return { taskId: task.id, status: receipt?.status };
        }
        if (args.action === 'diff') return reviewSources(work.skills.diff(string(args, 'id'), true));
        if (args.action === 'approve' || args.action === 'reject' || args.action === 'undo')
          return reviewSources(await work.skills.decide(string(args, 'id'), args.action, true));
        throw new Error('未知 Skill 操作');
      },
    },
  ];
}
