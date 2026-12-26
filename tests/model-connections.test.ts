import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type RequestListener } from 'node:http';
import { existsSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { loadConfig, redactError, type AppConfig } from '../src/config.js';
import { desktopProviders, savePresetKey, bookPath, connectionKey, discoverDraft, readBook, recordModelTest, saveConnection } from '../src/model-connections.js';
import { ConnectionChecks } from '../src/connection-checks.js';
import { loginFailure } from '../src/connection-errors.js';
import { PiFactory, type ExecutionFactory } from '../src/harness/index.js';
import { configureModel, registerConnections, restoreSelections } from '../src/harness/models.js';
import legacy from '../shared/pi-legacy-models.json' with { type: 'json' };
import { PiSessionFactory } from '../src/harness/pi.js';
import { startServer } from '../src/server.js';
import { request } from '../src/client.js';
import { answer } from './model-fixture.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';
import { relayIds, seedPiCatalog } from './relay-catalog-fixture.mjs';
import type { ActivityYear, ConnectionRemoval, DesktopModelRequest, DesktopModels, DesktopProviders, DiscoverResult, LoginState, ModelCheck, NetworkCheck, RelayApi, RelaySaveRequest } from '../src/protocol.js';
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

test('v0.1.0 model references resolve only on demand without changing current routes', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const models = await runtime(config);
  try {
    const selections = Object.keys(legacy).map(key => {
      const slash = key.indexOf('/');
      return { provider: key.slice(0, slash), id: key.slice(slash + 1) };
    });
    const before = models.getModels();
    const example = { provider: 'openrouter', id: 'anthropic/claude-sonnet-4.5:batch' };
    assert.ok(!models.getModel(example.provider, example.id));
    restoreSelections(models, [example, example]);
    assert.equal(models.getModels().length, before.length + 1);
    restoreSelections(models, selections);
    for (const { provider, id } of selections) {
      const model = models.getModel(provider, id);
      assert.ok(model, provider + '/' + id);
      assert.ok(before.some(m => m.provider === provider && m.api === model.api && m.baseUrl === model.baseUrl));
    }
    for (const m of before) assert.deepEqual(models.getModel(m.provider, m.id), m);
  } finally { await models.dispose(); tmp.cleanup(); }
});

test('Azure model overrides keep the native cloud transport even for legacy IDs', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const models = await runtime(config);
  try {
    const id = 'gpt-4', native = models.getProvider('azure')!;
    await registerConnections(models, config, { connections: [], credentials: {}, presets: {
      azure: { models: [id], overrides: [{ id, contextWindow: 8192, maxTokens: 2048 }] },
    } });
    assert.equal(models.getModel('azure', id)?.maxTokens, 2048);
    assert.equal(models.getModel('azure', id)?.baseUrl, '');
    assert.equal(models.getProvider('azure')?.stream, native.stream);
  } finally { await models.dispose(); tmp.cleanup(); }
});

test('retired direct models keep the configured URL and their original capabilities', async t => {
  const tmp = temporary(), dir = tmp.dir('state');
  writeFileSync(join(dir, 'fixture-key'), 'test-only');
  writeFileSync(bookPath(dir), JSON.stringify({ connections: [], credentials: { google: { apiKeyFile: 'fixture-key' } } }));
  const baseUrl = 'https://fixture.invalid/gateway', hosts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    hosts.push(new URL(new Request(input, init).url).hostname);
    return Response.json({ error: { message: 'invalid_api_key' } }, { status: 401 });
  });
  try {
    for (const [original, id, api] of [
      ['google', 'gemini-3.1-flash-lite-preview', 'google-generative-ai'],
      ['openai', 'o3-mini', 'openai-responses'], ['anthropic', 'claude-sonnet-4-5', 'anthropic-messages'],
    ] as const) for (const provider of [original, 'custom-' + original]) {
      const model = { provider, model: id, api, baseUrl, apiKeyFile: 'fixture-key' };
      const config = { ...loadConfig(dir), model };
      const factory = new PiFactory(config);
      try {
        assert.deepEqual(await factory.modelEndpoint({ provider, id }), { baseUrl, api });
        const preset = legacy[(original + '/' + id) as keyof typeof legacy];
        const models = await runtime(config);
        try {
          configureModel(models, model);
          await registerConnections(models, config);
          const registered = models.getModel(provider, id)!;
          for (const field of ['contextWindow', 'maxTokens', 'reasoning', 'input'] as const)
            assert.deepEqual(registered[field], preset[field], provider + '/' + field);
        } finally { await models.dispose(); }
        await assert.rejects(factory.testModel({ provider, id }), /401|invalid_api_key/);
        assert.deepEqual(hosts.splice(0), ['fixture.invalid']);
      } finally { await factory.close(); }
    }
  } finally { tmp.cleanup(); }
});

test('inherited v0.1.0 slots survive unrelated overrides and remain testable from provider settings', async t => {
  const tmp = temporary(), dir = tmp.dir('state'), config = loadConfig(dir);
  const provider = 'google', ids = ['gemini-3.1-flash-lite-preview', 'gemini-2.5-computer-use-preview-10-2025'];
  const slots = ids.map(id => ({ provider, id }));
  const factory = new PiFactory(config);
  await savePresetKey(config, factory, { provider, apiKey: 'test-only' });
  let app = await startServer(config, factory);
  try {
    const old = await desktopProviders(config, factory, slots);
    await app.work.selectDesktopModel({ role: 'companion', ...slots[0] }, old);
    await app.work.selectDesktopModel({ role: 'worker', ...slots[1] }, old);
    const other = old.native.find(p => p.id === provider)!.models.find(m => !ids.includes(m.id))!.id;
    await request(dir, '/connections/preset', { provider, overrides: [{ id: other, maxTokens: 1024 }] });
    await app.close();
    app = await startServer(config);
    const service = (await request<DesktopProviders>(dir, '/desktop-providers')).native.find(p => p.id === provider)!;
    const desktop = await request<DesktopModels>(dir, '/desktop-models');
    const listed = desktop.groups.find(p => p.provider === provider)!.models;
    assert.deepEqual([desktop.companion.model, desktop.worker.model], slots);
    const local = globalThis.fetch, sent: string[] = [];
    t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(new Request(input, init).url);
      if (url.hostname === '127.0.0.1') return local(input, init);
      sent.push(url.pathname);
      return Response.json({ error: { message: 'invalid_api_key' } }, { status: 401 });
    });
    for (const id of ids) {
      assert.equal(service.models.filter(m => m.id === id).length, 1);
      assert.ok(listed.find(m => m.id === id)?.available);
      await assert.rejects(request(dir, '/desktop-model/test', { provider, id }), /401/);
      await assert.rejects(request(dir, '/connections/preset', { provider, testModel: id }), /401/);
      assert.equal(sent.splice(0).filter(path => path.includes(id)).length, 2);
    }
    assert.equal(readBook(config).presets?.[provider]?.models, undefined);
  } finally { await app.close(); tmp.cleanup(); }
});

test('saved presets and slot-only IDs survive a catalog change without rewriting the connection book', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const path = bookPath(config.dataDir);
  const google = { provider: 'google', id: 'gemini-3.1-flash-lite-preview' };
  const router = { provider: 'openrouter', id: 'anthropic/claude-sonnet-4.5:batch' };
  const contents = JSON.stringify({ connections: [], credentials: {
    google: { apiKeyFile: 'fixture-key' }, openrouter: { apiKeyFile: 'fixture-key' },
  }, presets: { google: { models: [google.id], overrides: [{ id: google.id, maxTokens: 2222 }] } } });
  writeFileSync(path, contents);
  writeFileSync(join(config.dataDir, 'fixture-key'), 'fake-only');
  const factory = new PiFactory(config);
  try {
    const names = async (slots: typeof google[]) => (await factory.getModels(undefined, slots)).models.map(m => m.provider + '/' + m.id);
    const initial = await names([]);
    assert.ok(initial.includes('google/' + google.id));
    assert.ok(!initial.includes('openrouter/' + router.id));
    assert.ok((await names([router])).includes('openrouter/' + router.id));
    assert.equal((await factory.modelEndpoint(router))?.baseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(readFileSync(path, 'utf8'), contents);
  } finally { await factory.close(); tmp.cleanup(); }
});

test('context and output limits parse one decimal K/M representation', () => {
  for (const [input, value] of [[' 128K ', 128000], ['1.5m', 1500000], ['0.001K', 1], ['0012', 12], ['', undefined]] as const) {
    assert.equal(modelLimit(input), value);
  }
  for (const input of ['1.2345K', '0', '-1', '1.2', '1Gi', '1e3', '9007199254740992']) assert.throws(() => modelLimit(input));
});

