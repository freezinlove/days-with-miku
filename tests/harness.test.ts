import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { loadConfig } from '../src/config.js';
import { PiFactory } from '../src/harness/index.js';
import { configureModel } from '../src/harness/models.js';
import { WorkService, type WorkEvent } from '../src/work/index.js';
import { temporary, until, workClock } from './helpers.js';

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
    assert.throws(() => configureModel(runtime, { provider: 'unknown', model: 'not-a-catalog-model', baseUrl: 'http://127.0.0.1:2/v1' }), /缺少能力描述/);
    configureModel(runtime, { provider: 'unknown', model: 'not-a-catalog-model', baseUrl: 'http://127.0.0.1:2/v1',
      input: ['text', 'image'], reasoning: true, contextWindow: 65536, maxTokens: 8192 });
    assert.equal(runtime.getModel('unknown', 'not-a-catalog-model')!.reasoning, true);
  } finally { tmp.cleanup(); }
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
