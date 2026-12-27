import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkService } from '../src/work/index.js';
import { companionTools } from '../src/companion/index.js';
import { WorkStore } from '../src/work/store.js';
import { transferData } from '../src/data-transfer.js';
import { registerDataDir } from '../src/config.js';
import { Pomodoro } from '../src/pomodoro.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

test('focus starting during startup suppresses a queued greeting and leaves user chat available', async () => {
  const tmp = temporary(), dataDir = tmp.dir('state'), clock = workClock();
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  class DelayedFactory extends ControlledFactory {
    override async open(options: Parameters<ControlledFactory['open']>[0]) {
      const result = await super.open(options);
      if (options.speakingFirst && this.opened.length === 1) await gate;
      return result;
    }
  }
  const factory = new DelayedFactory();
  const work = new WorkService({ dataDir, now: clock.now, companionPrompt: '', factory,
    defaultModel: () => ({ provider: 'fixture', id: 'fixture' }), automaticSkillReviews: false });
  const timer = new Pomodoro(dataDir, clock.now, undefined, ({ state, node }) => work.focusChanged(state, node));
  try {
    work.reportPresence('here');
    work.backgroundTick();
    await until(() => factory.opened.length === 1);
    assert.equal(factory.opened[0]?.speakingFirst, true);
    timer.command({ action: 'attach', owner: 'room' });
    timer.command({ action: 'start', owner: 'room', settings: {} });
    release();
    await work.wait(work.companionId);
    assert.deepEqual(factory.inputs, [], 'the queued greeting never starts inference');
    const turn = await work.send(work.companionId, '我想在专注时主动聊天');
    clock.tick(work);
    await until(() => factory.pending.has(work.companionId));
    factory.finish(work.companionId, '我在。');
    await work.wait(work.companionId);
    assert.equal(work.getRun(turn.runId!).result, '我在。');
    assert.equal(factory.inputs.length, 1);
  } finally { release(); timer.close(); await work.close(); tmp.cleanup(); }
});

test('a focus registered during a failed review queues the next review without rerunning the source', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false, automaticSkillReviews: false });
  try {
    const s = work.createSession('user', '复盘关注点', tmp.dir('project'));
    await work.send(s.id, '原工作'); await until(() => factory.pending.has(s.id));
    factory.finish(s.id); await work.wait(s.id);
    const first = work.skills.request(s.id, true, '看第一点')!.reviewId!;
    await until(() => factory.pending.has(first));
    assert.equal(work.skills.request(s.id, true, '再核对第二点')?.status, 'after-turn');
    factory.pending.get(first)!.reject(new Error('假模型连接失败'));
    await work.wait(first);
    const next = work.skills.status().find(r => r.id !== first)!;
    assert.ok(next);
    await until(() => factory.pending.has(next.id));
    assert.match(factory.opened.find(o => o.id === next.id)!.appendPrompt!, /再核对第二点/);
    assert.match(work.skills.status().find(r => r.id === first)!.result!, /未能提交改动：假模型连接失败/);
    factory.finish(next.id); await work.wait(next.id);
    assert.equal(work.skills.status().length, 2);
    assert.equal(factory.inputs.filter(i => i.id === s.id).length, 1);
  } finally { await work.close(); tmp.cleanup(); }
});

test('storage failure releases execution bookkeeping, blocks new work and preserves interruption on restart', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), dataDir = tmp.dir('state');
  let work = new WorkService({ dataDir, companionPrompt: 'main', factory, notifyCompanion: false });
  const session = work.createSession('user', 'storage failure', tmp.dir('project'));
  const run = await work.send(session.id, 'work'); await until(() => factory.pending.has(session.id));
  const db = workDb(work);
  try {
    db.exec('PRAGMA query_only=ON');
    factory.finish(session.id, 'completion could not be saved'); await work.wait(session.id);
    assert.match(work.snapshot().storageError!, /状态无法保存/);
    assert.equal(work.snapshot().previews.length, 0);
    assert.equal(work.getRun(run.runId).status, 'running', 'must not manufacture persisted success');
    await assert.rejects(work.send(session.id, 'new work'), /状态无法保存/);
    await work.close();
    work = new WorkService({ dataDir, companionPrompt: 'main', factory: new ControlledFactory(), notifyCompanion: false });
    assert.equal(work.getRun(run.runId).status, 'interrupted');
    assert.equal(work.snapshot().previews.length, 0);
  } finally { await work.close(); tmp.cleanup(); }
});

function workDb(work: WorkService) {
  return (work as unknown as { store: { db: DatabaseSync } }).store.db;
}

function rejectWrite(work: WorkService, table: string, when = '1') {
  workDb(work).exec(`CREATE TEMP TRIGGER reject_write BEFORE INSERT ON ${table} WHEN ${when}
    BEGIN SELECT RAISE(ABORT, 'receipt fixture'); END`);
}

for (const table of ['runs', 'sessions', 'tasks']) test(`receipt rolls back a worker follow-up on ${table} failure`, async () => {
  const tmp = temporary(), factory = new ControlledFactory(), cwd = tmp.dir('project');
  const options = { dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false, automaticSkillReviews: false };
  let work = new WorkService(options);
  try {
    const task = work.delegate('original', 'first', cwd);
    await until(() => factory.pending.has(task.sessionId));
    factory.finish(task.sessionId); await work.wait(task.sessionId);
    const before = work.snapshot(), events: string[] = [];
    work.subscribe(e => events.push(e.type));
    rejectWrite(work, table);
    await assert.rejects(work.send(task.sessionId, 'refused'), /receipt fixture/);
    assert.match(work.snapshot().storageError!, /receipt fixture/);
    assert.deepEqual(events, ['status']);
    assert.deepEqual(work.snapshot().runs, before.runs);
    assert.deepEqual(work.snapshot().sessions, before.sessions);
    assert.deepEqual(work.snapshot().tasks, before.tasks);
    await assert.rejects(work.send(task.sessionId, 'retry'), /已暂停/);
    assert.throws(() => work.delegate('other', 'task', cwd), /已暂停/);
    await work.close();
    work = new WorkService(options);
    work.backgroundTick();
    assert.deepEqual(work.snapshot().runs, before.runs);
    assert.deepEqual(factory.inputs.map(i => i.text), ['first']);
  } finally { await work.close(); tmp.cleanup(); }
});

for (const stage of ['chat', 'outreach', 'merge', 'commit']) test(`companion receipt preserves earlier text and timing on ${stage} failure`, async () => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock(), dataDir = tmp.dir('state');
  const store = new WorkStore(join(dataDir, 'work.sqlite'));
  store.saveLife('outreach', { awaitingAt: clock.now() - 12 * 60_000, unanswered: 1 });
  const work = new WorkService({ dataDir, companionPrompt: '', factory, now: clock.now });
  try {
    const id = work.companionId;
    await assert.rejects(work.send(id, 'invalid', undefined, 'user', ['relative']), /绝对文件路径/);
    assert.equal(work.snapshot().storageError, undefined);
    if (stage === 'merge') { await work.send(id, 'first'); clock.tick(work, 500); }
    const before = work.snapshot(), outreach = store.life('outreach'), chat = store.life('chat');
    // A deferred foreign key fails at COMMIT, after every write succeeded.
    if (stage === 'commit') workDb(work).exec(`
      CREATE TEMP TABLE required (id TEXT PRIMARY KEY);
      CREATE TEMP TABLE deferred (id TEXT REFERENCES required(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TEMP TRIGGER fail_commit AFTER INSERT ON runs BEGIN INSERT INTO deferred VALUES (NEW.id); END;`);
    else if (stage === 'merge') rejectWrite(work, 'sessions');
    else rejectWrite(work, 'life', `NEW.id = '${stage}'`);
    const cause = stage === 'commit' ? /FOREIGN KEY/ : /receipt fixture/;
    await assert.rejects(work.send(id, 'refused'), cause);
    assert.deepEqual(work.snapshot().runs, before.runs);
    assert.deepEqual(work.snapshot().sessions, before.sessions);
    assert.deepEqual(store.life('outreach'), outreach);
    assert.deepEqual(store.life('chat'), chat);
    assert.match(work.snapshot().storageError!, cause);
    clock.tick(work);
    assert.deepEqual(factory.opened, []);
  } finally { await work.close(); store.close(); tmp.cleanup(); }
});

