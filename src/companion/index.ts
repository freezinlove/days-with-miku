import { stat } from 'node:fs/promises';
import { basename, isAbsolute, sep } from 'node:path';
import type { AnnotationGroup } from '../protocol.js';
import type { AppTool } from '../harness/index.js';
import type { RunStatus, ScheduleRecord, WorkService } from '../work/index.js';
import { arcadeStanding, duration, localTime } from './life.js';
export { companionRole, loadCharacter, loadCompanionPrompt } from './prompt.js';
export { firstHello, environmentLine, parseRoomAction, ownTimeRole, ownTimeInput, outreachInput, outreachOpening, arcadeInput, greetingInput, focusInput, stepText, localTime, duration,
  type EnvironmentFacts, type OwnTimeMood, type PendingItem, type ItemProject, type FocusNode } from './life.js';
export { journalDay, journalEntry, journalSections } from './journal.js';
export { diaryMaterial, diaryTools, type DiaryUpdate } from './diary.js';
export { reviewConversation, reviewMaterial } from './review.js';
export { noteLimits } from '../note-limits.js';
export { PersonalNotes, noteSize, reflectionPrompt, contextSummaryPrompt, contextSummaryShorten, contextSummaryLimit,
  contextSummaryInput, contextSummaryNote, contextSummaryFallback, contextSources } from './memory.js';

