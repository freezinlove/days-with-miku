import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { describeModel, loadConfig, modelFromSettings, saveModelConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import { createStore } from '../web/app/store.js';
import { updateRunPreview } from '../src/preview.js';
import { companionTools, contextMessage } from '../src/companion/index.js';
import { PiFactory } from '../src/harness/index.js';
import { stepsFromMessages, toolDetail } from '../src/harness/steps.js';
import type { RunRecord, TaskRecord } from '../src/work/index.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

test('tool use becomes display steps; only successful write/edit calls list changed files', () => {
  const call = (id: string, name: string, args: Record<string, unknown>) => ({ type: 'toolCall', id, name, arguments: args });
  const result = (id: string, isError = false, text = 'ok') => ({ role: 'toolResult', toolCallId: id, isError, content: [{ type: 'text', text }] });
  const { steps, changes } = stepsFromMessages([
    { role: 'assistant', content: [{ type: 'text', text: '先看看' }, call('a', 'read', { path: 'src/a.ts' })] }, result('a'),
    { role: 'assistant', content: [call('b', 'edit', { path: 'src/a.ts', edits: [{ oldText: 'x', newText: 'y' }] })] },
    { ...result('b'), details:{diff:'-17 x\n+17 y'} },
    { role: 'assistant', content: [call('c', 'edit', { path: 'src/b.ts', edits: [{ oldText: 'q', newText: 'r' }] })] }, result('c', true, 'not found'),
    { role: 'assistant', content: [call('d', 'write', { path: 'notes.md', content: 'one two' })] }, result('d'),
    { role: 'assistant', content: [call('e', 'edit', { path: 'notes.md', edits: [{ oldText: 'two', newText: 'three' }] })] }, result('e'),
    { role: 'assistant', content: [call('f', 'bash', { command: 'npm   test' })] }, result('f', false, '14 passed'),
  ]);
  assert.deepEqual(steps.map(step => [step.tool, step.detail]), [['read', 'src/a.ts'], ['edit', 'src/a.ts'], ['edit', 'src/b.ts'],
    ['write', 'notes.md'], ['edit', 'notes.md'], ['bash', 'npm test']]);
  assert.equal(steps[2]!.isError, true);
  assert.equal(steps[5]!.output, '14 passed');
  assert.deepEqual(changes, [
    { path: 'src/a.ts', kind: 'edit', edits: [{ oldText: 'x', newText: 'y' }], diff:'-17 x\n+17 y' },
    { path: 'notes.md', kind: 'write', content: 'one three' },
  ]);
  assert.equal(toolDetail({ url: 'https://example.com' }), 'https://example.com');
  assert.deepEqual(stepsFromMessages([{ role: 'assistant', content: [call('pending', 'write', { path: 'pending.txt', content: 'x' })] }]).changes, []);
  assert.equal(toolDetail(undefined), '');
});

test('saved Pi write and edit paths project to a single task result', async () => {
  const tmp = temporary(), cwd = tmp.dir('project');
  const factory = new PiFactory(loadConfig(tmp.dir('state')));
  try {
    const file = resolve(cwd, 'index.html');
    const alias = process.platform === 'win32' && /^[a-z]:/i.test(file)
      ? '/mnt/' + file[0]!.toLowerCase() + file.slice(2).replaceAll('\\', '/')
      : pathToFileURL(file).href;
    const writes = [
      ['write', { path: alias, content: '<button>waiting</button>' }],
      ['edit', { path: file, edits: [{ oldText: 'waiting', newText: '待确认' }] }],
      ['edit', { path: './index.html', edits: [{ oldText: '待确认', newText: '待人工确认' }] }],
    ] as const;
    const messages = writes.flatMap(([name, args], index) => [
      { role: 'assistant', content: [{ type: 'toolCall', id: String(index), name, arguments: args }] },
      { role: 'toolResult', toolCallId: String(index), isError: false, content: [] },
    ]);
    const timestamp = new Date().toISOString();
    const records = [{ type: 'session', version: 3, id: 'fixture', timestamp, cwd },
      ...messages.map((message, i) => ({ type: 'message', id: String(i + 1), parentId: i ? String(i) : null, timestamp, message }))];
    const ref = resolve(tmp.root, 'worker.jsonl');
    writeFileSync(ref, records.map(record => JSON.stringify(record)).join('\n') + '\n');
    const { steps, changes } = await factory.readSteps(ref);
    assert.deepEqual(steps.map(step => step.detail), [alias, file, './index.html']);
    assert.deepEqual(changes, [{ path: 'index.html', kind: 'write', content: '<button>待人工确认</button>' }]);
  } finally { await factory.close(); tmp.cleanup(); }
});

test('desktop reconnect replaces display state and queued messages promoted to steering appear only once', () => {
  const store = createStore(updateRunPreview);
  const snapshot = { type: 'snapshot', seq: 12, companionId: 'main', sessions: [], runs: [], tasks: [] };
  store.apply(snapshot);
  store.apply({ type: 'text', seq: 13, runId: 'one', text: '收到' });
  store.apply({ type: 'text', seq: 13, runId: 'one', text: '重复' });
  assert.equal(store.preview('one')?.text, '收到');
  store.apply({ type: 'run', seq: 14, run: { id: 'queued', sessionId: 'main', status: 'steered' } });
  assert.equal(store.companionRuns().length, 0);
  store.apply({ type: 'status', seq: 15, storageError: '写入失败' });
  assert.equal(store.state.storageError, '写入失败');
  store.apply({ ...snapshot, seq: 0 });
  assert.equal(store.state.storageError, '');
  assert.equal(store.preview('one'), undefined);
});

test('a message about a task carries the reference, quoted step, annotations and the original words', () => {
  const task = { id: 'task-1', title: '报表按月筛选', sessionId: 'worker-1' };
  const text = contextMessage(task, { taskId: 'task-1', step: 1, notes: ['按钮换蓝色', ''] },
    '文件名用两位月份', { tool: 'bash', detail: 'npm test' });
  assert.match(text, /报表按月筛选.*task-1/);
  assert.match(text, /taskId：task-1/);
  assert.doesNotMatch(text, /sessionId|worker-1/);
  assert.match(text, /引用第 2 步：bash npm test/);
  assert.match(text, /1\. 按钮换蓝色\n2\. （没写说明，见截图）/);
  assert.match(text, /用户原话：文件名用两位月份$/);
});

test('desktop routes: task steps, message context, notification task ids and the persona override', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  factory.readSteps = async () => ({ steps: [{ tool: 'bash', detail: 'npm test' }], changes: [] });
  const config = { ...loadConfig(tmp.dir('state')), maxWorkers: 1 };
  const clock = workClock();
  const app = await startServer(config, factory, clock.now);
  try {
    const task = await request<TaskRecord>(config.dataDir, '/tasks', { title: '报表', goal: '加筛选', cwd: tmp.dir('project') });
    assert.deepEqual(await request(config.dataDir, `/tasks/${task.id}/steps`), { steps: [{ tool: 'bash', detail: 'npm test' }], changes: [] });

    await until(() => factory.pending.has(task.sessionId));
    factory.finish(task.sessionId, 'done');
    await until(() => app.work.snapshot().runs.some(run => run.source === 'notification' && run.status === 'returned'));
    const snapshot = await request<ReturnType<typeof app.work.snapshot>>(config.dataDir, '/snapshot');
    const notice = snapshot.runs.findLast(run => run.source === 'notification') as RunRecord;
    assert.deepEqual(notice.taskIds, [task.id]);
    assert.equal(notice.result, '收到更新');
    assert.ok(!snapshot.runs.some(run => run.source === 'user' && run.input === notice.input));

    await assert.rejects(request(config.dataDir, '/messages', { text: 'x', context: { taskId: task.id, step: 4 } }), /步骤不存在/);
    await request(config.dataDir, '/messages', { text: '文件名用两位月份', context: { taskId: task.id, file:'月报.csv', step: 0, notes: ['蓝色', ''] } });
    clock.tick(app.work);
    await until(() => factory.inputs.some(input => input.text.includes('用户原话：文件名用两位月份')));
    const sent = factory.inputs.findLast(input => input.text.includes('用户原话'))!.text;
    assert.match(sent, /用户引用的文件：月报\.csv/);
    assert.match(sent, /引用第 1 步：bash npm test/);
    assert.ok(sent.includes(task.id) && sent.includes(task.title));
    assert.ok(!sent.includes(task.sessionId));
    assert.match(sent, /1\. 蓝色\n2\. （没写说明，见截图）/);
    assert.match(sent, /用户原话：文件名用两位月份$/);
    const inputRun = app.work.snapshot().runs.find(run => run.input === sent)!;
    assert.deepEqual(inputRun.taskMessages?.[0], { title: '报表', text: '文件名用两位月份', taskId: task.id, file:'月报.csv', step: 0, notes: ['蓝色', ''] });
    const attachment = resolve(tmp.root, 'review.png');
    const next = await request<{ runId: string }>(config.dataDir, '/messages', {
      text: '用户原话：保持不变', attachments: [attachment], context: { taskId: task.id, notes: ['保留留白'] },
    });
    assert.deepEqual(app.work.getRun(inputRun.id).directives, []);
    assert.equal(app.work.getRun(next.runId).status, 'queued');
    assert.equal(app.work.getRun(next.runId).taskMessages?.[0]?.text, '用户原话：保持不变');
    factory.finish(app.work.companionId); await app.work.wait(app.work.companionId);
    clock.tick(app.work);
    await until(() => factory.inputs.at(-1)?.text.includes('用户原话：保持不变') === true);
    const forward = companionTools(app.work).find(tool => tool.name === 'task_send')!;
    await forward.execute({ taskId: task.id, message: '修改报表' });
    const delivered = app.work.taskResult(task.id).run;
    assert.deepEqual(delivered.attachments, [attachment]);
    assert.match(delivered.input, /保留留白/);
    assert.match(delivered.input, /^用户的原话：\n用户原话：保持不变\n\nMiku 的交代：\n修改报表/);
    const unrelated = app.work.delegate('另一件事', '检查', tmp.dir('other'));
    assert.equal(app.work.companionInputFor(unrelated.id), undefined);

    const original = await request<{ text: string; custom: boolean }>(config.dataDir, '/persona');
    assert.equal(original.custom, false);
    assert.equal(original.text, readFileSync(config.defaultPersonaPath, 'utf8'));
    const edited = await request<{ text: string; custom: boolean; active: boolean }>(config.dataDir, '/persona', { text: '# 改过的档案' });
    assert.deepEqual([edited.text, edited.custom, edited.active], ['# 改过的档案', true, false]);
    assert.equal(loadConfig(config.dataDir).personaPath, resolve(config.dataDir, 'persona.md'));
    await request(config.dataDir, '/persona', { reset: true });
    assert.equal(existsSync(resolve(config.dataDir, 'persona.md')), false);
  } finally { await app.close(); tmp.cleanup(); }
});

