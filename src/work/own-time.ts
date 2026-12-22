import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { ownTimeInput, type ItemProject, type OwnTimeMood } from '../companion/index.js';
import type { ExecutionSession, HarnessEvent, ModelSelection } from '../harness/index.js';
import type { ActivityState, OwnTimeLevel, OwnTimeSettings, PomodoroState } from '../protocol.js';
import { localDay } from './presence.js';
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

function isStudioProject(name: string) { return name !== 'log' && name !== 'reading'; }

const fields = '植物、菌类、昆虫、海洋生物、鸟类、天气与云、天文、地质与矿物、河流与地图、桥梁、老建筑、城市交通、铁路、灯塔、字体与排版、纸与印刷、颜色与染料、纺织与编织、陶瓷、木工、钟表、锁与钥匙、早期计算机、密码与暗号、数学谜题、折纸、棋类与桌游、体育规则、魔术、电影剪辑、动画、漫画分镜、摄影、广播与电台、乐器制作、各地民歌、舞蹈记谱、某个国家的家常菜、发酵与酿造、甜点、香料、茶与咖啡、语言与方言、文字的起源、博物馆里的冷门藏品、古代发明、航海、太空探索、机器人、游戏史'.split('、');

function drawStartingPoint(studio: string, recentFiles: string[], random: () => number) {
  const value = random();
  const pick = (names: string[]) => names[Math.min(names.length - 1, Math.floor(random() * names.length))]!;
  if (value >= 0.85) {
    const folder = join(studio, 'reading');
    if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
      const notes = readdirSync(folder, { withFileTypes: true })
        .filter(e => e.isFile() && e.name.endsWith('.md') && !recentFiles.includes(join('reading', e.name)))
        .map(e => e.name).sort();
      if (notes.length) return { kind: 'reading', name: pick(notes) } as const;
    }
  } else if (value >= 0.70) return { kind: 'chat' } as const;
  else if (value >= 0.50) return { kind: 'date' } as const;
  return { kind: 'field', name: pick(fields) } as const;
}

function touchedProjects(files: string[]) {
  return new Set(files.flatMap(file => {
    const [name, ...rest] = file.split(sep);
    return name && rest.length && isStudioProject(name) ? [name] : [];
  }));
}