test('account login passes a persistent installation UUID, hides callback notices and rejects Anthropic OAuth', async t => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const messages: string[] = [], ids: string[] = [];
  const links: LoginState['link'][] = [];
  const ui = {signal:new AbortController().signal, ask:async ()=>'browser',
    notify(line:string, link?:LoginState['link']) { messages.push(line); links.push(link); }};
  t.mock.method(ModelRuntime.prototype, 'login', async (...args:Parameters<ModelRuntime['login']>) => {
    ids.push(args[3]?.getDeviceId?.() ?? '');
    args[2].notify({type:'progress',message:'Listening for OAuth callback on http://127.0.0.1:5000'});
    args[2].notify({type:'auth_url',url:'https://example.com/login'});
    args[2].notify({type:'device_code',verificationUri:'https://example.com/login',userCode:'DEMO'});
  });
  try {
    for (let i=0;i<2;i++) {
      const factory = new PiFactory(config);
      try {
        const methods = (await factory.getLoginProviders()).find(p=>p.id==='anthropic')!.methods;
        assert.deepEqual(methods,['api_key']);
        assert.deepEqual((await desktopProviders(config,factory)).native.find(p=>p.id==='anthropic')!.methods,methods);
        await assert.rejects(factory.login('anthropic','oauth',ui),/API Key/);
        await factory.login('openai','oauth',ui);
      } finally { await factory.close(); }
    }
    assert.match(ids[0]!,/^[a-f0-9-]{36}$/);
    assert.deepEqual(ids,[ids[0],ids[0]]);
    assert.equal(messages.length,4);
    assert.deepEqual(links.slice(0,2), [{url:'https://example.com/login'}, {url:'https://example.com/login',code:'DEMO'}]);
    assert.ok(messages.every(m=>m.includes('https://example.com/login') && !m.includes('127.0.0.1')));
  } finally { tmp.cleanup(); }
});

// Use Pi's configurable Radius OAuth flow. The issuer check pins even the
// refresh request to loopback, including in a separate Pi session process.
async function localLogin() {
  const tmp = temporary(), dir = tmp.dir('state'), pi = tmp.dir('state/pi'), config = loadConfig(dir);
  const selection = { provider: 'fixture-login', id: 'fixture' }, paths: string[] = [];
  const response = { refresh: 401, model: '', hold: false };
  let release: (() => void) | undefined;
  const gateway = await listen(async (req, res) => {
    paths.push(req.url!);
    if (req.url === '/v1/oauth/token') {
      if (!response.refresh) return req.socket.destroy();
      let body = '';
      for await (const chunk of req) body += chunk;
      const token = new URLSearchParams(body).get('refresh_token');
      res.writeHead(response.refresh, { 'content-type': 'application/json' });
      res.end(JSON.stringify(response.refresh === 200
        ? { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 3600 }
        : { error: 'fixture_denial', error_description: 'fixture-access ' + token + ' fixture-account me@example.com access_token=another-secret' }));
    } else {
      const message = response.model;
      if (response.hold) {
        response.hold = false;
        await new Promise<void>(resolve => { release = resolve; });
      }
      if (!message) return answer(res, 'ok');
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message } }));
    }
  });
  writeFileSync(join(pi, 'settings.json'), JSON.stringify({ retry: { enabled: false }, cacheWarming: 'off', defaultProjectTrust: 'never' }));
  writeFileSync(join(pi, 'models.json'), JSON.stringify({ providers: { [selection.provider]: {
    name: 'Local Account', oauth: 'radius', baseUrl: gateway.url, api: 'openai-completions', models: [{ id: selection.id }],
  } } }));
  const replace = (refresh: string) => writeFileSync(join(pi, 'auth.json'), JSON.stringify({ [selection.provider]: {
    type: 'oauth', gateway: gateway.url, access: 'fixture-access', accountId: 'fixture-account', refresh, expires: 0,
  } }));
  replace('fixture-refresh');
  const factory = new PiFactory(config);
  const preset = async () => (await factory.getModelPresets()).find(p => p.id === selection.provider)!;
  return { tmp, config, factory, preset, selection, response, paths, replace,
    held: () => !!release,
    release() { release?.(); release = undefined; },
    async close() {
      release?.();
      await factory.close(); await gateway.close(); tmp.cleanup();
    },
  };
}

test('OAuth checks distinguish network, service and credential failures and follow the shared login', async t => {
  const f = await localLogin();
  const { selection, config, factory, response, paths, preset } = f;
  const checks = new ConnectionChecks(config, factory);
  const check = async () => {
    const result = await checks.model(selection);
    assert.equal(result.ok, false);
    assert.doesNotMatch(JSON.stringify(result), /fixture-access|fixture-refresh|externally-replaced-refresh|fixture-account|example\.com|another-secret/);
    return result;
  };
  try {
    const before = await preset();
    assert.equal(before.sharedAuth, 'oauth');
    assert.equal(before.authenticated, true);
    assert.deepEqual(paths, []);
    for (const status of [503, 429, 0, 401]) {
      response.refresh = status;
      const result = await check();
      assert.deepEqual(paths.splice(0), ['/v1/oauth/token']);
      if (status) assert.match(result.detail!, /fixture_denial/);
      assert.equal(result.message, status === 401 ? 'Local Account 登录已失效，请重新登录。'
        : status ? '登录服务暂时异常，请稍后重试。' : '连不上登录服务，暂时无法续期登录。请检查网络后重试。');
      assert.deepEqual(await preset(), status === 401 ? { ...before, loginExpired: true } : before);
      assert.deepEqual(paths, []);
    }
    t.mock.method(ModelRuntime.prototype, 'login', async () => {});
    await factory.login(selection.provider, 'oauth', { signal: new AbortController().signal, ask: async () => undefined, notify() {} });
    assert.deepEqual(await preset(), before);
    await check();
    assert.equal((await preset()).loginExpired, true);
    f.replace('externally-replaced-refresh');
    assert.deepEqual(await preset(), before);
    await check();
    assert.equal((await preset()).loginExpired, true);
    response.refresh = 200;
    assert.equal((await checks.model(selection)).ok, true);
    assert.deepEqual(await preset(), before);
    response.model = 'permission denied';
    assert.equal((await check()).message, '服务商拒绝了认证，请检查 API Key 或登录状态。');
    assert.deepEqual(await preset(), before);
    response.model = 'Your access token has been invalidated. Please log in again.';
    // A draft Key can override a stored OAuth credential for this request only.
    await assert.rejects(factory.testModel(selection, { book: readBook(config), apiKey: 'fixture-draft' }), /401/);
    assert.deepEqual(await preset(), before);
    assert.equal((await check()).message, 'Local Account 登录已失效，请重新登录。');
    assert.equal((await preset()).loginExpired, true);
    response.model = '';
    await factory.testModel(selection, { book: readBook(config), apiKey: 'fixture-draft' });
    assert.equal((await preset()).loginExpired, true);
    assert.equal((await checks.model(selection)).ok, true);
    assert.deepEqual(await preset(), before);
    response.model = 'Your access token has been invalidated. Please log in again.';
    await check();
    assert.equal((await preset()).loginExpired, true);
    await factory.logout(selection.provider);
    assert.equal((await preset()).loginExpired, undefined);
    response.model = 'invalid_api_key';
    await savePresetKey(config, factory, { provider: selection.provider, apiKey: 'fixture-key' });
    assert.equal((await check()).message, 'API Key 无效或已过期，请检查密钥。');
    assert.equal((await preset()).loginExpired, undefined);
  } finally { await f.close(); }
});

test('Pi refresh diagnostics accept provider status formats and keep ambiguous failures unclassified', () => {
  const provider = { id: 'openai-codex', name: 'OpenAI Codex' };
  const refresh = (reason: string) => loginFailure('OAuth refresh failed for openai-codex: ' + reason, provider);
  for (const detail of ['failed (401): {\n', 'failed (HTTP 403)', 'failed with status 400', 'invalid_grant', 'refresh_token_reused'])
    assert.equal(refresh(detail)?.message, 'Codex 登录已失效，请重新登录。');
  for (const detail of ['fetch failed', 'getaddrinfo ENOTFOUND', 'ECONNRESET', 'The operation was aborted due to timeout'])
    assert.equal(refresh(detail)?.message, '连不上登录服务，暂时无法续期登录。请检查网络后重试。');
  for (const detail of ['failed (403): {"error":{"code":"unsupported_country_region_territory"}}', 'failed (403): <!DOCTYPE html><title>Just a moment...</title>'])
    assert.equal(refresh(detail)?.message, '连不上登录服务，暂时无法续期登录。请检查网络后重试。');
  assert.equal(refresh('HTTP 504 timeout')?.message, '登录服务暂时异常，请稍后重试。');
  assert.equal(refresh('unexpected response'), undefined);
  assert.equal(loginFailure('401 unauthorized', provider), undefined);
  assert.equal(loginFailure('401 token_expired', provider)?.message, 'Codex 登录已失效，请重新登录。');
});

test('OAuth diagnostic bodies redact tokens, IDs and email without hiding the rejection code', () => {
  const tmp = temporary();
  try {
    const raw = 'OAuth refresh failed for openai-codex: OpenAI Codex token refresh failed (401): ' + JSON.stringify({
      error: { code: 'invalid_grant', email: 'private@example.com', account_id: 'private-account', userId: 'private-user',
        access_token: 'private-access', refreshToken: 'private-refresh', id_token: 'private-id', message: 'Bearer private-bearer' },
    }, null, 2);
    const detail = redactError(Error(raw), loadConfig(tmp.dir('state')));
    assert.match(detail, /invalid_grant/);
    assert.doesNotMatch(detail, /private|example\.com/);
  } finally { tmp.cleanup(); }
});

