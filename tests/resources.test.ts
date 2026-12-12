import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { loadConfig } from '../src/config.js';
import { PiFactory, PiResources } from '../src/harness/index.js';
import { WorkService } from '../src/work/index.js';
import { request } from '../src/client.js';
import { startServer } from '../src/server.js';
import type { McpCheck, ResourceImportSources, ResourceInfo } from '../src/protocol.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';
import { answer, fixture } from './model-fixture.js';

test('manual Skill changes reach the next turn only, coalesce and leave other turns and automatic reviews alone', { timeout: 45000 }, async () => {
  const clock = workClock();
  let held: ServerResponse | undefined;
  const f = await fixture({}, (packet, res) => {
    if (JSON.stringify(packet.messages.at(-1)).includes('HOLD_THIS_TURN')) held = res;
    else answer(res, 'ok');
  });
  const data = f.config.dataDir, starts = join(f.tmp.root, 'starts.log');
  writeFileSync(join(f.tmp.dir('state/pi/extensions'), 'count.js'), `import {appendFileSync} from 'node:fs';
    export default pi => { pi.on('session_start', () => { appendFileSync(${JSON.stringify(starts)}, '1'); }); };`);
  const app = await startServer(f.config, new PiFactory(f.config), clock.now);
  const work = app.work, main = work.companionId;
  work.setOwnTimeLevel('off');
  const chat = async (input: string) => {
    const index = f.requests.length;
    const receipt = await work.send(main, input);
    clock.tick(work); await work.wait(main);
    assert.equal(work.getRun(receipt.runId).status, 'returned', work.getRun(receipt.runId).error);
    assert.equal(f.requests.length, index + 1);
    return JSON.stringify(f.requests[index]!.messages[0]);
  };
  const manifest = (name: string) => `---\nname: ${name}\ndescription: METHOD_${name}\n---\nPRIVATE_BODY\n`;
  const add = async (name: string) => {
    const source = f.tmp.dir('local/' + name);
    writeFileSync(join(source, 'SKILL.md'), manifest(name));
    await request(data, '/resources', { action: 'add', source });
  };
  try {
    const first = await work.send(main, 'HOLD_THIS_TURN');
    clock.tick(work);
    await until(() => !!held, 15000);
    const ref = work.getSession(main).ref;
    await add('one'); await add('two');
    assert.equal(readFileSync(starts, 'utf8'), '1');
    answer(held!, 'ok');
    await work.wait(main);
    assert.equal(work.getRun(first.runId).status, 'returned');
    assert.doesNotMatch(JSON.stringify(f.requests[0]!.messages[0]), /METHOD_/);
    const updated = await chat('after import');
    assert.match(updated, /METHOD_one/); assert.match(updated, /METHOD_two/);
    assert.doesNotMatch(updated, /PRIVATE_BODY/);
    assert.equal(await chat('unchanged'), updated);
    assert.equal(readFileSync(starts, 'utf8'), '11');
    const id = (await request<ResourceInfo>(data, '/resources')).items.find(i => i.name === 'one')!.id;
    for (const action of ['disable', 'enable', 'remove']) {
      await request(data, '/resources', { action, id });
      const prompt = await chat(action);
      assert.equal(prompt.includes('METHOD_one'), action === 'enable');
      assert.match(prompt, /METHOD_two/);
    }
    const source = work.createSession('user', 'source', f.cwd), candidates = work.skills.candidates;
    const make = (name: string) => candidates.stage(name, 'test', { sessionId: source.id, title: source.title, runIds: [] },
      [{path: join(f.pi,'miku-skills',name,'SKILL.md'), before:null, after:manifest(name)}], [], undefined, true, true)!;
    const before = await chat('before automatic change');
    await candidates.decide(make('auto-skill'), 'approve', undefined, true);
    assert.equal(await chat('automatic change'), before);
    const manual = make('manual-skill');
    await request(data, '/skills/' + manual + '/approve', {});
    const approved = await chat('approved');
    assert.match(approved, /METHOD_manual-skill/); assert.match(approved, /METHOD_auto-skill/);
    await request(data, '/skills/' + manual + '/undo', {});
    assert.doesNotMatch(await chat('undo'), /METHOD_manual-skill/);
    assert.equal(work.getSession(main).ref, ref);
    assert.match(await work.history(main), /HOLD_THIS_TURN/);
  } finally { held?.destroy(); await app.close(); await f.close(); }
});

test('resources hide Miku Skills and details but flag their duplicates on the user side', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const manifest = (folder: string, name: string) => {
    const path = join(tmp.dir('state/pi/' + folder), 'SKILL.md');
    writeFileSync(path, '---\nname: ' + name + '\ndescription: Fixture.\n---\nBody.\n');
    return path;
  };
  const user = manifest('skills/shared-name', 'shared-name');
  const privateSkill = manifest('miku-skills/checks/private-name', 'private-name');
  manifest('miku-skills/checks/shared-name', 'shared-name');
  // Even if an explicit user setting exposes this path to Pi discovery, it is not a settings resource.
  writeFileSync(join(config.dataDir, 'pi', 'settings.json'), JSON.stringify({ skills: [privateSkill] }));
  const app = await startServer(config, new ControlledFactory());
  try {
    const { items } = await request<ResourceInfo>(config.dataDir, '/resources');
    assert.ok(!items.some(item => item.name === 'private-name'));
    assert.deepEqual(items.filter(item => item.name === 'shared-name').map(item => [item.path, item.duplicate]), [[user, true]]);
    await assert.rejects(request(config.dataDir, '/resources/' + encodeURIComponent('skill:' + privateSkill)), /找不到此资源/);
    assert.match(JSON.stringify(await request(config.dataDir, '/resources/' + encodeURIComponent('skill:' + user))), /Fixture/);
  } finally { await app.close(); tmp.cleanup(); }
});

