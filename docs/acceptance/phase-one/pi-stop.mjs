// node docs/acceptance/phase-one/pi-stop.mjs [--compact]
// Standalone SDK reproduction. No app imports, credentials, external models or history edits.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION } from '@earendil-works/pi-coding-agent';

const parent = realpathSync.native(tmpdir()), root = mkdtempSync(join(parent, 'pi-input-stop-'));
const compact = process.argv.includes('--compact');
const requests = [];
const server = createServer(async (request, response) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const { messages } = JSON.parse(Buffer.concat(chunks).toString());
  requests.push(messages);
  const last = messages.at(-1);
  const write = last.role === 'user' && JSON.stringify(last.content).includes('CANCEL_ME');
  const prompt_tokens = JSON.stringify(last.content).includes('SEED_AGAIN') ? 3600 : 10;
  const delta = write ? { role: 'assistant', tool_calls: [{ index: 0, id: 'write1', type: 'function',
    function: { name: 'write', arguments: JSON.stringify({ path: 'marker.txt', content: 'executed' }) } }] }
    : { role: 'assistant', content: 'OK' };
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const [part, finish_reason] of [[delta, null], [{}, write ? 'tool_calls' : 'stop']]) {
    response.write(`data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: 'fixture',
      choices: [{ index: 0, delta: part, finish_reason }],
      usage: { prompt_tokens, completion_tokens: 1, total_tokens: prompt_tokens + 1 } })}\n\n`);
  }
  response.end('data: [DONE]\n\n');
});

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const modelsPath = join(root, 'models.json');
  writeFileSync(modelsPath, JSON.stringify({ providers: { fixture: { api: 'openai-completions',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, apiKey: 'local-fixture',
    models: [{ id: 'fixture', contextWindow: 4096, maxTokens: 512 }] } } }));
  const modelRuntime = await ModelRuntime.create({ authPath: join(root, 'auth.json'), modelsPath,
    modelsStorePath: join(root, 'catalog.json'), allowModelNetwork: false, refreshOnCreate: false });
  const model = modelRuntime.getModel('fixture', 'fixture');
  assert.ok(model);
  for (const mode of compact ? ['native', 'agent-only', 'subscribed'] : ['native', 'subscribed']) {
    const cwd = join(root, mode);
    mkdirSync(cwd);
    requests.length = 0;
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const settingsManager = SettingsManager.inMemory({ cacheWarming: 'off',
      compaction: { enabled: false, reserveTokens: 1024, keepRecentTokens: 1 } });
    const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: root, settingsManager,
      noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
      extensionFactories: [pi => pi.on('input', async event => {
        if (event.text === 'CANCEL_ME') { entered.resolve(); await release.promise; }
        return { action: 'continue' };
      })] });
    await resourceLoader.reload();
    const { session } = await createAgentSession({ cwd, agentDir: root, modelRuntime, model, settingsManager,
      resourceLoader, sessionManager: SessionManager.inMemory(cwd), tools: ['write'] });
    try {
      await session.bindExtensions({});
      if (compact) {
        // With high usage reported above, the next prompt will trigger Pi auto-compaction.
        await session.prompt('SEED');
        await session.prompt('SEED_AGAIN');
        session.setAutoCompactionEnabled(true);
        requests.length = 0;
      }
      const prompt = session.prompt('CANCEL_ME');
      await Promise.race([entered.promise, prompt.then(() => assert.fail('input handler did not run'))]);
      assert.equal(requests.length, 0);
      const idleAtStop = session.isIdle;
      const unsubscribe = mode !== 'native' && session.subscribe(event => {
        if (event.type === 'agent_start' || (mode === 'subscribed' && event.type === 'compaction_start')) void session.abort();
      });
      // On Pi 1.5.2 even an awaited abort completes before the input hook returns.
      await session.abort();
      release.resolve();
      await prompt;
      if (unsubscribe) unsubscribe();
      if (compact) session.setAutoCompactionEnabled(false);
      const requestsAfterStop = requests.length, wrote = existsSync(join(cwd, 'marker.txt'));
      const cancelledUser = messages => messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('CANCEL_ME'));
      const inHistory = cancelledUser(session.messages), stopReason = session.messages.at(-1)?.stopReason;
      await session.prompt('NEXT');
      assert.equal(requests.length, requestsAfterStop + 1);
      assert.equal(session.messages.at(-1)?.stopReason, 'stop');
      console.log({ pi: VERSION, mode, compact, idleAtStop, requestsAfterStop, wrote, stopReason, inHistory, inNextRequest: cancelledUser(requests.at(-1)) });
      if (mode === 'subscribed') { assert.equal(requestsAfterStop, 0); assert.equal(wrote, false); }
    } finally { session.dispose(); }
  }
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.equal(dirname(realpathSync.native(root)), parent);
  assert.ok(basename(root).startsWith('pi-input-stop-'));
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