/** What the desktop attaches when the user speaks about an open task: a quoted step and inline annotations. */
export interface MessageContext { taskId: string; file?: string; step?: number; notes?: string[]; annotationGroups?: AnnotationGroup[]; }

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
const title = field('任务列表中显示的简短名称。');
const brief = field('补充用户原话中省略的目标、背景、已定要求和交付标准。任务看不到主聊历史。');
const paths = (description: string) => ({ type: 'array', items: text, description });
const quotes = paths('从消息前的 [u…] 取 ID。把相关决定和所需附件各自所在的用户消息 ID 放进数组，原话和附件一起带上。');
const attachments = paths('额外文件的绝对路径数组，例如你写好的方案。本轮用户附件和 quotes 带来的附件无需重复填写。');
export const taskStatuses: Record<RunStatus, string> = {
  queued: '排队中', steered: '已引导', running: '进行中', returned: '本轮已结束', failed: '失败', stopped: '已停止', interrupted: '已中断',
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
  const cwd = field('工作目录的绝对路径。已有项目用实际目录，位置不明先确认。未指定位置的新作品用私人目录下的 projects/<英文名>/，只有这一级可自动创建。无项目调研用 research/，修改自己的作品用 studio/ 下对应的项目目录。');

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
    const receipt = attachments?.length ? '\n已附文件：' + attachments.map(path => basename(path)).join('、') : '';
    return { text: sections.join('\n\n'), attachments, receipt };
  }

  function reviewSources<T extends { sources: { sessionId: string; title: string }[] }>(candidate: T) {
    const { sources, ...details } = candidate;
    const taskIds = new Map(work.companionTasks().map(({ task }) => [task.sessionId, task.id]));
    return { ...details, sources: sources.map(({ sessionId, title }) => ({ taskId: taskIds.get(sessionId), title })) };
  }

  return [
    {
      name: 'task_start',
      description: '从第一步开始调研、批量核查、分析项目、制作或修改文件、运行脚本或测试。即使只读或只改一行也适用。在 cwd 后台执行，立即返回 taskId 和状态。结果自动提供，无需等待。本轮普通用户原话和附件自动附上。',
      parameters: schema({ title, cwd, brief, quotes, attachments }, ['title', 'cwd', 'brief']),
      execute: async args => {
        const input = await workerInput(string(args, 'brief'), args);
        const cwd = string(args, 'cwd');
        const task = inDirectory(cwd, () => work.delegate(string(args, 'title'), input.text, cwd, { attachments: input.attachments }));
        const run = work.getRun(task.runId);
        return `状态：${progress(run)}\n任务：${task.title}\ntaskId：${task.id}`
          + '\n工作目录：' + work.getSession(task.sessionId).cwd.split(sep).join('/') + input.receipt;
      },
    },
    {
      name: 'task_send',
      description: '沿用原任务的目录和上下文，追加、改向、回答问题或返工。自动带上本轮用户原话和附件。面板引用、批注和截图只能发回原任务。',
      parameters: schema({ taskId, message: field('这次需要补充或改变什么。返工时说明具体差距和预期结果。'),
        when: { ...field('now：插进任务正在做的这一轮；after：等这一轮做完再处理。默认 now。任务已经结束时两者一样，直接开始新的一轮。'),
          enum: ['now', 'after'], default: 'now' },
        quotes, attachments,
      }, ['taskId', 'message']),
      execute: async args => {
        const { task } = work.companionTask(string(args, 'taskId'));
        const when = args.when ?? 'now';
        if (when !== 'now' && when !== 'after') throw new Error('when 必须为 now 或 after。');
        const input = await workerInput(string(args, 'message'), args, task.id);
        const { delivery } = await work.send(task.sessionId, input.text, when === 'now' ? 'steer' : 'followUp', 'delegation', input.attachments);
        const status = { queued: '补充要求已排队', steering: '补充要求已提交到当前轮', started: '已开始新一轮' };
        return `${status[delivery]}：${task.title}（${task.id}）。` + input.receipt;
      },
    },
    {
      name: 'task_status',
      description: '查看指定任务本轮的状态和进度。结束后可查看本轮结果、改动和错误。省略 taskId 时最多列 20 项，运行中的优先。更早的任务用 chat_search 找结束通知。',
      parameters: schema({ taskId: field('（可选）任务标识。') }, []),
      execute: async args => {
        if (args.taskId === undefined) return work.companionTasks().reverse()
          .sort((a, b) => Number(b.run.status === 'running') - Number(a.run.status === 'running')).slice(0, 20)
          .map(({ task, run, startedAt }) =>
          `${taskReference(task.id, task.title)}：${progress(run)}，${startedAt ? '开始时间：' + localTime(new Date(startedAt)) : '尚未开始'}。`).join('\n')
          || '对话里还没有任务。';
        const { task, run, elapsed, preview } = work.companionTask(string(args, 'taskId'));
        const lines = [`${taskReference(task.id, task.title)}：${progress(run)}。`];
        if (run.stopError) lines.push('停止失败：' + run.stopError);
        if (elapsed !== undefined) lines.push('已用时间：' + duration(elapsed));
        if (run.status === 'queued') return lines.join('\n');
        if (run.status === 'running') {
          if (preview?.tool) {
            const { steps } = await work.taskSteps(task.id, run.id);
            const last = steps.at(-1);
            const step = steps.length + (last?.tool === preview.tool && last.isError === undefined ? 0 : 1);
            lines.push(`当前步骤：第 ${step} 步，` + [preview.tool, preview.toolDetail].filter(Boolean).join(' '));
          }
        } else {
          const { changes } = await work.taskSteps(task.id, run.id);
          if (changes.length) lines.push(changedFilesLabel + changes.map(change => change.path).join('、'));
          if (run.error && run.status !== 'stopped') lines.push('出错：' + run.error);
          if (run.result) lines.push('工作结果：' + run.result);
        }
        return lines.join('\n');
      },
    },
    {
      name: 'task_stop',
      description: '请求停止指定任务，并取消该任务还没执行的排队消息。已产生的文件和外部操作不会撤销。停止结果以实际状态和通知为准。',
      parameters: schema({ taskId }),
      execute: async args => {
        const { task, run } = work.companionTask(string(args, 'taskId'));
        const { accepted, message } = work.requestStop(task.sessionId);
        return `${accepted ? message : progress(run)}：${task.title}（${task.id}）。`;
      },
    },
    {
      name: 'task_schedule',
      description: '管理定时和周期性工作。每次执行都会创建独立任务，结果由系统自动提供。',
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
      name: 'arcade_scores',
      description: '查询 CRT 小游戏里双方最近一局、最高分、领先关系和已记录的层数、难度、关卡与结算结果。聊到游戏时以这里的最新成绩为准。',
      parameters: schema({}),
      execute: async () => work.arcadeStandings().map(arcadeStanding).join('\n') || '还没有已结算的游戏。',
    },
    {
      name: 'chat_search',
      description: '按关键词或日期查主聊原话、回复和任务通知，包括已压缩的对话。用户消息的 ID 可用于 quotes。找旧图片时用 imagesOnly 获取图片消息编号和序号，再用 chat_view_image 按需查看。',
      parameters: schema({
        imagesOnly: {type:'boolean',description:'只列含图片的消息和附件名称，不读取图片像素。'},
        query: field('（可选）要找的词，几个词用空格隔开。'),
        from: field('（可选）从哪天开始，如 2026-12-01。'),
        to: field('（可选）到哪天为止。'),
        limit: { type: 'integer', minimum: 1, default: 20, description: '（可选）最多返回几条，默认 20。' },
      }, []),
      execute: args => work.searchCompanionChat(args),
    },
    {
      name:'chat_view_image',
      description:'按需回看主聊天中的旧图。只传 chat_search 的图片消息编号或图片省略提示中的 pi: 编号，选择所需序号，不要重读全部历史。',
      parameters:schema({
        messageId:field('图片消息编号，不含方括号。'),
        imageIndex:{type:'integer',minimum:1,description:'查看一张，从 1 开始。'},
        imageIndices:{type:'array',items:{type:'integer',minimum:1},minItems:1,description:'同时比较多张。与 imageIndex 二选一。'},
      },['messageId']),
      execute:async args=>work.chatImageFiles(args),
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
