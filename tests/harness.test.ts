import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { loadConfig } from '../src/config.js';
import { PiFactory } from '../src/harness/index.js';
import { configureModel } from '../src/harness/models.js';
import { PiSessionFactory } from '../src/harness/pi.js';
import { WorkService, type WorkEvent } from '../src/work/index.js';
import { temporary, until, workClock } from './helpers.js';
import { answer, fixture } from './model-fixture.js';

const stopFixture = () => fixture({}, (input, response) => {
  const message = input.messages.at(-1);
  const prompt = message.role === 'user' ? JSON.stringify(message.content) : '';
  if (prompt.includes('STOP_BEFORE_MODEL')) {
    return answer(response, { name: 'write', args: { path: 'unexpected.txt', content: 'unexpected' } });
  }
  if (prompt.includes('STOP_IN_TOOL')) return answer(response, { name: 'hold', args: {} });
  if (prompt.includes('STOP_IN_STREAM')) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ id: 'stream', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: { role: 'assistant', content: 'PARTIAL' }, finish_reason: null }] })}\n\n`);
    return; // Hold the stream open until the client cancels it.
  }
  answer(response, 'NEXT_OK');
});

test('stopping during attachment preparation skips the prompt and leaves the same Pi runtime usable', async () => {
  const f = await stopFixture(), factory = new PiSessionFactory(f.config);
  const file = join(f.cwd, 'input.txt');
  writeFileSync(file, 'attachment');
  try {
    const handle = await factory.open({ id: 'worker', cwd: f.cwd, onEvent() {} });
    // In process, run() is suspended at its first asynchronous file access until we yield.
    const stopped = assert.rejects(handle.run('STOP_BEFORE_MODEL', [file]), /本轮已停止/);
    await handle.abort();
    await stopped;
    assert.equal(f.requests.length, 0);
    assert.equal(existsSync(join(f.cwd, 'unexpected.txt')), false);
    assert.equal((await handle.run('NEXT')).text, 'NEXT_OK');
    assert.equal(f.requests.length, 1);
    assert.doesNotMatch(JSON.stringify(f.requests[0]!.messages), /STOP_BEFORE_MODEL/);
  } finally { await factory.close(); await f.close(); }
});

test('a worker stopped in Pi input preflight, a tool or a stream makes no further requests and can continue', { timeout: 30000 }, async () => {
  const f = await stopFixture();
  writeFileSync(join(f.tmp.dir('state/pi/extensions'), 'hold.ts'), `export default pi => {
    pi.on('input', async (event, ctx) => {
      if (event.text === 'STOP_BEFORE_MODEL') await ctx.ui.confirm('INPUT_READY', 'Wait here until stopped');
      return { action: 'continue' };
    });
    pi.registerTool({ name: 'hold', label: 'Hold', description: 'Hold', parameters: { type: 'object', properties: {} },
      async execute(_id, _args, signal, _update, ctx) {
        ctx.ui.notify('TOOL_READY');
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        return { content: [{ type: 'text', text: 'aborted' }] };
      }
    });
  };`);
  const work = new WorkService({ dataDir: f.config.dataDir, companionPrompt: '', factory: new PiFactory(f.config), notifyCompanion: false });
  try {
    const task = work.delegate('stop test', 'STOP_BEFORE_MODEL', f.cwd);
    await until(() => work.snapshot().interactions.some(i => i.request.title === 'INPUT_READY'), 15000);
    await work.stop(task.sessionId);
    assert.equal(work.getRun(task.runId).status, 'stopped');
    assert.equal(work.snapshot().interactions.length, 0);
    assert.equal(f.requests.length, 0);
    assert.equal(existsSync(join(f.cwd, 'unexpected.txt')), false);

    const tool = await work.send(task.sessionId, 'STOP_IN_TOOL');
    await until(() => Boolean(work.getRun(tool.runId).notices?.some(n => n.text === 'TOOL_READY')), 10000);
    assert.equal(f.requests.length, 1);
    await work.stop(task.sessionId);
    assert.equal(work.getRun(tool.runId).status, 'stopped');
    assert.equal(f.requests.length, 1);

    const stream = await work.send(task.sessionId, 'STOP_IN_STREAM');
    await until(() => work.snapshot().previews.some(p => p.runId === stream.runId && p.text === 'PARTIAL'), 10000);
    assert.equal(f.requests.length, 2);
    await work.stop(task.sessionId);
    assert.equal(work.getRun(stream.runId).status, 'stopped');
    assert.equal(work.getRun(stream.runId).result, 'PARTIAL');
    assert.equal(f.requests.length, 2);

    const next = await work.send(task.sessionId, 'NEXT');
    await work.wait(task.sessionId);
    assert.equal(work.getRun(next.runId).result, 'NEXT_OK');
    assert.equal(f.requests.length, 3);
  } finally { await work.close(); await f.close(); }
});

test('custom endpoints retain native model capabilities, siblings and protocol metadata; unknown models require a description', async () => {
  const tmp = temporary();
  const modelPath = join(tmp.root, 'models.json');
  writeFileSync(modelPath, JSON.stringify({ providers: { fixture: {
    baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions',
    models: [{ id: 'vision', input: ['text', 'image'], reasoning: true, contextWindow: 131072, maxTokens: 16384,
      compat: { maxTokensField: 'max_completion_tokens' }, cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } }, { id: 'sibling' }],
  } } }));
  try {
    const runtime = await ModelRuntime.create({ authPath: join(tmp.root, 'auth.json'), modelsPath: modelPath,
      modelsStorePath: join(tmp.root, 'catalog.json'), allowModelNetwork: false, refreshOnCreate: false });
    const before = runtime.getModel('fixture', 'vision')!;
    configureModel(runtime, { provider: 'fixture', model: 'vision', baseUrl: 'http://127.0.0.1:2/v1' });
    const after = runtime.getModel('fixture', 'vision')!;
    for (const key of ['input', 'reasoning', 'contextWindow', 'maxTokens', 'compat', 'cost'] as const) assert.deepEqual(after[key], before[key]);
    assert.equal(after.baseUrl, 'http://127.0.0.1:2/v1');
    assert.ok(runtime.getModel('fixture', 'sibling'));
    configureModel(runtime, { provider: 'relay', model: 'claude-opus-5-5', api: 'openai-completions', baseUrl: 'http://127.0.0.1:2/v1' });
    const relay = runtime.getModel('relay', 'claude-opus-5-5')!;
    assert.deepEqual(relay.input, ['text', 'image']); assert.equal(relay.reasoning, true);
    assert.equal(relay.api, 'openai-completions');
    configureModel(runtime, { provider: 'unknown', model: 'not-a-catalog-model', baseUrl: 'http://127.0.0.1:2/v1' });
    assert.equal(runtime.getModel('unknown', 'not-a-catalog-model'), undefined);
    configureModel(runtime, { provider: 'unknown', model: 'not-a-catalog-model', baseUrl: 'http://127.0.0.1:2/v1',
      input: ['text', 'image'], reasoning: true, contextWindow: 65536, maxTokens: 8192 });
    assert.equal(runtime.getModel('unknown', 'not-a-catalog-model')!.reasoning, true);
  } finally { tmp.cleanup(); }
});

test('the Pi child reports an unknown configured model before sending a prompt', async () => {
  const tmp = temporary();
  const factory = new PiFactory({ ...loadConfig(tmp.dir('state')), model: { provider: 'unknown', model: 'not-a-catalog-model' } });
  try {
    await assert.rejects(factory.open({ id: 'unknown', cwd: tmp.dir('project'), onEvent() {} }), /找不到所选模型/);
  } finally { await factory.close(); tmp.cleanup(); }
});

// Scripted responses exercise real Pi request preparation, read tools and retry events.
test('Pi preserves inherited instructions and image requests while reporting retries and tool errors to work', { timeout: 30000 }, async () => {
  const tmp = temporary(), project = tmp.dir('project'), cwd = tmp.dir('project/src'), piDir = tmp.dir('state/pi');
  writeFileSync(join(project, 'AGENTS.md'), 'PROJECT_ROOT_RULE');
  writeFileSync(join(cwd, 'AGENTS.md'), 'SHADOWED_RULE');
  writeFileSync(join(cwd, 'AGENTS.override.md'), 'PROJECT_OVERRIDE_RULE');
  // Valid 1x1 GIF: the SDK reads and serializes it through its normal image path.
  writeFileSync(join(cwd, 'pixel.gif'), Buffer.from('R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64'));
  writeFileSync(join(piDir, 'AGENTS.md'), 'SHARED_IDENTITY_MUST_NOT_LEAK');
  const requests: { messages: { role: string; content?: unknown }[] }[] = [];
  let first = true, sequence = 0;
  const server = createServer((request, response) => { void (async () => {
    const chunks: Buffer[] = []; for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')); requests.push(body);
    if (first) { first = false; response.writeHead(503); response.end(JSON.stringify({ error: { message: 'AUDIT_RETRY_NOTICE' } })); return; }
    // Image tool results may become a user image message in OpenAI's wire format.
    // Count fixture responses, not user-role messages, to advance this scripted turn.
    const completed = sequence % 3;
    const tool = completed < 2, id = `fixture-${++sequence}`;
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: 'read',
      arguments: JSON.stringify({ path: completed === 0 ? 'pixel.gif' : 'missing.txt' }) } }] } : { role: 'assistant', content: 'Handled the tool result.' };
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [item, finish_reason] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) response.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: item, finish_reason }] })}\n\n`);
    response.end('data: [DONE]\n\n');
  })().catch(error => { response.statusCode = 500; response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}/v1`;
  writeFileSync(join(piDir, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl, api: 'openai-completions', apiKey: 'fixture-key',
    models: [{ id: 'vision', reasoning: true, input: ['text', 'image'], contextWindow: 65536, maxTokens: 8192 }] } } }));
  const config = { ...loadConfig(tmp.dir('state')), model: { provider: 'fixture', model: 'vision', baseUrl } };
  const work = new WorkService({ dataDir: config.dataDir, companionPrompt: 'PERSONA', factory: new PiFactory(config), notifyCompanion: false });
  const events: WorkEvent[] = []; work.subscribe(event => events.push(event));
  try {
    const session = work.createSession('user', 'image audit', cwd);
    const run = await work.send(session.id, 'Read the image and then a missing file.'); await work.wait(session.id);
    const result = work.getRun(run.runId);
    assert.equal(result.status, 'returned', result.error);
    const wire = JSON.stringify(requests.at(-1));
    assert.match(wire, /PROJECT_ROOT_RULE/); assert.match(wire, /PROJECT_OVERRIDE_RULE/);
    assert.doesNotMatch(wire, /SHADOWED_RULE|SHARED_IDENTITY_MUST_NOT_LEAK|PERSONA/);
    assert.match(wire, /image_url/); assert.doesNotMatch(wire, /does not support images/);
    assert.ok(events.some(event => event.type === 'status' && event.text?.includes('重试')));
    assert.ok(events.some(event => event.type === 'tool-end' && event.isError && event.text?.includes('missing.txt')));
    assert.ok(result.notices?.some(item => item.level === 'error' && item.text.includes('missing.txt')));
    assert.match(JSON.stringify(requests.at(-1)?.messages), /ENOENT/);
    const ref = work.getSession(session.id).ref;
    await work.send(session.id, 'Continue in the same session.'); await work.wait(session.id);
    assert.equal(work.getSession(session.id).ref, ref);
    assert.match(await work.history(session.id), /image/);
  } finally { await work.close(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); tmp.cleanup(); }
});

test('MCP diagnostics and explicit extension confirmation are visible, durable and reloadable without model calls', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), piDir = tmp.dir('state/pi');
  writeFileSync(join(piDir, 'models.json'), JSON.stringify({ providers: { fixture: { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'fixture-key', models: [{ id: 'fixture' }] } } }));
  config.model = { provider: 'fixture', model: 'fixture' };
  writeFileSync(join(piDir, 'mcp.json'), '{MCP_CONFIG_FIXTURE_SECRET');
  const extensions = tmp.dir('state/pi/extensions');
  writeFileSync(join(extensions, 'diagnostic.ts'), `export default pi => {
    pi.registerCommand('needs-input', {description:'Needs input', handler:async (_args,ctx) => {
      const accepted = await ctx.ui.confirm('Confirmation', 'User input is needed');
      ctx.ui.notify(accepted ? 'USER_ACCEPTED' : 'USER_DECLINED');
    }});
  };`);
  const clock = workClock();
  let work = new WorkService({ dataDir: config.dataDir, companionPrompt: 'PERSONA', factory: new PiFactory(config), notifyCompanion: false, now: clock.now });
  try {
    const id = work.companionId;
    const first = await work.send(id, '/mcp'); clock.tick(work); await work.wait(id);
    assert.equal(work.getRun(first.runId).status, 'returned', work.getRun(first.runId).error);
    assert.match(JSON.stringify(work.getRun(first.runId).notices), /部分 MCP 配置、连接或登录有问题/);
    assert.doesNotMatch(JSON.stringify(work.getRun(first.runId).notices), /MCP_CONFIG_FIXTURE_SECRET/);
    const ref = work.getSession(id).ref; assert.ok(ref); assert.ok(readFileSync(ref, 'utf8'));
    const input = await work.send(id, '/needs-input');
    clock.tick(work);
    await until(() => Boolean(work.snapshot().interactions.length), 15000);
    assert.equal(work.getRun(input.runId).status, 'running');
    const interaction = work.snapshot().interactions[0]!;
    work.answer(id, interaction.request.id, false); await work.wait(id);
    assert.match(JSON.stringify(work.getRun(input.runId)), /USER_DECLINED/);
    assert.doesNotMatch(JSON.stringify(work.getRun(input.runId)), /USER_ACCEPTED/);
    writeFileSync(join(piDir, 'mcp.json'), '{}');
    const reloaded = await work.send(id, '/reload'); clock.tick(work); await work.wait(id);
    assert.equal(work.getRun(reloaded.runId).status, 'returned', work.getRun(reloaded.runId).error);
    assert.equal(work.getSession(id).ref, ref);
    await work.close();
    work = new WorkService({ dataDir: config.dataDir, companionPrompt: 'PERSONA', factory: new PiFactory(config), notifyCompanion: false });
    assert.match(JSON.stringify(work.getRun(first.runId).notices), /部分 MCP 配置、连接或登录有问题/);
  } finally { await work.close(); tmp.cleanup(); }
});