test('import-sources lists valid nested Codex and Claude skills, marks loaded names, and can be used with add', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), home = tmp.dir('home');
  const previous = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  const app = await startServer(config, new ControlledFactory());
  const get = () => request<ResourceImportSources>(config.dataDir, '/resources/import-sources');
  const manifest = (folder: string, name: string, description = 'A fixture.') => {
    const path = tmp.dir(folder);
    writeFileSync(join(path, 'SKILL.md'), '---\nname: ' + name + '\ndescription: ' + description + '\n---\nBody.\n');
    return path;
  };
  try {
    assert.deepEqual(await get(), { sources: [] });
    manifest('state/pi/skills/user-known', 'user-known');
    manifest('state/pi/miku-skills/category/miku-known', 'miku-known');
    manifest('home/.agents/skills/agents-known', 'agents-known');
    const packageDir = tmp.dir('extensions-package');
    manifest('extensions-package/skills/package-known', 'package-known');
    writeFileSync(join(packageDir, 'package.json'), JSON.stringify({ name: 'source-fixture', pi: { skills: ['skills'] } }));
    writeFileSync(join(config.dataDir, 'pi', 'settings.json'), JSON.stringify({ packages: [packageDir] }));
    const fresh = manifest('home/.codex/skills/web/category/fresh', 'fresh', 'Ready to copy.');
    const user = manifest('home/.codex/skills/user-known', 'user-known');
    const nested = manifest('home/.codex/skills/user-known/more/another', 'another');
    const miku = manifest('home/.claude/skills/miku-known', 'miku-known');
    const packageSkill = manifest('home/.claude/skills/package-known', 'package-known');
    const agents = manifest('home/.codex/skills/agents-known', 'agents-known');
    manifest('home/.codex/skills/missing-description', 'missing-description', '');
    writeFileSync(join(tmp.dir('home/.claude/skills/bad-yaml'), 'SKILL.md'), '---\nname: [\n---\n');
    const skill = (name: string, path: string, exists: boolean, description = 'A fixture.') => ({ name, description, path, exists });
    assert.deepEqual(await get(), { sources: [
      { app: 'Codex', dir: join(home, '.codex', 'skills'), skills: [skill('agents-known', agents, true), skill('another', nested, false), skill('fresh', fresh, false, 'Ready to copy.'), skill('user-known', user, true)] },
      { app: 'Claude Code', dir: join(home, '.claude', 'skills'), skills: [skill('miku-known', miku, true), skill('package-known', packageSkill, true)] },
    ] });
    const copied = join(config.dataDir, 'pi', 'skills', 'fresh', 'SKILL.md');
    assert.equal(existsSync(copied), false);
    await request(config.dataDir, '/resources', { action: 'add', source: fresh });
    assert.equal(readFileSync(copied, 'utf8'), readFileSync(join(fresh, 'SKILL.md'), 'utf8'));
    assert.equal((await get()).sources[0]!.skills.find(item => item.name === 'fresh')?.exists, true);
  } finally {
    await app.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    tmp.cleanup();
  }
});

test('resource installation uses the backend and persists one shared Pi package registration', async () => {
  const tmp = temporary();
  const config = { ...loadConfig(tmp.dir('state')), workspace: tmp.dir('project') };
  const source = tmp.dir('package with spaces');
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'local-resource-fixture', version: '1.0.0', pi: { skills: ['./skills'] } }));
  mkdirSync(join(source, 'skills', 'fixture'), { recursive: true });
  writeFileSync(join(source, 'skills', 'fixture', 'SKILL.md'), '---\nname: fixture\ndescription: Test package skill\n---\nExample.');
  const app = await startServer(config, new ControlledFactory());
  try {
    const installed = await request<ResourceInfo>(config.dataDir, '/resources', { action: 'install', source });
    assert.equal(installed.directory, join(config.dataDir, 'pi'));
    assert.equal(installed.packages.length, 1);
    assert.equal(installed.packages[0]!.installed, true);
    assert.equal(resolve(installed.directory, installed.packages[0]!.source), source);
    await request(config.dataDir, '/resources', { action: 'install', source });
    assert.equal((await request<ResourceInfo>(config.dataDir, '/resources')).packages.length, 1);
    assert.equal((await new PiResources(config).list()).packages.length, 1);
    await request(config.dataDir, '/resources', { action: 'remove', source: installed.packages[0]!.source });
    assert.equal((await request<ResourceInfo>(config.dataDir, '/resources')).packages.length, 0);
    assert.equal(readFileSync(join(source, 'package.json'), 'utf8').includes('local-resource-fixture'), true);
  } finally { await app.close(); tmp.cleanup(); }
});

