// node --import tsx docs/acceptance/project-audit/runtime.mjs
// Real Pi subprocesses with local, scripted model responses. Only temporary files.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { fixture, answer } from '../../../tests/model-fixture.ts';
import { PiFactory } from '../../../src/harness/index.ts';
import { WorkService } from '../../../src/work/index.ts';
import { saveConnection, deleteConnection, desktopProviders } from '../../../src/model-connections.ts';

// tests/helpers.ts, imported by model-fixture, has created an isolated HOME.
process.env.USERPROFILE = process.env.HOME;
async function trial(respond, run) {
  const f = await fixture({}, respond);
  process.env.MIKU_HOME = f.config.dataDir;
  const factory = new PiFactory(f.config);
  const work = new WorkService({ dataDir: f.config.dataDir, factory,
    companionPrompt: '', notifyCompanion: false, automaticSkillReviews: false });
  try { await run({ ...f, factory, work }); }
  finally { await work.close(); await f.close(); }
}

let calls = 0, marker;
await trial((_, res) => {
  answer(res, ++calls === 1 ? { name: 'write', args: { path: marker, content: 'local fixture' } } : 'done');
}, async ({ work, factory, cwd }) => {
  const open = factory.open.bind(factory);
  let stopping;
  factory.open = async options => {
    const session = await open(options);
    const run = session.run;
    session.run = (...args) => {
      const pending = run(...args);
      // Stop immediately after IPC dispatch, before the child finishes preparing attachments.
      stopping = work.stop(options.id);
      return pending;
    };
    return session;
  };
  const attachments = Array.from({ length: 8 }, (_, i) => {
    const path = join(cwd, 'file-' + i + '.txt');
    writeFileSync(path, 'test');
    return path;
  });
  for (let i = 1; i <= 3; i++) {
    calls = 0;
    marker = 'marker-' + i + '.txt';
    const task = work.delegate('stop', 'stop probe ' + i, cwd, { attachments });
    await work.wait(task.sessionId);
    await stopping;
    console.log({ trial: i, requests: calls, wrote: existsSync(join(cwd, marker)), status: work.getRun(task.runId).status });
  }
});

await trial(undefined, async ({ work, factory, config, cwd }) => {
  let requests = 0;
  const relay = createServer((req, res) => {
    req.resume();
    if (req.method === 'GET') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
    }
    requests++;
    answer(res, 'RELAY_RESPONSE');
  });
  await new Promise(resolve => relay.listen(0, '127.0.0.1', resolve));
  try {
    const p = await saveConnection(config, { baseUrl: 'http://127.0.0.1:' + relay.address().port + '/v1',
      api: 'openai-completions', models: ['test-model'], apiKey: 'fixture-only' });
    await work.selectDesktopModel({ role: 'worker', provider: p.id, id: 'test-model' }, await desktopProviders(config, factory));
    deleteConnection(config, p.id);
    const catalog = await work.desktopModels(await desktopProviders(config, factory));
    const baseline = requests;
    const x = work.delegate('after delete', 'read', cwd);
    await work.wait(x.sessionId);
    console.log({ listed: catalog.groups.some(g => g.provider === p.id),
      inherited: work.getSession(x.sessionId).model?.provider === p.id, requestsAfterDelete: requests - baseline });
  } finally { relay.closeAllConnections(); relay.close(); }
});
