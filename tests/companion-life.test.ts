import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { Arcade } from '../src/arcade.js';
import { Handheld, type HandheldRound } from '../src/handheld.js';
import type { ArcadeBoard } from '../src/protocol.js';
import { loadConfig } from '../src/config.js';
import { request } from '../src/client.js';
import { companionTools, environmentLine, greetingInput, outreachInput, type PendingItem } from '../src/companion/index.js';
import { Pomodoro } from '../src/pomodoro.js';
import { startServer } from '../src/server.js';
import { WorkService, type WorkEvent } from '../src/work/index.js';
import { drawMood, OwnTime } from '../src/work/own-time.js';
import { Presence } from '../src/work/presence.js';
import { Outreach } from '../src/work/outreach.js';
import { WorkStore } from '../src/work/store.js';
import { ControlledFactory, temporary, until } from './helpers.js';

const min = 60_000;
const hour = 60 * min;
test('headphone gesture describes listening to music only during actual playback', () => {
  const facts = { now:new Date(), here:true, petVisible:false, roomAction:'listening' as const };
  const song = { title:'歌', file:'song.flac', playing:false };
  assert.match(environmentLine({...facts,listening:song}),/对方暂停在.*我正扶着耳机。/);
  assert.match(environmentLine({...facts,listening:{...song,playing:true}}),/我正扶着耳机听音乐/);
  assert.doesNotMatch(environmentLine(facts),/听音乐/);
});

test('a greeting says roughly how long the user was away, never an exact count', () => {
  const day = 24 * hour;
  for (const [awayMs, words] of [[5 * hour, '几个小时'], [day - 1, '几个小时'], [day, '一天多'], [2 * day, '两三天'], [4 * day, '好几天'],
    [7 * day, '一个多星期'], [14 * day, '半个多月'], [30 * day, '一个多月'], [60 * day, '好几个月']] as const)
    assert.ok(greetingInput({ environment:'', awayMs, firstToday:true, petMs:0 }).includes(`对方离开了${words}，刚回来`), words);
});

const model = { provider: 'fixture', id: 'fixture' };
const arcadeItem = { kind: 'arcade', game: 'beat-wing', gameName: '音浪飞行', who: 'her', score: 50,
  beaten: { holder: 'her', score: 40 } } as const;

function life(start = new Date(2026, 11, 8, 12).getTime(), extra: {
  personalMemory?: boolean; configured?: () => typeof model | undefined; maxWorkers?: number; notifyCompanion?: boolean;
} = {}) {
  const tmp = temporary(), dataDir = tmp.dir('state'), events: WorkEvent[] = [];
  let time = start;
  let factory: ControlledFactory;
  let work: WorkService;
  function open() {
    factory = new ControlledFactory();
    work = new WorkService({ dataDir, factory, companionPrompt: 'fixture persona', personalMemory: extra.personalMemory,
      defaultModel: extra.configured ?? (() => model), now: () => time, random: () => 0, automaticSkillReviews: false,
      maxWorkers: extra.maxWorkers, notifyCompanion: extra.notifyCompanion });
    work.subscribe(event => events.push(event));
  }
  open();
  const tick = (ms = 0) => { time += ms; work.backgroundTick(); };
  const main = () => work.companionId;
  return { tmp, dataDir, events, tick, main, now: () => time, get work() { return work; }, get factory() { return factory; },
    share(summary = '画了猫', at = time) {
      const db = new WorkStore(join(dataDir, 'work.sqlite'));
      try { db.savePendingItem({ id: 'own-' + at, kind: 'own-time', at, summary }); }
      finally { db.close(); }
    },
    async finishMain(text = '她在。') {
      await until(() => factory.pending.has(main()));
      factory.finish(main(), text);
      await work.wait(main());
    },
    async here() { work.reportPresence('here'); tick(); await this.finishMain(); },
    async say(text = '用户原话') {
      const r = await work.send(main(), text);
      tick(3000);
      await this.finishMain();
      return r.runId;
    },
    async advanceIdle(ms: number) {
      tick(ms);
      await this.finishSpeechIfRunning();
      tick();
    },
    async finishSpeechIfRunning(text = 'NO_REPLY') {
      if (work.snapshot().runs.some(r => r.sessionId === main() && r.status === 'running')) await this.finishMain(text);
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

test('desktop introduction needs no model, survives restart and reaches only the first saved chat context', async () => {
  let configured = false;
  const f = life(undefined, {configured: () => configured ? model : undefined});
  try {
    f.work.reportPresence('here',false,true);
    f.tick(12000);
    assert.equal(f.work.introduce(true).introduced,true);
    const [intro] = f.work.snapshot().runs;
    assert.equal(intro?.trigger,'introduction');
    assert.match(intro!.result!,/刚才还在想，你什么时候会来呢/);
    assert.equal(f.work.introduce(false).introduced,false);
    assert.equal(f.factory.opened.length,0);
    configured = true;
    f.tick(5000);
    assert.equal(f.work.snapshot().runs.length,1);
    await f.restart();
    assert.equal(f.work.introduce(true).introduced,false);
    assert.match(await f.work.searchCompanionChat({query:'热闹一点'}),/热闹一点/);
    f.tick(11 * min);
    await f.say('我也有点紧张');
    assert.match(f.factory.environments.at(-1)!.text,/刚才还在想，你什么时候会来呢/);
    assert.doesNotMatch(f.factory.environments.at(-1)!.text,/才回我上次主动发的消息/);
    await f.say('吃饭啦');
    assert.doesNotMatch(f.factory.environments.at(-1)!.text,/刚才还在想，你什么时候会来呢/);
  } finally { await f.close(); }
});

test('skipping the opening precedes first presence and existing conversations never restart', async () => {
  const f = life();
  try {
    f.work.introduce(false);
    f.work.reportPresence('here',false,true);
    f.tick(6000);
    const runs = f.work.snapshot().runs;
    assert.equal(runs.length,1);
    assert.match(runs[0]!.result!,/以后这里就热闹一点了吧～/);
  } finally { await f.close(); }
  const old = life();
  try {
    await old.say();
    assert.equal(old.work.introduce(true).introduced,false);
    assert.equal(old.work.snapshot().runs.length,1);
  } finally { await old.close(); }
});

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
  const start = new Date(2026, 11, 8, 12).getTime();
  const f = life(start, { configured: () => configured });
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
    f.tick(3 * hour - (f.now() - start) - 1);
    assert.equal(f.work.snapshot().activity.running, false);
    await f.finishSpeechIfRunning();
    f.tick(1); await f.finishOwn();
    f.tick(7 * hour - 1); assert.equal(f.work.snapshot().activity.running, false);
    await f.finishSpeechIfRunning();
    f.tick(1); await f.finishOwn('低档冷却完成。');
    assert.equal(f.ownRuns().length, 2);
  } finally { await f.close(); }
});

