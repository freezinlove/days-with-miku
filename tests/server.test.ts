import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import { events, request } from '../src/client.js';
import type { AboutYou, AboutYouEdit, ResourceInfo, ServerEvent, SkillsOverview } from '../src/protocol.js';
import type { MessageReceipt, RunRecord, ScheduleRecord, TaskRecord } from '../src/work/index.js';
import { ControlledFactory, temporary, until } from './helpers.js';

test('a lost message receipt is uncertain, never retried or confused with explicit rejection', async () => {
  const tmp = temporary();
  let posts = 0;
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (++posts === 1) return res.destroy();
      res.writeHead(400); res.end(JSON.stringify({ error: '未接收原因' }));
    });
  });
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
    writeFileSync(join(tmp.root, 'server.json'), JSON.stringify({ port: addr.port, token: 'test' }));
    const send = () => request(tmp.root, '/messages', { text: '同一段文字' });
    await assert.rejects(send, /发送结果待确认/);
    assert.equal(posts, 1);
    await assert.rejects(send, /未接收原因/);
    assert.equal(posts, 2);
  } finally { server.closeAllConnections(); server.close(); tmp.cleanup(); }
});

test('about-you HTTP reads missing and exact text, saves and clears before invalidating', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const app = await startServer(config, new ControlledFactory());
  const abort = new AbortController(), seen: ServerEvent[] = [];
  const listening = events(config.dataDir, event => { seen.push(event); }, abort.signal);
  const note = join(config.dataDir, 'memory', 'about-you.md');
  const get = () => request<AboutYou>(config.dataDir, '/about-you');
  const save = (text: string, expected: string) => request<AboutYou>(config.dataDir, '/about-you', { text, expected } satisfies AboutYouEdit);
  try {
    await until(() => seen.some(e => e.type === 'snapshot'));
    assert.deepEqual(await get(), { text: '' });
    assert.equal(existsSync(note), false);
    await assert.rejects(request(config.dataDir, '/about-you', { text: false }), /text 必须为文本/);
    const text = '  喜欢雨声。\r\n- 不喝咖啡。\n';
    await assert.rejects(request(config.dataDir, '/about-you', { text }), /原文/);
    await assert.rejects(save('🌧'.repeat(1501), ''), /1500/);
    assert.deepEqual(await save(text, ''), { text });
    await until(() => seen.some(e => e.type === 'about-you'));
    const event = seen.find(e => e.type === 'about-you')!;
    assert.ok(event.type === 'about-you');
    assert.deepEqual(Object.keys(event).sort(), ['seq', 'sessionId', 'type']);
    assert.equal(event.sessionId, app.work.companionId);
    assert.equal(readFileSync(note, 'utf8'), text);
    assert.deepEqual(await get(), { text });
    const latest = '- 乌龙茶\r\n- 红茶\r\n- 乌龙茶\r\n';
    writeFileSync(note, latest);
    await assert.rejects(save(text + '喜欢旅行', text), /手记已更新/);
    await assert.rejects(save('  喜欢雨声。', text), /手记已更新/);
    assert.deepEqual(await get(), { text: latest });
    assert.equal(seen.filter(e => e.type === 'about-you').length, 1);
    assert.deepEqual(await save('', latest), { text: '' });
    assert.deepEqual(await get(), { text: '' });
    assert.equal(readFileSync(note, 'utf8'), '');
    // She may leave the note over the limit. The user can still shorten it, never lengthen it.
    const long = '雨'.repeat(1510);
    writeFileSync(note, long);
    await assert.rejects(save(long + '雨', long), /1500/);
    assert.deepEqual(await save(long.slice(5), long), { text: long.slice(5) });
  } finally { abort.abort(); await listening; await app.close(); tmp.cleanup(); }
});

test('only the last matching line deletion can restore an oversized note, once and within six seconds', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  let time = Date.now();
  const app = await startServer(config, new ControlledFactory(), () => time);
  const note = join(config.dataDir, 'memory', 'about-you.md');
  const edit = (body: AboutYouEdit) => request<AboutYou>(config.dataDir, '/about-you', body);
  const rest = '雨\n' + '🌱'.repeat(1503), original = '- 风\r\n' + rest;
  const remove = () => edit({ expected:original, forget:0 });
  const undo = () => edit({ expected:rest, text:original, undo:true });
  try {
    await edit({ expected:'', text:'初始记忆' });
    writeFileSync(note, original);
    await assert.rejects(edit({ expected:original, forget:-1 }), /选择/);
    assert.equal((await remove()).text, rest);
    await assert.rejects(edit({ expected:rest, text:original }), /1500/);
    await assert.rejects(edit({ expected:rest, text:original + '雨', undo:true }), /撤销/);
    assert.equal((await undo()).text, original);
    await assert.rejects(undo(), /撤销/);
    await remove();
    time += 6000;
    await assert.rejects(undo(), /撤销/);
    assert.equal(readFileSync(note, 'utf8'), rest);
    writeFileSync(note, original);
    await remove();
    writeFileSync(note, '后台刚写下的内容');
    await assert.rejects(undo(), /手记已更新/);
    assert.equal(readFileSync(note, 'utf8'), '后台刚写下的内容');
    writeFileSync(note, original);
    await remove();
    const next = await edit({ expected:rest, forget:0 });
    assert.equal(next.text, rest.slice(2));
    await assert.rejects(undo(), /撤销/);
    assert.equal((await edit({ expected:next.text, text:rest, undo:true })).text, rest);
    await assert.rejects(undo(), /撤销/);
  } finally { await app.close(); tmp.cleanup(); }
});

