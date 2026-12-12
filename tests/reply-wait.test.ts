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

async function desktopStream(t: TestContext, dataDir: string) {
  const abort = new AbortController();
  let owner: string | undefined;
  const stream = events(dataDir, event => {
    if (event.type === 'snapshot') owner = event.composerId;
  }, abort.signal, undefined, { desktop: true });
  const close = async () => { abort.abort(); await stream; };
  t.after(close);
  await until(() => !!owner);
  return { close, type: (draft: boolean) => sendTyping(dataDir, draft, owner!) };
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

test('POST typing waits indefinitely on a draft and measures two seconds from the last message, not the clear', async t => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const config = loadConfig(tmp.dir('state'));
  const { work, close } = await startServer(config, factory, clock.now);
  t.after(async () => { await close(); tmp.cleanup(); });
  const { type } = await desktopStream(t, config.dataDir);
  const send = (text: string) => request<MessageReceipt>(config.dataDir, '/messages', { text });
  const before = work.snapshot();
  assert.deepEqual(await type(true), { ok: true });
  clock.tick(work, 2000);
  assert.deepEqual(work.snapshot(), before);
  await assert.rejects(request(config.dataDir, '/typing', {}), /draft 必须为布尔值/);
  await assert.rejects(request(config.dataDir, '/typing', { draft: 'false' }), /draft 必须为布尔值/);
  const first = await send('第一条');
  clock.tick(work, 2 * 60 * 60_000);
  assert.equal(factory.opened.length, 0);
  assert.equal(work.getRun(first.runId).status, 'queued');
  assert.deepEqual(await send('还有一句'), first);
  clock.tick(work, 1000);
  const seq = work.snapshot().seq;
  assert.deepEqual(await type(false), { ok: true });
  assert.equal(work.snapshot().seq, seq);
  clock.tick(work, 999);
  assert.equal(factory.opened.length, 0);
  clock.tick(work, 1);
  await until(() => factory.pending.has(work.companionId));
  assert.equal(factory.inputs[0]!.text, '第一条\n\n还有一句');
  factory.finish(work.companionId); await work.wait(work.companionId);
});

test('only the current desktop stream owns typing, even with a terminal connected', async t => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const config = loadConfig(tmp.dir('state'));
  const { work, close } = await startServer(config, factory, clock.now);
  const abort = new AbortController();
  let snapshot: Snapshot | undefined;
  const terminal = events(config.dataDir, event => { if (event.type === 'snapshot') snapshot = event; }, abort.signal);
  t.after(async () => { abort.abort(); await terminal; await close(); tmp.cleanup(); });
  await until(() => !!snapshot);
  assert.equal(snapshot?.composerId, undefined);
  const old = await desktopStream(t, config.dataDir);
  await old.type(true);
  const current = await desktopStream(t, config.dataDir);
  await current.type(true);
  const receipt = await request<MessageReceipt>(config.dataDir, '/messages', { text: '等窗口关闭' });
  await old.close();
  await assert.rejects(old.type(false), /连接已失效/);
  clock.tick(work, 60_000);
  assert.equal(work.getRun(receipt.runId).status, 'queued');
  await current.close();
  await until(() => factory.pending.has(work.companionId));
  await assert.rejects(current.type(true), /连接已失效/);
  assert.equal(factory.inputs[0]?.text, '等窗口关闭');
  factory.finish(work.companionId); await work.wait(work.companionId);
});

test('while the companion replies, ordinary user messages batch for the next turn and honor the draft', async t => {
  const { work, id, factory, clock } = setup(t);
  const first = await work.send(id, '开始');
  clock.tick(work);
  await until(() => factory.pending.has(id));
  work.typing(true);
  const next = await work.send(id, '第一条下一轮消息');
  assert.equal(next.delivery, 'queued');
  assert.deepEqual(await work.send(id, '第二条下一轮消息'), next);
  assert.deepEqual(work.getRun(first.runId).directives, []);
  assert.deepEqual(factory.steering, []);
  factory.finish(id);
  await until(() => work.getRun(first.runId).status === 'returned');
  clock.tick(work, 20_000);
  assert.equal(work.getRun(next.runId).status, 'queued');
  work.typing(false);
  clock.tick(work, 0);
  await until(() => factory.pending.has(id));
  assert.equal(factory.inputs.at(-1)?.text, '第一条下一轮消息\n\n第二条下一轮消息');
  factory.finish(id); await work.wait(id);
  assert.equal(factory.inputs.length, 2);
});