test('resource add uses Pi discovery, imports independent skills and leaves directories untouched on rejection', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const source = tmp.dir('外部做法/一个 PDF'), empty = tmp.dir('empty'), market = tmp.dir('market');
  const manifest = '---\nname: pdf\ndescription: Read a PDF.\n---\nExample with full body.\n';
  writeFileSync(join(source, 'SKILL.md'), manifest);
  writeFileSync(join(source, 'LICENSE'), 'fixture license');
  writeFileSync(join(tmp.dir('外部做法/一个 PDF/references'), 'notes.md'), 'reference');
  writeFileSync(join(tmp.dir('market/.claude-plugin'), 'marketplace.json'), '{}');
  writeFileSync(join(market, 'README.md'), 'plain non-Pi directory');
  const registeredMissing = join(tmp.root, 'already-gone');
  writeFileSync(join(tmp.dir('state/pi'), 'settings.json'), JSON.stringify({ packages: [registeredMissing] }));
  const app = await startServer(config, new ControlledFactory());
  try {
    const a = await request<{ message: string }>(config.dataDir, '/resources', { action: 'add', source: join(source, 'SKILL.md') });
    assert.deepEqual(a, { message: '已添加 Skill「pdf」' });
    await assert.rejects(request(config.dataDir, '/resources', { action: 'add', source }), /同名 Skill/);
    for (const path of [empty, market]) {
      await assert.rejects(request(config.dataDir, '/resources', { action: 'install', source: path }), /不是 Pi 包/);
    }
    const bad = join(tmp.root, 'manifest.txt');
    writeFileSync(bad, 'not extension code');
    await assert.rejects(request(config.dataDir, '/resources', { action: 'install', source: bad }), /不是 Pi 包/);
    const info = await request<ResourceInfo>(config.dataDir, '/resources');
    assert.equal(info.packages.length, 1);
    assert.equal(info.items.find(item => item.kind === 'package')?.status, 'missing');
    const skill = info.items.find(item => item.kind === 'skill')!;
    assert.deepEqual(skill, { id: 'skill:' + join(info.directory, 'skills', 'pdf', 'SKILL.md'), kind: 'skill', name: 'pdf',
      summary: 'Read a PDF.', source: join(info.directory, 'skills', 'pdf'), path: join(info.directory, 'skills', 'pdf', 'SKILL.md'),
      editable: true, status: 'ok' });
    const detail = await request(config.dataDir, '/resources/' + encodeURIComponent(skill.id));
    assert.deepEqual(detail, { ...skill, body: manifest });
    assert.equal(readFileSync(join(skill.source, 'references', 'notes.md'), 'utf8'), 'reference');
    assert.equal(readFileSync(join(skill.source, 'LICENSE'), 'utf8'), 'fixture license');
    await request(config.dataDir, '/resources', { action: 'remove', id: skill.id });
    assert.equal(existsSync(skill.source), false);
    assert.equal(readFileSync(join(source, 'SKILL.md'), 'utf8'), manifest);
  } finally { await app.close(); tmp.cleanup(); }
});

test('GitHub tree links import only the pinned skill directory from a sparse local Git fixture', async () => {
  const tmp = temporary(), cwd = tmp.dir('repo'), config = loadConfig(tmp.dir('state'));
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git('init', '--quiet');
    for (const name of ['pdf', 'xlsx', 'brand-guidelines']) {
      writeFileSync(join(tmp.dir('repo/skills/' + name), 'SKILL.md'), '---\nname: ' + name + '\ndescription: Fixture.\n---\nBody\n');
      writeFileSync(join(tmp.dir('repo/skills/' + name), 'LICENSE'), 'license');
    }
    writeFileSync(join(cwd, 'outside'), 'not a skill file');
    git('add', '.'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    const ref = git('rev-parse', 'HEAD');
    // Do not change Git config or contact GitHub. Only the child inherits this redirect.
    const override = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.' + pathToFileURL(cwd).href + '.insteadOf',
      GIT_CONFIG_VALUE_0: 'https://github.com/anthropics/skills.git', GIT_ALLOW_PROTOCOL: 'file' };
    const previous = Object.fromEntries(Object.keys(override).map(key => [key, process.env[key]]));
    Object.assign(process.env, override);
    try {
      const resources = new PiResources(config);
      for (const name of ['pdf', 'xlsx', 'brand-guidelines']) {
        assert.deepEqual(await resources.add('https://github.com/anthropics/skills/tree/' + ref + '/skills/' + name, false),
          { status: 200, message: '已添加 Skill「' + name + '」' });
      }
      const info = await resources.list();
      assert.deepEqual(info.items.map(item => item.name).sort(), ['brand-guidelines', 'pdf', 'xlsx']);
      assert.equal(existsSync(join(info.directory, 'skills', 'pdf', 'outside')), false);
      assert.equal(existsSync(join(info.directory, 'skills', 'pdf', 'LICENSE')), true);
    } finally {
      for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  } finally { tmp.cleanup(); }
});

test('background install persists fresh settings, exposes one row, and protects in-use npm packages', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new ControlledFactory(), pi = tmp.dir('state/pi');
  const script = join(tmp.root, 'installer.cjs'), started = join(tmp.root, 'started'), go = join(tmp.root, 'go');
  const outside = tmp.dir('native-added/prompts');
  writeFileSync(join(outside, 'native.md'), 'Native prompt.');
  const settings = join(pi, 'settings.json'), data = { npmCommand: [process.execPath, script] };
  writeFileSync(settings, JSON.stringify(data));
  writeFileSync(script, [
    "const fs = require('node:fs'), p = require('node:path');",
    "const [action, name, , prefix] = process.argv.slice(2);",
    "if (action === 'install') {",
    '  fs.appendFileSync(' + JSON.stringify(started) + ', "install\\n");',
    '  const timer = setInterval(() => { if (!fs.existsSync(' + JSON.stringify(go) + ')) return;',
    '    clearInterval(timer); const root = p.join(prefix, "node_modules", name);',
    '    fs.mkdirSync(p.join(root, "prompts"), {recursive:true});',
    '    fs.writeFileSync(p.join(root,"package.json"), JSON.stringify({ name, version:"1.0.0" }));',
    '    fs.writeFileSync(p.join(root,"prompts","slow.md"), "Slow fixture");',
    '  }, 5);',
    "} else if (action === 'uninstall') fs.rmSync(p.join(prefix,'node_modules',name),{recursive:true,force:true});",
  ].join('\n'));
  const app = await startServer(config, factory);
  const get = () => request<ResourceInfo>(config.dataDir, '/resources');
  const add = () => fetch('http://127.0.0.1:' + app.connection.port + '/resources', {
    headers: { authorization: 'Bearer ' + app.connection.token, 'content-type': 'application/json' },
    method: 'POST', body: JSON.stringify({ action: 'add', source: 'slow-fixture' }) });
  try {
    const first = await add();
    assert.equal(first.status, 202); assert.deepEqual(await first.json(), { message: '正在安装…', id: 'package:npm:slow-fixture' });
    await until(() => existsSync(started));
    assert.equal((await get()).items[0]?.status, 'installing');
    assert.equal((await get()).items[0]?.id, 'package:npm:slow-fixture');
    assert.deepEqual(await (await add()).json(), { message: '已在安装' });
    writeFileSync(settings, JSON.stringify({ ...data, packages: [resolve(outside, '..')], defaultThinkingLevel: 'high' }));
    writeFileSync(go, '');
    await until(() => JSON.parse(readFileSync(settings, 'utf8')).packages?.includes('npm:slow-fixture'));
    const listed = await get(), remote = listed.items.find(item => item.id === 'package:npm:slow-fixture')!;
    assert.equal(remote.status, 'ok'); assert.deepEqual(remote.contents?.prompts, ['slow']);
    assert.equal(readFileSync(started, 'utf8'), 'install\n');
    assert.equal(JSON.parse(readFileSync(settings, 'utf8')).defaultThinkingLevel, 'high');
    assert.equal(listed.packages.length, 2);
    const job = app.work.createSession('user', 'busy', tmp.dir('work'));
    await app.work.send(job.id, '请工作'); await until(() => factory.pending.has(job.id));
    await assert.rejects(request(config.dataDir, '/resources', { action: 'remove', id: remote.id }), /结束后再移除/);
    const local = listed.items.find(item => item.kind === 'package' && item.id !== remote.id)!;
    await request(config.dataDir, '/resources', { action: 'remove', id: local.id });
    assert.equal(factory.pending.has(job.id), true);
    factory.finish(job.id); await app.work.wait(job.id);
    await request(config.dataDir, '/resources', { action: 'remove', id: remote.id });
    assert.equal((await get()).items.length, 0);
  } finally {
    if (!existsSync(go)) writeFileSync(go, '');
    await app.close(); tmp.cleanup();
  }
});

