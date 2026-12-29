import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, statSync, unlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { setImmediate as yieldToIO } from 'node:timers/promises';
import { clampModelThinking, companionInputIndex, companionUserLabel, type AppTool, type ExecutionFactory, type ExecutionSession, type HarnessEvent, type Interaction, type InteractionAnswer, type ModelSelection, type SessionRole, type RunResult } from '../harness/index.js';
import { aboutYouEdit, memoryUndoMs } from '../note-limits.js';
import { updateRunPreview } from '../preview.js';
import { modelRemoved, requireActiveModel } from '../model-connections.js';
import { workingDirectory } from './directory.js';
import { type SkillReview, foregroundSkillGuidance, skillReviewFocus, skillReviewPrompt, skillReviewToolNotice } from '../skills/index.js';
import { WorkSkillReviews } from './skill-reviews.js';
import { WorkStore } from './store.js';
import { chatPictures, imageIndices } from './chat-images.js';
export { checkRegisteredHome, dataIdentity, verifyDataCopy } from './relocate.js';
import { arcadeInput, companionRole, environmentLine, firstHello, focusInput, greetingInput, outreachInput, ownTimeRole, reflectionPrompt, taskEndPrefix, taskStatuses, workerBackground, scheduledUserWords, changedFilesLabel, type FocusNode } from '../companion/index.js';
import { Arcade, type ArcadeStanding } from '../arcade.js';
import { WorkMemory } from './personal-memory.js';
import { batchNotice, noticeParts } from './notices.js';
import { Outreach, type Share } from './outreach.js';
import { OwnTime } from './own-time.js';
import { Presence } from './presence.js';
import type { PomodoroTransition } from '../pomodoro.js';
import { nextSchedule, prepareSchedule } from './schedules.js';
import type { DiaryAuthor, DiaryReply, ConversationPage, DesktopModelRequest, DesktopModels, DesktopProviders, ListeningRequest, PomodoroState, RoomAction, TypingState } from '../protocol.js';
import type { MessageMode, MessageReceipt, ProactiveTrigger, RunPreview, RunRecord, TaskMessage, ScheduleInput, ScheduleRecord, SessionRecord, TaskRecord, WorkEvent } from './types.js';
export type { MessageMode, MessageReceipt, RunPreview, RunRecord, RunStatus, SessionRecord, TaskRecord, WorkEvent, WorkSnapshot } from './types.js';
export type { ScheduleInput, ScheduleRecord } from './types.js';

interface ActiveRun {
  abort: AbortController;
  record: RunRecord;
  model?: ModelSelection;
  handle?: ExecutionSession;
  pending: { text: string; source: RunRecord['source']; queuedId?: string; attachments?: string[]; message?: TaskMessage; replyAfterMs?: number }[];
  done: Promise<void>;
  deliveries: Promise<unknown>;
  accepting: boolean;
  stopping?: Promise<void>;
  privateInput?: (environment: string, active: ActiveRun) => string | undefined;
  currentOpening?: () => boolean;
  share?: Share;
  arcadeSeen?: ArcadeStanding;
  confirmEnvironment?: () => void;
  roomAction?: RoomAction;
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

const defaultThinking = 'medium';
const replyWaitMs = 2000;
const pickerWaitMs = 5000;
const minute = 60_000;

function initialInput(run: RunRecord): string {
  return run.mergedDirectives ? [run.input, ...run.directives.slice(0, run.mergedDirectives)].join('\n\n') : run.input;
}

function referencedInput(run: RunRecord, index=0, refs=run.folderRefs, legacy=false) {
  const text = index ? run.directives[index-1]! : initialInput(run);
  const folders = refs?.[index];
  if (!folders?.length) return text;
  const block = '用户引用的文件夹（仅路径）：\n' + folders.join('\n') + '\n\n';
  const header = !legacy && run.taskMessages?.[index] && text.match(/^（用户在看任务「[\s\S]*?」，taskId：[^\r\n]+。）\r?\n/);
  return header ? header[0] + block + text.slice(header[0].length) : block + text;
}

interface CompanionInput { prompt: string; attachments?: string[]; context?: string; }

function panelInput(prompt: string, panel: TaskMessage): CompanionInput {
  const suffix = panel.text.trim() ? '用户原话：' + panel.text : '用户没有另外说话。';
  const context = prompt.endsWith('\n' + suffix) ? prompt.slice(0, -suffix.length - 1) : prompt;
  return { prompt: panel.text, attachments: panel.attachments, context };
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
  private lastDeletion?: { digest: string; expires: number };
  private readonly outreach: Outreach;
  private readonly arcade: Arcade;
  private readonly ownTime: OwnTime;
  private readonly presence: Presence;
  private listening?: ListeningRequest;
  private roomAction?: RoomAction;
  private focusState?: PomodoroState;
  private openingRevision = 0;
  private focusRest?: Extract<FocusNode, { kind: 'rest' }>;
  private focusNode?: { node: FocusNode; at: number; wait?: string };
  private readonly focusSpoken = new Map<FocusNode['kind'], number>();
  private greeting?: { awayMs: number; firstToday: boolean; petMs: number; at: number; readyAt: number };
  private chat: { userAt?: number; replyAt?: number };
  private userRevision = 0;
  private readonly firstReplies = new Map<string, number>();
  private readonly systemNotices = new Map<string, string>();
  private readonly store: WorkStore;
  readonly skills: WorkSkillReviews;
  private readonly active = new Map<string, ActiveRun>();
  private readonly idleWorkers = new Map<string, { handle: ExecutionSession; endedAt: string }>();
  private readonly evictingWorkers = new Map<string, Promise<void>>();
  // A merged turn keeps the action at the first click, even while the phone animation advances.
  private readonly waitingUserRuns = new Map<string, RoomAction | undefined>();
  private replyWake?: ReturnType<typeof setTimeout>;
  private draft = false;
  private inputUntil = 0;
  private readonly listeners = new Set<(event: WorkEvent) => void>();
  private companionTools: AppTool[] = [];
  private seq = 0;
  private closing = false;
  private pumping = false;
  private notificationReading?: Promise<void>;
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
    this.store.transaction(() => {
      const interrupted = new Set<string>();
      for (const run of this.store.unfinished()) {
        run.status = run.stopRequested ? 'stopped' : 'interrupted';
        run.endedAt = this.timestamp();
        run.error = run.stopRequested ? undefined : '后台退出时运行尚未结束；继续前需核对会话和产物。';
        this.store.saveRun(run);
        const task = this.store.taskForSession(run.sessionId);
        if (task?.runId === run.id) this.store.saveTask({ ...task, noticePending: true });
        if (run.status === 'interrupted') {
          interrupted.add(run.sessionId);
        }
      }
      this.pauseInterruptedSchedules(interrupted);
    });
    const existing = this.store.sessions().find(session => session.role === 'companion');
    const cwd = resolve(options.dataDir, 'companion-workspace');
    for (const folder of ['cards', 'plans', 'research', 'projects']) mkdirSync(resolve(existing?.cwd ?? cwd, folder), { recursive: true });
    this.companionId = existing?.id ?? this.createSession('companion', 'Miku', cwd).id;
    const now = this.now(), random = options.random ?? Math.random;
    this.presence = new Presence(this.store, now, random);
    const activity = this.lastActivity();
    this.chat = this.store.life('chat') ?? { userAt: activity.userAt };
    this.chat.replyAt = activity.replyAt ?? this.chat.replyAt;
    this.outreach = new Outreach(this.store, now, random, activity);
    this.arcade = new Arcade(options.dataDir, (item, roundId) => this.store.transaction(() => {
      // A retry may follow either a successful delivery or a chat that already saw this score.
      const id = 'arcade:' + roundId;
      if (!this.store.pendingItem(id) && this.store.life('arcade-seen:' + item.game) !== roundId) this.outreach.add(id, item);
    }), () => this.now(), random);
    this.memory = new WorkMemory(options.dataDir,this.store,this.companionId,{
      now:()=>this.now(),
      modelRemoved:()=>modelRemoved(options.dataDir,this.getSession(this.companionId).model ?? options.defaultModel?.()),
      diaryChanged:()=>this.emit({ type:'diary', sessionId:this.companionId }),
      openReview:(dir, aboutYou, tools) => {
        const main = this.getSession(this.companionId);
        return this.options.factory.open({ id:randomUUID(), cwd:dir, model:main.model, thinking:main.thinking ?? defaultThinking,
          projectContext:false, memoryReview:true, tools, aboutYou:this.aboutYouWriter(aboutYou),
          appendPrompt:[options.persona,reflectionPrompt].filter(Boolean).join('\n\n'),
          onEvent:() => {} });
      },
      open:()=>this.openSession(this.getSession(this.companionId)),
      busy:()=>this.companionBusy(), tidyChanged:()=>{},
      warn:error=>this.emit({type:'notice',sessionId:this.companionId,level:'warning',text:options.formatError?.(error) ?? String(error)}),
    });
    this.ownTime = new OwnTime(options.dataDir, this.store, {
      now: () => this.now(), random,
      open: (session, onEvent) => options.factory.open({
        id: session.id, cwd: session.cwd, model: session.model, thinking: session.thinking ?? defaultThinking,
        ownTime: { studio: session.cwd }, projectContext: false,
        appendPrompt: [options.companionPrompt, ownTimeRole, this.ownTimeNotes()].filter(Boolean).join('\n\n'),
        onEvent,
      }),
      activity: activity => this.emit({ type: 'activity', sessionId: this.companionId, activity }),
      finished: (id, at, summary, projects) => this.outreach.add(id, { kind: 'own-time', at, summary, projects }),
      errorText: error => options.formatError?.(error) ?? (error instanceof Error ? error.message : String(error)),
      warn: text => this.systemNotice(text),
      storageError: error => this.failStorage(error),
    });
    try {
      const conflicts = this.memory.notes.migrate();
      if (conflicts.length) this.systemNotice('新旧手记同时存在，已使用新路径并保留旧文件：' + conflicts.join('、'), 'memory-path-conflicts');
    } catch (error) {
      this.systemNotice('手记迁移未完成：' + (options.formatError?.(error) ?? String(error)));
    }
    try { this.memory.diary.recover(); }
    catch (error) { this.systemNotice(options.formatError?.(error) ?? String(error)); }
  }

  private lastActivity() {
    let userAt, replyAt, userPosition = 0;
    for (const { run, position } of this.store.recentRuns(this.companionId)) {
      if (!run.startedAt || run.status === 'steered') continue;
      if (!userPosition && (run.source === 'user' || run.directives.length)) {
        userPosition = position;
        userAt = Date.parse(run.startedAt);
      }
      if (run.status === 'returned' && run.result?.trim() && run.endedAt) replyAt ??= Date.parse(run.endedAt);
      if (userPosition && replyAt !== undefined) break;
    }
    let proactiveAt, outreachAt, awaitingAt;
    for (const { run, position } of this.store.recentRuns(this.companionId, 'review')) {
      if (!run.startedAt || !run.endedAt || run.status === 'steered' || run.trigger === 'arcade') continue;
      if (run.trigger === 'outreach') outreachAt ??= Date.parse(run.endedAt);
      if (run.status === 'returned' && run.result) {
        proactiveAt ??= Date.parse(run.endedAt);
        if (run.trigger === 'outreach' && position > userPosition) awaitingAt ??= Date.parse(run.endedAt);
      }
      if (outreachAt !== undefined && proactiveAt !== undefined && (awaitingAt !== undefined || position <= userPosition)) break;
    }
    return { userAt, replyAt, proactiveAt, outreachAt, awaitingAt };
  }

