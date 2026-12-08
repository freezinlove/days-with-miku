import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkService } from '../src/work/index.js';
import { companionTools } from '../src/companion/index.js';
import { WorkStore } from '../src/work/store.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

test('resolves session and legacy task IDs and suggests up to five recent tasks', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const cwd = tmp.dir('project');
    assert.throws(() => work.resolveSession('missing'), { message: '找不到任务：missing' });
    const ordinary = work.createSession('user', 'ordinary', cwd);
    const tasks = Array.from({ length: 6 }, (_, i) => work.delegate(`task ${i}`, 'check', cwd));
    const task = tasks[0]!;
    assert.equal(work.resolveSession(work.companionId), work.companionId);
    assert.equal(work.resolveSession(ordinary.id), ordinary.id);
    assert.equal(work.resolveSession(task.sessionId), task.sessionId);
    assert.equal(work.resolveSession(task.id), task.sessionId);
    assert.deepEqual(work.taskResult(task.sessionId), work.taskResult(task.id));
    assert.throws(() => work.resolveSession('missing'), { message: [
      '找不到任务：missing', ...tasks.slice(1).reverse().map(item => `「${item.title}」sessionId：${item.sessionId}`),
    ].join('\n') });
  } finally { await work.close(); tmp.cleanup(); }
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

test('idle outreach offers a candidate once across turns and backend restarts', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  t.mock.method(Math, 'random', () => 0.5);
  const tmp = temporary(), factory = new ControlledFactory(), dataDir = tmp.dir('state');
  const options = { dataDir, factory, personalMemory: true, companionPrompt: '', notifyCompanion: false };
  let work = new WorkService(options);
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  try {
    const s = work.createSession('user', '方法来源', tmp.dir('project'));
    const main = work.companionId;
    const candidate = work.skills.candidates.stage('new-method', 'fixture', { sessionId: s.id, title: s.title, runIds: [] },
      [{ path: join(dataDir, 'pi', 'skills', 'new-method', 'SKILL.md'), before: null, after: 'fixture' }],
      [], { title: 'new-method', summary: '新的核对方法。' })!;
    work.startBackground();
    t.mock.timers.tick(30 * 60_000); await flush();
    const first = factory.inputs.filter(item => item.id === main).at(-1)!;
    assert.match(first.text, new RegExp(candidate));
    assert.match(first.text, /新的核对方法/);
    assert.ok(factory.opened.findLast(o => o.id === main)?.speakingFirst);
    factory.finish(main, `[新的核对方法](miku:skill/${candidate})`); await work.wait(main);
    t.mock.timers.tick(120 * 60_000); await flush();
    assert.doesNotMatch(factory.inputs.filter(i => i.id === main).at(-1)!.text, new RegExp(candidate));
    factory.finish(main, '聊聊别的'); await work.wait(main);
    await work.close();
    work = new WorkService(options); work.startBackground();
    t.mock.timers.tick(30 * 60_000); await flush();
    assert.equal(factory.inputs.filter(i => i.id === main).length, 3);
    assert.equal(factory.inputs.filter(i => i.text.includes(candidate)).length, 1);
    factory.finish(main, '继续聊天'); await work.wait(main);
  } finally { await work.close(); tmp.cleanup(); }
});

test('storage failure releases execution bookkeeping, blocks new work and preserves interruption on restart', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), dataDir = tmp.dir('state');
  let work = new WorkService({ dataDir, companionPrompt: 'main', factory, notifyCompanion: false });
  const session = work.createSession('user', 'storage failure', tmp.dir('project'));
  const run = await work.send(session.id, 'work'); await until(() => factory.pending.has(session.id));
  const db = (work as unknown as { store: { db: DatabaseSync } }).store.db;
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
    return { ...session, run: text => text.startsWith('工作有更新') && ++attempts === 1 ? Promise.reject(new Error('notice transport failed')) : session.run(text) };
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
    assert.ok(main.tools?.some(tool => tool.name === 'work_delegate'));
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
      assert.equal(work.getSession(id).workspaceId, undefined);
      assert.equal(factory.opened.find(o => o.id === id)?.cwd, project);
    }
    writeFileSync(join(project, 'shared.txt'), 'visible immediately');
    assert.equal(readFileSync(join(work.getSession(b.sessionId).cwd, 'shared.txt'), 'utf8'), 'visible immediately');
    assert.throws(() => work.submit(user.id, 'second concurrent execution'), /正在运行/);
    for (const id of [a.sessionId, b.sessionId, user.id, nested.id]) { factory.finish(id); await work.wait(id); }
    assert.ok(!('files' in work.snapshot()));
    const db = new DatabaseSync(join(state, 'work.sqlite'), { readOnly: true });
    try { assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name), ['runs', 'schedules', 'sessions', 'tasks']); }
    finally { db.close(); }
    assert.equal(existsSync(join(state, 'workspaces')), false);
    assert.equal(existsSync(join(state, 'file-versions')), false);
    assert.equal(work.taskResult(a.id).run.revisionId, undefined);
  } finally { await work.close(); tmp.cleanup(); }
});

