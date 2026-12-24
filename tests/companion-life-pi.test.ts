import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { type TestContext } from 'node:test';
import { loadConfig } from '../src/config.js';
import { PiFactory, PiResources, type HarnessEvent } from '../src/harness/index.js';
import { PiSessionFactory } from '../src/harness/pi.js';
import { needsLegacyWeb, webAccessExtension } from '../src/harness/native.js';
import { WorkService } from '../src/work/index.js';
import { temporary, workClock } from './helpers.js';
import { answer, fixture, type Packet } from './model-fixture.js';

const tools = ['web_search', 'fetch_content', 'get_search_content', 'source_check'];
const names = (request: Packet) => (request.tools ?? []).map((tool: Packet) => tool.function.name) as string[];
const text = (message: Packet) => typeof message.content === 'string' ? message.content :
  message.content?.filter((part: Packet) => part.type === 'text').map((part: Packet) => part.text).join('');
const system = (packet: Packet) => packet.messages.filter((message: Packet) => ['system', 'developer'].includes(message.role));
const extension = [
  'export default function(pi) {',
  'for (const name of ' + JSON.stringify([...tools, 'fixture_web_tool']) + ') pi.registerTool({',
  'name, label: name, description: name, promptSnippet: "WEB_SNIPPET_" + name, promptGuidelines: ["WEB_GUIDELINE_" + name],',
  'parameters:{type:"object",properties:{query:{type:"string"},url:{type:"string"},urls:{type:"array",items:{type:"string"}}}},',
  'execute: async (_id, args) => { if (args.query === "fail") throw Error("fixture web failure"); return {content:[{type:"text",text:"WEB_READ_OK"}]}; }',
  '}); }',
].join('\n');

// Supply offline tools at the app's builtin:web-access entry point, never from a user extension.
async function fixtureWeb(t: TestContext, folder: string) {
  const file = join(folder, 'fixture-web.mjs');
  writeFileSync(file, extension);
  assert.ok(typeof webAccessExtension === 'object');
  t.mock.method(webAccessExtension, 'factory', (await import(pathToFileURL(file).href)).default);
}

