import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { PiFactory } from '../src/harness/index.js';
import { companionTools, loadCompanionPrompt } from '../src/companion/index.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import type { SessionModels } from '../src/protocol.js';
import { WorkService } from '../src/work/index.js';
import { temporary, until } from './helpers.js';

interface WireMessage { role: string; content?: unknown; }
interface WireRequest { messages: WireMessage[]; tools?: { function: { name: string } }[]; }

test('Pi catalog and session model selection change the real wire request while preserving history', { timeout: 30000 }, async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const requests: { model: string; messages: WireMessage[] }[] = [];
  const modelServer = createServer((incoming, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      requests.push(input);
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const frame = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', created: 1, model: input.model,
        choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.end(frame({ role: 'assistant', content: `reply from ${input.model}` }, null) + frame({}, 'stop') + 'data: [DONE]\n\n');
    })().catch(() => { response.writeHead(500); response.end(); });
  });
  await new Promise<void>(resolve => modelServer.listen(0, '127.0.0.1', resolve));
  const address = modelServer.address(); assert.ok(address && typeof address !== 'string');
  const piDir = tmp.dir('state/pi'), provider = 'miku-model-fixture';
  const defaultPersonaPath = config.personaPath;
  config.personaPath = join(tmp.root, 'custom-persona.md');
  writeFileSync(config.personaPath, 'CUSTOM_PERSONA_MARKER');
  writeFileSync(join(piDir, 'models.json'), JSON.stringify({ providers: { [provider]: {
    baseUrl: `http://127.0.0.1:${address.port}/v1`, api: 'openai-completions', apiKey: 'test-key-not-a-secret',
    models: ['alpha', 'beta'].map(id => ({ id, name: id, contextWindow: 32768, maxTokens: 4096 })),
  } } }));
  // No Miku model or API-key configuration: native Pi resources are enough.
  let backend = await startServer(config);
  try {
    const id = backend.work.companionId;
    const catalog = await request<SessionModels>(config.dataDir, `/sessions/${id}/models`);
    assert.ok(catalog.models.some(model => model.provider === provider && model.id === 'alpha'));
    assert.ok(catalog.models.some(model => model.provider === provider && model.id === 'beta'));
    assert.doesNotMatch(JSON.stringify(catalog), /test-key-not-a-secret|baseUrl|apiKey/);
    await request(config.dataDir, `/sessions/${id}/model`, { provider, id: 'alpha' });
    await backend.work.send(id, 'FIRST_MODEL_MESSAGE'); await backend.work.wait(id);
    const ref = backend.work.getSession(id).ref;
    assert.equal(requests.at(-1)?.model, 'alpha');
    // Host delegation instructions reach Pi even with a user-written persona.
    assert.match(JSON.stringify(requests.at(-1)?.messages), /CUSTOM_PERSONA_MARKER/);
    assert.match(JSON.stringify(requests.at(-1)?.messages), /## 工作.*## 陪伴.*CUSTOM_PERSONA_MARKER/);
    await request(config.dataDir, `/sessions/${id}/model`, { provider, id: 'beta' });
    await backend.work.send(id, 'LIVE_MODEL_SWITCH'); await backend.work.wait(id);
    assert.equal(requests.at(-1)?.model, 'beta');
    assert.equal(backend.work.getSession(id).ref, ref);
    await backend.close();
    config.personaPath = defaultPersonaPath;
    backend = await startServer(config);
    await backend.work.send(id, 'SECOND_MODEL_MESSAGE'); await backend.work.wait(id);
    assert.equal(requests.at(-1)?.model, 'beta');
    assert.match(JSON.stringify(requests.at(-1)?.messages), /FIRST_MODEL_MESSAGE/);
    const system = requests.at(-1)?.messages.find(message => message.role === 'system' || message.role === 'developer');
    assert.ok(String(system?.content).replaceAll('\r\n', '\n').includes(loadCompanionPrompt(defaultPersonaPath).replaceAll('\r\n', '\n')));
    assert.equal(backend.work.getSession(id).ref, ref);
  } finally {
    await backend.close(); modelServer.closeAllConnections();
    await new Promise<void>(resolve => modelServer.close(() => resolve())); tmp.cleanup();
  }
});

