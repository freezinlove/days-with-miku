import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { loadConfig, saveModelConfig, type AppConfig } from '../src/config.js';
import { bookPath, connectionKey, readBook, saveConnection } from '../src/model-connections.js';
import { PiFactory } from '../src/harness/index.js';
import { registerConnections } from '../src/harness/models.js';
import { PiSessionFactory } from '../src/harness/pi.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import { answer } from './model-fixture.js';
import { ControlledFactory, temporary, until } from './helpers.js';
import { relayIds, seedPiCatalog } from './relay-catalog-fixture.mjs';
import type { DesktopModelRequest, DesktopModels, DesktopProviders, DiscoverResult, RelayApi, RelaySaveRequest } from '../src/protocol.js';
import { modelLimit } from '../src/model-limits.js';

async function listen(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address(); assert.ok(addr && typeof addr !== 'string');
  return { url: `http://127.0.0.1:${addr.port}`, close: () => new Promise<void>(resolve => {
    server.closeAllConnections(); server.close(() => resolve());
  }) };
}

function runtime(config: AppConfig) {
  return ModelRuntime.create({ authPath: join(config.dataDir, 'pi', 'auth.json'), modelsPath: join(config.dataDir, 'pi', 'models.json'),
    modelsStorePath: join(config.dataDir, 'pi', 'model-catalog.json'), allowModelNetwork: false, refreshOnCreate: false });
}

function oldBook(config: AppConfig, baseUrl = 'http://127.0.0.1:1/v1') {
  const relay = { api: 'openai-responses', baseUrl, discovered: ['fixture-auto', 'catalog-only', 'retired'],
    manual: [{ id: 'mapped', base: { provider: 'desk-base-b', id: 'fixture-conflict' }, maxTokens: 1000 }],
    retired: ['retired'], metadata: { retired: { contextWindow: 6000, maxTokens: 500 } } };
  writeFileSync(join(config.dataDir, 'old-key'), 'migration-key\n');
  const key = { apiKeyFile: 'old-key' };
  const book = { connections: [{ ...relay, id: 'explicit', name: 'Explicit', enabled: ['mapped'] },
    { ...relay, id: 'implicit', name: 'Implicit', tested: 'fixture-auto' }],
  credentials: { explicit: key, implicit: key, 'desk-base-a': key }, presets: { 'desk-base-a': {
    enabled: ['fixture-auto'], manual: [{ id: 'fixture-auto', contextWindow: 192000, reasoning: false }], tested: 'fixture-auto',
  } } };
  const saved = JSON.stringify(book);
  writeFileSync(bookPath(config.dataDir), saved);
  return saved;
}

test('context and output limits parse one decimal K/M representation', () => {
  for (const [input, value] of [[' 128K ', 128000], ['1.5m', 1500000], ['0.001K', 1], ['0012', 12], ['', undefined]] as const) {
    assert.equal(modelLimit(input), value);
  }
  for (const input of ['1.2345K', '0', '-1', '1.2', '1Gi', '1e3', '9007199254740992']) assert.throws(() => modelLimit(input));
});

test('old relay lists migrate in place, preserving credentials, capabilities, legacy mappings and retired models', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  seedPiCatalog(config.dataDir);
  try {
    oldBook(config);
    const book = readBook(config);
    assert.deepEqual(book.connections.map(c => c.models), [['mapped'], ['fixture-auto', 'catalog-only', 'mapped']]);
    assert.equal(book.connections[1]?.tested, 'fixture-auto');
    assert.equal(connectionKey(config, book, 'explicit'), 'migration-key');
    const saved = JSON.parse(readFileSync(bookPath(config.dataDir), 'utf8'));
    assert.deepEqual(saved.connections, book.connections);
    assert.doesNotMatch(JSON.stringify(saved), /"enabled"|"manual"|migration-key/);
    const models = await runtime(config);
    await registerConnections(models, config);
    assert.equal(models.getModel('explicit', 'mapped')?.reasoning, false);
    assert.equal(models.getModel('explicit', 'mapped')?.maxTokens, 1000);
    assert.equal(models.getModel('explicit', 'retired')?.contextWindow, 6000);
    assert.equal(models.getModel('explicit', 'catalog-only'), undefined);
    assert.ok(models.getModel('implicit', 'catalog-only'));
  } finally { tmp.cleanup(); }
});