test('main and worker failures reach desktop settings before the failed run is visible', async () => {
  const f = await localLogin(), clock = workClock();
  const { config, factory, selection } = f;
  const app = await startServer(config, factory, clock.now);
  const desktop = async () => (await request<DesktopProviders>(config.dataDir, '/desktop-providers')).native.find(p => p.id === selection.provider)!;
  try {
    await request(config.dataDir, '/desktop-model', { role: 'companion', ...selection });
    assert.equal((await desktop()).loginExpired, undefined);
    for (const [status, message] of [
      [0, '连不上登录服务，暂时无法续期登录。请检查网络后重试。'],
      [503, '登录服务暂时异常，请稍后重试。'],
      [401, 'Local Account 登录已失效，请重新登录。'],
    ] as const) {
      f.response.refresh = status;
      const main = app.work.submit(app.work.companionId, '主对话');
      clock.tick(app.work);
      await until(() => app.work.getRun(main.id).status === 'failed', 15000);
      assert.equal(app.work.getRun(main.id).error, message);
      assert.equal((await desktop()).loginExpired, status === 401 ? true : undefined);
      await app.work.wait(app.work.companionId);
    }
    f.replace('worker-refresh');
    assert.equal((await desktop()).loginExpired, undefined);
    const task = app.work.delegate('工作', '检查', f.tmp.dir('project'));
    await until(() => app.work.getRun(task.runId).status === 'failed', 15000);
    assert.equal(app.work.getRun(task.runId).error, 'Local Account 登录已失效，请重新登录。');
    assert.equal((await desktop()).loginExpired, true);
    assert.ok(f.paths.length >= 2 && f.paths.every(path => path === '/v1/oauth/token'));
  } finally { await app.close(); await f.close(); }
});

test('a successful chat restores the same OAuth login across processes, ignoring late results', async () => {
  const f = await localLogin(), { response, selection, factory, preset } = f;
  const open = (id: string) => factory.open({ id, cwd:f.tmp.dir(id), model:selection, onEvent() {} });
  const invalid = 'Your access token has been invalidated. Please log in again.';
  try {
    response.refresh = 200;
    const chat = await open('first');
    await chat.run('登录');
    response.model = invalid;
    await assert.rejects(chat.run('已失效'), /登录已失效/);
    assert.equal((await preset()).loginExpired, true);
    await chat.run('/reload');
    assert.equal((await preset()).loginExpired, true);
    response.model = '';
    await chat.run('重试');
    assert.equal((await preset()).loginExpired, undefined);

    const other = await open('second');
    response.hold = true;
    const lateSuccess = other.run('较早的成功请求');
    await until(f.held, 15000);
    response.model = invalid;
    await assert.rejects(chat.run('再次失效'), /登录已失效/);
    f.release();
    await lateSuccess;
    assert.equal((await preset()).loginExpired, true);
    response.hold = true;
    const lateFailure = assert.rejects(chat.run('较早的失败请求'), /登录已失效/);
    await until(f.held, 15000);
    response.model = '';
    await other.run('另一个会话重试成功');
    assert.equal((await preset()).loginExpired, undefined);
    f.release();
    await lateFailure;
    assert.equal((await preset()).loginExpired, undefined);
    assert.equal(f.paths.filter(path => path === '/v1/oauth/token').length, 1);
  } finally { await f.close(); }
});

test('cloud routes keep keys and identifiers local to each draft, survive restart and reject unsafe changes', async t => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  let factory = new PiFactory(config);
  const account = 'a'.repeat(32), second = 'b'.repeat(32);
  const routes = [
    {provider:'azure', cloud:{resource:'demo-office'}, host:'demo-office.openai.azure.com', prefix:'/openai/v1/'},
    {provider:'cloudflare-ai-gateway', cloud:{account,gateway:'my-test'}, host:'gateway.ai.cloudflare.com', prefix:'/v1/'+account+'/my-test/'},
    {provider:'cloudflare-workers-ai', cloud:{account:second}, host:'api.cloudflare.com', prefix:'/client/v4/accounts/'+second+'/'},
  ];
  let last: Request | undefined;
  t.mock.method(globalThis,'fetch',async (url:Parameters<typeof fetch>[0], init?: RequestInit) => {
    last=new Request(url,init);
    return Response.json({error:{message:'invalid_api_key'}},{status:401});
  });
  try {
    const presets = await factory.getModelPresets();
    for (const {provider,cloud} of routes) {
      const id = presets.find(p=>p.id===provider)!.models[0]!.id;
      const data = {provider,models:[id],cloud};
      await assert.rejects(savePresetKey(config,factory,data),/API Key/);
      await savePresetKey(config,factory,{...data,apiKey:'fixture-'+provider});
    }
    await factory.close();
    factory=new PiFactory(config);
    const snapshot=readFileSync(bookPath(config.dataDir),'utf8');
    assert.doesNotMatch(snapshot,/fixture-/);
    const providers=await desktopProviders(config,factory);
    for (const {provider,cloud,host,prefix} of routes) {
      const p=providers.native.find(p=>p.id===provider)!;
      assert.deepEqual(p.cloud,cloud);
      const id=p.models[0]!.id;
      assert.ok((await factory.getModels()).models.some(m=>m.provider===provider && m.id===id));
      await assert.rejects(factory.testModel({provider,id}),/401|invalid_api_key/);
      assert.equal(new URL(last!.url).hostname,host);
      assert.ok(new URL(last!.url).pathname.startsWith(prefix));
      assert.ok([...last!.headers.values()].some(v=>v.includes('fixture-'+provider)));
      const change=provider==='azure'?{resource:'new-site'}:{...cloud,account:'c'.repeat(32)};
      await assert.rejects(savePresetKey(config,factory,{provider,cloud:change,models:[id]}),/重新填写/);
      await assert.rejects(savePresetKey(config,factory,{provider,cloud:change,apiKey:'fixture-replace',models:[id],testModel:id}),/401/);
      assert.ok(last!.url.includes(provider==='azure'?'new-site':'c'.repeat(32)));
      assert.ok([...last!.headers.values()].some(v=>v.includes('fixture-replace')));
      assert.equal(readFileSync(bookPath(config.dataDir),'utf8'),snapshot);
    }
    await assert.rejects(savePresetKey(config,factory,{provider:'azure',cloud:{resource:'example.com/'},apiKey:'new'}),/资源名称/);
    await assert.rejects(savePresetKey(config,factory,{provider:'cloudflare-ai-gateway',cloud:{account,gateway:'../x'},apiKey:'new'}),/网关/);
    await assert.rejects(savePresetKey(config,factory,{provider:'deepseek',apiKey:'',models:['example']}),/API Key/);
  } finally {await factory.close();tmp.cleanup();}
});

test('Google native and mixed catalogs reach the Google adapter during checked save', async t => {
  const tmp=temporary(), config=loadConfig(tmp.dir('state')), factory=new PiFactory(config);
  const urls: string[]=[];
  t.mock.method(globalThis,'fetch',async (url:Parameters<typeof fetch>[0], init?:RequestInit)=>{
    urls.push(new Request(url,init).url);
    const data={candidates:[{content:{role:'model',parts:[{text:'ok'}]},finishReason:'STOP',index:0}],usageMetadata:{promptTokenCount:1,candidatesTokenCount:1,totalTokenCount:2}};
    return new Response('data: '+JSON.stringify(data)+'\n\n',{headers:{'content-type':'text/event-stream'}});
  });
  try {
    const presets=await factory.getModelPresets();
    for (const provider of ['google','google-vertex','opencode','opencode-go']) {
      const id=presets.find(p=>p.id===provider)!.models.find(m=>m.id.startsWith('gemini-'))!.id;
      await savePresetKey(config,factory,{provider,apiKey:'google-test-fixture',models:[id],testModel:id});
      assert.equal(readBook(config).presets?.[provider]?.tested,id);
    }
    assert.equal(urls.length,4);
    assert.ok(urls.every(url=>url.includes(':streamGenerateContent')));
  } finally {await factory.close();tmp.cleanup();}
});

test('network errors distinguish DNS, refused sockets, TLS and missing addresses', async t => {
  const tmp = temporary();
  const config = loadConfig(tmp.dir('state')), provider = 'diagnostic-fixture', id = 'test';
  const factory: ExecutionFactory = new ControlledFactory();
  const checks = new ConnectionChecks(config, factory);
  const selection = { provider, id };
  try {
    const unavailable = await checks.network(selection);
    assert.equal(unavailable.state, 'unavailable');
    factory.modelEndpoint = async () => ({ api: 'openai-completions', baseUrl: 'http://127.0.0.1:1/v1' });
    let cause = '';
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket fixture'), { code: cause }) });
    });
    for (const [code, text] of [['ENOTFOUND', /无法解析/], ['ECONNREFUSED', /连接被拒绝/], ['ERR_SSL_WRONG_VERSION_NUMBER', /安全连接/]] as const) {
      cause = code;
      const result = await checks.network(selection);
      assert.equal(result.state, 'unreachable');
      assert.match('message' in result ? result.message : '', text);
    }
    assert.equal(fetch.mock.callCount(), 3);
  } finally { tmp.cleanup(); }
});

