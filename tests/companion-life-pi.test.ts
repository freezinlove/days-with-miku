import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { request } from '../src/client.js';
import { loadConfig } from '../src/config.js';
import { PiSessionFactory } from '../src/harness/pi.js';
import { startServer } from '../src/server.js';
import { WorkService, type WorkEvent } from '../src/work/index.js';
import type { ResourceInfo } from '../src/protocol.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';
import { answer, fixture, type Packet } from './model-fixture.js';

const tools = ['web_search', 'fetch_content', 'get_search_content', 'source_check'];
const names = (request: Packet) => (request.tools ?? []).map((tool: Packet) => tool.function.name) as string[];
const text = (message: Packet) => typeof message.content === 'string' ? message.content :
  message.content?.filter((part: Packet) => part.type === 'text').map((part: Packet) => part.text).join('');
const system = (packet: Packet) => packet.messages.filter((message: Packet) => ['system', 'developer'].includes(message.role));
const extension = [
  'export default function(pi) {',
  'for (const name of ' + JSON.stringify(tools) + ') pi.registerTool({',
  'name, label: name, description: name, promptSnippet: "WEB_SNIPPET_" + name, promptGuidelines: ["WEB_GUIDELINE_" + name],',
  'parameters:{type:"object",properties:{query:{type:"string"},url:{type:"string"}}},',
  'execute: async (_id, args) => { if (args.query === "fail") throw Error("fixture web failure"); return {content:[{type:"text",text:"WEB_READ_OK"}]}; }',
  '}); }',
].join('\n');

function addExtension(pi: string) {
  const dir = join(pi, 'extensions');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'web.ts'), extension);
}

