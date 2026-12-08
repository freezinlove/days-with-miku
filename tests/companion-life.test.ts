import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import test from 'node:test';
import { Arcade } from '../src/arcade.js';
import { loadConfig } from '../src/config.js';
import { request } from '../src/client.js';
import type { PendingItem } from '../src/companion/index.js';
import { Pomodoro } from '../src/pomodoro.js';
import { startServer } from '../src/server.js';
import { WorkService, type WorkEvent } from '../src/work/index.js';
import { drawMood } from '../src/work/own-time.js';
import { Outreach } from '../src/work/outreach.js';
import { WorkStore } from '../src/work/store.js';
import { ControlledFactory, temporary, until } from './helpers.js';

const min = 60_000;
const hour = 60 * min;
const model = { provider: 'fixture', id: 'fixture' };
const arcadeItem = { kind: 'arcade', game: 'solder', gameName: '焊点', who: 'her', score: 50,
  beaten: { holder: 'her', score: 40 } } as const;

function life(start = new Date(2026, 11, 8, 12).getTime(), extra: {
  personalMemory?: boolean; configured?: () => typeof model | undefined;
} = {}) {
  const tmp = temporary(), dataDir = tmp.dir('state'), events: WorkEvent[] = [];
  let time = start;
  let factory: ControlledFactory;
  let work: WorkService;
  function open() {
    factory = new ControlledFactory();
    work = new WorkService({ dataDir, factory, companionPrompt: 'fixture persona', personalMemory: extra.personalMemory,
      defaultModel: extra.configured ?? (() => model), now: () => time, random: () => 0, automaticSkillReviews: false });
    work.subscribe(event => events.push(event));
  }
  open();
  const tick = (ms = 0) => { time += ms; work.backgroundTick(); };
  const main = () => work.companionId;
  return { tmp, dataDir, events, tick, main, now: () => time, get work() { return work; }, get factory() { return factory; },
    async finishMain(text = '她在。') {
      await until(() => factory.pending.has(main()));
      factory.finish(main(), text);
      await work.wait(main());
    },
    async here() { work.reportPresence('here'); tick(); await this.finishMain(); },
    async say(text = '用户原话') {
      const r = await work.send(main(), text);
      tick(2000);
      await this.finishMain();
      return r.runId;
    },
    ownRuns() { return factory.opened.filter(o => o.ownTime); },
    async own() { await until(() => this.ownRuns().some(o => factory.pending.has(o.id))); return this.ownRuns().at(-1)!; },
    async finishOwn(text = '第一句。第二句。') {
      const o = await this.own(); factory.finish(o.id, text);
      await until(() => !work.snapshot().activity.running);
    },
    async restart() { await work.close(); open(); },
    async close() { await work.close(); tmp.cleanup(); },
  };
}

test('startup renames old notes in place and emits one persisted plain warning for coexistence', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), journal = tmp.dir('state/memory/笔记');
  writeFileSync(join(dir, 'memory', '我.md'), 'old self');
  writeFileSync(join(journal, '2026-12.md'), 'unchanged');
  const open = () => new WorkService({ dataDir: dir, factory: new ControlledFactory(), companionPrompt: '' });
  let work = open();
  try {
    const self = join(dir, 'memory', 'self.md');
    assert.equal(readFileSync(self, 'utf8'), 'old self');
    assert.equal(readFileSync(join(dir, 'memory', 'journal', '2026-12.md'), 'utf8'), 'unchanged');
    assert.ok(!existsSync(journal) && !existsSync(join(dir, 'memory', '我.md')));
    await work.close();
    tmp.dir('state/memory/笔记');
    writeFileSync(join(dir, 'memory', '我.md'), 'old again');
    work = open();
    const notices: WorkEvent[] = [];
    work.subscribe(e => { if (e.type === 'notice') notices.push(e); });
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.text!, /self\.md.*journal/);
    assert.equal(readFileSync(self, 'utf8'), 'old self');
    assert.equal(readFileSync(join(dir, 'memory', '我.md'), 'utf8'), 'old again');
    assert.ok(existsSync(journal));
    await work.close(); work = open();
    work.subscribe(e => { if (e.type === 'notice') notices.push(e); });
    assert.equal(notices.length, 1);
  } finally { await work.close(); tmp.cleanup(); }
});