test('presets expose the full catalog and preserve capability overrides across key rotation', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  seedPiCatalog(config.dataDir);
  const app = await startServer(config);
  const provider = 'desk-base-a';
  try {
    await request(config.dataDir, '/connections/preset', { provider, apiKey: 'preset-fixture-key',
      overrides: [{ id: 'fixture-auto', contextWindow: 192000, reasoning: false }] });
    recordModelTest(config, provider, 'fixture-auto');
    const read = async () => (await request<DesktopProviders>(config.dataDir, '/desktop-providers')).native.find(p => p.id === provider)!;
    const p = await read();
    assert.equal(p.hasKey, true);
    assert.equal(p.configured, true);
    assert.equal(p.tested, 'fixture-auto');
    assert.deepEqual(p.models.map(m => m.id).sort(), ['fixture-agree', 'fixture-auto', 'fixture-conflict']);
    assert.deepEqual(p.overrides, [{ id: 'fixture-auto', contextWindow: 192000, reasoning: false }]);
    assert.doesNotMatch(JSON.stringify(p), /preset-fixture-key|contextWindow.*maxTokens/);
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

test('native Qwen discovery enables only the selected new ID across tests, tool loops, workers and restart', { timeout: 60000 }, async () => {
  const tmp = temporary(), dir = tmp.dir('state'), pi = tmp.dir('state/pi'), config = loadConfig(dir);
  const clock = workClock();
  const provider = 'qwen-token-plan-individual-cn', id = 'new-qwen-fixture', known = 'old-qwen-fixture';
  const seen: { api: string; key: string; id?: string }[] = [];
  let simulateTools = false, responseIndex = 0, directoryStatus = 200;
  const relay = await listen(async (req, res) => {
    const key = String(req.headers.authorization).replace(/^Bearer /, '');
    const url = new URL(req.url!, 'http://localhost');
    if (req.method === 'GET') {
      seen.push({ api: url.pathname, key });
      if (directoryStatus !== 200) { res.writeHead(directoryStatus).end(); return; }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(url.search ? { data: [{ id, context_window: 65536, max_output_tokens: 4096 },
        { id: 'fixture-image', output_modalities: ['image'] }] } : { data: [{ id: known }], next: '?page=2' }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(part);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    seen.push({ api: url.pathname, key, id: payload.model });
    if (simulateTools && responseIndex++ === 0) answer(res, { name: 'ls', args: {} }, 119, undefined, 35);
    else answer(res, 'fixture response', simulateTools ? 79 : 10);
  });
  writeFileSync(join(pi, 'models.json'), JSON.stringify({ providers: { [provider]: { baseUrl: relay.url + '/v1',
    api: 'openai-completions', models: [{ id: known, input: ['text'], reasoning: false, contextWindow: 65536, maxTokens: 4096 }] } } }));
  writeFileSync(join(pi, 'settings.json'), JSON.stringify({ cacheWarming: 'off', defaultProjectTrust: 'never' }));
  const factory = new PiFactory(config);
  let app = await startServer(config, factory, clock.now);
  const post = <T = unknown>(path: string, body: object) => request<T>(dir, path, body);
  const getUsage = async () => Object.values((await request<ActivityYear>(dir, '/activity?year=' + new Date().getFullYear())).days)
    .reduce((sum, row) => sum + (row.tokens ?? 0), 0);
  const key = 'isolated-fixture-qwen-key', selection = { provider, id };
  try {
    const presets = new Map((await factory.getModelPresets()).map(p => [p.id, p.directory]));
    for (const name of ['qwen-token-plan', 'qwen-token-plan-individual', 'qwen-token-plan-cn']) {
      const domain = name.endsWith('-cn') ? 'qianwenaiapi.com' : 'qwencloudapi.com';
      assert.deepEqual(presets.get(name), { api: 'openai-completions', enumerable: true,
        baseUrl: 'https://token-plan.maas.' + domain + '/compatible-mode/v1' });
    }
    assert.equal(presets.get('openai')?.api, 'openai-responses');
    assert.equal(presets.get('anthropic')?.api, 'anthropic-messages');
    for (const name of ['deepseek', 'moonshotai-cn', 'moonshotai']) assert.equal(presets.get(name)?.enumerable, true, name);
    assert.equal(presets.get('minimax-cn')?.enumerable, false);
    await post('/connections/preset', { provider, apiKey: key });
    directoryStatus = 401;
    await assert.rejects(post('/connections/discover', { provider }), /401/);
    directoryStatus = 404;
    assert.match((await post<DiscoverResult>('/connections/discover', { provider })).unavailable!, /404/);
    directoryStatus = 200;
    const catalog = await post<DiscoverResult>('/connections/discover', { provider });
    assert.deepEqual(catalog.ids, [known, id, 'fixture-image']);
    assert.ok(catalog.models?.find(m => m.id === 'fixture-image')?.incompatible);
    assert.equal(await getUsage(), 0);
    assert.ok(seen.every(call => call.key === key && call.api === '/v1/models'));
    await post('/connections/test-and-save', { provider, models: [id], catalog: catalog.models, testModel: id });
    assert.deepEqual(seen.at(-1), { api: '/v1/chat/completions', key, id });
    assert.equal(await getUsage(), 11);
    const groups = await request<DesktopModels>(dir, '/desktop-models');
    assert.deepEqual(groups.groups.find(g => g.provider === provider)?.models.map(m => m.id), [id]);
    await assert.rejects(post('/desktop-model/test', { provider, id: known }), /已移除/);
    await post('/desktop-model', { role: 'companion', ...selection });
    await post('/desktop-model', { role: 'worker', ...selection });
    simulateTools = true;
    const turn = await app.work.send(app.work.companionId, '模拟主对话');
    clock.tick(app.work);
    await until(() => !['queued', 'running'].includes(app.work.getRun(turn.runId!).status), 12000)
      .catch(error => { throw Error('主对话状态 ' + app.work.getRun(turn.runId!).status + '，已收到 ' + seen.filter(call => call.id).length +
        ' 次模型请求，待确认 ' + JSON.stringify(app.work.snapshot().interactions?.map(x => x.request.title)), { cause: error }); });
    await app.work.wait(app.work.companionId);
    assert.equal(app.work.getRun(turn.runId!).status, 'returned');
    assert.equal(responseIndex, 2, '每次工具请求后再调用模型');
    assert.equal(await getUsage(), 211);
    simulateTools = false;
    const review = await factory.open({ id: 'usage-review-fixture', cwd: tmp.dir('review'), model: selection, memoryReview: true, onEvent() {} });
    try { assert.equal((await review.run('模拟后台回顾')).text, 'fixture response'); }
    finally { await review.dispose(); }
    assert.equal(await getUsage(), 222);
    const task = app.work.delegate('模拟新工作', '请给出验收回执', tmp.dir('project'));
    await until(() => app.work.taskResult(task.id).run?.status === 'returned', 12000);
    await app.work.wait(app.work.companionId);
    assert.deepEqual(app.work.getSession(task.sessionId).model, selection);
    assert.ok(await getUsage() >= 233);
    const before = await getUsage();
    await app.close();
    app = await startServer(config, new PiFactory(config), clock.now);
    assert.equal(await getUsage(), before);
    const restarted = await request<DesktopModels>(dir, '/desktop-models');
    assert.deepEqual(restarted.companion.model, selection);
    assert.deepEqual(restarted.groups.find(g => g.provider === provider)?.models.map(m => m.id), [id]);
    await post('/connections/preset', { provider, models: [known] });
    const resumed = await app.work.send(task.sessionId, '继续原模型');
    await until(() => !['queued', 'running'].includes(app.work.getRun(resumed.runId!).status), 12000);
    assert.equal(app.work.getRun(resumed.runId!).status, 'returned');
    assert.ok(seen.filter(call => call.id).every(call => call.key === key && call.id === id && call.api === '/v1/chat/completions'));
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('a late login cancellation never aborts another client signing into the same provider', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  class LoginFactory extends ControlledFactory {
    login: ExecutionFactory['login'] = async (_provider, _method, {signal}) => {
      await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once:true}));
    };
  }
  const app = await startServer(config, new LoginFactory());
  const login = () => request<LoginState>(config.dataDir, '/auth/login', {provider:'fixture',method:'oauth'});
  const cancel = (flowId?: string) => request<LoginState>(config.dataDir, '/auth/cancel', {flowId});
  try {
    const first = await login();
    assert.ok(first.flowId);
    await cancel(first.flowId);
    const second = await login();
    assert.notEqual(second.flowId,first.flowId);
    await cancel(first.flowId);
    const current = await request<LoginState>(config.dataDir, '/auth');
    assert.equal(current.flowId,second.flowId);
    assert.equal(current.status,'running');
    await cancel(second.flowId);
  } finally { await app.close(); tmp.cleanup(); }
});

test('saved providers probe local HTTP headers separately from one redacted model request', { timeout: 45000 }, async () => {
  const tmp = temporary(), dir = tmp.dir('state'), config = loadConfig(dir);
  seedPiCatalog(dir);
  const key = 'fixture-diagnostics-private', provider = 'desk-base-other', id = 'fixture-other-api';
  let status = 200, delay = 0, release: (() => void) | undefined, modelRequests = 0, failed = false, redirected = false;
  const paths: string[] = [];
  const relay = await listen(async (req, res) => {
    if (req.method === 'HEAD') {
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers['x-api-key'], undefined);
      assert.equal(req.headers.cookie, undefined);
      paths.push(req.url!);
      if (delay) await new Promise(resolve => setTimeout(resolve, delay).unref());
      res.writeHead(status, status === 302 ? { Location: '/redirect-target' } : {});
      res.end();
      return;
    }
    if (req.method === 'GET') return void res.end('{"data":[]}');
    assert.equal(req.headers.authorization, 'Bearer ' + key);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    assert.ok([id, 'second-model'].includes(payload.model));
    assert.ok(JSON.stringify(payload.messages).includes('Hi'));
    assert.equal(payload.messages.length, 1);
    modelRequests++;
    if (redirected) {
      res.writeHead(307, { Location: '/redirect-target' });
      return void res.end();
    }
    if (failed) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return void res.end(JSON.stringify({ error: { message: 'invalid_api_key ' + key } }));
    }
    await new Promise<void>(resolve => { release = resolve; });
    answer(res, 'ok');
  });
  const path = join(dir, 'pi', 'models.json'), catalog = JSON.parse(readFileSync(path, 'utf8'));
  catalog.providers[provider].baseUrl = relay.url + '/v1';
  catalog.providers[provider].models.push({ ...catalog.providers[provider].models[0], id: 'second-model' });
  writeFileSync(path, JSON.stringify(catalog));
  const app = await startServer(config, new PiSessionFactory(config));
  try {
    await request(dir, '/connections/preset', { provider, apiKey: key });
    await request(dir, '/desktop-model', { role: 'companion', provider, id });
    const before = await request<DesktopModels>(dir, '/desktop-models');
    const check = (p = provider) => request<NetworkCheck>(dir, '/connections/check', { provider: p });
    const model = (modelId: string) => request<ModelCheck>(dir, '/desktop-model/test', { provider, id: modelId, detailed: true });
    for (status of [200, 302, 401, 403, 404, 429, 500]) {
      const result = await check();
      assert.equal(result.state, 'reachable');
      assert.equal(result.httpStatus, status);
      assert.ok('ms' in result && result.ms >= 0);
    }
    assert.ok(paths.every(url => url === '/v1/chat/completions'));
    assert.equal(modelRequests, 0);
    const { id: relayId } = await request<{ id: string }>(dir, '/connections', { api: 'openai-responses',
      baseUrl: relay.url, models: ['fixture'], apiKey: key });
    delay = 1600; status = 200;
    assert.equal((await check(relayId)).state, 'slow');
    assert.equal(paths.at(-1), '/v1/responses');
    delay = 10000;
    const timed = await check(relayId);
    assert.equal(timed.state, 'unreachable');
    assert.match('message' in timed ? timed.message : '', /超时/);
    const first = model('second-model');
    await until(() => !!release);
    const duplicate = model('second-model');
    await assert.rejects(model(id), /正在检测/);
    release!();
    assert.deepEqual(await first, await duplicate);
    assert.equal(modelRequests, 1);
    assert.equal((await first).id, 'second-model');
    assert.equal((await first).ok, true);
    failed = true;
    const result = await model(id);
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.httpStatus, 401);
    assert.match(!result.ok ? result.message : '', /API Key 无效/);
    assert.doesNotMatch(JSON.stringify(result), new RegExp(key));
    const stored = async () => (await request<DesktopProviders>(dir, '/desktop-providers')).native.find(p => p.id === provider)!;
    const next = await stored();
    assert.equal(next.network?.httpStatus, 500);
    assert.equal(next.tested, 'second-model');
    assert.equal(next.modelCheck?.id, id);
    redirected = true;
    assert.equal((await model(id)).ok, false);
    assert.equal(modelRequests, 3, 'the model request cannot forward credentials on redirect');
    const after = await request<DesktopModels>(dir, '/desktop-models');
    assert.deepEqual([after.companion, after.worker], [before.companion, before.worker]);
    await request(dir, '/connections/preset', { provider, apiKey: 'fixture-new-key' });
    const updated = await stored();
    assert.equal(updated.tested, undefined);
    assert.equal(updated.network, undefined);
    assert.equal(updated.modelCheck, undefined);
  } finally { release?.(); await app.close(); await relay.close(); tmp.cleanup(); }
});