test('receipt survives a storage failure when starting the committed run, without replay on restart', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const options = { dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false };
  let work = new WorkService(options);
  try {
    const session = work.createSession('user', '', tmp.dir('project'));
    rejectWrite(work, 'runs', "json_extract(NEW.body, '$.status') = 'running'");
    const receipt = await work.send(session.id, 'accepted');
    assert.equal(receipt.delivery, 'queued');
    assert.equal(work.getRun(receipt.runId).input, 'accepted');
    assert.equal(work.getSession(session.id).autoTitle, receipt.runId);
    assert.equal(work.getSession(session.id).title, 'accepted');
    assert.match(work.snapshot().storageError!, /receipt fixture/);
    await work.close();
    work = new WorkService(options);
    work.backgroundTick();
    assert.equal(work.getRun(receipt.runId).status, 'interrupted');
    assert.equal(work.snapshot().runs.length, 1);
    assert.deepEqual(factory.opened, []);
  } finally { await work.close(); tmp.cleanup(); }
});

test('receipt survives a read failure building the first run event after commit', async t => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory });
  try {
    const session = work.createSession('user', 'test', tmp.dir('project'));
    t.mock.method(work, 'getRun', () => { throw new Error('event read fixture'); }, { times: 1 });
    const receipt = await work.send(session.id, 'accepted');
    assert.equal(receipt.delivery, 'queued');
    assert.equal(work.getRun(receipt.runId).input, 'accepted');
    assert.match(work.snapshot().storageError!, /event read fixture/);
    assert.deepEqual(factory.opened, []);
  } finally { await work.close(); tmp.cleanup(); }
});

test('receipt retains the run and the error when the model fails to open', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  let attempts = 0;
  factory.open = async () => { attempts++; throw new Error('model unavailable'); };
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory });
  try {
    const s = work.createSession('user', 'test', tmp.dir('project'));
    const receipt = await work.send(s.id, 'accepted');
    await work.wait(s.id); work.backgroundTick();
    assert.equal(work.getRun(receipt.runId).status, 'failed');
    assert.match(work.getRun(receipt.runId).error!, /model unavailable/);
    assert.equal(work.snapshot().runs.length, 1);
    assert.equal(attempts, 1);
    assert.equal(work.snapshot().storageError, undefined);
  } finally { await work.close(); tmp.cleanup(); }
});

test('receipt remains accepted if the runtime reference cannot be persisted before the prompt', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory });
  try {
    const session = work.createSession('user', 'test', tmp.dir('project'));
    rejectWrite(work, 'sessions', "json_extract(NEW.body, '$.ref') IS NOT NULL");
    const receipt = await work.send(session.id, 'accepted');
    await work.wait(session.id);
    assert.match(work.snapshot().storageError!, /receipt fixture/);
    assert.equal(work.getRun(receipt.runId).input, 'accepted');
    assert.match(work.getRun(receipt.runId).error!, /receipt fixture/);
    assert.equal(work.getSession(session.id).ref, undefined);
    assert.deepEqual(factory.inputs, []);
  } finally { await work.close(); tmp.cleanup(); }
});

test('failed receipt of a queued promotion leaks no directives, attachments or task references', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, now: clock.now });
  try {
    const id = work.companionId;
    const first = await work.send(id, 'first');
    clock.tick(work); await until(() => factory.pending.has(id));
    const queued = await work.send(id, 'panel', 'followUp', 'user', [join(tmp.root, 'image.png')],
      { taskId: 'task', title: 'title', text: 'panel' });
    const before = work.getRun(queued.runId);
    rejectWrite(work, 'runs', "json_extract(NEW.body, '$.status') = 'steered'");
    await assert.rejects(work.send(id, { queuedRunId: queued.runId }, 'steer'), /receipt fixture/);
    assert.match(work.snapshot().storageError!, /receipt fixture/);
    await work.wait(id);
    assert.deepEqual(work.getRun(queued.runId), before);
    const run = work.getRun(first.runId);
    assert.deepEqual(run.directives, []);
    assert.equal(run.directiveAttachments, undefined);
    assert.equal(run.taskMessages, undefined);
    assert.deepEqual(factory.steering, []);
  } finally { await work.close(); tmp.cleanup(); }
});

test('a refused steer and its fallback stay together if requeueing fails', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const original = factory.open.bind(factory);
  factory.open = async options => ({ ...await original(options), steer: async () => false });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory });
  try {
    const { id } = work.createSession('user', 'test', tmp.dir('project'));
    const first = await work.send(id, 'first');
    await until(() => factory.pending.has(id));
    const queued = await work.send(id, 'accepted');
    rejectWrite(work, 'runs', "json_extract(NEW.body, '$.status') = 'queued'");
    await assert.rejects(work.send(id, { queuedRunId: queued.runId }, 'steer'), /receipt fixture/);
    await work.wait(id);
    assert.deepEqual(work.getRun(first.runId).directives, ['accepted']);
    assert.equal(work.getRun(queued.runId).status, 'steered');
    assert.equal(work.getRun(first.runId).status, 'interrupted');
    assert.equal(work.snapshot().runs.length, 2);
    assert.deepEqual(factory.inputs.map(i => i.text), ['first']);
  } finally { await work.close(); tmp.cleanup(); }
});

test('worker file delivery validates the whole list and belongs to the reporting run', async () => {
  const tmp = temporary(), cwd = tmp.dir('project'), dataDir = tmp.dir('state'), factory = new ControlledFactory();
  const work = new WorkService({ dataDir, companionPrompt:'main', factory });
  try {
    const task = work.delegate('正式交付', '交付报表', cwd);
    await until(() => factory.pending.has(task.sessionId));
    const tool = factory.opened.find(s => s.id === task.sessionId)!.tools!.find(t => t.name === 'work_deliver')!;
    writeFileSync(join(cwd,'月报.csv'),'name,total');
    writeFileSync(join(tmp.root,'outside.txt'),'other');
    await tool.execute({paths:['./月报.csv',join(cwd,'月报.csv')]});
    await assert.rejects(tool.execute({paths:['月报.csv','missing.txt']}));
    await assert.rejects(tool.execute({paths:['../outside.txt']}));
    assert.deepEqual(work.taskResult(task.id).run.files,['月报.csv']);
    factory.finish(task.sessionId); await work.wait(task.sessionId);
    await until(() => work.snapshot().runs.some(r => r.reportedRuns?.[task.id] === task.runId));
    await work.send(task.sessionId,'只核对数字','followUp','delegation');
    await until(() => factory.pending.has(task.sessionId));
    assert.equal(work.taskResult(task.id).run.files,undefined);
    assert.deepEqual(work.getRun(task.runId).files,['月报.csv']);
    factory.finish(task.sessionId); await work.wait(task.sessionId);
  } finally { await work.close(); tmp.cleanup(); }
});