test('own-time waits for a model, off/low settings, idle chats, running and queued work', async () => {
  let configured: typeof model | undefined;
  const f = life(undefined, { configured: () => configured });
  try {
    f.tick(); assert.equal(f.work.snapshot().activity.running, false);
    configured = model;
    await f.here();
    f.work.setOwnTimeLevel('off');
    f.tick(); assert.equal(f.ownRuns().length, 0);
    f.work.setOwnTimeLevel('low');
    const cwd = f.tmp.dir('project');
    const worker = f.work.delegate('worker', 'do work', cwd);
    const ordinary = f.work.createSession('user', 'ordinary', cwd);
    await f.work.send(ordinary.id, 'first');
    await f.work.send(ordinary.id, 'queued');
    await until(() => f.factory.pending.has(worker.sessionId) && f.factory.pending.has(ordinary.id));
    f.tick(); assert.equal(f.ownRuns().length, 0);
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId); await f.work.wait(f.main());
    f.factory.finish(ordinary.id);
    await until(() => f.factory.inputs.some(i => i.text === 'queued'));
    f.tick(); assert.equal(f.ownRuns().length, 0);
    f.factory.finish(ordinary.id); await f.work.wait(ordinary.id);
    await f.say();
    f.tick(5 * min - 1); assert.equal(f.work.snapshot().activity.running, false);
    f.tick(1); await f.finishOwn();
    f.tick(119 * min); assert.equal(f.work.snapshot().activity.running, false);
    if (f.work.snapshot().runs.at(-1)?.status === 'running') await f.finishMain();
    f.tick(min); await f.finishOwn('低档冷却完成。');
    assert.equal(f.ownRuns().length, 2);
  } finally { await f.close(); }
});

test('own-time is detached, emits real steps, keeps working while chat and worker start, and publishes a log and links', async () => {
  const f = life();
  try {
    await f.here(); f.tick();
    const own = await f.own();
    const project = f.tmp.dir('state/companion-workspace/studio/walkman');
    const file = join(project, 'notes.md');
    writeFileSync(file, 'artifact');
    own.onEvent({ type: 'tool-start', name: 'write', detail: file });
    own.onEvent({ type: 'tool-end', name: 'write', isError: false });
    own.onEvent({ type: 'tool-start', name: 'web_search', detail: '磁带' });
    own.onEvent({ type: 'skill-used', name: 'not-recorded' });
    assert.deepEqual(f.work.snapshot().activity.step, { tool: 'web_search', detail: '磁带' });
    assert.ok(!f.work.snapshot().sessions.some(s => s.id === own.id));
    assert.ok(!f.work.snapshot().runs.some(r => r.sessionId === own.id));
    assert.ok(!f.work.skills.sources().some(s => s.id === own.id));
    const worker = f.work.delegate('other', 'worker words', f.tmp.dir('project'));
    await until(() => f.factory.pending.has(worker.sessionId));
    f.work.reportListening({ file: 'song.flac', title: '歌', artist: '人', playing: false });
    const run = await f.work.send(f.main(), '在做什么？');
    f.tick(2000);
    await until(() => f.factory.pending.has(f.main()));
    assert.equal(f.work.companionInputFor()?.prompt, '在做什么？');
    await f.work.send(f.main(), '补一句');
    assert.deepEqual(f.factory.steering.map(s => s.text), ['补一句']);
    const env = f.factory.environments;
    assert.equal(env.length, 1);
    assert.match(env[0]!.text, /暂停在：人 - 歌（song\.flac）.*磁带/);
    await f.finishMain();
    assert.equal(f.work.getRun(run.runId).input, '在做什么？');
    assert.equal(f.work.snapshot().activity.running, true);
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId); await f.work.wait(f.main());
    assert.equal(env.at(-1)?.id, f.main());
    assert.equal(env.length, 2, 'work result also receives a hidden environment');
    f.work.reportPresence('away');
    f.tick(90 * min);
    const summary = `最新小结。写了 ${file}。想给你看看我的随身听。`;
    await f.finishOwn(summary);
    assert.equal(f.work.snapshot().activity.latest, '最新小结。');
    const log = join(own.cwd, 'log', readdirSync(join(own.cwd, 'log'))[0]!);
    assert.equal(readFileSync(log, 'utf8'), summary);
    const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
    try { assert.deepEqual(store.ownTimeRuns().at(-1)?.files, [log, file]); }
    finally { store.close(); }
    assert.ok(f.events.some(e => e.activity?.step?.detail === 'walkman/notes.md'));
    f.tick(45 * min);
    assert.equal(f.work.snapshot().activity.running, false);
    f.work.reportPresence('here'); f.tick();
    await until(() => f.factory.pending.has(f.main()));
    const input = f.factory.inputs.filter(i => i.id === f.main()).at(-1)!.text;
    assert.match(input, /【我自己的时间，[^】]*】最新小结。.*想给你看看我的随身听/);
    assert.ok(input.includes(file) && input.includes('最新小结') && !input.includes(log));
    assert.equal(f.work.snapshot().runs.at(-1)?.input, '');
    await f.finishMain('[看作品](<' + file.split('\\').join('/') + '>)');
    f.tick();
    const next = await f.own();
    const material = f.factory.inputs.find(i => i.id === next.id)!.text;
    assert.match(material, /最新小结[\s\S]*walkman\//);
    await f.finishOwn('另一次。');
    await f.restart();
    assert.equal(f.work.snapshot().activity.latest, '另一次。');
    f.tick(90 * min);
    assert.equal(f.work.snapshot().activity.running, false);
  } finally { await f.close(); }
});