test('removing Qwen presets clears only app-owned keys and hides inherited credentials across restart', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), config = loadConfig(dir);
  const provider = 'qwen-token-plan', env = 'QWEN_TOKEN_PLAN_API_KEY', oldEnv = process.env[env];
  const factory = new PiSessionFactory(config);
  let app: Awaited<ReturnType<typeof startServer>> | undefined;
  try {
    process.env[env] = 'fixture-external-token';
    seedPiCatalog(dir);
    const authPath = join(dir, 'pi', 'auth.json');
    writeFileSync(authPath, JSON.stringify({
      'qwen-token-plan-cn': { type: 'api_key', key: 'fixture-shared-china' },
      'desk-base-a': { type: 'api_key', key: 'fixture-unrelated' },
    }));
    app = await startServer(config, factory);
    const post = (route: string, body: object) => request(dir, route, body);
    const list = async () => (await request<DesktopProviders>(dir, '/desktop-providers')).native;
    const preset = (await list()).find(p => p.id === provider)!;
    const china = (await list()).find(p => p.id === 'qwen-token-plan-cn')!;
    assert.ok(china);
    await post('/connections/preset', { provider, apiKey: 'fixture-qwen-token' });
    await post('/connections/preset', { provider: china.id, apiKey: 'fixture-china-token' });
    const keyFile = join(dir, readBook(config).credentials[provider]!.apiKeyFile!);
    const model = { provider, id: preset.models[0]!.id };
    await post('/desktop-model', { role: 'companion', ...model });
    const plan = await request<ConnectionRemoval>(dir, '/connections/removal', { provider });
    assert.deepEqual(plan.slots, ['companion', 'worker']);
    assert.equal(plan.follows, true);
    assert.equal(plan.sharedAuth, undefined);
    assert.ok(existsSync(keyFile), 'preview alone does not change saved configuration');
    await post('/connections/delete', { provider });
    assert.ok(!existsSync(keyFile));
    assert.equal(process.env[env], 'fixture-external-token');
    assert.equal(connectionKey(config, readBook(config), china.id), 'fixture-china-token');
    await app.close();
    app = await startServer(config, new PiSessionFactory(config));
    const removed = (await list()).find(p => p.id === provider)!;
    assert.equal(removed.configured, false);
    assert.equal(removed.removed, true);
    assert.equal(removed.external, 'environment');
    const slots = await request<DesktopModels>(dir, '/desktop-models');
    assert.deepEqual(slots.companion.model, model);
    assert.ok(!slots.groups.some(g => g.provider === provider));
    await post('/connections/preset', { provider, overrides: [] });
    assert.equal((await list()).find(p => p.id === provider)?.configured, true);
    const shared = await request<ConnectionRemoval>(dir, '/connections/removal', { provider: china.id });
    assert.equal(shared.sharedAuth, 'api_key');
    await post('/connections/delete', { provider: china.id, sharedAuth: shared.sharedAuth });
    const auth = JSON.parse(readFileSync(authPath, 'utf8'));
    assert.equal(auth[china.id], undefined);
    assert.equal(auth['desk-base-a'].key, 'fixture-unrelated');
  } finally {
    if (oldEnv === undefined) delete process.env[env]; else process.env[env] = oldEnv;
    await app?.close();
    tmp.cleanup();
  }
});

test('removal protects the active model and a queued turn on the newly chosen provider', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), clock = workClock(), id = 'chat';
  const factory: ControlledFactory & ExecutionFactory = new ControlledFactory();
  const providers = ['first', 'next'];
  factory.getModelPresets = async () => providers.map(provider => ({ id: provider, name: provider, methods: ['api_key'],
    authenticated: true, models: [{ id, name: id, contextWindow: 8192, maxTokens: 1024 }] }));
  factory.getModels = async () => ({ models: providers.map(provider => ({ provider, id, name: id })) });
  const app = await startServer(loadConfig(dir), factory, clock.now);
  const select = (provider: string) => request(dir, '/desktop-model', { role: 'companion', provider, id });
  const { work } = app, session = work.companionId;
  try {
    await select('first');
    await work.send(session, 'first'); clock.tick(work);
    await until(() => factory.pending.has(session));
    await select('next');
    const queued = await work.send(session, 'next');
    assert.equal(queued.delivery, 'queued');
    for (const provider of providers) {
      assert.equal((await request<ConnectionRemoval>(dir, '/connections/removal', { provider })).active, 1);
      await assert.rejects(request(dir, '/connections/delete', { provider }), /运行中或排队中/);
    }
    factory.finish(session); clock.tick(work);
    await until(() => factory.pending.has(session));
    assert.equal(factory.opened.at(-1)?.model?.provider, 'next');
    assert.equal(work.connectionUsage('first').active, 0);
    factory.finish(session);
    await work.wait(session);
    assert.equal(work.getRun(queued.runId!).status, 'returned');
  } finally { await app.close(); tmp.cleanup(); }
});