test('a user message arriving during notification startup stays a user turn if Pi has already finished', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory });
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
    await until(() => factory.pending.has(work.companionId));
    const followup = work.snapshot().runs.find(run => run.input === '我接着说')!;
    assert.equal(followup.source, 'user');
    assert.deepEqual(work.snapshot().runs.find(run => run.source === 'notification')!.directives, []);
    assert.equal(factory.inputs.filter(input => input.text === '我接着说').length, 1);
    factory.finish(work.companionId); await work.wait(work.companionId);
  } finally { release(); await work.close(); tmp.cleanup(); }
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
    assert.equal(factory.inputs.filter(input => input.text.startsWith('工作有更新')).length, 0);
    factory.finish(work.companionId); await work.wait(work.companionId);
    await until(() => work.snapshot().tasks.every(task => !task.noticePending));
    const notices = factory.inputs.filter(input => input.text.startsWith('工作有更新'));
    assert.equal(notices.length, 1);
    const payload = JSON.parse(notices[0]!.text.slice('工作有更新：'.length, -1));
    assert.equal(payload.find((item: { sessionId: string }) => item.sessionId === first.sessionId).result, finalReply);
    assert.equal(payload.find((item: { sessionId: string }) => item.sessionId === second.sessionId).result, 'another detail');
    assert.ok(payload.every((item: object) => !('id' in item)));
    assert.ok(payload.every((item: { status: string }) => item.status === 'returned'));
    assert.doesNotMatch(notices[0]!.text, /PRIVATE_INTERMEDIATE_TEXT|PRIVATE_TOOL_TRACE|do first/);
    assert.equal(work.taskResult(first.sessionId).run.result, finalReply);
    assert.equal(work.snapshot().runs.find(run => run.source === 'notification')!.input, notices[0]!.text);
  } finally { await work.close(); tmp.cleanup(); }
});

test('worker failures and empty replies report their actual state without manufacturing a conclusion', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const clock = workClock();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, now: clock.now });
  try {
    const failed = work.delegate('failed', 'check', tmp.dir('project'));
    const empty = work.delegate('empty', 'check', tmp.dir('project'));
    work.submit(work.companionId, 'busy');
    clock.tick(work);
    await until(() => factory.pending.size === 3);
    factory.pending.get(failed.sessionId)!.reject(new Error('provider failed'));
    factory.finish(empty.sessionId, '');
    await work.wait(failed.sessionId); await work.wait(empty.sessionId);
    factory.finish(work.companionId); await work.wait(work.companionId);
    await until(() => work.snapshot().tasks.every(task => !task.noticePending));
    const notice = factory.inputs.find(item => item.text.startsWith('工作有更新：'))!;
    const payload = JSON.parse(notice.text.slice('工作有更新：'.length, -1));
    assert.equal(payload.find((item: { sessionId: string }) => item.sessionId === failed.sessionId).error, 'provider failed');
    assert.equal(payload.find((item: { sessionId: string }) => item.sessionId === failed.sessionId).status, 'failed');
    assert.equal(payload.find((item: { sessionId: string }) => item.sessionId === empty.sessionId).result, '');
    assert.equal(payload.find((item: { sessionId: string }) => item.sessionId === empty.sessionId).status, 'returned');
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
    const tool = companionTools(work).find(tool => tool.name === 'work_message')!;
    await tool.execute({ sessionId: task.sessionId, message: 'fourth: adjust the result' });
    await until(() => factory.inputs.length === 4);
    assert.equal(factory.inputs[3]!.text, 'fourth: adjust the result');
    assert.equal(factory.opened.at(-1)!.ref, ref);
    assert.equal(work.snapshot().tasks.length, 1);
    await tool.execute({ sessionId: task.sessionId, message: 'main chooses immediate steering' });
    assert.equal(factory.steering.at(-1)!.text, 'main chooses immediate steering');
    await tool.execute({ sessionId: task.sessionId, message: 'main chooses next turn', mode: 'followUp' });
    assert.equal(factory.steering.at(-1)!.text, 'main chooses immediate steering');
    factory.finish(task.sessionId);
    await until(() => factory.inputs.length === 5);
    assert.equal(factory.inputs[4]!.text, 'main chooses next turn');
    factory.finish(task.sessionId); await work.wait(task.sessionId);
    assert.equal(work.taskResult(task.id).run.result, 'controlled result');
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