test('package failures distinguish missing tools, versions, network and settings without echoing raw output', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), pi = tmp.dir('state/pi');
  const settings = join(pi, 'settings.json'), script = join(tmp.root, 'fail.cjs');
  writeFileSync(script, "const code = process.argv[2]; if (code !== 'root') { console.error(code + ' STDERR_SECRET_FIXTURE'); process.exitCode=1; }");
  const resources = new PiResources(config);
  try {
    writeFileSync(settings, JSON.stringify({ npmCommand: [join(tmp.root, 'missing-npm-executable')] }));
    await assert.rejects(resources.add('npm:missing-tool', false), /没有找到 npm/);
    for (const [marker, expected] of [['ETARGET', /指定版本/], ['ENOTFOUND', /网络或代理/]] as const) {
      writeFileSync(settings, JSON.stringify({ npmCommand: [process.execPath, script, marker] }));
      await assert.rejects(resources.add('npm:fixture', false), (error: Error) => {
        assert.match(error.message, expected);
        assert.doesNotMatch(error.message, /STDERR_SECRET_FIXTURE/);
        return true;
      });
    }
    const path = process.env.PATH;
    process.env.PATH = tmp.root;
    try { await assert.rejects(resources.add('git:https://github.com/anthropics/skills', false), /没有找到 Git/); }
    finally { process.env.PATH = path; }
    writeFileSync(settings, '{"headers": INVALID_PARSER_SECRET}');
    await assert.rejects(resources.list(), (error: Error) => {
      assert.ok(error.message.includes(settings)); assert.doesNotMatch(error.message, /PARSER_SECRET/);
      return true;
    });
  } finally { tmp.cleanup(); }
});


test('MCP JSON aliases, state changes and native check expose no arguments or credentials', { timeout: 20000 }, async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), factory = new ControlledFactory();
  const stdio = join(tmp.root, 'tools.cjs'), bad = join(tmp.root, 'broken.cjs');
  writeFileSync(stdio, [
    "require('node:readline').createInterface({input: process.stdin}).on('line', line => {",
    "  const m = JSON.parse(line); if (m.id === undefined) return;",
    "  process.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/message',params:{level:'info',data:process.env.PRIVATE}})+'\\n');",
    "  const msg = m.method === 'initialize' ? {protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'tools',version:'1'}}",
    "    : {tools:[{name:'read_fixture',inputSchema:{type:'object'}}]};",
    "  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,result:msg})+'\\n');",
    "});",
  ].join('\n'));
  writeFileSync(bad, "console.error(process.env.PRIVATE,process.argv[2]);process.exit(1);");
  const remote = createServer((incoming, response) => {
    incoming.resume();
    response.writeHead(400);
    response.end(String(incoming.headers['x-private']));
  });
  await new Promise<void>(resolve => remote.listen(0, '127.0.0.1', resolve));
  const addr = remote.address(); assert.ok(addr && typeof addr !== 'string');
  const app = await startServer(config, factory);
  const call = (action: string, id: string) => request<McpCheck>(config.dataDir, '/resources', { action, id });
  const add = (value: object) => request<{ message: string }>(config.dataDir, '/resources', { action: 'add', source: JSON.stringify(value) });
  try {
    const key = 'PRIVATE_ENV_TEST', arg = 'PRIVATE_ARG_TEST', header = 'PRIVATE_HEADER_TEST', query = 'PRIVATE_QUERY_TEST';
    assert.deepEqual(await add({ servers: { local: { command: process.execPath, args: [stdio, arg], env: { PRIVATE: key } } } }), { message: '已添加 MCP「local」' });
    await add({ mcpServers: { broken: { command: process.execPath, args: [bad, arg], env: { PRIVATE: key } } } });
    await add({ remote: { url: 'http://127.0.0.1:' + addr.port + '/mcp?key=' + query, headers: { 'X-Private': header, Authorization: 'Bearer ' + header } } });
    await assert.rejects(add({ local: { command: process.execPath } }), /同名/);
    await assert.rejects(add({ servers: { old: { type: 'sse', url: 'http://127.0.0.1/sse' } } }), /旧 SSE/);
    await assert.rejects(add({ servers: { bad: { command: '$' + '{input:command}' } } }), /输入变量/);
    await assert.rejects(request(config.dataDir, '/resources', { action: 'add', source: '[mcp_servers.demo]\ncommand = "local"' }), /TOML/);
    const info = await request<ResourceInfo>(config.dataDir, '/resources');
    assert.deepEqual(info.items.map(i => [i.id, i.status]), [['mcp:local', 'ok'], ['mcp:broken', 'ok'], ['mcp:remote', 'ok']]);
    assert.deepEqual(await call('check', 'mcp:local'), { status: 'connected', tools: ['read_fixture'] });
    const errors = await Promise.all([call('check', 'mcp:broken'), call('check', 'mcp:remote')]);
    assert.ok(errors.every(e => e.status === 'failed' && e.error && e.tools.length === 0));
    assert.doesNotMatch(JSON.stringify({ info, errors }), /PRIVATE_(ENV|ARG|HEADER|QUERY)_TEST|tools\.cjs|broken\.cjs/);
    assert.deepEqual(await call('disable', 'mcp:local'), { message: '已停用 MCP。' });
    assert.deepEqual(await call('check', 'mcp:local'), { status: 'disabled', tools: [] });
    assert.equal((await request<ResourceInfo>(config.dataDir, '/resources')).items.find(i => i.id === 'mcp:local')?.status, 'disabled');
    assert.deepEqual(await call('enable', 'mcp:local'), { message: '已启用 MCP。' });
    assert.equal(JSON.parse(readFileSync(info.mcpConfig, 'utf8')).mcpServers.local.enabled, true);
    assert.deepEqual(await call('remove', 'mcp:local'), { message: '已移除资源。' });
    await assert.rejects(call('check', 'mcp:local'), /找不到/);
  } finally {
    await app.close(); remote.closeAllConnections(); await new Promise<void>(resolve => remote.close(() => resolve())); tmp.cleanup();
  }
});