test('resource and skill invalidations share SSE sequence, follow persistence, and carry no payload', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new ControlledFactory();
  config.skills!.write_approval = true;
  const app = await startServer(config, factory), work = app.work;
  const abort = new AbortController(), received: ServerEvent[] = [];
  const listening = events(config.dataDir, event => { received.push(event); }, abort.signal);
  try {
    await until(() => received.some(e => e.type === 'snapshot'));
    const invalid = tmp.dir('empty');
    assert.deepEqual(await request(config.dataDir, '/resources', { action: 'add', source: invalid }), { message: '正在安装…', id: 'package:' + invalid });
    await until(() => received.filter(e => e.type === 'resources').length >= 2);
    const failed = (await request<ResourceInfo>(config.dataDir, '/resources')).items[0]!;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error!, /不是 Pi 包/);
    assert.equal(existsSync(join(config.dataDir, 'pi', 'settings.json')), false);
    await request(config.dataDir, '/resources', { action: 'remove', id: failed.id });
    await until(() => received.filter(e => e.type === 'resources').length === 3);

    const s = work.createSession('user', '候选测试', tmp.dir('project'));
    await work.send(s.id, '生成候选'); await until(() => factory.pending.has(s.id));
    const tool = factory.opened.find(o => o.id === s.id)!.tools!.find(item => item.name === 'skill_manage')!;
    const candidate = await tool.execute({ rationale: '减少返工。', operations: [
      { name: 'fixture', action: 'create', content: '---\nname: fixture\ndescription: Fixture method.\n---\nVerify results.\n' },
    ] }) as { pending_id: string };
    await until(() => received.some(e => e.type === 'skills'), 1000);
    const overview = await request<SkillsOverview>(config.dataDir, '/skills');
    assert.equal(overview.candidates[0]?.id, candidate.pending_id);
    assert.equal(overview.candidates[0]?.rationale, '减少返工。');
    await request(config.dataDir, '/skills/' + candidate.pending_id + '/reject', {});
    await until(() => received.filter(e => e.type === 'skills').length >= 2);
    assert.equal((await request<SkillsOverview>(config.dataDir, '/skills')).candidates[0]?.status, 'rejected');

    for (const event of received) {
      if (event.type !== 'skills' && event.type !== 'resources') continue;
      assert.deepEqual(Object.keys(event).sort(), ['seq', 'sessionId', 'type']);
      assert.equal(event.sessionId, work.companionId);
    }
    assert.ok(received.every((event, index) => !index || event.seq > received[index - 1]!.seq));
    factory.finish(s.id); await work.wait(s.id);
  } finally { abort.abort(); await listening; await app.close(); tmp.cleanup(); }
});

test('HTTP worker creation validates attachments before accepting and persists them in the queue', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), maxWorkers: 1 };
  const app = await startServer(config, factory);
  try {
    const task = { title: 'Image review', goal: 'Check the screenshot', cwd: tmp.dir('project') };
    await request(config.dataDir, '/tasks', task);
    for (const attachments of ['wrong shape', ['relative.png']]) {
      await assert.rejects(request(config.dataDir, '/tasks', { ...task, attachments }), /附件/);
    }
    const attachments = [task.cwd + '/screen.png'];
    const queued = await request<TaskRecord>(config.dataDir, '/tasks', { ...task, attachments });
    const run = await request<RunRecord>(config.dataDir, `/runs/${queued.runId}`);
    assert.equal(run.status, 'queued');
    assert.deepEqual(run.attachments, attachments);
    assert.equal(app.work.listTasks().length, 2);
  } finally { await app.close(); tmp.cleanup(); }
});

