import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { Pomodoro } from '../src/pomodoro.js';
import { temporary } from './helpers.js';

function fixture(start = new Date(2026, 11, 2, 10).getTime(), heartbeatGrace = Infinity) {
  const temp = temporary(), dir = temp.dir('focus');
  let at = start, owner = 'desktop', timer = new Pomodoro(dir, () => at, heartbeatGrace);
  const state = () => timer.snapshot();
  const command = (action: string, extra = {}) => timer.command({ action, owner, phaseId: state().phase?.id, ...extra });
  command('attach');
  return {
    dir, state, command,
    elapse(ms: number) { at += ms; },
    tick(ms: number) { at += ms; return command('tick'); },
    restart(newOwner = 'next-desktop') { timer.close(); owner = newOwner; timer = new Pomodoro(dir, () => at, heartbeatGrace); command('attach'); },
    close() { timer.close(); temp.cleanup(); },
  };
}

test('default length, final work with no rest, multiple rounds and long rest at the configured interval', () => {
  const f = fixture();
  try {
    assert.deepEqual(f.state().settings, { work: 25, rounds: 4, rest: 5,
      longEnabled: false, longEvery: 4, longRest: 15, sound: true, notifications: true });
    assert.ok(!('level' in f.state()) && !('xp' in f.state()));
    assert.equal(f.state().totalMinutes, 115);
    f.command('start', { settings: { work: 1, rounds: 1 } });
    assert.equal(f.tick(60_000).transitioned, true);
    assert.equal(f.state().phase, undefined);
    assert.equal(f.state().todayMs, 60_000);
    assert.equal(f.state().group, undefined);
    f.command('start', { settings: { rounds: 4, rest: 1, longEnabled: true, longEvery: 2, longRest: 2 } });
    assert.equal(f.state().totalMinutes, 8);
    assert.equal(f.state().group?.workedMs, 0);
    for (const [ms, kind, round] of [
      [60_000, 'rest', 1], [60_000, 'work', 2], [60_000, 'longRest', 2],
      [120_000, 'work', 3], [60_000, 'rest', 3], [60_000, 'work', 4],
    ] as const) {
      const result = f.tick(ms);
      assert.equal(result.transitioned, true);
      assert.equal(result.state.phase?.kind, kind);
      assert.equal(result.state.phase?.round, round);
      assert.equal(result.state.group?.workedMs, result.state.todayMs - 60_000);
    }
    assert.equal(f.tick(60_000).state.phase, undefined);
    assert.equal(f.state().todayMs, 300_000);
  } finally { f.close(); }
});

test('pause, resume, skip and end settle the same phase without crediting rest or replaying a stale command', () => {
  const f = fixture();
  try {
    f.command('start', { settings: { work: 1, rounds: 2, sound: false } });
    const phaseId = f.state().phase!.id;
    f.elapse(18_000);
    const paused = f.command('pause').state;
    assert.equal(paused.phase?.remainingMs, 42_000);
    assert.equal(paused.todayMs, 18_000);
    f.tick(100_000);
    assert.deepEqual(f.command('pause').state, paused);
    f.command('resume');
    f.elapse(18_000);
    f.command('skip');
    assert.equal(f.state().todayMs, 36_000);
    assert.equal(f.command('skip', { phaseId }).state.phase?.kind, 'rest');
    f.tick(20_000);
    f.command('skip');
    f.elapse(1_200);
    assert.equal(f.command('end').state.todayMs, 37_200);
    f.command('end');
    f.restart();
    assert.equal(f.state().todayMs, 37_200);
    assert.equal(f.state().settings.sound, false);
    const db = new DatabaseSync(join(f.dir, 'focus.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare('SELECT id, source, ms FROM focus ORDER BY ms').all();
      assert.deepEqual(rows.map(r => [r.source, r.ms]), [['pomodoro', 1_200], ['pomodoro', 36_000]]);
      assert.equal(new Set(rows.map(r => r.id)).size, 2);
    } finally { db.close(); }
  } finally { f.close(); }
});

test('focus time carries across groups and splits at midnight without XP', () => {
  const f = fixture(new Date(2026, 11, 2, 23, 59, 33).getTime());
  try {
    for (let i = 0; i < 2; i++) {
      f.command('start', { settings: { work: 60, rounds: 1 } });
      f.elapse(18_000); f.command('end');
      assert.equal(f.state().todayMs, i === 0 ? 18_000 : 9_000);
    }
    assert.equal(f.state().todayMs, 9_000);
    f.command('start', { settings: {} });
    f.elapse(3_564_000); f.command('end');
    assert.equal(f.state().todayMs, 3_573_000);
    assert.ok(!('level' in f.state()) && !('xp' in f.state()));
  } finally { f.close(); }
});

test('sleep, a lost heartbeat and a backend restart in the same window pause at confirmed time', () => {
  const f = fixture(undefined, 8_000);
  try {
    f.command('start', { settings: {} });
    f.tick(2_000);
    f.elapse(1_000); f.command('suspend');
    f.tick(180_000);
    assert.equal(f.state().todayMs, 3_000);
    assert.equal(f.state().phase?.paused, true);
    f.command('resume'); f.tick(2_000);
    f.command('attach');
    assert.equal(f.state().phase?.paused, false);
    const saved = f.tick(2_000).state;
    f.elapse(5_000); f.restart('desktop');
    assert.equal(f.state().phase?.paused, true);
    assert.equal(f.state().phase?.id, saved.phase?.id);
    assert.deepEqual(f.state().group, saved.group);
    assert.equal(f.state().group?.workedMs, 7_000);
    assert.equal(f.state().phase?.remainingMs, saved.phase?.remainingMs);
    f.command('resume'); f.tick(20_000);
    assert.equal(f.state().phase?.paused, true);
    assert.equal(f.state().todayMs, 7_000);
  } finally { f.close(); }
});

test('closing during work, pause or rest clears only the current group and settles confirmed work once', () => {
  for (const action of ['work', 'pause', 'skip']) {
    const f = fixture();
    try {
      const { settings } = f.command('start', { settings: { work: 12, rounds: 3, rest: 4, sound: false } }).state;
      f.elapse(2_000);
      if (action !== 'work') f.command(action);
      f.elapse(1_000);
      const { state, transitioned } = f.command('detach');
      assert.equal(transitioned, false);
      assert.equal(state.phase, undefined);
      assert.equal(state.group, undefined);
      assert.equal(state.todayMs, action === 'work' ? 3_000 : 2_000);
      f.elapse(30_000); f.restart();
      assert.deepEqual(f.state(), state);
      assert.deepEqual(f.state().settings, settings);
      const next = f.command('start', { settings: {} }).state;
      assert.equal(next.phase?.round, 1);
      assert.equal(next.phase?.remainingMs, 12 * 60_000);
      assert.equal(next.group?.workedMs, 0);
    } finally { f.close(); }
  }
});

test('a new desktop discards an interrupted group even after a backend restart', () => {
  for (const restart of [false, true]) {
    const f = fixture();
    try {
      f.command('start', { settings: {} });
      f.tick(3_000);
      f.elapse(1_000);
      if (restart) f.restart();
      else f.command('attach', { owner: 'replacement' });
      assert.equal(f.state().phase, undefined);
      assert.equal(f.state().group, undefined);
      assert.equal(f.state().todayMs, 3_000);
    } finally { f.close(); }
  }
});