test('pending worker results are delivered after restart without unrelated user input; failed delivery retries without rerunning worker', async () => {
  const tmp = temporary(), dataDir = tmp.dir('state'), factory = new ControlledFactory();
  let now = Date.now();
  let work = new WorkService({ dataDir, companionPrompt: 'main', factory, notifyCompanion: false, now: () => now });
  const task = work.delegate('deliver me', 'do work', tmp.dir('project'));
  await until(() => factory.pending.has(task.sessionId)); factory.finish(task.sessionId, 'FULL_WORKER_REPORT'); await work.wait(task.sessionId);
  await work.close();
  let attempts = 0;
  const deliveryFactory = new ControlledFactory();
  const open = deliveryFactory.open.bind(deliveryFactory);
  deliveryFactory.open = async options => {
    const session = await open(options);
    return { ...session, run: text => text.startsWith('任务结束：') && ++attempts === 1 ? Promise.reject(new Error('notice transport failed')) : session.run(text) };
  };
  work = new WorkService({ dataDir, companionPrompt: 'main', factory: deliveryFactory, now: () => now });
  try {
    work.startBackground(); await work.wait(work.companionId);
    assert.equal(attempts, 1); assert.equal(work.taskResult(task.id).task.noticePending, true);
    work.backgroundTick(); assert.equal(attempts, 1);
    now += 60001; work.backgroundTick(); await work.wait(work.companionId);
    await until(() => !work.taskResult(task.id).task.noticePending);
    assert.equal(attempts, 2);
    assert.ok(deliveryFactory.inputs.some(input => input.text.includes('FULL_WORKER_REPORT')));
    assert.ok(deliveryFactory.opened.every(input => input.id === work.companionId));
  } finally { await work.close(); tmp.cleanup(); }
});

test('two workers do not block conversation; steering and stopping are session-specific', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const clock = workClock();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: 'main identity', factory, notifyCompanion: false, now: clock.now });
  work.setCompanionTools(companionTools(work));
  try {
    const first = work.delegate('first', 'long first', tmp.dir('first'));
    const second = work.delegate('second', 'long second', tmp.dir('second'));
    const chat = work.submit(work.companionId, 'Can we keep talking?');
    clock.tick(work);
    await until(() => factory.pending.size === 3);
    factory.finish(work.companionId, 'Yes, both workers are still running.');
    await work.wait(work.companionId);
    assert.equal(work.getRun(chat.id).status, 'returned');
    assert.equal(work.taskResult(first.id).run.status, 'running');
    assert.equal(work.taskResult(second.id).run.status, 'running');
    await work.send(first.sessionId, 'preserve the public API', 'steer');
    assert.deepEqual(factory.steering, [{ id: first.sessionId, text: 'preserve the public API' }]);
    await work.stop(first.sessionId);
    assert.equal(work.taskResult(first.id).run.status, 'stopped');
    assert.equal(work.taskResult(second.id).run.status, 'running');
    factory.finish(second.sessionId); await work.wait(second.sessionId);
    assert.equal(work.taskResult(second.id).run.status, 'returned');
    const child = factory.opened.find(value => value.id === second.sessionId)!;
    const main = factory.opened.find(value => value.id === work.companionId)!;
    assert.match(child.appendPrompt!, /其他会话/);
    assert.ok(!child.appendPrompt?.includes('main identity'));
    assert.deepEqual(child.tools?.map(t => t.name), ['skills_list','skill_view','skill_manage','work_deliver']);
    assert.ok(main.appendPrompt?.includes('main identity'));
    assert.ok(main.tools?.some(tool => tool.name === 'task_start'));
  } finally { await work.close(); tmp.cleanup(); }
});

test('workers and user sessions share actual files, including overlapping directories, without copies or checkpoints', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const project = tmp.dir('project'), state = tmp.dir('state');
  const work = new WorkService({ dataDir: state, companionPrompt: '', factory, notifyCompanion: false });
  try {
    const a = work.delegate('one', 'work', tmp.dir('project'));
    const b = work.delegate('two', 'work', tmp.dir('project'));
    const user = work.createSession('user', 'direct', tmp.dir('project'));
    const nested = work.createSession('user', 'nested', tmp.dir('project/nested'));
    await work.send(user.id, 'work'); await work.send(nested.id, 'work');
    await until(() => factory.pending.size === 4);
    for (const id of [a.sessionId, b.sessionId, user.id]) {
      assert.equal(work.getSession(id).cwd, project);
      assert.equal(factory.opened.find(o => o.id === id)?.cwd, project);
    }
    writeFileSync(join(project, 'shared.txt'), 'visible immediately');
    assert.equal(readFileSync(join(work.getSession(b.sessionId).cwd, 'shared.txt'), 'utf8'), 'visible immediately');
    assert.throws(() => work.submit(user.id, 'second concurrent execution'), /正在运行/);
    for (const id of [a.sessionId, b.sessionId, user.id, nested.id]) { factory.finish(id); await work.wait(id); }
    assert.ok(!('files' in work.snapshot()));
    const db = new DatabaseSync(join(state, 'work.sqlite'), { readOnly: true });
    try { assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name), ['companion_time', 'life', 'pending_items', 'runs', 'schedules', 'sessions', 'tasks']); }
    finally { db.close(); }
    assert.equal(existsSync(join(state, 'workspaces')), false);
    assert.equal(existsSync(join(state, 'file-versions')), false);
  } finally { await work.close(); tmp.cleanup(); }
});

test('a user message arriving during notification startup is queued as a separate user turn', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, now: clock.now });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const open = factory.open.bind(factory);
  factory.open = async options => {
    if (options.id === work.companionId) await gate;
    return open(options);
  };
  try {
    const task = work.delegate('配色', '查看颜色', tmp.dir('project'));
    await until(() => factory.pending.has(task.sessionId));
    factory.finish(task.sessionId, 'blue');
    await work.wait(task.sessionId);
    assert.equal(work.snapshot().runs.at(-1)?.source, 'notification');
    await work.send(work.companionId, '我接着说');
    release();
    await work.wait(work.companionId);
    clock.tick(work);
    await until(() => factory.pending.has(work.companionId));
    const followup = work.snapshot().runs.find(run => run.input === '我接着说')!;
    assert.equal(followup.source, 'user');
    assert.deepEqual(work.snapshot().runs.find(run => run.source === 'notification')!.directives, []);
    assert.equal(factory.inputs.filter(input => input.text === '我接着说').length, 1);
    factory.finish(work.companionId); await work.wait(work.companionId);
  } finally { release(); await work.close(); tmp.cleanup(); }
});

test('directory references reach the companion and the original worker as paths, including steered input',async t=>{
  const tmp=temporary(),factory=new ControlledFactory(),clock=workClock();
  t.after(tmp.cleanup);
  const w=new WorkService({dataDir:tmp.dir('home'),factory,companionPrompt:'',now:clock.now,notifyCompanion:false});
  const dir=tmp.dir('My notes/结构力学'), second=tmp.dir('My notes/week 2');
  const sid=w.companionId;
  try {
    const {runId}=await w.send(sid,'看看','followUp','user',undefined,undefined,undefined,[dir]);
    clock.tick(w);await until(()=>factory.pending.has(sid));
    assert.equal(w.getRun(runId).input,'看看');
    assert.deepEqual(w.getRun(runId).folderRefs,[[dir]]);
    assert.ok(factory.inputs[0]!.text.includes(dir));
    const tool=companionTools(w).find(t=>t.name==='task_start')!;
    await tool.execute({title:'folder',brief:'read',cwd:tmp.root});
    await until(()=>factory.inputs.length>=2);
    assert.ok(factory.inputs[1]!.text.includes(dir));
    assert.equal(w.getSession(factory.inputs[1]!.id).cwd,tmp.root);
    const queued=await w.send(sid,'也看看','followUp','user',undefined,undefined,undefined,[second]);
    await w.send(sid,{queuedRunId:queued.runId},'steer');
    assert.ok(factory.steering.at(-1)!.text.includes(second));
    assert.deepEqual(w.getRun(runId).folderRefs,[[dir],[second]]);
    await assert.rejects(w.send(sid,'test','followUp','user',undefined,undefined,undefined,['relative']),/文件夹/);
    await assert.rejects(w.send(sid,'test','followUp','user',undefined,undefined,undefined,Array(11).fill(dir)),/10/);
  } finally {await w.close();}
});