test('normal cooldown, clock jumps, errors and interrupted own-time never replay; repeated errors warn once', async () => {
  const f = life();
  try {
    await f.here(); f.tick();
    for (const [i, message] of ['fake key error', 'network broken', 'fake key error'].entries()) {
      const o = await f.own();
      f.factory.pending.get(o.id)!.reject(new Error(message));
      await until(() => !f.work.snapshot().activity.running);
      f.tick(45 * min - 1);
      assert.equal(f.work.snapshot().activity.running, false);
      assert.equal(f.ownRuns().length, i + 1);
      f.tick(1);
      if (f.work.snapshot().runs.at(-1)?.status === 'running') { await f.finishMain(); f.tick(); }
    }
    const interrupted = await f.own();
    await f.restart();
    assert.equal(f.work.snapshot().activity.running, false);
    assert.equal(f.ownRuns().length, 0);
    const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
    try { assert.equal(store.runs().find(r => r.sessionId === interrupted.id)?.status, 'interrupted'); }
    finally { store.close(); }
    assert.deepEqual(f.events.filter(e => e.text?.includes('她自己的时间没能进行')).map(e => e.text), [
      '她自己的时间没能进行：fake key error', '她自己的时间没能进行：network broken',
    ]);
    f.tick(44 * min);
    assert.equal(f.work.snapshot().activity.running, false);
    f.work.reportPresence('here');
    f.tick(10 * hour);
    await f.finishMain();
    f.tick(); await f.own(); f.tick(12 * hour);
    assert.equal(f.ownRuns().length, 1);
    if (f.work.snapshot().runs.at(-1)?.status === 'running') await f.finishMain();
    await f.finishOwn('恢复成功。');
  } finally { await f.close(); }
});

test('own-time mood uses the specified weighted draws', () => {
  for (const works of [true, false]) {
    let seed = 7128;
    const draws = { surf: 0, polish: 0, new: 0 };
    for (let i = 0; i < 1000; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      draws[drawMood(works, seed / 2 ** 32)]++;
    }
    assert.ok(Math.abs(draws.surf - (works ? 600 : 500)) < 50);
    assert.ok(Math.abs(draws.new - (works ? 150 : 500)) < 50);
    if (works) assert.ok(Math.abs(draws.polish - 250) < 50);
    else assert.equal(draws.polish, 0);
  }
});

