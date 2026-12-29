import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { PiFactory } from '../src/harness/index.js';
import { ShellJob } from '../src/harness/shell-job.js';
import { companionRole, companionTools, loadCompanionPrompt } from '../src/companion/index.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import type { ResourceInfo, SessionModels } from '../src/protocol.js';
import { WorkService } from '../src/work/index.js';
import { temporary, until, workClock } from './helpers.js';
import { answer, fixture, type Packet } from './model-fixture.js';

test('worker progress reaches the live event and snapshot, then clears before the next run', async () => {
  const preamble = '正在核对播放列表';
  const f = await fixture({}, (input,response) => {
    if (input.messages.at(-1).role === 'tool') return answer(response, '最终报告');
    answer(response, {name:'read',args:{path:'tracks.txt'},preamble});
  });
  const work = new WorkService({ dataDir:f.config.dataDir, factory:new PiFactory(f.config), companionPrompt:'', notifyCompanion:false });
  try {
    writeFileSync(join(f.cwd,'tracks.txt'),'one');
    const observed: unknown[] = [];
    work.subscribe(event => {
      if (event.type !== 'tool-start') return;
      const preview = work.snapshot().previews.find(p=>p.runId === event.runId);
      observed.push([event.progress, preview?.progress, preview?.stepSeq === event.seq]);
    });
    const task = work.delegate('测试','查看曲目',f.cwd);
    await work.wait(task.sessionId);
    assert.deepEqual(observed,[[preamble,preamble,true]]);
    const step = (await work.taskSteps(task.id)).steps[0]!;
    assert.equal(step.caption,preamble);
    assert.ok(step.callId);
    assert.equal(work.getRun(task.runId).result,'最终报告');
    assert.ok(!work.snapshot().previews.some(p=>p.runId === task.runId));
  } finally { await work.close(); await f.close(); }
});

test('a missing Python executable does not block shell startup or confirm a stop', { skip: process.platform !== 'win32', timeout: 5000 }, async () => {
  const path = process.env.PATH;
  let job: ShellJob | undefined;
  try {
    process.env.PATH = '';
    job = new ShellJob(0);
  } finally { process.env.PATH = path; }
  try {
    assert.equal(await job.send('begin'), false);
    assert.equal(await job.send('stop'), false);
  } finally { job.close(); }
});

test('stopping a Windows task catches detached grandchildren after their shell exited', {
  skip: process.platform !== 'win32', timeout: 30000,
}, async () => {
  let waiting = false;
  const f = await fixture({ defaultProjectTrust: 'always' }, (input, response) => {
    if (input.messages.at(-1).role === 'tool') { waiting = true; return; }
    answer(response, { name: 'bash', args: { command: 'node start.cjs' } });
  });
  const work = new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: '', notifyCompanion: false });
  try {
    writeFileSync(join(f.cwd, 'start.cjs'), "require('node:child_process').spawn(process.execPath,['child.cjs'],{detached:true,stdio:'ignore',windowsHide:true}).unref()");
    writeFileSync(join(f.cwd, 'child.cjs'), "const fs=require('node:fs');fs.writeFileSync('started','1');setTimeout(()=>fs.writeFileSync('late','1'),2500)");
    const task = work.delegate('停止', 'run', f.cwd);
    await until(() => waiting && existsSync(join(f.cwd, 'started')), 15000);
    await work.stop(task.sessionId);
    assert.equal(work.getRun(task.runId).status, 'stopped');
    await new Promise(resolve => setTimeout(resolve, 2700));
    assert.equal(existsSync(join(f.cwd, 'late')), false);
  } finally { await work.close(); await f.close(); }
});

