import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import test from 'node:test';
import { join } from 'node:path';
import { events, request, sendTyping } from '../src/client.js';
import { loadConfig } from '../src/config.js';
import type { MessageReceipt, RunRecord, ServerEvent, Snapshot } from '../src/protocol.js';
import { startServer } from '../src/server.js';
import { WorkService } from '../src/work/index.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

function setup(t: TestContext, withNotices = false) {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const options = { dataDir: tmp.dir('state'), companionPrompt: '', factory, now: clock.now, notifyCompanion: withNotices };
  const work = new WorkService(options);
  t.after(async () => { await work.close(); tmp.cleanup(); });
  return { tmp, factory, clock, options, work, id: work.companionId };
}

test('idle companion persists a single message immediately and opens no runtime before two seconds', async t => {
  const { work, id, factory, clock } = setup(t);
  const first = await work.send(id, '只说一句');
  assert.equal(first.delivery, 'queued');
  assert.equal(work.getRun(first.runId).input, '只说一句');
  clock.tick(work, 1999);
  assert.equal(work.getRun(first.runId).status, 'queued');
  assert.deepEqual(factory.opened, []);
  clock.tick(work, 1);
  await until(() => factory.pending.has(id));
  assert.deepEqual(factory.inputs, [{ id, text: '只说一句' }]);
  factory.finish(id); await work.wait(id);
});

test('HTTP and SSE publish a three-message batch in order and the execution and quote see all three at once', async t => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const config = loadConfig(tmp.dir('state')), { dataDir } = config;
  const { work, close } = await startServer(config, factory, clock.now);
  const id = work.companionId, received: ServerEvent[] = [], abort = new AbortController();
  const stream = events(dataDir, event => received.push(event), abort.signal);
  t.after(async () => { abort.abort(); await stream; await close(); tmp.cleanup(); });
  await until(() => received[0]?.type === 'snapshot');
  const words = ['你先听我说', '今天有点累', '[表情:委屈]'];
  const receipts: MessageReceipt[] = [];
  for (const word of words) {
    if (receipts.length) clock.tick(work, 600);
    receipts.push(await request<MessageReceipt>(dataDir, '/messages', { text: word }));
    const count = receipts.length;
    const saved = await request<RunRecord>(dataDir, `/runs/${receipts[0]!.runId}`);
    assert.deepEqual([saved.input, ...saved.directives], words.slice(0, count));
    await until(() => received.some(event => event.type === 'run' && event.run?.id === saved.id
      && event.run.status === 'queued' && event.run.directives.length === count - 1));
  }
  const runId = receipts[0]!.runId;
  assert.deepEqual(receipts, words.map(() => ({ runId, delivery: 'queued' })));
  const snapshot = await request<Snapshot>(dataDir, '/snapshot');
  const [run] = snapshot.runs.filter(run => run.sessionId === snapshot.companionId && run.source === 'user' && run.status === 'queued');
  assert.equal(run?.mergedDirectives, 2);
  assert.deepEqual([run!.input, ...run!.directives], words);
  assert.equal(snapshot.runs.length, 1);
  clock.tick(work, 1999); assert.equal(factory.opened.length, 0);
  clock.tick(work, 1);
  await until(() => factory.pending.has(id));
  const prompt = words.join('\n\n');
  assert.deepEqual(factory.inputs, [{ id, text: prompt }]);
  assert.deepEqual(work.companionInputFor(), { prompt, attachments: undefined });
  assert.deepEqual(factory.steering, []);
  factory.finish(id); await work.wait(id);
  assert.deepEqual(work.conversation(id).turns[0]?.interruptions, words.slice(1));
  Object.assign(factory, { readEntries: async () => [{ id: '12345678', role: 'user', text: prompt }] });
  assert.deepEqual(await work.companionQuotes(['u12345678']), [{ prompt }]);
});

test('POST typing is silent on its own and extends the open user batch until the last signal plus two seconds', async t => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const config = loadConfig(tmp.dir('state'));
  const { work, close } = await startServer(config, factory, clock.now);
  t.after(async () => { await close(); tmp.cleanup(); });
  const type = () => sendTyping(config.dataDir);
  const send = (text: string) => request<MessageReceipt>(config.dataDir, '/messages', { text });
  const before = work.snapshot();
  assert.deepEqual(await type(), { ok: true });
  clock.tick(work, 2000);
  assert.deepEqual(work.snapshot(), before);
  assert.equal(factory.opened.length, 0);
  await assert.rejects(request(config.dataDir, '/typing', { sessionId: work.companionId }), /空 JSON 对象/);
  const first = await send('第一条');
  for (let i = 0; i < 3; i++) {
    clock.tick(work, 1000);
    const seq = work.snapshot().seq;
    await type();
    assert.equal(work.snapshot().seq, seq);
    assert.equal(work.getRun(first.runId).status, 'queued');
  }
  assert.deepEqual(await send('还有一句'), first);
  clock.tick(work, 1000); await type();
  clock.tick(work, 1999); assert.equal(factory.opened.length, 0);
  clock.tick(work, 1);
  await until(() => factory.pending.has(work.companionId));
  assert.equal(factory.inputs[0]!.text, '第一条\n\n还有一句');
  factory.finish(work.companionId); await work.wait(work.companionId);
});