test('musing range, 5–15 minute gap after speaking or a worker report, double-unanswered backoff and reset', () => {
  const tmp = temporary();
  try {
    for (const [i, draw] of [0, 0.5, 1].entries()) {
      const store = new WorkStore(join(tmp.root, 'work-' + i + '.sqlite'));
      try {
        const o = new Outreach(store, 0, () => draw);
        const muse = (45 + 45 * draw) * min, gap = (5 + 10 * draw) * min;
        assert.equal(o.eligible(muse - 1, false), false);
        assert.equal(o.eligible(muse, false), true);
        let at = muse;
        o.finished(at, 'contact');
        assert.equal(o.eligible(at + gap * 2 - 1, true), false);
        assert.equal(o.eligible(at + gap * 2, true), true);
        o.finished(at + 9 * min, 'report');
        assert.equal(o.eligible(at + 9 * min + gap * 2 - 1, true), false);
        assert.equal(o.eligible(at + 9 * min + gap * 2, true), true);
        for (let misses = 1; misses <= 6; misses++) {
          const wait = Math.min(240 * min, muse * 2 ** misses);
          const itemWait = Math.min(240 * min, gap * 2 ** misses) + (misses === 1 ? 9 * min : 0);
          assert.equal(o.eligible(at + itemWait - 1, true), false);
          assert.equal(o.eligible(at + itemWait, true), true);
          assert.equal(o.eligible(at + wait - 1, false), false);
          assert.equal(o.eligible(at + wait, false), true);
          assert.deepEqual(o.unanswered(at + wait), { count: misses, sinceMs: wait });
          o.attempt(true); at += wait; o.finished(at, 'contact');
        }
        assert.equal(o.userMessage(at + 10 * min), 10 * min);
        assert.equal(o.userMessage(at + 11 * min), undefined);
        assert.equal(o.unanswered(at + 11 * min), undefined);
        assert.equal(o.eligible(at + muse, false), true);
      } finally { store.close(); }
    }
  } finally { tmp.cleanup(); }
});

test('the model gets the next local date after midnight and stops being prompted to check after two misses', async () => {
  const f = life(new Date(2026, 11, 8, 23, 59).getTime());
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.tick(90 * min); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /现在 12 月 9 日 01:29/);
    assert.match(f.factory.inputs.at(-1)!.text, /可以轻轻问一句还在不在/);
    assert.match(f.factory.opened.at(-1)!.rolePrompt ?? '', /还不睡呀[^。]*一晚最多一次/);
    f.tick(180 * min); await f.finishMain();
    const input = f.factory.inputs.at(-1)!.text;
    assert.match(input, /已经连续 2 次了.*不再问对方在不在/);
    assert.doesNotMatch(input, /可以轻轻问一句还在不在/);
  } finally { await f.close(); }
});

test('pending items survive restart until told or expired, and new arcade records replace only untold records for that game', () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root, 'work.sqlite'));
  try {
    const o = new Outreach(store, 0, () => 0);
    o.add('one', { kind: 'own-time', at: new Date(0), summary: 'one' });
    o.add('previously-told', { ...arcadeItem, at: new Date(1) });
    o.tell('previously-told');
    o.add('old-score', { ...arcadeItem, at: new Date(2) });
    o.add('other-game', { ...arcadeItem, at: new Date(3), game: 'beat' });
    o.add('new-score', { ...arcadeItem, at: new Date(4), score: 60 });
    const reopened = new Outreach(store, 4, () => 0);
    assert.equal(reopened.next(4)?.id, 'one');
    o.tell('one');
    assert.equal(reopened.next(4)?.id, 'other-game');
    assert.deepEqual(store.pendingItems<{ id: string }>().map(i => i.id), ['one', 'previously-told', 'other-game', 'new-score']);
    assert.equal(o.next(72 * hour + 3)?.id, 'new-score');
    assert.equal(o.next(72 * hour + 4), undefined);
  } finally { store.close(); tmp.cleanup(); }
});

