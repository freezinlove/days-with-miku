import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { clampModelThinking, matchQuoteInput, type AppTool, type ExecutionFactory, type ExecutionSession, type HarnessEvent, type Interaction, type InteractionAnswer, type ModelSelection, type SessionRole, type RunResult } from '../harness/index.js';
import { updateRunPreview } from '../preview.js';
import { workspacePath, WorkspaceManager } from '../workspace/index.js';
import { type SkillReview, foregroundSkillGuidance, skillReviewFocus, skillReviewPrompt, skillReviewToolNotice } from '../skills/index.js';
import { WorkSkillReviews } from './skill-reviews.js';
import { WorkStore } from './store.js';
import { companionRole, environmentLine, focusInput, greetingInput, outreachInput, ownTimePrompt, ownTimeRole, reflectionPrompt, skillNotes, type FocusNode, type PendingItem } from '../companion/index.js';
import { WorkMemory } from './personal-memory.js';
import { Outreach } from './outreach.js';
import { OwnTime } from './own-time.js';
import { Presence } from './presence.js';
import type { PomodoroTransition } from '../pomodoro.js';
import { nextSchedule, prepareSchedule } from './schedules.js';
import type { DesktopModelRequest, DesktopModels, DesktopProviders, ListeningRequest, PomodoroState } from '../protocol.js';
import type { MessageMode, MessageReceipt, ProactiveTrigger, RunPreview, RunRecord, TaskMessage, ScheduleInput, ScheduleRecord, SessionRecord, TaskRecord, WorkEvent } from './types.js';
export type { MessageMode, MessageReceipt, RunPreview, RunRecord, RunStatus, SessionRecord, TaskRecord, WorkEvent, WorkSnapshot } from './types.js';
export type { ScheduleInput, ScheduleRecord } from './types.js';

interface ActiveRun {
  abort: AbortController;
  record: RunRecord;
  handle?: ExecutionSession;
  pending: { text: string; source: RunRecord['source']; queuedId?: string; attachments?: string[]; message?: TaskMessage; index: number }[];
  done: Promise<void>;
  deliveries: Promise<unknown>;
  accepting: boolean;
  privateInput?: string;
  replyAfterMs?: number;
  userRevision: number;
  shutdown?: boolean;
  yielding?: boolean;
  preview: RunPreview;
}

interface WorkOptions {
  dataDir: string;
  companionPrompt: string;
  persona?: string;
  personalMemory?: boolean;
  factory: ExecutionFactory;
  defaultModel?: () => ModelSelection | undefined;
  maxWorkers?: number;
  notifyCompanion?: boolean;
  formatError?: (error: unknown) => string;
  skillInterval?: number;
  skillKeyEnv?: string;
  skillWriteApproval?: boolean;
  automaticSkillReviews?: boolean;
  resourceDiagnostics?: (loaded: string[], failed: string[]) => void;
  now?: () => number;
  random?: () => number;
}

function isOutreach(run?: RunRecord) {
  return run?.source === 'review' && (!!run.trigger || run.input === ownTimePrompt || run.input.startsWith(ownTimePrompt + '\n\n'));
}

const replyWaitMs = 2000;
const minute = 60_000;

function initialInput(run: RunRecord): string {
  return run.mergedDirectives ? [run.input, ...run.directives.slice(0, run.mergedDirectives)].join('\n\n') : run.input;
}

function canMergeInput(text: string, attachments?: string[], message?: TaskMessage | null): boolean {
  // Keep Pi commands intact and keep task context and attachments on their own input.
  return !message && !attachments?.length && !text.trimStart().startsWith('/');
}

function validateAttachments(paths?: string[]): void {
  if (paths === undefined) return;
  if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string' || !isAbsolute(path))) {
    throw new Error('附件必须使用客户端解析后的绝对文件路径');
  }
}

export class WorkService {
  private readonly memory: WorkMemory;
  private readonly outreach: Outreach;
  private readonly ownTime: OwnTime;
  private readonly presence: Presence;
  private listening?: ListeningRequest;
  private focusState?: PomodoroState;
  private focusNode?: { node: FocusNode; phaseId?: string };
  private focusOwnTime?: { phaseId: string; first: boolean; ready: boolean };
  private greeting?: { awayMs: number; firstToday: boolean };
  private chat: { userAt?: number; replyAt?: number };
  private userRevision = 0;
  private readonly firstReplies = new Map<string, number>();
  private readonly systemNotices = new Map<string, string>();
  private readonly store: WorkStore;
  readonly skills: WorkSkillReviews;
  private files?: WorkspaceManager;
  private readonly fileJobs = new Set<Promise<unknown>>();
  private pendingModelChange?: () => void;
  private readonly active = new Map<string, ActiveRun>();
  private readonly waitingUserRuns = new Set<string>();
  private lastUserMessageAt = -Infinity;
  private lastTypingAt = -Infinity;
  private readonly listeners = new Set<(event: WorkEvent) => void>();
  private companionTools: AppTool[] = [];
  private seq = 0;
  private closing = false;
  private pumping = false;
  private storageError?: string;
  private readonly interactions = new Map<string, { sessionId: string; request: Interaction }>();
  private timer?: ReturnType<typeof setInterval>;
  readonly companionId: string;

  constructor(private readonly options: WorkOptions) {
    mkdirSync(options.dataDir, { recursive: true });
    this.store = new WorkStore(resolve(options.dataDir, 'work.sqlite'));
    this.skills = new WorkSkillReviews(options, this.store, {
      ready: () => !this.closing && !this.storageError, busy: id => this.active.get(id)?.record, pump: () => this.pumpQueue(),
      changed: () => this.emit({ type: 'skills', sessionId: this.companionId }),
    });
    let ownTimeInterrupted = false;
    this.store.transaction(() => {
      const interrupted = new Set<string>();
      for (const run of this.store.runs()) {
        if (run.status !== 'running' && run.status !== 'queued') continue;
        run.status = run.stopRequested ? 'stopped' : 'interrupted';
        run.endedAt = this.timestamp();
        run.error = run.stopRequested ? undefined : '后台退出时运行尚未结束；继续前需核对会话和产物。';
        this.store.saveRun(run);
        const task = this.store.tasks().find(task => task.runId === run.id);
        if (task) this.store.saveTask({ ...task, noticePending: true });
        if (run.status === 'interrupted') {
          interrupted.add(run.sessionId);
          if (this.store.session(run.sessionId).ownTime) ownTimeInterrupted = true;
        }
      }
      // Older records identify their last scheduled occurrence through the schedule's task.
      const lastOccurrences = new Set(this.store.schedules().map(s => s.lastTaskId).filter(Boolean));
      if (lastOccurrences.size) for (const task of this.store.tasks()) if (lastOccurrences.has(task.id)) {
        const session = this.store.session(task.sessionId);
        if (!session.scheduledWorker) this.store.saveSession({...session, scheduledWorker:true});
      }
      this.pauseInterruptedSchedules(interrupted);
    });
    const existing = this.store.sessions().find(session => session.role === 'companion');
    const cwd = resolve(options.dataDir, 'companion-workspace');
    mkdirSync(cwd, { recursive: true });
    this.companionId = existing?.id ?? this.createSession('companion', 'Miku', cwd).id;
    const now = this.now(), random = options.random ?? Math.random;
    this.presence = new Presence(this.store, now);
    const history = existing ? this.store.memoryRuns(this.companionId) : [];
    const time = (value?: string) => value ? Date.parse(value) : undefined;
    const lastUser = history.findLast(run => run.source === 'user' || run.directives.length);
    const lastReply = history.findLast(run => (run.source === 'user' || run.directives.length) && run.status === 'returned' && run.result);
    const lastReport = history.findLast(run => run.source === 'notification' && run.status === 'returned');
    const firstSpeech = history.filter(run => isOutreach(run) && run.status === 'returned' && run.result);
    const contact = firstSpeech.findLast(run => !run.trigger?.startsWith('focus-'));
    this.chat = this.store.life('chat') ?? { userAt: time(lastUser?.startedAt), replyAt: time(lastReply?.endedAt) };
    this.outreach = new Outreach(this.store, now, random, {
      proactiveAt: time(firstSpeech.at(-1)?.endedAt), reportAt: time(lastReport?.endedAt),
      awaitingAt: contact && (!lastUser || history.indexOf(lastUser) < history.indexOf(contact)) ? time(contact.endedAt) : undefined,
    });
    this.memory = new WorkMemory(options.dataDir,this.store,this.companionId,{
      now:()=>this.now(),
      openReview:(dir) => {
        const main = this.getSession(this.companionId);
        return this.options.factory.open({ id:randomUUID(), cwd:dir, model:main.model, thinking:main.thinking,
          projectContext:false, memoryReview:true, appendPrompt:[options.persona,reflectionPrompt].filter(Boolean).join('\n\n'),
          onEvent:() => {} });
      },
      open:()=>this.openSession(this.getSession(this.companionId)),
      busy:()=>this.companionBusy(), tidyChanged:()=>{},
      warn:error=>this.emit({type:'notice',sessionId:this.companionId,level:'warning',text:options.formatError?.(error) ?? String(error)}),
    });
    this.ownTime = new OwnTime(options.dataDir, this.store, {
      now: () => this.now(), random,
      open: (session, onEvent) => options.factory.open({
        id: session.id, cwd: session.cwd, model: session.model, thinking: session.thinking ?? 'low',
        ownTime: { studio: session.cwd }, projectContext: false,
        appendPrompt: [options.companionPrompt, ownTimeRole, this.personalContext()].filter(Boolean).join('\n\n'),
        onEvent,
      }),
      activity: activity => this.emit({ type: 'activity', sessionId: this.companionId, activity }),
      finished: (id, at, summary, links) => this.outreach.add(id, { kind: 'own-time', at, summary, links }),
      errorText: error => options.formatError?.(error) ?? (error instanceof Error ? error.message : String(error)),
      warn: text => this.systemNotice(text),
      storageError: error => this.failStorage(error),
    }, ownTimeInterrupted);
    try {
      const conflicts = this.memory.notes.migrate();
      if (conflicts.length) this.systemNotice('新旧手记同时存在，已使用新路径并保留旧文件：' + conflicts.join('、'), 'memory-path-conflicts');
    } catch (error) {
      this.systemNotice('手记迁移未完成：' + (options.formatError?.(error) ?? String(error)));
    }
  }