test('an explicit account preference never falls through to an ambient or shared key after logout', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), id = 'openrouter';
  const path = join(tmp.dir('state/pi'),'auth.json');
  const old = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = 'fixture-env';
  const models = await runtime(config);
  try {
    const model = models.getModels(id)[0]!;
    assert.equal((await models.getAuth(model))?.auth.apiKey, 'fixture-env');
    await registerConnections(models, config, {connections:[],credentials:{},presets:{
      [id]:{preferAccount:true,models:[model.id],overrides:[{id:model.id,maxTokens:512}]},
    }});
    assert.equal(models.getModel(id,model.id)?.maxTokens,512);
    assert.equal(await models.getAuth(model),undefined);
    assert.equal((await models.getAvailable()).some(m=>m.provider===id),false);
    writeFileSync(path,JSON.stringify({[id]:{type:'oauth',access:'fixture-account',refresh:'',expires:Number.MAX_SAFE_INTEGER}}));
    assert.equal((await models.getAuth(model))?.auth.apiKey,'fixture-account');
    await models.logout(id);
    assert.equal(await models.getAuth(model),undefined);
    writeFileSync(path,JSON.stringify({[id]:{type:'api_key',key:'fixture-shared'}}));
    assert.equal(await models.getAuth(model),undefined);
    assert.ok(models.getProvider(id)?.auth.oauth);
  } finally {
    if (old === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = old;
    await models.dispose(); tmp.cleanup();
  }
});

test('dual authentication tests the chosen mode before saving and keeps the previous key', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), provider = 'openrouter';
  const factory: ExecutionFactory = new ControlledFactory();
  let signedIn = false;
  factory.getModelPresets = async () => [{ id: provider, name: provider, methods: ['api_key','oauth'],
    authenticated: signedIn, sharedAuth: signedIn ? 'oauth' : undefined,
    models: [{id:'chat',name:'chat',contextWindow:8192,maxTokens:1024}] }];
  const saved = async () => (await desktopProviders(config, factory)).native[0]!;
  const account = { provider, authMethod: 'oauth' as const, testModel: 'chat' };
  try {
    await savePresetKey(config, factory, { provider, models:['chat'], apiKey:'fixture-key' });
    await assert.rejects(savePresetKey(config, factory, account), /登录/);
    signedIn = true;
    factory.testModel = async () => { throw Error('HTTP 401'); };
    await assert.rejects(savePresetKey(config, factory, account));
    assert.ok(!(await saved()).preferAccount);
    const modes: boolean[] = [];
    factory.testModel = async (_, candidate) => {
      const models = await runtime(config);
      try {
        await registerConnections(models, config, candidate!.book);
        modes.push(models.getProviderAuthStatus(provider).source === 'runtime');
      } finally { await models.dispose(); }
    };
    await savePresetKey(config, factory, account);
    assert.equal((await saved()).preferAccount, true);
    assert.equal(connectionKey(config, readBook(config), provider), 'fixture-key');
    await savePresetKey(config, factory, { ...account, authMethod:'api_key' });
    assert.deepEqual(modes, [false, true]);
    assert.ok(!(await saved()).preferAccount);
    assert.deepEqual((await saved()).selected, ['chat']);
  } finally { tmp.cleanup(); }
});

test('chat wizard adds a model without replacing the saved list, worker choice or capability overrides', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), config = loadConfig(dir);
  const provider = 'fixture', ids = ['chat', 'work', 'extra'];
  const factory: ExecutionFactory = new ControlledFactory();
  factory.getModelPresets = async () => [{ id: provider, name: provider, methods: ['api_key'], authenticated: true,
    models: ids.map(id => ({ id, name: id, contextWindow: 8192, maxTokens: 1024 })) }];
  factory.getModels = async () => ({ models: ids.map(id => ({ provider, id, name: id })) });
  let rejected = false;
  factory.testModel = async () => { if (rejected) throw Error('HTTP 401'); };
  let app = await startServer(config, factory);
  const wizard = (id: string) => request(dir, '/connections/test-and-save', { provider, models: [id], appendModels: true, testModel: id });
  const read = async () => (await request<DesktopProviders>(dir, '/desktop-providers')).native[0]!;
  try {
    await wizard('chat');
    assert.equal((await read()).selected, undefined, 'a legacy full catalog remains implicit');
    const overrides = [{ id: 'work', contextWindow: 4096 }];
    await request(dir, '/connections/preset', { provider, models: ['chat', 'work'], overrides });
    await request(dir, '/desktop-model', { role: 'worker', provider, id: 'work' });
    await wizard('chat');
    assert.deepEqual((await read()).selected, ['chat', 'work']);
    await wizard('extra');
    assert.deepEqual((await read()).selected, ids);
    assert.deepEqual((await read()).overrides, overrides);
    assert.deepEqual((await request<DesktopModels>(dir, '/desktop-models')).worker.model, { provider, id: 'work' });
    assert.equal((await read()).tested, 'extra');
    rejected = true;
    await assert.rejects(request(dir, '/desktop-model/test', { provider, id: 'extra' }), /401/);
    await app.close();
    app = await startServer(config, factory);
    assert.equal((await read()).tested, undefined);
    assert.deepEqual((await read()).selected, ids);
  } finally { await app.close(); tmp.cleanup(); }
});

test('official deletion waits for pinned work and requires consent before shared OAuth logout', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), config = { ...loadConfig(dir), maxWorkers: 1 };
  const provider = 'fixture-oauth', id = 'model', selection = { provider, id };
  class OAuthFactory extends ControlledFactory {
    loggedIn = true;
    getModelPresets: ExecutionFactory['getModelPresets'] = async () => [{ id: provider, name: 'Mock OAuth', methods: ['oauth'],
      authenticated: this.loggedIn, sharedAuth: this.loggedIn ? 'oauth' : undefined,
      models: [{ id, name: id, contextWindow: 65536, maxTokens: 1024 }] }];
    getModels: ExecutionFactory['getModels'] = async () => ({ models: this.loggedIn ? [{ ...selection, name: id }] : [] });
    logout: ExecutionFactory['logout'] = async p => { assert.equal(p, provider); this.loggedIn = false; };
  }
  const factory = new OAuthFactory(), app = await startServer(config, factory);
  try {
    await request(dir, '/desktop-model', { role: 'worker', ...selection });
    const running = app.work.delegate('Running', 'first', tmp.dir('project'));
    const queued = app.work.delegate('Queued', 'second', tmp.dir('project'));
    await until(() => factory.pending.has(running.sessionId));
    const preview = () => request<ConnectionRemoval>(dir, '/connections/removal', { provider });
    assert.equal((await preview()).active, 2);
    const remove = (sharedAuth?: string) => request(dir, '/connections/delete', { provider, sharedAuth });
    await assert.rejects(remove('oauth'), /运行中或排队中/);
    factory.finish(running.sessionId);
    await until(() => factory.pending.has(queued.sessionId));
    factory.finish(queued.sessionId);
    await app.work.wait(queued.sessionId);
    assert.equal((await preview()).history, 2);
    await assert.rejects(remove(), /共享认证/);
    assert.equal(factory.loggedIn, true);
    await remove('oauth');
    assert.equal(factory.loggedIn, false);
    assert.deepEqual(app.work.getSession(queued.sessionId).model, selection);
    await assert.rejects(app.work.send(queued.sessionId, 'continue'), /重新选择/);
  } finally { await app.close(); tmp.cleanup(); }
});