test('HTTP schedule management reaches the live backend timer and regular worker queue', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), maxWorkers: 1 };
  const app = await startServer(config, factory);
  try {
    const cwd = tmp.dir('project');
    const user = app.work.createSession('user', 'user', cwd);
    await request(config.dataDir, '/messages', { sessionId: user.id, text: 'busy' });
    await assert.rejects(request(config.dataDir, '/schedules', { title: 'missing', goal: 'work', when: 'in 1s' }), /cwd/);
    const job = await request<ScheduleRecord>(config.dataDir, '/schedules', { title: 'timer', goal: 'timed goal', cwd, when: 'in 1s' });
    await until(() => app.work.snapshot().tasks.length === 1, 5000);
    const current = (await request<ScheduleRecord[]>(config.dataDir, '/schedules'))[0]!;
    const task = app.work.taskResult(current.lastTaskId!);
    assert.equal(task.run.status, 'queued');
    assert.equal(current.enabled, false);
    assert.equal(factory.opened.some(item => item.id === task.session.id), false);
    factory.finish(user.id); await app.work.wait(user.id);
    await until(() => factory.pending.has(task.session.id));
    factory.finish(task.session.id); await app.work.wait(task.session.id);
    await until(() => factory.inputs.some(item => item.text.startsWith('任务结束：')));
    await request(config.dataDir, `/schedules/${job.id}`, { title: 'edited', goal: 'new goal', cwd, when: 'every 1h' });
    assert.equal(app.work.listSchedules()[0]!.enabled, false);
    await request(config.dataDir, `/schedules/${job.id}/resume`, {});
    assert.equal(app.work.listSchedules()[0]!.enabled, true);
    await request(config.dataDir, `/schedules/${job.id}/pause`, {});
    await request(config.dataDir, `/schedules/${job.id}/remove`, {});
    assert.equal(app.work.listSchedules().length, 0);
  } finally { await app.close(); tmp.cleanup(); }
});

test('local API requires authentication; disconnecting a frontend does not cancel its work', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), workspace: tmp.dir('project') };
  const app = await startServer(config, factory);
  const abort = new AbortController();
  let snapshots = 0;
  const stream = events(config.dataDir, event => { if (event.type === 'snapshot') { assert.ok(!('files' in event)); snapshots++; } }, abort.signal);
  try {
    const url = `http://127.0.0.1:${app.connection.port}`;
    assert.equal((await fetch(url + '/snapshot')).status, 401);
    assert.equal((await fetch(url + '/snapshot', { headers: { Authorization: `Bearer ${app.connection.token}`, Origin: 'https://example.com' } })).status, 403);
    await until(() => snapshots === 1);
    const main = app.work.getSession(app.work.companionId);
    assert.notEqual(main.cwd, config.workspace);
    assert.equal(app.work.snapshot().sessions.length, 1);
    await assert.rejects(request(config.dataDir, '/sessions', { cwd: config.workspace }), /接口不存在/);
    await assert.rejects(request(config.dataDir, '/tasks', { title: 'missing directory', goal: 'work' }), /cwd/);
    await assert.rejects(request(config.dataDir, '/tasks', { title: 'relative directory', goal: 'work', cwd: '.' }), /绝对路径/);
    assert.throws(() => app.work.createSession('user', 'missing directory'), /明确指定/);
    assert.throws(() => app.work.delegate('missing directory', 'work'), /明确指定/);
    assert.equal(app.work.snapshot().sessions.length, 1);
    const session = app.work.createSession('user', 'existing', config.workspace);
    const run = await request<MessageReceipt>(config.dataDir, '/messages', { sessionId: session.id, text: 'work' });
    await until(() => factory.pending.has(session.id));
    abort.abort(); await stream;
    assert.equal(app.work.getRun(run.runId).status, 'running');
    factory.finish(session.id, 'actual work result'); await app.work.wait(session.id);
    const retrieved = await request<RunRecord>(config.dataDir, `/runs/${run.runId}`);
    assert.equal(retrieved.status, 'returned');
    assert.equal(retrieved.result, 'actual work result');
    const continued = await request<MessageReceipt>(config.dataDir, '/messages', { sessionId: session.id, text: 'continue after return', mode: 'steer' });
    assert.equal(continued.delivery, 'started');
    const queued = await request<MessageReceipt>(config.dataDir, '/messages', { sessionId: session.id, text: 'next', mode: 'followUp' });
    assert.equal(queued.delivery, 'queued');
    const promotion = await request<MessageReceipt>(config.dataDir, '/messages', { sessionId: session.id, text: 'steer me' });
    assert.equal(promotion.delivery, 'queued');
    await request(config.dataDir, '/messages', { sessionId: session.id, queuedRunId: promotion.runId, mode: 'steer' });
    assert.equal(app.work.getRun(promotion.runId).status, 'steered');
    const cancelled = await request<MessageReceipt>(config.dataDir, '/messages', { sessionId: session.id, text: 'cancel me' });
    await request(config.dataDir, `/sessions/${session.id}/queue/${cancelled.runId}/cancel`, {});
    assert.equal(app.work.getRun(cancelled.runId).status, 'stopped');
    await assert.rejects(request(config.dataDir, '/messages', { sessionId: session.id, text: 'invalid', mode: 'unknown' }), /mode/);
    assert.equal(app.work.getSession(session.id).cwd, config.workspace);
    await app.work.stop(session.id);
    assert.equal(app.work.getRun(queued.runId).status, 'stopped');
    await assert.rejects(startServer(config, factory), /已有后台进程/);
  } finally { abort.abort(); await stream; await app.close(); tmp.cleanup(); }
});