  private isOutreach(run?: RunRecord) { return run?.source === 'review' && run.sessionId === this.companionId; }
  private now(): number { return this.options.now?.() ?? Date.now(); }
  private timestamp(): string { return new Date(this.now()).toISOString(); }

  typing({ draft, clearedAt, pickerAt }: TypingState): void {
    // The desktop and backend share the local clock. A future timestamp cannot extend either wait.
    const now = this.now();
    const until = Math.max(
      clearedAt === undefined ? 0 : Math.min(now, clearedAt) + replyWaitMs,
      pickerAt === undefined ? 0 : Math.min(now, pickerAt) + pickerWaitMs,
    );
    if (this.draft === draft && this.inputUntil === until) return;
    this.draft = draft;
    this.inputUntil = until;
    if (draft) clearTimeout(this.replyWake);
    else if (this.waitingUserRuns.size) this.pumpQueue();
  }

  private companionBusy(): boolean {
    return this.closing || !!this.storageError || this.active.has(this.companionId) ||
      this.store.hasQueuedCompanion(this.companionId) || (this.options.notifyCompanion !== false && this.store.hasPendingNotice()) ||
      [...this.interactions.values()].some(i => i.sessionId === this.companionId);
  }

  private lifeBusy() { return this.companionBusy() || this.memory.tidying || this.memory.reviewing; }

  // A local greeting is a finished turn in the existing chat. It opens no
  // runtime. Its text reaches Pi through the next ordinary saved environment.
  introduce(_heard: boolean) {
    const main = this.getSession(this.companionId);
    if (main.ref || this.store.lastRun(main.id)) return { introduced: false };
    this.greeting = undefined;
    this.speak(main, 'introduction', firstHello());
    return { introduced: true };
  }

  reportPresence(state: unknown, restored = false, desktop = false) {
    if (state !== 'here' && state !== 'pet' && state !== 'away') throw new Error('无效的在场状态');
    const firstVisit = this.presence.lastHereAt === undefined;
    const now = this.now(), greeting = this.presence.report(state, now, restored);
    if (greeting) this.outreach.resetUnanswered();
    if (state !== 'here') this.openingRevision++;
    if (state !== 'here' && this.focusNode) {
      this.focusTrace('drop: away');
      this.focusNode = undefined;
    }
    if (state !== 'here' || this.focusState?.phase && !this.focusState.phase.paused) this.greeting = undefined;
    else if (!restored && greeting && this.companionModel() && !this.store.hasQueuedCompanion(this.companionId)
        && this.active.get(this.companionId)?.record.source !== 'user') {
      if (desktop) {
        const last = this.store.lastRun(this.companionId);
        if (!last || (firstVisit && last.trigger === 'introduction')) return;
      }
      this.greeting = { ...greeting, at: now, readyAt: now + (desktop ? 5000 : 0) };
    }
  }

  companionTime(from: string, through: string) {
    return this.presence.history(from, through, this.now());
  }

  reportRoomAction(action?: RoomAction) {
    if (action !== this.roomAction && (this.focusState?.phase || this.focusNode)) this.focusTrace('pose: ' + (action ?? 'hidden'));
    this.roomAction = action;
  }

  reportListening({ file, title, artist, playing }: Record<string, unknown>) {
    if (file === '') { this.listening = undefined; return; }
    if (typeof file !== 'string' || typeof title !== 'string' || typeof playing !== 'boolean' ||
        (artist !== undefined && typeof artist !== 'string')) throw new Error('无效的正在播放信息');
    this.listening = { file, title, artist, playing };
  }

  ownTimeSettings() { return this.ownTime.settings(); }
  setOwnTimeLevel(level: unknown) { return this.ownTime.setLevel(level); }
  arcadeBoard(roundId?: string) { return this.arcade.board(roundId); }
  arcadeStandings() { return this.arcade.summaries(); }
  playArcade(input: Record<string, unknown>) { return this.arcade.play(input); }

  private focusTrace(reason: string) {
    if (process.env.MIKU_DEBUG_FOCUS === '1') console.info('[focus]', this.timestamp(), reason);
  }

  // The desktop can choose a route immediately, before the first model token.
  // When busy, leave the ordinary one-minute opportunity to lifeTick.
  openFocusStart(): string | undefined {
    const now = this.now();
    if (this.focusNode?.node.kind !== 'start' || !this.canSpeak(now) || this.lifeBusy()) return;
    this.lifeTick(now);
    const run = this.active.get(this.companionId)?.record;
    return run?.trigger === 'focus-start' ? run.id : undefined;
  }

  focusChanged(state: PomodoroState, node?: PomodoroTransition['node']) {
    const previous = this.focusState?.phase;
    if (state.phase?.id !== previous?.id || state.phase?.paused !== previous?.paused) {
      this.openingRevision++;
      if (this.focusNode) {
        this.focusTrace('invalidated: ' + this.focusNode.node.kind);
        this.focusNode = undefined;
      }
    }
    if (state.phase?.id !== previous?.id)
      this.focusRest = node?.kind === 'rest' ? node : undefined;
    this.focusState = state;
    const phase = state.phase;
    if (phase && !phase.paused) this.greeting = undefined;
    if (!node) {
      if (!phase && this.focusNode) {
        this.focusTrace('drop: phase cleared');
        this.focusNode = undefined;
      }
      return;
    }
    const now = this.now();
    if (node.kind === 'work') return this.focusTrace('work dropped: later round');
    const skip = node.kind === 'rest' && phase?.round !== 1 ? 'later round'
      : !this.presence.here ? 'away' : !this.companionModel() ? 'no model'
      : now - (this.focusSpoken.get(node.kind) ?? -Infinity) < minute ? 'cooldown' : '';
    this.focusTrace(node.kind + (skip ? ' dropped: ' + skip : ' pending'));
    this.focusNode = skip ? undefined : { node, at: now };
  }

  private environment(active?: ActiveRun) {
    const now = this.now();
    // A focus turn carries the transition itself instead of a second timer report.
    const trigger = active?.record.trigger;
    const occasion = trigger?.startsWith('focus-') ? 'focus' : trigger === 'greeting' || trigger === 'outreach' || trigger === 'arcade' ? trigger : undefined;
    const focus = this.focusState;
    const mainChat = active && !active.privateInput;
    this.presence.tick(now);
    const lastHereAt = this.presence.lastHereAt;
    const line = (text: string) => text.replace(/[\r\n]+/g, ' ');
    const song = this.listening, step = this.ownTime.activity.running ? this.ownTime.activity.step : undefined;
    const skills = mainChat ? this.skills.candidates.reviewChanges(id => this.skills.allowed(id))
      .filter(({ id }) => !this.store.life('skill-noted:' + id)) : undefined;
    const userChat = mainChat && active.record.source === 'user';
    const replies = userChat ? this.memory.diaryReplies() : undefined;
    const scores = userChat ? this.outreach.scores(this.arcade) : [];
    // A new round can change the last score without changing the lead.
    const updates = userChat ? this.arcadeStandings().flatMap(row => {
      const event = scores.find(score => score.item.game === row.game);
      if (event) return [event.item];
      return this.store.life('arcade-seen:' + row.game) === row.version ? [] : [row];
    }) : [];
    const intro = userChat && !this.store.life('introduction-saved')
      ? this.store.life<string>('introduction') : undefined;
    if (userChat && (replies || intro || updates.length)) active.confirmEnvironment = () => this.store.transaction(() => {
      replies?.confirm();
      if (intro) this.store.saveLife('introduction-saved', true);
      for (const score of scores) this.store.tellPendingItem(score.id);
      for (const row of updates) this.store.saveLife('arcade-seen:' + row.game, row.version);
    });
    const environment = environmentLine({
      now: new Date(now), metAt: active && new Date(this.getSession(this.companionId).createdAt), here: this.presence.here, lastHere: lastHereAt === undefined ? undefined : new Date(lastHereAt),
      petVisible: this.presence.petVisible,
      focus: focus?.phase && { ...focus.phase, rounds: focus.settings.rounds, rest: this.focusRest },
      occasion, listening: song && { ...song, file: line(song.file), title: line(song.title), artist: song.artist && line(song.artist) },
      diaryReplies: replies?.notes,
      arcadeScores: updates,
      introduction: intro ? this.getRun(intro)?.result : undefined,
      roomAction: active ? active.roomAction : this.roomAction, beforeMessage: active?.record.source === 'user',
      ownTime: step && { ...step, detail: step.detail && line(step.detail) }, replyAfterMs: active?.replyAfterMs, skills,
    });
    if (skills?.length) this.store.transaction(() => {
      for (const { id } of skills) this.store.saveLife('skill-noted:' + id, true);
    });
    return environment;
  }

  // Validation precedes this boundary. Neither live state nor observers may see
  // the input until the run, its owner and any companion timing commit together.
  private acceptMessage(write: () => void, user = false) {
    if (this.storageError) throw new Error(this.storageError);
    const chat = user ? { ...this.chat, userAt: this.now() } : undefined;
    let afterCommit;
    try {
      afterCommit = this.store.transaction(() => {
        write();
        if (!chat) return;
        this.store.saveLife('chat', chat);
        return this.outreach.saveUserMessage(chat.userAt);
      });
    } catch (error) {
      this.failStorage(error);
      throw new Error(this.storageError, { cause: error });
    }
    if (chat) { this.chat = chat; this.userRevision++; this.greeting = undefined; }
    return afterCommit?.();
  }

  private publishMessage(run: RunRecord, options: { touch?: boolean; previousId?: string; task?: boolean } = {}) {
    const { sessionId, id: runId } = run;
    try {
      if (options.touch !== false) this.emit({ type: 'session', sessionId });
      if (options.previousId) this.emit({ type: 'run', sessionId, runId: options.previousId });
      this.emit({ type: 'run', sessionId, runId });
      if (options.task) this.emit({ type: 'task', sessionId, runId });
    } catch (error) {
      // Building an event rereads the committed records. Keep the receipt even if that read fails.
      this.failStorage(error);
    }
  }

  private companionModel(main = this.getSession(this.companionId)) {
    const model = main.model ?? this.options.defaultModel?.();
    return modelRemoved(this.options.dataDir, model) ? undefined : model;
  }

  private canSpeak(now: number, trigger?: ProactiveTrigger) {
    const reachable = trigger === 'outreach' ? this.presence.canShare(now) : this.presence.here;
    return reachable && !this.draft && now >= this.inputUntil;
  }