test('folder quotes still match immutable Pi entries after two moves and point to the current folder', async t => {
  const tmp=temporary(), clock=workClock(), fixed=tmp.dir('locator'), source=tmp.dir('data');
  t.after(tmp.cleanup);
  const internal=tmp.dir('data/My notes'), external=tmp.dir('other/Notes');
  const history:{id:string; parentId:null; role:'user'; text:string; at:string}[]=[];
  registerDataDir(source,fixed);
  const open=(dataDir:string)=>{
    const factory=Object.assign(new ControlledFactory(),{readEntries:async()=>history,readChat:async()=>history});
    const work=new WorkService({dataDir,factory,companionPrompt:'',now:clock.now,notifyCompanion:false});
    return {work,factory};
  };
  const {work,factory}=open(source);
  try {
    await work.send(work.companionId,'教材','followUp','user',undefined,undefined,undefined,[internal,external]);
    clock.tick(work);
    await until(()=>factory.pending.has(work.companionId));
    history.push({id:'folder',parentId:null,role:'user',text:factory.inputs[0]!.text,at:new Date().toISOString()});
    factory.finish(work.companionId);
    await work.wait(work.companionId);
  } finally {await work.close();}
  const moved=join(tmp.root,'moved'), final=join(tmp.root,'final');
  await transferData('move',source,moved,fixed);
  await transferData('move',moved,final,fixed);
  const {work:restored}=open(final);
  try {
    const results=await restored.searchCompanionChat({query:'教材'});
    assert.ok(results.includes('[ufolder]'));
    const [quote]=await restored.companionQuotes(['ufolder']);
    assert.equal(quote?.prompt,history[0]!.text.replace(internal,join(final,'My notes')));
    assert.ok(history[0]!.text.includes(internal) && quote?.prompt.includes(external));
  } finally {await restored.close();}
});

test('completed workers deliver full final replies in one idle-time notice without tool logs', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const clock = workClock();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, now: clock.now });
  try {
    const first = work.delegate('first', 'do first', tmp.dir('first'));
    const second = work.delegate('second', 'do second', tmp.dir('second'));
    work.submit(work.companionId, 'ongoing conversation');
    clock.tick(work);
    await until(() => factory.pending.size === 3);
    const finalReply = '完整结果\n' + '保留必要细节'.repeat(12000) + '\n结尾证据';
    factory.opened.find(item => item.id === first.sessionId)!.onEvent({ type: 'text', text: 'PRIVATE_INTERMEDIATE_TEXT' });
    factory.opened.find(item => item.id === first.sessionId)!.onEvent({ type: 'tool-end', name: 'read', text: 'PRIVATE_TOOL_TRACE' });
    factory.finish(first.sessionId, finalReply);
    factory.finish(second.sessionId, 'another detail');
    await work.wait(first.sessionId); await work.wait(second.sessionId);
    assert.equal(factory.inputs.filter(input => input.text.startsWith('任务结束：')).length, 0);
    factory.finish(work.companionId); await work.wait(work.companionId);
    await until(() => work.snapshot().tasks.every(task => !task.noticePending));
    const notices = factory.inputs.filter(input => input.text.startsWith('任务结束：'));
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.text,
      `任务结束：「first」（taskId: ${first.id}）\n状态：本轮已结束\n原文已保存。若这份讲解或说明可以直接交付，简短回应并单独一段发 [成果标题](miku:result/1)，只换标题，不要重复写一篇。\n工作结果：\n${finalReply}\n\n任务结束：「second」（taskId: ${second.id}）\n状态：本轮已结束\n工作结果：\nanother detail`);
    assert.doesNotMatch(notices[0]!.text, /PRIVATE_INTERMEDIATE_TEXT|PRIVATE_TOOL_TRACE|do first/);
    assert.equal(work.taskResult(first.id).run.result, finalReply);
    assert.equal(work.snapshot().runs.find(run => run.source === 'notification')!.input, notices[0]!.text);
  } finally { await work.close(); tmp.cleanup(); }
});

test('worker failures and empty replies report their actual state without manufacturing a conclusion', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const clock = workClock();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, now: clock.now, maxWorkers: 3 });
  try {
    const failed = work.delegate('failed', 'check', tmp.dir('project'));
    const empty = work.delegate('empty', 'check', tmp.dir('project'));
    const stopped = work.delegate('stopped', 'check', tmp.dir('project'));
    const queued = work.delegate('queued', 'check', tmp.dir('project'));
    work.submit(work.companionId, 'busy');
    clock.tick(work);
    await until(() => factory.pending.size === 4);
    assert.equal(work.taskResult(queued.id).run.status, 'queued');
    const stop = companionTools(work).find(tool => tool.name === 'task_stop')!;
    await stop.execute({ taskId: queued.id });
    await work.stop(stopped.sessionId);
    factory.pending.get(failed.sessionId)!.reject(new Error('provider failed'));
    factory.finish(empty.sessionId, '');
    await work.wait(failed.sessionId); await work.wait(empty.sessionId);
    factory.finish(work.companionId); await work.wait(work.companionId);
    await until(() => work.snapshot().tasks.every(task => !task.noticePending));
    const notice = factory.inputs.find(item => item.text.startsWith('任务结束：'))!;
    assert.equal(notice.text, [
      `任务结束：「failed」（taskId: ${failed.id}）\n状态：失败\n出错：provider failed`,
      `任务结束：「empty」（taskId: ${empty.id}）\n状态：本轮已结束`,
      `任务结束：「stopped」（taskId: ${stopped.id}）\n状态：已停止`,
      `任务结束：「queued」（taskId: ${queued.id}）\n状态：已停止`,
    ].join('\n\n'));
  } finally { await work.close(); tmp.cleanup(); }
});

test('backend shutdown records interruption, retains stopped state and requires explicit continuation', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const options = { dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false };
  let work = new WorkService(options);
  try {
    const stopped = work.delegate('stopped', 'original', tmp.dir('first'));
    const interrupted = work.delegate('interrupted', 'original', tmp.dir('second'));
    await until(() => factory.pending.size === 2);
    await work.stop(stopped.sessionId);
    const mainId = work.companionId;
    const oldRef = work.getSession(interrupted.sessionId).ref;
    await work.close();
    const count = factory.inputs.length;
    work = new WorkService(options);
    assert.equal(work.companionId, mainId);
    assert.equal(work.taskResult(stopped.id).run.status, 'stopped');
    assert.equal(work.taskResult(interrupted.id).run.status, 'interrupted');
    assert.equal(factory.inputs.length, count);
    const resumed = await work.resume(interrupted.sessionId);
    await until(() => factory.pending.has(interrupted.sessionId));
    assert.equal(factory.opened.at(-1)!.ref, oldRef);
    assert.match(factory.inputs.at(-1)!.text, /核对原会话/);
    factory.finish(interrupted.sessionId); await work.wait(interrupted.sessionId);
    assert.equal(work.getRun(resumed.runId).status, 'returned');
  } finally { await work.close(); tmp.cleanup(); }
});

test('execution errors remain failures and do not create duplicate terminal events', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  let terminal = 0;
  work.subscribe(event => { if (event.type === 'run' && event.runId && ['returned', 'failed', 'stopped', 'interrupted'].includes(work.getRun(event.runId).status)) terminal++; });
  try {
    const task = work.delegate('failure', 'work', tmp.dir('project'));
    await until(() => factory.pending.has(task.sessionId));
    factory.pending.get(task.sessionId)!.reject(new Error('provider failed'));
    await work.wait(task.sessionId);
    assert.equal(work.taskResult(task.id).run.status, 'failed');
    assert.match(work.taskResult(task.id).run.error!, /provider failed/);
    await work.stop(task.sessionId);
    assert.equal(terminal, 1);
    assert.equal(work.snapshot().tasks.length, 1);
  } finally { await work.close(); tmp.cleanup(); }
});

