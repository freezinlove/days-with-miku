import { readFileSync } from 'node:fs';
import { Diary, replaceNote } from './diary.js';
import { join } from 'node:path';
import { diaryMaterial, diaryTools, ownTimeMaterial, PersonalNotes } from '../companion/index.js';
import type { AppTool, ExecutionSession } from '../harness/index.js';
import type { WorkStore } from './store.js';
import type { RunRecord, SessionRecord } from './types.js';

type Progress = NonNullable<SessionRecord['memoryProgress']>;
const minute = 60_000;
const hour = 60 * minute;

function conversation(run: RunRecord) {
  const lines: { at: string; text: string }[] = [];
  const add = (text: string, at = run.startedAt) => lines.push({ at, text });
  if (run.source === 'user') add('用户：' + run.input);
  if (run.source === 'notification') add('收到的工作回报：' + run.input);
  const replies = [...run.earlierReplies ?? []];
  if (run.result) replies.push({ after:run.replyAfter ?? run.directives.length, text:run.result });
  for (let i = 0; i <= run.directives.length; i++) {
    if (i) add('用户：' + run.directives[i - 1]!);
    for (const reply of replies) {
      if (Math.min(reply.after,run.directives.length) === i) add('Miku：' + reply.text, reply === replies.at(-1) && run.result ? run.endedAt : run.startedAt);
    }
  }
  return lines;
}

export class WorkMemory {
  readonly diary: Diary;
  readonly notes: PersonalNotes;
  private nextCheck = 0;
  private review?: Promise<void>;
  private reviewer?: ExecutionSession;
  private tidyJob?: Promise<void>;
  private checkedContext?: string;
  private tidyHandle?: ExecutionSession;
  private tidyCancelled = false;
  private closing = false;

  constructor(dir: string, private store: WorkStore, private id: string, private options: {
    now(): number; busy(): boolean; open(): Promise<ExecutionSession>; openReview(dir: string, aboutYou: string, tools: AppTool[]): Promise<ExecutionSession>;
    diaryChanged?(): void;
    modelRemoved?(): boolean;
    tidyChanged(): void; warn(error: unknown): void;
  }) {
    this.notes = new PersonalNotes(dir);
    this.diary = new Diary(this.notes.dir, store, options.now, () => options.diaryChanged?.());
  }

  readAboutYou() {
    try { return readFileSync(join(this.notes.dir, 'about-you.md'), 'utf8'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error; }
  }
  writeAboutYou(text: string, expected: string) {
    if (Array.from(text).length > 1500) throw new Error('about-you.md 超过 1500 字了，先删掉过时的再写。');
    // All in-app writers finish here, with no yield between comparison and replacement.
    if (this.readAboutYou() !== expected) return false;
    replaceNote(join(this.notes.dir,'about-you.md'),text);
    return true;
  }

  diaryReplies() {
    // A damaged local comment file should not break the conversation.
    try { return this.diary.replyBatch(); }
    catch (error) { this.options.warn(error); return undefined; }
  }
  private progress() { return this.store.session(this.id).memoryProgress ?? {}; }
  private save(patch: Partial<Progress>) {
    const session = this.store.session(this.id);
    this.store.saveSession({ ...session, memoryProgress:{ ...session.memoryProgress, ...patch } });
  }
  get reviewing() { return this.review !== undefined; }
  get tidying() { return this.tidyJob !== undefined; }
  interruptTidy() {
    this.tidyCancelled = true;
    this.tidyHandle?.cancelMaintenance?.();
  }
  async close() {
    this.closing = true;
    this.interruptTidy();
    await this.reviewer?.abort().catch(() => {});
    await Promise.all([this.review,this.tidyJob]);
  }
  private async reviewNotes(runs: RunRecord[], ownTime: RunRecord[]) {
    const aboutYou = this.readAboutYou();
    const batch = this.diary.reviewBatch();
    const referenced = batch.pages.filter(page=>page.diary==='miku').map(page=>page.date);
    const latest = this.notes.recentJournal(referenced);
    const pages = this.notes.reviewContext(new Date(this.options.now()), aboutYou, latest);
    const entries = [...runs.flatMap(conversation), ...diaryMaterial(batch.pages,latest?.completeDays), ...ownTime.map(run => ({
      at: run.endedAt!, text: ownTimeMaterial(new Date(run.endedAt!), run.result ?? ''),
    }))].sort((a, b) => a.at.localeCompare(b.at));
    const material = [pages, ...entries.map(entry => entry.text)].filter(Boolean).join('\n\n');
    const handle = await this.options.openReview(this.notes.dir, aboutYou, diaryTools(batch));
    this.reviewer = handle;
    try {
      if (this.closing) return;
      await handle.run(material);
      if (this.closing) return;
      this.diary.recover();
      this.store.transaction(() => {
        this.save({ through:runs.at(-1)?.id ?? this.progress().through,
          ownTimeThrough: ownTime.at(-1)?.id ?? this.progress().ownTimeThrough });
        batch.finish();
      });
    } finally { this.reviewer = undefined; await handle.dispose(); }
  }
  private async tidy(last: RunRecord, context: string) {
    const handle = await this.options.open();
    if (this.tidyCancelled || this.closing || this.options.busy()) return;
    this.tidyHandle = handle;
    try {
      const done = await handle.tidy?.();
      if (!this.tidyCancelled) {
        if (done) this.save({ compactedThrough:last.id });
        else this.checkedContext = context;
      }
    } finally { this.tidyHandle = undefined; }
  }
  tick() {
    const now = this.options.now();
    if (this.closing || now < this.nextCheck) return;
    this.nextCheck = now + minute;
    if (this.options.modelRemoved?.()) return;
    const progress = this.progress();
    if (!this.review) {
      const runs = this.store.memoryRuns(this.id,progress.through);
      const ownTime = this.store.ownTimeRuns(progress.ownTimeThrough);
      if (ownTime.length >= 3 || runs.filter(r => r.source === 'user' && r.status === 'returned').length >= 10) {
        this.review = this.reviewNotes(runs, ownTime).catch(e => {
          if (!this.closing) this.options.warn(e);
        }).finally(() => { this.review = undefined; });
      }
    }
    if (this.review || this.options.busy()) return;
    const last = this.store.lastRun(this.id);
    const main = this.store.session(this.id);
    if (!last?.endedAt || !main.ref) return;
    const context = JSON.stringify([last.id,main.model]);
    const quietSince = Date.parse(last.endedAt);
    if (!this.tidyJob && now - quietSince >= hour && progress.compactedThrough !== last.id && this.checkedContext !== context) {
      this.tidyCancelled = false;
      this.tidyJob = this.tidy(last,context).catch(e => {
        if (!this.tidyCancelled && !this.closing) this.options.warn(e);
      }).finally(() => { this.tidyJob = undefined; this.options.tidyChanged(); });
      this.options.tidyChanged();
    }
  }
}