  private lifeTick(now: number) {
    this.presence.tick(now);
    if (this.focusNode && now - this.focusNode.at >= minute) {
      this.focusTrace('expired: ' + this.focusNode.node.kind);
      this.focusNode = undefined;
    }
    if (this.focusNode && process.env.MIKU_DEBUG_FOCUS === '1') {
      const wait = this.lifeBusy() ? 'busy' : this.draft ? 'draft' : now < this.inputUntil ? 'typing' : '';
      if (wait && wait !== this.focusNode.wait) this.focusTrace('waiting: ' + wait);
      this.focusNode.wait = wait;
    }
    if (this.greeting && now - this.greeting.at >= minute) this.greeting = undefined;
    if (this.lifeBusy()) return;
    const main = this.getSession(this.companionId);
    const quietFor = now - Math.max(this.chat.userAt ?? -Infinity, this.chat.replyAt ?? -Infinity);
    const phase = this.focusState?.phase;
    const configured = () => this.companionModel(main);
    if (this.canSpeak(now)) {
      if (this.focusNode) {
        const { node, at } = this.focusNode;
        this.focusNode = undefined;
        if (!configured()) return this.focusTrace('drop: model removed');
        this.focusTrace('opening: ' + node.kind);
        const revision = this.openingRevision;
        this.speak(main, `focus-${node.kind}`, (environment, active) => {
          active.currentOpening = () => revision === this.openingRevision && this.now() - at < minute && this.presence.here;
          if (!active.currentOpening()) {
            this.focusTrace('drop: expired or phase changed');
            return;
          }
          this.focusTrace('request: ' + node.kind);
          this.focusSpoken.set(node.kind, this.now());
          return focusInput({ environment, node });
        });
        return;
      }
      if (this.greeting) {
        if (now < this.greeting.readyAt) return;
        const greeting = this.greeting;
        this.greeting = undefined;
        if (!configured()) return;
        const revision = this.openingRevision;
        this.speak(main, 'greeting', (environment, active) => {
          active.currentOpening = () => revision === this.openingRevision && this.presence.here &&
            this.now() - greeting.at < minute && active.userRevision === this.userRevision && !this.focusState?.phase;
          if (active.currentOpening())
            return greetingInput({ environment, ...greeting });
        });
        return;
      }
      const lead = !phase && this.outreach.arcade(now, this.arcade);
      if (lead) {
        if (lead.ready && now - (this.chat.replyAt ?? -Infinity) >= 10_000 && configured()) {
          this.speak(main, 'arcade', (environment, active) => {
            const current = this.outreach.arcade(this.now(), this.arcade, lead.id);
            if (current?.ready && !this.focusState?.phase) {
              active.arcadeSeen = current.item;
              return arcadeInput(environment, current.item);
            }
          }, lead.id);
        }
        return;
      }
    }
    // Only ordinary outreach can use the pet. Greetings, focus and arcade stay in the room.
    if (!phase && quietFor >= 3 * minute && this.canSpeak(now, 'outreach') && !this.ownTime.running && !this.store.hasWorkerWork()) {
      const next = this.outreach.next(now);
      if (this.outreach.eligible(now, !!next) && configured()) {
        this.speak(main, 'outreach', (environment, active) => {
          if (this.focusState?.phase || this.store.hasWorkerWork()) return;
          const share = this.outreach.next(this.now());
          if (share?.id !== next?.id) return;
          active.share = share;
          return outreachInput({ environment, feeling: (this.options.random ?? Math.random)() < 0.5, item: share?.item, unanswered: this.outreach.unanswered(this.now()) });
        }, next?.id);
        return;
      }
    }
    if (phase ? phase.kind !== 'work' || phase.paused || !this.focusState?.group
      : this.presence.awayMs(now) >= 90 * minute || quietFor < 5 * minute) return;
    if (!this.ownTime.ready(now, this.presence.togetherMs(now), this.focusState?.group) || this.store.hasWorkerWork()) return;
    const model = configured();
    if (!model) return;
    this.ownTime.start(model, main.thinking, this.environment());
  }

  private speak(main: SessionRecord, trigger: ProactiveTrigger, input: string | NonNullable<ActiveRun['privateInput']>, pendingItemId?: string) {
    const run: RunRecord = { id: randomUUID(), sessionId: main.id, source: 'review', trigger,
      ...(pendingItemId && { pendingItemId }), input: '', status: 'running', startedAt: '', directives: [] };
    if (typeof input === 'function') return this.startRun(main, run, input);

    // The text is already available. Commit the finished message in one
    // transaction without emitting a fictitious running model turn.
    const at = this.timestamp();
    run.status = 'returned';
    run.startedAt = run.endedAt = at;
    run.result = input;
    this.acceptMessage(() => {
      this.store.saveSession({ ...main, updatedAt: at });
      this.store.saveRun(run);
      if (trigger === 'introduction') this.store.saveLife('introduction', run.id);
      this.recordReply(run, this.userRevision);
    });
    this.publishMessage(run);
  }

