// Manual, opt-in acceptance. Uses a real model, a virtual product clock and an isolated Pi directory.
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const source = process.argv[2];
assert.ok(source && isAbsolute(source), 'Pass the absolute directory containing the existing model config.');
const parent = await realpath(tmpdir());
const root = await mkdtemp(join(parent, 'miku-round2-real-'));
const data = join(root, 'state');
process.env.MIKU_HOME = data;
process.env.HOME = process.env.USERPROFILE = join(root, 'home');
process.env.APPDATA = join(root, 'roaming');
process.env.LOCALAPPDATA = join(root, 'local');
let app, secrets = [];
const print = (label, value) => {
  let data = JSON.stringify(value);
  for (const s of secrets) if (s) data = data.split(s).join('[redacted]');
  console.log(label, data);
};
try {
  const { model } = JSON.parse(await readFile(join(source, 'config.json'), 'utf8'));
  assert.ok(model?.provider && model?.model, 'No explicit main model in source config.');
  await mkdir(join(data, 'pi'), { recursive: true });
  if (model.apiKeyFile) {
    const key = resolve(source, model.apiKeyFile);
    secrets.push((await readFile(key, 'utf8')).trim());
    model.apiKeyFile = 'model-key';
    await copyFile(key, join(data, model.apiKeyFile));
  } else if (model.apiKeyEnv) {
    secrets.push(process.env[model.apiKeyEnv]);
  } else {
    const auth = JSON.parse(await readFile(join(source, 'pi', 'auth.json'), 'utf8'));
    const selected = auth[model.provider];
    assert.ok(selected, 'Selected provider has no entry in isolated credential source.');
    secrets.push(...Object.values(selected).filter(x => typeof x === 'string' && x.length > 8));
    await writeFile(join(data, 'pi', 'auth.json'), JSON.stringify({ [model.provider]: selected }));
  }
  await writeFile(join(data, 'config.json'), JSON.stringify({ model, auxiliary: { background_review: { enabled: false } } }));
  const [{ loadConfig }, { startServer }, { PiFactory }, { request }, { WorkStore }] = await Promise.all([
    import('../dist/config.js'), import('../dist/server.js'), import('../dist/harness/index.js'),
    import('../dist/client.js'), import('../dist/work/store.js'),
  ]);
  const config = loadConfig(), minute = 60_000;
  let clock = Date.now(), draw = .9;
  print('CONDITION', { root, provider: model.provider, model: model.model, virtualStart: new Date(clock) });
  const originalRandom = Math.random;
  try {
    Math.random = () => draw; // WorkService captures this function. No changes to Pi or to the real responses.
    app = await startServer(config, new PiFactory(config, { webAccess: true }), () => clock);
  } finally { Math.random = originalRandom; }
  const { work } = app;
  const http = (route, body) => request(data, route, body);
  const tick = (ms = 0) => { clock += ms; work.backgroundTick(); };
  const main = () => work.snapshot().runs.filter(x => x.sessionId === work.companionId);
  // Wall-clock waits only; a real own-time session or worker can take many minutes.
  const sleepUntil = async (predicate, label, ms = 180_000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const x = await predicate();
      if (x) return x;
      await delay(100);
    }
    throw Error('Timed out observing ' + label);
  };
  const finish = async (find, label, ms) => {
    const x = await sleepUntil(() => find()?.status && !['running','queued'].includes(find().status) && find(), label, ms);
    print(label, { status: x.status, result: x.result, error: x.error, item: !!x.pendingItemId });
    assert.equal(x.status, 'returned', label + ' failed');
    return x;
  };
  const node = (trigger, count = 1) => finish(() => main().filter(x => x.trigger === trigger)[count - 1], trigger + '-' + count);
  const send = async text => {
    const id = (await http('/messages', { text })).runId;
    tick(3000);
    return finish(() => work.getRun(id), 'user-reply');
  };
  const foc = async (action, settings) => {
    const phaseId = (await http('/pomodoro')).phase?.id;
    await http('/pomodoro', { action, owner: 'round2-real', phaseId, ...(settings && { settings }) });
    tick();
  };
  async function workFiveMinutes() {
    for (let i = 0; i < 60; i++) { clock += 5000; await foc('tick'); }
  }
  const studio = join(data, 'companion-workspace', 'studio');
  const store = new WorkStore(join(data, 'work.sqlite'));
  const entries = async ref => (await readFile(ref, 'utf8')).trim().split(/\r?\n/).map(l => JSON.parse(l));
  const toolCalls = xs => xs.flatMap(e => e.message?.role === 'assistant'
    ? (Array.isArray(e.message.content) ? e.message.content : []).filter(c => c.type === 'toolCall') : []);
  const own = async (index) => {
    const r = await finish(() => {
      const ownIds = new Set(store.sessions().filter(s => s.ownTime).map(s => s.id));
      return store.runs().filter(r => ownIds.has(r.sessionId))[index - 1];
    }, 'own-time-' + index, 30 * 60_000);
    const session = store.session(r.sessionId);
    const calls = toolCalls(await entries(session.ref));
    const item = store.pendingItem(r.id);
    print('own-files-' + index, { projects: item?.projects, files: r.files?.map(f => relative(studio, f)), tools: calls.map(c => {
      const a = c.arguments ?? {};
      return { tool: c.name, path: a.path, command: a.command };
    }) });
    return { ...r, item };
  };
  try {
    await http('/own-time', { level: 'off' });
    await http('/listening', { title: 'Night Signal', artist: 'Test Radio', file: 'test-radio-night-signal.mp3', playing: true });
    // An available item would be eligible but must not be included in the fixed-node prompts.
    await http('/arcade', { game: 'solder', score: 16 });
    await http('/presence', { state: 'here' }); tick();
    await node('greeting');
    await send('刚才这首歌是谁在放来着？');
    await foc('attach');
    await foc('start', { work: 99, rounds: 2 });
    await node('focus-start');
    await foc('skip'); await node('focus-rest');
    await foc('end'); await node('focus-end');
    // The first user turn received the score privately. Exercise a new lead on another board.
    await http('/arcade', { game: 'beat', score: 41 });
    tick(15_000); await node('arcade');
    await send('嗯，我看到啦。');

    tick(minute);
    await http('/own-time', { level: 'normal' });
    await foc('start', { work: 99, rounds: 2 }); await node('focus-start', 2); await workFiveMinutes();
    const first = await own(1);
    await foc('end'); await node('focus-end', 2);
    tick(36 * minute); await node('outreach');
    await send('我看到你刚才跟我分享的那个了。');

    clock += 25 * minute;
    draw = .7; // With an existing project, select polish instead of surf/new.
    await foc('start', { work: 99, rounds: 2 }); await node('focus-start', 3); await workFiveMinutes();
    await own(2);
    await foc('end'); await node('focus-end', 3);
    tick(36 * minute); await node('outreach', 2);

    const project = first.item?.projects?.find(p => p.created)?.name;
    if (!project) throw Error('No newly created project in the first real own-time sample.');
    const words = '你工作目录 studio 里的 ' + project + ' 是你刚做的那个作品吧？请帮我改一下，只在这个项目里加一份简短的中文说明 introduction.md，告诉我直接打开哪个文件。';
    print('delegation-user', words);
    await send(words);
    const task = await sleepUntil(() => work.snapshot().tasks.at(-1), 'real delegation', 10 * 60_000);
    const worker = store.session(task.sessionId);
    print('delegation', { cwd: worker.cwd, expected: join(studio, project), absolute: isAbsolute(worker.cwd), input: work.getRun(task.runId).input });
    await finish(() => work.getRun(task.runId), 'delegated-worker', 30 * 60_000);
    const files = await readdir(join(studio, project));
    print('project-files', files);
  } finally {
    let requests = 0;
    for (const s of store.sessions()) {
      if (!s.ref) continue;
      try {
        const h = await entries(s.ref);
        requests += h.filter(e => e.message?.role === 'assistant').length;
        if (s.id === work.companionId) {
          const env = h.find(e => e.customType === 'miku-environment' && JSON.stringify(e).includes('对方在放'));
          if (env) print('environment-line', env.content ?? env.message?.content);
          print('delegate-calls', toolCalls(h).filter(t => t.name === 'task_start').map(t => t.arguments));
        }
      } catch { /* This estimate cannot count requests without a persisted response. */ }
    }
    print('request-estimate', requests);
    store.close();
  }
} catch (error) {
  print('BLOCKER', String(error));
  process.exitCode = 1;
} finally {
  try { await app?.close(); }
  finally {
    const final = await realpath(root);
    assert.equal(dirname(final), parent);
    assert.ok(basename(final).startsWith('miku-round2-real-'));
    await rm(final, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
    assert.equal(await stat(final).then(() => true, () => false), false);
    print('CLEANUP', 'isolated directory and credential copies removed');
  }
}