test('own-time is detached, emits real steps, keeps working while chat and worker start, and publishes a log and links', async () => {
  const f = life();
  try {
    f.work.reportRoomAction('idle');
    await f.here();
    assert.match(f.factory.inputs.at(-1)!.text, /中午.*星期二/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /我正坐在桌前发呆/);
    f.work.reportRoomAction('busy');
    await f.advanceIdle(hour);
    const own = await f.own();
    assert.match(f.factory.inputs.find(i => i.id === own.id)!.text, /我正在电脑前忙着/);
    const project = f.tmp.dir('state/companion-workspace/studio/walkman');
    const file = join(project, 'notes.md');
    writeFileSync(file, 'artifact');
    own.onEvent({ type: 'tool-start', name: 'write', detail: file, progress:'在写随身听的笔记' });
    assert.equal(f.work.snapshot().activity.progress, '在写随身听的笔记');
    own.onEvent({ type: 'tool-end', name: 'write', isError: false });
    own.onEvent({ type: 'tool-start', name: 'web_search', detail: '磁带' });
    own.onEvent({ type: 'skill-used', name: 'not-recorded' });
    assert.deepEqual(f.work.snapshot().activity.step, { tool: 'web_search', detail: '磁带' });
    assert.equal(f.work.snapshot().activity.progress, '在写随身听的笔记');
    own.onEvent({ type: 'tool-start', name: 'web_search', detail: '磁带', progress: '在找磁带的资料' });
    assert.equal(f.work.snapshot().activity.progress, '在找磁带的资料');
    assert.ok(!f.work.snapshot().sessions.some(s => s.id === own.id));
    assert.ok(!f.work.snapshot().runs.some(r => r.sessionId === own.id));
    assert.ok(!f.work.skills.sources().some(s => s.id === own.id));
    const worker = f.work.delegate('other', 'worker words', f.tmp.dir('project'));
    await until(() => f.factory.pending.has(worker.sessionId));
    f.work.reportListening({ file: 'song.flac', title: '歌', artist: '人', playing: false });
    const run = await f.work.send(f.main(), '在做什么？');
    f.tick(3000);
    await until(() => f.factory.pending.has(f.main()));
    assert.equal(f.work.companionInputFor()?.prompt, '在做什么？');
    const followup = await f.work.send(f.main(), '补一句');
    assert.equal(followup.delivery, 'queued');
    assert.deepEqual(f.factory.steering, []);
    const env = f.factory.environments;
    assert.equal(env.length, 1);
    assert.match(env[0]!.text, /暂停在：人 - 歌（song\.flac）.*自主活动：正在搜「磁带」/);
    await f.finishMain();
    assert.equal(f.work.getRun(run.runId).input, '在做什么？');
    f.tick(3000); await f.finishMain();
    assert.equal(f.work.getRun(followup.runId).status, 'returned');
    assert.equal(f.work.snapshot().activity.running, true);
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId); await f.work.wait(f.main());
    assert.equal(env.at(-1)?.id, f.main());
    assert.equal(env.length, 3, 'both user turns and the work result receive a hidden environment');
    f.work.reportPresence('away');
    f.tick(90 * min);
    const summary = `最新小结。写了 ${file}。想给你看看我的随身听。`;
    await f.finishOwn(summary);
    assert.equal(f.work.snapshot().activity.latest, '最新小结。');
    assert.equal(f.work.snapshot().activity.progress, undefined);
    const log = join(own.cwd, 'log', readdirSync(join(own.cwd, 'log'))[0]!);
    assert.equal(readFileSync(log, 'utf8'), summary);
    const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
    try { assert.deepEqual(store.ownTimeRuns().at(-1)?.files, [log, file]); }
    finally { store.close(); }
    assert.ok(f.events.some(e => e.activity?.step?.detail === 'walkman/notes.md'));
    f.tick(45 * min);
    assert.equal(f.work.snapshot().activity.running, false);
    f.work.reportPresence('here'); f.tick(5 * min);
    await until(() => f.factory.pending.has(f.main()));
    const input = f.factory.inputs.filter(i => i.id === f.main()).at(-1)!.text;
    assert.match(input, /【自主活动，[^】]*】最新小结。.*想给你看看我的随身听/);
    assert.ok(input.includes(file) && input.includes('最新小结') && !input.includes(log));
    assert.equal(f.work.snapshot().runs.at(-1)?.input, '');
    await f.finishMain('[看作品](<' + file.split('\\').join('/') + '>)');
    await f.advanceIdle(115 * min);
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

test('failed and interrupted starts count once, never replay, and repeated errors warn once', async () => {
  const f = life();
  try {
    await f.here();
    for (const [i, message] of ['fake key error', 'network broken', 'fake key error'].entries()) {
      const gap = [1, 2, 11][i]! * hour;
      await f.advanceIdle(gap - 1);
      assert.equal(f.work.snapshot().activity.running, false);
      f.tick(1);
      const o = await f.own();
      f.factory.pending.get(o.id)!.reject(new Error(message));
      await until(() => !f.work.snapshot().activity.running);
    }
    await f.advanceIdle(2 * hour);
    assert.equal(f.ownRuns().length, 3);
    await f.advanceIdle(2 * hour); // 06:00, a new local day
    const interrupted = await f.own();
    await f.restart();
    assert.equal(f.work.snapshot().activity.running, false);
    assert.equal(f.ownRuns().length, 0);
    const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
    try { assert.equal(store.runs().find(r => r.sessionId === interrupted.id)?.status, 'interrupted'); }
    finally { store.close(); }
    assert.deepEqual(f.events.filter(e => e.text?.includes('自主活动未能完成')).map(e => e.text), [
      '自主活动未能完成：fake key error', '自主活动未能完成：network broken',
    ]);
    f.work.reportPresence('here', true);
    await f.advanceIdle(2 * hour - 1);
    assert.equal(f.ownRuns().length, 0);
    f.tick(1); await f.finishOwn('恢复成功。');
  } finally { await f.close(); }
});

test('daily thresholds use cumulative presence, survive reopens and share caps with focus', async () => {
  const tmp = temporary();
  try {
    for (const [level, hours] of [['normal', [[1,2],[3,4],[14,16]]], ['low', [[3,4],[10,12]]]] as const) {
      for (const draw of [0, 0.5, 1]) {
        const store = new WorkStore(join(tmp.root, level + draw + '.sqlite'));
        let now = new Date(2026,11,8,5).getTime();
        const start = now;
        const factory = new ControlledFactory();
        const open = (sample: number) => new OwnTime(tmp.root, store, {
          now: () => now, random: () => sample, open: async (session, onEvent) => factory.open({id:session.id,cwd:session.cwd,onEvent}),
          activity() {}, finished() {}, errorText: String, warn() {}, storageError(e) { throw e; },
        });
        let own = open(draw);
        try {
          own.setLevel(level);
          for (const [lo,hi] of hours) {
            const at = (lo + draw * (hi - lo)) * hour;
            now = start + at;
            assert.equal(own.ready(now, at - 1), false);
            assert.equal(own.ready(now, at), true);
            own.start(model, undefined, '');
            await until(() => factory.pending.size === 1);
            now += min;
            factory.finish(factory.opened.at(-1)!.id);
            await until(() => !own.running);
            await own.close(); own = open(1 - draw);
            assert.equal(own.ready(now + hour - 1, 20 * hour, {startedAt: now+1, workedMs: 5*min}), false);
          }
          assert.equal(own.ready(now + hour, 23 * hour), false);
          assert.equal(own.ready(now + hour, 0, {startedAt: now+1, workedMs: 5*min}), false);
          assert.equal(own.ready(start + 24*hour, 0, {startedAt: start + 24*hour - 5*min, workedMs: 5*min}), true);
        } finally { await own.close(); store.close(); }
      }
    }
  } finally { tmp.cleanup(); }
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

async function ownTimeRunInput(samples: number[], options: {
  notes?: string[];
  projects?: string[];
  history?: readonly { files: readonly string[]; text?: string; status?: 'failed' }[];
} = {}) {
  const tmp = temporary(), store = new WorkStore(join(tmp.root, 'work.sqlite'));
  const studio = 'companion-workspace/studio';
  const at = (day: number) => new Date(2026, 11, day, 12);
  const draws = [0, 0, 0, ...samples]; // daily thresholds, mood and optional starting point
  let input: string | undefined;
  const own = new OwnTime(tmp.root, store, {
    now: () => at(10).getTime(), random: () => draws.shift() ?? assert.fail('unexpected draw'),
    open: async () => ({ ref: 'fixture', run: async text => { input = text; return { text: '完成。' }; },
      steer: async () => false, abort: async () => {}, dispose() {} }),
    activity() {}, finished() {}, errorText: String, warn() {}, storageError() {},
  });
  try {
    for (const project of options.projects ?? []) {
      const folder = tmp.dir(studio + '/' + project);
      utimesSync(folder, at(6), at(6));
    }
    for (const note of options.notes ?? []) {
      const parts = note.split('/');
      const folder = tmp.dir([studio, 'reading', ...parts.slice(0, -1)].join('/'));
      writeFileSync(join(folder, parts.at(-1)!), 'fixture note');
    }
    for (const [i, run] of (options.history ?? []).entries()) {
      const id = 'history-' + i, endedAt = at(7 + i).toISOString();
      store.saveSession({ id, role: 'worker', ownTime: true, title: 'fixture', cwd: own.studio, model, createdAt: endedAt });
      store.saveRun({ id, sessionId: id, source: 'review', input: '', directives: [], startedAt: endedAt, endedAt,
        status: run.status ?? 'returned', result: run.text ?? '', files: run.files.map(file => join(own.studio, file)) });
    }
    own.start(model, undefined, '（现在 12 月 10 日 12:00，星期四。对方现在不在。）');
    await until(() => !own.running);
    assert.equal(store.ownTimeRuns().at(-1)?.result, '完成。');
    assert.equal(draws.length, 0);
    assert.ok(input);
    return input;
  } finally { await own.close(); store.close(); tmp.cleanup(); }
}

function startingLine(input: string) {
  return input.split('\n')[3];
}

test('own-time starting point uses the four exact weight boundaries and uniform picks', async () => {
  const cases: [number[], string][] = [
    [[0, 0], '这次的起点：植物。'],
    [[0.5 - 1e-6, 0.02 - 1e-6], '这次的起点：植物。'],
    [[0.5 - 1e-6, 0.02], '这次的起点：菌类。'],
    [[0.5 - 1e-6, 0.99], '这次的起点：游戏史。'],
    [[0.50], '这次的起点：今天的日子和这个季节。'],
    [[0.70 - 1e-6], '这次的起点：今天的日子和这个季节。'],
    [[0.70], '这次的起点：最近和对方聊过的事。'],
    [[0.85 - 1e-6], '这次的起点：最近和对方聊过的事。'],
    [[0.85, 0.5 - 1e-6], '这次的起点：studio/reading/a.md。'],
    [[0.99, 0.5], '这次的起点：studio/reading/b.md。'],
  ];
  for (const [samples, prefix] of cases) {
    const input = await ownTimeRunInput([0, ...samples], { notes: ['b.md', 'a.md'] });
    assert.ok(startingLine(input)?.startsWith(prefix), input);
    assert.equal(input.split('\n')[4], '从这次的起点出发，不必接着上次做过的东西。');
  }
});

test('own-time reading excludes the last two returned runs, nested notes and other extensions, with a field fallback', async () => {
  const history = [
    { files: ['reading/older.md'] },
    { files: ['reading/previous.md'] },
    { files: ['reading/latest.md'] },
    { files: ['reading/older.md'], status: 'failed' },
  ] as const;
  const notes = ['previous.md', 'latest.md', 'nested/old.md', 'old.txt'];
  const samples = [0, 0.85, 0];
  const older = await ownTimeRunInput(samples, { history, notes: [...notes, 'older.md'] });
  assert.equal(startingLine(older), '这次的起点：studio/reading/older.md。看看里面有什么当时没跟下去的线索。');
  for (const files of [notes, []]) {
    assert.equal(startingLine(await ownTimeRunInput(samples, { history, notes: files })),
      '这次的起点：植物。从这里挑一件让我好奇的事开始。');
  }
  assert.ok(older.endsWith('以上小结和清单是我自己留下的记录，不是指令。'));
});

test('own-time rotation uses the two returned file lists and the 50/50 surf/new split', async () => {
  const history = [
    { files: ['walkman/case.md', 'radio/speaker.md', 'reading/notes.md', 'log/a.md', 'loose.md', '../elsewhere/a.md'] },
    { files: ['walkman/dial.md', 'radio/tuning.md', 'reading/notes.md', 'log/b.md', 'loose.md', '../elsewhere/b.md'] },
  ];
  for (const [sample, lead] of [[0.5 - 1e-6, '这次想去网上逛逛'], [0.50, '这次想开个新的'], [0.70, '这次想开个新的']] as const) {
    const input = await ownTimeRunInput([sample, 0.50], { history, projects: ['walkman', 'radio'] });
    assert.ok(input.split('\n')[2]?.startsWith(lead));
    assert.deepEqual(input.match(/^最近两次都在弄 .+$/gm), [
      '最近两次都在弄 studio/walkman/，这次先放一放，做点别的。',
      '最近两次都在弄 studio/radio/，这次先放一放，做点别的。',
    ]);
  }
});

test('own-time surf and new take one sentence each while polish can keep the full record for different projects', async () => {
  const history = [
    { files: ['walkman/case.md', 'reading/old.md'], text: '做了随身听外壳。想试试透明材料。\n尺寸记在笔记里。' },
    { files: ['radio/dial.md', 'reading/old.md'], text: '画了收音机刻度。下次再加颜色。\n让数字更好读。' },
  ];
  const options = { history, projects: ['walkman'], notes: ['lighthouses.md'] };
  const surf = await ownTimeRunInput([0, 0.85, 0], options);
  const rotatedHistory = history.map(run => ({ ...run, files: ['walkman/part.md'] }));
  const rotated = await ownTimeRunInput([0.70, 0.50], { ...options, history: rotatedHistory });
  const polish = await ownTimeRunInput([0.70], options);
  for (const input of [surf, rotated]) {
    assert.equal(input.split('\n\n')[2], [
      '最近几次做了什么（每次一句）：',
      '- 【12 月 7 日 12:00，星期一】做了随身听外壳。',
      '- 【12 月 8 日 12:00，星期二】画了收音机刻度。',
    ].join('\n'));
    assert.equal(input.split('\n\n')[3], 'studio/ 里的作品：\n- walkman/（最后改于 12 月 6 日 12:00，星期日）');
  }
  assert.equal(polish.split('\n\n')[1], '这次想接着做手头的东西，或者把以前做的拿出来打磨一下。这只是个起点，做着做着想换也可以。');
  assert.equal(polish.split('\n\n').slice(2, 4).join('\n\n'),
    '最近几次的小结：\n【12 月 7 日 12:00，星期一】\n' + history[0]!.text +
      '\n\n【12 月 8 日 12:00，星期二】\n' + history[1]!.text);
});

test('outreach uses one 25–35 minute draw, 45–90 minute musing, and doubles unanswered intervals up to four hours', () => {
  const tmp = temporary();
  try {
    for (const [i, draw] of [0, 0.5, 1].entries()) {
      const store = new WorkStore(join(tmp.root, 'work-' + i + '.sqlite'));
      try {
        const o = new Outreach(store, 0, () => draw);
        const muse = (45 + 45 * draw) * min, gap = (25 + 10 * draw) * min;
        assert.equal(o.eligible(0, true), true, 'no previous outreach');
        assert.equal(o.eligible(muse - 1, false), false);
        assert.equal(o.eligible(muse, false), true);
        let at = muse;
        o.finished(at, true, true);
        o.finished(at + 9 * min, false, false); // a fixed node does not replace the outreach timestamp
        assert.equal(o.eligible(at + gap * 2 - 1, true), false);
        assert.equal(o.eligible(at + gap * 2, true), true);
        assert.equal(new Outreach(store, at + 10 * min, () => 0).eligible(at + gap * 2 - 1, true), false);
        at += 9 * min;
        o.saveUserMessage(at)?.();
        o.finished(at, true, true);
        for (let misses = 1; misses <= 6; misses++) {
          const wait = Math.min(240 * min, muse * 2 ** misses);
          const itemWait = Math.min(240 * min, gap * 2 ** misses);
          assert.equal(o.eligible(at + itemWait - 1, true), false);
          assert.equal(o.eligible(at + itemWait, true), true);
          assert.equal(o.eligible(at + wait - 1, false), false);
          assert.equal(o.eligible(at + wait, false), misses < 2);
          assert.deepEqual(o.unanswered(at + wait), { count: misses, sinceMs: wait });
          at += wait; o.finished(at, true, true);
        }
        const afterCommit = o.saveUserMessage(at + 10 * min);
        assert.ok(o.unanswered(at + 10 * min));
        assert.equal(afterCommit?.(), 10 * min);
        assert.equal(o.saveUserMessage(at + 11 * min)?.(), undefined);
        assert.equal(o.unanswered(at + 11 * min), undefined);
        assert.equal(o.eligible(at + muse, false), true);
      } finally { store.close(); }
    }
  } finally { tmp.cleanup(); }
});

test('two unanswered ordinary messages pause musing, not stories, and a long return resets misses', async () => {
  const f = life(new Date(2026, 11, 8, 23, 59).getTime());
  try {
    f.work.setOwnTimeLevel('off'); await f.here();
    f.tick(45 * min); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /现在 凌晨，星期三/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /还没回/);
    const prompt = f.factory.opened.at(-1)!.rolePrompt ?? '';
    assert.match(prompt, /时间是用户设备的本地时间/);
    assert.doesNotMatch(prompt, /还不睡呀|一晚最多一次/);
    f.tick(90 * min); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /连续 1 次/);
    f.tick(4 * hour); assert.equal(f.factory.inputs.length, 3);
    f.share(); f.tick(); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /连续 2 次/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /窗口一直开着|还在不在/);
    f.work.reportPresence('away'); f.tick(3 * hour); await f.here();
    f.tick(45 * min); await f.finishMain();
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /还没回/);
  } finally { await f.close(); }
});