// A scripted model drives the real SDK and a real stdio MCP child. This verifies
// integration and lifecycle, not real-model task quality or arbitrary plugins.
test('two real Pi workers share skills, extension code and MCP config while keeping runtime state separate', { timeout: 30000 }, async () => {
  const tmp = temporary(), workspace = tmp.dir('project'), source = tmp.dir('resources');
  const config = { ...loadConfig(tmp.dir('state')), workspace,
    model: { provider: 'resource-fixture', model: 'fixture', apiKeyFile: 'api-key', baseUrl: '', api: 'openai-completions' as const,
      input: ['text' as const], reasoning: false, contextWindow: 32768, maxTokens: 4096 } };
  writeFileSync(join(config.dataDir, 'api-key'), 'fixture-key');
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'resource-fixture', version: '1.0.0', pi: { extensions: ['./extension.mjs'], skills: ['./skills'] } }));
  mkdirSync(join(source, 'skills', 'fixture'), { recursive: true });
  writeFileSync(join(source, 'skills', 'fixture', 'SKILL.md'), '---\nname: fixture\ndescription: Test shared resource loading\n---\nSKILL_BODY_MARKER\n');
  const shutdownLog = join(tmp.root, 'shutdown.txt');
  writeFileSync(join(source, 'extension.mjs'), `import { appendFileSync } from 'node:fs';
export default function(pi) {
  let calls = 0;
  pi.registerTool({ name: 'fixture_extension', label: 'Fixture', description: 'Test extension tool',
    parameters: { type: 'object', properties: {} },
    execute: async () => ({ content: [{ type: 'text', text: 'EXTENSION_CALL_' + (++calls) }], details: {} }) });
  pi.registerCommand('fixture-status', { description: 'Test command', handler: async () => {
    pi.sendMessage({ customType: 'fixture', content: 'EXTENSION_COMMAND_OK', display: true });
  }});
  pi.on('session_shutdown', () => appendFileSync(${JSON.stringify(shutdownLog)}, 'closed\\n'));
}`);
  const pidLog = join(tmp.root, 'mcp-pids.txt'), mcpScript = join(source, 'mcp.cjs');
  writeFileSync(mcpScript, `const { createInterface } = require('node:readline'); let calls = 0;
require('node:fs').appendFileSync(${JSON.stringify(pidLog)}, process.pid + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined) return;
  let result = {};
  if (m.method === 'initialize') result = { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
  if (m.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Test MCP tool', inputSchema: { type: 'object', properties: {} } }] };
  if (m.method === 'tools/call') result = { content: [{ type: 'text', text: 'MCP_TOOL_OK_' + (++calls) }] };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
});`);
  const resources = new PiResources(config);
  await resources.add(source, false);
  const settingsPath = join(resources.directory, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ ...JSON.parse(readFileSync(settingsPath, 'utf8')), defaultProjectTrust: 'never' }));
  writeFileSync((await resources.list()).mcpConfig, JSON.stringify({ mcpServers: { fixture: { command: process.execPath, args: [mcpScript], exposure: 'direct' } } }));
  // Project code isn't implicitly trusted; explicit shared installation is sufficient.
  mkdirSync(join(workspace, '.pi', 'extensions'), { recursive: true });
  writeFileSync(join(workspace, '.pi', 'extensions', 'untrusted.mjs'), "throw new Error('UNTRUSTED_PROJECT_EXTENSION');");
  type WireRequest = { messages: { role: string; content?: unknown }[]; tools?: { function: { name: string } }[] };
  const requests: WireRequest[] = [];
  let sequence = 0;
  function reply(response: ServerResponse, value: string | { name: string }) {
    const id = ++sequence;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const tool = typeof value !== 'string';
    const delta = tool ? { role: 'assistant', tool_calls: [{ index: 0, id: `call-${id}`, type: 'function', function: { name: value.name, arguments: '{}' } }] } : { role: 'assistant', content: value };
    for (const [item, finish_reason] of [[delta, null], [{}, tool ? 'tool_calls' : 'stop']]) response.write(`data: ${JSON.stringify({ id: `chatcmpl-${id}`, object: 'chat.completion.chunk', created: 1, model: 'fixture', choices: [{ index: 0, delta: item, finish_reason }] })}\n\n`);
    response.end('data: [DONE]\n\n');
  }
  const model = createServer((incoming, response) => { void (async () => {
    const chunks: Buffer[] = []; for await (const chunk of incoming) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireRequest;
    requests.push(input);
    const turn = input.messages.slice(input.messages.findLastIndex(item => item.role === 'user'));
    const content = JSON.stringify(turn);
    if (!content.includes('USE_RESOURCES')) reply(response, 'Fixture response');
    else if (!content.includes('EXTENSION_CALL_')) reply(response, { name: 'fixture_extension' });
    else if (!content.includes('MCP_TOOL_OK')) reply(response, { name: 'mcp__fixture__echo' });
    else reply(response, 'Resources used');
  })().catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => model.listen(0, '127.0.0.1', resolve));
  const address = model.address(); assert.ok(address && typeof address !== 'string');
  config.model.baseUrl = `http://127.0.0.1:${address.port}/v1`;
  writeFileSync(join(resources.directory, 'models.json'), JSON.stringify({ providers: { 'resource-fixture': {
    baseUrl: config.model.baseUrl, api: 'openai-completions', models: [{ id: 'other' }],
  } } }));
  const factory = new PiFactory(config);
  const work = new WorkService({ dataDir: config.dataDir, companionPrompt: 'MAIN_ONLY', factory, notifyCompanion: false });
  try {
    const tasks = [work.delegate('one', 'USE_RESOURCES', workspace), work.delegate('two', 'USE_RESOURCES', workspace)];
    await Promise.all(tasks.map(item => work.wait(item.sessionId)));
    for (const task of tasks) {
      const run = work.taskResult(task.id).run;
      assert.equal(run.status, 'returned', run.error);
      assert.match(await work.history(task.sessionId), /EXTENSION_CALL_1/);
      assert.doesNotMatch(await work.history(task.sessionId), /EXTENSION_CALL_2|MAIN_ONLY/);
      assert.match(await work.history(task.sessionId), /MCP_TOOL_OK/);
    }
    assert.ok(requests.every(item => !item.tools?.some(tool => tool.function.name === 'task_start')));
    assert.match(JSON.stringify(requests[0]), /Test shared resource loading/);
    assert.equal(JSON.stringify(requests[0]!.messages[0]).match(/Test shared resource loading/g)?.length, 1, 'shared resource is discovered once by Pi');
    assert.doesNotMatch(JSON.stringify(requests[0]), /SKILL_BODY_MARKER/);
    await work.selectModel(tasks[0]!.sessionId, { provider: 'resource-fixture', id: 'other' });
    await work.send(tasks[0]!.sessionId, 'USE_RESOURCES_AGAIN'); await work.wait(tasks[0]!.sessionId);
    assert.match(await work.history(tasks[0]!.sessionId), /EXTENSION_CALL_2/);
    assert.match(await work.history(tasks[0]!.sessionId), /MCP_TOOL_OK_2/);
    assert.equal(readFileSync(pidLog, 'utf8').trim().split('\n').length, 2, 'two workers retain their own MCP processes across turns');
    assert.equal(existsSync(shutdownLog), false, 'finishing a turn must not shut down extensions');
    await work.send(tasks[0]!.sessionId, '/skill:fixture'); await work.wait(tasks[0]!.sessionId);
    assert.match(JSON.stringify(requests.at(-1)), /SKILL_BODY_MARKER/);
    const command = await work.send(tasks[0]!.sessionId, '/fixture-status'); await work.wait(tasks[0]!.sessionId);
    assert.match(work.getRun(command.runId).result!, /EXTENSION_COMMAND_OK/);
    const freshSkill = tmp.dir('local/fresh');
    writeFileSync(join(freshSkill, 'SKILL.md'), '---\nname: fresh\ndescription: Newly added skill\n---\nFRESH_SKILL_BODY\n');
    const updated = new PiResources(config, changed => work.resourcesChanged(changed));
    const ref = work.getSession(tasks[0]!.sessionId).ref;
    await updated.add(freshSkill, false);
    await work.send(tasks[0]!.sessionId, 'USE_RESOURCES_AFTER_IMPORT'); await work.wait(tasks[0]!.sessionId);
    assert.match(JSON.stringify(requests.at(-1)!.messages[0]), /Newly added skill/);
    assert.match(JSON.stringify(requests.at(-1)!.messages.at(-1)), /MCP_TOOL_OK/);
    assert.equal(work.getSession(tasks[0]!.sessionId).ref, ref);
    const pids = readFileSync(pidLog, 'utf8');
    await work.send(tasks[0]!.sessionId, 'USE_RESOURCES_AFTER_REFRESH'); await work.wait(tasks[0]!.sessionId);
    assert.equal(readFileSync(pidLog, 'utf8'), pids, 'ordinary turns after the Skill refresh keep the MCP connection');
    const reloaded = await work.send(tasks[0]!.sessionId, '/reload'); await work.wait(tasks[0]!.sessionId);
    assert.equal(work.getRun(reloaded.runId).status, 'returned', work.getRun(reloaded.runId).error);
    await work.send(tasks[0]!.sessionId, '/skill:fresh'); await work.wait(tasks[0]!.sessionId);
    assert.match(JSON.stringify(requests.at(-1)), /FRESH_SKILL_BODY/);
    const listed = await resources.list();
    assert.equal(listed.packages.length, 1);
    await resources.change('remove', listed.items.find(item => item.kind === 'package')!.id);
    const afterRemove = await work.send(tasks[0]!.sessionId, 'AFTER_REMOVE'); await work.wait(tasks[0]!.sessionId);
    assert.equal(work.getRun(afterRemove.runId).status, 'returned', work.getRun(afterRemove.runId).error);
    assert.ok(!requests.at(-1)!.tools?.some(tool => tool.function.name === 'fixture_extension'));
    assert.doesNotMatch(JSON.stringify(requests.at(-1)!.messages[0]), /Test shared resource loading/);
    await work.close();
    assert.equal(readFileSync(shutdownLog, 'utf8').trim().split('\n').length, 4);
    for (const pid of readFileSync(pidLog, 'utf8').trim().split('\n').map(Number)) {
      assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, `MCP child ${pid} should close with its session`);
    }
  } finally {
    await work.close(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); tmp.cleanup();
  }
});

