import test from 'node:test';
import assert from 'node:assert/strict';
import { Socket } from 'node:net';
import { BedrockRuntimeClient, type ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime';
import { loadConfig } from '../src/config.js';
import { PiFactory } from '../src/harness/index.js';
import { readBook, savePresetKey } from '../src/model-connections.js';
import { temporary } from './helpers.js';

// Let Pi construct the actual requests. Only replace transport, never require accounts or bill a model.
test('every API key preset dispatches a model test on each distinct native route', async t => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new PiFactory(config);
  const account = 'a'.repeat(32), apiKey = 'fixture-provider-route';
  const presets = {
    azure: { overrides: [], cloud: { resource: 'fixture-office' } },
    'cloudflare-ai-gateway': { overrides: [], cloud: { account, gateway: 'fixture-gateway' } },
    'cloudflare-workers-ai': { overrides: [], cloud: { account } },
  };
  t.mock.method(Socket.prototype, 'connect', () => { throw Error('Unexpected network access'); });
  const requests: Request[] = [];
  t.mock.method(globalThis, 'fetch', async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json({ error: { message: 'invalid_api_key' } }, { status: 401 });
  });
  try {
    const providers = await factory.getModelPresets();
    const logins = await factory.getLoginProviders();
    assert.ok(providers.some(p => p.id === 'google-ai-ultra' && p.methods.includes('oauth')));
    for (const { id: provider, methods, models } of providers) {
      assert.ok(methods.length && models.length, provider);
      if (methods.includes('oauth')) assert.ok(logins.some(p => p.id === provider && p.methods.includes('oauth')), provider);
      if (!methods.includes('api_key') || provider === 'amazon-bedrock') continue;
      const seen = new Set<string>();
      for (const { id } of models) {
        const selection = { provider, id };
        const route = JSON.stringify(await factory.modelEndpoint(selection) ?? null);
        if (seen.has(route)) continue;
        seen.add(route);
        const label = provider + '/' + id;
        requests.length = 0;
        await assert.rejects(factory.testModel(selection, { apiKey, book: { connections: [], credentials: {}, presets } }),
          /401|invalid_api_key/, label);
        assert.equal(requests.length, 1, label);
        const request = requests[0]!, url = new URL(request.url);
        assert.equal(request.method, 'POST', label);
        assert.ok([...request.headers.values()].some(v => v.includes(apiKey)) || url.searchParams.get('key') === apiKey, label);
        assert.ok((await request.text()).includes(id) || decodeURIComponent(url.pathname).includes(id), label);
      }
    }
  } finally { await factory.close(); tmp.cleanup(); }
});

test('Bedrock checked save and retest use the AWS transport, bearer token and catalog region', async t => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new PiFactory(config);
  const provider = 'amazon-bedrock', apiKey = 'fixture-bedrock';
  t.mock.property(process, 'env', Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('AWS_'))));
  t.mock.method(Socket.prototype, 'connect', () => { throw Error('Unexpected network access'); });
  const calls: string[] = [];
  t.mock.method(BedrockRuntimeClient.prototype, 'send', async function (this: BedrockRuntimeClient,
    command: ConverseStreamCommand, options: { abortSignal: AbortSignal }) {
    assert.ok(options.abortSignal);
    assert.equal((await this.config.token!()).token, apiKey);
    calls.push(await this.config.region() + '/' + command.input.modelId);
    return { $metadata: { httpStatusCode: 200 }, stream: [
      { messageStart: { role: 'assistant' } }, { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'ok' } } },
      { contentBlockStop: { contentBlockIndex: 0 } }, { messageStop: { stopReason: 'end_turn' } },
    ] };
  });
  try {
    for (const [region, id] of [['us-east-1', 'amazon.nova-2-lite-v1:0'], ['eu-central-1', 'eu.amazon.nova-2-lite-v1:0']] as const) {
      await savePresetKey(config, factory, { provider, apiKey, models: [id], testModel: id });
      assert.equal(readBook(config).presets?.[provider]?.tested, id);
      await factory.testModel({ provider, id });
      assert.deepEqual(calls.splice(0), [region + '/' + id, region + '/' + id]);
    }
  } finally { await factory.close(); tmp.cleanup(); }
});