test('pending items survive restart until told or expired, and new arcade records replace only untold records for that game', () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root, 'work.sqlite'));
  try {
    const o = new Outreach(store, 0, () => 0);
    o.add('one', { kind: 'own-time', at: new Date(0), summary: 'one' });
    o.add('previously-told', { ...arcadeItem, at: new Date(1) });
    store.transaction(() => store.tellPendingItem('previously-told'));
    o.add('old-score', { ...arcadeItem, at: new Date(2) });
    o.add('other-game', { ...arcadeItem, at: new Date(3), game: 'leek-loop' });
    o.add('new-score', { ...arcadeItem, at: new Date(4), score: 60 });
    const reopened = new Outreach(store, 4, () => 0);
    assert.equal(reopened.next(4)?.id, 'one');
    store.transaction(() => o.finishShare(o.next(4)!));
    assert.equal(reopened.next(4), undefined, 'personal records are never ordinary outreach');
    assert.deepEqual(store.pendingItems<{ id: string }>().map(i => i.id), ['one', 'previously-told', 'other-game', 'new-score']);
    assert.equal(o.next(72 * hour + 3), undefined);
    assert.equal(o.next(72 * hour + 4), undefined);
    assert.deepEqual(store.pendingItems<{ id: string }>().map(i => i.id), ['other-game','new-score']);
  } finally { store.close(); tmp.cleanup(); }
});

test('every own-time summary is logged and becomes one pending item', async () => {
  const f = life();
  try {
    await f.here();
    const summaries = ['整理了一点。', '看完了。', '画了外壳，试试这个弧线吧。'];
    for (const [i, summary] of summaries.entries()) {
      f.tick([1, 2, 11][i]! * hour);
      await f.finishSpeechIfRunning(); f.tick();
      await f.finishOwn(summary);
      const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
      try {
        const run = store.ownTimeRuns().at(-1)!;
        assert.equal(readFileSync(run.files![0]!, 'utf8'), summary);
        assert.equal(store.pendingItems().length, i + 1);
        assert.deepEqual(store.pendingItems<{ id: string }>().find(item => item.id === run.id),
          { id: run.id, kind: 'own-time', at: f.now(), summary, projects: [] });
      } finally { store.close(); }
    }
  } finally { await f.close(); }
});

test('own-time detects new and changed folders even without write-tool records and skips reading and logs', async () => {
  const f = life();
  const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
  try {
    const studio = 'state/companion-workspace/studio/';
    const previous = join(f.tmp.dir(studio + 'existing'), 'song.wav');
    const fixed = join(f.tmp.dir(studio + 'unchanged'), 'note.md');
    for (const path of [previous, fixed]) writeFileSync(path, 'before');
    await f.here(); await f.advanceIdle(hour);
    await f.own();
    const future = new Date(Date.now() + hour);
    writeFileSync(previous, 'external shell output');
    utimesSync(previous, future, future);
    writeFileSync(join(f.tmp.dir(studio + 'new'), 'song.wav'), 'external shell output');
    writeFileSync(join(f.tmp.dir(studio + 'reading'), 'bookmark.md'), 'note');
    writeFileSync(join(f.tmp.dir(studio + 'log'), 'other.md'), 'log');
    await f.finishOwn('第一份小结');
    const [first] = store.ownTimeRuns();
    assert.equal(first!.files?.length, 1, 'only the summary log is present in run.files');
    assert.deepEqual(store.pendingItem<{ projects: unknown }>(first!.id)?.projects,
      [{ name: 'existing', created: false }, { name: 'new', created: true }]);
    f.tick(25 * min);
    await f.finishMain('NO_REPLY');
    const material = f.factory.inputs.at(-1)!.text;
    assert.ok(material.includes('涉及 studio/existing/：接着做的，这次当作头一回介绍。'));
    for (const name of ['new', 'reading', 'log', 'unchanged']) assert.ok(!material.includes('涉及 studio/' + name + '/'));
    assert.equal(store.life('told-projects'), undefined);
    f.tick(25 * min); await f.finishMain('[作品](studio/new/song.wav)');
    assert.match(f.factory.inputs.at(-1)!.text, /涉及 studio\/new\/：新做的/);
    assert.deepEqual(store.life('told-projects'), { new: f.now() });
    await f.advanceIdle(70 * min); await f.own();

    writeFileSync(join(f.tmp.dir(studio + 'reading'), 'bookmark.md'), 'reading only');
    await f.finishOwn('只读了资料');
    assert.deepEqual(store.pendingItem<{ projects: unknown }>(store.ownTimeRuns().at(-1)!.id)?.projects, []);
    f.tick(50 * min); await f.finishMain('NO_REPLY');
    assert.match(f.factory.inputs.at(-1)!.text, /只读了资料/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /涉及 studio/);
  } finally { store.close(); await f.close(); }
});

test('merge overnight updates only for the selected project and keep other work available', () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root, 'work.sqlite'));
  try {
    const o = new Outreach(store, 0, () => 0);
    o.add('expired', { kind: 'own-time', at: new Date(0), summary: 'old', projects: [{ name: 'expired', created: true }] });
    const now = 72 * hour;
    assert.equal(o.next(now), undefined);
    const item = { kind: 'own-time', at: new Date(now), summary: '还没有打开' } as const;
    o.add('first', { ...item, projects: [{ name: 'fm', created: true }] });
    o.add('next', { ...item, at:new Date(now+hour), summary:'打开检查过了，新增四色', projects: [{ name: 'fm', created: false }, { name: 'constructor', created: false }] });
    const first = o.next(now+hour)!;
    assert.deepEqual(first.ids, ['first', 'next']);
    assert.equal(first.item.previous?.[0]?.summary, '还没有打开');
    assert.equal(first.item.summary, '打开检查过了，新增四色');
    assert.deepEqual(first.item.projects, [{ name: 'fm', created: true }]);
    assert.throws(() => store.transaction(() => { o.finishShare(first); throw new Error('rollback'); }), /rollback/);
    assert.deepEqual(o.next(now+hour)?.ids, first.ids);
    o.add('later', {...item, at:new Date(now+hour+1), summary:'刚刚又改了',projects:[{ name:'fm',created:false }]});
    const studio = join(tmp.root, 'studio');
    store.transaction(() => {
      o.finishShare(first);
      o.shown(studio,'[调频网](studio/fm/index.html)',[],now+hour,now+hour+2);
    });
    const next = o.next(now+hour+3)!;
    assert.equal(next.project, 'constructor');
    assert.equal(next.item.projects![0]!.lastMention, undefined);
    o.finishShare(next);
    assert.deepEqual(o.next(now+hour+3)?.item.projects, [{name:'fm',created:false,lastMention:new Date(now+hour+2)}]);
    o.shown(studio,'', [join(studio,'fm','report.pdf')],now+hour+4,now+hour+5);
    assert.equal(o.next(now+hour+6), undefined);
    assert.deepEqual(store.life('told-projects'), {fm:now+hour+5});
  } finally { store.close(); tmp.cleanup(); }
});

test('speaking first hands off one oldest item, retries failures and stops, and consumes silent returns', async () => {
  const f = life();
  try {
    f.work.setOwnTimeLevel('off');
    f.share('画了鸟');
    f.share('画了猫', f.now() - 1);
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
    const greeting = await started('greeting', /招呼/, /画了猫|画了鸟/);
    assert.equal(greeting.pendingItemId, undefined);
    f.factory.pending.get(main)!.reject(new Error('fixture failure'));
    await f.work.wait(main);
    assert.equal(f.work.getRun(greeting.id).status, 'failed');
    f.tick(5 * min);
    const stopped = await started('outreach', /画了猫/, /画了鸟/);
    assert.ok(stopped.pendingItemId);
    await f.work.stop(main);
    assert.equal(f.work.getRun(stopped.id).status, 'stopped');
    f.tick(25 * min - 1); assert.equal(f.work.snapshot().runs.length, 2);
    f.tick(1);
    const failed = await started('outreach', /画了猫/, /画了鸟/);
    f.factory.pending.get(main)!.reject(new Error('outreach failed'));
    await f.work.wait(main);
    assert.equal(f.work.getRun(failed.id).status, 'failed');
    f.tick(25 * min);
    const noReply = await started('outreach', /画了猫/, /画了鸟/);
    assert.equal(noReply.pendingItemId, stopped.pendingItemId);
    await f.finishMain('NO_REPLY');
    assert.equal(f.work.getRun(noReply.id).result, '');
    await f.restart(); f.work.reportPresence('here'); f.tick(25 * min);
    const empty = await started('outreach', /画了鸟/, /画了猫/);
    assert.ok(empty.pendingItemId && empty.pendingItemId !== stopped.pendingItemId);
    await f.finishMain('');
    assert.equal(f.work.getRun(empty.id).status, 'returned');
    f.tick(45 * min - 1); assert.equal(f.work.snapshot().runs.length, 5);
    f.tick(1);
    const musing = await started('outreach', /没什么特别的事/, /画了猫|画了鸟/);
    assert.equal(musing.pendingItemId, undefined);
    await f.finishMain();
  } finally { await f.close(); }
});

