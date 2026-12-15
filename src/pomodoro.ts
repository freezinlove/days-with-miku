import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PomodoroPhase, PomodoroSettings, PomodoroState } from './protocol.js';

const defaults: PomodoroSettings = {
  work: 25, rounds: 4, rest: 5, longEnabled: false, longEvery: 4, longRest: 15, sound: true, notifications: true,
};
const minute = 60_000;
const actions = ['attach', 'detach', 'tick', 'start', 'settings', 'pause', 'resume', 'skip', 'end', 'suspend'] as const;
type Action = typeof actions[number];
export type PomodoroNode = 'start' | 'rest' | 'work' | 'end';
export interface PomodoroTransition {
  before?: PomodoroPhase;
  state: PomodoroState;
  action: Action;
  node?: PomodoroNode;
}
type Phase = PomodoroPhase & { checkpoint?: number };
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

function day(at: number) {
  const date = new Date(at);
  const key = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(v => String(v).padStart(2, '0')).join('-');
  return { key, midnight: date.setHours(24, 0, 0, 0) };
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
    `);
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
    while (start < end) {
      const { key, midnight } = day(start), stop = Math.min(midnight, end);
      put.run(id + ':' + key, key, stop - start);
      start = stop;
    }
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
    const { today } = this.db.prepare('SELECT SUM(ms) AS today FROM focus WHERE day = ?').get(day(at).key)!;
    const current = this.saved.phase;
    const phase = current && { id: current.id, kind: current.kind, round: current.round, durationMs: current.durationMs,
      remainingMs: current.remainingMs, paused: current.checkpoint === undefined || at - current.checkpoint > this.heartbeatGrace };
    return { settings: this.saved.settings, phase, totalMinutes: totalMinutes(this.saved.settings),
      todayMs: Number(today), group: current && this.saved.group };
  }

  command(input: Record<string, unknown>) {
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
    this.db.exec('BEGIN');
    try {
      const from = saved.phase?.checkpoint;
      // Settle the closing window's last tick, never the gap after a crash.
      if (newDesktop) saved.phase = undefined;
      else if (from !== undefined && (at < from || at - from > this.heartbeatGrace)) pause(saved.phase);
      else transitioned = this.advance(saved, at);

      const current = saved.phase;
      if (action === 'settings' || action === 'start' && !current) saved.settings = settings(input.settings, saved.settings, !!current);
      if (action === 'start' && !current) {
        saved.owner = owner;
        saved.phase = phase('work', 1, at, saved.settings);
        saved.group = { startedAt: at, workedMs: 0 };
      }
      if (action === 'suspend') pause(current);
      if (action === 'detach') saved.phase = undefined;
      if (current && expected && current.id === input.phaseId) {
        if (action === 'pause') pause(current);
        if (action === 'resume' && current.paused) { current.paused = false; current.checkpoint = at; }
        if (action === 'end') saved.phase = undefined;
        if (action === 'skip') {
          saved.phase = next(current, at, saved.settings);
          if (current.paused) pause(saved.phase);
          transitioned = true;
        }
      }
      if (!saved.phase) { delete saved.group; delete saved.owner; }
      this.write(saved);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    this.saved = saved;
    this.owner = action === 'detach' ? undefined : owner;
    const state = this.snapshot(now);
    const after = state.phase;
    let node: PomodoroNode | undefined;
    if (!reset && initial?.id !== after?.id) {
      node = !after ? 'end' : after.kind !== 'work' ? 'rest' : !initial || after.round === 1 ? 'start' : 'work';
    }
    this.changed?.({ before, state, action, node });
    return { attached: true, state, transitioned: !reset && transitioned };
  }

  close() { this.db.close(); }
}