test('a rejected preset key never replaces the saved key, settings or the live Pi catalog', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  seedPiCatalog(config.dataDir);
  const calls: string[] = [];
  let rejectKey: (() => void) | undefined;
  const relay = await listen((req, res) => {
    req.resume();
    const token = req.headers.authorization ?? '';
    calls.push(token);
    if (token === 'Bearer fixture-rejected') {
      rejectKey = () => {
        res.writeHead(401, { 'Content-Type':'application/json' });
        res.end('{"error":{"message":"fixture-rejected"}}');
      };
      return;
    }
    answer(res, 'ok');
  });
  const path = join(config.dataDir, 'pi', 'models.json');
  const catalog = JSON.parse(readFileSync(path, 'utf8'));
  const provider = 'desk-base-other', id = 'fixture-other-api';
  catalog.providers[provider].baseUrl = relay.url + '/v1';
  writeFileSync(path, JSON.stringify(catalog));
  const app = await startServer(config, new PiFactory(config));
  const post = (route: string, body: object) => request(config.dataDir, route, body);
  try {
    const preset = { provider, testModel:id, apiKey:'fixture-working' };
    await assert.rejects(post('/connections/test-and-save', {provider,apiKey:preset.apiKey}), /testModel/);
    await post('/connections/test-and-save', preset);
    await post('/desktop-model', { role:'worker', provider, id });
    const before = readFileSync(bookPath(config.dataDir), 'utf8');
    assert.equal(readBook(config).presets?.[provider]?.tested, id);
    const rejected = assert.rejects(post('/connections/test-and-save', { ...preset, apiKey:'fixture-rejected', overrides:[{id,reasoning:false}] }), error => {
      assert.doesNotMatch(String(error), /fixture-rejected/);
      assert.match(String(error), /401|redacted/); return true;
    });
    await until(() => !!rejectKey);
    try {
      // Reopening the dialog can read the old configuration while the previous test is still pending.
      const live = await request<DesktopModels>(config.dataDir, '/desktop-models', undefined, 3000);
      assert.deepEqual(live.worker.model, {provider,id});
      assert.equal(readFileSync(bookPath(config.dataDir), 'utf8'), before);
    } finally { rejectKey!(); await rejected; }
    assert.equal(readFileSync(bookPath(config.dataDir), 'utf8'), before);
    assert.equal(connectionKey(config,readBook(config),provider),preset.apiKey);
    assert.deepEqual((await request<DesktopModels>(config.dataDir,'/desktop-models')).worker.model, {provider,id});
    await post('/desktop-model/test', {provider,id});
    assert.deepEqual(calls,['Bearer fixture-working','Bearer fixture-rejected','Bearer fixture-working']);
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('discovery with a saved connection returns only IDs and does not write the book', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const relay = await listen((req, res) => {
    const second = req.url?.includes('after='), ids = second ? relayIds.slice(5) : relayIds.slice(0, 5);
    assert.equal(req.headers.authorization, 'Bearer discovery-fixture-key');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: ids.map(id => ({ id, context_window: 200000 })), has_more: !second, last_id: ids.at(-1) }));
  });
  const app = await startServer(config);
  try {
    const { id } = await saveConnection(config, { name: 'Discovery', api: 'openai-responses', baseUrl: relay.url,
      apiKey: 'discovery-fixture-key', models: ['fixture-auto'] });
    const saved = readFileSync(bookPath(config.dataDir), 'utf8');
    const draft = { id, api: 'openai-responses', baseUrl: relay.url };
    assert.deepEqual(await request<DiscoverResult>(config.dataDir, '/connections/discover', draft), { ids: relayIds });
    assert.deepEqual(await request<DiscoverResult>(config.dataDir, '/connections/discover', { ...draft, includeMetadata: true }),
      { ids: relayIds, models: relayIds.map(id => ({ id, contextWindow: 200000 })) });
    assert.equal(readFileSync(bookPath(config.dataDir), 'utf8'), saved);
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('directory pagination normalizes dates, IDs and limits without persisting or following invalid links', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), apiKey = 'fixture-directory-secret';
  let calls = 0, mode = 'pages';
  const relay = await listen((req, res) => {
    calls++;
    assert.equal(req.headers['x-api-key'], apiKey);
    assert.equal(req.headers.authorization, undefined);
    const url = new URL(req.url!, 'http://localhost');
    assert.equal(url.pathname, '/prefix/v1/models');
    if (mode === 'html') return void res.end(`<html>not JSON ${apiKey}</html>`);
    if (mode === 'redirect') return void res.writeHead(302, { location: '/other' }).end();
    if (mode === 'limited') return void res.writeHead(429).end(apiKey);
    if (mode === 'invalid') return void res.end(JSON.stringify({ data: [null] }));
    if (mode === 'loop') return void res.end(JSON.stringify({ data: [], next: req.url }));
    if (mode === 'cross') return void res.end(JSON.stringify({ data: [], next: 'https://invalid.example/models' }));
    if (mode === 'cursor') return void res.end(JSON.stringify({ data: [], has_more: true }));
    if (mode === 'echo') return void res.end(JSON.stringify({ data: [{ id: apiKey }] }));
    if (mode === 'error') return void res.end(JSON.stringify({ error: { message: apiKey }, data: [] }));
    if (!url.search) return void res.end(JSON.stringify({ data: [{ id: ' first ', created: '1700000000' }], next_page: '2' }));
    if (url.search === '?page=2') return void res.end(JSON.stringify({ data: [{ id: 'first' }], has_more: true, last_id: 'first' }));
    assert.equal(url.search, '?after_id=first');
    res.end(JSON.stringify({ data: [{ id: 'new', created_at: '2025-01-01T00:00:00Z', display_name: 'Test chat',
      max_input_tokens: 16384, max_tokens: 32768 }] }));
  });
  const read = () => discoverDraft(config, { api: 'anthropic-messages', baseUrl: relay.url + '/prefix/v1/messages/', apiKey, includeMetadata: true });
  try {
    const result = await read();
    assert.deepEqual(result.ids, ['first', 'new']);
    assert.deepEqual(result.models?.map(model => model.created), [1700000000000, Date.UTC(2025, 0, 1)]);
    assert.equal(result.models?.[1]?.name, 'Test chat');
    assert.equal(result.models?.[1]?.maxTokens, 16384);
    assert.equal(calls, 3);
    for (const [kind, pattern] of Object.entries({ html: /JSON/, invalid: /有效的模型目录/, redirect: /重定向/, limited: /429.*频率/,
      loop: /下一页/, cross: /下一页/, cursor: /游标/, echo: /有效的模型目录/, error: /有效的模型目录/ })) {
      mode = kind;
      const before: number = calls;
      await assert.rejects(read(), error => {
        assert.doesNotMatch(String(error), new RegExp(apiKey));
        assert.match(String(error), pattern);
        return true;
      });
      assert.equal(calls, before + 1, kind);
    }
    assert.equal(existsSync(bookPath(config.dataDir)), false);
  } finally { await relay.close(); tmp.cleanup(); }
});

test('checked saves reject empty streams and keep diagnostics bounded and free of credentials', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), apiKey = 'fixture-private-candidate';
  const relay = await listen((req, res) => {
    req.resume();
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }).end('data: [DONE]\n\n');
  });
  const draft: RelaySaveRequest = { api: 'openai-completions', baseUrl: relay.url, apiKey, models: ['candidate'], testModel: 'candidate', catalog: [] };
  try {
    await assert.rejects(saveConnection(config, draft, new PiSessionFactory(config)), /输出|响应|模型测试失败|stream/i);
    const factory: ExecutionFactory = new ControlledFactory();
    factory.testModel = async () => {
      throw Object.assign(Error(`${apiKey} https://invalid.example/secret?query=private Authorization: Basic hidden\naccess_token=token-value\n${'x'.repeat(3000)}`), { httpStatus: 403 });
    };
    await assert.rejects(saveConnection(config, draft, factory), error => {
      assert.match(String(error), /403.*权限/);
      assert.doesNotMatch(String(error), /fixture-private|invalid.example|Basic|hidden|token-value/);
      assert.ok(String(error).length < 1600);
      return true;
    });
    assert.equal(existsSync(bookPath(config.dataDir)), false);
  } finally { await relay.close(); tmp.cleanup(); }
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
      { id: 'fixture-agree', context_window: 128000, max_output_tokens: 4096, input_modalities: ['text', 'image'], reasoning: false },
      { id: 'vendor/fixture-auto', context_window: 110000, max_output_tokens: 30000 },
      { id: 'remote', context_length: 120000, top_provider: { max_completion_tokens: 16000 } },
      { id: 'tiny', context_window: 20000, input_modalities: ['text'], reasoning: true }, { id: 'output-only', max_output_tokens: 12345 },
    ] }));
  });
  const app = await startServer(config);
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
    assert.deepEqual(caps('fixture-agree'), [128000, 4096, ['text', 'image'], false]);
    assert.deepEqual(group.models.find(m => m.id === 'fixture-agree')?.levels, ['off']);
    assert.deepEqual(caps('vendor/fixture-auto'), [110000, 30000, ['text'], true]);
    assert.deepEqual(caps('fixture-auto'), [90000, 50000, ['image'], false]);
    assert.deepEqual(caps('fixture-conflict'), [65536, 2048, ['text'], true]);
    assert.deepEqual(caps('remote'), [120000, 8000, ['text', 'image'], false]);
    assert.deepEqual(caps('tiny'), [20000, 20000, ['text'], true]);
    assert.deepEqual(caps('output-only'), [272000, 12345, ['text', 'image'], false]);
    unavailable = true;
    assert.deepEqual(await save({ ...draft, id, apiKey: undefined, models: ['remote', 'unlisted'], overrides: [{ id: 'unlisted', reasoning: true }] }), { id });
    assert.equal(requests, 2);
    await save({ ...draft, id, apiKey: undefined, models: ['remote', 'unlisted'], overrides: [{ id: 'unlisted', reasoning: true }], catalog: [] });
    assert.equal(requests, 2, 'an explicitly fetched empty directory is not requested again');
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
  let app = await startServer(config, new PiSessionFactory(config));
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
    await app.work.wait(app.work.companionId);
    assert.equal(app.work.getRun(task.runId).result, 'ok', app.work.getRun(task.runId).error);
    listingStatus = 403;
    await assert.rejects(post('/connections/discover', draft), /403/);
    callStatus = 401;
    const beforeTest = readFileSync(bookPath(config.dataDir), 'utf8');
    await assert.rejects(post('/connections/test-and-save', { ...draft, testModel:model.id, apiKey:'rejected-rotation' }), error => {
      assert.match(String(error), /401|fixture rejected/);
      assert.doesNotMatch(String(error), /rejected-rotation/); return true;
    });
    assert.equal(calls.at(-1)?.key, 'rejected-rotation');
    assert.equal(readFileSync(bookPath(config.dataDir), 'utf8'), beforeTest);
    assert.equal(connectionKey(config,readBook(config),model.provider), 'fixture-only-0');
    await assert.rejects(post('/desktop-model/test', model), error => {
      assert.match(String(error), /401|fixture rejected/); assert.doesNotMatch(String(error), /fixture-only-0/); return true;
    });
    callStatus = 200;
    const oldKeyFile = readBook(config).credentials[model.provider]!.apiKeyFile!;
    assert.deepEqual(await post('/connections/test-and-save', { ...draft, apiKey: 'fixture-rotated-0', testModel:model.id }), { id: model.provider });
    assert.equal(calls.at(-1)?.key, 'fixture-rotated-0');
    assert.ok(!existsSync(join(config.dataDir, oldKeyFile)));
    assert.doesNotMatch(readFileSync(bookPath(config.dataDir), 'utf8'), /fixture-only-|fixture-rotated/);
    await post('/desktop-model/test', model);
    assert.equal(calls.at(-1)?.key, 'fixture-rotated-0');
    await post('/desktop-model/test', { ...model, provider: profiles[1] });
    assert.equal(calls.at(-1)?.key, 'fixture-only-1');
    await post('/connections/delete', { provider: model.provider });
    await app.close();
    app = await startServer(config, new PiSessionFactory(config));
    const catalog = await request<DesktopModels>(config.dataDir, '/desktop-models');
    assert.ok(!catalog.groups.some(g => g.provider === model.provider));
    assert.deepEqual(catalog.worker, { model, thinking: 'off' });
    const before = calls.length;
    const continued = await app.work.send(task.sessionId, 'continue after deletion');
    await app.work.wait(task.sessionId);
    await app.work.wait(app.work.companionId);
    assert.equal(app.work.getRun(continued.runId).result, 'ok', app.work.getRun(continued.runId).error);
    assert.deepEqual(calls.slice(before).map(call => call.key), ['fixture-rotated-0'], 'no new notification to the deleted companion service');
    assert.equal(app.work.snapshot().tasks.find(t => t.id === task.id)?.noticePending, true);
    assert.deepEqual(app.work.getSession(task.sessionId).model, model);
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('retiring a working model blocks new work and schedules while chat and already queued workers keep their routes', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), cwd = tmp.dir('project');
  const config = { ...loadConfig(dir), maxWorkers: 1 };
  const calls: string[] = [];
  let release: (() => void) | undefined, offset = 0;
  const relay = await listen(async (req, res) => {
    if (req.method === 'GET') return void res.end('{"data":[]}');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { model } = JSON.parse(Buffer.concat(chunks).toString());
    calls.push(model);
    if (calls.length === 1) await new Promise<void>(resolve => { release = resolve; });
    answer(res, 'ok');
  });
  const app = await startServer(config, new PiSessionFactory(config), () => Date.now() + offset);
  const { work } = app;
  try {
    const draft = { name: 'Local', baseUrl: relay.url + '/v1', api: 'openai-completions' };
    const { id: provider } = await request<{ id: string }>(dir, '/connections', { ...draft, apiKey: 'fixture', models: ['chat', 'work'] });
    await request(dir, '/desktop-model', { role: 'companion', provider, id: 'chat' });
    await request(dir, '/desktop-model', { role: 'worker', provider, id: 'work' });
    const running = work.delegate('busy', 'running', cwd);
    await until(() => !!release);
    const queued = work.delegate('waiting', 'queued', cwd);
    assert.equal(work.getRun(queued.runId).status, 'queued');
    work.saveSchedule({ title: 'scheduled', goal: 'later', cwd, when: 'every 1h' });
    await request(dir, '/connections', { ...draft, id: provider, models: ['chat'] });
    const project = join(work.getSession(work.companionId).cwd, 'projects', 'blocked');
    assert.throws(() => work.delegate('blocked', 'must not run', project), /工作.*重新选择/);
    assert.equal(existsSync(project), false);
    await assert.rejects(request(dir, '/desktop-model/test', { provider, id: 'work' }), /重新选择/);
    offset += 3600000;
    work.backgroundTick();
    const [job] = work.listSchedules();
    assert.equal(job?.enabled, false);
    assert.match(job!.lastError!, /工作.*重新选择/);
    assert.equal(work.listTasks().length, 2);
    release!();
    await work.wait(running.sessionId);
    await work.wait(queued.sessionId);
    await work.wait(work.companionId);
    assert.equal(work.getRun(queued.runId).result, 'ok');
    const chat = await work.send(work.companionId, 'chat still works');
    offset += 2001;
    work.backgroundTick();
    await work.wait(work.companionId);
    assert.equal(work.getRun(chat.runId).result, 'ok');
    assert.equal(calls.filter(id => id === 'work').length, 2);
    assert.equal(calls.at(-1), 'chat');
  } finally { release?.(); await app.close(); await relay.close(); tmp.cleanup(); }
});