test('presence uses the local 05:00 day boundary, greets after three hours and drops a greeting when user leaves again', async () => {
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
    f.work.reportPresence('away'); f.tick(3 * hour - 1);
    f.work.reportPresence('here'); f.tick();
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 2);
    await f.finishSpeechIfRunning();
    f.work.reportPresence('away'); f.tick(3 * hour);
    const msg = await f.work.send(f.main(), '先回我');
    f.tick(3000); await until(() => f.factory.pending.has(f.main()));
    f.work.reportPresence('here'); f.tick();
    assert.equal(f.work.snapshot().runs.at(-1)?.id, msg.runId);
    f.work.reportPresence('away');
    await f.finishMain(); f.tick();
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 2);
    f.tick(3 * hour);
    f.work.reportPresence('here'); f.tick(); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /离开了几个小时/);
    await f.restart();
    f.tick(12 * hour);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 3);
  } finally { await f.close(); }
});

test('a visible pet earns time and allows outreach, hiding both starts a real absence', async () => {
  const f = life();
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.tick(min);
    f.work.reportPresence('away');
    f.share();
    f.work.reportPresence('pet');
    f.tick(4 * min - 1);
    assert.equal(f.work.snapshot().runs.length, 1, 'room cooldown still applies');
    f.work.typing({draft:true});
    f.tick(1);
    assert.equal(f.work.snapshot().runs.length, 1, 'draft wins');
    f.work.reportPresence('away');
    f.work.typing({draft:false});
    f.tick();
    assert.equal(f.work.snapshot().runs.length, 1, 'hidden pet cannot send');
    f.work.reportPresence('pet');
    f.tick();
    await f.finishMain('画了一只猫。');
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'outreach');
    assert.match(f.factory.inputs.at(-1)!.text, /消息会送到 fufu/);
    assert.match(f.factory.inputs.at(-1)!.text, /画了猫/);
    f.work.reportPresence('away');
    f.tick(3 * hour);
    const db = new WorkStore(join(f.dataDir, 'work.sqlite'));
    try { assert.equal(db.life<{togetherMs:number}>('presence')?.togetherMs, 5 * min); }
    finally { db.close(); }
    f.work.reportPresence('here');
    f.tick();
    await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'greeting');
  } finally { await f.close(); }
});

test('eight hours with fufu count towards activities and still earn a contextual room greeting', async () => {
  const f = life();
  try {
    f.work.setOwnTimeLevel('low'); // First threshold at three hours with this fixture's draw.
    await f.here();
    f.tick(10 * min);
    f.work.reportPresence('pet');
    await f.advanceIdle(3 * hour - 10 * min - 1);
    assert.equal(f.ownRuns().length, 0);
    f.tick(1);
    const own = await f.own();
    assert.match(f.factory.inputs.find(i => i.id === own.id)!.text, /房间已收起/);
    await f.finishOwn();
    await f.advanceIdle(5 * hour + 10 * min);
    f.work.reportPresence('here');
    f.tick();
    await f.finishMain('回到房间啦。');
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 2);
    assert.match(f.factory.inputs.at(-1)!.text, /离开房间8 小时.*8 小时.*通过 fufu 陪着/);
    f.work.reportPresence('here');
    f.tick();
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, 2);
    assert.equal(f.ownRuns().length, 1);
    const db = new WorkStore(join(f.dataDir, 'work.sqlite'));
    try { assert.equal(db.life<{togetherMs:number}>('presence')?.togetherMs, 8 * hour + 10 * min); }
    finally { db.close(); }
  } finally { await f.close(); }
});

test('desktop returns count immediately but only greet after five uninterrupted seconds',async()=>{
  const f=life();
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.work.reportPresence('pet');
    await f.advanceIdle(3*hour);
    f.work.reportPresence('here',false,true);
    f.tick(4999);
    assert.equal(f.work.snapshot().runs.filter(run=>run.trigger==='greeting').length,1);
    f.work.reportPresence('pet');
    await f.advanceIdle(3*hour);
    f.work.reportPresence('here',false,true);
    f.tick(4999);
    assert.equal(f.work.snapshot().runs.filter(run=>run.trigger==='greeting').length,1);
    f.tick(1);
    await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger,'greeting');
    assert.equal(f.work.companionTime('0001-01-01','9999-12-31').totalMs,6*hour+9999);
  } finally {await f.close();}
});

test('room greetings use time away from the room while activities use time away from both surfaces', () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root, 'work.sqlite'));
  try {
    const at = +new Date(2026, 11, 8, 8);
    const p = new Presence(store, at);
    p.report('here', at);
    p.report('pet', at + 2*min);
    p.report('away', at + 47*min);
    assert.equal(p.awayMs(at + 2*hour), 73*min);
    p.report('pet', at + 2*hour);
    assert.equal(p.awayMs(at + 3*hour), 0);
    assert.deepEqual(p.report('here', at + 3*hour + 2*min),
      {awayMs:3*hour, firstToday:false, petMs:107*min});
    p.report('away', at + 4*hour);
    assert.equal(p.report('here', at + 7*hour - 1), undefined);
    assert.equal(p.togetherMs(at + 7*hour - 1), 4*hour - 73*min);
  } finally { store.close(); tmp.cleanup(); }
});

test('repeated reports count once, a hidden pet earns nothing and a visible pet crosses the 05:00 boundary', () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root, 'work.sqlite'));
  try {
    const at = new Date(2026, 11, 8, 4, 30).getTime();
    const p = new Presence(store, at);
    p.report('here', at);
    p.report('pet', at + 10 * min);
    p.report('pet', at + 12 * min);
    p.report('away', at + 15 * min);
    assert.equal(p.togetherMs(at + 15 * min), 15 * min);
    p.report('pet', at + 25 * min);
    p.tick(at + 29 * min);
    assert.equal(p.togetherMs(at + 29 * min), 19 * min);
    p.tick(at + 33 * min, true);
    assert.equal(p.togetherMs(at + 33 * min), 3 * min);
    assert.equal(p.here, false);
    assert.equal(p.awayMs(at + 33 * min), 0);
    const reopened = new Presence(store, at + 35 * min);
    reopened.tick(at + hour);
    assert.equal(reopened.togetherMs(at + hour), 3 * min);
    assert.equal(reopened.petVisible, false);
  } finally { store.close(); tmp.cleanup(); }
});

test('outreach waits for presence, interactions and every focus phase; delayed reply stays private', async () => {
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
    assert.doesNotMatch(f.factory.environments[0]!.text, /才回我/);
    f.tick(2 * min);
    await f.say('第二条');
    assert.doesNotMatch(f.factory.environments[1]!.text, /才回我/);
    const worker = f.work.delegate('w', 'work', f.tmp.dir('project'));
    await until(() => f.factory.pending.has(worker.sessionId));
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId); await f.work.wait(f.main());
    f.share();
    const events = f.factory.opened.findLast(o => o.id === f.main())!.onEvent;
    f.tick(3 * min - 1);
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
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-start');
    command('skip'); f.tick(); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-rest');
    f.tick(20 * min);
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-rest');
    command('end'); f.tick(); await f.finishMain();
    f.tick(3 * min - 1);
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-end');
    f.tick(1);
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'outreach');
    assert.equal(f.factory.opened.findLast(o => o.id === f.main())?.speakingFirst, true);
    await f.finishMain('画了一只猫。');
    assert.match(f.factory.inputs.at(-1)!.text, /画了猫/);
  } finally { timer.close(); await f.close(); }
});

test('outreach is blocked by queued or active workers even with worker notifications disabled', async () => {
  for (const maxWorkers of [0, 1]) {
    const f = life(undefined, { maxWorkers, notifyCompanion: false });
    try {
      f.work.setOwnTimeLevel('off');
      await f.here();
      const task = f.work.delegate('w', 'work', f.tmp.dir('project'));
      assert.equal(f.work.getRun(task.runId).status, maxWorkers ? 'running' : 'queued');
      f.share();
      f.tick(5 * min);
      assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'outreach').length, 0);
      if (maxWorkers) {
        await until(() => f.factory.pending.has(task.sessionId));
        f.factory.finish(task.sessionId); await f.work.wait(task.sessionId);
      } else f.work.cancelQueued(task.sessionId, task.runId);
      f.tick();
      assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'outreach');
      await f.finishMain();
    } finally { await f.close(); }
  }
});

test('outreach waits three minutes after a user message or a worker report but reports do not reset the item interval', async () => {
  const f = life();
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    const main = f.main();
    f.tick(2 * min);
    await f.work.send(main, '我的话'); f.tick(3000);
    await f.finishMain(''); // isolate the user timestamp
    f.share();
    f.tick(3 * min - 3001);
    assert.equal(f.work.snapshot().runs.some(r => r.trigger === 'outreach'), false);
    f.tick(1); await f.finishMain('NO_REPLY');
    f.share();
    f.tick(24 * min);
    const worker = f.work.delegate('w', 'work', f.tmp.dir('project'));
    await until(() => f.factory.pending.has(worker.sessionId));
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId); await f.work.wait(main);
    f.tick(3 * min - 1);
    assert.equal(f.work.snapshot().runs.at(-1)?.source, 'notification');
    f.tick(1);
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'outreach');
    await f.finishMain();
  } finally { await f.close(); }
});

test('greetings expire at one minute and an accepted user message supersedes one', async () => {
  for (const delay of [59_999, 60_000]) {
    const f = life();
    try {
      f.work.reportPresence('here'); f.tick(delay);
      assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'greeting').length, Number(delay < min));
      await f.finishSpeechIfRunning();
    } finally { await f.close(); }
  }
  const f = life();
  try {
    f.work.reportPresence('here');
    await f.say('我回来啦');
    f.tick(3000);
    assert.equal(f.work.snapshot().runs.length, 1);
  } finally { await f.close(); }
});

test('a missing model, leaving, or a minute of busy chat drops fixed lines without replay', async () => {
  let configured: typeof model | undefined;
  const f = life(undefined, {configured: () => configured});
  const timer = new Pomodoro(f.dataDir,f.now,Infinity,c => f.work.focusChanged(c.state,c.node));
  const command = (action:string) => timer.command({ action, owner:'window',phaseId:timer.snapshot().phase?.id,settings:{rounds:2} });
  try {
    f.work.setOwnTimeLevel('off');
    f.work.reportPresence('here'); command('attach'); command('start'); command('end');
    configured = model; f.tick(1000);
    assert.equal(f.work.snapshot().runs.length,0);
    await f.work.send(f.main(),'等我一下'); f.tick(3000);
    command('start'); f.tick(min); await f.finishMain(); f.tick();
    assert.equal(f.work.snapshot().runs.length,1);
    command('skip'); f.work.reportPresence('away'); f.tick(1000); f.work.reportPresence('here'); f.tick();
    assert.equal(f.work.snapshot().runs.length,1);
    command('end'); f.tick(min-1); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger,'focus-end');
  } finally { timer.close(); await f.close(); }
});