  private recordReply(run: RunRecord, userRevision: number) {
    const spoken = run.status === 'returned' && (!!run.result?.trim() || !!run.earlierReplies?.length);
    if (run.trigger && run.trigger !== 'arcade' && run.status !== 'interrupted') {
      this.outreach.finished(this.now(), spoken && userRevision === this.userRevision, run.trigger === 'outreach');
    }
    if (spoken) {
      this.chat.replyAt = this.now();
      this.store.saveLife('chat', this.chat);
    }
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

  resourcesChanged(skillsChanged = false) {
    if (skillsChanged) this.skills.revision++;
    if (!this.closing) this.emit({ type: 'resources', sessionId: this.companionId });
  }
  connectionsChanged() { if (!this.closing) this.emit({ type: 'model-config', sessionId: this.companionId }); }
  hasRunningWork() { return this.active.size > 0 || this.ownTime.running; }
  canCloseForMaintenance() {
    return !this.closing && !this.storageError && !this.hasRunningWork() && !this.store.unfinished().length
      && !this.memory.reviewing && !this.memory.tidying;
  }

  private emit(event: Omit<WorkEvent, 'seq'>, active?: ActiveRun): void {
    // Durable changes are already saved. Include their public records so clients
    // need not race a separate HTTP lookup against later stream events.
    if ((event.type === 'session' || event.type === 'run') && this.getSession(event.sessionId).skillReview) return;
    const value: WorkEvent = { ...event, seq: ++this.seq };
    if (active) active.preview = updateRunPreview(active.preview, value) ?? active.preview;
    if (event.type === 'session') value.session = this.getSession(event.sessionId);
    if ((event.type === 'run' || event.type === 'notice' || (event.type === 'next-reply' && event.text)) && event.runId) value.run = this.getRun(event.runId);
    if (event.type === 'task' || event.type === 'run') value.task = this.store.taskForSession(event.sessionId);
    for (const listener of this.listeners) {
      try { listener(value); } catch { this.listeners.delete(listener); }
    }
  }

  conversationPage(before?: string): ConversationPage {
    const size = 50;
    const rows = this.store.conversationRuns(this.companionId, before, size, true);
    const runs = rows.slice(0, size).reverse();
    return { runs, before: rows.length > size ? runs[0]!.id : undefined };
  }

  snapshot(desktop = false) {
    const snapshot = this.store.snapshot(desktop ? this.companionId : undefined);
    const page = desktop ? this.conversationPage() : undefined;
    if (page) snapshot.runs.push(...page.runs, ...this.store.unfinished(this.companionId));
    const hidden = new Set(snapshot.sessions.filter(session => session.skillReview || session.ownTime).map(session => session.id));
    return { ...snapshot, before: page?.before, sessions: snapshot.sessions.filter(session => !hidden.has(session.id)),
      runs: snapshot.runs.filter(run => !hidden.has(run.sessionId)), companionId: this.companionId, seq: this.seq,
      previews: [...this.active.values()].filter(active => !hidden.has(active.record.sessionId)).map(active => ({ ...active.preview })), interactions: [...this.interactions.values()], storageError: this.storageError, activity: this.ownTime.activity };
  }

  async details(sessionId: string) {
    const record = this.getSession(sessionId), active = this.active.get(sessionId);
    if (active && !active.handle) throw new Error('会话正在初始化，请稍后重试');
    if (!active && this.store.queued(sessionId).length) throw new Error('会话正在排队，请等待开始后再查看执行设置');
    const handle = active?.handle ?? await this.openSession(record);
    if (!handle.inspect) throw new Error('当前执行器不支持会话设置与历史');
    try { return await handle.inspect(); }
    finally {
      if (record.role === 'worker' && !record.skillReview && !active && !this.active.has(sessionId) && !this.closing) {
        const endedAt = this.store.runs(sessionId).findLast(run => run.startedAt && run.endedAt)?.endedAt ?? '';
        this.idleWorkers.set(sessionId, { handle, endedAt });
        this.trimIdleWorkers();
      }
    }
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

  private checkSessionModel(session: SessionRecord) {
    // A worker keeps the model it was assigned, including while waiting for capacity.
    if (session.skillReview) return;
    requireActiveModel(this.options.dataDir, session.model ?? this.options.defaultModel?.(),
      session.role === 'companion' ? 'Miku 用的模型' : '模型', session.role === 'worker');
  }

  private openSession(session: SessionRecord, review?: SkillReview, reviewSource?: Parameters<ExecutionFactory['open']>[0]['reviewSource']): Promise<ExecutionSession> {
    if (session.ownTime) throw new Error('自主活动仅保留运行记录');
    if (session.skillReview && !review) throw new Error('后台复盘只通过 Skill 入口查看');
    const eviction = this.evictingWorkers.get(session.id);
    if (eviction) return eviction.then(() => this.openSession(session, review, reviewSource));
    const active = this.active.get(session.id);
    if (review && !reviewSource) return this.options.factory.open({ id: session.id, cwd: session.cwd, model: session.model,
      thinking: session.thinking, ref: session.ref, projectContext: false, skillReview: true, reviewUsage: active?.record.reviewUsage,
      appendPrompt: skillReviewPrompt + (active?.record.input ? '\n\n' + skillReviewFocus + '\n' + active.record.input : ''),
      tools: review.tools(), onEvent: event => this.executionEvent(session.id, event) });
    const role = review ? this.getSession(session.skillReview!.sourceId).role : session.role;
    return this.options.factory.open({ id: session.id, cwd: session.cwd, ref: session.ref, model: session.model,
      pinnedWorker: session.role === 'worker' && !review && !!session.model,
      skillRevision: this.skills.revision,
      thinking: session.thinking ?? (role === 'companion' ? defaultThinking : undefined),
      ...(role === 'companion' ? {
        rolePrompt: companionRole,
        speakingFirst: this.isOutreach(active?.record), workUpdate: active?.record.source === 'notification',
        ...(this.options.personalMemory ? {personalContext:{dataDir:this.options.dataDir}} : {}),
        companionInputs: this.companionInputReader(active?.record),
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
    const workerPrompt = role === 'worker' ? '\n第一次调用工具前和换阶段时，先用一句简短的中文说说正在处理的具体问题。\n有文件交付时，用 work_deliver 报告本轮交给用户的最终文件，包括脚本生成的文件。' : '';
    const report = role === 'worker' && !review
      ? '\n你所在的任务已在后台运行，用户能在面板查看。命令直接在当前终端前台运行并等它结束，避免脱离终端后无法停止。仅在用户要求服务持续运行时单独启动，并说明停止方法。'
        + '\n你的最后一条回复是给 Miku 的工作回报。客观陈述，省略第一人称主语。写清实际成果、修改的文件（包括用命令生成或修改的文件）、验证情况，以及尚未完成或需要用户决定的事项。区分搜索线索、实际读过的资料和亲自验证的结果。' : '';
    return { projectContext: true, appendPrompt: collaboration + workerPrompt + report, tools };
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
  diaryPage(date:string, diary:DiaryAuthor) { return this.memory.diary.page(date,diary); }
  saveDiary(date:string, text:string, expected:string) { return this.memory.diary.save(date,text,expected); }
  commentDiary(reply:DiaryReply) { return this.memory.diary.comment(reply,'user'); }
  /** What she has become, as she wrote it. Shown in settings; only her review or the file itself changes it. */
  selfNote() { return { text: this.memory.readSelf() }; }
  aboutYou() { return { text: this.memory.readAboutYou() }; }
  // Retain only a fingerprint of the exact reversal, never a second copy of forgotten text.
  private reversal(before: string, after: string) {
    return createHash('sha256').update(JSON.stringify([before, after])).digest('hex');
  }
  forgetAboutYou(line: number, expected: string) {
    const lines = expected.split(/(?<=\n)/);
    if (!Number.isSafeInteger(line) || !lines[line]?.trim()) throw new Error('请选择要删除的记忆。');
    lines.splice(line, 1);
    const text = lines.join('');
    return this.replaceAboutYou(text, expected, true);
  }
  saveAboutYou(text: string, expected: string, undo = false) {
    if (undo) {
      const last = this.lastDeletion;
      if (!last || this.now() >= last.expires || last.digest !== this.reversal(text, expected))
        throw new Error('这次删除已无法撤销，请核对最新记忆。');
    } else {
      const { valid, limit } = aboutYouEdit(text, expected);
      if (!valid) throw new Error(`about-you.md 超过 ${limit} 字了，先删掉过时的再写。`);
    }
    return this.replaceAboutYou(text, expected);
  }
  private replaceAboutYou(text: string, expected: string, deletion = false) {
    if (!this.memory.writeAboutYou(text, expected)) return;
    this.lastDeletion = deletion ? { digest:this.reversal(expected, text), expires:this.now() + memoryUndoMs } : undefined;
    this.emit({ type: 'about-you', sessionId: this.companionId });
    return { text };
  }
  private aboutYouWriter(text: string) {
    return { text, save: (next: string, expected: string) => {
      if (!this.replaceAboutYou(next, expected))
        throw new Error('about-you.md 已有更新。请先 read 重新读取全文，再根据最新内容局部修改，不要重写旧全文。');
    } };
  }
  private ownTimeNotes() {
    try {
      return this.memory.notes.context(false);
    }
    catch (error) {
      this.emit({type:'notice',level:'warning',sessionId:this.companionId,text:this.options.formatError?.(error) ?? String(error)});
      return '';
    }
  }
  getRun(id: string) { return this.store.run(id); }

  async models(sessionId: string) {
    const session = this.getSession(sessionId);
    if (!this.options.factory.getModels) throw new Error('当前执行器不提供模型选择');
    const catalog = await this.options.factory.getModels(session.thinking, session.model ? [session.model] : []);
    return { ...catalog, selected: this.getSession(sessionId).model ?? catalog.defaultModel };
  }

  async selectModel(sessionId: string, model: ModelSelection): Promise<SessionRecord> {
    const catalog = await this.models(sessionId);
    requireActiveModel(this.options.dataDir, model);
    if (!catalog.models.some(item => item.provider === model.provider && item.id === model.id)) throw new Error('模型不可用，请重新打开 /model 核对模型及凭据');
    if (this.closing) throw new Error('后台正在关闭');
    const session = { ...this.getSession(sessionId), model: { provider: model.provider, id: model.id } };
    this.store.saveSession(session);
    this.emit({ type: 'session', sessionId });
    return session;
  }

  desktopSelections() {
    const main = this.getSession(this.companionId);
    return [main.model, main.newWorkerModel?.model].filter((m): m is ModelSelection => !!m);
  }

  async desktopModels(providers: DesktopProviders): Promise<DesktopModels> {
    const catalog = await this.options.factory.getModels?.(undefined, this.desktopSelections());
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
      if (preset.removed) available.delete(preset.id);
      else if (preset.configured || available.has(preset.id)) add(preset.id, preset.name, preset.models);
    }
    for (const [provider, models] of available) groups.push({ provider, name: provider, models: [...models.values()] });
    // Report the level each slot will actually run with, so clients never guess defaults or clamping.
    const main = this.getSession(this.companionId), companion = main.model ?? catalog?.defaultModel;
    const level = (selection: ModelSelection | undefined, wanted: string) => {
      const levels = groups.find(g => g.provider === selection?.provider)?.models.find(m => m.id === selection?.id)?.levels;
      return levels?.length ? clampModelThinking(levels, wanted) : wanted;
    };
    const worker = main.newWorkerModel?.model;
    return { companion: { model: companion, thinking: level(companion, main.thinking ?? defaultThinking) },
      worker: { model: worker, thinking: level(worker ?? companion, main.newWorkerModel?.thinking ?? defaultThinking) }, groups };
  }

  connectionUsage(provider: string, fallback = this.options.defaultModel?.()) {
    const main = this.getSession(this.companionId), companion = main.model ?? fallback;
    const worker = main.newWorkerModel?.model;
    const slots: ('companion' | 'worker')[] = [];
    if (companion?.provider === provider) slots.push('companion');
    if ((worker ?? companion)?.provider === provider) slots.push('worker');
    const active = new Set<string>();
    for (const run of this.store.unfinished()) {
      const session = this.getSession(run.sessionId);
      // A model change takes effect on the next turn, including one already queued.
      const current = this.active.get(session.id);
      const model = (current?.record.id === run.id ? current.model : session.model) ?? fallback;
      if (model?.provider === provider) active.add(session.id);
    }
    const history = this.store.sessions().filter(session => (session.role === 'worker' || session.role === 'user') &&
      session.model?.provider === provider && !active.has(session.id)).length;
    return { slots, follows: !worker, active: active.size, history };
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
    requireActiveModel(this.options.dataDir, model);
    if (model && !find(model)?.available) throw Error('模型不可用，请检查连接和凭据');
    const current = this.getSession(this.companionId);
    const companion = role === 'companion';
    const levels = find(model ?? desktop.companion.model)?.levels;
    const level = thinking ?? (companion ? current.thinking : current.newWorkerModel?.thinking) ?? defaultThinking;
    const clamped = levels ? clampModelThinking(levels, level) : level;
    if (this.closing) throw Error('后台正在关闭');
    this.store.saveSession(companion ? { ...current, model, thinking: clamped } : { ...current, newWorkerModel: { model, thinking: clamped } });
    this.emit({ type: 'session', sessionId: current.id });
    return { pending: companion && this.active.has(current.id) };
  }

  createSession(role: SessionRole, title: string | undefined, cwd?: string): SessionRecord {
    const session = this.newSession(role, title || '新会话', cwd);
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

  private newSession(role: SessionRole, title: string, cwd?: string): SessionRecord {
    if (this.closing) throw new Error('后台正在关闭');
    const main = role === 'worker' ? this.getSession(this.companionId) : undefined;
    const model = main && (main.newWorkerModel?.model ?? main.model ?? this.options.defaultModel?.());
    if (main) requireActiveModel(this.options.dataDir, model, '工作用的模型');
    return {
      ...(main && { model,
        thinking: main.newWorkerModel?.thinking ?? defaultThinking }),
      id: randomUUID(), role, title, cwd: workingDirectory(cwd, main?.cwd), createdAt: this.timestamp(),
    };
  }

  private hasCapacity(session: SessionRecord): boolean {
    if (this.active.has(session.id)) return false;
    if (session.role === 'companion') return true;
    if (session.skillReview && this.active.has(session.skillReview.sourceId)) return false;
    const working = [...this.active.keys()].map(id => this.getSession(id)).filter(item => item.role !== 'companion');
    return working.length < (this.options.maxWorkers ?? 4);
  }

  private trimIdleWorkers() {
    if (this.closing || this.idleWorkers.size <= (this.options.maxWorkers ?? 4)) return;
    const queued = new Set(this.store.queued().map(run => run.sessionId));
    const idle = [...this.idleWorkers].filter(([id]) => !this.active.has(id) && !queued.has(id))
      .sort((a, b) => a[1].endedAt.localeCompare(b[1].endedAt));
    for (const [id, { handle }] of idle.slice(0, Math.max(0, idle.length - (this.options.maxWorkers ?? 4)))) {
      this.idleWorkers.delete(id);
      const closing = Promise.resolve().then(() => handle.dispose()).catch(error => {
        if (!this.closing) this.emit({ type: 'notice', level: 'warning', sessionId: id,
          text: this.options.formatError?.(error) ?? String(error) });
      }).finally(() => { this.evictingWorkers.delete(id); });
      this.evictingWorkers.set(id, closing);
    }
  }

  private pumpQueue(): void {
    if (this.closing || this.pumping || this.storageError) return;
    clearTimeout(this.replyWake);
    this.pumping = true;
    try {
      const queued = this.store.queued();
      queued.sort((a, b) => Number(!!this.getSession(a.sessionId).skillReview) - Number(!!this.getSession(b.sessionId).skillReview));
      let companionBlocked = false;
      for (const { id } of queued) {
        const run = this.getRun(id);
        if (run.status !== 'queued') continue;
        const session = this.getSession(run.sessionId);
        if (session.id === this.companionId) {
          if (companionBlocked) continue;
          const remaining = Math.max((this.chat.userAt ?? -Infinity) + replyWaitMs, this.inputUntil) - this.now();
          if (this.waitingUserRuns.has(id) && (this.draft || remaining > 0)) {
            // Only this session's queue is blocked. Later notifications cannot overtake it.
            companionBlocked = true;
            // Finishing a turn or clearing the draft also pumps the queue.
            if (!this.draft && !this.active.has(session.id)) {
              this.replyWake = setTimeout(() => this.pumpQueue(), remaining).unref();
            }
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
    } catch (error) {
      // The queued run already committed. A startup write failure must not turn
      // its receipt into a rejection that invites a second submission.
      this.failStorage(error);
      return;
    } finally { this.pumping = false; }
  }

  submit(sessionId: string, text: string, source: RunRecord['source'] = 'user'): RunRecord {
    if (this.closing) throw new Error('后台正在关闭');
    if (!text.trim()) throw new Error('输入不能为空');
    this.checkSessionModel(this.getSession(sessionId));
    if (this.active.has(sessionId)) throw new Error('该 session 正在运行；请使用统一消息入口');
    const receipt = this.queueMessage(sessionId, text, source);
    return this.getRun(receipt.runId);
  }

  private startRun(session: SessionRecord, run: RunRecord, privateInput?: ActiveRun['privateInput']): void {
    if (session.role === 'companion') this.memory.interruptTidy();
    run.status = 'running'; run.startedAt = this.timestamp();
    this.store.transaction(() => {
      this.store.saveRun(run);
      if (run.trigger === 'arcade' && run.pendingItemId) this.outreach.attemptArcade(run.pendingItemId);
      const task = this.store.taskForSession(session.id);
      if (task) this.store.saveTask({ ...task, runId: run.id, noticePending: false });
    });
    const roomAction = session.id === this.companionId
      ? run.source === 'user' ? this.waitingUserRuns.get(run.id) : this.roomAction
      : undefined;
    this.waitingUserRuns.delete(run.id);
    const active: ActiveRun = { record: run, model: session.model ?? this.options.defaultModel?.(), abort: new AbortController(), pending: [], done: Promise.resolve(),
      deliveries: Promise.resolve(), accepting: true, privateInput, roomAction, replyAfterMs: this.firstReplies.get(run.id), userRevision: this.userRevision, preview: { runId: run.id, text: '' } };
    const sessionId = session.id;
    this.idleWorkers.delete(sessionId);
    this.active.set(sessionId, active);
    this.firstReplies.delete(run.id);
    active.done = Promise.resolve().then(() => this.execute(session, active)).catch(error => {
      this.active.delete(sessionId);
      this.failStorage(error);
    });
    this.emit({ type: 'run', sessionId, runId: run.id });
    if (session.skillReview) this.skills.candidates.changed();
  }

  private failStorage(error: unknown): void {
    if (this.storageError) return;
    clearTimeout(this.replyWake);
    this.storageError = `工作状态无法保存，已暂停接收新执行。请修复存储后重启并核对 Pi 历史。${this.options.formatError?.(error) ?? String(error)}`;
    console.error(this.storageError);
    // A failed database cannot record its own failure. Do not fabricate a durable success.
    for (const listener of this.listeners) try {
      listener({ seq: ++this.seq, type: 'status', sessionId: this.companionId, storageError: this.storageError });
    } catch { this.listeners.delete(listener); }
    for (const [id, other] of this.active) {
      other.shutdown = true;
      other.abort.abort();
      void (this.options.factory.stop?.(id) ?? other.handle?.abort())?.catch(() => {});
    }
  }

  delegate(title: string, goal: string, cwd?: string, options: { attachments?: string[] } = {}): TaskRecord {
    return this.createWorker(title, goal, cwd, options);
  }

  private createWorker(title: string, goal: string, cwd?: string, options: { attachments?: string[] } = {}, schedule?: ScheduleRecord): TaskRecord {
    if (this.storageError) throw new Error(this.storageError);
    if (!title.trim() || !goal.trim()) throw new Error('任务名称和目标不能为空');
    validateAttachments(options.attachments);
    let session: SessionRecord;
    try {
      session = this.newSession('worker', title, cwd);
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw new Error('目录不存在：' + cwd);
      throw error;
    }
    if (schedule) session.scheduledWorker = true;
    const run: RunRecord = { id: randomUUID(), sessionId: session.id, input: goal, attachments: options.attachments, source: 'delegation', status: 'queued', startedAt: '', directives: [] };
    const task: TaskRecord = {
      id: randomUUID(), sessionId: session.id, parentSessionId: this.companionId,
      scheduleId: schedule?.id,
      title, goal, runId: run.id, noticePending: false,
    };
    this.acceptMessage(() => {
      this.store.saveSession(session); this.store.saveRun(run); this.store.saveTask(task);
      if (schedule) this.store.saveSchedule({ ...schedule, lastTaskId: task.id, lastError: undefined });
    });
    this.publishMessage(run, { task: true });
    this.pumpQueue();
    return task;
  }

  taskResult(id: string) {
    const task = this.store.task(id);
    if (!task) throw new Error('找不到任务');
    const session = this.getSession(task.sessionId);
    return { task, session, run: this.getRun(task.runId) };
  }

  private canReadTask(task: TaskRecord) {
    if (task.parentSessionId !== this.companionId) return false;
    const session = this.getSession(task.sessionId);
    return session.role === 'worker' && !session.skillReview && !session.ownTime;
  }

  companionTasks() {
    return this.store.tasks().filter(task => this.canReadTask(task)).map(task => ({
      task, run: this.getRun(task.runId), startedAt: this.store.runs(task.sessionId).find(run => run.startedAt)?.startedAt,
    }));
  }

  companionTask(id: string) {
    const task = this.store.task(id);
    if (!task || !this.canReadTask(task)) throw new Error('没有这个任务；用 task_status 不带 taskId 可以列出对话里的任务。');
    const run = this.getRun(task.runId);
    return { task, run,
      elapsed: run.startedAt ? (run.endedAt ? Date.parse(run.endedAt) : this.now()) - Date.parse(run.startedAt) : undefined,
      preview: this.active.get(task.sessionId)?.preview,
    };
  }

  /** Read worker steps and file changes from either the session or a specific run. */
  async taskSteps(id: string, runId?: string) {
    const task = this.store.task(id);
    if (!task) throw new Error('找不到任务');
    const run = runId === undefined ? undefined : this.getRun(runId);
    if (run && run.sessionId !== task.sessionId) throw new Error('运行不属于此任务');
    const ref = this.getSession(task.sessionId).ref;
    if (!ref || !this.options.factory.readSteps || (run && !run.startedAt)) return { steps: [], changes: [] };
    const range = run && (run.evidence ?? { startedAt: run.startedAt, endedAt: run.endedAt ?? this.timestamp() });
    return this.options.factory.readSteps(ref, { range });
  }

  /** Attach only the current user input. Task-panel material is scoped to its original task. */
  companionInputFor(taskId?: string): CompanionInput | undefined {
    const active = this.active.get(this.companionId);
    if (!active) return;
    const run = active.record;
    const index = run.directives.length;
    if (!index && run.source !== 'user') return;
    const initial = index <= (run.mergedDirectives ?? 0);
    const prompt = referencedInput(run, initial ? 0 : index);
    const message = run.taskMessages?.[index];
    if (message) return message.taskId === taskId ? panelInput(prompt, message) : undefined;
    return { prompt, attachments: initial ? run.attachments : run.directiveAttachments?.[index - 1] ?? undefined };
  }

  private companionInputReader(current?: RunRecord) {
    // Only completed inputs advance the cursor. Steering can still change the live turn.
    const labels = (runs: RunRecord[]) => this.quoteInputs(runs).map(({ prompt, attachments, panel }) =>
      ({ prompt, attachments, ...(panel && {fromPanel:true}) }));
    const active = labels(current ? [current] : []);
    return async (through?: string) => {
      const runs = this.store.memoryRuns(this.companionId, through);
      const published = runs.filter(r=>r.status==='returned' && r.sharedPictures?.length)
        .map(r=>r.sharedPictures!.flatMap(p=>p.pictureId ? [p.pictureId] : []));
      return { through: runs.at(-1)?.id ?? through, completed: labels(runs), active, published };
    };
  }

  private companionQuoteInputs() {
    const runs = this.store.memoryRuns(this.companionId);
    const active = this.active.get(this.companionId)?.record;
    if (active) runs.push(active);
    return this.quoteInputs(runs);
  }

  private quoteInputs(runs: RunRecord[]) {
    return runs.flatMap(run => [run.input,...run.directives].flatMap((_,index)=>{
      if (index===0 ? run.source!=='user' : index<=(run.mergedDirectives ?? 0)) return [];
      const panel=run.taskMessages?.[index];
      const attachments=index===0 ? run.attachments : run.directiveAttachments?.[index-1] ?? panel?.attachments;
      const sent=run.sentFolderRefs ?? run.folderRefs;
      const prompt=referencedInput(run,index,sent);
      if (!prompt.trim()) return [];
      const current=run.sentFolderRefs ? referencedInput(run,index) : prompt;
      const entry={prompt,current,panel,attachments};
      // Early builds put the folder block above the task header.
      if (panel && sent?.[index]?.length) {
        const old=referencedInput(run,index,sent,true);
        if (old!==prompt) return [entry,{...entry,prompt:old}];
      }
      return [entry];
    }));
  }

  chatImageFiles(args:Record<string,unknown>) {
    const messageId=String(args.messageId);
    const indices=imageIndices(args);
    if (messageId.startsWith('pi:')) return {entry:messageId.slice(3),indices};
    const [id]=messageId.split(':');
    const run=id && this.store.run(id);
    if (!run || run.sessionId!==this.companionId || run.source==='review') throw Error('找不到这条聊天图片记录。');
    const row=chatPictures(run).find(r=>r.messageId===messageId);
    return indices.map(i=>{
      const image=row?.images[i-1];
      if (!image) throw Error('图片序号超出这条消息的范围。');
      return {file:image.file,label:image.label};
    });
  }

  async searchCompanionChat({ query, from, to, limit = 20, imagesOnly }: { query?: string; from?: string; to?: string; limit?: number; imagesOnly?:boolean }) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('limit 必须为正整数。');
    for (const date of [from, to]) if (date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(date))
      throw new Error('日期格式为 YYYY-MM-DD。');
    if (imagesOnly) {
      // SQLite has the attachment metadata, including steers and published
      // web pictures. Don't open the Pi transcript or decode any pixels here.
      const words=query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
      const matches:string[]=[];
      let before:string|undefined;
      do {
        const page=this.conversationPage(before);
        for (const run of page.runs.reverse()) {
          if (!run.startedAt) continue;
          const date=new Date(run.startedAt);
          const day=[date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
          if (run.source==='review' || (from && day<from) || (to && day>to)) continue;
          for (const row of chatPictures(run).reverse()) {
            const names=row.images.map((img,i)=>(i+1)+'. '+img.label.replace(/[\r\n]/g,' ')).join('、');
            if (!words.every(w=>(row.text+' '+names).toLowerCase().includes(w))) continue;
            matches.push(day+' '+row.sender+' ['+row.messageId+'] '+row.text.replace(/\s+/g,' ').slice(0,100)+'\n'+names);
            if (matches.length===limit) return matches.join('\n');
          }
        }
        before=page.before;
        if (before) await yieldToIO();
      } while (before);
      return matches.join('\n') || '没找到图片。';
    }
    const ref = this.getSession(this.companionId).ref;
    const history = ref && await this.options.factory.readChat?.(ref) || [];
    const introduction = this.store.life<string>('introduction');
    if (!history.length && !introduction) return '没找到。';
    const active = this.active.get(this.companionId)?.record;
    const inputs = companionInputIndex([], active ? this.quoteInputs([active]) : []);
    const notices = new Map<string, RunRecord>();
    // Read each completed turn once. Release the SQLite statement before yielding to stop and send requests.
    const batch = 256;
    let through: string | undefined;
    for (;;) {
      const runs = this.store.memoryRuns(this.companionId, through, batch);
      inputs.append(this.quoteInputs(runs));
      for (const run of runs) if (run.source === 'notification') notices.set(run.input, run);
      if (runs.length < batch) break;
      through = runs.at(-1)!.id;
      await yieldToIO();
    }
    // Ordinary chat has no task links. Only check the tasks referenced in this search.
    const owned = new Map<string, boolean>();
    const owns = (id: string) => {
      if (!owned.has(id)) {
        const task = this.store.task(id);
        owned.set(id, !!task && this.canReadTask(task));
      }
      return owned.get(id);
    };

    const words = query?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
    const matches: { at: string; line: string }[] = [];
    function add(at: string, text: string, label: string, prefix = '') {
      const date = new Date(at);
      const pad = (n: number) => String(n).padStart(2, '0');
      const day = pad(date.getMonth() + 1) + '-' + pad(date.getDate());
      const ymd = date.getFullYear() + '-' + day;
      if ((from && ymd < from) || (to && ymd > to)) return;
      const oneLine = (value: string) => value.replace(/\s+/g, ' ').trim();
      const body = oneLine(text);
      const lower = body.toLowerCase();
      if (!body || !words.every(word => lower.includes(word))) return;
      const firstMatch = words.length ? Math.min(...words.map(word => lower.indexOf(word))) : 0;
      const start = Math.max(0, firstMatch - 80);
      const end = firstMatch + Math.max(0, ...words.map(word => word.length)) + 80;
      // Keep the notice header (and taskId) even if the hit is inside its reply.
      const head = !label ? oneLine(text.split(/\r?\n/, 1)[0]!) : '';
      const snippetStart = Math.max(start, head.length);
      const snippetEnd = Math.max(end, snippetStart);
      const snippet = head + (head && snippetStart === head.length ? '' : head ? ' …' : start ? '…' : '');
      matches.push({ at, line: prefix + day + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) +
        ' ' + label + snippet + body.slice(snippetStart, snippetEnd) + (snippetEnd < body.length ? '…' : '') });
    }
    const local = introduction && this.getRun(introduction);
    if (local && local.result) add(local.startedAt, local.result, '我：');
    for (const [i, entry] of history.entries()) {
      if (i && i % batch === 0) await yieldToIO();
      if (entry.role === 'user') {
        const match = inputs.match(entry.text);
        const panel = (match?.input ?? match?.latest)?.panel;
        if (match && (!panel || owns(panel.taskId))) add(entry.at, panel ? panel.text : match.prompt, '用户：', companionUserLabel(entry.id, match.input?.attachments));
      } else if (entry.role === 'notification') {
        for (const part of noticeParts(entry.text, notices.get(entry.text))) {
          if (!part.id || owns(part.id)) add(entry.at, part.text, '');
        }
      } else add(entry.at, entry.text, '我：');
    }
    matches.sort((a, b) => a.at.localeCompare(b.at));
    const lines = matches.slice(-limit).map(match => match.line);
    if (matches.length > limit) lines.push(`还有 ${matches.length - limit} 条，缩小日期范围或换个词再找`);
    return lines.join('\n') || '没找到。';
  }

  async companionQuotes(references: readonly string[], taskId?: string): Promise<CompanionInput[]> {
    if (!references.length) return [];
    const inputs = this.companionQuoteInputs();
    const index = companionInputIndex(inputs);
    const entries = await this.entries(this.companionId, false);
    const quotes = new Map(entries.filter(entry => entry.role === 'user')
      .map(entry => [`u${entry.id}`, entry.text]));
    const quoteId = (reference: string) => reference.replace(/^\[(u[^\]]+?)(?: · 附件：[^\r\n]*)?\]$/, '$1');
    return [...new Set(references.map(quoteId))].map(reference => {
      const text = quotes.get(reference);
      const match = text === undefined ? undefined : index.match(text);
      if (!match) throw new Error(`找不到可引用的用户原话：${reference}`);
      const { paths, candidates } = match;
      const prompt = (match.input ?? match.latest).current;
      if (candidates.some(input => input.current !== prompt))
        throw new Error('无法确认这条消息引用的目录，请重新选择文件夹。');
      const panels = inputs.flatMap(input => input.prompt === match.prompt && input.panel ? [input.panel] : []);
      if (!panels.length) {
        const attachments = match.input?.attachments;
        return attachments?.length ? { prompt, attachments } : { prompt };
      }
      if (!taskId) throw new Error(`不能在 task_start 中引用任务面板消息：${reference}。请用 task_send 发给原任务。`);
      if (panels[0]!.taskId !== taskId) {
        throw new Error(`不能引用其他任务的面板消息：${reference}。只能发给原任务。`);
      }
      // Identical panel text can accompany different screenshots. Use the paths recorded by Pi.
      if (!this.canReadTask(this.taskResult(taskId).task)) throw new Error(`找不到可引用的用户原话：${reference}`);
      const panel = panels.length === 1 ? panels[0] : panels.find(({ attachments }) => {
        const resolved = new Set(attachments?.map(path => resolve(path)));
        return resolved.size === paths.size && [...resolved].every(path => paths.has(path));
      });
      if (!panel) throw new Error(`无法确认这条面板消息的附件：${reference}`);
      return panelInput(prompt, panel);
    });
  }

  listTasks() {
    return this.store.tasks().map(task => ({
      id: task.id, sessionId: task.sessionId, title: task.title, status: this.getRun(task.runId).status,
    }));
  }

  async send(sessionId: string, input: string | { queuedRunId: string }, mode?: MessageMode, source: RunRecord['source'] = 'user',
    attachments?: string[], message?: TaskMessage, roomAction?: RoomAction, folders?: string[]): Promise<MessageReceipt> {
    if (this.closing) throw new Error('后台正在关闭');
    if (this.storageError) throw new Error(this.storageError);
    const session = this.getSession(sessionId);
    if (session.skillReview || session.ownTime) throw new Error('后台会话不接受用户消息');
    mode ??= 'followUp';
    if (mode !== 'steer' && mode !== 'followUp') throw new Error('消息模式必须为 steer 或 followUp');
    const queued = typeof input === 'string' ? undefined : this.getRun(input.queuedRunId);
    if (queued && (queued.sessionId !== sessionId || mode !== 'steer')) throw new Error('只能引导当前会话的排队消息');
    if (queued?.source === 'notification') throw new Error('工作通知不能作为用户消息引导。');
    const previousDelivery = (current?: RunRecord) => {
      if (!current) return;
      if (current.status === 'steered') return { runId: current.id, delivery: 'steering' as const };
      if (current.status === 'running' || current.status === 'returned') return { runId: current.id, delivery: 'started' as const };
      if (current.status !== 'queued') throw new Error('这条消息已停止或中断；请核对后重新发送');
    };
    const previous = previousDelivery(queued);
    if (previous) return previous;
    const text = queued ? initialInput(queued) : input as string;
    attachments = queued?.attachments ?? attachments;
    message = queued?.taskMessages?.[0] ?? message;
    validateAttachments(attachments);
    folders = queued ? queued.folderRefs?.[0] ?? undefined : folders;
    if (folders !== undefined && (sessionId !== this.companionId || source !== 'user' ||
        !Array.isArray(folders) || !folders.length || folders.some(p=>typeof p!=='string' || !isAbsolute(p) || /[\r\n\0]/.test(p)) ||
        folders.length + (attachments?.length ?? 0) - (message?.annotationGroups?.length ?? 0) > 10))
      throw Error('请选择有效的文件夹，普通文件与文件夹合计最多 10 个。');
    if (session.role === 'companion' && /^\/(compact|fork)(\s|$)/.test(text)) throw new Error('主 Agent 自动管理上下文；手动压缩与历史分支用于普通 session 和 worker');
    if (!text.trim()) throw new Error('输入不能为空');
    const active = this.active.get(sessionId);
    if (active?.record.stopRequested && !(sessionId === this.companionId && mode === 'followUp'))
      throw new Error('该会话正在停止；停止完成后可继续发送消息');
    this.checkSessionModel(session);
    if (!active) {
      if (!queued) return this.queueMessage(sessionId, text, source, { attachments, message, roomAction, folders });
      this.pumpQueue();
      return { runId: queued.id, delivery: this.getRun(queued.id).status === 'queued' ? 'queued' : 'started' };
    }
    const enqueue = () => this.queueMessage(sessionId, text, queued?.source ?? source, { existingId: queued?.id, attachments, message, roomAction, folders });
    if (mode === 'followUp' || !active.accepting || this.isOutreach(active.record)) return enqueue();
    // Serialize input delivery only, never other sessions or the shared directory.
    const delivery = active.deliveries.then(async (): Promise<MessageReceipt> => {
      if (this.closing) throw new Error('后台正在关闭');
      if (this.storageError) throw new Error(this.storageError);
      // Another message can merge into the batch while an earlier steer is in flight.
      const pending = queued && this.getRun(queued.id);
      const previous = previousDelivery(pending);
      if (previous) return previous;
      if (active.record.stopRequested) throw new Error('该会话正在停止；消息未发送');
      if (!active.accepting) return enqueue();
      const index = active.record.directives.length;
      const directive = pending ? initialInput(pending) : text;
      const next = { ...active.record, directives: [...active.record.directives, directive] };
      if (folders) {
        next.folderRefs = [...next.folderRefs ?? []];
        next.folderRefs[index+1] = folders;
      }
      if (sessionId === this.companionId && attachments?.length) {
        next.directiveAttachments = [...next.directiveAttachments ?? []];
        next.directiveAttachments[index] = attachments;
      }
      if (message) {
        next.taskMessages = [...next.taskMessages ?? [null]];
        next.taskMessages[index + 1] = message;
      }
      const replyAfterMs = this.acceptMessage(() => {
        this.store.saveRun(next);
        this.store.saveSession({ ...this.getSession(sessionId), updatedAt: this.timestamp() });
        // Accepted into the active run, not a second executable turn. This also
        // makes repeated clicks safe; acceptance does not prove model consumption.
        if (pending) this.store.saveRun({ ...pending, status: 'steered', endedAt: this.timestamp() });
      }, sessionId === this.companionId && source === 'user' && !queued) ?? (queued && this.firstReplies.get(queued.id));
      Object.assign(active.record, next);
      if (queued) {
        this.waitingUserRuns.delete(queued.id);
        this.firstReplies.delete(queued.id);
      }
      this.publishMessage(active.record, { previousId: queued?.id });
      if (this.storageError) return { runId: active.record.id, delivery: 'steering' };
      const steering = { text: directive, source: queued?.source ?? source, queuedId: queued?.id, attachments, message, replyAfterMs };
      // Keep startup messages ahead of later input until the initial buffer is drained.
      if (active.handle && !active.pending.length) return this.deliverSteer(active, steering);
      active.pending.push(steering);
      return { runId: active.record.id, delivery: 'steering' };
    });
    active.deliveries = delivery.catch(() => {});
    return delivery;
  }

  private async deliverSteer(active: ActiveRun, input: ActiveRun['pending'][number]): Promise<MessageReceipt> {
    const { text, source, queuedId, attachments, message, replyAfterMs } = input;
    const run = active.record, { sessionId } = run;
    // The startup buffer occupies the tail of directives. A live steer is serialized alone.
    const index = run.directives.length - (active.pending.length || 1);
    let failure: unknown;
    try {
      if (await active.handle!.steer(referencedInput(run,index+1), attachments)) return { runId: run.id, delivery: 'steering' };
    } catch (error) { failure = error ?? new Error('引导未确认送达'); }
    // Only an explicit refusal can fall back to a queued turn. Keep the old
    // directive until its replacement is durable, including during startup.
    const next = { ...run, directives: run.directives.toSpliced(index, 1),
      folderRefs: run.folderRefs?.toSpliced(index+1,1),
      directiveAttachments: run.directiveAttachments?.toSpliced(index, 1),
      taskMessages: run.taskMessages?.toSpliced(index + 1, 1) };
    if (failure === undefined && !run.stopRequested && !active.shutdown && !this.closing) {
      return this.queueMessage(sessionId, text, source, { existingId: queuedId, attachments, message, folders:run.folderRefs?.[index+1] ?? undefined,
        fallback: { run, next, replyAfterMs } });
    }
    // A buffered input already has a receipt. Keep its only copy on the failed run.
    if (active.pending.length && !queuedId) throw failure ?? new Error('执行已停止，引导未送达。');
    this.acceptMessage(() => {
      this.store.saveRun(next);
      if (queuedId) this.store.saveRun({ ...this.getRun(queuedId), status: run.stopRequested ? 'stopped' : 'interrupted',
        endedAt: this.timestamp(), error: '引导未确认送达；核对当前记录后再发送，不自动重试。' });
    });
    Object.assign(run, next);
    this.emit({ type: 'run', sessionId, runId: run.id });
    if (queuedId) this.emit({ type: 'run', sessionId, runId: queuedId });
    throw failure ?? new Error('执行已停止，消息未发送；可核对后重新发送');
  }

  private queueMessage(sessionId: string, text: string, source: RunRecord['source'], options: {
    existingId?: string; attachments?: string[]; folders?:string[]; message?: TaskMessage; roomAction?: RoomAction; notice?: Pick<RunRecord, 'taskIds' | 'reportedRuns' | 'noticeOffsets'>;
    fallback?: { run: RunRecord; next: RunRecord; replyAfterMs?: number };
  } = {}): MessageReceipt {
    const { existingId, attachments, message, notice, fallback } = options;
    const wait = sessionId === this.companionId && source === 'user';
    const latest = wait && !options.folders && !existingId && this.waitingUserRuns.size && canMergeInput(text, attachments, message)
      ? this.store.queued(sessionId).findLast(item => item.source === 'user') : undefined;
    const run: RunRecord = latest && !latest.folderRefs && this.waitingUserRuns.has(latest.id) && canMergeInput(latest.input, latest.attachments, latest.taskMessages?.[0])
      ? { ...latest, directives: [...latest.directives, text], mergedDirectives: latest.directives.length + 1 }
      : existingId
        ? { ...this.getRun(existingId), status: 'queued', endedAt: undefined, error: undefined }
        : { id: randomUUID(), sessionId, input: text, attachments, ...(options.folders && {folderRefs:[options.folders]}),
          ...(message && { taskMessages: [message] }), ...notice, source, status: 'queued', startedAt: '', queuedAt: this.timestamp(), directives: [] };
    const session = this.getSession(sessionId);
    const touch = source !== 'notification' && source !== 'review';
    if (session.autoTitle === true && source === 'user') {
      session.autoTitle = run.id;
      session.title = Array.from(text.trim().split(/\r?\n/, 1)[0]!).slice(0, 48).join('');
    }
    const replyAfterMs = this.acceptMessage(() => {
      if (fallback) this.store.saveRun(fallback.next);
      this.store.saveRun(run);
      if (touch) this.store.saveSession({ ...session, updatedAt: this.timestamp() });
      if (!this.active.has(sessionId) && session.role === 'worker') {
        const task = this.store.taskForSession(sessionId);
        const first = this.store.queued(sessionId)[0];
        if (task && first) this.store.saveTask({ ...task, runId: first.id });
      }
    }, wait && !existingId && !fallback) ?? fallback?.replyAfterMs;
    if (replyAfterMs !== undefined) this.firstReplies.set(run.id, replyAfterMs);
    if (wait && !this.waitingUserRuns.has(run.id)) this.waitingUserRuns.set(run.id, options.roomAction);
    if (fallback) Object.assign(fallback.run, fallback.next);
    this.publishMessage(run, { touch, previousId: fallback?.run.id });
    this.pumpQueue();
    return { runId: run.id, delivery: this.active.get(sessionId)?.record.id === run.id ? 'started' : 'queued' };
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
      const next = this.store.queued(sessionId)[0];
      const task = this.store.taskForSession(sessionId);
      if (next && task) this.store.saveTask({ ...task, runId: next.id });
    }
    this.emit({ type: 'run', sessionId, runId });
    this.pumpQueue();
  }

  private endQueued(queued: RunRecord[], status: 'stopped' | 'interrupted', reason: string): void {
    if (!queued.length) return;
    this.store.transaction(() => {
      for (const run of queued) {
        const task = this.store.taskForSession(run.sessionId);
        run.status = status; run.error = reason; run.endedAt = new Date().toISOString();
        this.store.saveRun(run);
        if (task?.runId === run.id) this.store.saveTask({ ...task, noticePending: this.canReadTask(task) });
      }
    });
    for (const run of queued) {
      if (run.sessionId === this.companionId) clearTimeout(this.replyWake);
      this.waitingUserRuns.delete(run.id);
      this.firstReplies.delete(run.id);
      this.emit({ type: 'run', sessionId: run.sessionId, runId: run.id });
    }
    this.trimIdleWorkers();
  }

  // A chat interrupt targets exactly the visible turn. A session stop also cancels queued work.
  requestStop(sessionId: string, chatRunId?: string) {
    this.getSession(sessionId);
    const active = this.active.get(sessionId);
    if (chatRunId !== undefined) {
      if (sessionId !== this.companionId || !active || active.record.id !== chatRunId ||
          active.record.trigger || !active.accepting) throw new Error('这次回复已经结束或无法中断。');
      if (active.record.stopRequested) return { accepted: true, message: '正在停止' };
    }
    if (this.storageError) throw new Error(this.storageError);
    const queued = chatRunId === undefined ? this.store.queued(sessionId) : [];
    this.endQueued(queued, 'stopped', '排队消息未执行；已随本次停止取消，可按需重新发送。');
    if (!active || !active.accepting) {
      this.drainNotifications();
      return { accepted: queued.length > 0, message: queued.length ? '已停止' : '没有正在执行的工作' };
    }
    const run = active.record;
    run.stopRequested = true;
    delete run.stopError;
    this.store.saveRun(run);
    this.emit({ type: 'run', sessionId, runId: run.id });
    if (!active.handle) active.abort.abort();
    // Dispatch immediately. A repeated explicit session stop can still force exit.
    const stopping = this.abortRun(sessionId, active).catch(error => {
      // A second explicit stop can terminate the process and reject the first request.
      if (active.stopping !== stopping || this.active.get(sessionId) !== active) return;
      run.stopRequested = false;
      run.stopError = this.options.formatError?.(error) ?? String(error);
      if (!active.accepting) return; // Finalization is already waiting for this result.
      this.store.saveRun(run);
      this.emit({ type: 'run', sessionId, runId: run.id });
    });
    active.stopping = stopping;
    return { accepted: true, message: '已请求停止' };
  }

  private async abortRun(sessionId: string, active: ActiveRun) {
    if (this.options.factory.stop) await this.options.factory.stop(sessionId);
    else await active.handle?.abort();
    active.abort.abort();
  }

  async stop(sessionId: string): Promise<void> {
    if (this.storageError) { await this.options.factory.stop?.(sessionId); return; }
    const active = this.active.get(sessionId);
    this.requestStop(sessionId);
    await active?.stopping;
    if (active?.record.stopError) throw new Error(active.record.stopError);
    await active?.done;
  }

  resume(sessionId: string): Promise<MessageReceipt> {
    // Cancelled/unstarted follow-ups require their own explicit resend. Repeated
    // resume clicks must not recursively embed the previous resume instruction.
    const inputs = this.store.runs(sessionId).filter(run => run.source === 'user' || run.source === 'delegation');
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
    if (event.type === 'input-received') {
      const run = this.active.get(sessionId)?.record;
      if (run && sessionId===this.companionId) run.receivedInputs=(run.receivedInputs ?? 0)+1;
      return;
    }
    if (event.type === 'environment-saved') {
      const active = this.active.get(sessionId);
      if (active?.confirmEnvironment) {
        try { active.confirmEnvironment(); }
        catch (error) { this.failStorage(error); }
        active.confirmEnvironment = undefined;
      }
      return;
    }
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
    const run = active?.record ?? (event.type === 'notice' ? this.store.lastRun(sessionId) : undefined);
    if (!run) { if (event.type === 'interaction' || event.type === 'interaction-end') this.emit({ ...event, sessionId }); return; }
    if (event.type === 'notice') {
      const { text, level, link } = event;
      run.notices = [...(run.notices ?? []), { text: text.slice(-12000), level, ...(link ? { link } : {}) }].slice(-20);
      this.store.saveRun(run);
    } else if (active) {
      if (event.type === 'tool-end' && !event.isError && (event.name === 'write' || event.name === 'edit')) {
        run.changedFiles = true;
        if (event.writtenPath && sessionId === this.companionId) {
          run.writtenFiles = [...new Set([...(run.writtenFiles ?? []), event.writtenPath])];
        }
      }
      if (event.type === 'next-reply') {
        if (sessionId !== this.companionId) return;
        if (event.text && (run.source !== 'review' || this.isOutreach(run))) {
          (run.earlierReplies ??= []).push({ after: active.preview.after ?? run.directives.length, text: event.text });
          this.store.saveRun(run);
        }
      }
      const after = event.type === 'text' && sessionId === this.companionId && active.preview.after === undefined ? run.directives.length : undefined;
      this.emit({ ...event, after, runId: run.id, sessionId }, active);
      return;
    }
    this.emit({ ...event, sessionId, runId: run.id });
  }

  private async execute(session: SessionRecord, active: ActiveRun): Promise<void> {
    const run = active.record;
    let pictures: RunResult['sharedPictures'];
    let noticeChanged = false;
    const previousRef = session.ref;
    const source = session.skillReview;
    const review = this.skills.prepare(session, () => active.handle?.reviewSkills?.() ?? [], () => !this.closing && !active.abort.signal.aborted);
    try {
      active.abort.signal.throwIfAborted();
      // Old sessions retain their actual cwd; never rebuild or relocate their files.
      workingDirectory(session.cwd);
      if (source && !this.skills.allowed(source.sourceId)) throw new Error('来源会话不支持复盘');
      const input = review ? this.skills.input(session, run.input) : undefined;
      const reviewSource = input?.reviewSource;
      this.checkSessionModel(session);
      active.handle = await this.openSession(session, review, reviewSource);
      const mayRun = !run.stopRequested && !active.shutdown && !active.yielding;
      if (mayRun || (reviewSource && active.yielding && !run.stopRequested && !active.shutdown)) {
        session.ref = active.handle.ref;
        // Model selection may have changed while this execution was opening.
        try { this.store.saveSession({ ...this.getSession(session.id), ref: session.ref }); }
        catch (error) { this.failStorage(error); throw error; }
        this.emit({ type: 'session', sessionId: session.id });
      }
      if (mayRun) {
        // A queued batch can become obsolete while the main session is opening.
        // Rebuild it from pending tasks without interrupting queued user messages.
        if (run.source === 'notification' && run.reportedRuns) {
          noticeChanged = Object.entries(run.reportedRuns).some(([id, runId]) => {
            const task = this.store.task(id);
            return !task?.noticePending || task.runId !== runId || !this.canReadTask(task);
          });
          if (noticeChanged) { run.status = 'interrupted'; return; }
        }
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
        })() : (() => {
          const text = referencedInput(run);
          const environment = session.id === this.companionId && text.trim() !== '/reload'
            ? this.environment(active) : undefined;
          if (!active.privateInput) return active.handle!.run(text, run.attachments, environment);
          // Opening Pi can take time. A user message, pending result or draft wins this race.
          if (!this.canSpeak(this.now(), run.trigger) || this.store.hasQueuedCompanion(session.id) ||
              this.options.notifyCompanion !== false && this.store.hasPendingNotice()) return;
          const prompt = active.privateInput(environment!, active);
          if (prompt !== undefined) return active.handle!.run(prompt);
        })();
        if (!pending) {
          if (run.trigger?.startsWith('focus-')) this.focusTrace('interrupted before request: ' + run.trigger);
          run.status = 'interrupted'; return;
        }
        // Observe rejection immediately while queued steering is being delivered.
        // The original promise is still awaited below; failures are not treated as success.
        void pending.catch(() => {});
        if (this.getSession(session.id).autoTitle === run.id) {
          void this.finishTitle(run, active.handle).catch(error => this.failStorage(error));
        }
        // Steering is queued by Pi and takes effect at its documented turn boundary.
        await active.deliveries;
        while (active.pending.length && !this.storageError) {
          await this.deliverSteer(active, active.pending[0]!);
          active.pending.shift();
        }
        const result: RunResult = await pending;
        if (session.id === this.companionId) pictures = result.sharedPictures;
        if (result.evidence && !review && this.skills.allowed(session.id)) run.evidence = result.evidence;
        if (review && source && !active.abort.signal.aborted && !this.closing) {
          const ids = await review.finish();
          const error = run.notices?.findLast(notice => notice.level === 'error' && (!reviewSource || notice.text.startsWith('skill_manage：')));
          run.result = (result.reviewLimit ? '复盘达到' + result.reviewLimit + '预算。' : '') +
            (ids.length ? (review.writeApproval ? '待确认：' : '') + this.skills.candidates.summarize(ids)
              : error ? '未能提交改动：' + error.text.split(/\r?\n/, 1)[0] : '复盘完成，没有需要改的做法。');
        } else if (!review) {
          const silent = (run.source === 'review' || run.source === 'notification') && result.text.trim() === 'NO_REPLY';
          run.result = silent ? '' : result.text;
        }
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
      if (active.stopping) {
        await active.stopping;
        if (run.stopError) { run.status = 'failed'; run.error ??= run.stopError; }
      }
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
      // Outreach is hidden while streaming. Suppress only an obsolete, unpublished
      // final bubble. Never rewrite a previous turn or cancel a user's own reply.
      if (run.status === 'returned' && active.currentOpening && !active.currentOpening() && !run.directives.length) {
        this.focusTrace('obsolete result: ' + run.trigger);
        run.status = 'interrupted';
        delete run.result;
      }
      run.endedAt = this.timestamp();
      if (active.preview.after !== undefined && active.preview.after < run.directives.length) run.replyAfter = active.preview.after;
      if (review && active.yielding && !this.closing && !run.stopRequested) {
        run.status = 'queued'; delete run.error; delete run.result; delete run.endedAt;
      } else if (review && (run.status === 'returned' || run.status === 'stopped')) {
        this.skills.candidates.saveDraft(session.id);
      }
      // A stop may have won the race with the Pi process finishing the write.
      // Never publish the attachment separately from its final reply.
      if (pictures?.length) {
        if (run.status === 'returned' && run.result?.trim()) run.sharedPictures = pictures;
        else for (const {file} of pictures) {
          if (dirname(file)!==resolve(this.options.dataDir,'attachments') ||
              !/^miku-web-[a-f\d-]{36}\.(png|jpeg|gif|webp|avif|bmp)$/.test(basename(file))) continue;
          try { unlinkSync(file); } catch { /* The attachment was already removed or is in use. */ }
        }
      }
      this.store.transaction(() => {
        this.store.saveRun(run);
        const task = this.store.taskForSession(session.id);
        if (task) this.store.saveTask({ ...task, noticePending: this.canReadTask(task) });
        if (run.source === 'notification' && run.status === 'returned') {
          for (const [id, runId] of Object.entries(run.reportedRuns ?? {})) {
            const item = this.store.task(id);
            if (item?.runId === runId) this.store.saveTask({ ...item, noticePending: false });
          }
        }
        if (run.status === 'returned' && session.id === this.companionId) {
          if (run.trigger === 'arcade' && run.pendingItemId && (run.result?.trim() || run.earlierReplies?.length)) {
            this.store.tellPendingItem(run.pendingItemId);
            const seen = active.arcadeSeen;
            if (seen) this.store.saveLife('arcade-seen:' + seen.game, seen.version);
          }
          if (active.share) this.outreach.finishShare(active.share);
          const files = Object.values(run.reportedRuns ?? {}).flatMap(id => {
            const report = this.store.run(id);
            const cwd = this.getSession(report.sessionId).cwd;
            return (report.files ?? []).map(path => resolve(cwd, path));
          });
          const text = [...(run.earlierReplies?.map(r => r.text) ?? []), run.result].join('\n');
          this.outreach.shown(this.ownTime.studio, text, files, Date.parse(run.startedAt), Date.parse(run.endedAt!));
        }
      });
      const outreach = this.isOutreach(run);
      if (session.id === this.companionId && !this.closing) this.recordReply(run, active.userRevision);
      this.active.delete(session.id);
      if (session.role === 'worker' && !review && active.handle && !this.closing)
        this.idleWorkers.set(session.id, { handle: active.handle, endedAt: run.endedAt! });
      for (const [id, item] of this.interactions) if (item.sessionId === session.id) this.interactions.delete(id);
      this.emit({ type: 'run', sessionId: session.id, runId: run.id });
      if (review) this.skills.candidates.changed();
      if (!this.storageError && !this.closing && !outreach && !noticeChanged && (run.status === 'failed' || run.status === 'interrupted')) {
        this.endQueued(this.store.queued(session.id), 'interrupted', '前一轮未正常完成，排队消息未执行；核对记录后显式继续。');
      }
      this.pumpQueue();
      this.trimIdleWorkers();
      if (!this.closing && !this.storageError) {
        if (source && run.status !== 'queued') this.skills.afterDelivery(source.sourceId, run.status === 'returned');
        else if (run.status === 'returned' && session.role !== 'companion') {
          this.skills.afterDelivery(session.id, !!run.evidence && !!run.result?.trim());
        }
        if (run.source !== 'notification' || run.status === 'returned' || noticeChanged) this.drainNotifications();
      }
    }
  }

  private pendingNotifications() {
    if (this.options.notifyCompanion === false || this.active.has(this.companionId) || this.closing || this.storageError) return;
    // A queued user turn may continue the worker. Keep its result pending until then.
    if (!this.store.hasPendingNotice() || this.store.hasQueuedCompanion(this.companionId)) return;
    const eligible = this.store.pendingTasks().filter(task => {
      if (this.canReadTask(task) && !this.store.wasReported(this.companionId, task.id, task.runId)) return true;
      this.store.saveTask({ ...task, noticePending: false });
      return false;
    });
    if (!eligible.length) return;
    const lastNotice = this.store.lastRun(this.companionId, 'notification');
    if (lastNotice?.status === 'stopped') {
      const lastUser = this.store.lastRun(this.companionId, 'user');
      if (!lastUser || lastUser.startedAt <= (lastNotice.startedAt || lastNotice.endedAt || '')) return;
    }
    // Retry delivery using the existing notification run, never replay worker work.
    if (lastNotice?.status === 'failed' && this.now() - Date.parse(lastNotice.endedAt ?? lastNotice.startedAt) < 60000) return;
    const queued = new Set(this.store.queued().map(run => run.sessionId));
    const pending = eligible.filter(task => !this.active.has(task.sessionId) && !queued.has(task.sessionId));
    if (pending.length && modelRemoved(this.options.dataDir, this.getSession(this.companionId).model ?? this.options.defaultModel?.())) return;
    return pending;
  }

  private drainNotifications(): void {
    if (this.notificationReading) return;
    const pending = this.pendingNotifications();
    if (!pending?.length) return;
    this.notificationReading = Promise.all(pending.map(async task => {
      const run = this.getRun(task.runId);
      const changes = await this.taskSteps(task.id, run.id).then(result => result.changes, () => []);
      const status = taskStatuses[run.status];
      const title = task.title.replace(/[\r\n]+/g, ' ');
      const lines = [taskEndPrefix + `「${title}」（taskId: ${task.id}）`, '状态：' + status];
      if (changes.length) lines.push(changedFilesLabel + changes.map(change => change.path).join('、'));
      if (run.files?.length) lines.push('交付的文件：' + run.files.join('、'));
      if ((run.status === 'failed' || run.status === 'interrupted') && run.error) lines.push('出错：' + run.error);
      if (run.stopError) lines.push('停止失败：' + run.stopError);
      // A short status belongs in the bubble. Offer a link only for substantive text-only replies.
      const reusable = run.status==='returned' && (run.result?.trim().length ?? 0)>=120 &&
        !run.files?.length && !changes.length && !run.changedFiles;
      return [task.runId, (number:number) => {
        if (reusable) lines.push('原文已保存。若这份讲解或说明可以直接交付，简短回应并单独一段发 [成果标题](miku:result/'+number+')，只换标题，不要重复写一篇。');
        if (run.result) lines.push('工作结果：\n' + run.result);
        return lines.join('\n');
      }] as const;
    })).then(blocks => {
      // A user message or another turn of the worker may have started while reading Pi history.
      const results = new Map(blocks);
      const current = this.pendingNotifications()?.filter(task => results.has(task.runId));
      if (!current?.length) return;
      const { input, ...notice } = batchNotice(current,new Map(current.map((t,i)=>[t.runId,results.get(t.runId)!(i+1)])));
      this.queueMessage(this.companionId, input, 'notification', { notice });
    }).catch(error => { if (!this.closing) this.failStorage(error); }).finally(() => {
      this.notificationReading = undefined;
      this.drainNotifications();
    });
  }

  async wait(sessionId: string): Promise<void> {
    for (;;) {
      const pending = this.active.get(sessionId)?.done ?? (sessionId === this.companionId ? this.notificationReading : undefined);
      if (!pending) return;
      await pending;
    }
  }

  listSchedules() { return this.store.schedules(); }

  saveSchedule(input: ScheduleInput, id?: string): ScheduleRecord {
    if (this.closing) throw new Error('后台正在关闭');
    const old = id ? this.getSchedule(id) : undefined;
    const prepared = prepareSchedule(input, this.now());
    const userWords = input.userWords?.trim() ? input.userWords : old?.userWords;
    const job = { ...old, ...prepared, userWords, id: old?.id ?? randomUUID(), enabled: old?.enabled ?? true, lastError: undefined };
    this.store.saveSchedule(job); return job;
  }

  private getSchedule(id: string): ScheduleRecord {
    const job = this.store.schedules().find(item => item.id === id);
    if (!job) throw new Error('找不到定时安排');
    return job;
  }

  private scheduleSessions(job: ScheduleRecord) {
    // Older records identify only the last occurrence. Never infer ownership from a title or directory.
    return new Set(this.store.tasks().filter(task => task.scheduleId === job.id || task.id === job.lastTaskId)
      .map(task => task.sessionId));
  }

  private pauseInterruptedSchedules(sessionIds: Set<string>): void {
    if (!sessionIds.size) return;
    for (const job of this.store.schedules()) {
      const sessions = this.scheduleSessions(job);
      if ([...sessionIds].some(id => sessions.has(id))) this.store.saveSchedule({ ...job, enabled: false,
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
    const task = job.lastTaskId && this.store.task(job.lastTaskId);
    if (task && !this.active.has(task.sessionId)) this.endQueued(this.store.queued(task.sessionId), 'stopped', '定时安排已暂停或删除，未开始的工作取消。');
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
      const sessions = this.scheduleSessions(job);
      if (sessions.size && ([...this.active.keys()].some(id => sessions.has(id))
        || this.store.queued().some(run => sessions.has(run.sessionId)))) continue;
      try {
        const nextRunAt = nextSchedule(job.when, job.timezone, now);
        const advanced = { ...job, nextRunAt, enabled: nextRunAt !== undefined };
        const input = [`这是定时任务「${job.title}」，${job.when}。`,
          job.userWords && scheduledUserWords + '\n' + job.userWords,
          workerBackground + '\n' + job.goal].filter(Boolean).join('\n\n');
        this.createWorker(job.title, input, job.cwd, {}, advanced);
      } catch (error) {
        this.store.saveSchedule({ ...job, enabled: false, lastError: this.options.formatError?.(error)
          ?? (error instanceof Error ? error.message : String(error)) });
      }
    }
    this.drainNotifications();
    if (this.waitingUserRuns.size) this.pumpQueue();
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

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    clearInterval(this.timer);
    clearTimeout(this.replyWake);
    const ownTimeStopped = this.ownTime.close();
    const memoryStopped = this.memory.close();
    try {
      if (!this.storageError) {
        this.presence.tick(this.now(), true);
        const unfinished = this.store.unfinished();
        this.pauseInterruptedSchedules(new Set(unfinished.filter(run => !run.stopRequested).map(run => run.sessionId)));
        this.endQueued(unfinished.filter(run => run.status === 'queued'), 'interrupted', '后台关闭，排队消息保留但不自动执行。');
      }
    } catch (error) { this.failStorage(error); }
    const running = [...this.active.values()];
    for (const active of running) { active.shutdown = true; active.abort.abort(); }
    for (const active of running) void active.handle?.abort().catch(() => {});
    try {
      await Promise.allSettled(this.evictingWorkers.values());
      await this.options.factory.close();
      await Promise.all([memoryStopped, ownTimeStopped]);
      await Promise.allSettled(running.map(active => active.done));
    }
    finally {
      this.arcade.close();
      this.skills.candidates.close();
      this.store.close();
      this.listeners.clear();
    }
  }
}