test('model settings: compatible endpoints and Pi presets write one config section; keys stay unless replaced', async () => {
  const tmp = temporary(), dir = tmp.dir('state');
  try {
    const previous = { provider: 'yoshub', model: 'claude-opus-5-5', baseUrl: 'https://api.example.com/v1', api: 'openai-completions' as const, apiKeyFile: 'X:/key.txt' };
    assert.deepEqual(describeModel(previous), { kind: 'openai-compatible', provider: undefined, model: 'claude-opus-5-5', baseUrl: 'https://api.example.com/v1' });
    const kept = modelFromSettings(previous, { kind: 'anthropic-compatible', model: ' m1 ', baseUrl: 'https://a.example.com/' }, dir);
    assert.deepEqual(kept, { provider: 'anthropic-compatible', model: 'm1', baseUrl: 'https://a.example.com', api: 'anthropic-messages' });
    const preset = modelFromSettings(previous, { kind: 'preset', provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'sk-test' }, dir);
    assert.deepEqual(preset, { provider: 'anthropic', model: 'claude-sonnet-5-5', apiKeyFile: resolve(dir, 'model-key') });
    assert.throws(() => modelFromSettings(previous, { kind: 'openai-compatible', model: 'x', baseUrl: 'ftp://x' }, dir), /http/);
    saveModelConfig(dir, preset, 'sk-test');
    assert.equal(readFileSync(resolve(dir, 'model-key'), 'utf8').trim(), 'sk-test');
    assert.deepEqual(loadConfig(dir).model, { provider: 'anthropic', model: 'claude-sonnet-5-5', apiKeyFile: resolve(dir, 'model-key') });
  } finally { tmp.cleanup(); }
});