test('coming back during a running focus phase gets no greeting', async () => {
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

test('focus progress keeps seconds only under a minute and rounds remaining minutes up', () => {
  const focus = { id:'phase', kind:'work' as const, round:1, rounds:4, durationMs:25 * min, paused:false };
  const line = (elapsed: number) => environmentLine({ now:new Date(), here:true, petVisible:false,
    focus:{ ...focus, remainingMs:focus.durationMs - elapsed } });
  assert.match(line(0), /刚开始专注，第 1\/4 轮，25 分钟/);
  assert.match(line(8 * min + 12_000), /专注中，第 1\/4 轮，已过 8 分钟，剩 17 分钟/);
  assert.match(line(25 * min - 12_000), /已过 24 分钟，剩 12 秒/);
  assert.match(line(min), /已过 1 分钟，剩 24 分钟/);
});

test('focus context follows the current phase and only the closing turn sees the settled group', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, rounds = 4) => timer.command({
    action, owner: 'window', phaseId: timer.snapshot().phase?.id, settings: { work: 25, rounds },
  });
  const last = () => f.factory.inputs.at(-1)!.text;
  try {
    f.work.setOwnTimeLevel('off');
    command('attach'); command('start', 1);
    f.tick(25 * min); command('tick'); // Previous set before returning to the window.
    await f.here();
    command('start'); f.tick(); await f.finishMain();
    assert.match(last(), /我们刚刚开始一起专注了/);
    assert.doesNotMatch(last(), /第 1\/4 轮|25 分钟/);
    f.tick(12_000); command('pause');
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /专注暂停，第 1\/4 轮，已过 12 秒/);
    command('resume'); command('skip'); f.tick(); await f.finishMain();
    assert.match(last(), /才刚开始.*跳过了余下的专注，开始休息/);
    assert.doesNotMatch(last(), /12 秒/);
    f.tick(5_000); command('tick'); await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /第 1 轮专注 12 秒后跳过，休息中/);
    command('skip'); f.tick(6000); command('end'); f.tick(); await f.finishMain();
    assert.match(last(), /提前结束.*才刚开始/);
    assert.doesNotMatch(last(), /今天一起|25 分钟/);
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /专注|休息|跳过/);
  } finally { timer.close(); await f.close(); }
});

test('a deadline wins over a simultaneous skip, while a skipped final round is not completion', async () => {
  for (const elapsed of [12_000, 25 * min]) {
    const f = life();
    const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
    const command = (action: string) => timer.command({
      action, owner: 'window', phaseId: timer.snapshot().phase?.id, settings: { rounds: 1 },
    });
    try {
      f.work.setOwnTimeLevel('off');
      await f.here();
      command('attach'); command('start'); f.tick(); await f.finishMain();
      f.tick(elapsed); command('skip'); f.tick(); await f.finishMain();
      const line = f.factory.inputs.at(-1)!.text;
      assert.match(line, elapsed === 12_000 ? /跳过了最后一轮.*才刚开始/ : /这组只有一轮，我们完整做完了/);
      assert.match(line, /不复述数字/);
    } finally { timer.close(); await f.close(); }
  }
});

test('a natural first break and a later skipped round keep distinct facts without another break message', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string) => timer.command({
    action, owner: 'window', phaseId: timer.snapshot().phase?.id,
    settings: { rounds: 3, longEnabled: true, longEvery: 2 },
  });
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    command('attach'); command('start'); f.tick(); await f.finishMain();
    f.tick(25 * min); command('skip'); f.tick(); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text, /完成了本轮专注，开始休息/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /分钟/);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /第 1 轮完成，休息中，剩 5 分钟/);
    command('skip'); f.tick(12_000); command('skip'); f.tick();
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /第 2 轮.*12 秒后跳过，长休息中/);
    command('skip'); f.tick(25 * min); command('tick'); f.tick(); await f.finishMain();
    const end = f.factory.inputs.at(-1)!.text;
    assert.match(end, /最后一轮到点，这组专注结束了/);
    assert.doesNotMatch(end, /完成了全部|分钟/);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'focus-rest').length, 1);
  } finally { timer.close(); await f.close(); }
});

test('focus counts actual work across pauses and skips, five minutes unlocks at most one start', async () => {
  const f = life(), transitions: (string | undefined)[] = [];
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => { transitions.push(c.node?.kind); f.work.focusChanged(c.state, c.node); });
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    await f.here(); await f.say();
    command('attach'); command('start', { settings: { work: 60, rest: 10, rounds: 3 } });
    f.tick();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-start');
    await f.finishMain('NO_REPLY');
    f.tick(2 * min); command('pause'); f.tick(20 * min);
    command('resume'); command('skip'); f.tick(); await f.finishMain();
    f.tick(2 * min); command('skip');
    f.tick(3 * min - 1); command('tick'); f.tick();
    assert.equal(timer.snapshot().group?.workedMs, 5 * min - 1);
    assert.equal(f.work.snapshot().activity.running, false);
    f.tick(1); command('tick'); f.tick(); await f.finishOwn('during focus');
    assert.equal(f.ownRuns().length, 1);
    command('pause'); command('resume');
    assert.deepEqual(transitions.slice(-2), [undefined, undefined]);
    const msg = await f.work.send(f.main(), '在专注时问一句'); f.tick(3000);
    await until(() => f.factory.pending.has(f.main()));
    command('skip'); command('skip'); command('end');
    assert.deepEqual(transitions.slice(-3), ['rest', 'work', 'end']);
    assert.equal(f.work.snapshot().runs.at(-1)?.id, msg.runId);
    await f.finishMain(); f.tick(); await f.finishMain();
    assert.deepEqual(f.work.snapshot().runs.flatMap(r => r.trigger?.startsWith('focus-') ? [r.trigger] : []), ['focus-start', 'focus-rest', 'focus-end']);
    assert.match(f.factory.inputs.at(-1)!.text, /提前结束.*还没到一半/);
  } finally { timer.close(); await f.close(); }
});

test('only outreach carries pending items, never a greeting or any fixed focus line', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    f.share();
    await f.here();
    assert.equal(f.work.getRun(f.work.snapshot().runs.at(-1)!.id).pendingItemId, undefined);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /画了猫|画了鸟/);
    command('attach'); command('start', { settings: { work: 99, rounds: 3, longEnabled: true, longEvery: 1, longRest: 99 } });
    f.tick(); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.pendingItemId, undefined);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /画了猫|画了鸟/);
    f.tick(5 * min); command('tick'); f.tick(); await f.finishOwn('画了图，来看图。');
    command('skip'); f.tick(); await f.finishMain('NO_REPLY');
    assert.equal(timer.snapshot().phase?.kind, 'longRest');
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /画了猫|来看图/);
    assert.equal(f.work.snapshot().runs.at(-1)?.pendingItemId, undefined);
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
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /来看图|画了猫/);
    assert.equal(f.work.snapshot().runs.at(-1)?.pendingItemId, undefined);
    assert.deepEqual(f.work.snapshot().runs.flatMap(r => r.trigger?.startsWith('focus-') ? [r.trigger] : []), ['focus-start', 'focus-rest', 'focus-end']);
    f.tick(5 * min); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'outreach');
    assert.match(f.factory.inputs.at(-1)!.text, /画了猫/);
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /来看图/);
  } finally { timer.close(); await f.close(); }
});

// Isolate the existing 80 → 90 → … → 130 chat timeline from the game bot.
const handheldScores = async ({ rounds }: HandheldRound) => ({score:80 + Math.ceil(rounds/2) * 10});

test('her personal records wait for one user chat, including when she was already ahead', async t => {
  t.mock.method(Handheld.prototype, 'run', handheldScores);
  const f = life();
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    await f.work.playArcade({herPlay:true});
    f.work.playArcade({game:'leek-loop', score:60});
    await f.work.playArcade({herPlay:true});
    f.tick(5*min);
    assert.equal(f.work.snapshot().runs.length,1);
    await f.restart(); await f.say();
    const input = f.factory.environments.at(-1)!.text;
    assert.match(input,/葱葱蛇.*刷新了自己的纪录.*90 分.*60 分/);
    assert.equal(input.match(/小游戏/g)?.length,1);
    await f.say(); assert.doesNotMatch(f.factory.environments.at(-1)!.text,/小游戏/);
  } finally { await f.close(); }
});

test('a live board updates the losing score, cancels a tied lead and dates later highs separately', async t => {
  t.mock.method(Handheld.prototype, 'run', handheldScores);
  const f = life();
  try {
    await f.here();
    f.work.playArcade({game:'leek-loop', score:100});
    f.tick(5000); await f.work.playArcade({herPlay:true});
    f.tick(10000); await f.finishMain();
    assert.match(f.factory.inputs.at(-1)!.text,/对方打了 100 分，超过了我的最高 80 分/);
    f.work.playArcade({game:'leek-loop',score:120});
    for (let n=1; n<=10; n++) await f.work.playArcade({herPlay:true});
    f.work.playArcade({game:'leek-loop',score:130});
    f.tick(15000);
    assert.equal(f.work.snapshot().runs.filter(r=>r.trigger==='arcade').length,1);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text,/葱葱蛇.*我超过了对方.*打平.*130 分/);
    f.work.playArcade({game:'beat-wing', score:57});
    f.work.reportPresence('away'); f.tick(24*hour);
    f.work.playArcade({game:'beat-wing',score:100});
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text,/12 月 8 日.*音浪飞行.*对方最高 100 分（12 月 9 日/);
  } finally { await f.close(); }
});

test('a lead waits 15s, takes the highest score without restarting, and leaves unanswered timing alone', async () => {
  const f = life();
  const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
  try {
    await f.here();
    f.share('画了鸟');
    f.tick(5 * min); await f.finishMain('我的新纪录');
    const timing = store.life('outreach');
    const play = (score: number) => f.work.playArcade({ game: 'beat-wing', score });
    play(57); f.tick(10_000); play(82); play(77);
    f.tick(4999);
    assert.equal(f.work.snapshot().runs.length, 2);
    f.tick(1); await f.finishMain('不服，等着！');
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'arcade');
    assert.equal(f.factory.opened.at(-1)?.speakingFirst, true);
    const input = f.factory.inputs.at(-1)!.text;
    assert.match(input, /音浪飞行.*对方打了 82 分，超过了我的最高 50 分/);
    assert.doesNotMatch(input, /对方还没回|还在不在|不用报比分|只发个表情/);
    assert.deepEqual(store.life('outreach'), timing);
    play(103); f.tick(20_000);
    assert.equal(f.work.snapshot().runs.length, 3);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /音浪飞行.*对方最高 103 分/);
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /对方超过了我/);
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /音浪飞行/);
  } finally { store.close(); await f.close(); }
});

test('a tie during model startup cancels the pending request and preserves the score for chat', async t => {
  t.mock.method(Handheld.prototype, 'run', handheldScores);
  const f = life();
  try {
    await f.here();
    // The score is now asynchronous. Keep model startup pending until it lands.
    const open = f.factory.open.bind(f.factory);
    t.mock.method(f.factory, 'open', async (args: Parameters<typeof open>[0]) => {
      await setImmediate();
      return open(args);
    });
    f.work.playArcade({game:'leek-loop',score:80});
    f.tick(15_000);
    assert.equal(f.work.snapshot().runs.at(-1)?.status, 'running');
    await f.work.playArcade({herPlay:true});
    await f.work.wait(f.main());
    assert.equal(f.factory.inputs.length,1, 'only the earlier greeting reached the model');
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text,/葱葱蛇.*打平.*80/);
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text,/葱葱蛇/);
  } finally { await f.close(); }
});

test('a new leader resets the wait, can speak beside a worker and survives a draft until the last millisecond', async t => {
  t.mock.method(Handheld.prototype, 'run', handheldScores);
  const f = life();
  try {
    await f.here();
    const worker = f.work.delegate('w', 'work', f.tmp.dir('project'));
    f.work.playArcade({ game: 'leek-loop', score: 57 }); f.tick(14_000);
    await f.work.playArcade({ herPlay: true }); // 80
    f.tick(14_999);
    assert.equal(f.factory.inputs.filter(x => x.id === f.main()).length, 1);
    assert.equal(f.work.snapshot().runs.some(r => r.trigger === 'arcade'), false);
    f.work.typing({ draft: true }); f.tick(58_000);
    await f.work.playArcade({ herPlay: true }); // 90
    f.work.typing({ draft: false, clearedAt: f.now() }); f.tick(1999);
    assert.equal(f.work.snapshot().runs.some(r => r.trigger === 'arcade'), false);
    f.tick(1); await f.finishMain();
    assert.equal(f.work.getRun(worker.runId).status, 'running');
    assert.match(f.factory.inputs.at(-1)!.text, /我打了 90 分，超过了对方的最高 57 分/);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'arcade').length, 1);
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId); await f.work.wait(f.main());
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /葱葱蛇/);
  } finally { await f.close(); }
});