  private now(): number { return this.options.now?.() ?? Date.now(); }
  private timestamp(): string { return new Date(this.now()).toISOString(); }

  typing(): void { this.lastTypingAt = this.now(); }

  private companionBusy(): boolean {
    return this.closing || !!this.storageError || this.active.has(this.companionId) ||
      this.store.hasQueuedCompanion(this.companionId) || (this.options.notifyCompanion !== false && this.store.hasPendingNotice()) ||
      [...this.interactions.values()].some(i => i.sessionId === this.companionId);
  }

  private lifeBusy() { return this.companionBusy() || this.memory.tidying || this.memory.reviewing; }

  reportPresence(state: unknown) {
    if (state !== 'here' && state !== 'away') throw new Error('无效的在场状态');
    const greeting = this.presence.report(state, this.now());
    if (state === 'away') this.greeting = undefined;
    else if (greeting) this.greeting = greeting;
  }

  reportListening({ file, title, artist, playing }: Record<string, unknown>) {
    if (file === '') { this.listening = undefined; return; }
    if (typeof file !== 'string' || typeof title !== 'string' || typeof playing !== 'boolean' ||
        (artist !== undefined && typeof artist !== 'string')) throw new Error('无效的正在播放信息');
    this.listening = { file, title, artist, playing };
  }

  ownTimeSettings() { return this.ownTime.settings(); }
  setOwnTimeLevel(level: unknown) { return this.ownTime.setLevel(level); }
  arcadeRecord(item: Extract<PendingItem, { kind: 'arcade' }>) { this.outreach.add(randomUUID(), item); }

  focusChanged(state: PomodoroState, node?: PomodoroTransition['node']) {
    this.focusState = state;
    if (!node) return;
    this.focusNode = node === 'work' ? undefined : { node, phaseId: state.phase?.id };
    this.focusOwnTime = state.phase?.kind === 'work' && (node === 'start' || this.ownTime.cooldownPassed(this.now()))
      ? { phaseId: state.phase.id, first: node === 'start', ready: node === 'work' } : undefined;
  }

  private environment(replyAfterMs?: number) {
    const now = this.now(), phase = this.focusState?.phase;
    this.presence.tick(now);
    const lastHereAt = this.presence.lastHereAt;
    const line = (text: string) => text.replace(/[\r\n]+/g, ' ');
    const song = this.listening, step = this.ownTime.activity.running ? this.ownTime.activity.step : undefined;
    return environmentLine({
      now: new Date(now), here: this.presence.here, lastHere: lastHereAt === undefined ? undefined : new Date(lastHereAt),
      focus: phase && { ...phase, rounds: this.focusState!.settings.rounds },
      listening: song && { ...song, file: line(song.file), title: line(song.title), artist: song.artist && line(song.artist) },
      ownTime: step && { ...step, detail: step.detail && line(step.detail) }, replyAfterMs,
    });
  }

  private userMessage() {
    const now = this.now();
    this.chat.userAt = now;
    this.userRevision++;
    this.store.saveLife('chat', this.chat);
    return this.outreach.userMessage(now);
  }

  private lifeTick(now: number) {
    this.presence.tick(now);
    if (this.lifeBusy()) return;
    const main = this.getSession(this.companionId);
    const quiet = now - Math.max(this.chat.userAt ?? -Infinity, this.chat.replyAt ?? -Infinity) >= 5 * minute;
    const phase = this.focusState?.phase;
    const focused = phase?.kind === 'work' && !phase.paused;
    const configured = () => main.model ?? this.options.defaultModel?.();
    // No greeting in the middle of a focus phase: the rest line carries what is waiting.
    if (focused) this.greeting = undefined;
    if (this.presence.here && (this.focusNode || this.greeting || quiet && !focused)) {
      const candidates = this.skills.candidates.unmentioned(id => this.skills.allowed(id));
      const speaking = this.focusNode || this.greeting || this.outreach.eligible(now, this.outreach.hasNew(now, candidates));
      if (speaking && configured()) {
        const items = this.outreach.items(now), skills = skillNotes(candidates) || undefined;
        const environment = this.environment();
        if (this.focusNode) {
          const { node, phaseId } = this.focusNode;
          this.focusNode = undefined;
          this.speak(main, `focus-${node}`, focusInput({ environment, node, todayMs: this.focusState?.todayMs, items, skills }), phaseId);
        } else if (this.greeting) {
          const greeting = this.greeting;
          this.greeting = undefined;
          this.outreach.attempt(true);
          this.speak(main, 'greeting', greetingInput({ environment, ...greeting, items, skills }));
        } else {
          const unanswered = this.outreach.unanswered(now);
          this.store.transaction(() => { this.outreach.offer(now, candidates); this.outreach.attempt(true); });
          this.speak(main, 'outreach', outreachInput({ environment, items, skills, musing: !items.length && !skills, unanswered }));
        }
        return;
      }
    }
    const focus = this.focusOwnTime;
    const early = focused && focus?.phaseId === phase.id;
    if (this.presence.awayMs(now) >= 90 * minute || this.focusNode?.node === 'start' ||
        (early ? !focus.ready : !quiet) || !this.ownTime.ready(now, !!(early && focus.first)) ||
        this.store.hasWorkerWork()) return;
    const model = configured();
    if (!model) return;
    if (early) this.focusOwnTime = undefined;
    this.ownTime.start(model, main.thinking, this.environment());
  }

  private speak(main: SessionRecord, trigger: ProactiveTrigger, input: string, phaseId?: string) {
    const run: RunRecord = { id: randomUUID(), sessionId: main.id, source: 'review', trigger,
      input: '', status: 'running', startedAt: '', directives: [] };
    this.startRun(main, run, input, phaseId);
  }

  systemNotice(text: string, once?: string) {
    if (this.closing) return;
    const id = once ?? randomUUID();
    if (once && this.store.life('notice:' + once)) return;
    try { this.store.saveLife('notice:' + id, text); }
    catch (error) { this.failStorage(error); return; }
    this.systemNotices.set(id, text);
    this.emit({ type: 'notice', sessionId: this.companionId, level: 'warning', text, id });
  }

  setCompanionTools(tools: AppTool[]): void { this.companionTools = tools; }

  subscribe(listener: (event: WorkEvent) => void): () => void {
    this.listeners.add(listener);
    for (const [id, text] of this.systemNotices) listener({ type: 'notice', seq: ++this.seq, sessionId: this.companionId, level: 'warning', text, id });
    return () => this.listeners.delete(listener);
  }

  resourcesChanged() { if (!this.closing) this.emit({ type: 'resources', sessionId: this.companionId }); }
  hasRunningWork() { return this.active.size > 0 || this.ownTime.running; }

  private emit(event: Omit<WorkEvent, 'seq'>): void {
    // Durable changes are already saved. Include their public records so clients
    // need not race a separate HTTP lookup against later stream events.
    if ((event.type === 'session' || event.type === 'run') && this.getSession(event.sessionId).skillReview) return;
    const value: WorkEvent = { ...event, seq: ++this.seq };
    if (event.type === 'session') value.session = this.getSession(event.sessionId);
    if ((event.type === 'run' || event.type === 'notice' || (event.type === 'next-reply' && event.text)) && event.runId) value.run = this.getRun(event.runId);
    if (event.type === 'task' || event.type === 'run') value.task = this.store.tasks().find(task => task.sessionId === event.sessionId);
    for (const listener of this.listeners) {
      try { listener(value); } catch { this.listeners.delete(listener); }
    }
  }

  snapshot() {
    const snapshot = this.store.snapshot();
    const hidden = new Set(snapshot.sessions.filter(session => session.skillReview || session.ownTime).map(session => session.id));
    return { ...snapshot, sessions: snapshot.sessions.filter(session => !hidden.has(session.id)),
      runs: snapshot.runs.filter(run => !hidden.has(run.sessionId)), companionId: this.companionId, seq: this.seq,
      previews: [...this.active.values()].filter(active => !hidden.has(active.record.sessionId)).map(active => ({ ...active.preview })), interactions: [...this.interactions.values()], storageError: this.storageError, activity: this.ownTime.activity };
  }