test('every own-time summary is logged and becomes one pending item', async () => {
  const f = life();
  try {
    await f.here();
    const summaries = ['整理了一点。', '看完了。', '画了外壳，试试这个弧线吧。'];
    for (const [i, summary] of summaries.entries()) {
      if (i) { f.work.reportPresence('away'); f.tick(45 * min); f.work.reportPresence('here'); }
      else f.tick();
      await f.finishOwn(summary);
      const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
      try {
        const run = store.ownTimeRuns().at(-1)!;
        assert.equal(readFileSync(run.files![0]!, 'utf8'), summary);
        assert.equal(store.pendingItems().length, i + 1);
        assert.deepEqual(store.pendingItems<{ id: string }>().find(item => item.id === run.id),
          { id: run.id, kind: 'own-time', at: f.now(), summary });
      } finally { store.close(); }
    }
  } finally { await f.close(); }
});

test('speaking first hands off one oldest item, retries failures and stops, and consumes silent returns', async () => {
  const f = life();
  try {
    f.work.setOwnTimeLevel('off');
    f.work.arcadeRecord({ ...arcadeItem, game: 'beat', gameName: '节拍', at: new Date(f.now()) });
    f.work.arcadeRecord({ ...arcadeItem, at: new Date(f.now() - 1) });
    f.work.reportPresence('here'); f.tick();
    const main = f.main();
    const started = async (trigger: string, include: RegExp, exclude: RegExp) => {
      await until(() => f.factory.pending.has(main));
      const run = f.work.snapshot().runs.at(-1)!;
      assert.equal(run.trigger, trigger);
      const input = f.factory.inputs.at(-1)!.text;
      assert.match(input, include);
      assert.doesNotMatch(input, exclude);
      return run;
    };
    const greeting = await started('greeting', /小游戏焊点/, /小游戏节拍/);
    assert.ok(greeting.pendingItemId);
    f.factory.pending.get(main)!.reject(new Error('fixture failure'));
    await f.work.wait(main);
    assert.equal(f.work.getRun(greeting.id).status, 'failed');
    f.tick(5 * min - 1); assert.equal(f.work.snapshot().runs.length, 1);
    f.tick(1);
    const stopped = await started('outreach', /小游戏焊点/, /小游戏节拍/);
    assert.equal(stopped.pendingItemId, greeting.pendingItemId);
    await f.work.stop(main);
    assert.equal(f.work.getRun(stopped.id).status, 'stopped');
    f.tick(5 * min);
    const noReply = await started('outreach', /小游戏焊点/, /小游戏节拍/);
    assert.equal(noReply.pendingItemId, greeting.pendingItemId);
    await f.finishMain('NO_REPLY');
    assert.equal(f.work.getRun(noReply.id).result, '');
    await f.restart(); f.work.reportPresence('here'); f.tick(5 * min);
    const empty = await started('outreach', /小游戏节拍/, /小游戏焊点/);
    assert.ok(empty.pendingItemId && empty.pendingItemId !== greeting.pendingItemId);
    await f.finishMain('');
    assert.equal(f.work.getRun(empty.id).status, 'returned');
    f.tick(45 * min - 1); assert.equal(f.work.snapshot().runs.length, 4);
    f.tick(1);
    const musing = await started('outreach', /没什么特别的事/, /小游戏/);
    assert.equal(musing.pendingItemId, undefined);
    await f.finishMain();
  } finally { await f.close(); }
});