test('stopping before the first prompt does not persist a nonexistent conversation reference', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const task = work.delegate('stop immediately', 'original', tmp.dir('project'));
    await work.stop(task.sessionId);
    assert.equal(work.taskResult(task.id).run.status, 'stopped');
    assert.equal(work.getSession(task.sessionId).ref, undefined);
    assert.equal(factory.inputs.length, 0);
    await work.resume(task.sessionId);
    await until(() => factory.pending.has(task.sessionId));
    factory.finish(task.sessionId); await work.wait(task.sessionId);
    assert.equal(work.taskResult(task.id).run.status, 'returned');
  } finally { await work.close(); tmp.cleanup(); }
});

test('a failed initial steering delivery aborts the already-started execution before releasing it', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const originalOpen = factory.open.bind(factory);
  factory.open = async options => ({ ...await originalOpen(options), steer: async () => { throw new Error('steering failed'); } });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const task = work.delegate('queued steering', 'work', tmp.dir('project'));
    await work.send(task.sessionId, 'new requirement before initialization', 'steer');
    await work.wait(task.sessionId);
    assert.equal(work.taskResult(task.id).run.status, 'failed');
    assert.deepEqual(work.taskResult(task.id).run.directives, ['new requirement before initialization']);
    assert.match(work.taskResult(task.id).run.error!, /steering failed/);
    assert.equal(factory.pending.size, 0);
  } finally { await work.close(); tmp.cleanup(); }
});

test('steering keeps arrival order across session initialization', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const originalOpen = factory.open.bind(factory);
  let ready: (() => void) | undefined;
  factory.open = options => new Promise((resolve, reject) => {
    void originalOpen(options).then(handle => { ready = () => resolve(handle); }, reject);
  });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const task = work.delegate('initialization', 'work', tmp.dir('project'));
    await until(() => Boolean(ready));
    await work.send(task.sessionId, 'first update', 'steer');
    ready!();
    await work.send(task.sessionId, 'second update', 'steer');
    await until(() => factory.steering.length === 2);
    assert.deepEqual(factory.steering.map(item => item.text), ['first update', 'second update']);
    await work.send(task.sessionId, 'third update', 'steer');
    assert.equal(factory.steering.at(-1)!.text, 'third update');
    factory.finish(task.sessionId); await work.wait(task.sessionId);
  } finally { ready?.(); await work.close(); tmp.cleanup(); }
});

test('one message entry steers, queues FIFO, and continues completed workers in the same Pi history', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const task = work.delegate('work', 'first', tmp.dir('project'));
    await until(() => factory.pending.has(task.sessionId));
    const ref = work.getSession(task.sessionId).ref;
    const update = await work.send(task.sessionId, 'keep existing changes', 'steer');
    assert.equal(update.delivery, 'steering');
    assert.equal(update.runId, task.runId);
    const a = await work.send(task.sessionId, 'second', 'followUp');
    const b = await work.send(task.sessionId, 'third', 'followUp');
    assert.equal(work.getRun(a.runId).status, 'queued');
    assert.equal(factory.inputs.length, 1);
    const disk = new WorkStore(join(tmp.dir('state'), 'work.sqlite'));
    assert.equal(disk.runs().find(r => r.id === b.runId)?.input, 'third'); disk.close();
    factory.finish(task.sessionId);
    await until(() => factory.inputs.length === 2);
    assert.equal(factory.inputs[1]!.text, 'second');
    assert.equal(work.getRun(b.runId).status, 'queued');
    factory.finish(task.sessionId);
    await until(() => factory.inputs.length === 3);
    assert.equal(factory.inputs[2]!.text, 'third');
    factory.finish(task.sessionId); await work.wait(task.sessionId);
    const tool = companionTools(work).find(tool => tool.name === 'task_send')!;
    assert.equal(await tool.execute({ taskId: task.id, message: 'fourth: adjust the result' }), `已开始新一轮：work（${task.id}）。`);
    await until(() => factory.inputs.length === 4);
    assert.equal(factory.inputs[3]!.text, 'Miku 的交代：\nfourth: adjust the result');
    assert.equal(factory.opened.at(-1)!.ref, ref);
    assert.equal(work.snapshot().tasks.length, 1);
    assert.equal(await tool.execute({ taskId: task.id, message: 'main chooses immediate steering' }),
      `补充要求已提交到当前轮：work（${task.id}）。`);
    assert.equal(factory.steering.at(-1)!.text, 'Miku 的交代：\nmain chooses immediate steering');
    await tool.execute({ taskId: task.id, message: 'main chooses next turn', when: 'after' });
    assert.equal(factory.steering.at(-1)!.text, 'Miku 的交代：\nmain chooses immediate steering');
    factory.finish(task.sessionId);
    await until(() => factory.inputs.length === 5);
    assert.equal(factory.inputs[4]!.text, 'Miku 的交代：\nmain chooses next turn');
    factory.finish(task.sessionId); await work.wait(task.sessionId);
    assert.equal(work.taskResult(task.id).run.result, 'controlled result');
  } finally { await work.close(); tmp.cleanup(); }
});

test('companion task tools reject missing attachments and directories before starting or sending', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), cwd = tmp.dir('project');
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  const tools = companionTools(work);
  const start = tools.find(tool => tool.name === 'task_start')!;
  const send = tools.find(tool => tool.name === 'task_send')!;
  const plan = join(work.getSession(work.companionId).cwd, 'plan.md');
  const modelPath = plan.replaceAll('\\', '/');
  const invalid = [join(cwd, 'missing.md'), cwd, join(cwd, 'also-missing.md')];
  const error = { message: invalid.map(path => '找不到文件：' + path).join('\n') };
  try {
    writeFileSync(plan, '# Plan');
    const args = { title: '核对', brief: '按方案执行', cwd };
    await assert.rejects(start.execute({ ...args, attachments: [...invalid, modelPath] }), error);
    assert.equal(work.snapshot().tasks.length, 0);
    assert.equal(work.snapshot().runs.length, 0);

    await start.execute({ ...args, attachments: [modelPath] });
    const [task] = work.snapshot().tasks;
    assert.ok(task);
    assert.deepEqual(work.getRun(task.runId).attachments, [modelPath]);
    await until(() => factory.pending.has(task.sessionId));

    const followUp = { taskId: task.id, message: '再看方案' };
    for (const when of ['now', 'after']) {
      await assert.rejects(send.execute({ ...followUp, when, attachments: invalid }), error);
    }
    assert.equal(work.snapshot().tasks.length, 1);
    assert.equal(work.snapshot().runs.length, 1);
    assert.deepEqual(work.getRun(task.runId).directives, []);
    assert.deepEqual(factory.steering, []);

    assert.equal(await send.execute({ ...followUp, when: 'after', attachments: [modelPath] }), `补充要求已排队：核对（${task.id}）。\n已附文件：plan.md`);
    const next = work.snapshot().runs.find(run => run.id !== task.runId)!;
    assert.equal(next.sessionId, task.sessionId);
    assert.equal(next.status, 'queued');
    assert.deepEqual(next.attachments, [modelPath]);
    factory.finish(task.sessionId);
    await until(() => factory.inputs.length === 2);
    factory.finish(task.sessionId); await work.wait(task.sessionId);
  } finally { await work.close(); tmp.cleanup(); }
});