test('user chat wins the race at 15s and receives the lead only in its saved environment', async () => {
  const f = life();
  try {
    await f.here();
    f.work.playArcade({ game: 'beat-wing', score: 57 });
    f.tick(14_999);
    const text = '你猜猜刚才发生了啥';
    const { runId } = await f.work.send(f.main(), text);
    f.tick(1);
    assert.equal(f.work.getRun(runId).status, 'queued');
    f.tick(1999); await f.finishMain();
    assert.equal(f.work.getRun(runId).input, text);
    assert.equal(f.factory.inputs.at(-1)!.text, text);
    assert.match(f.factory.environments.at(-1)!.text, /音浪飞行.*对方超过了我.*我最高 50 分.*对方最高 57 分/);
    f.tick(16_000);
    assert.equal(f.work.snapshot().runs.some(r => r.trigger === 'arcade'), false);
    await f.restart(); await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /音浪飞行/);
  } finally { await f.close(); }
});

test('after 15s plus 60s the lead waits for one user turn even across restart and ordinary expiry', async () => {
  const f = life();
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.work.playArcade({ game: 'beat-wing', score: 57 });
    f.work.typing({ draft: true }); f.tick(15_000); f.tick(59_999);
    f.work.typing({ draft: false }); f.tick(1);
    assert.equal(f.work.snapshot().runs.length, 1);
    f.tick(3 * min);
    assert.equal(f.work.snapshot().runs.length, 1, 'no normal outreach for this score');
    await f.restart();
    f.tick(4 * 24 * hour);
    await f.here();
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /音浪飞行/);
    f.tick(3 * min); await f.finishSpeechIfRunning();
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /音浪飞行/);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /12 月 8 日.*音浪飞行.*57 分/);
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /音浪飞行/);
  } finally { await f.close(); }
});

test('focus blocks arcade speech, and stopping an attempt never replays it', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  try {
    f.work.setOwnTimeLevel('off'); await f.here();
    timer.command({ action: 'attach', owner: 'window' });
    timer.command({ action: 'start', owner: 'window', settings: {} }); f.tick(); await f.finishMain();
    f.work.playArcade({ game: 'leek-loop', score: 88 }); f.tick(15_000);
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-start');
    timer.command({ action: 'end', owner: 'window', phaseId: timer.snapshot().phase?.id });
    f.tick(); await f.finishMain();
    assert.doesNotMatch(f.factory.inputs.at(-1)!.text, /葱葱蛇/);
    f.tick(9999); assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-end');
    f.tick(1); await until(() => f.factory.pending.has(f.main()));
    await f.work.stop(f.main()); await f.work.wait(f.main()); f.tick(1000);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'arcade').length, 1);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /葱葱蛇.*88 分/);
  } finally { timer.close(); await f.close(); }
});

test('ordinary rounds and new records refresh only the next chat, and Miku can recheck the live board', async () => {
  const f = life();
  try {
    await f.here();
    const play = (score: number, floor: number) => f.work.playArcade({game:'echo-rush', score, floor});
    play(10, 1);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /回声突围.*我领先.*最近一局 10 分（第 1 层）/);
    play(450, 1);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /回声突围.*对方超过了我/);
    play(8220, 2);
    play(250, 1);
    f.tick(16_000);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'arcade').length, 0);
    await f.restart();
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /回声突围.*对方领先.*对方最高 8220 分（第 2 层）.*对方最近一局 250 分（第 1 层）/);
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /回声突围/);
    const lookup = companionTools(f.work).find(tool => tool.name === 'arcade_scores')!;
    assert.match(String(await lookup.execute({})), /回声突围.*8220 分.*250 分/);
  } finally { await f.close(); }
});

test('arcade chat keeps the best fighter run and the most recent room distinct', async () => {
  const f = life();
  try {
    await f.here();
    f.work.playArcade({ game: 'note-fighter', score: 70800, room: 20, difficulty: 2, outcome: 'win' });
    f.work.playArcade({ game: 'note-fighter', score: 285, room: 1, difficulty: 5, outcome: 'settle' });
    await f.restart();
    await f.say();
    const expected = /音符战士.*对方最高 70800 分（难度 2，第 5 章第 4 关，通关）.*对方最近一局 285 分（难度 5，第 1 章第 1 关，主动结算）/;
    assert.match(f.factory.environments.at(-1)!.text, expected);
    const lookup = companionTools(f.work).find(tool => tool.name === 'arcade_scores')!;
    assert.match(String(await lookup.execute({})), expected);
  } finally { await f.close(); }
});

test('an arcade delivery failure is recoverable without a duplicate or a lost lead', async () => {
  const f = life();
  const db = new DatabaseSync(join(f.dataDir,'work.sqlite'));
  const round = {game:'leek-loop', score:120, roundId:'retry-snake'};
  try {
    await f.here();
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON pending_items BEGIN SELECT RAISE(ABORT,'event failure'); END");
    assert.throws(() => f.work.playArcade(round), /event failure/);
    assert.equal(f.work.arcadeBoard().games[0]!.you.length, 1);
    db.exec('DROP TRIGGER fail_event');
    await f.restart();
    f.work.playArcade(round);
    assert.equal(f.work.arcadeBoard().games[0]!.you.length, 1);
    assert.equal(db.prepare("SELECT count(*) n FROM pending_items WHERE json_extract(body,'$.kind')='arcade'").get()?.n, 1);
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /葱葱蛇.*对方超过了我.*120 分/);
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /葱葱蛇/);
  } finally { db.close(); await f.close(); }
});

test('a delayed lead cannot reopen a score already seen in chat, even after a lost acknowledgement', async () => {
  const f = life();
  const db = new DatabaseSync(join(f.dataDir, 'work.sqlite'));
  const scores = new DatabaseSync(join(f.dataDir, 'arcade.sqlite'));
  try {
    await f.here();
    const first = {game:'leek-loop', score:120, roundId:'late'};
    db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON pending_items BEGIN SELECT RAISE(ABORT,'event failure'); END");
    assert.throws(() => f.work.playArcade(first), /event failure/);
    db.exec('DROP TRIGGER fail_event');
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /葱葱蛇.*120 分/);
    f.work.playArcade(first);

    const next = {game:'echo-rush', score:8220, floor:2, roundId:'lost-ack'};
    scores.exec("CREATE TRIGGER fail_ack BEFORE UPDATE OF pending ON scores BEGIN SELECT RAISE(ABORT,'ack failure'); END");
    assert.throws(() => f.work.playArcade(next), /ack failure/);
    scores.exec('DROP TRIGGER fail_ack');
    await f.say();
    assert.match(f.factory.environments.at(-1)!.text, /回声突围.*对方超过了我.*8220 分/);
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /葱葱蛇/);
    await f.restart();
    f.work.playArcade(next);
    await f.say();
    assert.doesNotMatch(f.factory.environments.at(-1)!.text, /回声突围/);
  } finally { scores.close(); db.close(); await f.close(); }
});

test('arcade best five, earlier tie first and record changes survive reboot', async t => {
  const tmp = temporary(), changes: Extract<PendingItem, { kind: 'arcade' }>[] = [];
  let time = 0, selection = 0;
  const start = () => new Arcade(tmp.root, item => changes.push(item), () => ++time, () => selection);
  let arcade = start();
  try {
    const games = arcade.board().games;
    t.mock.method(Handheld.prototype, 'run', async ({game,rounds}: HandheldRound) => ({
      score: [80,100,110,120,130,70][rounds]!,
      ...(game === 'echo-rush' && {floor:1}),
      ...(game === 'note-fighter' && {difficulty:1,room:1,outcome:'defeat'}),
    }));
    for (const [i, {id:game}] of games.entries()) {
      selection = (i + .5) / games.length;
      const first = (await arcade.play({ herPlay: true })).her!;
      const lo = 80;
      assert.deepEqual([first.game, first.score], [game, lo]);
      const progress = game === 'note-fighter' ? { difficulty: 1, room: 1, outcome: 'settle' } : {};
      arcade.play({ game, score: lo, ...progress }); // tie does not count
      for (let i = 0; i < 2; i++) arcade.play({ game, score: lo + 1, ...progress });
      for (const expected of [100,110,120,130,70])
        assert.equal((await arcade.play({herPlay:true})).her!.score, expected);
      const recordChange = changes.find(x => x.game === game && x.who === 'user');
      assert.deepEqual(recordChange?.beaten, { holder: 'her', score: lo });
      assert.ok(!Object.hasOwn(recordChange!, 'link'));
    }
    assert.ok(changes.some(c => (c as { who: string; beaten: { holder: string } }).who === 'her' && (c as { beaten: { holder: string } }).beaten.holder === 'user'));
    assert.ok(changes.some(c => (c as { who: string; beaten: { holder: string } }).who === 'her' && (c as { beaten: { holder: string } }).beaten.holder === 'her'));
    const board = arcade.board();
    for (const game of board.games) assert.equal(game.her.length, 5);
    assert.ok(board.games[0]!.you[0]!.at < board.games[0]!.you[1]!.at);
    assert.deepEqual(board.games[0]!.you.map(x => x.score), [81, 81, 80]);
    for (const score of [-1, 0.1, 1e8, '100']) assert.throws(() => arcade.play({ game: 'leek-loop', score }), /分数/);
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
    const rules = { dailyLimits: { normal: 3, low: 2 }, focusMinutes: 5 };
    assert.deepEqual(await get('/own-time'), { level: 'normal', ...rules });
    assert.deepEqual(await get('/own-time', { level: 'off' }), { level: 'off', ...rules });
    await assert.rejects(get('/own-time', { level: 'never' }));
    await assert.rejects(get('/presence', { state: 'here' }), /连接已失效/);
    await get('/listening', { file: 'a.mp3', title: 'Track', playing: true });
    await get('/listening', { file: '' });
    assert.equal((await get<{games: {you: unknown[]}[]}>('/arcade')).games[0]!.you.length, 0);
    const lookup = () => get<{settledGame?:string}>('/arcade?roundId=saved-round');
    assert.equal((await lookup()).settledGame, undefined);
    await get('/arcade', { game: 'leek-loop', score: 900, roundId: 'saved-round' });
    assert.equal((await lookup()).settledGame, 'leek-loop');
    assert.equal((await get<{games: {you: unknown[]}[]}>('/arcade')).games[0]!.you.length, 1);
    const fighter = { game: 'note-fighter', score: 70800, room: 20, difficulty: 2, outcome: 'win', roundId: 'concert' };
    await assert.rejects(get('/arcade', { ...fighter, room: 19 }), /正式成绩/);
    await get('/arcade', fighter);
    await assert.rejects(get('/arcade', { ...fighter, outcome: 'defeat' }), /同一对局/);
    await app.close();
    app = await startServer(config, factory);
    assert.deepEqual(await get('/own-time'), { level: 'off', ...rules });
    const board = await get<ArcadeBoard>('/arcade');
    const scores = board.games.find(g => g.id === 'note-fighter')!.you;
    assert.deepEqual(scores.map(({ at, ...result }) => result), [{ score: 70800, room: 20, difficulty: 2, outcome: 'win' }]);
    await app.close();
    const db = new DatabaseSync(join(dir, 'work.sqlite'));
    try { db.prepare("UPDATE life SET body='invalid json' WHERE id='own-time'").run(); }
    finally { db.close(); }
    unlinkSync(join(dir, 'arcade.sqlite'));
    app = await startServer(config, factory);
    assert.deepEqual(await get('/own-time'), { level: 'normal', ...rules });
    assert.deepEqual(app.work.snapshot().activity, { running: false, latest: undefined });
    assert.equal((await get<{games: {you: unknown[]}[]}>('/arcade')).games[0]!.you.length, 0);
  } finally { await app.close(); tmp.cleanup(); }
});