test('presence uses the local 05:00 day boundary, greets after six hours and drops a greeting when user leaves again', async () => {
  const f = life(new Date(2026, 11, 8, 4, 58).getTime());
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.work.reportPresence('away'); f.tick(min);
    f.work.reportPresence('here'); f.tick(); // 04:59 was already seen.
    assert.equal(f.work.snapshot().runs.length, 1);
    f.work.reportPresence('away'); f.tick(min);
    f.work.reportPresence('here'); f.tick(); // 05:00 is a new local day.
    await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'greeting');
    f.work.reportPresence('away'); f.tick(6 * hour);
    const msg = await f.work.send(f.main(), '先回我');
    f.tick(2000); await until(() => f.factory.pending.has(f.main()));
    f.work.reportPresence('here'); f.tick();
    assert.equal(f.work.snapshot().runs.at(-1)?.id, msg.runId);
    f.work.reportPresence('away');
    await f.finishMain(); f.tick();
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 2);
    f.tick(6 * hour);
    f.work.reportPresence('here'); f.tick(); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /离开了 6 小时/);
    await f.restart();
    f.tick(12 * hour);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 3);
  } finally { await f.close(); }
});

test('outreach gates on presence, chat, interactions, worker reports and unpaused focus; first delayed reply is private', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.work.reportPresence('away');
    f.tick(90 * min);
    assert.equal(f.work.snapshot().runs.length, 1);
    f.work.reportPresence('here');
    await f.say();
    assert.match(f.factory.environments[0]!.text, /隔了 1 小时 30 分钟/);
    await f.say('第二条');
    assert.doesNotMatch(f.factory.environments[1]!.text, /才回我/);
    const worker = f.work.delegate('w', 'work', f.tmp.dir('project'));
    await until(() => f.factory.pending.has(worker.sessionId));
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId); await f.work.wait(f.main());
    f.work.arcadeRecord({ kind: 'arcade', at: new Date(f.now()), game: 'solder', gameName: '焊点', who: 'user', score: 300,
      beaten: { holder: 'her', score: 200 } });
    const events = f.factory.opened.findLast(o => o.id === f.main())!.onEvent;
    f.tick(5 * min - 1);
    assert.equal(f.work.snapshot().runs.at(-1)?.source, 'notification');
    events({ type: 'interaction', interaction: { kind: 'confirm', id: 'open', title: 'confirm' } });
    f.tick(1);
    assert.equal(f.work.snapshot().runs.at(-1)?.source, 'notification');
    events({ type: 'interaction-end', id: 'open' });
    command('attach'); command('start', { settings: { work: 60 } }); f.tick(); await f.finishMain();
    f.tick(40 * min);
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-start');
    command('pause');
    f.tick();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'outreach');
    assert.equal(f.factory.opened.findLast(o => o.id === f.main())?.speakingFirst, true);
    await f.finishMain('成绩真不错。');
    command('skip'); f.tick(); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-rest');
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /小游戏焊点/);
  } finally { timer.close(); await f.close(); }
});

test('coming back during a running focus phase gets no greeting; the rest line carries what waits', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.work.reportPresence('away'); f.tick(7 * hour);
    // Back after seven hours and straight into focus: the start line, then no greeting.
    f.work.reportPresence('here');
    command('attach'); command('start', { settings: { work: 25, rest: 5, rounds: 2 } });
    f.tick(); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-start');
    f.tick(1000); f.tick(1000);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 1);
    command('skip'); f.tick(); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-rest');
  } finally { timer.close(); await f.close(); }
});

test('focus start waits for its line, bypasses recent chat/cooldown once, and skips undispatched nodes', async () => {
  const f = life(), transitions: (string | undefined)[] = [];
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => { transitions.push(c.node); f.work.focusChanged(c.state, c.node); });
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    await f.here(); f.tick();
    await f.finishOwn('before focus');
    await f.say();
    command('attach'); command('start', { settings: { work: 2, rest: 1, rounds: 2 } });
    f.tick();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-start');
    assert.equal(f.work.snapshot().activity.running, false);
    await f.finishMain();
    f.tick(); await f.finishOwn('during focus');
    assert.equal(f.ownRuns().length, 2);
    command('pause'); command('resume');
    assert.deepEqual(transitions.slice(-2), [undefined, undefined]);
    const msg = await f.work.send(f.main(), '在专注时问一句'); f.tick(2000);
    await until(() => f.factory.pending.has(f.main()));
    command('skip'); command('skip'); command('end');
    assert.deepEqual(transitions.slice(-3), ['rest', 'work', 'end']);
    assert.equal(f.work.snapshot().runs.at(-1)?.id, msg.runId);
    await f.finishMain(); f.tick(); await f.finishMain();
    assert.deepEqual(f.work.snapshot().runs.flatMap(r => r.trigger?.startsWith('focus-') ? [r.trigger] : []), ['focus-start', 'focus-end']);
    assert.match(f.factory.inputs.at(-1)!.text, /今天一起专注了/);
  } finally { timer.close(); await f.close(); }
});