// Deterministic local protocol fixture, not an LLM or a task-quality benchmark.
test('real Pi delegates, runs its write tool, isolates resources and restores its own transcript', { timeout: 30000 }, async () => {
  const tmp = temporary();
  const workspace = tmp.dir('project');
  const requests: WireRequest[] = [];
  let releaseWorker!: () => void;
  const gate = new Promise<void>(resolve => { releaseWorker = resolve; });
  let workerWaiting = false;
  let blocking = false;
  let releaseBlocked!: () => void;
  const blocked = new Promise<void>(resolve => { releaseBlocked = resolve; });
  let call = 0;
  function reply(response: ServerResponse, value: string | { name: string; args: unknown }) {
    if (response.destroyed) return;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const chunk = (delta: unknown, reason: string | null) => response.write(`data: ${JSON.stringify({
      id: `chatcmpl-${++call}`, object: 'chat.completion.chunk', created: 1, model: 'protocol-fixture',
      choices: [{ index: 0, delta, finish_reason: reason }],
    })}\n\n`);
    if (typeof value === 'string') { chunk({ role: 'assistant', content: value }, null); chunk({}, 'stop'); }
    else {
      chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call-${call}`, type: 'function', function: { name: value.name, arguments: JSON.stringify(value.args) } }] }, null);
      chunk({}, 'tool_calls');
    }
    response.end('data: [DONE]\n\n');
  }
  const modelServer = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireRequest;
      requests.push(input);
      const userIndex = input.messages.findLastIndex(message => message.role === 'user');
      const message = JSON.stringify(input.messages[userIndex]?.content);
      const toolAnswered = input.messages.slice(userIndex + 1).some(value => value.role === 'tool');
      if (message.includes('后台工作有更新：')) {
        reply(response, 'Worker delivery received.');
      } else if (message.includes('SCHEDULE_FIXTURE')) {
        reply(response, toolAnswered ? 'Scheduled.' : { name: 'work_schedule', args: { action: 'create', title: 'scheduled fixture', goal: 'WRITE_FIXTURE', cwd: workspace, when: 'in 1s' } });
      } else if (message.includes('DELEGATE_FIXTURE') && input.tools?.some(tool => tool.function.name === 'work_delegate')) {
        reply(response, toolAnswered ? 'Delegated; conversation is available.' : { name: 'work_delegate', args: { title: 'fixture task', goal: 'WRITE_FIXTURE', cwd: workspace } });
      } else if (message.includes('WRITE_FIXTURE')) {
        if (!toolAnswered) { workerWaiting = true; await gate; }
        reply(response, toolAnswered ? 'Wrote result.txt through the real Pi tool.' : { name: 'write', args: { path: 'result.txt', content: 'real Pi tool execution\n' } });
      } else if (message.includes('BLOCK_FIXTURE')) {
        blocking = true; await blocked; reply(response, 'Should have been cancelled.');
      } else reply(response, 'Protocol fixture response.');
    })().catch(error => { response.writeHead(500); response.end(JSON.stringify({ error: { message: String(error) } })); });
  });
  await new Promise<void>(resolve => modelServer.listen(0, '127.0.0.1', resolve));
  const address = modelServer.address();
  assert.ok(address && typeof address !== 'string');
  const config = { ...loadConfig(tmp.dir('state')), workspace,
    model: { provider: 'miku-protocol-fixture', model: 'protocol-fixture', apiKeyFile: 'api-key', baseUrl: `http://127.0.0.1:${address.port}/v1`, api: 'openai-completions' as const,
      input: ['text' as const], reasoning: false, contextWindow: 32768, maxTokens: 4096 } };
  writeFileSync(join(config.dataDir, 'api-key'), 'local-test-key-not-a-secret');
  config.personaPath = join(tmp.root, 'custom-persona.md');
  writeFileSync(config.personaPath, 'MAIN_ONLY_PERSONA_MARKER');
  const companionPrompt = loadCompanionPrompt(config.personaPath);
  const factory = new PiFactory(config);
  let now = Date.now();
  let work = new WorkService({ dataDir: config.dataDir, companionPrompt, factory, now: () => now });
  work.setCompanionTools(companionTools(work));
  try {
    const main = work.submit(work.companionId, 'DELEGATE_FIXTURE');
    await until(() => workerWaiting || work.getRun(main.id).status === 'failed', 15000);
    await work.wait(work.companionId);
    assert.equal(work.getRun(main.id).status, 'returned', work.getRun(main.id).error);
    assert.ok(workerWaiting);
    const task = work.snapshot().tasks[0]!;
    assert.ok(task);
    assert.equal(work.taskResult(task.id).run.status, 'running');
    const mainRequest = requests.find(input => input.tools?.some(tool => tool.function.name === 'work_delegate'))!;
    const workerRequest = requests.find(input => JSON.stringify(input.messages).includes('WRITE_FIXTURE') && !input.tools?.some(tool => tool.function.name === 'work_delegate'))!;
    assert.ok(mainRequest && workerRequest);
    assert.ok(!mainRequest.tools?.some(tool => tool.function.name === 'wait_for_user'));
    assert.ok(JSON.stringify(mainRequest.messages).includes('MAIN_ONLY_PERSONA_MARKER'));
    const system = String(mainRequest.messages.find(m => m.role === 'system' || m.role === 'developer')?.content);
    const [workPrompt, personal] = system.split('## 陪伴');
    assert.match(workPrompt!, /## 工作[\s\S]*第一步调用 work_delegate[\s\S]*已给出确切文件路径/);
    assert.match(workPrompt!, /成果批注明确提出修改时.*先用 work_message.*再回复用户/);
    assert.ok(personal?.includes('MAIN_ONLY_PERSONA_MARKER'));
    assert.match(personal!, /## 我的记忆[\s\S]*月笔记/);
    assert.doesNotMatch(workPrompt!, /MAIN_ONLY_PERSONA_MARKER|## 我的记忆/);
    assert.doesNotMatch(personal!, /work_delegate|工作规则/);
    assert.equal(workPrompt!.match(/^- \w+ — /gm)?.length, mainRequest.tools!.length);
    for (const tool of mainRequest.tools!) assert.ok(workPrompt!.includes('- ' + tool.function.name + ' — '));
    assert.equal(workPrompt!.match(/### 工具与输出规则\n((?:- [^\n]+\n?)+)/)?.[1]?.trim().split('\n').length, 6);
    assert.doesNotMatch(system, /PI_\*|回复要简洁|Be concise in your responses/);
    assert.ok(!JSON.stringify(workerRequest.messages).includes('MAIN_ONLY_PERSONA_MARKER'));
    assert.doesNotMatch(JSON.stringify(workerRequest.messages), /## 工作|## 陪伴|短任务也一样/);
    assert.ok(!workerRequest.tools?.some(tool => /work_delegate|memory/.test(tool.function.name)));
    // The main session can finish a new conversation turn while its worker waits.
    const conversation = await work.send(work.companionId, 'CHAT_WHILE_WORKER_RUNS');
    await work.wait(work.companionId);
    assert.equal(work.getRun(conversation.runId).status, 'returned');
    assert.equal(work.taskResult(task.id).run.status, 'running');
    await work.send(task.sessionId, 'STEERING_REQUIREMENT: keep the written file intact', 'steer');
    const followUp = await work.send(task.sessionId, 'FOLLOW_UP_FIXTURE: inspect the result after finishing', 'followUp');
    assert.equal(work.getRun(followUp.runId).status, 'queued');
    releaseWorker();
    await work.wait(task.sessionId);
    assert.equal(work.taskResult(task.id).run.status, 'returned', work.taskResult(task.id).run.error);
    assert.equal(readFileSync(join(work.getSession(task.sessionId).cwd, 'result.txt'), 'utf8'), 'real Pi tool execution\n');
    assert.equal(existsSync(join(workspace, 'result.txt')), true);
    assert.equal(work.getSession(task.sessionId).cwd, workspace);
    assert.ok(!('files' in work.snapshot()));
    assert.equal(readFileSync(join(workspace, 'result.txt'), 'utf8'), 'real Pi tool execution\n');
    await until(() => work.snapshot().tasks.every(item => !item.noticePending), 15000);
    const ref = work.getSession(task.sessionId).ref;
    assert.ok(ref);
    assert.match(await work.history(task.sessionId), /WRITE_FIXTURE/);
    assert.match(await work.history(task.sessionId), /STEERING_REQUIREMENT/);
    assert.match(await work.history(task.sessionId), /FOLLOW_UP_FIXTURE/);
    const followUpRequest = requests.find(input => JSON.stringify(input.messages.at(-1)).includes('FOLLOW_UP_FIXTURE'))!;
    assert.ok(followUpRequest);
    assert.match(JSON.stringify(followUpRequest.messages), /real Pi tool execution/);
    const scheduleRequest = await work.send(work.companionId, 'SCHEDULE_FIXTURE');
    await work.wait(work.companionId);
    assert.equal(work.getRun(scheduleRequest.runId).status, 'returned');
    assert.equal(work.listSchedules().length, 1);
    now += 2000; work.backgroundTick();
    const scheduled = work.taskResult(work.listSchedules()[0]!.lastTaskId!);
    assert.notEqual(scheduled.session.id, task.sessionId);
    await work.wait(scheduled.session.id);
    assert.equal(work.taskResult(scheduled.task.id).run.status, 'returned');
    assert.match(await work.history(scheduled.session.id), /WRITE_FIXTURE|result.txt/);
    const timedRequest = requests.filter(input => JSON.stringify(input.messages).includes('WRITE_FIXTURE') && !input.tools?.some(tool => tool.function.name === 'work_delegate')).at(-1)!;
    assert.ok(!timedRequest.tools?.some(tool => tool.function.name === 'work_schedule'));
    assert.doesNotMatch(JSON.stringify(timedRequest.messages), /MAIN_ONLY_PERSONA_MARKER/);
    await until(() => work.snapshot().tasks.every(item => !item.noticePending), 15000);
    const completion = requests.find(input => {
      const latestUser = JSON.stringify(input.messages.findLast(message => message.role === 'user')?.content);
      return latestUser.includes('后台工作有更新：') && latestUser.includes(scheduled.task.id);
    })!;
    assert.ok(completion);
    assert.match(JSON.stringify(completion.messages.findLast(message => message.role === 'user')?.content), /Wrote result.txt through the real Pi tool\./);
    const delivery = work.snapshot().runs.findLast(run => run.source === 'notification')!;
    assert.equal(delivery.result, 'Worker delivery received.');
    assert.match(workPrompt!, /完成通知已带回 worker 的最后答复/);
    const user = work.createSession('user', 'cancellation', tmp.dir('independent'));
    const cancelled = work.submit(user.id, 'BLOCK_FIXTURE');
    await until(() => blocking, 10000);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)?.messages), /MAIN_ONLY_PERSONA_MARKER|## 工作|## 陪伴|短任务也一样/);
    assert.ok(!requests.at(-1)?.tools?.some(tool => tool.function.name === 'work_delegate'));
    await work.stop(user.id);
    assert.equal(work.getRun(cancelled.id).status, 'stopped');
    releaseBlocked();
    const afterStop = await work.send(user.id, 'AFTER_STOP'); await work.wait(user.id);
    assert.equal(work.getRun(afterStop.runId).status, 'returned', work.getRun(afterStop.runId).error);
    await work.close();
    work = new WorkService({ dataDir: config.dataDir, companionPrompt, factory, notifyCompanion: false });
    assert.equal(work.getRun(cancelled.id).status, 'stopped');
    const resumed = work.submit(task.sessionId, 'CHECK_HISTORY');
    await work.wait(task.sessionId);
    assert.equal(work.getRun(resumed.id).status, 'returned', work.getRun(resumed.id).error);
    assert.equal(work.getSession(task.sessionId).ref, ref);
    const restored = requests.at(-1)!;
    assert.ok(JSON.stringify(restored.messages).includes('WRITE_FIXTURE'));
    assert.ok(JSON.stringify(restored.messages).includes('result.txt'));
  } finally {
    releaseWorker(); releaseBlocked(); await work.close();
    modelServer.closeAllConnections();
    await new Promise<void>(resolve => modelServer.close(() => resolve()));
    tmp.cleanup();
  }
});
