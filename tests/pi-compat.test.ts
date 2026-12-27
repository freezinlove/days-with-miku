import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { VERSION } from '@earendil-works/pi-coding-agent';
import { companionRole, companionTools, loadCompanionPrompt } from '../src/companion/index.js';
import { PiFactory } from '../src/harness/index.js';
import { piNative, piResourceHelpers } from '../src/harness/native.js';
import { WorkService } from '../src/work/index.js';
import { workClock } from './helpers.js';
import { fixture, type Packet } from './model-fixture.js';

test('the pinned Pi packages agree and their CLI adapters are callable', async () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  for (const name of ['coding-agent', 'ai', 'tui', 'agent-core', 'mcp']) {
    const id = '@earendil-works/pi-' + name;
    assert.equal(lock.packages['node_modules/' + id].version, VERSION, id);
  }
  const pi = await piNative();
  assert.ok(pi.extensions.some(e => e.name === 'mcp'));
  for (const [name, fn] of Object.entries({
    ...await piResourceHelpers(), prepareCompaction: pi.prepareCompaction,
    resolveToolPath: pi.resolveToolPath, resolveReadPath: pi.resolveReadPath,
    processFileArguments: pi.files.processFileArguments, resolveProjectTrusted: pi.trust.resolveProjectTrusted,
    killTrackedDetachedChildren: pi.shell.killTrackedDetachedChildren,
    applyHttpProxySettings: pi.http.applyHttpProxySettings, configureHttpDispatcher: pi.http.configureHttpDispatcher,
  })) assert.equal(typeof fn, 'function', name);
});

test('wire requests preserve the companion persona and worker instructions without mixing their tools', async () => {
  const f = await fixture({ defaultProjectTrust: 'never' }), clock = workClock();
  const prompt = loadCompanionPrompt(f.config);
  const work = new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config, { webAccess: true }),
    companionPrompt: prompt, personalMemory: true, notifyCompanion: false, automaticSkillReviews: false, now: clock.now });
  work.setCompanionTools(companionTools(work));
  const capture = (request: Packet) => {
    const system = request.messages.filter((m: Packet) => ['system', 'developer'].includes(m.role))
      .map((m: Packet) => m.content).join('\n') as string;
    for (const {function:tool} of request.tools) {
      if (!['web_search','source_check','fetch_content'].includes(tool.name)) continue;
      const fields=tool.parameters.properties;
      assert.ok(!Object.hasOwn(fields,'proxy'));
      if (tool.name==='fetch_content') {
        assert.ok(!fields.mode.enum.includes('answer'));
        assert.ok(!Object.hasOwn(fields,'answerModel'));
      }
    }
    const tools = request.tools.map((t: Packet) => t.function.name).sort() as string[];
    return { system, tools };
  };
  try {
    await work.send(work.companionId, 'WIRE_MAIN');
    clock.tick(work);
    await work.wait(work.companionId);
    const main = capture(f.requests.at(-1)!);
    const task = work.delegate('Wire', 'WIRE_WORK', f.cwd);
    await work.wait(task.sessionId);
    const worker = capture(f.requests.at(-1)!);
    const progress = '第一次调用工具前和换阶段时，先用一句简短的中文说说正在处理的具体问题。';
    for (const text of [companionRole, prompt]) {
      assert.equal(main.system.split(text).length, 2);
      assert.ok(!worker.system.includes(text));
    }
    assert.ok(main.system.indexOf(companionRole) < main.system.indexOf(prompt));
    const ownReads = '由你自己找图、看图挑选';
    assert.ok(main.system.includes(ownReads));
    assert.ok(!worker.system.includes(ownReads));
    assert.ok(main.system.includes('第一步是调用 task_start，已有任务用 task_send'));
    assert.ok(main.system.includes('启动后简短回应就结束这轮'));
    assert.ok(!main.system.includes(progress));
    assert.ok(worker.system.includes(progress));
    assert.ok(!worker.system.includes('<companion>'));
    const shared = ['read','edit','write','web_search','fetch_content','get_search_content','source_check'];
    for (const { tools } of [main, worker]) {
      assert.equal(tools.filter(t => t === 'powershell' || t === 'bash').length, 1);
    }
    for (const { system } of [main, worker]) {
      assert.equal(system.match(/<model>/g)?.length, 1);
      assert.match(system, /<model>\nYou are powered by the model fixture \(provider: fixture\)\.\n<\/model>/);
    }
    const commands = (names: string[]) => names.filter(t => !['powershell','bash'].includes(t));
    assert.deepEqual(commands(main.tools), [...shared, 'task_start','task_send','task_stop','task_status',
      'task_schedule','chat_search','chat_view_image','arcade_scores','skill_review'].sort());
    assert.deepEqual(commands(worker.tools), [...shared, 'skills_list','skill_view','skill_manage','work_deliver'].sort());
  } finally { await work.close(); await f.close(); }
});

test('a pre-upgrade search route still loads, without editing the user configuration', async () => {
  const f = await fixture({ defaultProjectTrust: 'never' });
  const path = join(f.pi, 'web-search.json');
  const original = JSON.stringify({ searchRouting: { providers: ['serper'] } });
  writeFileSync(path, original);
  const factory = new PiFactory(f.config, { webAccess: true });
  try {
    const session = await factory.open({ id: 'legacy-web', cwd: f.cwd, onEvent() {} });
    await session.run('List local capabilities only.');
    const search = f.requests[0]!.tools.find((tool: Packet) => tool.function.name === 'web_search');
    assert.ok(search);
    assert.ok(!Object.hasOwn(search.function.parameters.properties, 'objective'));
    assert.ok(!Object.hasOwn(search.function.parameters.properties, 'proxy'));
    assert.equal(readFileSync(path, 'utf8'), original);
  } finally { await factory.close(); await f.close(); }
});