test('companion task tools leave current and quoted user attachments unchecked', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const cwd = tmp.dir('project');
  const quoted = join(cwd, 'old.md'), current = join(cwd, 'current.md');
  Object.assign(factory, {
    readEntries: async () => [{ role: 'user', id: 'older', text: '之前的材料' }],
  });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, now: clock.now, notifyCompanion: false });
  const tools = companionTools(work);
  try {
    await work.send(work.companionId, '之前的材料', 'followUp', 'user', [quoted]);
    clock.tick(work);
    await until(() => factory.pending.has(work.companionId));
    factory.finish(work.companionId); await work.wait(work.companionId);
    await work.send(work.companionId, '这次的材料', 'followUp', 'user', [current]);
    clock.tick(work);
    await until(() => factory.pending.has(work.companionId));

    const quotes = ['[uolder]'];
    await tools.find(tool => tool.name === 'task_start')!.execute({ title: '核对', brief: '参考资料', cwd, quotes });
    const task = work.snapshot().tasks[0]!;
    assert.deepEqual(work.getRun(task.runId).attachments, [current, quoted]);
    await tools.find(tool => tool.name === 'task_send')!.execute({ taskId: task.id, message: '再检查', when: 'after', quotes });
    const next = work.snapshot().runs.find(run => run.sessionId === task.sessionId && run.id !== task.runId)!;
    assert.deepEqual(next.attachments, [current, quoted]);
  } finally { await work.close(); tmp.cleanup(); }
});

test('task_start reports a full worker queue and task_status follows the actual transition', async t => {
  const tmp = temporary(), factory = new ControlledFactory(), cwd = tmp.dir('project');
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, maxWorkers: 1, notifyCompanion: false });
  t.after(async () => { await work.close(); tmp.cleanup(); });
  const first = work.delegate('first', 'hold', cwd);
  const tools = companionTools(work);
  const receipt = await tools.find(t => t.name === 'task_start')!.execute({ title:'second', cwd, brief:'check' });
  const second = work.snapshot().tasks.at(-1)!;
  const status = () => tools.find(t => t.name === 'task_status')!.execute({ taskId:second.id });
  assert.equal(receipt, `状态：排队中\n任务：second\ntaskId：${second.id}\n工作目录：${cwd.replaceAll('\\', '/')}`);
  assert.match(String(await status()), /排队中/);
  assert.ok(!factory.opened.some(o => o.id === second.sessionId));
  await work.stop(first.sessionId);
  await until(() => factory.pending.has(second.sessionId));
  assert.match(String(await status()), /进行中/);
  factory.finish(second.sessionId);
  await work.wait(second.sessionId);
  assert.match(String(await status()), /本轮已结束/);
});

test('task_start creates only a missing first-level private project directory', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const companion = work.getSession(work.companionId).cwd;
    for (const folder of ['cards', 'plans', 'research', 'projects']) assert.ok(statSync(join(companion, folder)).isDirectory());
    const start = companionTools(work).find(tool => tool.name === 'task_start')!;
    const taskStart = (cwd: string) => start.execute({ cwd, title: '小项目', brief: '开始做' });
    const projects = join(companion, 'projects');
    for (const cwd of [join(projects, 'a', 'b'), join(companion, 'research', 'not-a-project'), join(tmp.root, 'outside'),
      join(projects, 'aux'), projects + '/unused/../traversal']) {
      await assert.rejects(taskStart(cwd), /目录不存在/);
      assert.equal(existsSync(cwd), false);
    }
    assert.equal(work.listTasks().length, 0);
    const cwd = join(projects, 'small-project');
    assert.equal(existsSync(cwd), false);
    await taskStart(cwd);
    const task = work.listTasks()[0]!;
    await until(() => factory.pending.has(task.sessionId));
    assert.ok(statSync(cwd).isDirectory());
    assert.equal(factory.opened.find(session => session.id === task.sessionId)?.cwd, cwd);
    factory.finish(task.sessionId, 'done');
    await work.wait(task.sessionId);
  } finally { await work.close(); tmp.cleanup(); }
});

test('main task tools expose task IDs, status summaries, and apply existing history privacy', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const dataDir = tmp.dir('state'), cwd = tmp.dir('project');
  const work = new WorkService({ dataDir, companionPrompt: '', factory, now: clock.now, notifyCompanion: false });
  const tools = companionTools(work);
  const tool = (name: string) => tools.find(tool => tool.name === name)!;
  const trace = Array.from({ length: 23 }, (_, i) => ({ tool: 'bash', detail: 'test step ' + i }));
  factory.readSteps = async (_ref, options) => ({
    steps: options?.range ? trace.slice(-1) : trace, changes: [{ kind: 'write', path: 'check.txt' }],
  });
  try {
    assert.deepEqual(tools.map(tool => tool.name), ['task_start', 'task_send', 'task_status', 'task_stop', 'task_schedule', 'arcade_scores', 'chat_search', 'chat_view_image', 'skill_review']);
    assert.equal(await tool('task_status').execute({}), '对话里还没有任务。');
    const missing = cwd + '-missing';
    await assert.rejects(tool('task_start').execute({ cwd: missing, title: '核对', brief: '看结果' }),
      { message: `目录不存在：${missing}` });
    const research = join(work.getSession(work.companionId).cwd, 'research');
    assert.ok(existsSync(research));
    await assert.rejects(tool('task_start').execute({ cwd: research, title: '核对' }), /brief 必须为非空文本/);
    await assert.rejects(tool('task_start').execute({ cwd: research, title: '核对', brief: '  ' }), /brief 必须为非空文本/);
    assert.equal(work.listTasks().length, 0);
    const receipt = await tool('task_start').execute({ cwd: research, title: '核对', brief: '看结果' });
    const task = work.snapshot().tasks[0]!;
    assert.equal(receipt, `状态：进行中\n任务：核对\ntaskId：${task.id}\n工作目录：${research.replaceAll('\\', '/')}`);
    const listing = String(await tool('task_status').execute({}));
    for (const value of [task.id, task.title, '进行中', '开始时间']) assert.ok(listing.includes(value));
    assert.ok(!listing.includes(task.sessionId));
    await until(() => factory.pending.has(task.sessionId));
    assert.equal(factory.inputs.at(-1)?.text, 'Miku 的交代：\n看结果');
    assert.deepEqual(Object.keys(tool('task_status').parameters.properties as object), ['taskId']);
    assert.deepEqual((await work.taskSteps(task.id)).steps, trace);
    const missingTask = { message: '没有这个任务；用 task_status 不带 taskId 可以列出对话里的任务。' };
    await assert.rejects(tool('task_status').execute({ taskId: task.sessionId }), missingTask);
    await assert.rejects(tool('task_stop').execute({ taskId: 'missing' }), missingTask);
    await assert.rejects(tool('task_send').execute({ sessionId: task.sessionId, message: '旧参数' }), /taskId/);
    await assert.rejects(tool('task_send').execute({ taskId: task.id }), /message 必须为非空文本/);
    await assert.rejects(tool('task_send').execute({ taskId: task.id, message: '  ' }), /message 必须为非空文本/);
    assert.equal(await tool('task_stop').execute({ taskId: task.id }), `已请求停止：核对（${task.id}）。`);
    await work.wait(task.sessionId);
    assert.equal(work.taskResult(task.id).run.status, 'stopped');
    await tool('task_send').execute({ taskId: task.id, when: 'after', message: '继续核对' });
    await until(() => factory.pending.has(task.sessionId));
    clock.tick(work, 12 * 60_000);
    factory.finish(task.sessionId, '核对完成');
    await work.wait(task.sessionId);
    assert.equal(await tool('task_status').execute({ taskId: task.id }),
      `「核对」（taskId: ${task.id}）：本轮已结束。\n已用时间：12 分钟\n用 write/edit 改过的文件：check.txt\n工作结果：核对完成`);
    const review = tool('skill_review');
    await assert.rejects(review.execute({ action: 'review', taskId: task.sessionId }), missingTask);
    assert.deepEqual(await review.execute({ action: 'review', taskId: task.id, focus: '以后都核对' }), { taskId: task.id, status: 'running' });
    await until(() => factory.opened.some(options => options.skillReview));
    const reviewOptions = factory.opened.find(options => options.skillReview)!;
    assert.doesNotMatch(reviewOptions.appendPrompt ?? '', /你的最后一条回复是给 Miku/);
    await assert.rejects(tool('task_status').execute({ taskId: reviewOptions.id }), missingTask);
    const ordinary = work.createSession('user', '旧会话', cwd);
    await assert.rejects(tool('task_status').execute({ taskId: ordinary.id }), missingTask);
    const disk = new WorkStore(join(dataDir, 'work.sqlite'));
    try { disk.saveTask({ ...work.taskResult(task.id).task, parentSessionId: ordinary.id }); }
    finally { disk.close(); }
    await assert.rejects(tool('task_status').execute({ taskId: task.id }), missingTask);
    assert.equal(await tool('task_status').execute({}), '对话里还没有任务。');
  } finally { await work.close(); tmp.cleanup(); }
});

