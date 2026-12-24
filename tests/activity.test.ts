import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Activity } from '../src/activity.js';
import { Pomodoro } from '../src/pomodoro.js';
import { loadConfig } from '../src/config.js';
import { request } from '../src/client.js';
import { startServer } from '../src/server.js';
import { Presence } from '../src/work/presence.js';
import { WorkStore } from '../src/work/store.js';
import type { ActivityYear, DiaryPage } from '../src/protocol.js';
import { backfillUsage } from '../src/harness/usage.js';
import { atMidnight, activityDuration, activityLayout, activityWeeks, focusDuration, halfYear, monthOffset } from '../web/ui/activity.js';
import { ControlledFactory, temporary } from './helpers.js';

const minute = 60_000;
test('the calendar fits whole physical squares with one pitch for every row and column', () => {
  for (const width of [318, 351.25, 433, 500, 900, 1471]) {
    for (const columns of [22, 26, 27, 28, 52, 53, 54]) for (const ratio of [1, 1.25, 1.5, 1.75, 2]) {
      const grid = activityLayout(width, columns, ratio);
      assert(grid.width <= width, 'the last column must fit');
      const pitch = grid.step * ratio;
      const side = grid.side * ratio;
      assert(Math.abs(side - Math.round(side)) < 1e-6);
      assert(Math.abs(pitch - Math.round(pitch)) < 1e-6);
      assert(pitch > side && side > 0);
      assert(Math.abs(grid.width - (columns - 1) * grid.step - grid.side) < 1e-6);
    }
  }
});
const emptyDiary = (date: string, diary: DiaryPage['diary'] = 'user'): DiaryPage => ({ date, diary, text: '', comments: [] });

test('the activity API splits room and pet time at midnight and keeps its lifetime total through restarts', async () => {
  const tmp = temporary(), dir = tmp.dir('state');
  let now = +new Date(2026, 11, 31, 23, 50);
  const open = () => startServer(loadConfig(dir), new ControlledFactory(), () => now);
  const year = (n: number) => request<ActivityYear>(dir, '/activity?year=' + n);
  let service = await open();
  try {
    const { work } = service;
    work.reportPresence('here');
    now += 5 * minute;
    work.reportPresence('pet');
    now += minute;
    work.reportPresence('pet');
    now += 4 * minute + 12_345;
    assert.equal((await year(2026)).days['2026-12-31']?.togetherMs, 10 * minute);
    const live = await year(2027);
    assert.equal(live.days['2027-01-01']?.togetherMs, 12_345);
    assert.equal(live.togetherTotalMs, 10 * minute + 12_345);
    assert.deepEqual(await year(2027), live, 'reading a live interval never charges it twice');
    work.backgroundTick();
    now += 3 * minute;
    work.reportPresence('away');
    await service.close();
    now += 24 * 60 * minute;
    service = await open();
    const later = await year(2027);
    assert.equal(later.togetherSince, '2026-12-31');
    assert.equal(later.togetherTotalMs, 13 * minute + 12_345);
    assert.equal(activityWeeks(later, 'together', 'total').total, 3 * minute + 12_345);
    const before = activityWeeks(await year(2026), 'together', 'day');
    assert.equal(before.total, 10 * minute);
    assert.equal(before.weeks[0]?.days.find(Boolean)?.value, undefined);
    assert.equal(activityWeeks(later, 'together', 'week').weeks[0]?.value, 3 * minute + 12_345);
  } finally { await service.close(); tmp.cleanup(); }
});

test('companion coverage starts at zero and keeps its first day after an idle restart', () => {
  const db = new WorkStore(':memory:');
  try {
    const start = +new Date(2026, 11, 31, 22);
    new Presence(db, start);
    const reopened = new Presence(db, start + 3 * 60 * minute);
    const history = reopened.history('2026-12-31', '2027-01-01', start + 3 * 60 * minute);
    assert.equal(history.since, '2026-12-31');
    assert.equal(history.totalMs, 0);
  } finally { db.close(); }
});

const noCompanion = { companionTime: (from: string) => ({ since: from, totalMs: 0, days: {} }) };

