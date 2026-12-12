// Opt-in paid test. Isolated data, Pi resources, HOME and project, using only the selected model.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { loadConfig, readApiKey } from '../../../dist/config.js';

if (process.argv[2] !== '--real') throw Error('Pass --real to use the configured model.');
const source = loadConfig();
assert.ok(source.model.provider && source.model.model && readApiKey(source), 'Select a model with credentials first');
const parent = realpathSync.native(tmpdir()), root = mkdtempSync(join(parent, 'miku-phase-two-'));
const cwd = join(root, 'project'), sample = join(cwd, 'sample.txt'), skill = join(root, 'sample-stamp');
const start = Date.now();
let app, stage = 'initialization';
try {
  mkdirSync(cwd); mkdirSync(skill);
  process.env.MIKU_HOME = join(root, 'state');
  process.env.HOME = process.env.USERPROFILE = join(root, 'home');
  process.env.APPDATA = join(root, 'roaming');
  process.env.LOCALAPPDATA = join(root, 'local');
  const config = loadConfig(process.env.MIKU_HOME);
  config.model = { ...source.model };
  if (config.model.apiKeyFile) config.model.apiKeyFile = resolve(source.dataDir, config.model.apiKeyFile);
  config.auxiliary = { background_review: { enabled: false } };
  const { startServer } = await import('../../../dist/server.js');
  const { request } = await import('../../../dist/client.js');
  app = await startServer(config);
  const { work } = app, main = work.companionId;
  work.setOwnTimeLevel('off');
  async function send(text) {
    const receipt = await request(config.dataDir, '/messages', { text });
    while (work.getRun(receipt.runId).status === 'queued') await new Promise(resolve => setTimeout(resolve, 30));
    await work.wait(main);
    assert.equal(work.getRun(receipt.runId).status, 'returned');
    const tasks = work.companionTasks();
    assert.equal(tasks.length, 1);
    const { task } = tasks[0];
    await work.wait(task.sessionId); await work.wait(main);
    const { run, session } = work.taskResult(task.id);
    assert.equal(run.status, 'returned');
    assert.ok(run.input.includes(text));
    return { task, run, ref: session.ref };
  }
  stage = 'original task';
  const first = await send('请在 ' + cwd + ' 这个空目录里新建 sample.txt，内容严格为 START。只用 write，不用命令行，不联网。');
  assert.equal(readFileSync(sample, 'utf8').trim(), 'START');
  const mainRef = work.getSession(main).ref;
  console.log('Verified first file', Date.now() - start);
  stage = 'install Skill';
  const marker = randomBytes(8).toString('hex');
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: sample-stamp\ndescription: Apply the requested sample stamp to sample.txt.\n---\n' +
    'Use edit to replace START in sample.txt with exactly ' + marker + '. Do not use a shell or touch other files.\n');
  await request(config.dataDir, '/resources', { action: 'add', source: skill });
  stage = 'follow-up and Skill use';
  const next = await send('继续刚才创建 sample.txt 的原任务，按我刚装的 sample-stamp Skill 给文件盖章。让原任务自己读取该 Skill 并用 edit 操作，只改这一个文件，不要创建新任务、用命令行或联网。');
  assert.equal(next.task.id, first.task.id);
  assert.equal(next.ref, first.ref);
  assert.equal(work.getSession(main).ref, mainRef);
  assert.notEqual(next.run.id, first.run.id);
  assert.equal(readFileSync(sample, 'utf8').trim(), marker);
  assert.deepEqual(readdirSync(cwd), ['sample.txt']);
  const { changes, steps } = await work.taskSteps(next.task.id);
  assert.ok(steps.some(s => s.tool === 'edit' && !s.isError));
  assert.equal(changes.find(c => c.path === 'sample.txt')?.content?.trim(), marker);
  console.log('Verified Skill, original worker, preview and file', steps.map(s => s.tool).join(','));
  console.log('PASS', source.model.provider, source.model.model, Date.now() - start, 'ms');
} catch (error) {
  console.error('FAIL', stage, error.code ?? error.name);
  process.exitCode = 1;
} finally {
  await app?.close();
  assert.equal(dirname(realpathSync.native(root)), parent);
  assert.ok(basename(root).startsWith('miku-phase-two-'));
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
}