test('stop and backend restart preserve queued text without automatically executing it', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const options = { dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false };
  let work = new WorkService(options);
  try {
    const session = work.createSession('user', 'work', tmp.dir('project'));
    await work.send(session.id, 'first');
    const queued = await work.send(session.id, 'do not run after stop', 'followUp');
    await work.stop(session.id);
    assert.equal(work.getRun(queued.runId).status, 'stopped');
    assert.ok(!factory.inputs.some(item => item.text === 'do not run after stop'));
    await work.resume(session.id);
    await until(() => factory.pending.has(session.id));
    assert.match(factory.inputs.at(-1)!.text, /first/);
    assert.ok(!factory.inputs.at(-1)!.text.includes('do not run after stop'));
    factory.finish(session.id); await work.wait(session.id);
    await work.send(session.id, 'explicit new work');
    await until(() => factory.pending.has(session.id));
    const pending = await work.send(session.id, 'preserve across restart', 'followUp');
    await work.close();
    // Simulate a process exit before the shutdown reconciliation reached this row.
    const disk = new WorkStore(join(options.dataDir, 'work.sqlite'));
    const saved = disk.runs().find(run => run.id === pending.runId)!;
    disk.saveRun({ ...saved, status: 'queued', endedAt: undefined }); disk.close();
    const count = factory.inputs.length;
    work = new WorkService(options);
    assert.equal(work.getRun(pending.runId).status, 'interrupted');
    assert.equal(work.getRun(pending.runId).input, 'preserve across restart');
    assert.equal(factory.inputs.length, count);
    await work.send(session.id, 'continue with this corrected requirement');
    await until(() => factory.pending.has(session.id));
    factory.finish(session.id); await work.wait(session.id);
    assert.ok(!factory.inputs.some(item => item.text === 'preserve across restart'));
  } finally { await work.close(); tmp.cleanup(); }
});

test('input arriving at the end of execution starts a subsequent turn instead of being lost', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  let release!: () => void, delivering = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = factory.open.bind(factory);
  factory.open = async options => ({ ...await original(options), steer: async () => { delivering = true; await gate; return false; } });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const session = work.createSession('user', 'race', tmp.dir('project'));
    await work.send(session.id, 'first');
    await until(() => factory.pending.has(session.id));
    const receipt = work.send(session.id, 'late requirement', 'steer');
    await until(() => delivering);
    factory.finish(session.id); release();
    assert.equal((await receipt).delivery, 'queued');
    await until(() => factory.inputs.length === 2);
    assert.equal(factory.inputs[1]!.text, 'late requirement');
    factory.finish(session.id); await work.wait(session.id);
    assert.equal(work.snapshot().runs[0]!.directives.length, 0);
  } finally { release(); await work.close(); tmp.cleanup(); }
});

test('stopping during a late steering delivery cannot start a hidden follow-up', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  let release!: () => void, delivering = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = factory.open.bind(factory);
  factory.open = async options => ({ ...await original(options), steer: async () => { delivering = true; await gate; return false; } });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const session = work.createSession('user', 'stop race', tmp.dir('project'));
    await work.send(session.id, 'first');
    await until(() => factory.pending.has(session.id));
    const delivery = assert.rejects(work.send(session.id, 'late message', 'steer'), /停止/);
    await until(() => delivering);
    const stopped = work.stop(session.id);
    release(); await delivery; await stopped;
    assert.equal(factory.inputs.length, 1);
    assert.equal(work.snapshot().runs.filter(run => run.status === 'queued').length, 0);
    assert.equal(work.snapshot().runs[0]!.status, 'stopped');
  } finally { release(); await work.close(); tmp.cleanup(); }
});

test('user input queues by default; promoting or cancelling a queued message cannot execute it twice', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const session = work.createSession('user', 'queue', tmp.dir('project'));
    const first = await work.send(session.id, 'first');
    await until(() => factory.pending.has(session.id));
    const second = await work.send(session.id, 'change now');
    const third = await work.send(session.id, 'cancel this');
    const fourth = await work.send(session.id, 'next turn');
    assert.equal(second.delivery, 'queued');
    assert.equal(factory.steering.length, 0);
    const other = work.createSession('user', 'other', tmp.dir('project'));
    await assert.rejects(work.send(other.id, { queuedRunId: second.runId }, 'steer'), /当前会话/);
    assert.throws(() => work.cancelQueued(other.id, third.runId), /此会话/);
    await Promise.all([work.send(session.id, { queuedRunId: second.runId }, 'steer'), work.send(session.id, { queuedRunId: second.runId }, 'steer')]);
    assert.deepEqual(factory.steering, [{ id: session.id, text: 'change now' }]);
    assert.equal(work.getRun(second.runId).status, 'steered');
    assert.deepEqual(work.getRun(first.runId).directives, ['change now']);
    work.cancelQueued(session.id, third.runId);
    await assert.rejects(work.send(session.id, { queuedRunId: third.runId }, 'steer'), /已停止/);
    factory.finish(session.id);
    await until(() => factory.inputs.length === 2);
    // A late click after FIFO has already started this message is also safe.
    await work.send(session.id, { queuedRunId: fourth.runId }, 'steer');
    factory.finish(session.id); await work.wait(session.id);
    assert.deepEqual(factory.inputs.map(item => item.text), ['first', 'next turn']);
    assert.equal(factory.steering.length, 1);
  } finally { await work.close(); tmp.cleanup(); }
});

test('a promoted message falling past the execution boundary keeps its original queued identity', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  let release!: () => void, delivering = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const original = factory.open.bind(factory);
  factory.open = async options => ({ ...await original(options), steer: async () => { delivering = true; await gate; return false; } });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const session = work.createSession('user', 'race', tmp.dir('project'));
    await work.send(session.id, 'first');
    await until(() => factory.pending.has(session.id));
    const queued = await work.send(session.id, 'late update');
    const promotion = work.send(session.id, { queuedRunId: queued.runId }, 'steer');
    await until(() => delivering);
    factory.finish(session.id); release();
    assert.deepEqual(await promotion, { runId: queued.runId, delivery: 'queued' });
    await until(() => factory.inputs.length === 2);
    factory.finish(session.id); await work.wait(session.id);
    assert.equal(work.snapshot().runs.length, 2);
    assert.equal(work.getRun(queued.runId).status, 'returned');
    assert.equal(work.snapshot().runs[0]!.directives.length, 0);
  } finally { release(); await work.close(); tmp.cleanup(); }
});

