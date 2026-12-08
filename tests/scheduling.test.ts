import assert from 'node:assert/strict';
import test from 'node:test';
import { companionTools } from '../src/companion/index.js';
import { WorkService } from '../src/work/index.js';
import { prepareSchedule } from '../src/work/schedules.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

const day = 86400000;
const epoch = Date.parse('2026-11-17T00:00:00Z');

test('ordinary history pages the latest three actual turns, preserving steering and keeping tool traces and partial replies opt-in', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), factory, companionPrompt: '' });
  const tools = companionTools(work), history = tools.find(tool => tool.name === 'session_history')!;
  try {
    const session = work.createSession('user', '海报', tmp.dir('poster')), sessionId = session.id;
    for (const input of ['第一轮', '第二轮', '第三轮', '第四轮']) {
      await work.send(sessionId, input);
      await until(() => factory.pending.has(sessionId));
      if (input === '第三轮') {
        const queued = await work.send(sessionId, '手机端先别动');
        await work.send(sessionId, { queuedRunId: queued.runId }, 'steer');
      }
      if (input === '第四轮') {
        factory.opened.at(-1)!.onEvent({ type: 'text', text: '未完成的过程文字' });
        await work.stop(sessionId);
      } else { factory.finish(sessionId, input + '答复'); await work.wait(sessionId); }
    }
    const page = await history.execute({ sessionId }) as ReturnType<WorkService['conversation']>;
    assert.deepEqual(page.turns.map(t => t.input), ['第二轮', '第三轮', '第四轮']);
    assert.deepEqual(page.turns[1]!.interruptions, ['手机端先别动']);
    assert.equal(page.turns[1]!.reply, '第三轮答复');
    assert.equal(page.turns[2]!.status, 'stopped'); assert.equal(page.turns[2]!.reply, undefined);
    assert.doesNotMatch(JSON.stringify(page), /controlled history|未完成的过程文字/);
    await work.send(sessionId, '另一轮');
    const earlier = await history.execute({ sessionId, before: page.nextBefore }) as typeof page;
    assert.deepEqual(earlier.turns.map(t => t.input), ['第一轮']); assert.equal(earlier.nextBefore, undefined);
    assert.match(JSON.stringify(await history.execute({ sessionId, view: 'trace' })), /controlled history/);
  } finally { await work.close(); tmp.cleanup(); }
});

test('global FIFO admits workers, user sessions and follow-ups through one queue; main stays available', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const clock = workClock();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, maxWorkers: 1, notifyCompanion: false, now: clock.now });
  try {
    const first = work.delegate('first', 'one', tmp.dir('project'));
    const second = work.delegate('second', 'two', tmp.dir('project'));
    const followUp = await work.send(first.sessionId, 'one more');
    const user = work.createSession('user', 'user', tmp.dir('project'));
    const input = await work.send(user.id, 'user work');
    assert.equal(input.delivery, 'queued');
    assert.equal(work.taskResult(second.id).run.status, 'queued');
    const promoted = await work.send(second.sessionId, { queuedRunId: second.runId }, 'steer');
    assert.equal(promoted.delivery, 'queued'); // No running turn to steer, no bypass.
    const main = await work.send(work.companionId, 'chat now');
    assert.equal(main.delivery, 'queued');
    clock.tick(work);
    assert.equal(work.getRun(main.runId).status, 'running');
    await until(() => factory.pending.size === 2);
    assert.equal(factory.opened.some(item => item.id === second.sessionId), false);
    factory.finish(work.companionId); await work.wait(work.companionId);
    factory.finish(first.sessionId); await work.wait(first.sessionId);
    await until(() => factory.pending.has(second.sessionId));
    assert.equal(work.getRun(followUp.runId).status, 'queued');
    factory.finish(second.sessionId); await work.wait(second.sessionId);
    await until(() => factory.inputs.some(item => item.text === 'one more'));
    factory.finish(first.sessionId); await work.wait(first.sessionId);
    await until(() => factory.pending.has(user.id));
    factory.finish(user.id); await work.wait(user.id);
    assert.deepEqual(factory.inputs.filter(item => item.id !== work.companionId).map(item => item.text), ['one', 'two', 'one more', 'user work']);
  } finally { await work.close(); tmp.cleanup(); }
});