test('preset catalog no longer filters by old enabled IDs and old overrides and key-only edits survive', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  seedPiCatalog(config.dataDir);
  oldBook(config);
  const app = await startServer(config, undefined, undefined, { autoWebAccess: false });
  const provider = 'desk-base-a';
  try {
    const read = async () => (await request<DesktopProviders>(config.dataDir, '/desktop-providers')).native.find(p => p.id === provider)!;
    const p = await read();
    assert.equal(p.hasKey, true);
    assert.equal(p.configured, true);
    assert.equal(p.tested, 'fixture-auto');
    assert.deepEqual(p.models.map(m => m.id).sort(), ['fixture-agree', 'fixture-auto', 'fixture-conflict']);
    assert.deepEqual(p.overrides, [{ id: 'fixture-auto', contextWindow: 192000, reasoning: false }]);
    assert.doesNotMatch(JSON.stringify(p), /migration-key|contextWindow.*maxTokens|enabled|manual/);
    const catalog = await request<DesktopModels>(config.dataDir, '/desktop-models');
    const listed = catalog.groups.find(g => g.provider === provider)!.models;
    assert.deepEqual(listed.filter(m => m.available).map(m => m.id).sort(), p.models.map(m => m.id).sort());
    assert.deepEqual(listed.find(m => m.id === 'fixture-auto')?.levels, ['off']);
    await request(config.dataDir, '/connections/preset', { provider, apiKey: 'preset-rotated-key' });
    assert.deepEqual((await read()).overrides, p.overrides);
    await request(config.dataDir, '/connections/preset', { provider, overrides: [{ id: 'fixture-agree', input: ['image'] }] });
    assert.deepEqual((await read()).overrides, [{ id: 'fixture-agree', input: ['image'] }]);
    const models = await runtime(config);
    await registerConnections(models, config);
    assert.deepEqual(models.getModel(provider, 'fixture-agree')?.input, ['image']);
    assert.equal(connectionKey(config, readBook(config), provider), 'preset-rotated-key');
  } finally { await app.close(); tmp.cleanup(); }
});