test('skills and packages switch off and on through Pi settings filters without touching files', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const resources = new PiResources(config);
  const skill = tmp.dir('toggle skill');
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: toggled\ndescription: Toggle fixture.\n---\nBody.\n');
  const pkg = tmp.dir('toggle package');
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'toggle-package', version: '1.0.0', pi: { skills: ['./skills'] } }));
  mkdirSync(join(pkg, 'skills', 'inner'), { recursive: true });
  writeFileSync(join(pkg, 'skills', 'inner', 'SKILL.md'), '---\nname: inner\ndescription: Package skill.\n---\nBody.\n');
  try {
    await resources.add(skill, false);
    await resources.add(pkg, false);
    const find = async () => {
      const { items } = await resources.list();
      return { skill: items.find(item => item.kind === 'skill' && item.name === 'toggled')!, pkg: items.find(item => item.kind === 'package')! };
    };
    const before = await find();
    assert.equal(before.skill.status, 'ok');
    assert.equal(before.pkg.status, 'ok');
    assert.equal(await resources.change('disable', before.skill.id), '已停用。');
    assert.equal(await resources.change('disable', before.pkg.id), '已停用。');
    const off = await find();
    assert.equal(off.skill.status, 'disabled');
    assert.equal(off.pkg.status, 'disabled');
    assert.equal(existsSync(before.skill.path!), true, 'disabling keeps the skill folder');
    const settingsPath = join(config.dataDir, 'pi', 'settings.json');
    const disabled = JSON.parse(readFileSync(settingsPath, 'utf8'));
    assert.deepEqual(disabled.packages[0].skills, []);
    assert.equal(await resources.change('enable', before.skill.id), '已启用。');
    assert.equal(await resources.change('enable', before.pkg.id), '已启用。');
    const on = await find();
    assert.equal(on.skill.status, 'ok');
    assert.equal(on.pkg.status, 'ok');
    const enabled = JSON.parse(readFileSync(settingsPath, 'utf8'));
    assert.equal(typeof enabled.packages[0], 'string', 'enabling restores the plain package entry');
    assert.equal((enabled.skills ?? []).some((entry: string) => entry.startsWith('-')), false);
    await assert.rejects(resources.change('disable', 'package:not-there'), /找不到此扩展包/);
  } finally { tmp.cleanup(); }
});

