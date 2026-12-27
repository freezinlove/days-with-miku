import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { createEditTool } from '@earendil-works/pi-coding-agent';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import { groupSteps } from '../web/ui/task-progress.js';
import { createStore } from '../web/app/store.js';
import { updateRunPreview } from '../src/preview.js';
import { companionTools, contextMessage, loadCharacter, loadCompanionPrompt } from '../src/companion/index.js';
import { PiFactory } from '../src/harness/index.js';
import { stepsFromMessages, toolDetail } from '../src/harness/steps.js';
import type { RunRecord, TaskRecord } from '../src/work/index.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

for (const [route, file] of [['/persona', 'persona.md'], ['/background', 'background.md']] as const)
test(`the active text of ${route} reflects what was loaded at startup even when the path is unchanged`, async () => {
  const tmp = temporary(), dir = tmp.dir('state');
  writeFileSync(resolve(dir, file), '自定义档案', 'utf8');
  const app = await startServer(loadConfig(dir), new ControlledFactory());
  const persona = (text?: string) => request<{active:boolean}>(dir, route, text ? {text} : undefined);
  try {
    assert.equal((await persona()).active, true);
    assert.equal((await persona('改过的档案')).active, false);
    assert.equal((await persona()).active, false);
    assert.equal((await persona('自定义档案')).active, true);
  } finally { await app.close(); tmp.cleanup(); }
});

test('personaPath shows the configured file read-only and preserves local overrides on edit and reset', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), path = resolve(tmp.root, 'character.md');
  const local = resolve(dir, 'persona.md');
  writeFileSync(local, '之前的档案');
  writeFileSync(path, '外部档案');
  writeFileSync(resolve(dir, 'config.json'), JSON.stringify({ personaPath:path }));
  const app = await startServer(loadConfig(dir), new ControlledFactory());
  try {
    assert.deepEqual(await request(dir, '/persona'), { text:'外部档案', custom:false, active:true, externalPath:path });
    for (const edit of [{ text:'改写' }, { reset:true }])
      await assert.rejects(request(dir, '/persona', edit), /personaPath/);
    assert.equal(readFileSync(local, 'utf8'), '之前的档案');
    assert.equal(readFileSync(path, 'utf8'), '外部档案');
    writeFileSync(path, '已从外部更新');
    assert.deepEqual(await request(dir, '/persona'), { text:'已从外部更新', custom:false, active:false, externalPath:path });
    assert.equal((await request<{custom:boolean}>(dir, '/background', { text:'背景仍可编辑' })).custom, true);
  } finally { await app.close(); tmp.cleanup(); }
});

