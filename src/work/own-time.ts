import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { ownTimeInput, type OwnTimeMood } from '../companion/index.js';
import type { ExecutionSession, HarnessEvent, ModelSelection } from '../harness/index.js';
import type { ActivityState, OwnTimeLevel, OwnTimeSettings } from '../protocol.js';
import type { WorkStore } from './store.js';
import type { RunRecord, SessionRecord } from './types.js';

const minute = 60_000;
const pad = (n: number) => String(n).padStart(2, '0');
const fileTools = new Set(['read', 'write', 'edit']);

export function drawMood(hasWorks: boolean, value: number): OwnTimeMood {
  return hasWorks ? value < 0.60 ? 'surf' : value < 0.85 ? 'polish' : 'new' : value < 0.50 ? 'surf' : 'new';
}

function newest(path: string): number {
  let time = statSync(path).mtimeMs;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) time = Math.max(time, newest(file));
    else if (entry.isFile()) time = Math.max(time, statSync(file).mtimeMs);
  }
  return time;
}

function works(studio: string) {
  return readdirSync(studio, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !['log', 'reading'].includes(entry.name))
    .map(({ name }) => ({ name, modified: new Date(newest(join(studio, name))) }))
    .sort((a, b) => +b.modified - +a.modified || a.name.localeCompare(b.name));
}