  async details(sessionId: string) {
    const record = this.getSession(sessionId), active = this.active.get(sessionId);
    if (active && !active.handle) throw new Error('会话正在初始化，请稍后重试');
    if (!active && this.store.runs().some(run => run.sessionId === sessionId && run.status === 'queued')) throw new Error('会话正在排队，请等待开始后再查看执行设置');
    const handle = active?.handle ?? await this.openSession(record);
    if (!handle.inspect) throw new Error('当前执行器不支持会话设置与历史');
    return handle.inspect();
  }

  async entries(sessionId: string, displayWorkUpdates = true) {
    const ref = this.getSession(sessionId).ref;
    return ref && this.options.factory.readEntries ? this.options.factory.readEntries(ref, displayWorkUpdates) : [];
  }

  async selectThinking(sessionId: string, thinking: string) {
    const details = await this.details(sessionId);
    if (!details.thinkingLevels.includes(thinking)) throw new Error('当前模型不支持此推理级别');
    const record = { ...this.getSession(sessionId), thinking };
    this.store.saveSession(record); this.emit({ type: 'session', sessionId }); return record;
  }

  answer(sessionId: string, id: string, value: InteractionAnswer) {
    const pending = this.interactions.get(id);
    if (!pending || pending.sessionId !== sessionId) throw new Error('此交互已结束或不属于当前会话');
    const handle = this.active.get(sessionId)?.handle;
    if (this.options.factory.answer) this.options.factory.answer(sessionId, id, value);
    else handle?.answer?.(id, value);
  }

  private openSession(session: SessionRecord, review?: SkillReview, reviewSource?: Parameters<ExecutionFactory['open']>[0]['reviewSource']) {
    if (session.ownTime) throw new Error('她自己的时间仅保留运行记录');
    if (session.skillReview && !review) throw new Error('后台复盘只通过 Skill 入口查看');
    const active = this.active.get(session.id);
    if (review && !reviewSource) return this.options.factory.open({ id: session.id, cwd: session.cwd, model: session.model,
      thinking: session.thinking, ref: session.ref, projectContext: false, skillReview: true, reviewUsage: active?.record.reviewUsage,
      appendPrompt: skillReviewPrompt + (active?.record.input ? '\n\n' + skillReviewFocus + '\n' + active.record.input : ''),
      tools: review.tools(), onEvent: event => this.executionEvent(session.id, event) });
    const role = review ? this.getSession(session.skillReview!.sourceId).role : session.role;
    return this.options.factory.open({ id: session.id, cwd: session.cwd, ref: session.ref, model: session.model,
      thinking: session.thinking ?? (role === 'companion' ? 'low' : undefined),
      ...(role === 'companion' ? {
        rolePrompt: companionRole,
        speakingFirst: isOutreach(active?.record), workUpdate: active?.record.source === 'notification',
        personalContext: this.options.personalMemory ? this.personalContext(session.ref) : undefined,
        projectContext: false, appendPrompt: this.options.companionPrompt, tools: this.companionTools,
      } : this.foregroundOptions(session, role, review)),
      ...(reviewSource ? { skillReview: true, reviewUsage: active?.record.reviewUsage, reviewSource } : {}),
      onEvent: event => this.executionEvent(session.id, event) });
  }

  private foregroundOptions(session: SessionRecord, role: 'worker' | 'user', review?: SkillReview) {
    const active = this.active.get(session.id);
    const skills = review ?? (this.skills.allowed(session.id)
      ? this.skills.toolsFor(session.id, active ? [active.record.id] : [], () => active?.handle?.reviewSkills?.() ?? [],
        () => !!active && this.active.get(session.id) === active && !active.abort.signal.aborted) : undefined);
    const tools = skills?.tools(false) ?? [];
    if (role === 'worker') tools.push(this.fileDeliveryTool(session));
    const collaboration = (skills ? foregroundSkillGuidance(skills.writeApproval) + '\n只有用户明确要求直接编辑技能文件时才用通用文件工具修改它。\n' : '') +
      '除非用户明确要求隔离，否则直接使用指定目录，不自行建立副本或 worktree。当前工作目录可能被其他会话同时使用。修改前核对相关文件，保留非本任务的已有修改；发现外部变化时重新读取并调整，无法协调时报告具体问题。不要覆盖或撤销他人的工作。';
    return { projectContext: true, appendPrompt: collaboration + (role === 'worker' ? '\n有文件交付时，用 work_deliver 报告本轮交给用户的最终文件，包括脚本生成的文件。' : ''), tools };
  }