test('a whole focus gets start, first long rest and end only, with one own-time run and no unsolicited chat', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    await f.here();
    f.work.arcadeRecord({ ...arcadeItem, at: new Date(f.now()) });
    command('attach'); command('start', { settings: { work: 99, rounds: 3, longEnabled: true, longEvery: 1, longRest: 99 } });
    f.tick(); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.pendingItemId, undefined);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /小游戏/);
    f.tick(); await f.finishOwn('画了图，来看图。');
    command('skip'); f.tick(); await f.finishMain('NO_REPLY');
    assert.equal(timer.snapshot().phase?.kind, 'longRest');
    assert.match(f.factory.inputs.at(-1)!.text, /小游戏焊点/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /来看图/);
    f.tick(46 * min);
    assert.equal(f.ownRuns().length, 1);
    command('skip'); f.tick();
    assert.equal(f.work.snapshot().activity.running, false, 'later work rounds cannot start another own-time run');
    command('skip'); f.tick();
    f.work.reportPresence('away'); f.tick(7 * hour); f.work.reportPresence('here'); f.tick();
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 1);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'outreach').length, 0);
    assert.equal(f.ownRuns().length, 1);
    assert.equal(command('tick').state.phase, undefined, 'the focus finishes naturally');
    f.tick(); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /来看图/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /小游戏焊点/);
    assert.deepEqual(f.work.snapshot().runs.flatMap(r => r.trigger?.startsWith('focus-') ? [r.trigger] : []), ['focus-start', 'focus-rest', 'focus-end']);
  } finally { timer.close(); await f.close(); }
});

test('arcade best five, earlier tie first, all game score ranges, and record changes survive reboot', () => {
  const tmp = temporary(), changes: Extract<PendingItem, { kind: 'arcade' }>[] = [], randoms: number[] = [];
  let time = 0;
  const start = () => new Arcade(tmp.root, item => changes.push(item), () => ++time, () => randoms.shift() ?? 0);
  let arcade = start();
  try {
    for (const game of ['beat', 'solder', 'tape-run'] as const) {
      const [lo, hi, step, r] = game === 'beat' ? [1500, 4500, 60, 0] : game === 'solder' ? [300, 1400, 25, 0.5] : [120, 600, 10, 0.9];
      randoms.push(r, 0);
      assert.deepEqual(arcade.play({ herPlay: true }).her, { game, score: lo });
      arcade.play({ game, score: lo }); // tie does not count
      for (let i = 0; i < 2; i++) arcade.play({ game, score: lo + 1 });
      for (let i = 0; i < 62; i++) {
        randoms.push(r, 1 - Number.EPSILON);
        assert.equal(arcade.play({ herPlay: true }).her?.score, hi + step * Math.min(60, i + 1));
      }
      const recordChange = changes.find(x => x.game === game && x.who === 'user');
      assert.deepEqual(recordChange?.beaten, { holder: 'her', score: lo });
      assert.ok(!Object.hasOwn(recordChange!, 'link'));
    }
    assert.ok(changes.some(c => (c as { who: string; beaten: { holder: string } }).who === 'her' && (c as { beaten: { holder: string } }).beaten.holder === 'user'));
    assert.ok(changes.some(c => (c as { who: string; beaten: { holder: string } }).who === 'her' && (c as { beaten: { holder: string } }).beaten.holder === 'her'));
    const board = arcade.board();
    assert.equal(board.games[0]!.her.length, 5);
    assert.ok(board.games[0]!.you[0]!.at < board.games[0]!.you[1]!.at);
    assert.deepEqual(board.games[0]!.you.map(x => x.score), [1501, 1501, 1500]);
    for (const score of [-1, 0.1, 1e8, '100']) assert.throws(() => arcade.play({ game: 'beat', score }), /分数/);
    assert.throws(() => arcade.play({ game: 'constructor', score: 1 }), /小游戏/);
    arcade.close(); arcade = start();
    assert.deepEqual(arcade.board(), board);
  } finally { arcade.close(); tmp.cleanup(); }
});