test('tool use becomes display steps; only successful write/edit calls list changed files', async () => {
  const call = (id: string, name: string, args: Record<string, unknown>) => ({ type: 'toolCall', id, name, arguments: args });
  const result = (id: string, isError = false, text = 'ok') => ({ role: 'toolResult', toolCallId: id, isError, content: [{ type: 'text', text }] });
  const { steps, changes } = await stepsFromMessages([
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
  assert.deepEqual((await stepsFromMessages([{ role: 'assistant', content: [call('pending', 'write', { path: 'pending.txt', content: 'x' })] }])).changes, []);
  assert.equal(toolDetail(undefined), '');
});

test('task captions use visible preambles only, preserve IDs and keep grouped references in order', async () => {
  const read = (id: string) => ({type:'toolCall',name:'read',id,arguments:{path:id+'.csv'}});
  const done = (id:string) => ({role:'toolResult',toolCallId:id,isError:id==='d'});
  const {steps} = await stepsFromMessages([
    {role:'assistant',content:[{type:'thinking',thinking:'private'}, {type:'text',text:'先检查 `a.csv`。'},read('a'),read('b')]},
    done('b'),done('a'),
    {role:'assistant',content:[{type:'text',text:'检查另一个文件。token=hidden'},read('c'),read('d'),read('e')]},
    done('c'),done('d'),done('e'),
    {role:'assistant',content:[{type:'text',text:'最终结果'}]},
  ]);
  assert.equal(steps[0]?.caption,'先检查 `a.csv`。');
  assert.equal(steps[1]?.caption,undefined);
  assert.doesNotMatch(JSON.stringify(steps), /private|hidden|最终结果/);
  assert.deepEqual(groupSteps(steps,[]).map(block=>block.map(s=>s.index)), [[0,1],[2],[3],[4]]);
});

test('parallel output remains scoped to each call and is not duplicated on history refresh', () => {
  const start = {type:'tool-start',name:'bash',runId:'r',callId:'a',caption:'检查两份数据。'};
  let preview = updateRunPreview(undefined,start);
  preview = updateRunPreview(preview,{...start,callId:'b',caption:undefined});
  preview = updateRunPreview(preview,{type:'tool-update',runId:'r',callId:'a',text:'x'.repeat(15000)});
  assert.equal(preview?.calls?.[0]?.output?.length,12000);
  assert.equal(preview?.calls?.[1]?.output,undefined);
  assert.equal(groupSteps([{tool:'bash',callId:'a',detail:'one'}],preview!.calls!).length,2);
  preview = updateRunPreview(preview,{type:'tool-end',runId:'r',callId:'b',name:'bash'});
  assert.deepEqual(preview?.calls?.map(s=>s.callId),['a']);
  assert.equal(preview?.caption,start.caption);
});

test('a write preview agrees with Pi for simultaneous edits and falls back to evidence on divergence', async t => {
  const tmp = temporary(), cwd = tmp.dir('project'), path = 'sample.txt', file = resolve(cwd, path);
  t.after(tmp.cleanup);
  const content = '\uFEFFA B\r\n中文\n下一行\r\n';
  writeFileSync(file, content);
  const messages = [
    { role: 'assistant', content: [{ type: 'toolCall', id: 'write', name: 'write', arguments: { path, content } }] },
    { role: 'toolResult', toolCallId: 'write', isError: false, content: [] },
  ] as Parameters<typeof stepsFromMessages>[0];
  async function edit(id: string, edits: { oldText: string; newText: string }[]) {
    const args = { path, edits };
    const result = await createEditTool(cwd).execute(id, args);
    messages.push({ role: 'assistant', content: [{ type: 'toolCall', id, name: 'edit', arguments: args }] },
      { role: 'toolResult', toolCallId: id, isError: false, details: result.details as { diff: string } });
    return (await stepsFromMessages(messages)).changes[0]!;
  }
  const batch = await edit('batch', [{ oldText: 'A', newText: 'B' }, { oldText: 'B', newText: 'C' }]);
  assert.equal(batch.content, readFileSync(file, 'utf8'));
  assert.match(batch.content!, /B C/);
  const next = await edit('next', [{ oldText: '中文\n下一行', newText: '更新\n另一行' }]);
  assert.equal(next.content, readFileSync(file, 'utf8'));
  // The recorded write is no longer the base of this edit.
  writeFileSync(file, '中文 中文\n外部修改');
  const diffOnly = await edit('external', [{oldText:'外部修改', newText:'保留'}]);
  assert.equal(diffOnly.kind, 'edit');
  assert.equal(diffOnly.content, undefined);
  assert.match(diffOnly.diff!, /保留/);
  assert.equal(readFileSync(file, 'utf8'), '中文 中文\n保留');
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
    const annotationGroups = [{file:'报表.png',count:1}];
    await assert.rejects(request(config.dataDir,'/messages',{text:'',attachments:[attachment],
      context:{taskId:task.id,notes:['内容','额外一条'],annotationGroups}}), /批注与附件不匹配/);
    const next = await request<{ runId: string }>(config.dataDir, '/messages', {
      text: '用户原话：保持不变', attachments: [attachment], context: { taskId: task.id, notes: ['保留留白'], annotationGroups },
    });
    assert.deepEqual(app.work.getRun(inputRun.id).directives, []);
    assert.equal(app.work.getRun(next.runId).status, 'queued');
    assert.equal(app.work.getRun(next.runId).taskMessages?.[0]?.text, '用户原话：保持不变');
    assert.deepEqual(app.work.snapshot(true).runs.find(r=>r.id===next.runId)?.taskMessages?.[0]?.annotationGroups, annotationGroups);
    factory.finish(app.work.companionId); await app.work.wait(app.work.companionId);
    clock.tick(app.work);
    await until(() => factory.inputs.at(-1)?.text.includes('用户原话：保持不变') === true);
    const forward = companionTools(app.work).find(tool => tool.name === 'task_send')!;
    await forward.execute({ taskId: task.id, message: '修改报表' });
    const delivered = app.work.taskResult(task.id).run;
    assert.deepEqual(delivered.attachments, [attachment]);
    assert.match(delivered.input, /保留留白/);
    assert.match(delivered.input, /^用户的原话：\n用户原话：保持不变\n\nMiku 的交代：\n修改报表/);
    factory.finish(app.work.companionId); await app.work.wait(app.work.companionId);
    assert.deepEqual(app.work.conversationPage().runs.find(r=>r.id===next.runId)?.taskMessages?.[0]?.annotationGroups, annotationGroups);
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

    // The background follows the same contract and stays in place under a custom persona.
    const background = await request<{ text: string; custom: boolean; active: boolean }>(config.dataDir, '/background');
    assert.deepEqual([background.text, background.custom, background.active], [readFileSync(config.defaultBackgroundPath, 'utf8'), false, true]);
    await request(config.dataDir, '/persona', { text: '自定义人格' });
    assert.equal(loadCompanionPrompt(loadConfig(config.dataDir)).startsWith(background.text.trimEnd() + '\n\n自定义人格\n\n'), true);
    await request(config.dataDir, '/background', { text: '自定义背景' });
    assert.equal(loadCharacter(loadConfig(config.dataDir)), '自定义背景\n\n自定义人格');
    // Emptied, it drops out and leaves the persona alone at the top.
    assert.equal((await request<{ text: string; custom: boolean }>(config.dataDir, '/background', { text: '' })).text, '');
    assert.equal(loadCompanionPrompt(loadConfig(config.dataDir)).startsWith('自定义人格\n\n'), true);
    await assert.rejects(request(config.dataDir, '/persona', { text: '' }), /必须为非空文本/);
    await request(config.dataDir, '/background', { reset: true });
    // What she has become is read-only here.
    assert.deepEqual(await request(config.dataDir, '/self'), { text: '' });
    mkdirSync(resolve(config.dataDir, 'memory'), { recursive: true });
    writeFileSync(resolve(config.dataDir, 'memory/self.md'), '现在的我\n');
    assert.deepEqual(await request(config.dataDir, '/self'), { text: '现在的我' });
    await assert.rejects(request(config.dataDir, '/self', { text: '改掉' }), /接口不存在/);
    assert.equal(readFileSync(resolve(config.dataDir, 'memory/self.md'), 'utf8'), '现在的我\n');
    assert.equal(existsSync(resolve(config.dataDir, 'background.md')), false);
  } finally { await app.close(); tmp.cleanup(); }
});