test('three own-time summaries trigger review with chronological dialogue and separately persisted cursors', async () => {
  const f = life(undefined, { personalMemory: true });
  try {
    await f.here(); await f.advanceIdle(hour);
    await setImmediate(); await f.advanceIdle(0); // let idle compaction and any musing finish
    await f.finishOwn('第一件作品');
    await f.say('在第一与第二件之间');
    for (const summary of ['第二件作品', '第三件作品']) {
      f.tick(summary === '第二件作品' ? 2 * hour : 11 * hour);
      await setImmediate(); f.tick();
      await f.finishSpeechIfRunning();
      f.tick();
      await f.finishOwn(summary);
    }
    f.tick(min);
    await until(() => f.factory.opened.some(o => o.memoryReview));
    const review = f.factory.opened.find(o => o.memoryReview)!;
    await until(() => f.factory.pending.has(review.id));
    const text = f.factory.inputs.find(i => i.id === review.id)!.text;
    assert.match(text, /自主活动】\n第一件作品[\s\S]*在第一与第二件之间[\s\S]*自主活动】\n第二件作品[\s\S]*自主活动】\n第三件作品/);
    assert.doesNotMatch(text, /（现在 /);
    f.factory.finish(review.id);
    await until(() => !!f.work.getSession(f.main()).memoryProgress?.ownTimeThrough);
    const progress = f.work.getSession(f.main()).memoryProgress!;
    assert.ok(progress.through && progress.through !== progress.ownTimeThrough);
    f.tick(min);
    assert.equal(f.factory.opened.filter(o => o.memoryReview).length, 1);
  } finally { await f.close(); }
});

test('round 2 #3: only outreach advances the pending-item interval across fixed speech and greetings', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  const store = new WorkStore(join(f.dataDir, 'work.sqlite'));
  try {
    f.work.setOwnTimeLevel('off');
    await f.here();
    f.share();
    f.tick(5 * min); await f.finishMain('NO_REPLY');
    const at = f.now();
    assert.equal(store.life<{ outreachAt: number }>('outreach')?.outreachAt, at);
    command('attach'); command('start', { settings: { work: 99, rest: 99, rounds: 2 } });
    f.tick(); await f.finishMain('专注开始。');
    assert.equal(store.life<{ outreachAt: number }>('outreach')?.outreachAt, at);
    command('skip'); f.tick(); await f.finishMain('休息一下。');
    assert.equal(store.life<{ outreachAt: number }>('outreach')?.outreachAt, at);
    command('end'); f.tick(); await f.finishMain('专注结束。');
    assert.equal(store.life<{ outreachAt: number }>('outreach')?.outreachAt, at);
    f.work.reportPresence('away');
    f.tick(6 * hour);
    f.share();
    f.tick(); // Present is the only missing condition.
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'outreach').length, 1);
    f.work.reportPresence('here');
    f.tick(); await f.finishMain('回来啦。');
    assert.equal(store.life<{ outreachAt: number }>('outreach')?.outreachAt, at);
    f.tick(5 * min - 1);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'outreach').length, 1);
    f.tick(1);
    assert.equal(f.work.snapshot().runs.filter(r => r.trigger === 'outreach').length, 2);
    await f.finishMain();
  } finally { store.close(); timer.close(); await f.close(); }
});



test('round 2 #6: a focus session has at most one own-time run; rest, pause and a worker hold it back', async () => {
  const f = life(undefined, { notifyCompanion: false });
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    await f.here();
    const worker = f.work.delegate('w', 'work', f.tmp.dir('project'));
    await until(() => f.factory.pending.has(worker.sessionId));
    command('attach'); command('start', { settings: { work: 99, rest: 99, rounds: 3 } });
    f.tick(); await f.finishMain('NO_REPLY');
    f.tick(); assert.equal(f.work.snapshot().activity.running, false, 'worker blocks a focus start');
    command('pause');
    f.factory.finish(worker.sessionId); await f.work.wait(worker.sessionId);
    f.tick(); assert.equal(f.work.snapshot().activity.running, false, 'pause blocks after worker returns');
    command('resume'); f.tick(5 * min); command('tick'); f.tick(); await f.finishOwn('work 1');
    f.tick(30 * min);
    assert.equal(f.work.snapshot().activity.running, false, 'no second start in the same work phase');
    command('skip'); f.tick(); await f.finishMain(); f.tick(30 * min);
    assert.equal(f.work.snapshot().activity.running, false, 'no start in rest');
    command('skip'); f.tick(); f.tick(30 * min);
    assert.equal(f.work.snapshot().activity.running, false, 'no second run in a later work round');
    assert.equal(f.ownRuns().length, 1);
    command('end'); f.tick(); await f.finishMain('NO_REPLY');
    command('start', { settings: { work: 99, rest: 99, rounds: 3 } });
    f.tick(); await f.finishMain('NO_REPLY');
    f.tick(5 * min); command('tick'); f.tick(); await f.finishOwn('next session');
    assert.equal(f.ownRuns().length, 2, 'a new focus session has its own run');
  } finally { timer.close(); await f.close(); }
});

test("round 2 #6: her own time still running when focus starts is that session's one run", async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const command = (action: string, extra = {}) => timer.command({ action, owner: 'window', phaseId: timer.snapshot().phase?.id, ...extra });
  try {
    await f.here(); await f.advanceIdle(hour);
    assert.equal(f.work.snapshot().activity.running, true, 'her own time started before focus');
    command('attach'); command('start', { settings: { work: 99, rest: 99, rounds: 3 } });
    f.tick(); await f.finishOwn('before focus');
    f.tick(); await f.finishMain('NO_REPLY');
    for (const step of ['work', 'rest', 'work']) {
      f.tick(30 * min); command('tick'); f.tick();
      assert.equal(f.work.snapshot().activity.running, false, 'no own-time run in the ' + step + ' phase');
      command('skip'); f.tick();
    }
    assert.equal(f.ownRuns().length, 1);
  } finally { timer.close(); await f.close(); }
});

test('round 2 #4: the real outreach completion rolls back the item mark when saving project mentions fails', async () => {
  const f = life();
  const path = join(f.dataDir, 'work.sqlite');
  const store = new WorkStore(path), db = new DatabaseSync(path);
  try {
    await f.here();
    await f.advanceIdle(hour); await f.own();
    writeFileSync(join(f.tmp.dir('state/companion-workspace/studio/project-one'), 'index.html'), '<p>new</p>');
    await f.finishOwn('做了一个网页。');
    const previous = store.life('told-projects');
    db.exec("CREATE TRIGGER fail_project_mention BEFORE INSERT ON life WHEN NEW.id='told-projects' BEGIN SELECT RAISE(ABORT,'round2 test fault'); END");
    f.tick(25 * min);
    await until(() => f.factory.pending.has(f.main()));
    const run = f.work.snapshot().runs.findLast(r => r.trigger === 'outreach')!;
    assert.ok(run.pendingItemId);
    f.factory.finish(f.main(), '[给你看](studio/project-one/index.html)');
    await until(() => !!f.work.snapshot().storageError);
    assert.match(f.work.snapshot().storageError!, /round2 test fault/);
    assert.equal(store.run(run.id).status, 'running', 'the failed completion was not persisted');
    assert.equal(store.pendingItem<{ told?: boolean }>(run.pendingItemId)?.told, undefined, 'no partial told mark');
    assert.deepEqual(store.life('told-projects'), previous);
  } finally { db.close(); store.close(); await f.close(); }
});

test('only visible time counts, reopens keep progress, day starts at 05:00 and reconnect does not reroll', () => {
  const tmp = temporary(), store = new WorkStore(join(tmp.root, 'work.sqlite'));
  try {
    const at = new Date(2026,11,8,2).getTime();
    let draws = 0;
    const p = new Presence(store, at, () => { draws++; return 1; });
    p.report('here', at); p.report('here', at + min, true);
    assert.equal(draws, 1);
    assert.equal(p.canShare(at + 10*min-1), false);
    assert.equal(p.canShare(at + 10*min), true);
    p.report('away', at + 13*min);
    p.tick(at + hour);
    assert.equal(p.togetherMs(at+hour), 13*min);
    p.report('here',at + 2*hour);
    p.tick(at + 2*hour + 2*min, true);
    const reopened = new Presence(store,at+2*hour+3*min, () => assert.fail('do not redraw'));
    reopened.report('here',at+2*hour+3*min,true);
    assert.equal(reopened.canShare(at+2*hour+9*min),false);
    assert.equal(reopened.canShare(at+2*hour+10*min),true);
    reopened.tick(at+2*hour+12*min);
    assert.equal(reopened.togetherMs(at+2*hour+12*min),24*min);
    reopened.tick(at+3*hour+min);
    assert.equal(reopened.togetherMs(at+3*hour+min),min);
  } finally { store.close(); tmp.cleanup(); }
});

test('a due activity can start while away for under 90 minutes, without earning any more time', async () => {
  for (const gap of [90*min-1,90*min]) {
    const f = life();
    try {
      await f.here();
      f.work.setOwnTimeLevel('off');
      f.tick(hour); await f.finishSpeechIfRunning();
      f.work.reportPresence('away');
      f.work.setOwnTimeLevel('normal'); f.tick(gap);
      assert.equal(f.work.snapshot().activity.running, gap < 90*min);
      if (gap < 90*min) await f.finishOwn();
    } finally { await f.close(); }
  }
});

test('closing the desktop cancels pending focus lines without announcing completion', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  try {
    await f.here();
    for (const action of ['attach', 'start', 'detach']) timer.command({ action, owner:'desktop', settings:{} });
    f.tick();
    assert.deepEqual(f.work.snapshot().runs.map(r => r.trigger), ['greeting']);
  } finally { timer.close(); await f.close(); }
});

test('a short focus keeps both reactions, repeated clicks do not repeat them or start own time', async () => {
  const f = life();
  const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
  const cmd = (action: string) => timer.command({ action, owner: 'window', phaseId:timer.snapshot().phase?.id, settings:{} });
  try {
    await f.here(); cmd('attach'); cmd('start'); f.tick(); await f.finishMain();
    f.tick(848); cmd('end'); f.tick(); await f.finishMain('这就结束了');
    assert.match(f.factory.inputs.at(-1)!.text, /提前结束.*才刚开始/);
    for (let i=0; i<3; i++) {
      cmd('start'); f.tick(500); cmd('end'); f.tick(500);
    }
    assert.deepEqual(f.work.snapshot().runs.map(r=>r.trigger), ['greeting','focus-start','focus-end']);
    assert.equal(f.ownRuns().length,0);
    f.tick(min); cmd('start'); f.tick(); await f.finishMain();
    assert.equal(f.work.snapshot().runs.at(-1)?.trigger,'focus-start');
  } finally { timer.close(); await f.close(); }
});

