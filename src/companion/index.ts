import { sep } from 'node:path';
import type { AppTool } from '../harness/index.js';
import type { WorkService } from '../work/index.js';
export { companionRole, companionToolGuide, loadCompanionPrompt } from './prompt.js';
export { environmentLine, ownTimeRole, ownTimeInput, outreachInput, greetingInput, focusInput, ownTimeMaterial, stepText, localTime, duration,
  type EnvironmentFacts, type OwnTimeMood, type PendingItem, type FocusNode } from './life.js';
export { PersonalNotes, reflectionPrompt, ownTimePrompt, ownTimeWithSkills, skillNotes, contextSummaryPrompt, contextSummaryShorten, contextSummaryLimit,
  contextSummaryInput, contextSummaryNote, contextSummaryFallback, contextSources } from './memory.js';

/** What the desktop attaches when the user speaks about an open task: a quoted step and inline annotations. */
export interface MessageContext { taskId: string; file?: string; step?: number; notes?: string[]; }

// The companion receives the task reference and the user's original words together and forwards them.
export function contextMessage(task: { id: string; title: string; sessionId?: string }, context: MessageContext, text: string, step?: { tool: string; detail: string }): string {
  const worker = task.sessionId ? `，原 worker 的 sessionId：${task.sessionId}` : '';
  const lines = [`（用户在看任务「${task.title}」，任务 ID：${task.id}${worker}。）`];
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
const directory = { ...text, description: '这件事所在的实际目录，使用绝对路径。目录不明时先问用户，不要默认用你的私人目录。' };
const attachments = { type: 'array', items: text, description: '随这件事一起给 worker 的图片或文件。用原附件的绝对路径，只选本次需要的材料。' };
function schema(properties: Record<string, unknown>, required: string[] = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}

export function companionTools(work: WorkService): AppTool[] {
  async function workerInput(instruction: string, selected: string[] | undefined, references: string[] | undefined, workerId?: string) {
    const input = work.companionInputFor(workerId);
    let text = input && !instruction.includes(input.prompt) ? instruction + '\n\n用户原始输入：\n' + input.prompt : instruction;
    const quotes = await work.companionQuotes(references ?? [], workerId);
    const attached = [...(input?.attachments ?? []), ...quotes.flatMap(quote => quote.attachments ?? [])];
    // On Windows the model can repeat a panel path with forward slashes. Keep the original path on a match.
    const attachments = attached.length ? [...new Map([...(selected ?? []), ...attached]
      .map(path => [sep === '\\' ? path.replaceAll('/', '\\') : path, path])).values()] : selected;
    const quoted = [...new Set(quotes.map(quote => quote.prompt).filter(prompt => !text.includes(prompt)))];
    if (quoted.length) text += '\n\n引用的用户原话：\n' + quoted.join('\n\n');
    return { text, attachments };
  }
  return [
    {
      name: 'work_delegate',
      description: '开一个新的 worker 去做一件新的事。worker 能跑命令、改文件，也能联网搜索和读网页。goal 写成完整说明；这一轮的用户原话和附件由工具自动带上。',
      parameters: schema({ title: text, goal: text, cwd: directory, attachments, references: { type: 'array', items: text,
        description: '从近期消息的 [u…] 标记里，选这件事还需要的前几轮用户原话（比如讨论中用户做出的决定），填标记内的 ID。' } }, ['title', 'goal', 'cwd']),
      execute: async args => {
        const input = await workerInput(string(args, 'goal'), args.attachments as string[] | undefined, args.references as string[] | undefined);
        const { id, sessionId } = work.delegate(string(args, 'title'), input.text, string(args, 'cwd'), { attachments: input.attachments });
        return { id, sessionId, status: '已经开始做了。做完结果会自己回到这里，那时你再接着往下做' };
      },
    },
    {
      name: 'work_result', description: '查看指定任务的最新结果、工作目录和记录入口。',
      parameters: schema({ taskId: text }), execute: async args => work.taskResult(string(args, 'taskId')),
    },
    {
      name: 'work_message', description: '让对话里已有任务的原 worker 接着做追加、纠正、返工或成果批注，使用它的 sessionId。这一轮的用户原话、面板批注和截图由工具自动带上。',
      parameters: schema({ sessionId: text, message: text, attachments, references: { type: 'array', items: text,
        description: '从近期消息的 [u…] 标记里，选这件事还需要的前几轮用户原话（比如讨论中用户做出的决定），填标记内的 ID。面板消息只能带给它所属任务的 worker。' },
        mode: { type: 'string', enum: ['steer', 'followUp'], description: 'steer 影响正在进行的执行；followUp 等这一轮做完再接着做。默认 steer。' } }, ['sessionId', 'message']),
      execute: async args => {
        const id = string(args, 'sessionId');
        if (id === work.companionId) throw new Error('此工具用于工作会话，主对话直接回复用户');
        const mode = args.mode;
        if (mode !== undefined && mode !== 'steer' && mode !== 'followUp') throw new Error('未知消息模式');
        const input = await workerInput(string(args, 'message'), args.attachments as string[] | undefined, args.references as string[] | undefined, id);
        return work.send(id, input.text, mode ?? 'steer', 'delegation', input.attachments);
      },
    },
    {
      name: 'work_stop', description: '请求停止指定工作会话。返回表示已受理，最终状态以工作记录为准。',
      parameters: schema({ sessionId: text }),
      execute: async args => {
        const id = string(args, 'sessionId');
        if (id === work.companionId) throw new Error('此工具只停止工作会话；主对话由用户控制');
        work.getSession(id);
        void work.stop(id).catch(() => { /* Actual run state remains queryable; acceptance is not completion. */ });
        return { accepted: true, message: '已请求停止；最终状态以工作记录为准' };
      },
    },
    {
      name: 'session_history', description: '读取 worker 的执行记录，用来核对过程和证据，可以分页。',
      parameters: schema({ sessionId: text, view: { type: 'string', enum: ['conversation', 'trace'], description: '普通会话默认 conversation，worker 默认 trace。' }, before: { ...text, description: '使用上次返回的 nextBefore 向前翻页。' },
        offset: { type: 'integer', minimum: 0, description: 'trace 起始字符位置。' }, limit: { type: 'integer', minimum: 1, maximum: 32000, description: '本页 trace 字符数。' } }, ['sessionId']),
      execute: async args => {
        const id = string(args, 'sessionId');
        const session = work.getSession(id);
        if (session.skillReview || session.companionVisible === false) throw new Error('用户已关闭该 session 的主动关注，不通过此工具读取其记录');
        if ((args.view ?? (session.role === 'user' ? 'conversation' : 'trace')) === 'conversation') {
          return work.conversation(id, args.before as string | undefined);
        }
        const history = await work.history(id);
        const offset = Number(args.offset ?? 0), limit = Number(args.limit ?? 16000);
        return { text: history.slice(offset, offset + limit), nextOffset: Math.min(offset + limit, history.length), total: history.length };
      },
    },
    {
      name: 'skill_review', description: '发起 Skill 复盘或查看候选。启用、拒绝或撤回候选须由用户明确指定。',
      parameters: schema({ action: { type: 'string', enum: ['review','list','diff','approve','reject','undo'] }, sessionId: { ...text, description: 'review 的来源工作会话。' }, id: { ...text, description: '查看差异或处理的候选标识。' }, focus: text }, ['action']),
      execute: async args => {
        if (args.action === 'list') return { candidates: work.skills.list(true), reviews: work.skills.status() };
        if (args.action === 'review') return work.skills.request(string(args, 'sessionId'), true, args.focus as string | undefined);
        if (args.action === 'diff') return work.skills.diff(string(args,'id'), true);
        if (args.action === 'approve' || args.action === 'reject' || args.action === 'undo') return work.skills.decide(string(args,'id'), args.action, true);
        throw new Error('未知 Skill 操作');
      },
    },
    {
      name: 'work_schedule',
      description: '创建、查看或调整用户授权的定时任务。',
      parameters: schema({ action: { type: 'string', enum: ['list', 'create', 'update', 'pause', 'resume', 'remove'], description: '创建或更新时提供 title、goal、cwd 和 when。' },
        id: text, title: text, goal: text, cwd: directory, when: { ...text, description: '创建或更新时提供时间。例如带时区的 ISO 时间、in 30m、every 2h 或 cron。' }, timezone: { ...text, description: 'IANA 时区，默认使用系统时区。' } }, ['action']),
      execute: async args => {
        if (args.action === 'list') return work.listSchedules();
        if (args.action === 'create' || args.action === 'update') return work.saveSchedule({
          title: string(args, 'title'), goal: string(args, 'goal'), cwd: string(args, 'cwd'), when: string(args, 'when'),
          timezone: args.timezone === undefined ? undefined : string(args, 'timezone'),
        }, args.action === 'update' ? string(args, 'id') : undefined);
        if (args.action !== 'pause' && args.action !== 'resume' && args.action !== 'remove') throw new Error('未知定时操作');
        work.controlSchedule(string(args, 'id'), args.action);
        return { ok: true };
      },
    },
  ];
}