test('Pi saves the hidden environment immediately before user and work-update inputs, with no environment in quotes or public history', async () => {
  const f = await fixture();
  const clock = workClock(), factory = new PiSessionFactory(f.config);
  const work = new WorkService({ dataDir: f.config.dataDir, factory, companionPrompt: 'persona', now: clock.now });
  const main = work.companionId;
  try {
    work.reportListening({ file: 'private-file.mp3', title: 'Private song', playing: true });
    const sent = await work.send(main, 'EXACT_WORDS');
    clock.tick(work);
    await work.wait(main);
    const source = work.createSession('user', 'Worker source', f.cwd);
    work.skills.candidates.stage('new-method', 'fixture', { sessionId: source.id, title: source.title, runIds: [] },
      [{ path: join(f.pi, 'skills', 'new-method', 'SKILL.md'), before: null, after: 'fixture' }],
      [], { title: '测试方法' }, true, true);
    work.submit(main, 'WORK_STATUS', 'notification');
    await work.wait(main);
    const ref = work.getSession(main).ref!;
    const journal = readFileSync(ref, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const hidden = journal.filter(entry => entry.customType === 'miku-environment');
    assert.equal(hidden.length, 2);
    assert.ok(hidden.every(entry => entry.display === false && entry.content.includes('private-file.mp3')));
    const user = journal.find(entry => entry.message?.role === 'user');
    const workUpdate = journal.find(entry => entry.customType === 'miku-work-update');
    const turns = journal.filter(entry => entry.type === 'custom_message' || entry.message?.role === 'user');
    assert.equal(turns[turns.indexOf(user) - 1].id, hidden[0].id);
    assert.equal(turns[turns.indexOf(workUpdate) - 1].id, hidden[1].id);
    assert.equal(work.getRun(sent.runId).input, 'EXACT_WORDS');
    assert.match(text(f.requests[0]!.messages.at(-2)), /private-file\.mp3/);
    assert.match(text(f.requests[0]!.messages.at(-1)), /\[u\S+\] EXACT_WORDS/);
    assert.match(text(f.requests[1]!.messages.at(-2)), /private-file\.mp3/);
    assert.match(hidden[1].content, /新的做法：「测试方法」等对方确认/);
    assert.doesNotMatch(hidden[0].content, /测试方法/);
    assert.equal(text(f.requests[1]!.messages.at(-1)), 'WORK_STATUS');
    assert.ok(!JSON.stringify(f.requests.map(system)).includes('private-file.mp3'));
    assert.ok(!(await work.history(main)).includes('private-file.mp3'));
    assert.deepEqual(await work.companionQuotes(['u' + user.id]), [{ prompt: 'EXACT_WORDS' }]);
    await assert.rejects(work.companionQuotes(['u' + hidden[0].id]), /找不到/);
  } finally { await work.close(); await f.close(); }
});

test('main chat has web tools like other sessions, with no bash guard, while speaking first stays read-only', async () => {
  let n = 0;
  const f = await fixture({}, (_input, response) => {
    if (++n === 2 || n === 5) return answer(response, { name: 'web_search', args: { query: 'fixture' } });
    if (n === 3) return answer(response, { name: 'bash', args: { command: 'echo main > main-bash.txt' } });
    return answer(response, 'ok');
  });
  const factory = new PiSessionFactory(f.config);
  const mainOptions = { id: 'main', cwd: f.cwd, rolePrompt: 'fixture role', appendPrompt: 'fixture persona',
    projectContext: false, onEvent() {} };
  try {
    const before = await factory.open(mainOptions);
    await before.run('before');
    addExtension(f.pi);
    await before.run('/reload');
    await before.run('after');
    await (await factory.open({ ...mainOptions, ref: before.ref, speakingFirst: true })).run('speaking first');
    const studio = f.tmp.dir('state/companion-workspace/studio');
    const own = await factory.open({ id: 'studio', cwd: studio, ownTime: { studio }, projectContext: false, appendPrompt: 'fixture own time', onEvent() {} });
    await own.run('own');
    const worker = await factory.open({ id: 'worker', cwd: f.cwd, onEvent() {} });
    await worker.run('worker');
    const [first, second, afterWeb, afterBash, speaking, blocked, studioRun, workerRun] = f.requests;
    assert.ok(first && second && afterWeb && afterBash && speaking && blocked && studioRun && workerRun);
    assert.deepEqual(names(first), names(second).filter(name => !tools.includes(name)));
    assert.deepEqual(names(speaking), names(second));
    assert.deepEqual(system(speaking), system(second));
    for (const name of tools) {
      assert.ok(names(second).includes(name));
      assert.ok(names(studioRun).includes(name));
      assert.ok(names(workerRun).includes(name));
    }
    assert.match(JSON.stringify(workerRun), /WEB_SNIPPET_web_search/);
    assert.match(text(afterWeb.messages.at(-1)), /WEB_READ_OK/);
    assert.match(readFileSync(join(f.cwd, 'main-bash.txt'), 'utf8'), /main/);
    assert.match(text(blocked.messages.at(-1)), /这次只主动说一句，可以读取资料/);
  } finally { await factory.close(); await f.close(); }
});

test('Pi studio tool hooks reject disallowed file targets and block bash only after a successful web result', async () => {
  const f = await fixture({}, (_input, response) => {
    const call = steps.shift();
    answer(response, call ?? 'own summary');
  });
  const studio = f.tmp.dir('state/companion-workspace/studio');
  const outside = f.tmp.dir('outside');
  const steps = [
    { name: 'write', args: { path: '../escape.md', content: 'no' } },
    { name: 'write', args: { path: '作品/notes.md', content: 'no' } },
    { name: 'write', args: { path: 'external/sub/file.md', content: 'no' } },
    { name: 'edit', args: { path: join(outside, 'out.md'), edits: [{ oldText: 'outside', newText: 'bad' }] } },
    { name: 'edit', args: { path: '../memory/self.md', edits: [{ oldText: 'outside', newText: 'bad' }] } },
    { name: 'web_search', args: { query: 'fail' } },
    { name: 'bash', args: { command: 'echo cwd-proof > bash-ok.txt' } },
    { name: 'fetch_content', args: { url: 'https://example.test' } },
    { name: 'bash', args: { command: 'echo no > bash-blocked.txt' } },
    { name: 'write', args: { path: 'safe/notes.md', content: 'safe text' } },
    { name: 'edit', args: { path: 'safe/notes.md', edits: [{ oldText: 'safe', newText: 'edited' }] } },
    { name: 'read', args: { path: join(outside, 'out.md') } },
  ];
  const factory = new PiSessionFactory(f.config);
  const events: string[] = [];
  try {
    addExtension(f.pi);
    symlinkSync(outside, join(studio, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(outside, 'out.md'), 'outside');
    const own = await factory.open({ id: 'own', cwd: studio, ownTime: { studio }, projectContext: false, onEvent: e => {
      if (e.type === 'tool-end' && e.isError) events.push(e.text ?? '');
    } });
    assert.equal((await own.run('fixture')).text, 'own summary');
    const results = f.requests.map(r => r.messages.at(-1)).filter(m => m.role === 'tool').map(text);
    assert.equal(results.filter(result => result.includes('只能写在 studio/')).length, 5);
    assert.ok(results.some(result => result.includes('读过网页后，这一次不能再用 bash')));
    assert.ok(results.some(result => result.includes('fixture web failure')));
    assert.ok(results.some(result => result.includes('WEB_READ_OK')));
    assert.equal(readFileSync(join(outside, 'out.md'), 'utf8'), 'outside');
    assert.ok(!existsSync(join(outside, 'sub', 'file.md')));
    assert.ok(!existsSync(join(studio, 'bash-blocked.txt')));
    assert.match(readFileSync(join(studio, 'bash-ok.txt'), 'utf8'), /cwd-proof/);
    assert.equal(readFileSync(join(studio, 'safe', 'notes.md'), 'utf8'), 'edited text');
    assert.ok(events.length >= 6);
  } finally { await factory.close(); await f.close(); }
});

test('backend auto-install uses real Pi resource handling, failure is nonblocking, and removal opts out', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), pi = tmp.dir('state/pi');
  const marker = join(config.dataDir, 'pi-web-access.uninstalled');
  const script = join(tmp.root, 'npm.cjs'), attempts = join(tmp.root, 'attempts'), fail = join(tmp.root, 'fail');
  writeFileSync(fail, '');
  writeFileSync(join(pi, 'settings.json'), JSON.stringify({ npmCommand: [process.execPath, script] }));
  writeFileSync(script, [
    "const fs = require('node:fs'), p = require('node:path');",
    "const [action, spec, , prefix] = process.argv.slice(2);",
    "const root = p.join(prefix, 'node_modules', 'pi-web-access');",
    'if (action === "install") {',
    '  fs.appendFileSync(' + JSON.stringify(attempts) + ', spec + "\\n");',
    '  if (fs.existsSync(' + JSON.stringify(fail) + ')) { console.error("ENOTFOUND"); process.exit(1); }',
    '  fs.mkdirSync(p.join(root,"extensions"), {recursive:true});',
    '  fs.writeFileSync(p.join(root,"package.json"), JSON.stringify({name:"pi-web-access",version:"0.48.0"}));',
    '  fs.writeFileSync(p.join(root,"extensions","web.ts"), ' + JSON.stringify(extension) + ');',
    '} else if (action === "uninstall") fs.rmSync(root, {recursive:true,force:true});',
  ].join('\n'));
  const open = () => startServer(config, new ControlledFactory(), undefined, { autoWebAccess: true });
  let app = await open();
  const list = () => request<ResourceInfo>(config.dataDir, '/resources');
  try {
    const events: WorkEvent[] = [];
    app.work.subscribe(event => events.push(event));
    assert.deepEqual(await request(config.dataDir, '/health'), { status: 'ready', companionId: app.work.companionId });
    await until(() => events.some(e => e.type === 'notice' && e.text?.includes('联网扩展没装上，下次启动会再试')));
    assert.equal(events.filter(e => e.text?.includes('联网扩展没装上')).length, 1);
    await app.close();
    const { unlinkSync } = await import('node:fs'); unlinkSync(fail);
    app = await open();
    const settings = join(pi, 'settings.json');
    await until(() => readFileSync(settings, 'utf8').includes('npm:pi-web-access@0.48.0'));
    await app.close(); app = await open();
    const listed = await list();
    assert.equal(listed.packages.length, 1);
    assert.equal(listed.packages[0]!.installed, true);
    const installed = listed.items.find(item => item.kind === 'package')!;
    await request(config.dataDir, '/resources', { action: 'remove', id: installed.id });
    assert.ok(existsSync(marker));
    await app.close(); app = await open();
    assert.equal((await list()).packages.length, 0);
    assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['pi-web-access@0.48.0', 'pi-web-access@0.48.0']);
  } finally { await app.close(); tmp.cleanup(); }
});