test('model saves preserve running turns and apply the last connection once the worker queue drains', async () => {
  const tmp = temporary(), applied: string[] = [];
  const factory = Object.assign(new ControlledFactory(), {
    setModelConnection(model: { model: string }, key?: string) { applied.push([model.model, key].join('/')); },
  });
  const config = { ...loadConfig(tmp.dir('state')), maxWorkers: 1 };
  const original = { provider: 'private', model: 'a', baseUrl: 'http://localhost/v1/', api: 'openai-responses' as const, maxTokens: 6000 };
  saveModelConfig(config.dataDir, original);
  config.model = original;
  const app = await startServer(config, factory);
  const save = (model: string, apiKey?: string) => request<{ pending: boolean }>(config.dataDir, '/model-config',
    { kind: 'openai-compatible', baseUrl: original.baseUrl, model, apiKey });
  try {
    const unchanged = { kind: 'openai-compatible', model: 'a', baseUrl: original.baseUrl };
    await request(config.dataDir, '/model-config', unchanged);
    assert.deepEqual(applied, []);
    await request(config.dataDir, '/model-config', { ...unchanged, apiKey: 'fixture-1' });
    assert.equal(loadConfig(config.dataDir).model.api, 'openai-responses');
    const one = app.work.delegate('one', 'first', tmp.dir('project'));
    const two = app.work.delegate('two', 'queued', tmp.dir('project'));
    await app.work.send(app.work.companionId, 'in progress');
    await until(() => factory.pending.has(one.sessionId) && factory.pending.has(app.work.companionId));
    assert.equal((await save('a')).pending, false);
    assert.equal((await save('b')).pending, true);
    assert.equal((await save('a', 'fixture-2')).pending, true);
    factory.finish(app.work.companionId);
    factory.finish(one.sessionId);
    await until(() => factory.pending.has(two.sessionId));
    assert.deepEqual(applied, ['a/fixture-1']);
    factory.finish(two.sessionId);
    await until(() => applied.length === 2);
    assert.deepEqual(applied, ['a/fixture-1', 'a/fixture-2']);
    assert.equal((await save('a')).pending, false);
    assert.equal(applied.length, 2);
  } finally { await app.close(); tmp.cleanup(); }
});