test('explicit steer can promote a queued batch without replaying it, even with a draft', async t => {
  const { work, id, factory, clock } = setup(t);
  const first = await work.send(id, '开始');
  clock.tick(work);
  await until(() => factory.pending.has(id));
  work.typing(true);
  assert.deepEqual(await work.send(id, '显式插话', 'steer'), { runId: first.runId, delivery: 'steering' });
  const queued = await work.send(id, '排队补充');
  await work.send(id, '连着补充');
  assert.deepEqual(await work.send(id, { queuedRunId: queued.runId }, 'steer'), { runId: first.runId, delivery: 'steering' });
  assert.deepEqual(factory.steering.map(s => s.text), ['显式插话', '排队补充\n\n连着补充']);
  assert.equal(work.getRun(queued.runId).status, 'steered');
  factory.finish(id); await work.wait(id);
  work.typing(false);
  clock.tick(work);
  assert.equal(factory.inputs.length, 1);
});

test('while the companion replies, the next batch still waits two seconds after its last message', async t => {
  const { work, id, factory, clock } = setup(t);
  const first = await work.send(id, '开始');
  clock.tick(work);
  await until(() => factory.pending.has(id));
  const next = await work.send(id, '短回复时发来的消息');
  factory.finish(id);
  await until(() => work.getRun(first.runId).status === 'returned');
  clock.tick(work, 1999);
  assert.equal(work.getRun(next.runId).status, 'queued');
  clock.tick(work, 1);
  await until(() => factory.pending.has(id));
  assert.equal(factory.inputs.at(-1)?.text, '短回复时发来的消息');
  factory.finish(id); await work.wait(id);
});

test('promoting a waiting batch keeps text accepted while steering was serialized', async t => {
  const { work, id, factory, clock } = setup(t);
  const first = await work.send(id, '开始');
  clock.tick(work);
  await until(() => factory.pending.has(id));
  const queued = await work.send(id, '先说这句');
  const promotion = work.send(id, { queuedRunId: queued.runId }, 'steer');
  assert.deepEqual(await work.send(id, '再补一句'), queued);
  assert.deepEqual(await promotion, { runId: first.runId, delivery: 'steering' });
  assert.deepEqual(factory.steering, [{ id, text: '先说这句\n\n再补一句' }]);
  assert.deepEqual(work.getRun(queued.runId).directives, ['再补一句']);
  factory.finish(id); await work.wait(id);
  clock.tick(work);
  assert.equal(factory.inputs.length, 1);
});

test('a completed task stays pending through the waiting user turn, but a draft alone does not delay delivery', async t => {
  const { work, id, factory, clock, tmp } = setup(t, true);
  const user = await work.send(id, '我先说完');
  const task = work.delegate('任务', '立即开始', tmp.dir('project'));
  await until(() => factory.pending.has(task.sessionId));
  factory.finish(task.sessionId, '任务结果'); await work.wait(task.sessionId); await work.wait(id);
  const mainRuns = () => work.snapshot().runs.filter(run => run.sessionId === id);
  assert.deepEqual(mainRuns().map(run => [run.source, run.status]), [['user', 'queued']]);
  assert.equal(work.taskResult(task.id).task.noticePending, true);
  assert.deepEqual(await work.send(id, '最后一句'), user);
  clock.tick(work, 1999);
  assert.equal(mainRuns().length, 1);
  assert.equal(factory.inputs.filter(input => input.id === id).length, 0);
  clock.tick(work, 1);
  await until(() => factory.pending.has(id));
  work.typing(true);
  factory.finish(id); await work.wait(id);
  const notice = mainRuns()[1]!;
  assert.deepEqual(notice.taskIds, [task.id]);
  assert.equal(notice.reportedRuns?.[task.id], task.runId);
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
  work.typing(true);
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
  work.typing(true);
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

test('clearing a long-held draft releases an overdue message without another clock tick', async t => {
  const tmp = temporary(), factory = new ControlledFactory(), clock = workClock();
  const config = loadConfig(tmp.dir('state'));
  const { work, close } = await startServer(config, factory, clock.now);
  t.after(async () => { await close(); tmp.cleanup(); });
  const { type } = await desktopStream(t, config.dataDir);
  await type(true);
  const receipt = await request<MessageReceipt>(config.dataDir, '/messages', { text: '等我把草稿清空' });
  clock.tick(work, 24 * 60 * 60_000);
  assert.equal(work.getRun(receipt.runId).status, 'queued');
  assert.deepEqual(factory.opened, []);
  await type(false);
  assert.equal(work.getRun(receipt.runId).status, 'running');
  await until(() => factory.pending.has(work.companionId));
  assert.equal(factory.inputs[0]?.text, '等我把草稿清空');
  factory.finish(work.companionId); await work.wait(work.companionId);
});