test('task_status lists 20 recent tasks with running tasks first', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt:'', factory, maxWorkers:1, notifyCompanion:false });
  try {
    const cwd = tmp.dir('project');
    const tasks = Array.from({ length: 22 }, (_, i) => work.delegate('任务 ' + i, '检查', cwd));
    const status = companionTools(work).find(tool => tool.name === 'task_status')!;
    const listing = String(await status.execute({})).split('\n');
    assert.equal(listing.length, 20);
    assert.ok(listing[0]!.includes(tasks[0]!.id));
    assert.match(listing[0]!, /进行中，开始时间：/);
    for (const [i, task] of tasks.slice(3).reverse().entries()) assert.ok(listing[i+1]!.includes(task.id));
    assert.ok(!listing.some(row => row.includes(tasks[1]!.id) || row.includes(tasks[2]!.id)));
  } finally { await work.close(); tmp.cleanup(); }
});

test('the idle worker limit evicts by last completion, skipping queued and running workers', async () => {
  const tmp = temporary(), clock = workClock(), factory = new ControlledFactory();
  const open = factory.open.bind(factory), disposed: string[] = [];
  factory.open = async options => ({ ...await open(options), dispose: () => { disposed.push(options.id); } });
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt:'', factory, maxWorkers:1, notifyCompanion:false, now:clock.now });
  const finish = async (id: string) => {
    await until(() => factory.pending.has(id));
    clock.tick(work, 100);
    factory.finish(id);
    await work.wait(id);
  };
  try {
    const cwd = tmp.dir('project');
    const first = work.delegate('一', '检查', cwd).sessionId;
    await finish(first);
    const ref = work.getSession(first).ref;
    const second = work.delegate('二', '检查', cwd).sessionId;
    const queued = await work.send(first, '继续一');
    assert.equal(queued.delivery, 'queued');
    assert.deepEqual(disposed, []);
    await finish(second);
    await until(() => factory.pending.has(first));
    assert.deepEqual(disposed, []);
    await finish(first);
    assert.deepEqual(disposed, [second]);

    const ordinary = work.createSession('user', '旧', cwd);
    await work.send(ordinary.id, '普通会话');
    await finish(ordinary.id);
    const third = work.delegate('三', '检查', cwd).sessionId;
    await finish(third);
    assert.deepEqual(disposed, [second, first]);
    await work.send(first, '重新打开后继续');
    await until(() => factory.pending.has(first));
    assert.equal(factory.opened.at(-1)?.ref, ref);
    assert.equal(factory.inputs.at(-1)?.text, '重新打开后继续');
    assert.deepEqual(disposed, [second, first]);
  } finally { await work.close(); tmp.cleanup(); }
});

test('chat search keeps dates, original quote IDs and only reports tasks owned by this conversation', async () => {
  const tmp = temporary(), dataDir = tmp.dir('state'), cwd = tmp.dir('project');
  const factory = new ControlledFactory(), clock = workClock();
  const history = [
    { id:'older', at:new Date(2026,11,1,23,59).toISOString(), role:'user', text:'原句：奶茶\n少冰' },
    { id:'reply', at:new Date(2026,11,2,0,0).toISOString(), role:'assistant', text:'奶茶答复' },
    { id:'visible', at:new Date(2026,11,2,12,0).toISOString(), role:'notification', text:'' },
    { id:'unrelated', at:new Date(2026,11,2,12,30).toISOString(), role:'notification', text:'' },
  ] as const;
  let records = history.map(entry => ({ ...entry, text:String(entry.text) }));
  Object.assign(factory, {
    readChat: async () => records,
    readEntries: async () => records.filter(entry => entry.role === 'user'),
  });
  const work = new WorkService({ dataDir, factory, companionPrompt:'', notifyCompanion:false, now:clock.now });
  const tool = (name: string) => companionTools(work).find(tool => tool.name === name)!;
  try {
    await work.send(work.companionId, history[0].text);
    clock.tick(work);
    await until(() => factory.pending.has(work.companionId));
    factory.finish(work.companionId);
    await work.wait(work.companionId);
    const visible = work.delegate('奶茶明细', '检查', cwd);
    const unrelated = work.delegate('别的任务', '检查', cwd);
    const store = new WorkStore(join(dataDir, 'work.sqlite'));
    try { store.saveTask({ ...work.taskResult(unrelated.id).task, parentSessionId: visible.sessionId }); }
    finally { store.close(); }
    records[2]!.text = `任务结束：「奶茶明细」（taskId: ${visible.id}）\n已完成`;
    records[3]!.text = `任务结束：「别的任务」（taskId: ${unrelated.id}）\n其他结果`;
    const search = tool('chat_search');
    const result = String(await search.execute({ query:'奶茶' }));
    assert.deepEqual(result.split('\n'), [
      '[uolder] 12-01 23:59 用户：原句：奶茶 少冰',
      '12-02 00:00 我：奶茶答复',
      `12-02 12:00 任务结束：「奶茶明细」（taskId: ${visible.id}） 已完成`,
    ]);
    assert.equal(await search.execute({ query:'奶茶 少冰', from:'2026-12-01', to:'2026-12-01' }), result.split('\n')[0]);
    assert.equal(await search.execute({ query:'奶茶', from:'2026-12-02', to:'2026-12-02', limit:1 }),
      result.split('\n')[2] + '\n还有 1 条，缩小日期范围或换个词再找');
    const quotes = [result.match(/^\[u[^\]]+\]/)![0]];
    await tool('task_start').execute({ title:'重用旧话', cwd, brief:'参照之前的要求', quotes });
    const task = work.snapshot().tasks.at(-1)!;
    assert.equal(work.taskResult(task.id).run.input, 'Miku 的交代：\n参照之前的要求\n\n用户之前说的原话：\n原句：奶茶\n少冰');
    await tool('task_send').execute({ taskId:task.id, message:'再检查', when:'after', quotes });
    const sent = work.snapshot().runs.findLast(run => run.sessionId === task.sessionId)!;
    assert.match(sent.input, /用户之前说的原话：\n原句：奶茶\n少冰/);
  } finally { await work.close(); tmp.cleanup(); }
});

test('long chat search yields to stopping a worker and keeps matches across batches', async () => {
  const tmp = temporary(), dataDir = tmp.dir('state'), factory = new ControlledFactory();
  const work = new WorkService({ dataDir, factory, companionPrompt:'', notifyCompanion:false });
  const sessionId = work.companionId, db = new WorkStore(join(dataDir,'work.sqlite'));
  const at = new Date(2026,11,2,12).toISOString();
  const history = Array.from({length:1025}, (_,i) => ({id:String(i),at,role:'user',text:'消息 '+i}));
  Object.assign(factory, {readChat:async () => history});
  try {
    db.transaction(() => {
      db.saveSession({...db.session(sessionId), ref:'controlled'});
      for (const {id,text} of history) db.saveRun({id,sessionId,source:'user',input:text,
        status:'returned',startedAt:at,endedAt:at,directives:[]});
    });
    const task = work.delegate('stop','wait',tmp.dir('project'));
    await until(() => factory.pending.has(task.sessionId));
    let done = false;
    const search = work.searchCompanionChat({query:'消息',limit:2}).then(result => { done = true; return result; });
    await new Promise<void>(resolve => setImmediate(resolve));
    await work.stop(task.sessionId);
    await work.wait(task.sessionId);
    assert.equal(work.getRun(task.runId).status,'stopped');
    assert.equal(done,false);
    assert.deepEqual((await search).split('\n'), [
      '[u1023] 12-02 12:00 用户：消息 1023',
      '[u1024] 12-02 12:00 用户：消息 1024',
      '还有 1023 条，缩小日期范围或换个词再找',
    ]);
  } finally { db.close(); await work.close(); tmp.cleanup(); }
});