test('GitHub repository links list their Skills to pick, blob links import the folder, and real Pi packages install as packages', { timeout: 30000 }, async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const repo = (name: string, files: Record<string, string>) => {
    const cwd = tmp.dir('repos/' + name);
    for (const [file, text] of Object.entries(files)) { mkdirSync(join(cwd, file, '..'), { recursive: true }); writeFileSync(join(cwd, file), text); }
    const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '--quiet', '-b', 'main'); git('add', '.');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
    return cwd;
  };
  const skill = (name: string) => '---\nname: ' + name + '\ndescription: ' + name + ' fixture.\n---\nBody\n';
  const many = repo('many', { 'README.md': 'skills', 'skills/alpha/SKILL.md': skill('alpha'), 'skills/alpha/scripts/run.py': 'print(1)',
    'skills/alpha/nested/SKILL.md': skill('nested'), 'skills/beta/SKILL.md': skill('beta'), 'skills/gamma/SKILL.md': skill('gamma') });
  const one = repo('one', { 'README.md': 'one', 'tools/x.py': '', 'skills/solo/SKILL.md': skill('solo') });
  const none = repo('none', { 'README.md': 'nothing here' });
  const pkg = repo('pkg', { 'package.json': JSON.stringify({ name: 'pi-fixture', version: '1.0.0', pi: { skills: ['./skills'] } }), 'skills/packed/SKILL.md': skill('packed') });
  // Redirect only the child Git processes; nothing contacts GitHub or changes Git config.
  const names = ['many', 'one', 'none', 'pkg'];
  // Pi clones the package without the `.git` suffix; Git uses the longest matching prefix.
  const urls = [...names.map(name => [name, 'https://github.com/fixture/' + name + '.git']), ['pkg', 'https://github.com/fixture/pkg']];
  const override: Record<string, string> = { GIT_CONFIG_COUNT: String(urls.length), GIT_ALLOW_PROTOCOL: 'file' };
  urls.forEach(([name, url], i) => {
    override['GIT_CONFIG_KEY_' + i] = 'url.' + pathToFileURL(join(tmp.root, 'repos', name!)).href + '.insteadOf';
    override['GIT_CONFIG_VALUE_' + i] = url!;
  });
  const previous = Object.fromEntries(Object.keys(override).map(key => [key, process.env[key]]));
  Object.assign(process.env, override);
  try {
    const resources = new PiResources(config);
    // A repository with several Skills: nothing is copied until the user picks.
    const listed = await resources.add('https://github.com/fixture/many', true);
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.choose?.skills.map(skill => [skill.path, skill.name, skill.exists]),
      [['skills/alpha', 'alpha', false], ['skills/beta', 'beta', false], ['skills/gamma', 'gamma', false]]);
    assert.match(listed.choose!.commit, /^[0-9a-f]{40}$/);
    assert.deepEqual((await resources.list()).items.filter(item => item.kind === 'skill'), []);
    await assert.rejects(resources.add('https://github.com/fixture/many', false), /3 个 Skill：alpha、beta、gamma/);
    const picked = await resources.add('https://github.com/fixture/many', true, undefined, { commit: listed.choose!.commit, skills: ['skills/alpha', 'skills/gamma'] });
    assert.equal(picked.status, 202);
    assert.match(picked.id!, /^import:github:fixture\/many@/);
    assert.equal((await resources.list()).items.find(item => item.id === picked.id)?.status, 'installing');
    for (const deadline = Date.now() + 15000; (await resources.list()).items.some(item => item.id === picked.id);) {
      assert.ok(Date.now() < deadline, 'the background copy finishes');
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const skills = (await resources.list()).items.filter(item => item.kind === 'skill').map(item => item.name).sort();
    assert.deepEqual(skills, ['alpha', 'gamma']);
    assert.equal(existsSync(join(config.dataDir, 'pi', 'skills', 'alpha', 'scripts', 'run.py')), true);
    // Picking again marks names that are already there, and a clash is reported, not overwritten.
    const again = await resources.add('https://github.com/fixture/many/tree/main/skills', true);
    assert.deepEqual(again.choose?.skills.map(skill => skill.exists), [true, false, true]);
    assert.match((await resources.add('https://github.com/fixture/many', false, undefined, { commit: again.choose!.commit, skills: ['skills/alpha', 'skills/beta'] })).message,
      /^已添加 Skill「beta」；没有添加 「alpha」已有同名 Skill/);
    // One Skill in the whole repository, or a SKILL.md file link: imported directly.
    assert.deepEqual(await resources.add('https://github.com/fixture/one', false), { status: 200, message: '已添加 Skill「solo」' });
    await resources.change('remove', (await resources.list()).items.find(item => item.name === 'solo')!.id);
    assert.deepEqual(await resources.add('https://github.com/fixture/one/blob/main/skills/solo/SKILL.md', false), { status: 200, message: '已添加 Skill「solo」' });
    await assert.rejects(resources.add('https://github.com/fixture/one/blob/main/README.md', false), /SKILL\.md 或 Skill 目录/);
    await assert.rejects(resources.add('https://github.com/fixture/one/issues/1', false), /仓库、Skill 目录或 SKILL\.md/);
    await assert.rejects(resources.add('https://github.com/fixture/one/tree/main/missing', false), /没有这个路径/);
    await assert.rejects(resources.add('https://github.com/fixture/none', false), /没有找到 Skill，也不是 Pi 包/);
    // A repository with a Pi manifest stays a registered package.
    const installed = await resources.add('https://github.com/fixture/pkg', false);
    assert.match(installed.message, /^已安装「pkg」/);
    const pkgItem = (await resources.list()).items.find(item => item.kind === 'package')!;
    assert.equal(pkgItem.source, 'git:https://github.com/fixture/pkg');
    assert.deepEqual(pkgItem.contents?.skills, ['packed']);
  } finally {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    tmp.cleanup();
  }
});