test('focus coverage and diary share settled time across a Sunday midnight, including after restart', () => {
  const tmp = temporary(), dir = tmp.dir('state');
  let at = +new Date(2026, 11, 13, 23, 50);
  let timer = new Pomodoro(dir, () => at, Infinity), activity = new Activity(dir, timer, noCompanion, () => at);
  const send = (action: string) => timer.command({ owner: 'desktop', action, phaseId: timer.snapshot().phase?.id, settings: { work: 45 } });
  try {
    send('attach'); send('start');
    at += 5 * minute; send('tick');
    assert.equal(activity.diary(emptyDiary('2026-12-13')).focusMs, undefined);
    at += 20 * minute; send('end');
    const year = activity.year(2026);
    assert.equal(year.days[year.today]?.focusMs, timer.snapshot().todayMs);
    assert.deepEqual(year.days, { '2026-12-13': { focusMs: 10 * minute }, '2026-12-14': { focusMs: 15 * minute } });
    const { weeks, total } = activityWeeks(year, 'focus', 'week');
    assert.deepEqual(weeks.filter(w => w.value > 0).map(w => w.value), [10 * minute, 15 * minute]);
    assert.equal(total, 25 * minute);
    assert.equal(activity.diary(emptyDiary('2026-12-13')).focusMs, 10 * minute);
    assert.equal(activity.diary(emptyDiary('2026-12-13', 'miku')).focusMs, undefined);
    assert.equal(activity.diary(emptyDiary('2026-12-12')).focusMs, undefined);
    activity.close(); timer.close();
    at += 2 * 24 * 60 * minute;
    timer = new Pomodoro(dir, () => at); activity = new Activity(dir, timer, noCompanion, () => at);
    assert.equal(activity.diary(emptyDiary('2026-12-14')).focusMs, 15 * minute);
    assert.equal(activity.diary(emptyDiary('2026-12-15')).focusMs, 0);
  } finally { activity.close(); timer.close(); tmp.cleanup(); }
});

test('model usage is idempotent across replay and restart, with missing usage distinct from zero', () => {
  const tmp = temporary(), dir = tmp.dir('state'), at = +new Date(2026, 11, 15, 23, 59);
  const timer = new Pomodoro(dir, () => at), second = { id: 'second', tokens: 80, completedAt: at };
  let activity = new Activity(dir, timer, noCompanion, () => at);
  try {
    activity.record({ id: 'first', tokens: 120, completedAt: at });
    activity.record(second);
    activity.record(second);
    assert.deepEqual(activity.year(2026).days['2026-12-15'], { tokens: 200 });
    activity.close();
    activity = new Activity(dir, timer, noCompanion, () => at + minute);
    activity.record(second);
    activity.record({ id: 'unreported', completedAt: at + minute });
    const year = activity.year(2026);
    assert.equal(year.tokenSince, '2026-12-15');
    assert.deepEqual(year.days, { '2026-12-15': { tokens: 200 }, '2026-12-16': { incomplete: true } });
    const plot = activityWeeks(year, 'token', 'day');
    assert.equal(plot.total, 200);
    assert.equal(plot.partial, true);
    assert.equal(plot.hasCoverage, true);
    const unknown = activityWeeks({ ...year, tokenSince: year.today, days: { [year.today]: { incomplete: true } } }, 'token', 'total');
    assert.equal(unknown.hasCoverage, false);
    assert.equal(unknown.weeks.find(w => w.current)?.value, undefined);
  } finally { activity.close(); timer.close(); tmp.cleanup(); }
});

test('historical backfill uses the persisted completion date and skips copies and post-upgrade responses', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), sessions = tmp.dir('state/sessions');
  const folder = tmp.dir('state/sessions/original'), fork = tmp.dir('state/sessions/fork');
  const at = +new Date(2026, 11, 15, 0, 1), previousDay = new Date(2026, 11, 14, 23, 59).toISOString();
  const timer = new Pomodoro(dir, () => at), activity = new Activity(dir, timer, noCompanion, () => at);
  const header = { type: 'session', version: 3, id: 'original', timestamp: previousDay };
  const assistant = { type: 'message', id: 'assistant-entry', timestamp: previousDay, message: {
    role: 'assistant', timestamp: Date.parse(previousDay) - minute, usage: { totalTokens: 120, input: 100, output: 20, cacheRead: 50, cacheWrite: 5 },
  } };
  const cached = { type: 'usage', kind: 'cache_warm', id: 'warm-entry', timestamp: previousDay,
    usage: { input: 40, output: 1, cacheRead: 30, cacheWrite: 9, cacheWrite1h: 5 } };
  const json = (...entries: object[]) => entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
  const tool = { ...assistant, id: 'tool-entry', message: { role: 'toolResult', usage: { totalTokens: 40 } } };
  writeFileSync(join(folder, 'original.jsonl'), json(header, assistant, cached, tool,
    { ...assistant, id: 'live-response', timestamp: new Date(at).toISOString() }));
  writeFileSync(join(fork, 'fork.jsonl'), json({ ...header, id: 'fork', parentSession: 'original.jsonl' },
    { ...assistant, id: 'regenerated-entry' }));
  try {
    const before = activity.historyBefore();
    assert.equal(before, at);
    const scan = () => backfillUsage(sessions, before!, batch => activity.recordBatch(batch), new AbortController().signal);
    await scan(); await scan();
    assert.equal(activity.year(2026).firstTokenDay,'2026-12-14');
    assert.deepEqual(activity.year(2026).days, { '2026-12-14': { tokens: 240, incomplete: true } });
    activity.finishHistory();
    assert.equal(activity.historyBefore(), undefined);
  } finally { activity.close(); timer.close(); tmp.cleanup(); }
});