test('deleting the last service blocks chat and inherited work across restart until reselected, even for a same-name replacement', async () => {
  const tmp = temporary(), dir = tmp.dir('state'), cwd = tmp.dir('project'), config = loadConfig(dir);
  const calls: string[] = [];
  const relay = await listen((req, res) => {
    if (req.method === 'GET') return void res.end('{"data":[]}');
    calls.push(req.url!);
    answer(res, 'ok');
  });
  let now = Date.now();
  const factory = new PiSessionFactory(config);
  let app = await startServer(config, factory, () => now);
  const draft = { name: 'Local', api: 'openai-completions', apiKey: 'fixture', models: ['shared'] };
  const save = (path: string) => request<{ id: string }>(dir, '/connections', { ...draft, baseUrl: relay.url + path + '/v1' });
  const blocked = async () => {
    const { work } = app;
    await assert.rejects(work.send(work.companionId, 'blocked'), /Miku.*重新选择/);
    assert.throws(() => work.delegate('blocked', 'must not run', cwd), /重新选择/);
    assert.equal(work.listTasks().length, 0);
    assert.deepEqual(calls, []);
  };
  try {
    const { id: provider } = await save('/old');
    const selected = { role: 'companion', provider, id: 'shared' };
    await request(dir, '/desktop-model', selected);
    const review = await factory.open({ id: 'pending-review', cwd, model: selected, memoryReview: true, onEvent() {} });
    const waiting = await app.work.send(app.work.companionId, 'waiting for the composer');
    await request(dir, '/connections/delete', { provider });
    await assert.rejects(review.run('review after deletion'), /重新选择/);
    await review.dispose();
    now += 2100;
    app.work.backgroundTick();
    await app.work.wait(app.work.companionId);
    assert.match(app.work.getRun(waiting.runId).error!, /Miku.*重新选择/);
    await blocked();
    await app.close();
    app = await startServer(config, new PiSessionFactory(config));
    app.work.reportPresence('here');
    app.work.backgroundTick();
    assert.equal(app.work.hasRunningWork(), false, 'no greeting on the deleted service');
    app.work.reportPresence('away');
    await request(dir, '/pomodoro', { owner: 'fixture', action: 'attach' });
    await request(dir, '/pomodoro', { owner: 'fixture', action: 'start', settings: {} });
    app.work.backgroundTick();
    assert.equal(app.work.hasRunningWork(), false, 'focus does not start own time on the deleted service');
    await blocked();
    const replacement = await save('/new');
    assert.notEqual(replacement.id, provider);
    await blocked();
    await request(dir, '/desktop-model', { ...selected, provider: replacement.id });
    const task = app.work.delegate('new worker', 'use new service', cwd);
    await app.work.wait(task.sessionId);
    assert.equal(app.work.getRun(task.runId).result, 'ok');
    assert.deepEqual(new Set(calls), new Set(['/new/v1/chat/completions']));
  } finally { await app.close(); await relay.close(); tmp.cleanup(); }
});

test('direct config.json connections retain their credential reference and require a new key at a different address', async () => {
  const tmp = temporary(), dir = tmp.dir('state');
  const relay = await listen((_req, res) => { res.writeHead(503); res.end(); });
  try {
    const original = { provider: 'original', model: 'legacy', api: 'openai-responses' as const, baseUrl: relay.url + '/v1', apiKeyFile: 'model-key' };
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ model: original }));
    writeFileSync(join(dir, 'model-key'), 'local-fixture\n');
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
    // Slots report the level they will run with: both default to medium unless explicitly set.
    assert.deepEqual(initial.companion, { model: one, thinking: 'medium' });
    assert.deepEqual(initial.worker, { thinking: 'medium' });
    assert.deepEqual(await select({ role: 'companion', ...one }), { pending: false });
    assert.equal(events.length, 1);
    assert.deepEqual((await get()).companion, { model: one, thinking: 'medium' });
    assert.deepEqual((await get()).worker, { thinking: 'medium' });
    assert.deepEqual(await select({ role: 'worker', ...two }), { pending: false });
    assert.deepEqual((await get()).worker, { model: two, thinking: 'medium' });
    const running = work.delegate('running', 'first', cwd), queued = work.delegate('queued', 'second', cwd);
    await work.send(work.companionId, 'first turn');
    await until(() => factory.pending.has(work.companionId) && factory.pending.has(running.sessionId));
    assert.equal(factory.opened.find(o => o.id === work.companionId)?.thinking, 'medium');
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
    await select({ role: 'companion', ...one, thinking: 'low' });
    await select({ role: 'companion', ...two });
    assert.equal((await get()).companion.thinking, 'low');
    await app.work.send(running.sessionId, 'continue');
    await until(() => factory.pending.has(running.sessionId));
    assert.deepEqual(factory.opened.findLast(o => o.id === running.sessionId)?.model, two);
    factory.finish(running.sessionId);
  } finally { await app.close(); await catalog.close(); tmp.cleanup(); }
});