test('model selection persists through delayed opening and restart without changing active or other sessions', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), config = loadConfig(tmp.dir('state'));
  const alpha = { provider: 'fixture', id: 'alpha', name: 'Alpha' }, beta = { provider: 'fixture', id: 'beta', name: 'Beta' };
  Object.assign(factory, { getModels: async () => ({ models: [alpha, beta], defaultModel: alpha }) });
  const originalOpen = factory.open.bind(factory);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  factory.open = async options => { const handle = await originalOpen(options); await gate; return handle; };
  let backend = await startServer(config, factory);
  try {
    const id = backend.work.companionId;
    const other = backend.work.createSession('user', 'other', tmp.dir('project'));
    assert.equal((await fetch(`http://127.0.0.1:${backend.connection.port}/sessions/${id}/models`)).status, 401);
    await request(config.dataDir, '/messages', { text: 'first' });
    await until(() => factory.opened.length === 1);
    await assert.rejects(request(config.dataDir, `/sessions/${id}/model`, { provider: 'fixture', id: 'missing' }), /不可用/);
    assert.equal(backend.work.getSession(id).model, undefined);
    await request(config.dataDir, `/sessions/${id}/model`, { provider: beta.provider, id: beta.id });
    assert.equal(factory.opened[0]!.model, undefined); // The opening run keeps its original selection.
    release(); await until(() => factory.pending.has(id));
    assert.equal(backend.work.getSession(id).model?.id, 'beta'); // Saving the history ref must not overwrite the selection.
    assert.equal(backend.work.getSession(other.id).model, undefined);
    const queued = await request<MessageReceipt>(config.dataDir, '/messages', { text: 'queued next turn', mode: 'followUp' });
    assert.equal(queued.delivery, 'queued');
    factory.finish(id);
    await until(() => factory.opened.length === 2 && factory.pending.has(id));
    assert.deepEqual(factory.opened.at(-1)!.model, { provider: beta.provider, id: beta.id });
    factory.finish(id); await backend.work.wait(id);
    await backend.close();
    backend = await startServer(config, factory);
    assert.equal(backend.work.getSession(id).model?.id, 'beta');
    await request(config.dataDir, '/messages', { text: 'next' });
    await until(() => factory.pending.has(id));
    assert.deepEqual(factory.opened.at(-1)!.model, { provider: beta.provider, id: beta.id });
    factory.finish(id); await backend.work.wait(id);
  } finally { release(); await backend.close(); tmp.cleanup(); }
});

test('interrupting the visible chat turn preserves queued user messages and independent work', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new ControlledFactory();
  let now = Date.now();
  const app = await startServer(config, factory, () => now);
  const work = app.work, main = work.companionId;
  work.setOwnTimeLevel('off');
  const tick = () => { now += 3000; work.backgroundTick(); };
  const post = (text: string) => request<MessageReceipt>(config.dataDir, '/messages', { text });
  const interrupt = (runId: string) => request<{ message: string }>(config.dataDir, '/messages/interrupt', { runId });
  try {
    const task = work.delegate('background', 'independent', tmp.dir('project'));
    const first = await post('long lookup');
    tick();
    await until(() => factory.pending.has(main) && factory.pending.has(task.sessionId));
    const next = await post('keep this');
    await assert.rejects(interrupt(task.runId), /无法中断/);
    await assert.rejects(request(config.dataDir, '/messages/interrupt', {}), /runId/);
    assert.equal(work.getRun(first.runId).status, 'running');
    assert.equal((await interrupt(first.runId)).message, '已请求停止');
    await until(() => work.getRun(first.runId).status === 'stopped');
    assert.equal(work.getRun(next.runId).status, 'queued');
    tick();
    await until(() => factory.pending.has(main));
    await assert.rejects(interrupt(first.runId), /无法中断/);
    assert.equal(work.getRun(next.runId).status, 'running');
    assert.equal(work.getRun(task.runId).status, 'running');
    assert.equal(factory.inputs.filter(x => x.id === main && x.text.includes('keep this')).length, 1);
    factory.finish(main);
    await work.wait(main);
  } finally { await app.close(); tmp.cleanup(); }
});