test('corrupt arcade and own-time settings fall back to empty, and HTTP routes validate and persist', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new ControlledFactory();
  writeFileSync(join(config.dataDir, 'arcade.sqlite'), 'damaged database');
  let app = await startServer(config, factory);
  try {
    const dir = config.dataDir;
    const get = <T>(route: string, input?: object) => request<T>(dir, route, input);
    assert.deepEqual(await get('/own-time'), { level: 'normal' });
    assert.deepEqual(await get('/own-time', { level: 'off' }), { level: 'off' });
    await assert.rejects(get('/own-time', { level: 'never' }));
    await assert.rejects(get('/presence', { state: 'maybe' }));
    await get('/presence', { state: 'here' });
    await get('/listening', { file: 'a.mp3', title: 'Track', playing: true });
    await get('/listening', { file: '' });
    assert.equal((await get<{games: {you: unknown[]}[]}>('/arcade')).games[0]!.you.length, 0);
    await get('/arcade', { game: 'beat', score: 900 });
    assert.equal((await get<{games: {you: unknown[]}[]}>('/arcade')).games[0]!.you.length, 1);
    await app.close();
    app = await startServer(config, factory);
    assert.deepEqual(await get('/own-time'), { level: 'off' });
    await app.close();
    const db = new DatabaseSync(join(dir, 'work.sqlite'));
    try { db.prepare("UPDATE life SET body='invalid json' WHERE id='own-time'").run(); }
    finally { db.close(); }
    unlinkSync(join(dir, 'arcade.sqlite'));
    app = await startServer(config, factory);
    assert.deepEqual(await get('/own-time'), { level: 'normal' });
    assert.deepEqual(app.work.snapshot().activity, { running: false, latest: undefined });
    assert.equal((await get<{games: {you: unknown[]}[]}>('/arcade')).games[0]!.you.length, 0);
  } finally { await app.close(); tmp.cleanup(); }
});


test('three own-time summaries trigger review with chronological dialogue and separately persisted cursors', async () => {
  const f = life(undefined, { personalMemory: true });
  try {
    await f.here(); f.tick();
    await f.finishOwn('第一件作品');
    await f.say('在第一与第二件之间');
    for (const summary of ['第二件作品', '第三件作品']) {
      f.tick(45 * min);
      if (f.work.snapshot().runs.at(-1)?.status === 'running') await f.finishMain('NO_REPLY');
      f.tick();
      await f.finishOwn(summary);
    }
    f.tick(min);
    await until(() => f.factory.opened.some(o => o.memoryReview));
    const review = f.factory.opened.find(o => o.memoryReview)!;
    await until(() => f.factory.pending.has(review.id));
    const text = f.factory.inputs.find(i => i.id === review.id)!.text;
    assert.match(text, /第一件作品[\s\S]*在第一与第二件之间[\s\S]*第二件作品[\s\S]*第三件作品/);
    assert.doesNotMatch(text, /（现在 /);
    f.factory.finish(review.id);
    await until(() => !!f.work.getSession(f.main()).memoryProgress?.ownTimeThrough);
    const progress = f.work.getSession(f.main()).memoryProgress!;
    assert.ok(progress.through && progress.through !== progress.ownTimeThrough);
    f.tick(min);
    assert.equal(f.factory.opened.filter(o => o.memoryReview).length, 1);
  } finally { await f.close(); }
});