test('calendar uses Monday columns, including leap day, partial weeks and column 54', () => {
  const year: ActivityYear = { year: 2012, today: '2013-01-01', focusSince: '2012-01-01', tokenSince: '2012-11-01',
    togetherSince: '2012-01-01', togetherTotalMs: 0,
    days: { '2012-02-29': { focusMs: 200 }, '2012-12-31': { focusMs: 9000, tokens: 1000 } } };
  const daily = activityWeeks(year, 'focus', 'day');
  assert.equal(daily.weeks.length, 54);
  assert.equal(daily.weeks[0]?.days[6]?.key, '2012-01-01');
  assert.equal(daily.weeks.slice().flatMap(w => w.days).findIndex(d => d?.key === '2012-02-29') % 7, 2);
  assert.deepEqual(daily.weeks[53]?.days.map(d => d.key), ['2012-12-31']);
  const cumulative = activityWeeks(year, 'focus', 'total');
  assert.equal(cumulative.weeks[9]?.value, 200);
  assert.equal(cumulative.weeks[20]?.value, 200);
  assert.equal(cumulative.weeks[53]?.value, 9200);
  const partial = activityWeeks({ ...year, today: '2012-02-29', days: {} }, 'focus', 'week');
  assert.equal(partial.total, 0);
  assert.equal(partial.weeks.find(w => w.current)?.to, '2012-02-29');
  assert.equal(partial.weeks.at(-1)?.to, '2012-02-29');
  assert.equal(partial.months, 2);
  assert.equal(activityWeeks(year, 'token', 'day').weeks[0]?.days[6]?.value, undefined);
  const zero = { ...year, today: '2012-02-29', tokenSince: '2012-02-29', days: {} };
  for (const mode of ['day', 'week', 'total']) {
    const { weeks, total } = activityWeeks(zero, 'token', mode);
    const days = new Map(weeks.flatMap(w => w.days).filter(day => day !== null).map(day => [day.key, day]));
    assert.equal(total, 0);
    assert.equal(days.get('2012-02-28')?.value, undefined);
    assert.equal(days.get('2012-02-29')?.value, 0);
    assert.equal(days.get('2012-03-01')?.future, true);
  }
});

test('the current week is last in every view, including on Mondays and when the week is empty', () => {
  const data: ActivityYear = {
    year:2026, today:'2026-12-22', focusSince:'2026-01-01', tokenSince:'2026-01-01',
    togetherSince:'2026-01-01', togetherTotalMs:0,
    days:{'2026-12-14':{tokens:10},'2026-12-22':{tokens:4},'2026-12-31':{tokens:6}},
  };
  for (const mode of ['day','week','total']) {
    const plot = activityWeeks(data, 'token', mode);
    assert.equal(plot.weeks.length, 52);
    assert.equal(plot.months, 12);
    const last = plot.weeks.at(-1)!;
    assert.equal(last.from, '2026-12-21');
    assert.equal(last.to, data.today);
    assert.equal(last.current, true);
    assert.equal(last.value, mode === 'total' ? 14 : 4);
    assert.equal(last.days[2]?.future, true);
    assert.equal(plot.total, 14);
    const monday = activityWeeks({...data,today:'2026-12-28'},'token',mode);
    assert.equal(monday.weeks.length, 53);
    assert.equal(monday.weeks.at(-1)?.value, mode === 'total' ? 14 : 0);
    assert.equal(monday.weeks.at(-1)?.from, '2026-12-28');
    const end = activityWeeks({...data,today:'2027-01-02'},'token',mode);
    assert.equal(end.weeks.at(-1)?.to, '2026-12-31');
    assert.equal(end.total, 20);
  }
});