test('typing does not interrupt live steering or delay a rejected steer queued for the next turn', async t => {
  const { work, id, factory, clock } = setup(t);
  const open = factory.open.bind(factory);
  factory.open = async options => {
    const handle = await open(options);
    return { ...handle, steer: async text => text === '收尾新消息' ? false : handle.steer(text) };
  };
  const first = await work.send(id, '开始');
  clock.tick(work);
  await until(() => factory.pending.has(id));
  work.typing();
  assert.deepEqual(await work.send(id, '插话'), { runId: first.runId, delivery: 'steering' });
  assert.deepEqual(factory.steering, [{ id, text: '插话' }]);
  assert.deepEqual(work.getRun(first.runId).directives, ['插话']);
  const next = await work.send(id, '收尾新消息');
  assert.equal(next.delivery, 'queued');
  assert.deepEqual(work.getRun(first.runId).directives, ['插话']);
  assert.equal(factory.inputs.length, 1);
  factory.finish(id);
  await until(() => factory.inputs.at(-1)?.text === '收尾新消息');
  assert.equal(work.getRun(next.runId).startedAt, new Date(clock.now()).toISOString());
  factory.finish(id); await work.wait(id);
});

test('a completed task queues behind the waiting user turn and ignores typing once it is next', async t => {
  const { work, id, factory, clock, tmp } = setup(t, true);
  const user = await work.send(id, '我先说完');
  const task = work.delegate('任务', '立即开始', tmp.dir('project'));
  await until(() => factory.pending.has(task.sessionId));
  factory.finish(task.sessionId, '任务结果'); await work.wait(task.sessionId);
  const mainRuns = () => work.snapshot().runs.filter(run => run.sessionId === id);
  assert.deepEqual(mainRuns().map(run => [run.source, run.status]), [['user', 'queued'], ['notification', 'queued']]);
  const notice = mainRuns()[1]!;
  assert.deepEqual(notice.taskIds, [task.id]);
  assert.equal(notice.reportedRuns?.[task.id], task.runId);
  assert.deepEqual(await work.send(id, '最后一句'), user);
  clock.tick(work, 1999);
  assert.equal(mainRuns().length, 2);
  assert.equal(factory.inputs.filter(input => input.id === id).length, 0);
  clock.tick(work, 1);
  await until(() => factory.pending.has(id));
  work.typing();
  factory.finish(id); await work.wait(id);
  assert.deepEqual(factory.inputs.filter(input => input.id === id).map(input => input.text), ['我先说完\n\n最后一句', notice.input]);
  assert.match(notice.input, /任务结果/);
  assert.equal(work.taskResult(task.id).task.noticePending, false);
  assert.deepEqual(mainRuns().map(run => run.status), ['returned', 'returned']);
});

test('task context, attachments and slash commands stay in separate turns without splitting plain batches', async t => {
  const { work, id, factory, clock, tmp } = setup(t);
  const attachment = join(tmp.root, 'image.png');
  const context = { taskId: 'task', title: '标题', text: '批注', notes: ['保留'] };
  const text = ['普通', '批注', '有附件', '/reload', '普通后续', '再补一句'];
  const receipts = [];
  for (const [i, word] of text.entries()) {
    receipts.push(await work.send(id, word, undefined, 'user', i === 2 ? [attachment] : undefined, i === 1 ? context : undefined));
  }
  assert.equal(new Set(receipts.map(item => item.runId)).size, 5);
  assert.deepEqual(work.getRun(receipts[1]!.runId).taskMessages, [context]);
  assert.deepEqual(work.getRun(receipts[2]!.runId).attachments, [attachment]);
  clock.tick(work);
  for (const prompt of [...text.slice(0, 4), text.slice(4).join('\n\n')]) {
    await until(() => factory.inputs.at(-1)?.text === prompt);
    factory.finish(id);
  }
  await work.wait(id);
  assert.equal(factory.inputs.length, 5);
});

test('typing alone delays neither proactive runs nor worker follow-ups', async t => {
  const { work, id, factory, tmp } = setup(t);
  const worker = work.delegate('工作', '首轮', tmp.dir('project'));
  await until(() => factory.pending.has(worker.sessionId));
  work.typing();
  const outreach = work.submit(id, '主动开口', 'review');
  const next = await work.send(worker.sessionId, '原工作下一轮');
  assert.equal(outreach.status, 'running');
  assert.equal(next.delivery, 'queued');
  factory.finish(worker.sessionId);
  await until(() => factory.inputs.some(input => input.text === '原工作下一轮'));
  assert.equal(work.getRun(next.runId).status, 'running');
  assert.deepEqual(factory.inputs.filter(input => input.id === id).map(input => input.text), ['主动开口']);
  factory.finish(worker.sessionId); factory.finish(id);
  await work.wait(worker.sessionId); await work.wait(id);
});

test('closing a waiting batch keeps its messages interrupted and never replays them', async t => {
  const { work, id, factory, clock, options } = setup(t);
  const receipt = await work.send(id, '等待中的消息');
  await work.send(id, '[表情:委屈]');
  work.typing();
  await work.close();
  const reopened = new WorkService(options);
  try {
    clock.tick(reopened, 10_000);
    const run = reopened.getRun(receipt.runId);
    assert.equal(run.status, 'interrupted');
    assert.deepEqual([run.input, ...run.directives], ['等待中的消息', '[表情:委屈]']);
    assert.equal(factory.opened.length, 0);
  } finally { await reopened.close(); }
});
