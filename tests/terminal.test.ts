import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ServerResponse } from 'node:http';
import { answer, fixture, type Packet } from './model-fixture.js';
import { stripTerminalSequences, visibleWidth, type Terminal } from '@earendil-works/pi-tui';
import { loadConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import type { Snapshot } from '../src/protocol.js';
import { openTerminal } from '../src/terminal/index.js';
import { ControlledFactory, legacyWorkspace, temporary, until } from './helpers.js';
import { WorkspaceManager } from '../src/workspace/index.js';
import type { ExecutionFactory, InteractionAnswer } from '../src/harness/index.js';

// Real Pi rendering/input components on a virtual terminal. No real model or OS IME.
class TestTerminal implements Terminal {
  columns = 100;
  rows = 36;
  kittyProtocolActive = false;
  stopped = false;
  private input?: (data: string) => void;
  private resized?: () => void;
  start(input: (data: string) => void, resize: () => void) { this.input = input; this.resized = resize; }
  stop() { this.stopped = true; }
  async drainInput() {}
  write(_data: string) {}
  moveBy(_lines: number) {}
  hideCursor() {}
  showCursor() {}
  clearLine() {}
  clearFromCursor() {}
  clearScreen() {}
  setTitle(_title: string) {}
  setProgress(_active: boolean) {}
  setProgramStatus(_status: Parameters<Terminal['setProgramStatus']>[0]) {}
  key(data: string) { this.input?.(data); }
  paste(text: string) { this.key(`\x1b[200~${text}\x1b[201~`); }
  send(text: string) { this.paste(text); this.key('\r'); }
  resize(columns: number, rows: number) { this.columns = columns; this.rows = rows; this.resized?.(); }
}

type App = Awaited<ReturnType<typeof openTerminal>>;
function screen(app: App): string {
  app.view.tui.renderNow(true);
  const lines = app.view.tui.getScreenLines();
  assert.equal(lines.length, app.view.tui.terminal.rows);
  for (const line of lines) assert.ok(visibleWidth(line) <= app.view.tui.terminal.columns, `overflow: ${line}`);
  return lines.map(stripTerminalSequences).join('\n');
}

test('TUI exposes global masked login, per-session thinking/attachments/history and explicit extension replies over HTTP', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), terminal = new TestTerminal();
  const factory = new ControlledFactory() as ControlledFactory & ExecutionFactory;
  let loginAnswer: InteractionAnswer, extensionAnswer: InteractionAnswer;
  const attachments: (string[] | undefined)[] = [];
  factory.getLoginProviders = async () => [{ id: 'fixture', name: 'Fixture Account', methods: ['api_key'] }];
  factory.login = async (_provider, _method, ui) => { loginAnswer = await ui.ask({ kind: 'input', title: 'Fixture API key', secret: true }); };
  factory.logout = async () => {};
  factory.readEntries = async () => [{ id: 'reply', parentId: null, role: 'assistant', text: 'HISTORY_TEXT' }];
  factory.answer = (id, interactionId, value) => { extensionAnswer = value; factory.opened.findLast(item => item.id === id)?.onEvent({ type: 'interaction-end', id: interactionId }); };
  const open = factory.open.bind(factory);
  factory.open = async options => {
    const handle = await open(options);
    return { ...handle, run: (text, files) => { attachments.push(files); return handle.run(text, files); },
      inspect: async () => ({ thinking: options.thinking ?? 'medium', thinkingLevels: ['off', 'medium', 'high'],
        entries: [{ id: 'reply', parentId: null, role: 'assistant', text: 'HISTORY_TEXT' }] }),
      compact: async () => 'COMPACTION_SUMMARY', fork: async () => ({ ref: 'controlled:branch' }) };
  };
  const backend = await startServer(config, factory);
  const user = backend.work.createSession('user', 'controls', tmp.dir('project'));
  let app: App | undefined;
  try {
    app = await openTerminal({ dataDir: config.dataDir, terminal, sessionId: user.id });
    await until(() => app!.state.connected);
    terminal.send('/login'); await until(() => screen(app!).includes('Fixture Account'));
    terminal.key('\r'); await until(() => screen(app!).includes('Fixture API key'));
    terminal.paste('FIXTURE_SECRET_VALUE');
    assert.doesNotMatch(screen(app), /FIXTURE_SECRET_VALUE/);
    terminal.key('\r'); await until(() => screen(app!).includes('登录完成'));
    assert.equal(loginAnswer, 'FIXTURE_SECRET_VALUE');
    assert.doesNotMatch(JSON.stringify(backend.work.snapshot()), /FIXTURE_SECRET_VALUE/);
    assert.equal(factory.inputs.length, 0);
    terminal.key('\x1b');
    terminal.send('/thinking'); await until(() => screen(app!).includes('推理级别'));
    terminal.key('\x1b[B'); terminal.key('\x1b[B'); terminal.key('\r');
    await until(() => backend.work.getSession(user.id).thinking === 'high' && app!.state.notice.includes('推理设置'));
    const file = join(tmp.root, 'attachment.txt');
    terminal.send(`/attach ${file}`); await until(() => app!.state.attachments.get(user.id)?.length === 1);
    terminal.send('READ_ATTACHMENT'); await until(() => factory.pending.has(user.id) && app!.state.notice.includes('输入已接收'));
    assert.deepEqual(attachments[0], [file]);
    const runtime = factory.opened.findLast(item => item.id === user.id)!;
    runtime.onEvent({ type: 'interaction', interaction: { id: 'confirm', kind: 'confirm', title: 'EXTENSION_QUESTION', message: 'Continue?' } });
    await until(() => screen(app!).includes('/respond'));
    const responding = app.view.editor.onSubmit!('/respond');
    await until(() => screen(app!).includes('EXTENSION_QUESTION'));
    terminal.key('\x1b[B'); terminal.key('\r'); await until(() => extensionAnswer === false);
    await responding;
    factory.finish(user.id); await backend.work.wait(user.id);
    terminal.send('/history'); await until(() => screen(app!).includes('HISTORY_TEXT'));
    terminal.key('\r'); await until(() => screen(app!).includes('会话历史'));
    terminal.key('\x1b');
    terminal.send('/fork'); await until(() => screen(app!).includes('从此节点之后'));
    terminal.key('\r'); await until(() => backend.work.snapshot().sessions.length === 3 && screen(app!).includes('分支请求已接收'));
    terminal.key('\x1b');
    terminal.send('/compact'); await until(() => backend.work.snapshot().runs.some(run => run.result === 'COMPACTION_SUMMARY'));
    assert.equal(factory.inputs.some(item => /^\/(thinking|login|history|fork|compact|respond)/.test(item.text)), false);
    await assert.rejects(backend.work.send(backend.work.companionId, '/compact'), /主 Agent 自动/);
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('TUI manages schedules over HTTP, displays global waiting without sending model prompts', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), maxWorkers: 1 }, terminal = new TestTerminal();
  const backend = await startServer(config, factory);
  let app: App | undefined;
  try {
    const cwd = tmp.dir('project');
    const user = backend.work.createSession('user', 'viewed session', cwd);
    app = await openTerminal({ dataDir: config.dataDir, terminal, sessionId: user.id });
    await until(() => app!.state.connected);
    terminal.send('/schedules');
    await until(() => screen(app!).includes('+ 新建定时工作'));
    terminal.key('\r'); await until(() => screen(app!).includes('定时工作名称'));
    terminal.send('检查文档'); await until(() => screen(app!).includes('每次执行的目标'));
    terminal.send('只读检查文档'); await until(() => screen(app!).includes('实际工作目录'));
    terminal.send(cwd); await until(() => screen(app!).includes('in 30m'));
    terminal.send('every 1h'); await until(() => screen(app!).includes('时区（例如'));
    terminal.key('\r'); await until(() => backend.work.listSchedules().length === 1 && screen(app!).includes('+ 新建定时工作'));
    assert.equal(backend.work.listSchedules()[0]!.cwd, cwd);
    assert.equal(factory.inputs.length, 0);
    terminal.key('\x1b');
    const busy = backend.work.delegate('busy', 'busy', cwd);
    const queued = backend.work.delegate('waiting', 'queued', cwd);
    await until(() => app!.state.snapshot.tasks.length === 2);
    terminal.send('/tasks'); await until(() => screen(app!).includes('waiting'));
    assert.match(screen(app), /等待执行/);
    assert.equal(app.state.latest(queued.sessionId)?.status, 'queued');
    assert.equal(backend.work.taskResult(busy.id).run.status, 'running');
    assert.equal(factory.inputs.some(item => /^\/(schedules|tasks)/.test(item.text)), false);
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});