function logSummary(studio: string, at: Date, summary: string) {
  const folder = join(studio, 'log');
  mkdirSync(folder, { recursive: true });
  if (relative(realpathSync(studio), realpathSync(folder)) !== 'log') throw new Error('studio/log/ 不是独立的日志目录');
  const base = [at.getFullYear(), pad(at.getMonth() + 1), pad(at.getDate())].join('-') +
    '-' + pad(at.getHours()) + pad(at.getMinutes());
  for (let i = 1; ; i++) {
    const path = join(folder, base + (i === 1 ? '' : '-' + i) + '.md');
    try { writeFileSync(path, summary, { flag: 'wx' }); return path; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
}

function firstSentence(summary: string) {
  const line = summary.trim().split(/\r?\n/, 1)[0]!;
  const match = /[。！？!?]|[.](?=\s|$)/.exec(line);
  return Array.from(match ? line.slice(0, match.index + 1) : line).slice(0, 80).join('');
}

interface Saved { level: OwnTimeLevel; next?: number; latest?: string; errors?: string[] }
export class OwnTime {
  readonly studio: string;
  activity: ActivityState;
  private saved: Saved;
  private job?: Promise<void>;
  private handle?: ExecutionSession;
  private closing = false;

  constructor(dir: string, private store: WorkStore, private options: {
    now(): number; random(): number;
    open(session: SessionRecord, onEvent: (event: HarnessEvent) => void): Promise<ExecutionSession>;
    activity(value: ActivityState): void;
    finished(id: string, at: Date, summary: string, links: string[]): void;
    errorText(error: unknown): string;
    warn(error: string): void;
    storageError(error: unknown): void;
  }, interrupted: boolean) {
    this.studio = resolve(dir, 'companion-workspace', 'studio');
    const saved = store.life<Saved>('own-time');
    this.saved = {
      level: saved?.level === 'low' || saved?.level === 'off' ? saved.level : 'normal',
      next: Number.isFinite(saved?.next) ? saved?.next : undefined,
      latest: typeof saved?.latest === 'string' ? saved.latest : undefined,
      errors: Array.isArray(saved?.errors) ? saved.errors.filter(error => typeof error === 'string') : undefined,
    };
    this.activity = { running: false, latest: this.saved.latest };
    if (interrupted) { this.setCooldown(); this.save(); }
  }

  settings(): OwnTimeSettings { return { level: this.saved.level }; }
  setLevel(level: unknown) {
    if (level !== 'off' && level !== 'low' && level !== 'normal') throw new Error('无效的自己的时间档位');
    this.saved.level = level;
    this.save();
    return this.settings();
  }

  get running() { return !!this.job; }
  cooldownPassed(now: number) { return now >= (this.saved.next ?? -Infinity); }
  ready(now: number, ignoreCooldown: boolean) {
    return !this.running && this.saved.level !== 'off' && (ignoreCooldown || this.cooldownPassed(now));
  }

  private save() { this.store.saveLife('own-time', this.saved); }
  private setCooldown() {
    const [min, max] = this.saved.level === 'low' ? [120, 240] : [45, 90];
    this.saved.next = this.options.now() + (min + (max - min) * this.options.random()) * minute;
  }

  start(model: ModelSelection, thinking: string | undefined, environment: string) {
    this.job = Promise.resolve().then(() => this.run(model, thinking, environment))
      .catch(error => {
        this.activity = { running: false, latest: this.saved.latest };
        this.options.storageError(error);
      }).finally(() => { this.job = undefined; });
    this.activity = { running: true, latest: this.saved.latest };
  }

  private async run(model: ModelSelection, thinking: string | undefined, environment: string) {
    const at = new Date(this.options.now()).toISOString();
    const session: SessionRecord = { id: randomUUID(), role: 'worker', ownTime: true, title: '她自己的时间',
      cwd: this.studio, model, thinking, createdAt: at };
    const run: RunRecord = { id: randomUUID(), sessionId: session.id, source: 'review', input: '', status: 'running', startedAt: at, directives: [] };
    this.store.transaction(() => { this.store.saveSession(session); this.store.saveRun(run); });
    this.options.activity(this.activity);
    const written = new Set<string>();
    const paths = new Map<string, string>();
    let warning: string | undefined;
    const onEvent = (event: HarnessEvent) => {
      if (this.closing) return;
      if (event.type === 'tool-start') {
        const path = fileTools.has(event.name) && event.detail ? resolve(this.studio, event.detail) : undefined;
        if (path && event.name !== 'read') paths.set(event.callId ?? event.name, path);
        const detail = path ? relative(this.studio, path).split(sep).join('/')
          : event.name === 'web_search' || event.name === 'fetch_content' ? event.detail : undefined;
        this.activity = { ...this.activity, step: { tool: event.name, detail } };
        this.options.activity(this.activity);
      } else if (event.type === 'tool-end') {
        const id = event.callId ?? event.name;
        const path = paths.get(id);
        paths.delete(id);
        if (path && !event.isError) written.add(path);
      }
    };
    try {
      if (this.closing) return;
      mkdirSync(this.studio, { recursive: true });
      const folders = works(this.studio);
      const summaries = this.store.ownTimeRuns(undefined, 3).map(r => ({ at: new Date(r.endedAt!), text: r.result ?? '' }));
      run.input = ownTimeInput({ environment, mood: drawMood(folders.length > 0, this.options.random()), summaries, works: folders });
      this.store.saveRun(run);
      this.handle = await this.options.open(session, onEvent);
      this.store.saveSession({ ...session, ref: this.handle.ref });
      if (!this.closing) run.result = (await this.handle.run(run.input)).text;
    } catch (error) { run.error = this.options.errorText(error); }
    finally {
      try { await this.handle?.dispose(); } catch { /* the execution result is already known */ }
      this.handle = undefined;
      const ended = new Date(this.options.now());
      run.endedAt = ended.toISOString();
      run.status = this.closing ? 'interrupted' : run.error !== undefined ? 'failed' : 'returned';
      this.setCooldown();
      let links: string[] | undefined;
      if (run.status === 'returned') {
        try {
          links = [...new Set([logSummary(this.studio, ended, run.result ?? ''), ...written])];
          run.files = links;
          this.saved.latest = firstSentence(run.result ?? '');
          delete this.saved.errors;
        } catch (error) { run.status = 'failed'; run.error = this.options.errorText(error); }
      }
      if (run.status === 'failed' && !this.saved.errors?.includes(run.error!)) {
        (this.saved.errors ??= []).push(run.error!);
        warning = '她自己的时间没能进行：' + run.error;
      }
      this.store.transaction(() => {
        this.store.saveRun(run);
        if (links) this.options.finished(run.id, ended, run.result ?? '', links);
        this.save();
      });
      this.activity = { running: false, latest: this.saved.latest };
      if (!this.closing) {
        if (warning) this.options.warn(warning);
        this.options.activity(this.activity);
      }
    }
  }

  async close() {
    this.closing = true;
    await this.handle?.abort().catch(() => {});
    await this.job;
  }
}