test('shared bad factories are isolated for companion and old/new workers, with a truthful reload and linked notice', { timeout: 30000 }, async () => {
  const f = await fixture({ defaultProjectTrust: 'always' });
  const clock = workClock();
  const app = await startServer(f.config, undefined, clock.now);
  const work = app.work;
  const run = async (id: string, input: string) => {
    const sent = await work.send(id, input);
    if (id === work.companionId) clock.tick(work);
    await work.wait(id);
    return work.getRun(sent.runId);
  };
  try {
    const old = work.delegate('旧工作', '先跑一轮', f.cwd);
    await work.wait(old.sessionId); await work.wait(work.companionId);
    const oldRef = work.getSession(old.sessionId).ref;
    const external = f.tmp.dir('shared-extension'), path = join(external, 'fault.mjs');
    writeFileSync(path, "export default () => { throw new Error('FACTORY_STACK_SECRET_FIXTURE'); };");
    // Simulate a previously registered shared path, outside the Pi directory.
    writeFileSync(join(f.pi, 'settings.json'), JSON.stringify({ packages: [path], defaultProjectTrust: 'always' }));
    const main = await run(work.companionId, '测试共享故障');
    assert.equal(main.status, 'returned', main.error);
    assert.deepEqual(main.notices?.filter(n => n.link), [{ level: 'warning', text: '扩展「fault.mjs」加载失败，已跳过', link: 'miku:settings/resources' }]);
    assert.doesNotMatch(JSON.stringify(main), /FACTORY_STACK_SECRET_FIXTURE/);
    const items = (await request<ResourceInfo>(f.config.dataDir, '/resources')).items;
    assert.equal(items.find(item => item.kind === 'package')?.status, 'failed');
    const reloaded = await run(work.companionId, '/reload');
    assert.equal(reloaded.status, 'returned');
    assert.match(reloaded.result!, /加载失败：fault\.mjs/);
    assert.doesNotMatch(reloaded.result!, /工具连接已重新建立/);
    const continued = await run(old.sessionId, '继续旧工作');
    assert.equal(continued.status, 'returned', continued.error);
    assert.equal(work.getSession(old.sessionId).ref, oldRef);
    const fresh = work.delegate('新工作', '照常完成', f.cwd);
    await work.wait(fresh.sessionId); await work.wait(work.companionId);
    assert.equal(work.taskResult(fresh.id).run.status, 'returned');
    assert.equal(work.taskResult(fresh.id).run.notices?.filter(n => n.text.includes('fault.mjs')).length, 1);
    const projectPath = join(f.tmp.dir('project/.pi/extensions'), 'project-bad.js');
    writeFileSync(projectPath, "export default () => { throw new Error('project failure'); };");
    writeFileSync(join(f.cwd, '.pi', 'settings.json'), '{}');
    const project = work.createSession('user', '项目扩展仍严格', f.cwd);
    const failed = await run(project.id, '项目错误不能吞');
    assert.equal(failed.status, 'failed');
    assert.match(failed.error!, /project-bad\.js/);
    const fixedPath = join(external, 'fixed.mjs');
    writeFileSync(fixedPath, 'export default () => {};');
    writeFileSync(join(f.pi, 'settings.json'), JSON.stringify({ packages: [fixedPath], defaultProjectTrust: 'always' }));
    const fixed = await run(work.companionId, '/reload');
    assert.doesNotMatch(fixed.result!, /加载失败/);
    assert.equal((await request<ResourceInfo>(f.config.dataDir, '/resources')).items.find(item => item.kind === 'package')?.status, 'ok');
  } finally { await app.close(); await f.close(); }
});