test('global queue skips busy sessions, cancellation updates worker state, failure releases capacity and restart does not replay', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const options = { dataDir: tmp.dir('state'), companionPrompt: '', factory, maxWorkers: 2, notifyCompanion: false };
  let work = new WorkService(options);
  try {
    const a = work.delegate('a', 'a', tmp.dir('project'));
    const b = work.delegate('b', 'b', tmp.dir('project'));
    await work.send(a.sessionId, 'a next');
    const c = work.delegate('c', 'cancel this', tmp.dir('project'));
    const next = await work.send(c.sessionId, 'replacement');
    work.cancelQueued(c.sessionId, c.runId);
    assert.equal(work.taskResult(c.id).run.id, next.runId);
    assert.equal(work.listTasks().find(item => item.id === c.id)?.status, 'queued');
    await until(() => factory.pending.size === 2);
    factory.pending.get(b.sessionId)!.reject(new Error('provider failed'));
    await work.wait(b.sessionId);
    await until(() => factory.pending.has(c.sessionId)); // a-next cannot run yet.
    assert.equal(factory.inputs.some(item => item.text === 'cancel this'), false);
    assert.equal(factory.inputs.some(item => item.text === 'a next'), false);
    const d = work.delegate('d', 'never replay', tmp.dir('project'));
    const main = work.companionId;
    await work.close();
    const count = factory.inputs.length;
    work = new WorkService(options);
    work.backgroundTick();
    assert.equal(work.companionId, main);
    assert.equal(work.taskResult(d.id).run.status, 'interrupted');
    assert.equal(factory.inputs.length, count);
    await work.resume(d.sessionId);
    await until(() => factory.pending.has(d.sessionId));
    assert.match(factory.inputs.at(-1)!.text, /never replay/);
    factory.finish(d.sessionId); await work.wait(d.sessionId);
  } finally { await work.close(); tmp.cleanup(); }
});

test('schedule times use Croner timezones, explicit directories and unambiguous one-shot times', () => {
  const tmp = temporary();
  const base = { title: 'check', goal: 'read only', cwd: tmp.dir('project'), timezone: 'Asia/Shanghai' };
  try {
    assert.equal(prepareSchedule({ ...base, when: '0 9 * * *' }, epoch).nextRunAt, epoch + 3600000);
    assert.equal(prepareSchedule({ ...base, timezone: 'UTC', when: '0 9 * * *' }, epoch).nextRunAt, epoch + 9 * 3600000);
    assert.equal(prepareSchedule({ ...base, when: 'in 30m' }, epoch).when, new Date(epoch + 1800000).toISOString());
    assert.equal(prepareSchedule({ ...base, when: 'every 2h' }, epoch).nextRunAt, epoch + 7200000);
    assert.throws(() => prepareSchedule({ ...base, when: 'every 0s' }, epoch));
    assert.throws(() => prepareSchedule({ ...base, when: '2026-11-18T09:00:00' }, epoch), /时区/);
    assert.throws(() => prepareSchedule({ ...base, when: 'every 2h', cwd: '.' }, epoch), /绝对路径/);
    assert.throws(() => prepareSchedule({ ...base, when: 'not a schedule' }, epoch));
    assert.throws(() => prepareSchedule({ ...base, when: 'every 2h', timezone: 'invalid/zone' }, epoch));
  } finally { tmp.cleanup(); }
});