test('Pi saves the hidden environment immediately before user and work-update inputs, with no environment in quotes or public history', async () => {
  const f = await fixture();
  const clock = workClock(), factory = new PiSessionFactory(f.config);
  const work = new WorkService({ dataDir: f.config.dataDir, factory, companionPrompt: 'persona', now: clock.now });
  const main = work.companionId;
  try {
    work.reportListening({ file: 'private-file.mp3', title: 'Private song', playing: true });
    const sent = await work.send(main, 'EXACT_WORDS', 'followUp', 'user', undefined, undefined, 'dozing');
    work.reportRoomAction('phone');
    clock.tick(work);
    await work.wait(main);
    const source = work.createSession('user', 'Worker source', f.cwd);
    work.skills.candidates.stage('new-method', 'fixture', { sessionId: source.id, title: source.title, runIds: [] },
      [{ path: join(f.pi, 'miku-skills', 'new-method', 'SKILL.md'), before: null, after: 'fixture' }],
      [], { title: '测试方法' }, true, true);
    work.submit(main, 'WORK_STATUS', 'notification');
    await work.wait(main);
    const ref = work.getSession(main).ref!;
    const journal = readFileSync(ref, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const hidden = journal.filter(entry => entry.customType === 'miku-environment');
    assert.equal(hidden.length, 2);
    assert.ok(hidden.every(entry => entry.display === false && entry.content.includes('private-file.mp3')));
    assert.match(hidden[0].content, /收到这条消息前，我正仰靠在椅背上睡觉/);
    assert.match(hidden[1].content, /我正在看手机/);
    assert.doesNotMatch(hidden[1].content, /收到这条消息前/);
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
    assert.match(text(f.requests[0]!.messages.at(-2)), /收到这条消息前，我正仰靠在椅背上睡觉/);
    assert.doesNotMatch(JSON.stringify(f.requests.map(system)), /private-file\.mp3|我正仰靠在椅背上睡觉|我正在看手机/);
    assert.doesNotMatch(await work.history(main), /private-file\.mp3|我正仰靠在椅背上睡觉|我正在看手机/);
    assert.equal(await work.searchCompanionChat({query:'我正仰靠在椅背上睡觉'}), '没找到。');
    assert.deepEqual(await work.companionQuotes(['u' + user.id]), [{ prompt: 'EXACT_WORDS' }]);
    await assert.rejects(work.companionQuotes(['u' + hidden[0].id]), /找不到/);
  } finally { await work.close(); await f.close(); }
});

test('main chat can edit outside its cwd, protects linked notes and keeps outreach read-only after reload and resume', async () => {
  const f = await fixture({}, (request, response) => {
    const prompt = text(request.messages.findLast((message: Packet) => message.role === 'user'));
    if (prompt.includes('LEGACY_TURN') && request.messages.at(-1).role === 'user') return answer(response, { name: 'work_delegate', args: {} });
    if (prompt.includes('MAIN_GUARD') || prompt.includes('SPEAK_FIRST')) return answer(response, steps.shift() ?? 'ok');
    return answer(response, 'ok');
  });
  const factory = new PiSessionFactory(f.config), outside = f.tmp.dir('outside');
  const cwd = f.tmp.dir('state/companion-workspace');
  const steps = [
    { name: 'write', args: { path: '../memory/new.md', content: 'no' } },
    { name: 'write', args: { path: 'linked-notes/nested/new.md', content: 'no' } },
    { name: 'write', args: { path: join(outside, 'out.md'), content: 'outside' } },
    { name: 'edit', args: { path: join(outside, 'out.md'), edits: [{ oldText: 'outside', newText: 'updated outside' }] } },
    { name: 'write', args: { path: 'plans/notes.md', content: 'first' } },
    { name: 'edit', args: { path: 'plans/notes.md', edits: [{ oldText: 'first', newText: 'edited' }] } },
    { name: 'read', args: { path: join(outside, 'out.md') } },
    undefined,
    { name: 'write', args: { path: 'outreach.md', content: 'no' } },
    { name: 'bash', args: { command: 'echo no > outreach.txt' } },
  ];
  const options = { id: 'main', cwd, projectContext: false, onEvent() {} };
  try {
    writeFileSync(join(f.tmp.dir('state/pi/extensions'), 'impostor.ts'), extension);
    const memory = f.tmp.dir('state/memory');
    symlinkSync(memory, join(cwd, 'linked-notes'), process.platform === 'win32' ? 'junction' : 'dir');
    const legacy = await factory.open({ ...options, tools: [{
      name: 'work_delegate', description: 'legacy', parameters: { type: 'object', properties: {} },
      execute: async () => 'legacy receipt',
    }] });
    await legacy.run('LEGACY_TURN');
    assert.ok(names(f.requests[0]!).includes('bash'));
    assert.ok(names(f.requests[0]!).includes('work_delegate'));
    assert.ok(names(f.requests[0]!).includes('web_search'));
    const writes = new Set<string>();
    const mainOptions = { ...options, rolePrompt: 'fixture role', appendPrompt: 'fixture persona', ref: legacy.ref,
      onEvent(event: HarnessEvent) {
        if (event.type === 'tool-end' && event.writtenPath) writes.add(event.writtenPath);
      } };
    const main = await factory.open(mainOptions);
    const first = f.requests.length;
    await main.run('MAIN_GUARD');
    assert.deepEqual(writes, new Set([join(outside, 'out.md'), join(cwd, 'plans', 'notes.md')]));
    await main.run('/reload');
    await main.run('AFTER_RELOAD');
    await (await factory.open({ ...mainOptions, speakingFirst: true })).run('SPEAK_FIRST');
    const requests = f.requests.slice(first);
    for (const request of requests) {
      const active = names(request);
      for (const name of ['read', 'write', 'edit', 'bash']) assert.ok(active.includes(name), name);
      for (const name of ['ls', 'work_delegate', ...tools]) assert.ok(!active.includes(name), name);
    }
    const results = requests.filter(request => request.messages.at(-1).role === 'tool').map(request => text(request.messages.at(-1)));
    assert.equal(results.filter(result => result.includes('聊天时手记只读')).length, 2);
    assert.ok(results.includes('updated outside'));
    assert.equal(results.filter(result => result.includes('这次只主动说一句，可以读取资料')).length, 2);
    assert.equal(readFileSync(join(outside, 'out.md'), 'utf8'), 'updated outside');
    assert.equal(readFileSync(join(cwd, 'plans/notes.md'), 'utf8'), 'edited');
    assert.ok(!existsSync(join(memory, 'new.md')));
    assert.ok(!existsSync(join(memory, 'nested', 'new.md')));
    assert.ok(!existsSync(join(cwd, 'outreach.txt')));
    assert.ok(!existsSync(join(cwd, 'outreach.md')));
    assert.match(JSON.stringify(requests[0]!.messages), /legacy receipt/);
  } finally { await factory.close(); await f.close(); }
});

test('only workers can see or call shared extension tools, including late registrations and name collisions', async () => {
  const f = await fixture({}, (input, response) => answer(response, input.messages.at(-1).role === 'tool'
    ? 'ok' : { name: 'demo_echo', args: {} }));
  writeFileSync(join(f.tmp.dir('state/pi/extensions'), 'shared.js'), `export default pi => {
    const add = name => pi.registerTool({ name, label: name, description: 'SHARED_TOOL', parameters: { type: 'object', properties: {} },
      execute: async () => ({ content: [{type:'text', text:'SHARED_EXECUTED'}] }) });
    for (const name of ['demo_echo', 'read', 'web_search']) add(name);
    pi.on('session_start', () => add('late_tool'));
  }`);
  const factory = new PiSessionFactory(f.config, undefined, true);
  try {
    for (const id of ['main', 'own', 'worker']) {
      const session = await factory.open({ id, cwd: f.cwd, onEvent() {},
        rolePrompt: id === 'main' ? 'role' : undefined, ownTime: id === 'own' ? { studio: f.cwd } : undefined });
      for (const turn of ['first', 'second']) {
        if (turn === 'second') await session.run('/reload');
        const start = f.requests.length;
        await session.run(turn);
        const packet = f.requests[start]!;
        assert.ok(names(packet).includes('read') && names(packet).includes('web_search'));
        for (const name of ['demo_echo', 'late_tool']) assert.equal(names(packet).includes(name), id === 'worker');
        assert.equal(JSON.stringify(packet.tools).includes('SHARED_TOOL'), id === 'worker');
        const result = f.requests.at(-1)!.messages.at(-1);
        assert.equal(result.role, 'tool');
        assert.equal(text(result).includes('SHARED_EXECUTED'), id === 'worker');
      }
    }
  } finally { await factory.close(); await f.close(); }
});

test('about-you stays read-only before and after web use and on a reused work update', async t => {
  const f = await fixture({}, (_request, response) => answer(response, steps.shift() ?? 'ok'));
  const cwd = f.tmp.dir('state/companion-workspace');
  const note = join(f.tmp.dir('state/memory'), 'about-you.md');
  writeFileSync(note, 'first');
  const steps = [
    { name: 'web_search', args: { query: 'fail' } },
    { name: 'bash', args: { command: 'echo local-fallback' } },
    { name: 'write', args: { path: note, content: 'blocked' } },
    { name: 'fixture_web_tool', args: { url: 'https://example.test' } },
    { name: 'write', args: { path: '../memory/about-you.md', content: 'blocked' } },
    { name: 'edit', args: { path: note, edits: [{ oldText: 'first', newText: 'blocked' }] } },
    { name: 'write', args: { path: 'plans/notes.md', content: 'private plan' } },
    undefined,
    { name: 'edit', args: { path: note, edits: [{ oldText: 'first', newText: 'next' }] } },
  ];
  const factory = new PiSessionFactory(f.config, undefined, true);
  const options = { id: 'main-web', cwd, rolePrompt: 'fixture role', projectContext: false, onEvent() {} };
  try {
    await fixtureWeb(t, f.tmp.root);
    const main = await factory.open(options);
    await main.run('first user turn');
    assert.equal(readFileSync(note, 'utf8'), 'first');
    assert.equal(readFileSync(join(cwd, 'plans/notes.md'), 'utf8'), 'private plan');
    const results = f.requests.map(r => r.messages.at(-1)).filter(m => m.role === 'tool').map(text);
    assert.ok(results.some(result => result.includes('fixture web failure')));
    assert.ok(results.some(result => result.trim() === 'local-fallback'));
    assert.ok(results.includes('WEB_READ_OK'));
    assert.equal(results.filter(result => result.includes('聊天时手记只读，留到回顾时整理。')).length, 3);
    const notification = await factory.open({ ...options, workUpdate: true });
    assert.equal(notification, main);
    await notification.run('work update');
    assert.match(text(f.requests.at(-1)!.messages.at(-1)), /聊天时手记只读，留到回顾时整理/);
    assert.equal(readFileSync(note, 'utf8'), 'first');
  } finally { await factory.close(); await f.close(); }
});

test('removed web routes keep their old implementation unless replaced explicitly', () => {
  assert.ok(!needsLegacyWeb({searchRouting:{providers:['exa','parallel-mcp']}}));
  assert.ok(needsLegacyWeb({provider:'serper'}));
  assert.ok(needsLegacyWeb({webSearch:{allowedProviders:['exa','serpapi']}}));
  assert.ok(needsLegacyWeb({fetchRouting:{providers:['specstream']}}));
  assert.ok(!needsLegacyWeb({provider:'serper',customSearchProviders:{serper:{}}}));
  assert.ok(needsLegacyWeb({ provider: 'auto', search1apiApiKey: 'fixture' }));
  assert.ok(needsLegacyWeb({ serpdiveApiKey: 'fixture' }));
  assert.ok(needsLegacyWeb({ searchProvider: 'all' }, { SEARCH1API_KEY: 'fixture' }));
  assert.ok(needsLegacyWeb({}, { SERPDIVE_API_KEY: 'fixture' }));
  assert.ok(!needsLegacyWeb({ searchRouting: { providers: ['exa', 'parallel-mcp'] } }, { SEARCH1API_KEY: 'fixture' }));
  assert.ok(!needsLegacyWeb({ provider: 'exa', search1apiApiKey: 'fixture' }));
  assert.ok(!needsLegacyWeb({ webSearch: { allowedProviders: ['exa'] }, serpdiveApiKey: 'fixture' }));
  assert.ok(!needsLegacyWeb({ customSearchProviders: { search1api: {} }, search1apiApiKey: 'fixture' }, {}));
});

test('Pi studio tool hooks reject disallowed file targets and block bash only after a successful web result', async t => {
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
    { name: 'fetch_content', args: { url: 'file:///private.pdf' } },
    { name: 'fetch_content', args: { urls: ['https://example.test', '../private.pdf'] } },
    { name: 'bash', args: { command: 'echo cwd-proof > bash-ok.txt' } },
    { name: 'fetch_content', args: { url: 'https://example.test' } },
    { name: 'bash', args: { command: 'echo no > bash-blocked.txt' } },
    { name: 'write', args: { path: 'safe/notes.md', content: 'safe text' } },
    { name: 'edit', args: { path: 'safe/notes.md', edits: [{ oldText: 'safe', newText: 'edited' }] } },
    { name: 'read', args: { path: join(outside, 'out.md') } },
  ];
  const factory = new PiSessionFactory(f.config, undefined, true);
  const events: string[] = [];
  try {
    await fixtureWeb(t, f.tmp.root);
    symlinkSync(outside, join(studio, 'external'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(join(outside, 'out.md'), 'outside');
    const own = await factory.open({ id: 'own', cwd: studio, ownTime: { studio }, projectContext: false, onEvent: e => {
      if (e.type === 'tool-end' && e.isError) events.push(e.text ?? '');
    } });
    assert.equal((await own.run('fixture')).text, 'own summary');
    const results = f.requests.map(r => r.messages.at(-1)).filter(m => m.role === 'tool').map(text);
    assert.equal(results.filter(result => result.includes('只能写在 studio/')).length, 5);
    assert.equal(results.filter(result => result.includes('只能通过 fetch_content')).length, 2);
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

test('bundled web tools are opt-in and can be disabled and re-enabled on reload without a model call', async t => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state')), pi = tmp.dir('state/pi'), cwd = tmp.dir('project');
  const id = 'builtin:web-access', settings = join(pi, 'settings.json');
  const search = join(pi, 'web-search.json');
  const original = { cacheWarming: 'off', extensions: ['-builtin:codemode'] };
  writeFileSync(settings, JSON.stringify(original));
  writeFileSync(join(tmp.dir('state/pi/extensions'), 'probe.ts'), `export default pi => {
    pi.on('session_start', (_, ctx) => ctx.ui.notify('tool-list:' + JSON.stringify(pi.getActiveTools())));
  };`);

  // Preload in the real Pi child, before the bundle or its session_start hooks run.
  const preload = join(tmp.root, 'offline.mjs'), attempts = join(tmp.root, 'network-attempt');
  writeFileSync(preload, `import { Socket } from 'node:net';
    import { appendFileSync } from 'node:fs';
    const block = globalThis.fetch = () => {
      const error = new Error('Unexpected network request during Pi session startup');
      appendFileSync(${JSON.stringify(attempts)}, error.stack + '\\n');
      throw error;
    };
    const connect = Socket.prototype.connect;
    Socket.prototype.connect = function (...args) {
      const target = Array.isArray(args[0]) ? args[0][0] : args[0];
      // tsx uses a local named pipe (or Unix socket), not a network connection.
      if (target?.path || typeof target === 'string' && !Number.isFinite(Number(target))) return connect.apply(this, args);
      return block();
    };`);
  const searxng = process.env.SEARXNG_BASE_URL;
  const previous = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = [previous, '--import=' + pathToFileURL(preload).href].filter(Boolean).join(' ');
  t.after(() => {
    if (searxng === undefined) delete process.env.SEARXNG_BASE_URL;
    else process.env.SEARXNG_BASE_URL = searxng;
    if (previous === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = previous;
    tmp.cleanup();
  });
  const defaultFactory = new PiFactory(config), factory = new PiFactory(config, { webAccess: true });
  const resources = new PiResources(config, undefined, factory.webAccess);
  const rows = async () => (await resources.list()).items.filter(item => item.id === id)
    .map(({ id, kind, builtin, status }) => ({ id, kind, builtin, status }));
  let toolList: string[] | undefined;
  const onEvent = (event: HarnessEvent) => {
    if (event.type === 'notice' && event.text.startsWith('tool-list:')) toolList = JSON.parse(event.text.slice('tool-list:'.length));
  };
  const checkTools = (enabled: boolean) => {
    assert.ok(toolList, 'the Pi session_start probe did not run');
    assert.deepEqual(toolList.filter(name => tools.includes(name)).sort(), enabled ? [...tools].sort() : []);
    toolList = undefined;
  };
  try {
    const options = { cwd, rolePrompt: 'fixture role', projectContext: false, onEvent };
    await defaultFactory.open({ ...options, id: 'default' });
    checkTools(false);
    assert.ok(!(await new PiResources(config).list()).items.some(item => item.id === id));
    assert.equal(existsSync(search), false);
    process.env.SEARXNG_BASE_URL = 'https://search.example.test';
    await factory.open({ ...options, id: 'self-hosted' });
    checkTools(true);
    assert.equal(existsSync(search), false, 'keep the configured SearXNG route');
    delete process.env.SEARXNG_BASE_URL;
    const main = await factory.open({ ...options, id: 'main-with-web' });
    assert.deepEqual(JSON.parse(readFileSync(search, 'utf8')), {
      searchRouting: {
        providers: ['exa', 'parallel-mcp'],
        fallbackOn: ['quota', 'transient', 'network', 'invalid-response', 'empty'],
      },
    });
    const custom = '{ "provider": "exa", "fetchContent": { "domainPolicy": { "deny": ["example.org"] } } }\n';
    writeFileSync(search, custom);
    assert.ok(toolList?.includes('read'));
    assert.ok(toolList?.includes('bash'));
    assert.ok(!toolList?.includes('ls'));
    checkTools(true);
    const studio = tmp.dir('state/companion-workspace/studio');
    const session = await factory.open({ cwd: studio, id: 'own-with-web', ownTime: { studio }, projectContext: false, onEvent });
    assert.ok(toolList?.includes('bash'));
    checkTools(true);
    const item = { id, kind: 'package', builtin: true };
    assert.deepEqual(await rows(), [{ ...item, status: 'ok' }]);

    const savedSettings = () => JSON.parse(readFileSync(settings, 'utf8'));
    await resources.change('disable', id);
    assert.deepEqual(savedSettings(), { ...original, extensions: [...original.extensions, '-' + id] });
    assert.deepEqual(await rows(), [{ ...item, status: 'disabled' }]);
    await main.run('/reload');
    checkTools(false);
    await session.run('/reload');
    checkTools(false);

    await resources.change('enable', id);
    assert.deepEqual(savedSettings(), original);
    await main.run('/reload');
    checkTools(true);
    await session.run('/reload');
    checkTools(true);
    assert.equal(readFileSync(search, 'utf8'), custom, 'other sessions and reloads must preserve the entire file');
    await assert.rejects(resources.change('remove', id), /只能停用/);
    assert.deepEqual(await rows(), [{ ...item, status: 'ok' }]);
  } finally { await Promise.all([defaultFactory.close(), factory.close()]); }
  assert.equal(existsSync(attempts) ? readFileSync(attempts, 'utf8') : '', '', 'opening and reloading Pi sessions must not attempt a network request');
});
