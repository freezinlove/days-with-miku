import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, saveModelConfig } from '../src/config.js';
import { readBook, saveConnection, visibleConnections, connectionKey, type RelayApi } from '../src/model-connections.js';
import { PiFactory } from '../src/harness/index.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import { answer } from './model-fixture.js';
import { ControlledFactory, temporary, until } from './helpers.js';

test('named relay accounts discover every page, preserve manual aliases and use the correct Pi transport and credential', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const calls: { path: string; key: string; id: string }[] = [];
  let listingStatus = 200, callStatus = 200;
  const relay = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost'), path = url.pathname;
    const key = String(req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, ''));
    if (req.method === 'GET' && path === '/prefix/v1/models') {
      res.writeHead(listingStatus, { 'Content-Type': 'application/json' });
      const more = !url.search;
      res.end(JSON.stringify({ data: [{ id: more ? 'relay-alias' : 'second-' + key.slice(-1) }], has_more: more, last_id: 'relay-alias' }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ path, key, id: body.model });
    if (callStatus !== 200) {
      res.writeHead(callStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'fixture rejected ' + key } })); return;
    }
    if (path.endsWith('/chat/completions')) return answer(res, 'ok');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const event = (type: string, data: object) => res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
    if (path.endsWith('/responses')) {
      const response = { id: 'resp_fixture', object: 'response', model: body.model, status: 'completed',
        output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
      event('response.created', { response: { ...response, status: 'in_progress' } });
      event('response.completed', { response });
    } else {
      event('message_start', { message: { id: 'msg_fixture', type: 'message', role: 'assistant', content: [],
        model: body.model, usage: { input_tokens: 1, output_tokens: 0 } } });
      event('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } });
      event('message_stop', {});
    }
    res.end();
  });
  await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve));
  const addr = relay.address(); assert.ok(addr && typeof addr !== 'string');
  const baseUrl = 'http://127.0.0.1:' + addr.port + '/prefix/v1';
  const app = await startServer(config);
  try {
    const protocols: RelayApi[] = ['openai-completions','openai-responses','anthropic-messages'];
    const profiles: string[] = [];
    for (const [index, api] of protocols.entries()) {
      const key = 'fixture-only-' + index;
      const saved = await request<{ id: string; warning?: string }>(config.dataDir, '/connections', {
        name: 'Relay ' + index, api, baseUrl, apiKey: key, manual: { id: 'relay-alias', base: { provider: 'anthropic', id: 'claude-opus-5-5' } },
      });
      assert.equal(saved.warning, undefined); profiles.push(saved.id);
      assert.deepEqual(readBook(config).connections[index]?.discovered, ['relay-alias', 'second-' + index]);
      await request(config.dataDir, '/desktop-model/test', { provider: saved.id, id: 'relay-alias' });
      assert.deepEqual(calls.at(-1), { path: '/prefix/v1/' + ['chat/completions','responses','messages'][index], key, id: 'relay-alias' });
    }
    const response = await request(config.dataDir, '/connections');
    assert.ok(!JSON.stringify(response).includes('fixture-only-'));
    const model = { provider: profiles[0]!, id: 'relay-alias' };
    await request(config.dataDir, '/desktop-model', { ...model, thinking: 'low' });
    await request(config.dataDir, '/messages', { text: 'Hi' });
    await until(() => app.work.snapshot().runs.some(r => r.result === 'ok'), 25000);
    assert.equal(calls.at(-1)?.key, 'fixture-only-0');
    listingStatus = 403;
    const refreshed = await request<{ warning: string }>(config.dataDir, '/connections', { id: model.provider, refresh: true });
    assert.match(refreshed.warning, /403/);
    assert.equal(visibleConnections(config)[0]?.discovered.length, 2);
    callStatus = 401;
    await assert.rejects(request(config.dataDir, '/desktop-model/test', model), error => {
      assert.match(String(error), /401|fixture rejected/); assert.doesNotMatch(String(error), /fixture-only-0/); return true;
    });
    const oldKeyFile = readBook(config).credentials[model.provider]!.apiKeyFile!;
    const rotated = await saveConnection(config, { id: model.provider, apiKey: 'fixture-rotated-0' });
    assert.match(rotated.warning!, /403/);
    assert.ok(!existsSync(join(config.dataDir, oldKeyFile)));
    assert.doesNotMatch(readFileSync(join(config.dataDir, 'model-connections.json'), 'utf8'), /fixture-only-|fixture-rotated/);
    callStatus = 200;
    await request(config.dataDir, '/desktop-model/test', model);
    assert.equal(calls.at(-1)?.key, 'fixture-rotated-0');
    await request(config.dataDir, '/desktop-model/test', { ...model, provider: profiles[1] });
    assert.equal(calls.at(-1)?.key, 'fixture-only-1');
    const manual = await saveConnection(config, { name: 'Manual', api: 'openai-completions', baseUrl, apiKey: 'fixture-only-9',
      manual: { id: 'unlisted', input: ['text'], reasoning: false, contextWindow: 65536, maxTokens: 2048 } });
    assert.match(manual.warning!, /403/);
    const fresh = new PiFactory(loadConfig(config.dataDir));
    try {
      const settingsFile = join(config.dataDir, 'pi', 'settings.json');
      const settings = existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, 'utf8')) : {};
      writeFileSync(settingsFile, JSON.stringify({ ...settings, defaultThinkingLevel: 'medium',
        modelThinkingLevels: { [model.provider + '/' + model.id]: 'high' } }));
      const catalog = await fresh.getModels('low');
      assert.equal(catalog.models.find(m => m.provider === model.provider && m.id === model.id)?.defaultThinking, 'high');
      assert.equal(catalog.models.find(m => m.provider === profiles[1] && m.id === model.id)?.defaultThinking, 'medium');
      assert.deepEqual(catalog.models.find(m => m.provider === manual.id)?.levels, ['off']);
    } finally { await fresh.close(); }
  } finally {
    await app.close(); relay.closeAllConnections(); await new Promise<void>(resolve => relay.close(() => resolve())); tmp.cleanup();
  }
});