test('each scheduled occurrence uses a fresh ordinary worker, queues normally, reports promptly and never overlaps', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  let now = epoch;
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: 'main identity', factory, maxWorkers: 1, now: () => now });
  work.setCompanionTools(companionTools(work));
  try {
    const busy = work.delegate('busy', 'work', tmp.dir('project'));
    const job = work.saveSchedule({ title: 'daily', goal: 'scheduled goal', cwd: tmp.dir('project'), when: 'every 1h' });
    now += 3600000; work.backgroundTick();
    const first = work.taskResult(work.listSchedules()[0]!.lastTaskId!);
    assert.equal(first.run.status, 'queued');
    assert.equal(work.listSchedules()[0]!.nextRunAt, now + 3600000);
    now += day; work.backgroundTick();
    assert.equal(work.snapshot().tasks.length, 2); // Do not accumulate occurrences while queued.
    await until(() => factory.pending.has(busy.sessionId));
    factory.finish(busy.sessionId); await work.wait(busy.sessionId);
    await until(() => factory.pending.has(first.session.id));
    work.backgroundTick(); assert.equal(work.snapshot().tasks.length, 2);
    const options = factory.opened.find(item => item.id === first.session.id)!;
    assert.equal(options.projectContext, true);
    assert.deepEqual(options.tools?.map(t => t.name), ['skills_list','skill_view','skill_manage','work_deliver']);
    assert.ok(!options.appendPrompt?.includes('main identity'));
    factory.finish(first.session.id, 'scheduled result'); await work.wait(first.session.id);
    await until(() => factory.inputs.some(item => item.text.startsWith('工作有更新') && item.text.includes(first.task.sessionId)));
    work.backgroundTick();
    const second = work.taskResult(work.listSchedules()[0]!.lastTaskId!);
    assert.notEqual(second.session.id, first.session.id);
    assert.equal(work.snapshot().tasks.length, 3); // One occurrence, not a replay of all missed hours.
    work.controlSchedule(job.id, 'pause');
    assert.equal(work.taskResult(second.task.id).run.status, 'running'); // Pause is not stop.
    await work.stop(second.session.id);
    now += day; work.backgroundTick(); assert.equal(work.snapshot().tasks.length, 3);
  } finally { await work.close(); tmp.cleanup(); }
});

test('schedule cancellation, persisted timing and interrupted work remain explicit across backend restarts', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  let now = epoch;
  const options = { dataDir: tmp.dir('state'), companionPrompt: '', factory, maxWorkers: 1, now: () => now, notifyCompanion: false };
  let work = new WorkService(options);
  try {
    const base = { title: 'scheduled', goal: 'work', cwd: tmp.dir('project'), when: 'in 1h' };
    work.delegate('busy', 'work', base.cwd);
    const job = work.saveSchedule(base);
    now += 3600000; work.backgroundTick();
    const queued = work.taskResult(work.listSchedules()[0]!.lastTaskId!);
    assert.equal(queued.run.status, 'queued');
    work.controlSchedule(job.id, 'remove');
    assert.equal(work.taskResult(queued.task.id).run.status, 'stopped');
    assert.equal(work.listSchedules().length, 0);
    const next = work.saveSchedule({ ...base, when: 'every 1h' });
    now += 3600000; work.backgroundTick();
    assert.equal(work.listSchedules()[0]!.lastTaskId !== undefined, true);
    await work.close(); work = new WorkService(options);
    assert.equal(work.listSchedules()[0]!.enabled, false);
    assert.match(work.listSchedules()[0]!.lastError!, /中断/);
    const count = work.snapshot().tasks.length;
    now += day; work.backgroundTick(); assert.equal(work.snapshot().tasks.length, count);
    work.controlSchedule(next.id, 'resume'); // Future occurrence, not replaying interrupted turn.
    const future = work.listSchedules()[0]!.nextRunAt!;
    await work.close(); work = new WorkService(options);
    // An explicit resume must survive restart even though the old occurrence is interrupted.
    assert.equal(work.listSchedules()[0]!.enabled, true);
    now = future; work.backgroundTick();
    assert.equal(work.snapshot().tasks.length, count + 1);
  } finally { await work.close(); tmp.cleanup(); }
});