test('removing a switched-off Skill clears its exclusion, zips are refused, package filters return, and duplicates are marked', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const resources = new PiResources(config);
  const skill = tmp.dir('again');
  writeFileSync(join(skill, 'SKILL.md'), '---\nname: again\ndescription: Again.\n---\nBody\n');
  const pkg = tmp.dir('filtered');
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'filtered', version: '1.0.0', pi: { skills: ['./skills'] } }));
  for (const name of ['again', 'other']) {
    mkdirSync(join(pkg, 'skills', name), { recursive: true });
    writeFileSync(join(pkg, 'skills', name, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Packed.\n---\nBody\n');
  }
  try {
    await resources.add(skill, false);
    const id = (await resources.list()).items.find(item => item.name === 'again')!.id;
    await resources.change('disable', id);
    await resources.change('remove', id);
    await resources.add(skill, false);
    assert.equal((await resources.list()).items.find(item => item.name === 'again')?.status, 'ok', 'added again, it is switched on');
    const zip = join(tmp.root, 'skill.zip');
    writeFileSync(zip, 'PK');
    await assert.rejects(resources.add(zip, false), /先解压 zip/);
    // The package brings a Skill with the same name as the standalone one.
    await resources.add(pkg, false);
    const settingsPath = join(config.dataDir, 'pi', 'settings.json');
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    const source = settings.packages[0];
    settings.packages[0] = { source, skills: ['skills/other'] };
    writeFileSync(settingsPath, JSON.stringify(settings));
    let items = (await resources.list()).items;
    assert.equal(items.find(item => item.kind === 'skill')?.duplicate, undefined, 'the filter leaves only "other" in the package');
    settings.packages[0] = source;
    writeFileSync(settingsPath, JSON.stringify(settings));
    items = (await resources.list()).items;
    assert.equal(items.find(item => item.kind === 'skill')?.duplicate, true);
    assert.equal(items.find(item => item.kind === 'package')?.duplicate, true);
    // A hand-written filter survives switching the package off and on.
    settings.packages[0] = { source, skills: ['skills/other'] };
    writeFileSync(settingsPath, JSON.stringify(settings));
    const pkgId = (await resources.list()).items.find(item => item.kind === 'package')!.id;
    await resources.change('disable', pkgId);
    assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')).packages[0].skills, []);
    await resources.change('enable', pkgId);
    assert.deepEqual(JSON.parse(readFileSync(settingsPath, 'utf8')).packages[0], { source, skills: ['skills/other'] });
  } finally { tmp.cleanup(); }
});