for (const userFirst of [true, false]) test(`TUI + Pi: ${userFirst ? 'user steers before worker returns' : 'worker result is streaming when user steers'}`, { timeout: 35000 }, async () => {
  let worker: ServerResponse | undefined, main: ServerResponse | undefined;
  let cwd = '';
  const f = await fixture({}, (input, response) => {
    const lastUser = JSON.stringify(input.messages.findLast((m: Packet) => m.role === 'user'));
    if (lastUser.includes('PRIVATE_GOAL')) { worker = response; return; }
    if (lastUser.includes('补充一句')) { answer(response, '记下了蓝色。'); return; }
    if (lastUser.includes('任务结束：') && userFirst) { answer(response, '检查完成。'); return; }
    if (input.messages.at(-1).role === 'user' && !lastUser.includes('任务结束：')) {
      answer(response, { name: 'task_start', args: { title: '检查配色', brief: 'PRIVATE_GOAL', cwd } }); return;
    }
    if (!userFirst && !lastUser.includes('任务结束：')) { answer(response, '我来看看。'); return; }
    main = response;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write('data: ' + JSON.stringify({ id: 'stub', choices: [{ index: 0, delta: { role: 'assistant', content: '先前的答复。' }, finish_reason: null }] }) + '\n\n');
  });
  cwd = f.cwd;
  const backend = await startServer(f.config), terminal = new TestTerminal();
  let app: App | undefined;
  try {
    app = await openTerminal({ dataDir: f.config.dataDir, terminal });
    await until(() => app!.state.connected);
    terminal.send('请检查配色');
    // This includes cold-starting both Pi children under full-suite concurrency.
    await until(() => !!worker, 20000);
    if (!userFirst) answer(worker!, 'PRIVATE_RESULT');
    await until(() => !!main && screen(app!).includes('先前的答复。'), 10000);
    terminal.send('/steer 补充一句，用蓝色');
    await until(() => app!.state.latest()?.directives.includes('补充一句，用蓝色') === true);
    if (userFirst) {
      answer(worker!, 'PRIVATE_RESULT');
      await until(() => backend.work.taskResult(app!.state.tasks[0]!.id).run.status === 'returned');
      assert.ok(!backend.work.snapshot().runs.some(run => run.source === 'notification'));
    }
    main!.end('data: {"id":"stub","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    await until(() => screen(app!).includes('记下了蓝色。') && (!userFirst || screen(app!).includes('检查完成。')));
    await backend.work.wait(backend.work.companionId);
    const check = (text: string) => {
      const messages = ['先前的答复。', '补充一句，用蓝色', '记下了蓝色。', ...(userFirst ? ['检查完成。'] : [])];
      let previous = -1;
      for (const message of messages) {
        assert.equal(text.split(message).length - 1, 1, text);
        assert.ok(text.indexOf(message) > previous, text); previous = text.indexOf(message);
      }
      assert.doesNotMatch(text, /PRIVATE_GOAL|PRIVATE_RESULT|task_start|结果已送达|排队|待发送|后台更新/);
    };
    check(screen(app));
    const runs = backend.work.snapshot().runs;
    assert.equal(runs.filter(run => run.source === 'notification').length, 1);
    assert.equal(runs.filter(run => run.source === 'delegation').length, 1);
    const notice = runs.find(run => run.source === 'notification')!;
    assert.match(notice.input, /PRIVATE_RESULT/);
    assert.equal(notice.status, 'returned');
    await app.close();
    const reopened = new TestTerminal();
    app = await openTerminal({ dataDir: f.config.dataDir, terminal: reopened });
    check(screen(app));
    await until(() => app!.state.connected);
    reopened.send('/history');
    await until(() => screen(app!).includes('会话历史') && screen(app!).includes('任务结束：'));
  } finally { main?.destroy(); worker?.destroy(); await app?.close(); await backend.close(); await f.close(); }
});

test('worker reports reach main in full while TUI shows its reply and keeps the original report in task results', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), config = loadConfig(tmp.dir('state'));
  const backend = await startServer(config, factory), terminal = new TestTerminal();
  let app: App | undefined;
  try {
    app = await openTerminal({ dataDir: config.dataDir, terminal });
    await until(() => app!.state.connected);
    const task = backend.work.delegate('交付测试', 'work', tmp.dir('project'));
    await until(() => factory.pending.has(task.sessionId));
    factory.finish(task.sessionId, 'WORKER_ORIGINAL_REPORT'); await backend.work.wait(task.sessionId);
    await until(() => screen(app!).includes('收到更新'));
    assert.doesNotMatch(screen(app), /Worker 结果已送达主 Agent|后台更新/);
    assert.doesNotMatch(screen(app), /WORKER_ORIGINAL_REPORT/);
    assert.match(factory.inputs.find(item => item.text.startsWith('任务结束：'))!.text, /WORKER_ORIGINAL_REPORT/);
    terminal.key('\x1b[15~'); terminal.key('\r');
    assert.match(screen(app), /WORKER_ORIGINAL_REPORT/);
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('/model searches Pi-style choices, saves only the selected session and does not submit a prompt', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const choices = [{ provider: 'fixture', id: 'alpha', name: 'Alpha' }, { provider: 'fixture', id: 'beta', name: 'Beta' }];
  const getModels = async () => ({ models: choices, defaultModel: choices[0] });
  Object.assign(factory, { getModels });
  const config = loadConfig(tmp.dir('state')), terminal = new TestTerminal();
  const backend = await startServer(config, factory);
  const worker = backend.work.delegate('后台工作', 'continue', tmp.dir('project'));
  let app: App | undefined;
  try {
    app = await openTerminal({ dataDir: config.dataDir, terminal });
    await until(() => app!.state.connected && factory.pending.has(worker.sessionId));
    terminal.send('/model');
    await until(() => screen(app!).includes('选择模型'));
    assert.match(screen(app), /fixture\/alpha/);
    terminal.paste('not-found');
    assert.doesNotMatch(screen(app), /fixture\/beta/);
    terminal.key('\x1b');
    assert.equal(backend.work.getSession(backend.work.companionId).model, undefined);
    terminal.send('/model be');
    await until(() => screen(app!).includes('fixture/beta'));
    terminal.key('\r');
    await until(() => app!.state.session.model?.id === 'beta');
    assert.equal(backend.work.getSession(worker.sessionId).model, undefined);
    assert.equal(backend.work.taskResult(worker.id).run.status, 'running');
    assert.equal(factory.inputs.some(item => item.text.startsWith('/model')), false);
    terminal.send('/model');
    await until(() => screen(app!).includes('已选：fixture/beta'));
    terminal.key('\x1b');
    Object.assign(factory, { getModels: async () => ({ models: [] }) });
    terminal.send('/model');
    await until(() => screen(app!).includes('暂无可用模型'));
    assert.equal(backend.work.getSession(backend.work.companionId).model?.id, 'beta');
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('stream previews agree with HTTP snapshots across truncation and reconnect; notices and drafts survive', { timeout: 20000 }, async () => {
  const tmp = temporary(), factory = new ControlledFactory(), config = loadConfig(tmp.dir('state'));
  const backend = await startServer(config, factory), terminal = new TestTerminal();
  let app: App | undefined;
  try {
    app = await openTerminal({ dataDir: config.dataDir, terminal });
    await until(() => app!.state.connected);
    terminal.send('run a check');
    await until(() => factory.pending.has(backend.work.companionId) && app!.state.latest()?.status === 'running');
    terminal.paste('保留这个草稿');
    const source = factory.opened[0]!;
    const fullReply = 'EARLY_OUTPUT\n' + '工作记录\n'.repeat(13000) + 'LATEST_OUTPUT';
    for (let offset = 0; offset < fullReply.length; offset += 4000) {
      source.onEvent({ type: 'text', text: fullReply.slice(offset, offset + 4000) });
      await until(() => app!.state.preview(app!.state.latest()!.id)?.text === fullReply.slice(0, offset + 4000).slice(-64000));
    }
    source.onEvent({ type: 'tool-start', name: 'powershell' });
    source.onEvent({ type: 'tool-update', name: 'powershell', text: 'BUILD_PROGRESS_50_PERCENT' });
    source.onEvent({ type: 'status', text: '正在整理上下文' });
    source.onEvent({ type: 'notice', text: 'MCP_CONNECTION_FAILED', level: 'error' });
    await until(() => app!.state.latest()?.notices?.length === 1);
    const runId = app.state.latest()!.id;
    assert.equal(app.state.preview(runId)?.text, fullReply.slice(-64000));
    assert.equal(app.state.preview(runId)?.truncated, true);
    const livePreviews = JSON.parse(JSON.stringify(app.state.snapshot.previews));
    assert.deepEqual(livePreviews, (await request<Snapshot>(config.dataDir, '/snapshot')).previews);
    assert.doesNotMatch(screen(app), /BUILD_PROGRESS_50_PERCENT/);
    assert.match(screen(app), /正在整理上下文/);
    assert.match(screen(app), /MCP_CONNECTION_FAILED/);
    assert.equal(app.view.editor.getText(), '保留这个草稿');
    await app.close();
    app = await openTerminal({ dataDir: config.dataDir, terminal: new TestTerminal() });
    await until(() => app!.state.connected);
    assert.deepEqual(app.state.snapshot.previews, livePreviews);
    assert.doesNotMatch(screen(app), /BUILD_PROGRESS_50_PERCENT/);
    assert.match(screen(app), /MCP_CONNECTION_FAILED/);
    source.onEvent({ type: 'tool-end', name: 'powershell', text: 'BUILD_FAILED', isError: true });
    await until(() => app!.state.preview(app!.state.latest()!.id)?.toolError === true);
    assert.equal(app.state.preview(runId)?.tool, undefined);
    assert.doesNotMatch(screen(app), /BUILD_FAILED/);
    source.onEvent({ type: 'tool-start', name: 'read' });
    source.onEvent({ type: 'status', text: '' });
    source.onEvent({ type: 'text', text: '\nAFTER_RECONNECT' });
    await until(() => app!.state.preview(runId)?.text.endsWith('AFTER_RECONNECT') === true);
    assert.equal(app.state.preview(runId)?.text, (fullReply + '\nAFTER_RECONNECT').slice(-64000));
    assert.equal(app.state.preview(runId)?.toolError, false);
    assert.equal(app.state.preview(runId)?.toolOutput, '');
    assert.equal(app.state.preview(runId)?.activity, '');
    assert.deepEqual(JSON.parse(JSON.stringify(app.state.snapshot.previews)), (await request<Snapshot>(config.dataDir, '/snapshot')).previews);
    factory.finish(backend.work.companionId, fullReply);
    await until(() => app!.state.latest()?.status === 'returned');
    assert.equal(app.state.latest()?.result, fullReply);
    assert.equal(app.state.preview(runId), undefined);
    assert.deepEqual((await request<Snapshot>(config.dataDir, '/snapshot')).previews, []);
    assert.match(screen(app), /MCP_CONNECTION_FAILED/);
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('Pi TUI keeps Chinese drafts while workers stream; lists, steering and stop target the selected worker', { timeout: 20000 }, async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), workspace: tmp.dir('project') };
  const backend = await startServer(config, factory);
  const a = backend.work.delegate('检查界面', 'inspect', tmp.dir('worker-a'));
  const b = backend.work.delegate('完善文档', 'docs', tmp.dir('worker-b'));
  const terminal = new TestTerminal();
  let app: App | undefined;
  try {
    await until(() => factory.pending.has(a.sessionId) && factory.pending.has(b.sessionId));
    app = await openTerminal({ dataDir: config.dataDir, terminal });
    await until(() => app!.state.connected);
    assert.equal(app.state.session.role, 'companion');
    assert.doesNotMatch(screen(app), /companion-workspace/);
    assert.match(screen(app), /检查界面/);
    terminal.paste('你好，Miku\n这是尚未发送的中文草稿');
    const aEvents = factory.opened.find(opened => opened.id === a.sessionId)!;
    aEvents.onEvent({ type: 'tool-start', name: 'read' });
    aEvents.onEvent({ type: 'text', text: '正在检查界面。' });
    await until(() => app!.state.preview(a.runId)?.text === '正在检查界面。');
    assert.equal(app.view.editor.getExpandedText(), '你好，Miku\n这是尚未发送的中文草稿');
    assert.doesNotMatch(screen(app), /· read/);

    terminal.key('\x1bOQ'); // F2 worker list.
    assert.match(screen(app), /后台 Workers/);
    assert.match(screen(app), /检查界面/);
    terminal.key('\x1b');
    terminal.key('\x03'); // Clear the draft, without stopping workers.
    terminal.send(`/use ${a.sessionId}`);
    await until(() => app!.state.selected === a.sessionId);
    assert.match(screen(app), /正在检查界面/);
    terminal.send('请保留现有功能');
    await until(() => app!.state.queued().length === 1);
    assert.equal(factory.steering.length, 0);
    terminal.key('\x1b[17~'); // F6 queue, choose message then promote it.
    assert.match(screen(app), /待发送消息/);
    terminal.key('\r'); terminal.key('\r');
    await until(() => factory.steering.some(item => item.id === a.sessionId && item.text === '请保留现有功能'));
    await until(() => app!.state.notice.includes('追加要求已接收'));
    terminal.send('/stop');
    await until(() => app!.state.latest(a.sessionId)?.status === 'stopped');
    await until(() => app!.state.notice.includes('已请求停止'));
    assert.equal(backend.work.taskResult(b.id).run.status, 'running');
    assert.equal(backend.work.getRun(a.runId).status, 'stopped');

    terminal.key('\x1bOS');
    terminal.send('主对话仍然可用');
    await until(() => factory.pending.has(backend.work.companionId));
    factory.opened.findLast(opened => opened.id === backend.work.companionId)!.onEvent({ type: 'text', text: '**可以继续交流。**' });
    await until(() => screen(app!).includes('可以继续交流'));
    factory.finish(backend.work.companionId, '可以继续交流。');
    await until(() => app!.state.latest()?.status === 'returned');
    assert.doesNotMatch(screen(app), /待核验/);
    assert.equal((screen(app).match(/可以继续交流/g) ?? []).length, 1);

    terminal.resize(46, 18);
    assert.match(screen(app), /Enter/);
    terminal.key('\x1bOQ');
    assert.match(screen(app), /完善文档/);
    terminal.key('\x1b');
    terminal.resize(80, 24);
    app.view.editor.setText(Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行中文与很长的文件路径 X:/very/long/project/path/file.ts`).join('\n'));
    assert.match(screen(app), /第 30 行/);
    app.view.editor.setText('');
    await app.close();
    assert.equal(terminal.stopped, true);
    assert.equal(backend.work.taskResult(b.id).run.status, 'running');

    const second = new TestTerminal();
    app = await openTerminal({ dataDir: config.dataDir, terminal: second, sessionId: a.sessionId });
    await until(() => app!.state.connected);
    assert.match(screen(app), /请保留现有功能/);
    assert.match(screen(app), /已停止/);
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('Pi TUI resynchronizes a delegated worker on backend restart without replaying input', { timeout: 20000 }, async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), workspace: tmp.dir('project') };
  let backend = await startServer(config, factory);
  const terminal = new TestTerminal();
  let app: App | undefined;
  try {
    app = await openTerminal({ dataDir: config.dataDir, terminal });
    await until(() => app!.state.connected);
    const task = backend.work.delegate('后台 Worker', '检查项目', config.workspace);
    await until(() => factory.pending.has(task.sessionId));
    factory.opened.find(item => item.id === task.sessionId)!.onEvent({ type: 'text', text: '已有实时输出' });
    await until(() => app!.state.preview(task.runId)?.text === '已有实时输出');
    await app.close();
    app = await openTerminal({ dataDir: config.dataDir, terminal: new TestTerminal(), sessionId: task.sessionId });
    await until(() => app!.state.connected);
    assert.match(screen(app), /已有实时输出/);

    await backend.close();
    await until(() => !app!.state.connected);
    const input = app.view.tui.terminal as TestTerminal;
    input.send('断线时的输入不自动重发');
    await until(() => app!.view.editor.getExpandedText() === '断线时的输入不自动重发');
    backend = await startServer(config, factory);
    await until(() => app!.state.connected);
    assert.equal(app.state.latest(task.sessionId)?.status, 'interrupted');
    assert.equal(factory.inputs.filter(item => item.text.includes('断线时')).length, 0);
    assert.equal(app.view.editor.getExpandedText(), '断线时的输入不自动重发');
    assert.match(screen(app), /已中断/);
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('TUI queues next-turn input, continues a returned worker and shows direct results through F5', { timeout: 20000 }, async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), workspace: tmp.dir('project') };
  const backend = await startServer(config, factory), terminal = new TestTerminal();
  let app: App | undefined;
  try {
    const task = backend.work.delegate('直接工作', '修改文档', config.workspace);
    await until(() => factory.pending.has(task.sessionId));
    app = await openTerminal({ dataDir: config.dataDir, terminal, sessionId: task.sessionId });
    await until(() => app!.state.connected);
    terminal.send('/queue 完成后再检查');
    await until(() => app!.state.snapshot.runs.some(run => run.status === 'queued'));
    assert.equal(app.state.latest()?.id, task.runId);
    assert.match(screen(app), /等待执行/);
    assert.equal(factory.inputs.filter(item => item.text === '完成后再检查').length, 0);
    terminal.send('取消这一条');
    await until(() => app!.state.queued().length === 2);
    terminal.key('\x1b[17~'); // F6, second queued message, cancel.
    terminal.key('\x1b[B'); terminal.key('\r');
    terminal.key('\x1b[B'); terminal.key('\r');
    await until(() => app!.state.queued().length === 1);
    assert.match(app.state.notice, /已取消/);
    factory.finish(task.sessionId, '第一次结果');
    await until(() => factory.inputs.some(item => item.text === '完成后再检查'));
    factory.finish(task.sessionId, '检查结束');
    await until(() => app!.state.latest()?.status === 'returned');
    assert.equal(app.state.latest()?.result, '检查结束');
    assert.equal(factory.inputs.filter(item => item.text === '取消这一条').length, 0);
    terminal.send('再调整一下内容');
    await until(() => factory.inputs.some(item => item.text === '再调整一下内容'));
    writeFileSync(join(config.workspace, 'note.md'), '直接生效');
    factory.finish(task.sessionId, '已经修改 note.md');
    await until(() => app!.state.latest()?.result === '已经修改 note.md');
    await until(() => app!.state.notice.includes('输入已接收'));
    terminal.key('\x1b[15~');
    assert.match(screen(app), /任务结果/);
    terminal.key('\r');
    assert.match(screen(app), /已经修改 note.md/);
    assert.equal(readFileSync(join(config.workspace, 'note.md'), 'utf8'), '直接生效');
    assert.ok(!('files' in app.state.snapshot));
    terminal.key('\x1b');
    terminal.send('/deliveries');
    await until(() => screen(app!).includes('暂无历史副本'));
    assert.match(screen(app), /新任务直接修改项目文件/);
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('TUI loads legacy records separately and preserves apply/undo without putting files into conversation snapshots', async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const config = { ...loadConfig(tmp.dir('state')), workspace: tmp.dir('project') };
  writeFileSync(join(config.workspace, 'note.txt'), 'original');
  const copy = await legacyWorkspace(config.dataDir, config.workspace, '历史改动');
  writeFileSync(join(copy.cwd, 'note.txt'), 'old candidate');
  const legacy = new WorkspaceManager(config.dataDir);
  try { await legacy.checkpoint(copy.id); } finally { await legacy.close(); }
  const backend = await startServer(config, factory), terminal = new TestTerminal();
  let app: App | undefined;
  try {
    app = await openTerminal({ dataDir: config.dataDir, terminal });
    await until(() => app!.state.connected);
    assert.ok(!('files' in app.state.snapshot));
    terminal.send('/deliveries');
    await until(() => screen(app!).includes('历史改动'));
    terminal.key('\r');
    terminal.key('\x1b[B'); // info, revision
    terminal.key('\r');
    await until(() => screen(app!).includes('应用到原项目'));
    terminal.key('\x1b[B'); terminal.key('\r');
    await until(() => app!.state.notice.includes('文件版本已应用'));
    assert.equal(readFileSync(join(config.workspace, 'note.txt'), 'utf8'), 'old candidate');
    terminal.send('/deliveries');
    await until(() => screen(app!).includes('有已应用版本'));
    terminal.key('\r');
    terminal.key('\x1b[B'); // info, undo
    terminal.key('\r');
    await until(() => app!.state.notice.includes('文件操作已撤回'));
    assert.equal(readFileSync(join(config.workspace, 'note.txt'), 'utf8'), 'original');
    assert.ok(!('files' in app.state.snapshot));
  } finally { await app?.close(); await backend.close(); tmp.cleanup(); }
});

test('user can request review, inspect the actual skill diff, return to approve, and undo from the TUI', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), terminal = new TestTerminal();
  config.skills!.write_approval = true;
  const path = join(tmp.dir('state/pi/miku-skills/delivery'), 'SKILL.md');
  const original = '---\nname: delivery\ndescription: Verify deliverables.\n---\nReopen the file.\n';
  writeFileSync(path, original);
  const factory = new ControlledFactory();
  const open = factory.open.bind(factory);
  factory.open = async options => {
    const session = await open(options);
    if (!options.skillReview) return session;
    return { ...session, reviewSkills: () => [{ name:'delivery', description:'Verify', filePath:path }], run: async () => {
      const tool = (name: string) => options.tools!.find(t => t.name === name)!;
      await tool('skill_view').execute({name:'delivery'});
      await tool('skill_manage').execute({operations:[{name:'delivery',action:'patch',old_string:'Reopen the file.',new_string:'Check the exported file.'}]});
      return {text:'从导出检查补一步。'};
    } };
  };
  const server = await startServer(config,factory);
  const user = server.work.createSession('user','导出校验',tmp.dir('project'));
  let app: App | undefined;
  try {
    await server.work.send(user.id,'检查导出的文件'); await until(()=>factory.pending.has(user.id));
    factory.finish(user.id); await server.work.wait(user.id);
    app = await openTerminal({dataDir:config.dataDir,terminal,sessionId:user.id});
    await until(()=>app!.state.connected);
    terminal.send('/refine'); await until(()=>server.work.skills.list().length===1 && app!.state.notice.includes('已安排后台复盘'));
    terminal.send('/skills'); await until(()=>screen(app!).includes('等你确认 · delivery'));
    terminal.key('\r'); await until(()=>screen(app!).includes('查看完整差异'));
    terminal.key('\r'); await until(()=>screen(app!).includes('Check the exported file.'));
    assert.equal(readFileSync(path,'utf8'),original);
    terminal.key('\x1b'); await until(()=>screen(app!).includes('查看完整差异'));
    terminal.key('\x1b[B');terminal.key('\r');await until(()=>readFileSync(path,'utf8').includes('Check the exported file.') && app!.state.notice.includes('在用的'));
    terminal.send('/skills');await until(()=>screen(app!).includes('在用的 · delivery'));
    terminal.key('\r');await until(()=>screen(app!).includes('撤回'));
    terminal.key('\x1b[B');terminal.key('\r');await until(()=>readFileSync(path,'utf8')===original);
  } finally { await app?.close(); await server.close(); tmp.cleanup(); }
});