test('six-month windows cross New Year, reset totals and never count dates from the next page', () => {
  const year = (year:number): ActivityYear => ({
    year, today:'2027-01-04',focusSince:'2026-01-01',tokenSince:'2026-01-01',togetherSince:'2026-01-01',
    togetherTotalMs:0, days:{'2026-01-01':{focusMs:minute},'2026-06-30':{focusMs:3*minute},
      '2026-07-01':{focusMs:4*minute},'2026-12-31':{focusMs:6*minute},'2027-01-01':{focusMs:2*minute}}
  });
  assert.equal(monthOffset('2027-01',-6),'2026-07');
  const plot = halfYear([year(2026),year(2027)], '2027-01','focus','total');
  assert.deepEqual(plot.months,['2026-08','2026-09','2026-10','2026-11','2026-12','2027-01']);
  assert.equal(plot.total,8*minute);
  assert.equal(plot.weeks.find(w=>w.to==='2026-12-31')?.value,14*minute);
  assert.equal(plot.weeks.at(-1)?.value,2*minute);
  const previous = halfYear([year(2026)],'2026-06','focus','total');
  assert.equal(previous.weeks.at(-1)?.value,4*minute);
  assert.equal(previous.weeks.at(-1)?.to,'2026-06-30');
  const later = halfYear([year(2026)],'2026-12','focus','week');
  assert.equal(later.weeks[0]?.value,4*minute);
  assert.equal(previous.total+later.total,14*minute);
});

test('sparse metrics use minimum scales and weekly heights follow their values', () => {
  const data:ActivityYear={year:2026,today:'2026-12-25',focusSince:'2026-01-01',tokenSince:'2026-01-01',
    togetherSince:'2026-01-01',togetherTotalMs:0,days:{'2026-12-25':{focusMs:25*minute,togetherMs:122*minute,tokens:541342}}};
  for(const key of ['focus','token','together']) for(const mode of ['week','total']) {
    const weeks=halfYear([data],'2026-12',key,mode).weeks;
    assert.equal(weeks.at(-2)?.height,0);
    assert.ok(weeks.at(-1)!.height>0 && weeks.at(-1)!.height<7);
  }
  data.days['2026-12-12']={focusMs:420*minute};
  data.days['2026-12-18']={focusMs:120*minute};
  assert.deepEqual(halfYear([data],'2026-12','focus','week').weeks.slice(-3).map(w=>w.height),[7,2,1]);
});

test('local midnight updates the open calendar, including after sleep and on New Year', t => {
  const midnight = new Date(2027,0,1).getTime();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:midnight-100});
  const window = new EventTarget(), document = new EventTarget();
  Object.assign(globalThis, {window,document});
  let count = 0;
  const stop = atMidnight(()=>count++);
  try {
    t.mock.timers.tick(99);
    assert.equal(count,0);
    t.mock.timers.tick(11);
    assert.equal(count,1);
    t.mock.timers.setTime(new Date(2027,0,2,9).getTime());
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(count,2);
    t.mock.timers.setTime(new Date(2027,0,3,9).getTime());
    document.dispatchEvent(new Event('visibilitychange'));
    assert.equal(count,3);
  } finally {
    stop();
    Reflect.deleteProperty(globalThis,'window');
    Reflect.deleteProperty(globalThis,'document');
  }
});

test('calendar displays whole minutes without changing the diary timer', () => {
  assert.equal(activityDuration(0), '0 分钟');
  assert.equal(activityDuration(1), '不足 1 分钟');
  assert.equal(activityDuration(59999), '不足 1 分钟');
  assert.equal(activityDuration(60000), '1 分钟');
  assert.equal(activityDuration(3600000), '1 小时');
  assert.equal(activityDuration(5192391), '1 小时 26 分钟');
  assert.equal(focusDuration(32000), '32 秒');
});

test('January 1 has one current column even with no activity, and whole hours omit zero minutes',()=>{
  const data: ActivityYear={year:2027,today:'2027-01-01',focusSince:'2027-01-01',tokenSince:'2027-01-01',
    togetherSince:'2027-01-01',togetherTotalMs:0,days:{}};
  for (const metric of ['token','focus','together']) for (const mode of ['day','week','total']) {
    const plot=activityWeeks(data,metric,mode);
    assert.equal(plot.weeks.length,1);
    assert.equal(plot.weeks[0]?.current,true);
    assert.equal(plot.total,0);
    assert.equal(plot.months,1);
  }
  assert.equal(focusDuration(651*60*minute),'651 小时');
  assert.equal(focusDuration(651*60*minute+minute),'651 小时 1 分钟');
});
