// Opt-in smoke check. Uses the selected model and incurs charges. No user history or project is loaded.
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { loadConfig, readApiKey } from '../../../dist/config.js';

if (process.argv[2] !== '--real') throw Error('Pass --real to use the configured model.');
const source = loadConfig();
assert.ok(source.model.provider && source.model.model && readApiKey(source), 'Requires an explicit model with a key file or environment variable');
const parent = realpathSync.native(tmpdir()), root = mkdtempSync(join(parent, 'miku-phase-one-'));
const cwd = join(root, 'project'), dataDir = join(root, 'state');
const start = Date.now();
let work, stage = 'setup';
try {
  mkdirSync(cwd);
  process.env.MIKU_HOME = dataDir;
  process.env.HOME = process.env.USERPROFILE = join(root, 'home');
  process.env.APPDATA = join(root, 'roaming');
  process.env.LOCALAPPDATA = join(root, 'local');
  const { PiFactory, configuredModel } = await import('../../../dist/harness/index.js');
  const { WorkService } = await import('../../../dist/work/index.js');
  const { companionTools, loadCompanionPrompt } = await import('../../../dist/companion/index.js');
  const config = loadConfig(dataDir);
  config.model = { ...source.model };
  if (config.model.apiKeyFile) config.model.apiKeyFile = resolve(source.dataDir, config.model.apiKeyFile);
  const tools = [];
  let offset = 0;
  function open(notifyCompanion) {
    work = new WorkService({ dataDir, factory: new PiFactory(config), defaultModel: () => configuredModel(config),
      companionPrompt: loadCompanionPrompt(config.defaultPersonaPath), notifyCompanion, maxWorkers: 2,
      automaticSkillReviews: false, now: () => Date.now() + offset });
    work.setCompanionTools(companionTools(work).map(tool => ({ ...tool, execute: args => {
      tools.push({ name: tool.name, taskId: args.taskId });
      return tool.execute(args);
    } })));
  }
  stage = 'parallel workers';
  open(false);
  const task = (file, marker) => work.delegate('检查样本',
    '在当前空白测试目录中只用 write 创建 ' + file + '，内容严格为 ' + marker +
    '。只操作自己的文件，不读其它文件，不用命令行，不联网。最后仅回复 ' + marker + '。', cwd);
  const a = task('alpha.txt', 'ORCHID_42'), b = task('beta.txt', 'MINT_73');
  await Promise.all([work.wait(a.sessionId), work.wait(b.sessionId)]);
  const read = file => readFileSync(join(cwd, file), 'utf8').trim();
  for (const t of [a, b]) assert.equal(work.getRun(t.runId).status, 'returned');
  assert.equal(read('alpha.txt'), 'ORCHID_42'); assert.equal(read('beta.txt'), 'MINT_73');
  console.log('Two independent artifacts checked', Date.now() - start);
  await work.close();
  stage = 'restart and batched report';
  open(true);
  const main = work.companionId;
  work.backgroundTick(); await work.wait(main);
  const notices = () => work.snapshot().runs.filter(r => r.source === 'notification');
  assert.equal(notices().length, 1);
  assert.deepEqual(notices()[0].taskIds, [a.id, b.id]);
  assert.equal(notices()[0].status, 'returned');
  const hit = await work.searchCompanionChat({ query: 'MINT_73' });
  assert.ok(hit.includes(b.id) && !hit.includes(a.id));
  console.log('Batch delivered and second task resolved', Date.now() - start);
  stage = 'companion follow-up';
  const words = '请用 chat_search 搜 MINT_73，用 task_status 确认该任务，再用 task_send 让原任务只用 write 把 beta.txt 的内容改为 MINT_74。不要新建任务，不要改其他文件，不要联网，也不要跑命令。';
  const receipt = await work.send(main, words);
  offset += 3000; work.backgroundTick(); await work.wait(main);
  assert.equal(work.getRun(receipt.runId).status, 'returned');
  await work.wait(b.sessionId); await work.wait(main);
  stage = 'verify routing and files';
  console.log('Main tools', tools.map(t => t.name).join(','));
  const runs = work.snapshot().runs;
  assert.equal(work.companionTasks().length, 2);
  assert.equal(runs.filter(r => r.sessionId === a.sessionId).length, 1);
  const beta = runs.filter(r => r.sessionId === b.sessionId);
  assert.equal(beta.length, 2);
  assert.equal(beta[1].status, 'returned'); assert.ok(beta[1].input.includes(words));
  assert.equal(read('alpha.txt'), 'ORCHID_42'); assert.equal(read('beta.txt'), 'MINT_74');
  assert.deepEqual(readdirSync(cwd).sort(), ['alpha.txt', 'beta.txt']);
  assert.ok(tools.some(t => t.name === 'chat_search'));
  for (const name of ['task_status', 'task_send']) assert.ok(tools.some(t => t.name === name && t.taskId === b.id));
  assert.equal(notices().at(-1).reportedRuns[b.id], beta[1].id);
  assert.equal(notices().at(-1).status, 'returned');
  console.log('PASS', source.model.provider, source.model.model, 'elapsed ms', Date.now() - start);
} catch (error) {
  console.error('FAIL', stage, error.code ?? error.name);
  process.exitCode = 1;
} finally {
  await work?.close();
  assert.equal(dirname(realpathSync.native(root)), parent);
  assert.ok(basename(root).startsWith('miku-phase-one-'));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