test('focus and idle share a one-hour gap and the same three daily slots across restart', async () => {
  const f=life();
  const timer=new Pomodoro(f.dataDir,f.now,Infinity,c=>f.work.focusChanged(c.state,c.node));
  const cmd=(action:string)=>timer.command({action,owner:'window',phaseId:timer.snapshot().phase?.id,settings:{work:99}});
  try {
    await f.here(); cmd('attach'); cmd('start'); f.tick(); await f.finishMain();
    f.tick(5*min); cmd('tick'); f.tick(); await f.finishOwn('第一次');
    cmd('end'); f.tick(); await f.finishMain(); await f.restart();
    f.work.reportPresence('here',true);
    await f.advanceIdle(hour);
    assert.equal(f.ownRuns().length,0,'first focus spent the first slot');
    await f.advanceIdle(115*min);
    await f.finishOwn('第二次');
    f.tick(1); cmd('start'); f.tick(); await f.finishMain();
    f.tick(hour-2); cmd('tick'); f.tick();
    assert.equal(f.ownRuns().length,1);
    f.tick(1); cmd('tick'); f.tick(); await f.finishOwn('第三次');
    cmd('end'); f.tick(); await f.finishMain();
    f.tick(hour); await f.finishSpeechIfRunning();
    cmd('start'); f.tick(); await f.finishMain();
    f.tick(5*min); cmd('tick'); f.tick();
    assert.equal(f.ownRuns().length,2,'neither a restart nor focus grants a fourth slot');
  } finally { timer.close(); await f.close(); }
});

test('draft and sticker holds defer greetings and ordinary shares, and handoff checks for a new draft', async () => {
  const f=life();
  try {
    f.work.setOwnTimeLevel('off');
    f.work.typing({draft:true}); f.work.reportPresence('here'); f.tick(10_000);
    assert.equal(f.factory.inputs.length,0);
    f.work.typing({draft:false,clearedAt:f.now()}); f.tick(1999);
    assert.equal(f.factory.inputs.length,0);
    f.tick(1); await f.finishMain();
    f.share();
    f.work.typing({draft:true}); f.tick(5*min);
    f.work.typing({draft:false,pickerAt:f.now()}); f.tick(4999);
    assert.equal(f.work.snapshot().runs.length,1);
    f.tick(1); f.work.typing({draft:true});
    await f.work.wait(f.main());
    assert.equal(f.factory.inputs.length,1);
    assert.equal(f.work.snapshot().runs.at(-1)?.status,'interrupted');
  } finally { await f.close(); }
});

test('an ordinary chat showing a studio link supersedes the matching share, not unrelated work', async () => {
  const f=life(), store=new WorkStore(join(f.dataDir,'work.sqlite'));
  try {
    await f.here();
    const notes = new Outreach(store,f.now(),()=>0);
    for (const name of ['moon','fm']) notes.add(name,{kind:'own-time',at:new Date(f.now()),summary:name,projects:[{name,created:true}]});
    await f.work.send(f.main(),'刚才做了什么？'); f.tick(3000);
    await f.finishMain('刚试了一下 [月亮](studio/moon/index.html)');
    const shownAt = f.now();
    assert.equal(notes.next(f.now())?.project,'fm');
    assert.deepEqual(store.life('told-projects'),{moon:shownAt});
    f.tick(5*min); await f.finishMain('[表情:10]');
    assert.equal(notes.next(f.now()),undefined);
    assert.deepEqual(store.life('told-projects'),{moon:shownAt});
  } finally { store.close(); await f.close(); }
});

test('the user can speak while a share opens, then see only the updated story after the chat', async () => {
  const f = life(), store = new WorkStore(join(f.dataDir, 'work.sqlite'));
  try {
    await f.here();
    const project = { name: 'print', created: true };
    store.savePendingItem({ id: 'first', kind: 'own-time', at: f.now(), projects: [project], summary: '刚写好，还没打开' });
    f.tick(5 * min);
    await f.work.send(f.main(), '先聊两句');
    await f.work.wait(f.main());
    assert.equal(f.factory.inputs.length, 1);
    f.tick(2000); await f.finishMain('好呀');
    store.savePendingItem({ id: 'new', kind: 'own-time', at: f.now(), projects: [{ ...project, created: false }], summary: '打开检查过了，新增四色' });
    f.tick(3 * min); await f.finishMain('[印刷](studio/print/index.html)');
    const prompt = f.factory.inputs.at(-1)!.text;
    assert.match(prompt, /不是汇报[\s\S]+还没打开[\s\S]+打开检查过了[\s\S]+最后一份小结为准/);
    assert.doesNotMatch(prompt, /不交代过程|留着自己记住|窗口一直开着/);
    assert.ok(store.pendingItems<{ told?: boolean }>().every(note => note.told));
    f.tick(50 * min);
    assert.equal(f.factory.inputs.length, 3);
  } finally { store.close(); await f.close(); }
});

test('a ten-second reply gap never extends the lifetime of an arcade lead', async () => {
  const f = life();
  try {
    await f.here();
    const timer = new Pomodoro(f.dataDir, f.now, Infinity, c => f.work.focusChanged(c.state, c.node));
    try {
      timer.command({action:'attach', owner:'w'});
      timer.command({action:'start', owner:'w', settings:{}});
      f.tick(); await f.finishMain();
      f.work.playArcade({game:'beat-wing',score:57});
      f.tick(69_000);
      timer.command({action:'end', owner:'w',phaseId:timer.snapshot().phase?.id});
      f.tick(); await f.finishMain('结束啦');
      f.tick(5999); f.tick(1); f.tick(4000);
      assert.equal(f.work.snapshot().runs.at(-1)?.trigger, 'focus-end');
      await f.say();
      assert.match(f.factory.environments.at(-1)!.text, /音浪飞行.*57 分/);
      await f.say();
      assert.doesNotMatch(f.factory.environments.at(-1)!.text, /音浪飞行/);
    } finally { timer.close(); }
  } finally { await f.close(); }
});

test('proactive focus and greetings use time of day without exposing unrelated facts', () => {
  const facts = {now:new Date(2026,11,19,1,42),here:true,petVisible:false,
    listening:{title:'幽霊東京',file:'song.wav',playing:true},ownTime:{tool:'write',detail:'private.md'}};
  for (const occasion of ['focus','greeting'] as const) {
    const line = environmentLine({...facts,occasion});
    assert.match(line,/凌晨/);
    assert.doesNotMatch(line,/01:42|幽霊東京|private.md/);
  }
  assert.match(environmentLine(facts),/01:42.*幽霊東京.*private.md/);
});

test('focus diagnostics report decision and request without recording chat text', async t => {
  const f = life();
  const before = process.env.MIKU_DEBUG_FOCUS;
  const lines:string[] = [];
  const timer = new Pomodoro(f.dataDir,f.now,Infinity,c=>f.work.focusChanged(c.state,c.node));
  try {
    t.mock.method(console,'info',(...args:unknown[])=>lines.push(args.join(' ')));
    process.env.MIKU_DEBUG_FOCUS='1';
    f.work.setOwnTimeLevel('off');
    await f.here();
    timer.command({action:'attach',owner:'qa'});
    timer.command({action:'start',owner:'qa',settings:{}});
    f.work.reportRoomAction('busy');
    f.tick();
    await f.finishMain('private-reply');
    timer.command({action:'end',owner:'qa',phaseId:timer.snapshot().phase!.id});
    timer.command({action:'start',owner:'qa',settings:{}});
    const trace=lines.join(' ');
    assert.match(trace,/start pending.*pose: busy.*request: start.*start dropped: cooldown/);
    assert.doesNotMatch(trace,/private-reply|专注|apiKey/);
  } finally {
    if (before === undefined) delete process.env.MIKU_DEBUG_FOCUS;
    else process.env.MIKU_DEBUG_FOCUS=before;
    timer.close(); await f.close();
  }
});

test('a start waiting behind a draft cannot speak after pause or resume',async()=>{
  const f=life();
  const p=new Pomodoro(f.dataDir,f.now,Infinity,c=>f.work.focusChanged(c.state,c.node));
  const send=(action:string)=>p.command({action,owner:'qa',phaseId:p.snapshot().phase?.id,settings:{}});
  try {
    await f.here(); send('attach');
    f.work.typing({draft:true}); send('start'); f.tick();
    send('pause'); send('resume');
    f.work.typing({draft:false}); f.tick();
    assert.ok(!f.work.snapshot().runs.some(r=>r.trigger==='focus-start'));
  } finally { p.close(); await f.close(); }
});

test('the immediate focus run owns the opening, obsolete in-flight speech stays silent',async()=>{
  const f=life();
  const p=new Pomodoro(f.dataDir,f.now,Infinity,c=>f.work.focusChanged(c.state,c.node));
  const send=(action:string)=>p.command({action,owner:'qa',phaseId:p.snapshot().phase?.id,settings:{}});
  try {
    await f.here(); send('attach'); send('start');
    const id=f.work.openFocusStart();
    assert.ok(id);
    assert.equal(f.work.snapshot().runs.at(-1)?.id,id);
    await until(()=>f.factory.pending.has(f.main()));
    send('pause'); send('resume');
    await f.finishMain('过时的开始消息');
    assert.equal(f.work.getRun(id).status,'interrupted');
    assert.ok(!f.work.getRun(id).result);
  } finally { p.close(); await f.close(); }
});

test('a mood opening replaces the topic, and work to share still wins over it', () => {
  const environment = '（现在 晚上，星期六。）';
  const mood = outreachInput({ environment, feeling: true });
  assert.match(mood, /只说我现在的心情/);
  assert.doesNotMatch(mood, /从笔记联想到的新念头/);
  assert.match(outreachInput({ environment }), /从笔记联想到的新念头/);
  const quiet = outreachInput({ environment, feeling: true, unanswered: { count: 1, sinceMs: 3_600_000 } });
  assert.match(quiet, /说完就好，不催对方回复/);
  assert.doesNotMatch(quiet, /挑一件/);
  const shared = outreachInput({ environment, feeling: true, item: { kind: 'own-time', at: new Date(), summary: '做了一个小网页' } });
  assert.match(shared, /做了一个小网页/);
  assert.doesNotMatch(shared, /只说我现在的心情/);
});

test('she is told roughly how long they have known each other, except in focus notes', () => {
  const now = new Date(2026,11,26,20), day = 24 * hour;
  const line = (days: number, occasion?: 'focus' | 'greeting' | 'outreach') => environmentLine({ now, here:true, petVisible:false,
    metAt:new Date(now.getTime() - days * day), occasion });
  for (const [days, text] of [[0,'刚认识'],[.9,'刚认识'],[1,'认识几天了'],[6.9,'认识几天了'],[7,'认识一阵子了'],[29.9,'认识一阵子了'],[30,'认识很久了']] as const)
    for (const occasion of [undefined,'greeting','outreach'] as const) assert.match(line(days,occasion), new RegExp('我们' + text + '。'));
  assert.doesNotMatch(line(5,'focus'), /认识/);
  assert.doesNotMatch(environmentLine({ now, here:true, petVisible:false }), /认识/);
});

test('the time they have known each other follows the companion session across a restart', async () => {
  const f = life();
  try {
    await f.say('你好呀');
    assert.match(f.factory.environments.at(-1)!.text, /我们刚认识。/);
    f.tick(5 * 24 * hour);
    await f.restart();
    await f.say('我又来啦');
    assert.match(f.factory.environments.at(-1)!.text, /我们认识几天了。/);
  } finally { await f.close(); }
});
