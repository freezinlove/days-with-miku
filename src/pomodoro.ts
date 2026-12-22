import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { forEachLocalDay, localDay } from './local-date.js';
import type { PomodoroPhase, PomodoroSettings, PomodoroState } from './protocol.js';

const defaults: PomodoroSettings = {
  work: 25, rounds: 4, rest: 5, longEnabled: false, longEvery: 4, longRest: 15, sound: true, notifications: true,
};
const minute = 60_000;
const actions = ['attach', 'detach', 'tick', 'start', 'settings', 'pause', 'resume', 'skip', 'end', 'suspend'] as const;
type Action = typeof actions[number];
export type PomodoroNode =
  | { kind: 'start' }
  | { kind: 'work' }
  | { kind: 'rest'; workMs: number; skippedAfterMs?: number }
  | { kind: 'end'; reason: 'end' | 'skip' | 'elapsed'; workedMs?: number; rounds: number; plannedMs: number };
export interface PomodoroTransition {
  before?: PomodoroPhase;
  state: PomodoroState;
  action: Action;
  node?: PomodoroNode;
}
type Phase = PomodoroPhase & { checkpoint?: number; manualPause?: boolean };
interface Saved { settings: PomodoroSettings; phase?: Phase; group?: PomodoroState['group']; owner?: string }

function settings(input: unknown, previous: PomodoroSettings, running: boolean): PomodoroSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('请选择番茄钟参数');
  const update = input as Partial<PomodoroSettings>;
  const number = (key: 'work' | 'rounds' | 'rest' | 'longEvery' | 'longRest', max: number) => {
    const value = update[key] ?? previous[key];
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw Error('请填写范围内的整数时长和轮数');
    return value;
  };
  const flag = (key: 'longEnabled' | 'sound' | 'notifications') => {
    const value = update[key] ?? previous[key];
    if (typeof value !== 'boolean') throw Error('无效的番茄钟选项');
    return value;
  };
  const reminders = { sound: flag('sound'), notifications: flag('notifications') };
  if (running) return { ...previous, ...reminders };
  return { work: number('work', 99), rounds: number('rounds', 24), rest: number('rest', 99),
    longEnabled: flag('longEnabled'), longEvery: number('longEvery', 24), longRest: number('longRest', 99), ...reminders };
}

function phase(kind: Phase['kind'], round: number, at: number, options: PomodoroSettings): Phase {
  const durationMs = options[kind] * minute;
  return { id: randomUUID(), kind, round, durationMs, remainingMs: durationMs, checkpoint: at, paused: false };
}

function next(current: Phase, at: number, options: PomodoroSettings) {
  if (current.kind !== 'work') return phase('work', current.round + 1, at, options);
  const kind = breakAfter(current.round, options);
  if (kind) return phase(kind, current.round, at, options);
}

function breakAfter(round: number, options: PomodoroSettings) {
  if (round >= options.rounds) return;
  return options.longEnabled && round % options.longEvery === 0 ? 'longRest' : 'rest';
}

function totalMinutes(options: PomodoroSettings) {
  let total = options.work * options.rounds;
  for (let round = 1; round < options.rounds; round++) total += options[breakAfter(round, options)!];
  return total;
}

function pause(current?: Phase) {
  if (current) { current.paused = true; delete current.checkpoint; }
}

// Each work phase owns its records. Accrual and the checkpoint commit together.
// The desktop ID survives backend restarts, but changes when the app is reopened.
export class Pomodoro {
  private readonly db: DatabaseSync;
  private saved: Saved;
  private owner?: string;