test('discovery returns only ids and writes nothing, even for an unmigrated connection book', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const relay = await listen((req, res) => {
    const second = req.url?.includes('after='), ids = second ? relayIds.slice(5) : relayIds.slice(0, 5);
    assert.equal(req.headers.authorization, 'Bearer migration-key');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: ids.map(id => ({ id, context_window: 200000 })), has_more: !second, last_id: ids.at(-1) }));
  });
  const saved = oldBook(config, relay.url + '/v1');
  const app = await startServer(config, undefined, undefined, { autoWebAccess: false });
  try {
    assert.deepEqual(await request<DiscoverResult>(config.dataDir, '/connections/discover', { id: 'explicit', api: 'openai-responses', baseUrl: relay.url }), { ids: relayIds });
    assert.equal(readFileSync(bookPath(config.dataDir), 'utf8'), saved);
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('relay capability fields resolve independently and every explicit model is usable with a key', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  seedPiCatalog(config.dataDir);
  let requests = 0, unavailable = false;
  const relay = await listen((req, res) => {
    assert.equal(req.url, '/v1/models');
    requests++;
    res.writeHead(unavailable ? 503 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ has_more: true, data: [
      { id: 'fixture-auto', context_window: 100000, max_output_tokens: 50000 },
      { id: 'vendor/fixture-auto', context_window: 110000, max_output_tokens: 30000 },
      { id: 'remote', context_length: 120000, top_provider: { max_completion_tokens: 16000 } },
      { id: 'tiny', context_window: 20000 }, { id: 'output-only', max_output_tokens: 12345 },
    ] }));
  });
  const app = await startServer(config, undefined, undefined, { autoWebAccess: false });
  const models = ['unknown', 'vendor/fixture-auto', 'fixture-auto', 'fixture-agree', 'fixture-conflict', 'fixture-other-api', 'remote', 'tiny', 'output-only'];
  const draft: RelaySaveRequest = { name: '', api: 'openai-responses', baseUrl: relay.url + '/v1/responses', apiKey: 'first-fixture-key', models,
    overrides: [{ id: 'fixture-auto', contextWindow: 90000, input: ['image'], reasoning: false }, { id: 'remote', maxTokens: 8000 }] };
  const save = (data: RelaySaveRequest) => request<{ id: string }>(config.dataDir, '/connections', data);
  try {
    await assert.rejects(save({ ...draft, models: [] }), /模型 ID/);
    const { id } = await save(draft);
    assert.equal(requests, 1);
    const providers = () => request<DesktopProviders>(config.dataDir, '/desktop-providers');
    assert.deepEqual((await providers()).relays, [{ id, name: new URL(relay.url).host, api: draft.api, baseUrl: relay.url + '/v1',
      hasKey: true, models, overrides: draft.overrides }]);
    const read = () => request<DesktopModels>(config.dataDir, '/desktop-models');
    const group = (await read()).groups.find(g => g.provider === id)!;
    assert.deepEqual(group.models.map(m => m.id), models);
    assert.ok(group.models.every(m => m.available));
    assert.doesNotMatch(JSON.stringify(group), /match|candidates|first-fixture-key/);
    const pi = await runtime(config);
    await registerConnections(pi, config);
    const caps = (model: string) => {
      const m = pi.getModel(id, model)!;
      return [m.contextWindow, m.maxTokens, m.input, m.reasoning];
    };
    assert.deepEqual(caps('unknown'), [272000, 32000, ['text', 'image'], false]);
    assert.deepEqual(caps('fixture-other-api'), caps('unknown'));
    assert.deepEqual(caps('vendor/fixture-auto'), [65536, 2048, ['text'], true]);
    assert.deepEqual(caps('fixture-auto'), [90000, 2048, ['image'], false]);
    assert.deepEqual(caps('fixture-conflict'), [65536, 2048, ['text'], true]);
    assert.deepEqual(caps('remote'), [120000, 8000, ['text', 'image'], false]);
    assert.deepEqual(caps('tiny'), [20000, 20000, ['text', 'image'], false]);
    assert.deepEqual(caps('output-only'), [272000, 12345, ['text', 'image'], false]);
    unavailable = true;
    assert.deepEqual(await save({ ...draft, id, apiKey: undefined, models: ['remote', 'unlisted'], overrides: [{ id: 'unlisted', reasoning: true }] }), { id });
    assert.equal(requests, 2);
    assert.deepEqual((await providers()).relays[0]?.overrides, [{ id: 'unlisted', reasoning: true }]);
    assert.deepEqual(readBook(config).connections[0]?.metadata?.remote, { contextWindow: 120000, maxTokens: 16000 });
    assert.deepEqual((await read()).groups.find(g => g.provider === id)?.models.map(m => m.id), ['remote', 'unlisted']);
    const keyFile = readBook(config).credentials[id]!.apiKeyFile!;
    unlinkSync(join(config.dataDir, keyFile));
    assert.ok((await read()).groups.find(g => g.provider === id)?.models.every(m => !m.available));
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('relay protocols and accounts stay isolated, and a pinned worker survives rotation and deletion', { timeout: 60000 }, async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const calls: { path: string; key: string; id: string }[] = [];
  let listingStatus = 200, callStatus = 200;
  const relay = await listen(async (req, res) => {
    const { pathname: path } = new URL(req.url!, 'http://localhost');
    const key = String(req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, ''));
    if (req.method === 'GET' && path === '/prefix/v1/models') {
      res.writeHead(listingStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'relay-alias' }] }));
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
  const baseUrl = relay.url + '/prefix/v1';
  const app = await startServer(config, new PiSessionFactory(config));
  const post = <T = unknown>(path: string, payload: object) => request<T>(config.dataDir, path, payload);
  try {
    const protocols: RelayApi[] = ['openai-completions', 'openai-responses', 'anthropic-messages'];
    const profiles: string[] = [];
    for (const [index, api] of protocols.entries()) {
      const key = 'fixture-only-' + index;
      const saved = await post<{ id: string }>('/connections', { name: 'Relay ' + index, api, baseUrl, apiKey: key, models: ['relay-alias'] });
      profiles.push(saved.id);
      await post('/desktop-model/test', { provider: saved.id, id: 'relay-alias' });
      assert.deepEqual(calls.at(-1), { path: '/prefix/v1/' + ['chat/completions', 'responses', 'messages'][index], key, id: 'relay-alias' });
    }
    const model = { provider: profiles[0]!, id: 'relay-alias' };
    const draft = { id: model.provider, api: protocols[0]!, baseUrl, models: [model.id], name: 'Relay 0' };
    assert.doesNotMatch(JSON.stringify(await request(config.dataDir, '/connections')), /fixture-only-/);
    await post('/desktop-model', { role: 'companion', ...model });
    await post('/desktop-model', { role: 'worker', ...model });
    const task = app.work.delegate('pinned', 'before deletion', tmp.dir('project'));
    await app.work.wait(task.sessionId);
    assert.equal(app.work.getRun(task.runId).result, 'ok', app.work.getRun(task.runId).error);
    listingStatus = 403;
    await assert.rejects(post('/connections/discover', draft), /403/);
    callStatus = 401;
    await assert.rejects(post('/desktop-model/test', model), error => {
      assert.match(String(error), /401|fixture rejected/); assert.doesNotMatch(String(error), /fixture-only-0/); return true;
    });
    callStatus = 200;
    const oldKeyFile = readBook(config).credentials[model.provider]!.apiKeyFile!;
    assert.deepEqual(await saveConnection(config, { ...draft, apiKey: 'fixture-rotated-0' }), { id: model.provider });
    assert.ok(!existsSync(join(config.dataDir, oldKeyFile)));
    assert.doesNotMatch(readFileSync(bookPath(config.dataDir), 'utf8'), /fixture-only-|fixture-rotated/);
    await post('/desktop-model/test', model);
    assert.equal(calls.at(-1)?.key, 'fixture-rotated-0');
    await post('/desktop-model/test', { ...model, provider: profiles[1] });
    assert.equal(calls.at(-1)?.key, 'fixture-only-1');
    await post('/connections/delete', { provider: model.provider });
    const catalog = await request<DesktopModels>(config.dataDir, '/desktop-models');
    assert.ok(!catalog.groups.some(g => g.provider === model.provider));
    assert.deepEqual(catalog.worker, { model, thinking: 'off' });
    const continued = await app.work.send(task.sessionId, 'continue after deletion');
    await app.work.wait(task.sessionId);
    assert.equal(app.work.getRun(continued.runId).result, 'ok', app.work.getRun(continued.runId).error);
    assert.ok(calls.slice(-2).some(call => call.key === 'fixture-rotated-0'));
    assert.deepEqual(app.work.getSession(task.sessionId).model, model);
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('legacy config connections retain their credential reference and require a new key at a different address', async () => {
  const tmp = temporary(), dir = tmp.dir('state');
  const relay = await listen((_req, res) => { res.writeHead(503); res.end(); });
  try {
    const original = { provider: 'original', model: 'legacy', api: 'openai-responses' as const, baseUrl: relay.url + '/v1', apiKeyFile: 'model-key' };
    saveModelConfig(dir, original, 'local-fixture');
    const config = loadConfig(dir), book = readBook(config);
    assert.equal(connectionKey(config, book, original.provider), 'local-fixture');
    assert.deepEqual(book.connections[0]?.models, ['legacy']);
    const save = { id: original.provider, name: 'Renamed', api: original.api, baseUrl: original.baseUrl, models: ['legacy'] };
    await saveConnection(config, save);
    const reloaded = readBook(loadConfig(dir));
    assert.equal(reloaded.connections[0]?.name, 'Renamed');
    assert.equal(reloaded.credentials.original?.apiKeyFile, 'model-key');
    await assert.rejects(saveConnection(config, { ...save, baseUrl: 'http://127.0.0.1:1' }), /目标地址的 API Key/);
  } finally { await relay.close(); tmp.cleanup(); }
});

test('desktop slots are independent, retain thinking, clamp with Pi, and pin new work at creation', { timeout: 35000 }, async () => {
  const tmp = temporary(), dir = tmp.dir('state'), cwd = tmp.dir('project');
  seedPiCatalog(dir);
  const config = { ...loadConfig(dir), maxWorkers: 1, model: { provider: 'desk-base-a', model: 'fixture-auto' } };
  const catalog = new PiFactory(config);
  const factory = Object.assign(new ControlledFactory(), { getModels: () => catalog.getModels() });
  let app = await startServer(config, factory);
  const one = { provider: 'desk-base-a', id: 'fixture-auto' }, two = { ...one, id: 'fixture-agree' };
  const plain = { provider: 'desk-base-b', id: 'fixture-conflict' };
  const select = (body: DesktopModelRequest) => request<{ pending: boolean }>(dir, '/desktop-model', body);
  const get = () => request<DesktopModels>(dir, '/desktop-models');
  try {
    const work = app.work;
    const events: string[] = [];
    work.subscribe(e => { if (e.type === 'session' && e.sessionId === work.companionId) events.push(e.type); });
    const initial = await get();
    // Slots report the level they will run with: her default is low, new work defaults to medium.
    assert.deepEqual(initial.companion, { model: one, thinking: 'low' });
    assert.deepEqual(initial.worker, { thinking: 'medium' });
    assert.deepEqual(await select({ role: 'companion', ...one }), { pending: false });
    assert.equal(events.length, 1);
    assert.deepEqual((await get()).companion, { model: one, thinking: 'low' });
    assert.deepEqual((await get()).worker, { thinking: 'medium' });
    assert.deepEqual(await select({ role: 'worker', ...two }), { pending: false });
    assert.deepEqual((await get()).worker, { model: two, thinking: 'medium' });
    const running = work.delegate('running', 'first', cwd), queued = work.delegate('queued', 'second', cwd);
    await work.send(work.companionId, 'first turn');
    await until(() => factory.pending.has(work.companionId) && factory.pending.has(running.sessionId));
    assert.deepEqual(await select({ role: 'companion', ...two, thinking: 'max' }), { pending: true });
    assert.deepEqual((await get()).companion, { model: two, thinking: 'high' });
    assert.deepEqual((await get()).worker, { model: two, thinking: 'medium' });
    await select({ role: 'companion', ...one });
    assert.deepEqual((await get()).companion, { model: one, thinking: 'high' });
    assert.deepEqual(await select({ role: 'worker', ...plain, thinking: 'xhigh' }), { pending: false });
    assert.deepEqual((await get()).worker, { model: plain, thinking: 'off' });
    await assert.rejects(select({ role: 'worker', provider: one.provider }), /完整/);
    await select({ role: 'worker', thinking: 'medium' });
    assert.deepEqual((await get()).worker, { thinking: 'medium' });
    const next = work.delegate('follows', 'third', cwd);
    for (const task of [running, queued]) assert.deepEqual(work.getSession(task.sessionId).model, two);
    assert.deepEqual(work.getSession(next.sessionId).model, one);
    assert.equal(work.getSession(next.sessionId).thinking, 'medium');
    await select({ role: 'companion', ...two });
    assert.deepEqual(work.getSession(next.sessionId).model, one);
    assert.equal(factory.opened.find(o => o.id === work.companionId)?.model?.id, one.id);
    factory.finish(work.companionId); factory.finish(running.sessionId);
    await until(() => factory.pending.has(queued.sessionId));
    assert.deepEqual(factory.opened.find(o => o.id === queued.sessionId)?.model, two);
    factory.finish(queued.sessionId);
    await until(() => factory.pending.has(next.sessionId)); factory.finish(next.sessionId);
    await app.close(); app = await startServer(config, factory);
    assert.deepEqual((await get()).companion, { model: two, thinking: 'high' });
    assert.deepEqual((await get()).worker, { thinking: 'medium' });
    await app.work.send(running.sessionId, 'continue');
    await until(() => factory.pending.has(running.sessionId));
    assert.deepEqual(factory.opened.findLast(o => o.id === running.sessionId)?.model, two);
    factory.finish(running.sessionId);
  } finally { await app.close(); await catalog.close(); tmp.cleanup(); }
});