test('current loader catalog and project MCP fingerprint follow reloads without losing Pi history', { timeout: 25000 }, async () => {
  const f = await fixture({ defaultProjectTrust: 'always' }, (packet, response) => {
    const scope = packet.messages.slice(packet.messages.findLastIndex((m: {role: string}) => m.role === 'user'));
    if (JSON.stringify(scope[0]?.content).includes('VIEW_CURRENT') && scope.at(-1)?.role !== 'tool')
      return answer(response, { name: 'skill_view', args: { name: 'fresh' } });
    return answer(response, 'fixture');
  });
  const work = new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: '', notifyCompanion: false });
  try {
    const user = work.createSession('user', '资源重载', f.cwd);
    const run = async (input: string) => {
      const receipt = await work.send(user.id, input); await work.wait(user.id);
      assert.equal(work.getRun(receipt.runId).status, 'returned', work.getRun(receipt.runId).error);
    };
    const life = join(f.tmp.root, 'resource-lifetimes.txt');
    writeFileSync(join(f.tmp.dir('state/pi/extensions'), 'lifetime.js'), "import { appendFileSync } from 'node:fs'; export default () => appendFileSync(" + JSON.stringify(life) + ", 'open\\n');");
    await run('VIEW_CURRENT without fresh');
    assert.doesNotMatch(JSON.stringify(f.requests[0]!.messages[0]), /Skill after reload/);
    assert.match(JSON.stringify(f.requests[1]!.messages.at(-1)), /技能不存在/);
    const fresh = f.tmp.dir('state/pi/skills/fresh');
    writeFileSync(join(fresh, 'SKILL.md'), '---\nname: fresh\ndescription: Skill after reload\n---\nRELOAD_SKILL_BODY\n');
    await run('/reload');
    await run('VIEW_CURRENT with fresh');
    const wire = f.requests.at(-1)!;
    assert.match(JSON.stringify(wire.messages[0]), /Skill after reload/);
    assert.match(JSON.stringify(wire.messages.at(-1)), /RELOAD_SKILL_BODY/);
    const ref = work.getSession(user.id).ref;
    const opens = readFileSync(life, 'utf8');
    writeFileSync(join(f.tmp.dir('project/.pi'), 'mcp.json'), '{"mcpServers":{}}');
    await run('MCP_CHANGED');
    assert.equal(work.getSession(user.id).ref, ref);
    assert.ok(readFileSync(life, 'utf8').length > opens.length, 'project MCP edit must rebuild the cached runtime');
    assert.match(await work.history(user.id), /VIEW_CURRENT without fresh/);
  } finally { await work.close(); await f.close(); }
});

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
  const clock = workClock();
  let backend = await startServer(config, undefined, clock.now);
  try {
    const id = backend.work.companionId;
    const catalog = await request<SessionModels>(config.dataDir, `/sessions/${id}/models`);
    assert.ok(catalog.models.some(model => model.provider === provider && model.id === 'alpha'));
    assert.ok(catalog.models.some(model => model.provider === provider && model.id === 'beta'));
    assert.doesNotMatch(JSON.stringify(catalog), /test-key-not-a-secret|baseUrl|apiKey/);
    await request(config.dataDir, `/sessions/${id}/model`, { provider, id: 'alpha' });
    await backend.work.send(id, 'FIRST_MODEL_MESSAGE'); clock.tick(backend.work); await backend.work.wait(id);
    const ref = backend.work.getSession(id).ref;
    assert.equal(requests.at(-1)?.model, 'alpha');
    // Host delegation instructions and her background reach Pi even with a user-written persona.
    assert.ok(String(requests.at(-1)?.messages.find(message => message.role === 'system' || message.role === 'developer')?.content)
      .includes(readFileSync(config.defaultBackgroundPath, 'utf8').trimEnd() + '\n\nCUSTOM_PERSONA_MARKER'));
    assert.match(JSON.stringify(requests.at(-1)?.messages), /CUSTOM_PERSONA_MARKER/);
    assert.match(JSON.stringify(requests.at(-1)?.messages), /## 工作.*## 陪伴.*CUSTOM_PERSONA_MARKER/);
    await request(config.dataDir, `/sessions/${id}/model`, { provider, id: 'beta' });
    await backend.work.send(id, 'LIVE_MODEL_SWITCH'); clock.tick(backend.work); await backend.work.wait(id);
    assert.equal(requests.at(-1)?.model, 'beta');
    assert.equal(backend.work.getSession(id).ref, ref);
    await backend.close();
    config.personaPath = defaultPersonaPath;
    backend = await startServer(config, undefined, clock.now);
    await backend.work.send(id, 'SECOND_MODEL_MESSAGE'); clock.tick(backend.work); await backend.work.wait(id);
    assert.equal(requests.at(-1)?.model, 'beta');
    assert.match(JSON.stringify(requests.at(-1)?.messages), /FIRST_MODEL_MESSAGE/);
    const system = requests.at(-1)?.messages.find(message => message.role === 'system' || message.role === 'developer');
    assert.ok(String(system?.content).replaceAll('\r\n', '\n').includes(loadCompanionPrompt({ ...config, personaPath: defaultPersonaPath }).replaceAll('\r\n', '\n')));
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
      const toolAnswers = input.messages.slice(userIndex + 1).filter(value => value.role === 'tool').length;
      const toolAnswered = toolAnswers > 0;
      if (message.includes('任务结束：')) {
        reply(response, 'Worker delivery received.');
      } else if (message.includes('SCHEDULE_FIXTURE') && input.tools?.some(tool => tool.function.name === 'task_schedule')) {
        reply(response, toolAnswered ? 'Scheduled.' : { name: 'task_schedule', args: { action: 'create', title: 'scheduled fixture', brief: 'WRITE_FIXTURE', cwd: workspace, when: 'in 1s' } });
      } else if (message.includes('DELEGATE_FIXTURE') && input.tools?.some(tool => tool.function.name === 'task_start')) {
        reply(response, toolAnswered ? 'Delegated; conversation is available.' : { name: 'task_start', args: { title: 'fixture task', brief: 'WRITE_FIXTURE', cwd: workspace } });
      } else if (message.includes('WRITE_FIXTURE')) {
        if (!toolAnswered) { workerWaiting = true; await gate; }
        if (!toolAnswered) reply(response, { name: 'write', args: { path: 'result.txt', content: 'real Pi tool execution\n' } });
        else if (toolAnswers === 1) reply(response, { name: 'work_deliver', args: { paths: ['result.txt'] } });
        else reply(response, 'Wrote result.txt through the real Pi tool.');
      } else if (message.includes('FOLLOW_UP_FIXTURE')) {
        reply(response, toolAnswered ? 'Second task turn finished.'
          : { name: 'write', args: { path: 'changed-in-second-turn.txt', content: 'second turn\n' } });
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
  writeFileSync(config.personaPath, 'MAIN_ONLY_PERSONA_MARKER\n我称呼对方为您，使用完整句子，保留句号。');
  const companionPrompt = loadCompanionPrompt(config);
  const factory = new PiFactory(config);
  let now = Date.now();
  let work = new WorkService({ dataDir: config.dataDir, companionPrompt, factory, now: () => now });
  work.setCompanionTools(companionTools(work));
  try {
    const main = work.submit(work.companionId, 'DELEGATE_FIXTURE');
    now += 3000; work.backgroundTick();
    await until(() => workerWaiting || work.getRun(main.id).status === 'failed', 15000);
    await work.wait(work.companionId);
    assert.equal(work.getRun(main.id).status, 'returned', work.getRun(main.id).error);
    assert.ok(workerWaiting);
    const task = work.snapshot().tasks[0]!;
    assert.ok(task);
    assert.equal(work.taskResult(task.id).run.status, 'running');
    const mainRequest = requests.find(input => input.tools?.some(tool => tool.function.name === 'task_start'))!;
    const workerRequest = requests.find(input => JSON.stringify(input.messages).includes('WRITE_FIXTURE') && !input.tools?.some(tool => tool.function.name === 'task_start'))!;
    assert.ok(mainRequest && workerRequest);
    assert.ok(!mainRequest.tools?.some(tool => ['wait_for_user', 'work_list'].includes(tool.function.name)));
    assert.ok(JSON.stringify(mainRequest.messages).includes('MAIN_ONLY_PERSONA_MARKER'));
    const system = String(mainRequest.messages.find(m => m.role === 'system' || m.role === 'developer')?.content);
    const [workPrompt, personal] = system.split('## 陪伴');
    assert.match(workPrompt!, /## 工作[\s\S]*### 交出去[\s\S]*### 交出去以后[\s\S]*### 结果回来/);
    assert.ok(workPrompt!.startsWith(companionRole));
    const [chatRules, workRules] = workPrompt!.split('\n## 工作\n');
    assert.doesNotMatch(chatRules!, /cards\/|::: 标题/);
    assert.match(workRules!, /### 工作中的交流[\s\S]*\(cards\/[^)]+\.md\)/);
    assert.doesNotMatch(workPrompt!, /大多数回复不用卡片/);
    const root = work.getSession(work.companionId).cwd;
    const startTool = JSON.stringify(mainRequest.tools!.find(tool => tool.function.name === 'task_start'));
    const privateRoot = root.replaceAll('\\', '/');
    assert.ok(system.replaceAll('\\', '/').includes(privateRoot));
    assert.doesNotMatch(startTool, /做完会通知你|结束时通知你/);
    assert.ok(!startTool.includes(privateRoot) && !startTool.includes(JSON.stringify(root).slice(1, -1)));
    assert.match(workPrompt!, /task_start[\s\S]*task_send[\s\S]*quotes[\s\S]*attachments/);
    assert.doesNotMatch(workPrompt!, /不能跑命令|第 3 轮|只能写私人目录/);
    assert.doesNotMatch(workPrompt!, /工作目录可能由其他会话共用/);
    assert.ok(personal?.includes('MAIN_ONLY_PERSONA_MARKER'));
    assert.match(personal!, /称呼对方为您/);
    assert.doesNotMatch(system, /三个字啊|我投紫色|你看我头发|头发又没投票权|我都坐直了|两只耳朵都在|气泡末尾不加句号|语气随意/);
    assert.match(personal!, /## 我的记忆[\s\S]*journal\//);
    assert.match(personal!, /diary\//);
    assert.doesNotMatch(workPrompt!, /MAIN_ONLY_PERSONA_MARKER|## 我的记忆/);
    assert.doesNotMatch(personal!, /task_start|工作规则/);
    assert.doesNotMatch(system, /### 可用工具|### 工具与输出规则|Available tools|## Rules|^- \w+ — /m);
    const toolNames = mainRequest.tools!.map(tool => tool.function.name);
    for (const name of ['chat_search', 'read', 'edit', 'write']) assert.ok(toolNames.includes(name), name);
    assert.ok(toolNames.includes('bash') || toolNames.includes('powershell'));
    for (const name of ['ls', 'grep', 'find', 'web_search', 'journal_append', 'diary_comment']) assert.ok(!toolNames.includes(name), name);
    assert.doesNotMatch(system, /PI_\*|回复要简洁|Be concise in your responses/);
    assert.ok(!JSON.stringify(workerRequest.messages).includes('MAIN_ONLY_PERSONA_MARKER'));
    assert.doesNotMatch(JSON.stringify(workerRequest.messages), /## 工作|## 陪伴|短任务也一样/);
    assert.ok(!workerRequest.tools?.some(tool => /task_start|memory/.test(tool.function.name)));
    const workerContract = '你的最后一条回复是给 Miku 的工作回报。客观陈述，省略第一人称主语。写清实际成果、修改的文件（包括用命令生成或修改的文件）、验证情况，以及尚未完成或需要用户决定的事项。';
    assert.ok(JSON.stringify(workerRequest.messages).includes(workerContract));
    assert.ok(!system.includes(workerContract));
    assert.equal(work.taskResult(task.id).run.input, '用户的原话：\nDELEGATE_FIXTURE\n\nMiku 的交代：\nWRITE_FIXTURE');
    // The main session can finish a new conversation turn while its worker waits.
    const conversation = await work.send(work.companionId, 'CHAT_WHILE_WORKER_RUNS');
    now += 3000; work.backgroundTick();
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
    const recentChanges = (await work.taskSteps(task.id, followUp.runId)).changes.map(file => file.path);
    assert.deepEqual(recentChanges, ['changed-in-second-turn.txt']);
    const workerNotice = work.snapshot().runs.find(run => run.source === 'notification' && run.reportedRuns?.[task.id] === followUp.runId)!;
    assert.match(workerNotice.input, /用 write\/edit 改过的文件：changed-in-second-turn\.txt/);
    assert.doesNotMatch(workerNotice.input, /result\.txt/);
    assert.match(JSON.stringify(followUpRequest.messages), /real Pi tool execution/);
    const scheduleRequest = await work.send(work.companionId, 'SCHEDULE_FIXTURE');
    now += 3000; work.backgroundTick();
    await work.wait(work.companionId);
    assert.equal(work.getRun(scheduleRequest.runId).status, 'returned');
    assert.equal(work.listSchedules().length, 1);
    now += 2000; work.backgroundTick();
    const scheduled = work.taskResult(work.listSchedules()[0]!.lastTaskId!);
    assert.notEqual(scheduled.session.id, task.sessionId);
    await work.wait(scheduled.session.id);
    assert.equal(work.taskResult(scheduled.task.id).run.status, 'returned');
    assert.match(await work.history(scheduled.session.id), /WRITE_FIXTURE|result.txt/);
    const timedRequest = requests.filter(input => JSON.stringify(input.messages).includes('WRITE_FIXTURE') && !input.tools?.some(tool => tool.function.name === 'task_start')).at(-1)!;
    assert.ok(!timedRequest.tools?.some(tool => tool.function.name === 'task_schedule'));
    assert.doesNotMatch(JSON.stringify(timedRequest.messages), /MAIN_ONLY_PERSONA_MARKER/);
    await until(() => work.snapshot().tasks.every(item => !item.noticePending), 15000);
    const completion = requests.find(input => {
      const latestUser = JSON.stringify(input.messages.findLast(message => message.role === 'user')?.content);
      return latestUser.includes('任务结束：') && latestUser.includes(scheduled.task.id);
    })!;
    assert.ok(completion);
    const mainId = work.companionId;
    const delivery = work.snapshot().runs.findLast(run => run.source === 'notification')!;
    const scheduledRun = work.taskResult(scheduled.task.id).run;
    assert.equal(scheduledRun.input, `这是定时任务「${scheduled.task.title}」，${work.listSchedules()[0]!.when}。\n\n用户的原话（设定时说的）：\nSCHEDULE_FIXTURE\n\nMiku 的交代：\nWRITE_FIXTURE`);
    const expected = `任务结束：「${scheduled.task.title}」（taskId: ${scheduled.task.id}）\n状态：本轮已结束\n用 write/edit 改过的文件：result.txt\n交付的文件：result.txt\n工作结果：\nWrote result.txt through the real Pi tool.`;
    assert.deepEqual(completion.messages.findLast(message => message.role === 'user')?.content, [{ type: 'text', text: expected }]);
    assert.deepEqual([delivery.source, delivery.status, delivery.input, delivery.result, delivery.reportedRuns],
      ['notification', 'returned', expected, 'Worker delivery received.', { [scheduled.task.id]: scheduledRun.id }]);

    const mainHistory = await work.history(mainId);
    const mainRecords = mainHistory.trim().split('\n').map(line => JSON.parse(line) as Packet);
    const marker = mainRecords.find(entry => entry.type === 'custom_message' && entry.content === expected)!;
    assert.deepEqual([marker.customType, marker.display], ['miku-work-update', false]);
    assert.ok(!mainRecords.some(entry => entry.message?.role === 'user' && JSON.stringify(entry.message.content).includes('任务结束：')));

    // The desktop's run input still has source=notification, while the terminal's
    // /history keeps the formerly visible input and reply in its display view.
    const display = (await work.entries(mainId)).filter(entry => entry.role === 'user' || entry.role === 'assistant');
    assert.equal(display.find(entry => entry.id === marker.id)?.text, expected);
    assert.ok(display.some(entry => entry.role === 'assistant' && entry.text === delivery.result));
    await assert.rejects(work.companionQuotes(['u' + marker.id]), /找不到可引用的用户原话/);

    const status = companionTools(work).find(tool => tool.name === 'task_status')!;
    const report = await status.execute({taskId:scheduled.task.id});
    assert.match(String(report), /工作结果：Wrote result.txt/);
    assert.doesNotMatch(String(report), /交付的文件：/);
    await assert.rejects(status.execute({ taskId: mainId }), /没有这个任务/);
    assert.deepEqual(work.conversation(mainId).turns.find(turn => turn.id === delivery.id),
      { id: delivery.id, status: 'returned', source: 'notification', input: expected, attachments: undefined, interruptions: [], reply: delivery.result });
    assert.equal(work.skills.allowed(mainId), false);
    assert.equal(delivery.evidence, undefined);
    const trace = await work.taskSteps(scheduled.task.id);
    assert.deepEqual(trace.steps.map(step => step.tool), ['write', 'work_deliver']);
    const evidence = await factory.readEvidence(work.getSession(scheduled.session.id).ref!, scheduledRun.evidence!);
    assert.ok(JSON.stringify(evidence).includes('Wrote result.txt through the real Pi tool.'));
    assert.ok(!JSON.stringify(evidence).includes('miku-work-update'));
    const user = work.createSession('user', 'cancellation', tmp.dir('independent'));
    const cancelled = work.submit(user.id, 'BLOCK_FIXTURE');
    await until(() => blocking, 10000);
    assert.doesNotMatch(JSON.stringify(requests.at(-1)?.messages), /MAIN_ONLY_PERSONA_MARKER|## 工作|## 陪伴|短任务也一样/);
    assert.ok(!requests.at(-1)?.tools?.some(tool => tool.function.name === 'task_start'));
    assert.ok(!JSON.stringify(requests.at(-1)?.messages).includes(workerContract));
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

test('worker and main chat keep PowerShell after Pi reloads and rebuilds its resources', { skip: process.platform !== 'win32', timeout: 30000 }, async () => {
  const command = `& '${process.execPath.replaceAll("'", "''")}' --version`;
  const f = await fixture({}, (input, response) => {
    const last = input.messages.at(-1);
    if (last.role === 'tool') answer(response, 'checked');
    else answer(response, { name: 'powershell', args: { command } });
  });
  const empty = f.tmp.dir('no-git');
  const keys = ['PATH', 'ProgramW6432', 'ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'MIKU_HOME'];
  const previous = keys.map(key => process.env[key]);
  for (const key of keys) process.env[key] = key === 'MIKU_HOME' ? f.config.dataDir : empty;
  const factory = new PiFactory(f.config);
  const options = { id: 'windows-shell', cwd: f.cwd, onEvent: () => {} };
  try {
    let session = await factory.open(options);
    const check = async () => {
      const start = f.requests.length;
      assert.equal((await session.run('Check Node')).text, 'checked');
      const names = f.requests[start]!.tools.map((tool: Packet) => tool.function.name);
      assert.ok(names.includes('powershell') && !names.includes('bash'), names.join(', '));
      const result = f.requests.at(-1)!.messages.at(-1);
      assert.equal(result.role, 'tool');
      assert.equal(result.content.trim(), process.version);
    };
    await check();
    assert.match((await session.run('/reload')).text, /已重新加载/);
    await check();
    writeFileSync(join(f.pi, 'settings.json'), JSON.stringify({ defaultTools: ['bash', 'read', 'grep'] }));
    session = await factory.open({ ...options, ref: session.ref });
    await check();
    session = await factory.open({ ...options, id: 'windows-main', rolePrompt: 'main', projectContext: false });
    await check();
    await session.run('/reload');
    await check();
  } finally {
    await factory.close();
    keys.forEach((key, i) => { if (previous[i] === undefined) delete process.env[key]; else process.env[key] = previous[i]; });
    await f.close();
  }
});