function works(studio: string) {
  return readdirSync(studio, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && isStudioProject(entry.name))
    .map(({ name }) => ({ name, modified: newest(join(studio, name)) }))
    .sort((a, b) => b.modified - a.modified || a.name.localeCompare(b.name));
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

const thresholds = { normal: [[1, 2], [3, 4], [14, 16]], low: [[3, 4], [10, 12]] } as const;
const focusMinutes = 5;
interface Saved { level: OwnTimeLevel; day: number; draws: number[]; latest?: string; errors?: string[] }
export class OwnTime {
  readonly studio: string;
  activity: ActivityState;
  private saved: Saved;
  private starts: number[];
  private lastEnd: number;
  private job?: Promise<void>;
  private handle?: ExecutionSession;
  private closing = false;

  constructor(dir: string, private store: WorkStore, private options: {
    now(): number; random(): number;
    open(session: SessionRecord, onEvent: (event: HarnessEvent) => void): Promise<ExecutionSession>;
    activity(value: ActivityState): void;
    finished(id: string, at: Date, summary: string, projects: Pick<ItemProject, 'name' | 'created'>[]): void;
    errorText(error: unknown): string;
    warn(error: string): void;
    storageError(error: unknown): void;
  }) {
    this.studio = resolve(dir, 'companion-workspace', 'studio');
    const saved = store.life<Saved>('own-time');
    const recent = store.recentOwnTimeStarts();
    this.starts = recent.map(run => run.start);
    this.lastEnd = recent[0] ? recent[0].end || recent[0].start : -Infinity;
    const day = localDay(options.now());
    this.saved = {
      day, draws: saved?.day === day ? saved.draws : this.draws(),
      level: saved?.level === 'low' || saved?.level === 'off' ? saved.level : 'normal',
      latest: typeof saved?.latest === 'string' ? saved.latest : undefined,
      errors: Array.isArray(saved?.errors) ? saved.errors.filter(error => typeof error === 'string') : undefined,
    };
    this.activity = { running: false, latest: this.saved.latest };
    this.save();
  }

  settings(): OwnTimeSettings {
    return { level: this.saved.level, dailyLimits: { normal: thresholds.normal.length, low: thresholds.low.length }, focusMinutes };
  }
  setLevel(level: unknown) {
    if (level !== 'off' && level !== 'low' && level !== 'normal') throw new Error('无效的自主活动档位');
    this.saved.level = level;
    this.save();
    return this.settings();
  }

  get running() { return !!this.job; }
  private save() { this.store.saveLife('own-time', this.saved); }
  private draws() { return thresholds.normal.map(() => this.options.random()); }

  ready(now: number, togetherMs: number, group?: PomodoroState['group']) {
    const level = this.saved.level;
    if (this.running || level === 'off' || now - this.lastEnd < 60 * minute) return false;
    const day = localDay(now);
    if (day !== this.saved.day) {
      this.saved.day = day;
      this.saved.draws = this.draws();
      this.save();
    }
    const count = this.starts.filter(at => at >= day).length;
    const range = thresholds[level][count];
    if (!range) return false;
    // A run in progress at focus start also counts for this entire set.
    if (group) return group.workedMs >= focusMinutes * minute && this.lastEnd < group.startedAt;
    const [lo, hi] = range;
    return togetherMs >= (lo + (hi - lo) * this.saved.draws[count]!) * 60 * minute;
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
    const session: SessionRecord = { id: randomUUID(), role: 'worker', ownTime: true, title: '自主活动',
      cwd: this.studio, model, thinking, createdAt: at };
    const run: RunRecord = { id: randomUUID(), sessionId: session.id, source: 'review', input: '', status: 'running', startedAt: at, directives: [] };
    this.store.transaction(() => { this.store.saveSession(session); this.store.saveRun(run); });
    this.starts = [Date.parse(at), ...this.starts.slice(0, 2)];
    this.options.activity(this.activity);
    const written = new Set<string>();
    const paths = new Map<string, string>();
    let warning: string | undefined;
    let before: ReturnType<typeof works> = [];
    const onEvent = (event: HarnessEvent) => {
      if (this.closing) return;
      if (event.type === 'tool-start') {
        const path = fileTools.has(event.name) && event.detail ? resolve(this.studio, event.detail) : undefined;
        if (path && event.name !== 'read') paths.set(event.callId ?? event.name, path);
        const detail = path ? relative(this.studio, path).split(sep).join('/')
          : event.name === 'web_search' || event.name === 'fetch_content' ? event.detail : undefined;
        const progress = event.progress ?? this.activity.progress;
        this.activity = { ...this.activity, progress, step: { tool: event.name, detail } };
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
      before = works(this.studio);
      const recent = this.store.ownTimeRuns(undefined, 3);
      const lastFiles = recent.slice(-2).map(r => (r.files ?? []).filter(isAbsolute).map(file => relative(this.studio, file))
        .filter(file => !isAbsolute(file) && !file.startsWith('..' + sep)));
      const [previous, latest] = lastFiles.map(touchedProjects);
      const rotatingProjects = previous && latest ? [...latest].filter(name => previous.has(name)) : [];
      const mood = drawMood(before.length > 0 && !rotatingProjects.length, this.options.random());
      const startingPoint = mood === 'polish' ? undefined : drawStartingPoint(this.studio, lastFiles.flat(), () => this.options.random());
      const summaries = recent.map(r => ({
        at: new Date(r.endedAt!), text: mood === 'polish' ? r.result ?? '' : firstSentence(r.result ?? ''),
      }));
      run.input = ownTimeInput({ environment, mood, startingPoint, rotatingProjects, summaries,
        works: before.map(({ name, modified }) => ({ name, modified: new Date(modified) })) });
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
      this.lastEnd = ended.getTime();
      let projects: Pick<ItemProject, 'name' | 'created'>[] = [];
      if (run.status === 'returned') {
        try {
          const previous = new Map(before.map(({ name, modified }) => [name, modified]));
          projects = works(this.studio).filter(({ name, modified }) => previous.get(name) !== modified)
            .map(({ name }) => ({ name, created: !previous.has(name) }));
          run.files = [...new Set([logSummary(this.studio, ended, run.result ?? ''), ...written])];
          this.saved.latest = firstSentence(run.result ?? '');
          delete this.saved.errors;
        } catch (error) { run.status = 'failed'; run.error = this.options.errorText(error); }
      }
      if (run.status === 'failed' && !this.saved.errors?.includes(run.error!)) {
        (this.saved.errors ??= []).push(run.error!);
        warning = '自主活动未能完成：' + run.error;
      }
      this.store.transaction(() => {
        this.store.saveRun(run);
        if (run.status === 'returned') this.options.finished(run.id, ended, run.result ?? '', projects);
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
