import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { events, request } from '../src/client.js';
import { loadConfig } from '../src/config.js';
import type { ConversationPage, RunRecord, ServerEvent, Snapshot } from '../src/protocol.js';
import { startServer } from '../src/server.js';
import { WorkService } from '../src/work/index.js';
import { WorkStore } from '../src/work/store.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

test('the desktop pages the companion only, retaining deliveries, active previews, interactions and queued input', async t => {
  const tmp = temporary(), dataDir = tmp.dir('state'), factory = new ControlledFactory(), clock = workClock();
  const { work, close } = await startServer(loadConfig(dataDir), factory, clock.now);
  const abort = new AbortController(), streams: Promise<void>[] = [];
  t.after(async () => { abort.abort(); await Promise.all(streams); await close(); tmp.cleanup(); });
  const sessionId = work.companionId;
  const db = new WorkStore(join(dataDir, 'work.sqlite'));
  const at = new Date(clock.now() - 30_000).toISOString();
  const sample: RunRecord = { id: '', sessionId, input: 'same', result: 'reply', source: 'user',
    status: 'returned', startedAt: at, endedAt: at, directives: [] };
  try {
    db.transaction(() => {
      db.saveSession({ id: 'worker', role: 'worker', title: 'first', createdAt: at, cwd: tmp.root });
      db.saveTask({ id: 'task', sessionId: 'worker', parentSessionId: sessionId, title: 'first', goal: 'result',
        runId: 'latest', noticePending: false });
      db.saveRun({ ...sample, sessionId: 'worker', id: 'original', source: 'delegation', files: ['one.csv'] });
      db.saveRun({ ...sample, sessionId: 'worker', id: 'latest', source: 'delegation', files: ['two.csv'] });
      db.saveRun({ ...sample, id: 'r0', source: 'notification', taskIds: ['task'], reportedRuns: { task: 'original' } });
      db.saveRun({ ...sample, id: 'r1', source: 'review', result: 'hello', trigger: 'greeting' });
      db.saveRun({ ...sample, id: 'r2', startedAt: '', status: 'interrupted', error: 'not started', result: undefined });
      for (let n = 3; n < 103; n++) {
        db.saveRun({ ...sample, id: 'r' + n, directives: ['continuation'], attachments: ['one.png'] });
      }
      // No speech should take a slot away from an actual conversation.
      for (let n = 0; n < 64; n++) {
        db.saveRun({ ...sample, id: 'silent' + n, source: 'review', result: n % 2 ? '' : 'NO_REPLY\n' });
      }
      db.saveRun({ ...sample, id: 'steer', status: 'steered' });
      db.saveSession({ ...db.session(sessionId), memoryProgress: { through: 'r102' } });
    });
  } finally { db.close(); }

  const active = await work.send(sessionId, 'live');
  clock.tick(work);
  await until(() => factory.pending.has(sessionId));
  const runtime = factory.opened.find(item => item.id === sessionId)!;
  runtime.onEvent({ type: 'text', text: 'streaming' });
  runtime.onEvent({ type: 'interaction', interaction: { kind: 'confirm', id: 'dialog', title: 'decision' } });
  const queued = await work.send(sessionId, 'next');
  async function connect(desktop: boolean) {
    const received: ServerEvent[] = [];
    streams.push(events(dataDir, event => received.push(event), abort.signal, undefined, { desktop }));
    await until(() => received[0]?.type === 'snapshot');
    const snapshot = received[0]!;
    assert.equal(snapshot.type, 'snapshot');
    return snapshot;
  }
  const first = await connect(true);
  assert.equal(first.before, 'r53');
  assert.equal(first.runs.length, 54);
  assert.deepEqual(first.runs.slice(-2).map(run => run.id), [active.runId, queued.runId]);
  assert.equal(first.previews.find(x => x.runId === active.runId)?.text, 'streaming');
  assert.equal(first.interactions?.[0]?.request.id, 'dialog');
  assert.deepEqual(first.runs.find(run => run.id === 'original')?.files, ['one.csv']);
  assert.equal(first.tasks[0]?.runId, 'latest');
  const terminal = await connect(false);
  assert.equal(terminal.before, undefined);
  assert.equal(terminal.runs.length, 172);
  assert.deepEqual(terminal.runs, (await request<Snapshot>(dataDir, '/snapshot')).runs);
  factory.finish(sessionId);
  await work.wait(sessionId);
  const reconnected = await connect(true);
  assert.equal(reconnected.before, 'r54');
  assert.equal(reconnected.runs.find(run => run.id === queued.runId)?.status, 'queued');
  assert.equal(reconnected.runs.find(run => run.id === active.runId)?.status, 'returned');
  const older = (id: string) => request<ConversationPage>(dataDir, '/conversation?before=' + encodeURIComponent(id));
  const second = await older(first.before), third = await older(second.before!);
  assert.equal(second.before, 'r3');
  assert.equal(third.before, undefined);
  assert.equal(third.runs[0]?.reportedRuns?.task, 'original');
  assert.deepEqual(second.runs[0]?.attachments, ['one.png']);
  assert.deepEqual(second.runs[0]?.directives, ['continuation']);
  assert.deepEqual([...third.runs, ...second.runs, ...first.runs.filter(run => run.sessionId === sessionId && run.status === 'returned')]
    .map(run => run.id), Array.from({ length: 103 }, (_, n) => 'r' + n));
  assert.deepEqual(await older('original'), { runs: [] });
  assert.deepEqual(await older('unknown'), { runs: [] });
  assert.deepEqual(factory.inputs.map(x => x.text), ['live']);
});

test('reopening derives contact times from the matching turns even beyond the desktop page', async t => {
  const tmp = temporary(), dataDir = tmp.dir('state'), db = new WorkStore(join(dataDir, 'work.sqlite'));
  const time = (n: number) => new Date(1700000000000 + 1000 * n).toISOString();
  db.saveSession({ id: 'main', role: 'companion', title: 'Miku', cwd: tmp.root, createdAt: time(0) });
  const save = (n: number, fields: Partial<RunRecord>) => db.saveRun({
    id: String(n), sessionId: 'main', startedAt: time(n), endedAt: time(n),
    source: 'review', status: 'returned', input: '', directives: [], result: 'said', ...fields,
  });
  save(1, { source: 'user', input: 'hello' });
  save(2, { trigger: 'greeting' });
  save(3, { trigger: 'outreach', result: '' });
  save(4, { trigger: 'focus-end' });
  for (let n = 5; n < 80; n++) save(n, { source: 'notification' });
  save(80, { source: 'user', startedAt: '', status: 'interrupted', result: undefined });
  const work = new WorkService({ dataDir, companionPrompt: '', factory: new ControlledFactory() });
  t.after(async () => { await work.close(); db.close(); tmp.cleanup(); });
  const timing = db.life<{ awaitingAt: number; outreachAt: number; proactiveAt: number }>('outreach')!;
  assert.equal(timing.awaitingAt, undefined); // greetings and silent returns never expect a reply
  assert.equal(timing.outreachAt, Date.parse(time(3)));
  assert.equal(timing.proactiveAt, Date.parse(time(4)));
  await work.send('main', 'hello again');
  assert.equal(db.life<{ replyAt: number }>('chat')!.replyAt, Date.parse(time(79)));
});