  private fileDeliveryTool(session: SessionRecord): AppTool {
    return {
      name: 'work_deliver', description: '登记本轮最终交给用户的文件。paths 为完整清单，优先传相对工作目录的实际文件路径；重复调用替换本轮清单。',
      parameters: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, minItems: 1 } }, required: ['paths'] },
      execute: async ({ paths }) => {
        if (session.skillReview) throw new Error('后台复盘不能登记交付文件');
        const active = this.active.get(session.id);
        if (!active?.accepting || active.abort.signal.aborted) throw new Error('当前没有可交付的运行');
        if (!Array.isArray(paths) || !paths.length) throw new Error('请提供成果文件路径');
        const root = realpathSync(session.cwd);
        const files = paths.map(path => {
          if (typeof path !== 'string' || !path.trim()) throw new Error('无效的文件路径');
          const file = realpathSync(resolve(root, path));
          const local = relative(root, file);
          if (isAbsolute(local) || local === '..' || local.startsWith('..' + sep) || !statSync(file).isFile()) {
            throw new Error('请提供工作目录内的文件：' + path);
          }
          return local.split(sep).join('/');
        });
        active.record.files = [...new Set(files)];
        this.store.saveRun(active.record);
        return { files: active.record.files };
      },
    };
  }

  getSession(id: string) { return this.store.session(id); }
  private personalContext(history?: string) {
    try { return this.memory.notes.context(history); }
    catch (error) {
      this.emit({type:'notice',level:'warning',sessionId:this.companionId,text:this.options.formatError?.(error) ?? String(error)});
      return '';
    }
  }
  getRun(id: string) { return this.store.run(id); }

  async models(sessionId: string) {
    const session = this.getSession(sessionId);
    if (!this.options.factory.getModels) throw new Error('当前执行器不提供模型选择');
    const catalog = await this.options.factory.getModels(session.thinking);
    return { ...catalog, selected: this.getSession(sessionId).model ?? catalog.defaultModel };
  }

  async selectModel(sessionId: string, model: ModelSelection): Promise<SessionRecord> {
    const catalog = await this.models(sessionId);
    if (!catalog.models.some(item => item.provider === model.provider && item.id === model.id)) throw new Error('模型不可用，请重新打开 /model 核对模型及凭据');
    if (this.closing) throw new Error('后台正在关闭');
    const session = { ...this.getSession(sessionId), model: { provider: model.provider, id: model.id } };
    this.store.saveSession(session);
    this.emit({ type: 'session', sessionId });
    return session;
  }

  async desktopModels(providers: DesktopProviders): Promise<DesktopModels> {
    const catalog = await this.options.factory.getModels?.();
    const available = new Map<string, Map<string, DesktopModels['groups'][number]['models'][number]>>();
    for (const model of catalog?.models ?? []) {
      if (!available.has(model.provider)) available.set(model.provider, new Map());
      available.get(model.provider)!.set(model.id, { ...model, available: true });
    }
    const groups: DesktopModels['groups'] = [];
    const add = (provider: string, name: string, models: { id: string; name: string }[]) => {
      const registered = available.get(provider);
      available.delete(provider);
      if (models.length) groups.push({ provider, name, models: models.map(m =>
        registered?.get(m.id) ?? { ...m, provider, available: false }) });
    };
    for (const relay of providers.relays) add(relay.id, relay.name, relay.models.map(id => ({ id, name: id })));
    for (const preset of providers.native) {
      if (preset.configured || available.has(preset.id)) add(preset.id, preset.name, preset.models);
    }
    for (const [provider, models] of available) groups.push({ provider, name: provider, models: [...models.values()] });
    // Report the level each slot will actually run with, so clients never guess defaults or clamping.
    const main = this.getSession(this.companionId), companion = main.model ?? catalog?.defaultModel;
    const level = (selection: ModelSelection | undefined, wanted: string) => {
      const levels = groups.find(g => g.provider === selection?.provider)?.models.find(m => m.id === selection?.id)?.levels;
      return levels?.length ? clampModelThinking(levels, wanted) : wanted;
    };
    const worker = main.newWorkerModel?.model;
    return { companion: { model: companion, thinking: level(companion, main.thinking ?? 'low') },
      worker: { model: worker, thinking: level(worker ?? companion, main.newWorkerModel?.thinking ?? 'medium') }, groups };
  }

  async selectDesktopModel({ role, provider, id, thinking }: DesktopModelRequest, providers: DesktopProviders): Promise<{ pending: boolean }> {
    if (role !== 'companion' && role !== 'worker') throw Error('请选择模型用途');
    const hasModel = provider !== undefined || id !== undefined;
    let model: ModelSelection | undefined;
    if (hasModel || role === 'companion') {
      if (typeof provider !== 'string' || !provider.trim() || typeof id !== 'string' || !id.trim()) throw Error('请提供完整的模型选择');
      model = { provider: provider.trim(), id: id.trim() };
    }
    if (thinking !== undefined && (typeof thinking !== 'string' || !thinking.trim())) throw Error('思考档位必须为非空文本');
    const desktop = await this.desktopModels(providers);
    const find = (selection?: ModelSelection) => desktop.groups.find(g => g.provider === selection?.provider)?.models.find(m => m.id === selection?.id);
    if (model && !find(model)?.available) throw Error('模型不可用，请检查连接和凭据');
    const current = this.getSession(this.companionId);
    const companion = role === 'companion';
    const levels = find(model ?? desktop.companion.model)?.levels;
    const level = thinking ?? (companion ? current.thinking ?? 'low' : current.newWorkerModel?.thinking ?? 'medium');
    const clamped = levels ? clampModelThinking(levels, level) : level;
    if (this.closing) throw Error('后台正在关闭');
    this.store.saveSession(companion ? { ...current, model, thinking: clamped } : { ...current, newWorkerModel: { model, thinking: clamped } });
    this.emit({ type: 'session', sessionId: current.id });
    return { pending: companion && this.active.has(current.id) };
  }

  createSession(role: SessionRole, title: string | undefined, cwd?: string, options: { workspaceId?: string } = {}): SessionRecord {
    const session = this.newSession(role, title || '新会话', cwd, options);
    if (role === 'user' && !title) session.autoTitle = true;
    this.store.saveSession(session);
    this.emit({ type: 'session', sessionId: session.id });
    return session;
  }

  renameSession(id: string, title: string): SessionRecord {
    const session = this.getSession(id);
    if (session.role !== 'user' || !title.trim()) throw new Error('请选择普通 session 并填写新名称');
    const updated = { ...session, title: title.trim(), autoTitle: undefined };
    this.store.saveSession(updated);
    this.emit({ type: 'session', sessionId: id });
    return updated;
  }

  private async finishTitle(run: RunRecord, handle: ExecutionSession): Promise<void> {
    const title = await handle.generateTitle?.(run.input).catch(() => undefined);
    if (this.closing || this.storageError) return;
    const session = this.getSession(run.sessionId);
    if (session.autoTitle === run.id) this.renameSession(session.id, title ? Array.from(title).slice(0, 48).join('') : session.title);
  }

  private newSession(role: SessionRole, title: string, cwd?: string, options: { workspaceId?: string } = {}): SessionRecord {
    if (this.closing) throw new Error('后台正在关闭');
    // workspaceId only reopens an existing legacy copy. New sessions use cwd directly.
    const workspace = options.workspaceId ? this.getFiles().get(options.workspaceId) : undefined;
    if (workspace && workspace.status !== 'ready') throw new Error('历史副本尚未准备完成；请先核对其已有文件，不自动重建');
    const directory = workspace?.cwd ?? cwd;
    if (!directory?.trim() || !isAbsolute(directory)) throw new Error('请明确指定工作目录的绝对路径');
    const main = role === 'worker' ? this.getSession(this.companionId) : undefined;
    return {
      ...(main && { model: main.newWorkerModel?.model ?? main.model ?? this.options.defaultModel?.(),
        thinking: main.newWorkerModel?.thinking ?? 'medium' }),
      id: randomUUID(), role, title, cwd: workspacePath(directory), workspaceId: workspace?.id, createdAt: this.timestamp(),
    };
  }

  private hasCapacity(session: SessionRecord): boolean {
    if (this.active.has(session.id)) return false;
    if (session.role === 'companion') return true;
    if (session.skillReview && this.active.has(session.skillReview.sourceId)) return false;
    const working = [...this.active.keys()].map(id => this.getSession(id)).filter(item => item.role !== 'companion');
    return working.length < (this.options.maxWorkers ?? 4);
  }

  get modelChangePending() { return !!this.pendingModelChange; }

  setModelWhenIdle(change: (() => void) | undefined) {
    this.pendingModelChange = change;
    this.applyPendingModel();
  }

  private applyPendingModel() {
    if (!this.pendingModelChange || this.closing || this.hasRunningWork() || this.store.runs().some(r => r.status === 'queued')) return;
    this.pendingModelChange();
    this.pendingModelChange = undefined;
    this.emit({ type: 'model-config', sessionId: this.companionId });
  }

  private pumpQueue(): void {
    if (this.closing || this.pumping || this.storageError) return;
    this.pumping = true;
    try {
      const queued = this.store.runs().filter(run => run.status === 'queued');
      queued.sort((a, b) => Number(!!this.getSession(a.sessionId).skillReview) - Number(!!this.getSession(b.sessionId).skillReview));
      let companionBlocked = false;
      for (const { id } of queued) {
        const run = this.getRun(id);
        if (run.status !== 'queued') continue;
        const session = this.getSession(run.sessionId);
        if (session.id === this.companionId) {
          if (companionBlocked) continue;
          if (this.waitingUserRuns.has(id) && this.now() < Math.max(this.lastUserMessageAt, this.lastTypingAt) + replyWaitMs) {
            // Only this session's queue is blocked. Later notifications cannot overtake it.
            companionBlocked = true;
            continue;
          }
        }
        if (!session.skillReview && session.role !== 'companion' && !this.active.has(session.id)) {
          const reviews = [...this.active.values()].filter(item => this.getSession(item.record.sessionId).skillReview);
          const own = reviews.find(item => this.getSession(item.record.sessionId).skillReview?.sourceId === session.id);
          const review = own ?? (!this.hasCapacity(session) ? reviews[0] : undefined);
          if (review && !review.yielding) {
            review.yielding = true;
            review.abort.abort();
            void review.handle?.abort().catch(() => {});
          }
        }
        if (this.hasCapacity(session)) this.startRun(session, run);
      }
    } finally { this.pumping = false; }
    this.applyPendingModel();
  }

  submit(sessionId: string, text: string, source: RunRecord['source'] = 'user'): RunRecord {
    if (this.closing) throw new Error('后台正在关闭');
    if (!text.trim()) throw new Error('输入不能为空');
    this.getSession(sessionId);
    if (this.active.has(sessionId)) throw new Error('该 session 正在运行；请使用统一消息入口');
    const replyAfterMs = sessionId === this.companionId && source === 'user' ? this.userMessage() : undefined;
    const receipt = this.queueMessage(sessionId, text, source, { replyAfterMs });
    return this.getRun(receipt.runId);
  }

  private startRun(session: SessionRecord, run: RunRecord, privateInput?: string, phaseId?: string): void {
    if (session.role === 'companion') this.memory.interruptTidy();
    run.status = 'running'; run.startedAt = this.timestamp();
    this.store.transaction(() => {
      this.store.saveRun(run);
      const task = this.store.tasks().find(item => item.sessionId === session.id);
      if (task) this.store.saveTask({ ...task, runId: run.id, noticePending: false });
    });
    this.waitingUserRuns.delete(run.id);
    const active: ActiveRun = { record: run, abort: new AbortController(), pending: [], done: Promise.resolve(),
      deliveries: Promise.resolve(), accepting: true, privateInput, replyAfterMs: this.firstReplies.get(run.id), userRevision: this.userRevision, preview: { runId: run.id, text: '' } };
    const sessionId = session.id;
    this.active.set(sessionId, active);
    this.firstReplies.delete(run.id);
    active.done = Promise.resolve().then(() => this.execute(session, active, phaseId)).catch(error => {
      this.active.delete(sessionId);
      this.failStorage(error);
    });
    this.emit({ type: 'run', sessionId, runId: run.id });
    if (session.skillReview) this.skills.candidates.changed();
  }

  private failStorage(error: unknown): void {
    this.storageError = `工作状态无法保存，已暂停接收新执行。请修复存储后重启并核对 Pi 历史。${this.options.formatError?.(error) ?? String(error)}`;
    console.error(this.storageError);
    // A failed database cannot record its own failure. Do not fabricate a durable success.
    for (const listener of this.listeners) try {
      listener({ seq: ++this.seq, type: 'status', sessionId: this.companionId, storageError: this.storageError });
    } catch { this.listeners.delete(listener); }
    for (const [id, other] of this.active) void (this.options.factory.stop?.(id) ?? other.handle?.abort())?.catch(() => {});
  }

  delegate(title: string, goal: string, cwd?: string, options: { workspaceId?: string; attachments?: string[] } = {}): TaskRecord {
    return this.createWorker(title, goal, cwd, options);
  }

  private createWorker(title: string, goal: string, cwd?: string, options: { workspaceId?: string; attachments?: string[] } = {}, schedule?: ScheduleRecord): TaskRecord {
    if (!title.trim() || !goal.trim()) throw new Error('任务名称和目标不能为空');
    validateAttachments(options.attachments);
    const directory = options.workspaceId ? this.getFiles().get(options.workspaceId).cwd : cwd;
    if (!directory?.trim() || !isAbsolute(directory)) throw new Error('请明确指定工作目录的绝对路径');
    const session = this.newSession('worker', title, cwd, options);
    if (schedule) session.scheduledWorker = true;
    const run: RunRecord = { id: randomUUID(), sessionId: session.id, input: goal, attachments: options.attachments, source: 'delegation', status: 'queued', startedAt: '', directives: [] };
    const task: TaskRecord = {
      id: randomUUID(), sessionId: session.id, parentSessionId: this.companionId,
      title, goal, runId: run.id, noticePending: false,
    };
    this.store.transaction(() => {
      this.store.saveSession(session); this.store.saveRun(run); this.store.saveTask(task);
      if (schedule) this.store.saveSchedule({ ...schedule, lastTaskId: task.id, lastError: undefined });
    });
    this.emit({ type: 'session', sessionId: session.id });
    this.emit({ type: 'run', sessionId: session.id, runId: run.id });
    this.emit({ type: 'task', sessionId: session.id, runId: run.id });
    this.pumpQueue();
    return task;
  }

  taskResult(id: string) {
    const task = this.store.tasks().find(item => item.id === id);
    if (!task) throw new Error('找不到任务');
    const session = this.getSession(task.sessionId);
    return { task, session, run: this.getRun(task.runId), workspace: session.workspaceId ? this.getFiles().get(session.workspaceId) : undefined };
  }

  /** Display steps and file changes of a task's worker, read from its Pi session. */
  async taskSteps(id: string) {
    const task = this.store.tasks().find(item => item.id === id);
    if (!task) throw new Error('找不到任务');
    const ref = this.getSession(task.sessionId).ref;
    return ref && this.options.factory.readSteps ? this.options.factory.readSteps(ref) : { steps: [], changes: [] };
  }

  /** Attach only the current user input. Task-panel material is scoped to its original worker. */
  companionInputFor(workerId?: string) {
    const run = this.active.get(this.companionId)?.record;
    if (!run) return;
    const index = run.directives.length;
    if (!index && run.source !== 'user') return;
    const message = run.taskMessages?.[index];
    if (message && !this.store.tasks().some(task => task.id === message.taskId && task.sessionId === workerId)) return;
    return { prompt: index <= (run.mergedDirectives ?? 0) ? initialInput(run) : run.directives[index - 1]!, attachments: message?.attachments };
  }

  private companionQuoteInputs() {
    const runs = this.store.memoryRuns(this.companionId);
    const active = this.active.get(this.companionId)?.record;
    if (active) runs.push(active);
    return runs.flatMap(run =>
      [run.source === 'user' ? initialInput(run) : '', ...run.directives]
        .map((prompt, index) => ({ prompt, panel: run.taskMessages?.[index] }))
        .filter(({ prompt }, index) => (index === 0 || index > (run.mergedDirectives ?? 0)) && prompt.trim()));
  }

  async companionQuotes(references: readonly string[], workerId?: string) {
    if (!references.length) return [];
    const inputs = this.companionQuoteInputs();
    const eligible = new Set(inputs.map(({ prompt }) => prompt));
    const entries = await this.entries(this.companionId, false);
    const quotes = new Map(entries.filter(entry => entry.role === 'user')
      .map(entry => [`u${entry.id}`, entry.text]));
    return [...new Set(references)].map(reference => {
      const text = quotes.get(reference);
      const match = text === undefined ? undefined : matchQuoteInput(text, eligible);
      if (!match) throw new Error(`找不到可引用的用户原话：${reference}`);
      const { prompt, paths } = match;
      const panels = inputs.flatMap(input => input.prompt === prompt && input.panel ? [input.panel] : []);
      if (!panels.length) return { prompt };
      if (!workerId) throw new Error(`不能在 work_delegate 中引用任务面板消息：${reference}。请用 work_message 发给原 worker。`);
      if (!this.store.tasks().some(task => task.id === panels[0]!.taskId && task.sessionId === workerId)) {
        throw new Error(`不能引用其他任务的面板消息：${reference}。只能发给原 worker。`);
      }
      // Identical panel text can accompany different screenshots. Use the paths recorded by Pi.
      const panel = panels.length === 1 ? panels[0] : panels.find(({ attachments }) => {
        const resolved = new Set(attachments?.map(path => resolve(path)));
        return resolved.size === paths.size && [...resolved].every(path => paths.has(path));
      });
      if (!panel) throw new Error(`无法确认这条面板消息的附件：${reference}`);
      return { prompt, attachments: panel.attachments };
    });
  }

  listTasks() {
    return this.store.tasks().map(task => ({
      id: task.id, sessionId: task.sessionId, title: task.title, status: this.getRun(task.runId).status,
    }));
  }

  async send(sessionId: string, input: string | { queuedRunId: string }, mode?: MessageMode, source: RunRecord['source'] = 'user', attachments?: string[], message?: TaskMessage): Promise<MessageReceipt> {
    if (this.closing) throw new Error('后台正在关闭');
    if (this.storageError) throw new Error(this.storageError);
    const session = this.getSession(sessionId);
    if (session.skillReview || session.ownTime) throw new Error('后台会话不接受用户消息');
    mode ??= session.role === 'companion' && source === 'user' && typeof input === 'string' && !input.startsWith('/') ? 'steer' : 'followUp';
    if (mode !== 'steer' && mode !== 'followUp') throw new Error('消息模式必须为 steer 或 followUp');
    const queued = typeof input === 'string' ? undefined : this.getRun(input.queuedRunId);
    if (queued && (queued.sessionId !== sessionId || mode !== 'steer')) throw new Error('只能引导当前会话的排队消息');
    const previousDelivery = () => {
      if (!queued) return;
      const current = this.getRun(queued.id);
      if (current.status === 'steered') return { runId: current.id, delivery: 'steering' as const };
      if (current.status === 'running' || current.status === 'returned') return { runId: current.id, delivery: 'started' as const };
      if (current.status !== 'queued') throw new Error('这条消息已停止或中断；请核对后重新发送');
    };
    const previous = previousDelivery();
    if (previous) return previous;
    const text = queued ? initialInput(queued) : input as string;
    attachments = queued?.attachments ?? attachments;
    message = queued?.taskMessages?.[0] ?? message;
    validateAttachments(attachments);
    if (session.role === 'companion' && /^\/(compact|fork)(\s|$)/.test(text)) throw new Error('主 Agent 自动管理上下文；手动压缩与历史分支用于普通 session 和 worker');
    if (!text.trim()) throw new Error('输入不能为空');
    const active = this.active.get(sessionId);
    if (active?.record.stopRequested) throw new Error('该会话正在停止；停止完成后可继续发送消息');
    const replyAfterMs = sessionId === this.companionId && source === 'user' && !queued ? this.userMessage() : undefined;
    if (!active) {
      if (!queued) return this.queueMessage(sessionId, text, source, { attachments, message, replyAfterMs });
      this.pumpQueue();
      return { runId: queued.id, delivery: this.getRun(queued.id).status === 'queued' ? 'queued' : 'started' };
    }
    const enqueue = () => this.queueMessage(sessionId, text, queued?.source ?? source, { existingId: queued?.id, attachments, message, replyAfterMs });
    if (mode === 'followUp' || !active.accepting || isOutreach(active.record)) return enqueue();
    // Serialize input delivery only, never other sessions or the shared directory.
    const delivery = active.deliveries.then(async (): Promise<MessageReceipt> => {
      if (this.closing) throw new Error('后台正在关闭');
      const previous = previousDelivery();
      if (previous) return previous;
      if (active.record.stopRequested) throw new Error('该会话正在停止；消息未发送');
      if (!active.accepting) return enqueue();
      const index = active.record.directives.length;
      active.record.directives.push(text);
      if (message) (active.record.taskMessages ??= [null])[index + 1] = message;
      this.touchSession(sessionId);
      this.store.transaction(() => {
        this.store.saveRun(active.record);
        // Accepted into the active run, not a second executable turn. This also
        // makes repeated clicks safe; acceptance does not prove model consumption.
        if (queued) this.store.saveRun({ ...queued, status: 'steered', endedAt: new Date().toISOString() });
      });
      if (queued) {
        this.waitingUserRuns.delete(queued.id);
        this.emit({ type: 'run', sessionId, runId: queued.id });
      }
      this.emit({ type: 'run', sessionId, runId: active.record.id });
      let removed = false;
      const removeDirective = () => {
        if (removed) return;
        removed = true;
        if (active.record.directives[index] === text) {
          active.record.directives.splice(index, 1);
          active.record.taskMessages?.splice(index + 1, 1);
        }
        this.store.saveRun(active.record);
        this.emit({ type: 'run', sessionId, runId: active.record.id });
      };
      try {
        // Keep startup messages ahead of later input until the initial buffer is drained.
        if (!active.handle || active.pending.length) active.pending.push({ text, source: queued?.source ?? source, queuedId: queued?.id, attachments, message, index });
        else if (!await active.handle.steer(text, attachments)) {
          removeDirective();
          if (active.record.stopRequested || active.shutdown || this.closing) throw new Error('执行已停止，消息未发送；可核对后重新发送');
          return enqueue();
        }
      } catch (error) {
        removeDirective();
        if (queued) {
          this.store.saveRun({ ...queued, status: active.record.stopRequested ? 'stopped' : 'interrupted',
            endedAt: new Date().toISOString(), error: '引导未确认送达；核对当前记录后再发送，不自动重试。' });
          this.emit({ type: 'run', sessionId, runId: queued.id });
        }
        throw error;
      }
      return { runId: active.record.id, delivery: 'steering' };
    });
    active.deliveries = delivery.catch(() => {});
    return delivery;
  }

  private queueMessage(sessionId: string, text: string, source: RunRecord['source'], options: {
    existingId?: string; attachments?: string[]; message?: TaskMessage; replyAfterMs?: number; notice?: Pick<RunRecord, 'taskIds' | 'reportedRuns'>;
  } = {}): MessageReceipt {
    const { existingId, attachments, message, notice } = options;
    const wait = sessionId === this.companionId && source === 'user' && !existingId && !this.active.has(sessionId);
    const latest = wait && this.waitingUserRuns.size && canMergeInput(text, attachments, message)
      ? this.store.runs().findLast(item => item.sessionId === sessionId && item.status === 'queued' && item.source === 'user') : undefined;
    const run: RunRecord = latest && this.waitingUserRuns.has(latest.id) && canMergeInput(latest.input, latest.attachments, latest.taskMessages?.[0])
      ? { ...latest, directives: [...latest.directives, text], mergedDirectives: latest.directives.length + 1 }
      : existingId
        ? { ...this.getRun(existingId), status: 'queued', endedAt: undefined, error: undefined }
        : { id: randomUUID(), sessionId, input: text, attachments, ...(message && { taskMessages: [message] }), ...notice, source, status: 'queued', startedAt: '', directives: [] };
    if (options.replyAfterMs !== undefined) this.firstReplies.set(run.id, options.replyAfterMs);
    const session = this.getSession(sessionId);
    if (session.autoTitle === true && source === 'user') {
      this.store.transaction(() => {
        this.store.saveRun(run);
        this.store.saveSession({ ...session, autoTitle: run.id, updatedAt: this.timestamp(),
          title: Array.from(text.trim().split(/\r?\n/, 1)[0]!).slice(0, 48).join('') });
      });
      this.emit({ type: 'session', sessionId });
    } else {
      this.store.saveRun(run);
      if (wait) {
        this.lastUserMessageAt = this.now();
        this.waitingUserRuns.add(run.id);
      }
      if (source !== 'notification' && source !== 'review') this.touchSession(sessionId);
    }
    if (!this.active.has(sessionId)) {
      const task = this.store.tasks().find(item => item.sessionId === sessionId);
      const first = this.store.runs().find(item => item.sessionId === sessionId && item.status === 'queued');
      if (task && first) this.store.saveTask({ ...task, runId: first.id });
    }
    this.emit({ type: 'run', sessionId, runId: run.id });
    this.pumpQueue();
    return { runId: run.id, delivery: this.getRun(run.id).status === 'queued' ? 'queued' : 'started' };
  }

  cancelQueued(sessionId: string, runId: string): void {
    if (this.closing) throw new Error('后台正在关闭');
    const run = this.getRun(runId);
    if (run.sessionId !== sessionId) throw new Error('消息不属于此会话');
    if (run.status === 'stopped') return;
    if (run.status !== 'queued') throw new Error('消息已开始执行或引导，不能从等待列表取消');
    this.store.saveRun({ ...run, status: 'stopped', endedAt: new Date().toISOString(), error: '用户取消了这条排队消息。' });
    this.waitingUserRuns.delete(runId);
    this.firstReplies.delete(runId);
    if (!this.active.has(sessionId)) {
      const next = this.store.runs().find(item => item.sessionId === sessionId && item.status === 'queued');
      const task = this.store.tasks().find(item => item.sessionId === sessionId);
      if (next && task) this.store.saveTask({ ...task, runId: next.id });
    }
    this.emit({ type: 'run', sessionId, runId });
    this.pumpQueue();
  }

  private endQueued(sessionId: string, status: 'stopped' | 'interrupted', reason: string): void {
    for (const run of this.store.runs().filter(item => item.sessionId === sessionId && item.status === 'queued')) {
      run.status = status; run.error = reason; run.endedAt = new Date().toISOString();
      this.store.saveRun(run);
      this.waitingUserRuns.delete(run.id);
      this.firstReplies.delete(run.id);
      this.emit({ type: 'run', sessionId, runId: run.id });
    }
  }

  async stop(sessionId: string): Promise<void> {
    this.getSession(sessionId);
    if (this.storageError) { await this.options.factory.stop?.(sessionId); return; }
    this.endQueued(sessionId, 'stopped', '排队消息未执行；已随本次停止取消，可按需重新发送。');
    const active = this.active.get(sessionId);
    if (!active) { this.applyPendingModel(); return; }
    active.record.stopRequested = true;
    this.store.saveRun(active.record);
    this.emit({ type: 'run', sessionId, runId: active.record.id });
    active.abort.abort();
    if (this.options.factory.stop) await this.options.factory.stop(sessionId);
    else await active.handle?.abort();
    await active.done;
  }

  resume(sessionId: string): Promise<MessageReceipt> {
    // Cancelled/unstarted follow-ups require their own explicit resend. Repeated
    // resume clicks must not recursively embed the previous resume instruction.
    const inputs = this.store.runs().filter(run => run.sessionId === sessionId && (run.source === 'user' || run.source === 'delegation'));
    const previous = inputs.findLast(run => run.startedAt) ?? inputs[0];
    if (!previous) throw new Error('没有可继续的工作记录');
    return this.send(sessionId,
      `用户要求继续这项工作。先核对原会话、当前文件和产物；此前的中断不代表外部操作没有发生，不盲目重放。\n原始要求：\n${previous.input}\n后续要求：\n${previous.directives.join('\n')}`,
      'steer', 'resume', previous.attachments);
  }

  async history(sessionId: string): Promise<string> {
    const session = this.getSession(sessionId);
    if (session.skillReview) throw new Error('请通过 Skill 列表查看复盘');
    const ref = session.ref;
    if (!ref) return '';
    const raw = await this.options.factory.readHistory(ref);
    if (sessionId !== this.companionId) return raw;
    return raw.split('\n').filter(line => {
      try {
        const entry = JSON.parse(line);
        return entry.customType !== 'miku-environment' &&
          !(entry.customType === 'miku-outreach-message' && typeof entry.content === 'string' && entry.content.startsWith('（现在 '));
      } catch { return true; }
    }).join('\n');
  }

  conversation(sessionId: string, before?: string) {
    const rows = this.store.conversationRuns(sessionId, before);
    const turns = rows.slice(0, 3).reverse().map(run => ({
      id: run.id, status: run.status, source: run.source,
      input: run.source === 'resume' ? '/resume' : run.input,
      attachments: run.attachments, interruptions: run.directives,
      // An interrupted run can retain a preview for the TUI. It isn't a final answer.
      reply: run.status === 'returned' ? run.result : undefined,
    }));
    return { turns, nextBefore: rows.length > 3 ? turns[0]!.id : undefined };
  }

  private executionEvent(sessionId: string, event: HarnessEvent): void {
    if (event.type === 'resource-diagnostics') {
      if (!this.closing) this.options.resourceDiagnostics?.(event.loaded, event.failed);
      return;
    }
    if (event.type === 'review-usage') {
      const active = this.active.get(sessionId);
      if (active) {
        active.record.reviewUsage = {iterations: event.iterations, inputTokens: event.inputTokens};
        this.store.saveRun(active.record);
      }
      return;
    }
    if (this.closing) return;
    if (event.type === 'skill-used') {
      try { this.skills.library.use(event); }
      catch (error) { this.skillLibraryWarning(error); }
      return;
    }
    if (this.getSession(sessionId).skillReview && event.type !== 'notice') return;
    if (event.type === 'interaction' || event.type === 'interaction-end') {
      if (event.type === 'interaction') this.interactions.set(event.interaction.id, { sessionId, request: event.interaction });
      else this.interactions.delete(event.id);
    }
    const active = this.active.get(sessionId);
    // A persistent MCP connection can report a problem while the model is idle.
    const run = active?.record ?? (event.type === 'notice' ? this.store.runs().findLast(item => item.sessionId === sessionId) : undefined);
    if (!run) { if (event.type === 'interaction' || event.type === 'interaction-end') this.emit({ ...event, sessionId }); return; }
    if (event.type === 'notice') {
      const { text, level, link } = event;
      run.notices = [...(run.notices ?? []), { text: text.slice(-12000), level, ...(link ? { link } : {}) }].slice(-20);
      this.store.saveRun(run);
    } else if (active) {
      if (event.type === 'tool-end' && !event.isError && (event.name === 'write' || event.name === 'edit')) run.changedFiles = true;
      if (event.type === 'next-reply') {
        if (sessionId !== this.companionId) return;
        if (event.text && (run.source !== 'review' || isOutreach(run))) {
          (run.earlierReplies ??= []).push({ after: active.preview.after ?? run.directives.length, text: event.text });
          this.store.saveRun(run);
        }
      }
      const after = event.type === 'text' && sessionId === this.companionId && active.preview.after === undefined ? run.directives.length : undefined;
      const update = { ...event, after, runId: run.id, sessionId };
      active.preview = updateRunPreview(active.preview, update) ?? active.preview;
      this.emit(update);
      return;
    }
    this.emit({ ...event, sessionId, runId: run.id });
  }

  private async execute(session: SessionRecord, active: ActiveRun, phaseId?: string): Promise<void> {
    const run = active.record;
    const previousRef = session.ref;
    const source = session.skillReview;
    const review = this.skills.prepare(session, () => active.handle?.reviewSkills?.() ?? [], () => !this.closing && !active.abort.signal.aborted);
    try {
      active.abort.signal.throwIfAborted();
      // Old sessions retain their actual cwd; never rebuild or relocate their files.
      workspacePath(session.cwd);
      if (source && !this.skills.allowed(source.sourceId)) throw new Error('来源会话已排除');
      const input = review ? this.skills.input(session, run.input) : undefined;
      const reviewSource = input?.reviewSource;
      active.handle = await this.openSession(session, review, reviewSource);
      const mayRun = !run.stopRequested && !active.shutdown && !active.yielding;
      if (mayRun || (reviewSource && active.yielding && !run.stopRequested && !active.shutdown)) {
        session.ref = active.handle.ref;
        // Model selection may have changed while this execution was opening.
        this.store.saveSession({ ...this.getSession(session.id), ref: session.ref });
        this.emit({ type: 'session', sessionId: session.id });
      }
      if (mayRun) {
        const fork = run.input.match(/^\/fork\s+(\S+)$/);
        const compact = run.input.match(/^\/compact(?:\s+([\s\S]*))?$/);
        const pending = input ? (async () => {
          // A fork already contains the worker's user messages before the review starts.
          const resumed = previousRef && (await this.options.factory.readEntries?.(previousRef))?.some(entry => entry.role === 'user'
            && (!reviewSource || entry.text.startsWith(skillReviewPrompt + '\n\n' + skillReviewToolNotice)));
          const material = resumed ? (review?.writeApproval ? '请从当前复盘记录继续，已暂存的修改可以用 skill_view 读取。'
            : '请从当前复盘记录继续，可以用 skill_view 读取当前做法。')
            : await input.text();
          active.abort.signal.throwIfAborted();
          return active.handle!.run(material);
        })() : fork ? (async () => {
          if (!active.handle?.fork) throw new Error('当前执行器不支持历史分支');
          const result = await active.handle.fork(fork[1]!);
          const created = { ...this.newSession('user', `${session.title} · 分支`, session.cwd), ref: result.ref, model: session.model, thinking: session.thinking };
          this.store.saveSession(created); this.emit({ type: 'session', sessionId: created.id });
          return { text: `已建立独立历史分支「${created.title}」。工作目录仍为 ${created.cwd}，文件没有回退。\n会话：${created.id}` };
        })() : compact ? (async () => {
          if (!active.handle?.compact) throw new Error('当前执行器不支持手动压缩');
          return { text: await active.handle.compact(compact[1]) };
        })() : active.handle.run(active.privateInput ?? initialInput(run), run.attachments,
          session.id === this.companionId && (run.source === 'user' || run.source === 'notification')
            ? this.environment(active.replyAfterMs) : undefined);
        // Observe rejection immediately while queued steering is being delivered.
        // The original promise is still awaited below; failures are not treated as success.
        void pending.catch(() => {});
        if (this.getSession(session.id).autoTitle === run.id) {
          void this.finishTitle(run, active.handle).catch(error => this.failStorage(error));
        }
        // Steering is queued by Pi and takes effect at its documented turn boundary.
        await active.deliveries;
        let removed = 0;
        for (const { text, source, queuedId, attachments, message, index } of active.pending) {
          if (!await active.handle.steer(text, attachments)) {
            run.directives.splice(index - removed, 1);
            run.taskMessages?.splice(index - removed + 1, 1);
            removed++;
            this.store.saveRun(run);
            this.emit({ type: 'run', sessionId: session.id, runId: run.id });
            if (!run.stopRequested && !active.shutdown && !this.closing) this.queueMessage(session.id, text, source, { existingId: queuedId, attachments, message });
            else if (queuedId) {
              this.store.saveRun({ ...this.getRun(queuedId), status: run.stopRequested ? 'stopped' : 'interrupted',
                endedAt: new Date().toISOString(), error: '执行已停止，引导未送达。' });
              this.emit({ type: 'run', sessionId: session.id, runId: queuedId });
            }
          }
        }
        active.pending.length = 0;
        const result: RunResult = await pending;
        if (result.evidence && !review && this.skills.allowed(session.id)) run.evidence = result.evidence;
        if (review && source && !active.abort.signal.aborted && !this.closing) {
          const ids = await review.finish();
          const error = run.notices?.findLast(notice => notice.level === 'error' && (!reviewSource || notice.text.startsWith('skill_manage：')));
          run.result = (result.reviewLimit ? '复盘达到' + result.reviewLimit + '预算。' : '') +
            (ids.length ? (review.writeApproval ? '待确认：' : '') + this.skills.candidates.summarize(ids)
              : error ? '未能提交改动：' + error.text.split(/\r?\n/, 1)[0] : '复盘完成，没有需要改的做法。');
        } else if (!review) run.result = run.source === 'review' && result.text.trim() === 'NO_REPLY' ? '' : result.text;
      }
      run.status = run.stopRequested ? 'stopped' : active.shutdown ? 'interrupted' : 'returned';
    } catch (error) {
      if (!run.stopRequested && !active.shutdown && !active.yielding) await active.handle?.abort().catch(() => {});
      run.result ??= active.preview.text || undefined;
      run.status = run.stopRequested ? 'stopped' : active.shutdown ? 'interrupted' : 'failed';
      run.error = this.options.formatError?.(error) ?? (error instanceof Error ? error.message : String(error));
      if (review && run.status === 'failed' && !this.skills.candidates.draft(session.id))
        run.result = '未能提交改动：' + run.error.split(/\r?\n/, 1)[0];
    } finally {
      active.accepting = false;
      await active.deliveries;
      // A process can exit inside a first extension command before Pi writes any
      // conversation. Clear only that never-created new reference, not old history.
      if (!previousRef && session.ref && run.status !== 'returned') {
        try { await this.options.factory.readHistory(session.ref); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            this.store.saveSession({ ...this.getSession(session.id), ref: undefined });
            this.emit({ type: 'session', sessionId: session.id });
          }
        }
      }
      if (review && !this.closing) {
        try { await active.handle?.dispose(); }
        catch (error) { run.notices = [...run.notices ?? [], { level: 'warning', text: this.options.formatError?.(error) ?? String(error) }]; }
      }
      // The factory retains idle session runtimes and tool connections across turns.
      run.endedAt = this.timestamp();
      if (active.preview.after !== undefined && active.preview.after < run.directives.length) run.replyAfter = active.preview.after;
      if (review && active.yielding && !this.closing && !run.stopRequested) {
        run.status = 'queued'; delete run.error; delete run.result; delete run.endedAt;
      } else if (review && (run.status === 'returned' || run.status === 'stopped')) {
        this.skills.candidates.saveDraft(session.id);
      }
      this.store.transaction(() => {
        this.store.saveRun(run);
        const task = this.store.tasks().find(item => item.sessionId === session.id);
        if (task) this.store.saveTask({ ...task, noticePending: true });
        if (run.source === 'notification' && run.status === 'returned') {
          for (const item of this.store.tasks()) if (run.reportedRuns?.[item.id] === item.runId) {
            this.store.saveTask({ ...item, noticePending: false });
          }
        }
        if (session.role === 'companion' && run.status === 'returned' && run.result) {
          this.outreach.mention(this.now(), run.result);
          const links = new Set(Array.from(run.result.matchAll(/\]\(<?miku:skill\/([\w-]+)>?\)/g), match => match[1]));
          if (links.size) {
            const ids = this.skills.candidates.unmentioned(() => true).flatMap(({ id }) => links.has(id) ? [id] : []);
            if (ids.length) this.skills.candidates.markMentioned(ids);
          }
        }
      });
      const outreach = isOutreach(run);
      if (session.id === this.companionId && !this.closing) {
        if (run.trigger) {
          const contact = run.trigger === 'greeting' || run.trigger === 'outreach';
          const spoken = run.status === 'returned' && !!run.result?.trim();
          this.outreach.finished(this.now(), spoken ? contact && active.userRevision === this.userRevision ? 'contact' : 'focus' : 'silent');
          if (run.trigger === 'focus-start' && this.focusOwnTime && this.focusOwnTime.phaseId === phaseId) {
            if (spoken) this.focusOwnTime.ready = true;
            else this.focusOwnTime = undefined;
          }
        } else if (run.source === 'notification' && run.status === 'returned') this.outreach.finished(this.now(), 'report');
        if (run.status === 'returned' && (run.source === 'user' || run.directives.length) && run.result) {
          this.chat.replyAt = this.now();
          this.store.saveLife('chat', this.chat);
        }
      }
      this.active.delete(session.id);
      for (const [id, item] of this.interactions) if (item.sessionId === session.id) this.interactions.delete(id);
      this.emit({ type: 'run', sessionId: session.id, runId: run.id });
      if (review) this.skills.candidates.changed();
      if (this.closing || (!outreach && (run.status === 'failed' || run.status === 'interrupted'))) {
        this.endQueued(session.id, 'interrupted', '前一轮未正常完成，排队消息未执行；核对记录后显式继续。');
      }
      this.pumpQueue();
      if (!this.closing && !this.storageError) {
        if (source && run.status !== 'queued') this.skills.afterDelivery(source.sourceId, run.status === 'returned');
        else if (run.status === 'returned' && session.role !== 'companion') {
          this.skills.afterDelivery(session.id, !!run.evidence && !!run.result?.trim());
        }
        if (run.source !== 'notification' || run.status === 'returned') this.drainNotifications();
      }
    }
  }

  private drainNotifications(): void {
    if (this.options.notifyCompanion === false || this.active.has(this.companionId) || this.closing || this.storageError) return;
    const lastNotice = this.store.runs().findLast(run => run.source === 'notification');
    const lastUser = this.store.runs().findLast(run => run.sessionId === this.companionId && run.source === 'user');
    if (lastNotice?.status === 'queued') return;
    if (lastNotice?.status === 'stopped' && (!lastUser || lastUser.startedAt <= (lastNotice.startedAt || lastNotice.endedAt || ''))) return;
    // Retry delivery using the existing notification run, never replay worker work.
    if (lastNotice?.status === 'failed' && this.now() - Date.parse(lastNotice.endedAt ?? lastNotice.startedAt) < 60000) return;
    const pending = this.store.tasks().filter(task => task.noticePending && !this.active.has(task.sessionId)
      && !this.store.runs().some(run => run.sessionId === task.sessionId && run.status === 'queued'));
    if (pending.length === 0) return;
    const results = pending.map(task => {
      const run = this.getRun(task.runId);
      return { id: task.id, title: task.title, status: run.status, result: run.result ?? '', files: run.files, error: run.error };
    });
    this.queueMessage(this.companionId, `工作有更新：${JSON.stringify(results)}。`, 'notification', { notice: {
      taskIds: pending.map(task => task.id),
      reportedRuns: Object.fromEntries(pending.map(task => [task.id, task.runId])),
    } });
  }

  async wait(sessionId: string): Promise<void> {
    while (this.active.has(sessionId)) await this.active.get(sessionId)!.done;
  }

  private touchSession(id: string): void {
    this.store.saveSession({ ...this.getSession(id), updatedAt: this.timestamp() });
    this.emit({ type: 'session', sessionId: id });
  }

  listSchedules() { return this.store.schedules(); }

  saveSchedule(input: ScheduleInput, id?: string): ScheduleRecord {
    if (this.closing) throw new Error('后台正在关闭');
    const old = id ? this.getSchedule(id) : undefined;
    const prepared = prepareSchedule(input, this.now());
    const job = { ...old, ...prepared, id: old?.id ?? randomUUID(), enabled: old?.enabled ?? true, lastError: undefined };
    this.store.saveSchedule(job); return job;
  }

  private getSchedule(id: string): ScheduleRecord {
    const job = this.store.schedules().find(item => item.id === id);
    if (!job) throw new Error('找不到定时安排');
    return job;
  }

  private pauseInterruptedSchedules(sessionIds: Set<string>): void {
    for (const job of this.store.schedules()) {
      const task = this.store.tasks().find(item => item.id === job.lastTaskId);
      if (task && sessionIds.has(task.sessionId)) this.store.saveSchedule({ ...job, enabled: false,
        lastError: '上次定时工作已中断；核对现状后再恢复安排。' });
    }
  }

  controlSchedule(id: string, action: 'pause' | 'resume' | 'remove'): void {
    if (this.closing) throw new Error('后台正在关闭');
    const job = this.getSchedule(id);
    if (action === 'resume') {
      const nextRunAt = nextSchedule(job.when, job.timezone, this.now());
      if (nextRunAt === undefined) throw new Error('请先更新已经过去的一次性执行时间');
      this.store.saveSchedule({ ...job, enabled: true, nextRunAt, lastError: undefined });
      return;
    }
    if (action !== 'pause' && action !== 'remove') throw new Error('未知定时操作');
    if (action === 'remove') this.store.deleteSchedule(id);
    else this.store.saveSchedule({ ...job, enabled: false });
    const task = this.store.tasks().find(item => item.id === job.lastTaskId);
    if (task && !this.active.has(task.sessionId)) this.endQueued(task.sessionId, 'stopped', '定时安排已暂停或删除，未开始的工作取消。');
  }

  startBackground(): void {
    if (this.timer || this.closing) return;
    this.drainNotifications();
    this.timer = setInterval(() => {
      try { this.backgroundTick(); }
      catch (error) { this.failStorage(error); }
    }, 1000);
    this.timer.unref();
  }

  backgroundTick(): void {
    if (this.closing || this.storageError) return;
    const now = this.now();
    for (const job of this.store.schedules()) {
      if (!job.enabled || job.nextRunAt === undefined || job.nextRunAt > now) continue;
      const task = this.store.tasks().find(item => item.id === job.lastTaskId);
      // Includes queued work and follow-up turns in the same worker.
      if (task && (this.active.has(task.sessionId)
        || this.store.runs().some(run => run.sessionId === task.sessionId && run.status === 'queued'))) continue;
      try {
        const nextRunAt = nextSchedule(job.when, job.timezone, now);
        const advanced = { ...job, nextRunAt, enabled: nextRunAt !== undefined };
        this.createWorker(job.title, job.goal, job.cwd, {}, advanced);
      } catch (error) {
        this.store.saveSchedule({ ...job, enabled: false, lastError: this.options.formatError?.(error)
          ?? (error instanceof Error ? error.message : String(error)) });
      }
    }
    this.drainNotifications();
    if (this.waitingUserRuns.size) this.pumpQueue();
    else this.applyPendingModel();
    try {
      this.skills.library.tick(now, cutoff => !this.active.size && this.store.skillCuratorIdle(cutoff), error => this.skillLibraryWarning(error));
    } catch (error) { this.skillLibraryWarning(error); }
    if (this.options.personalMemory) this.memory.tick();
    this.lifeTick(now);
  }

  private skillLibraryWarning(error: unknown) {
    this.emit({ type: 'notice', sessionId: this.companionId, level: 'warning',
      text: 'Skill 库维护失败：' + (this.options.formatError?.(error) ?? String(error)) });
  }

  private getFiles(): WorkspaceManager { return this.files ??= new WorkspaceManager(this.options.dataDir); }
  listWorkspaces() { return this.getFiles().snapshot(); }
  private fileJob<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('后台正在关闭'));
    const promise = action(); this.fileJobs.add(promise);
    void promise.finally(() => this.fileJobs.delete(promise)).catch(() => {});
    return promise;
  }
  checkpoint(sessionId: string) {
    return this.fileJob(async () => {
      const session = this.getSession(sessionId);
      if (!session.workspaceId) throw new Error('此会话直接修改项目，不生成副本快照；checkpoint 仅用于保留的历史副本');
      const workspace = this.getFiles().get(session.workspaceId);
      if (workspace.status !== 'ready') throw new Error('历史副本未准备完成，不自动重建');
      if ([...this.active.keys()].some(id => this.getFiles().conflicts(this.getSession(id).cwd, workspace.cwd))) throw new Error('请等待使用此历史副本的会话结束后再手动保存');
      const release = await this.getFiles().acquire(workspace.cwd);
      try { return await this.getFiles().checkpoint(workspace.id); } finally { release(); }
    });
  }
  revisionDiff(id: string) { return this.fileJob(() => this.getFiles().diff(id)); }
  applyRevision(id: string) { return this.fileJob(() => this.getFiles().apply(id)); }
  undoOperation(id: string) { return this.fileJob(() => this.getFiles().undo(id)); }
  recoverOperation(id: string, action: 'finish' | 'rollback') { return this.fileJob(() => this.getFiles().recover(id, action)); }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.timer);
    const ownTimeStopped = this.ownTime.close();
    const memoryStopped = this.memory.close();
    try {
      if (!this.storageError) {
        this.pauseInterruptedSchedules(new Set(this.store.runs().filter(run => ['running', 'queued'].includes(run.status) && !run.stopRequested).map(run => run.sessionId)));
        for (const session of this.store.sessions()) this.endQueued(session.id, 'interrupted', '后台关闭，排队消息保留但不自动执行。');
      }
    } catch (error) { this.failStorage(error); }
    const running = [...this.active.values()];
    for (const active of running) { active.shutdown = true; active.abort.abort(); }
    for (const active of running) void active.handle?.abort().catch(() => {});
    try {
      await this.options.factory.close();
      await Promise.all([memoryStopped, ownTimeStopped]);
      await Promise.allSettled(running.map(active => active.done));
      await Promise.allSettled([...this.fileJobs]);
    }
    finally {
      await this.files?.close();
      this.skills.candidates.close();
      this.store.close();
      this.listeners.clear();
    }
  }
}