  constructor(dir: string, private readonly now = Date.now, private readonly heartbeatGrace = 8_000,
    private readonly changed?: (change: PomodoroTransition) => void) {
    this.db = new DatabaseSync(join(dir, 'focus.sqlite'));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pomodoro (id INTEGER PRIMARY KEY CHECK (id = 1), state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS focus (id TEXT PRIMARY KEY, source TEXT NOT NULL, day TEXT NOT NULL, ms INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS focus_by_day ON focus(day);
      CREATE TABLE IF NOT EXISTS focus_coverage (id INTEGER PRIMARY KEY CHECK (id = 1), day TEXT NOT NULL);
    `);
    this.db.prepare('INSERT OR IGNORE INTO focus_coverage VALUES (1, ?)').run(localDay(this.now()));
    const row = this.db.prepare('SELECT state FROM pomodoro WHERE id = 1').get();
    this.saved = row ? JSON.parse(String(row.state)) as Saved : { settings: { ...defaults } };
    if (this.saved.phase?.checkpoint !== undefined) {
      pause(this.saved.phase);
      this.write(this.saved);
    }
  }

  private write(saved: Saved) {
    this.db.prepare('INSERT INTO pomodoro VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET state = excluded.state').run(JSON.stringify(saved));
  }

  private record(id: string, start: number, end: number) {
    const put = this.db.prepare("INSERT INTO focus VALUES (?, 'pomodoro', ?, ?) ON CONFLICT(id) DO UPDATE SET ms = focus.ms + excluded.ms");
    forEachLocalDay(start, end, (day, ms) => put.run(id + ':' + day, day, ms));
  }

  private advance(saved: Saved, at: number) {
    let transitioned = false;
    while (saved.phase?.checkpoint !== undefined) {
      const current = saved.phase, start = current.checkpoint!;
      const elapsed = Math.min(at - start, current.remainingMs);
      if (elapsed <= 0) break;
      if (current.kind === 'work') {
        this.record(current.id, start, start + elapsed);
        if (saved.group) saved.group.workedMs += elapsed;
      }
      current.remainingMs -= elapsed;
      current.checkpoint = start + elapsed;
      if (current.remainingMs > 0) break;
      saved.phase = next(current, current.checkpoint, saved.settings);
      transitioned = true;
    }
    return transitioned;
  }

  snapshot(at = this.now()): PomodoroState {
    const today = localDay(at), todayMs = this.focusByDay(today, today)[0]?.ms ?? 0;
    const current = this.saved.phase;
    const phase = current && { id: current.id, kind: current.kind, round: current.round, durationMs: current.durationMs,
      remainingMs: current.remainingMs, paused: current.checkpoint === undefined || at - current.checkpoint > this.heartbeatGrace };
    return { settings: this.saved.settings, phase, totalMinutes: totalMinutes(this.saved.settings),
      today, todayMs, group: current && this.saved.group };
  }

  focusByDay(from: string, through: string) {
    return this.db.prepare('SELECT day, SUM(ms) AS ms FROM focus WHERE day BETWEEN ? AND ? GROUP BY day').all(from, through)
      .map(row => ({ day: String(row.day), ms: Number(row.ms) }));
  }

  focusSince() {
    const { day } = this.db.prepare('SELECT min(day) AS day FROM (SELECT min(day) AS day FROM focus UNION ALL SELECT day FROM focus_coverage)').get()!;
    return String(day);
  }

  command(input: Record<string, unknown>): { attached: boolean; owned?: boolean; state: PomodoroState; transitioned?: boolean; completed?: boolean; cause?: Action } {
    const action = input.action as Action, owner = input.owner;
    if (!actions.includes(action) || typeof owner !== 'string' || !owner) throw Error('无效的番茄钟操作');
    const now = this.now();
    if (action !== 'attach' && owner !== this.owner) return { attached: false, owned: !!this.owner, state: this.snapshot(now) };
    const at = typeof input.at === 'number' && Number.isSafeInteger(input.at) && input.at > 0 ? Math.min(input.at, now) : now;
    const before = this.snapshot(now).phase;
    const initial = this.saved.phase;
    const expected = ['pause', 'resume', 'skip', 'end'].includes(action);
    if ((expected && input.phaseId !== initial?.id) || action === 'tick' && initial?.checkpoint === undefined) {
      return { attached: true, state: this.snapshot(now) };
    }

    const saved = structuredClone(this.saved);
    const newDesktop = action === 'attach' && owner !== saved.owner;
    const reset = newDesktop || action === 'detach';
    let transitioned = false;
    let node: PomodoroNode | undefined;
    let cause: Action | undefined;
    this.db.exec('BEGIN');
    try {
      const from = saved.phase?.checkpoint;
      // Settle the closing window's last tick, never the gap after a crash.
      if (newDesktop) saved.phase = undefined;
      else if (from !== undefined && (at < from || at - from > this.heartbeatGrace)) pause(saved.phase);
      else transitioned = this.advance(saved, at);

      // Settle the clock before attributing a transition to a button press.
      if (transitioned && !reset && action !== 'suspend') cause = 'tick';
      const current = saved.phase;
      if (action === 'settings' || action === 'start' && !current) saved.settings = settings(input.settings, saved.settings, !!current);
      if (action === 'start' && !current) {
        cause = 'start';
        saved.owner = owner;
        saved.phase = phase('work', 1, at, saved.settings);
        saved.group = { startedAt: at, workedMs: 0 };
      }
      if (action === 'suspend') pause(current);
      if (action === 'detach') saved.phase = undefined;
      if (current && expected && current.id === input.phaseId) {
        if (action === 'pause' && !current.paused) {
          pause(current); current.manualPause = true; cause = 'pause';
        }
        if (action === 'resume' && current.paused) {
          if (current.manualPause) cause = 'resume';
          delete current.manualPause; current.paused = false; current.checkpoint = at;
        }
        if (action === 'end') { saved.phase = undefined; cause = 'end'; }
        if (action === 'skip') {
          cause = 'skip';
          saved.phase = next(current, at, saved.settings);
          if (current.paused) pause(saved.phase);
          transitioned = true;
        }
      }
      const after = saved.phase;
      if (!reset && initial?.id !== after?.id) {
        // Capture settled time before clearing the group. A command at the deadline
        // cannot skip or stop a phase that advance() already finished.
        const { work, rounds } = this.saved.settings;
        if (!after) {
          const reason = current && (action === 'end' || action === 'skip') ? action : 'elapsed';
          node = { kind: 'end', reason, workedMs: saved.group?.workedMs, rounds, plannedMs: work * rounds * minute };
        } else if (after.kind !== 'work') {
          node = { kind: 'rest', workMs: work * minute, skippedAfterMs: current?.kind === 'work' ? current.durationMs - current.remainingMs : undefined };
        } else node = { kind: !initial || after.round === 1 ? 'start' : 'work' };
      }
      if (!after) { delete saved.group; delete saved.owner; }
      this.write(saved);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.saved = saved;
    this.owner = action === 'detach' ? undefined : owner;
    const state = this.snapshot(now);
    this.changed?.({ before, state, action, node });
    return { attached: true, state, cause, transitioned: !reset && transitioned,
      ...(node?.kind === 'end' && { completed: node.reason === 'elapsed' && node.workedMs === node.plannedMs }) };
  }

  close() { this.db.close(); }
}