test('existing relay settings retain their configured credential reference', async () => {
  const tmp = temporary(), dir = tmp.dir('state');
  try {
    saveModelConfig(dir, { provider: 'original', model: 'legacy', api: 'openai-responses', baseUrl: 'https://example.invalid/v1', apiKeyFile: 'model-key' }, 'local-fixture');
    const config = loadConfig(dir), book = readBook(config), [original] = book.connections;
    assert.ok(original); assert.equal(connectionKey(config, book, original.id), 'local-fixture');
    assert.equal(original.manual[0]?.id, 'legacy');
    await saveConnection(config, { id: original.id, name: 'Renamed' });
    const reloaded = readBook(loadConfig(dir));
    assert.equal(reloaded.connections[0]?.name, 'Renamed'); assert.equal(reloaded.credentials.original?.apiKeyFile, 'model-key');
    await assert.rejects(saveConnection(config, { id: original.id, baseUrl: 'https://other.invalid' }), /新建连接/);
  } finally { tmp.cleanup(); }
});

test('desktop selection survives restart and applies only to subsequent turns and newly created workers', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), cwd = tmp.dir('project');
  const models = ['one','two'].map(id => ({ provider: 'fixture', id, name: id, levels: ['low','medium'], defaultThinking: 'medium' }));
  const factory = Object.assign(new ControlledFactory(), { getModels: async (currentThinking = 'medium') => ({
    models: models.map(m => ({ ...m, defaultThinking: currentThinking })),
  }) });
  const config = { ...loadConfig(dir), maxWorkers: 1 };
  let app = await startServer(config, factory);
  const one = { provider: 'fixture', id: 'one' }, two = { ...one, id: 'two' };
  try {
    const work = app.work;
    await work.selectDesktopModel(one, 'low');
    const running = work.delegate('active', 'first', cwd), queued = work.delegate('queued', 'second', cwd);
    await work.send(work.companionId, 'first turn');
    await until(() => factory.pending.has(work.companionId) && factory.pending.has(running.sessionId));
    assert.equal((await work.selectDesktopModel(two)).pending, true);
    await assert.rejects(work.selectDesktopModel(two, 'max'), /不支持/);
    const next = work.delegate('new', 'third', cwd);
    for (const task of [running, queued]) assert.deepEqual(work.getSession(task.sessionId).model, one);
    assert.deepEqual(work.getSession(next.sessionId).model, two);
    assert.equal(factory.opened.find(o => o.id === work.companionId)?.model?.id, one.id);
    factory.finish(work.companionId); factory.finish(running.sessionId);
    await until(() => factory.pending.has(queued.sessionId));
    assert.deepEqual(factory.opened.find(o => o.id === queued.sessionId)?.model, one);
    factory.finish(queued.sessionId); await until(() => factory.pending.has(next.sessionId)); factory.finish(next.sessionId);
    await app.close(); app = await startServer(config, factory);
    assert.deepEqual(app.work.getSession(work.companionId).model, two);
    assert.equal(app.work.getSession(work.companionId).thinking, 'low');
    await app.work.send(running.sessionId, 'continue');
    await until(() => factory.pending.has(running.sessionId));
    assert.deepEqual(factory.opened.findLast(o => o.id === running.sessionId)?.model, one);
    factory.finish(running.sessionId);
  } finally { await app.close(); tmp.cleanup(); }
});
