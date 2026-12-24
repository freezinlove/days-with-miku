import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { appendFileSync, existsSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../src/config.js';
import { events, request } from '../src/client.js';
import { WorkService } from '../src/work/index.js';
import { startServer } from '../src/server.js';
import { Candidates, foregroundSkillGuidance, SkillReview, skillReviewDelegationNote, skillReviewFocus, skillReviewPrompt, skillReviewToolNotice } from '../src/skills/index.js';
import { PiFactory } from '../src/harness/index.js';
import type { ServerEvent, SessionRecord, SkillsOverview, SkillsSettings } from '../src/protocol.js';
import { fixture, answer, type Packet } from './model-fixture.js';
import { ControlledFactory, temporary, until, workClock } from './helpers.js';

const original = '---\nname: export-report\ndescription: Export reports.\n---\nWrite the report.\n';
const source = { sessionId: 'work', title: '导出', runIds: ['one'] };
const isForkReview = (packet: Packet) => packet.messages.some((m: Packet) => m.role === 'user' && JSON.stringify(m.content).includes(skillReviewToolNotice));
const piEntries = (ref: string): Packet[] => readFileSync(ref, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
const messageText = (message: Packet) => typeof message.content === 'string' ? message.content
  : message.content?.filter((part: Packet) => part.type === 'text').map((part: Packet) => part.text).join('');

test('user, external and package skills stay read-only and block same-name creation; candidate metadata and full diff are independent of reply text', async () => {
  const tmp = temporary(), data = tmp.dir('state'), root = tmp.dir('state/pi/miku-skills');
  const first = join(tmp.dir('state/pi/miku-skills/export-report'), 'SKILL.md');
  const pkg = join(tmp.dir('state/pi/skills/a-local-package/skills/pkg-method'), 'SKILL.md');
  const external = join(tmp.dir('external/skill/other-method'), 'SKILL.md');
  const user = join(tmp.dir('state/pi/skills/user-method'), 'SKILL.md');
  const body = original + Array.from({length: 70}, (_, i) => 'unchanged-' + i).join('\n') + '\n';
  for (const [path, name] of [[first, 'export-report'], [pkg, 'pkg-method'], [external, 'other-method'], [user, 'user-method']] as const)
    writeFileSync(path, body.replace('export-report', name));
  const db = new Candidates(data);
  try {
    const review = new SkillReview(root, () => [
      { name: 'export-report', description: 'fixture', filePath: first },
      { name: 'pkg-method', description: 'fixture', filePath: pkg, packaged: true },
      { name: 'other-method', description: 'fixture', filePath: external },
      { name: 'user-method', description: 'fixture', filePath: user },
    ], () => true, db, source, undefined, undefined, true);
    const [, view, manage] = review.tools();
    const edit = (name: string) => ({ name, action: 'patch', old_string: 'Write the report.', new_string: 'Verify the final report.' });
    for (const name of ['pkg-method', 'other-method', 'user-method']) {
      assert.match(JSON.stringify(await view!.execute({ name })), /Write the report/);
      await assert.rejects(manage!.execute({ operations: [edit(name)] }), /用户的 Skill 只读，请新建/);
      await assert.rejects(manage!.execute({ operations: [{ name, action: 'create', category: 'new-group', content: body.replace('export-report', name) }] }), /已有同名技能/);
    }
    await assert.rejects(manage!.execute({ operations: [{ name: 'not-export-report', action: 'create', content: original }] }), /目录名.*一致/);
    await view!.execute({ name: 'export-report' });
    for (const name of ['', 'invalid/name']) {
      await assert.rejects(manage!.execute({ operations: [{ ...edit('export-report'), old_string: 'name: export-report', new_string: 'name: "' + name + '"' }] }), /name 无效/);
    }
    assert.equal(db.list().length, 0);
    const staged = await manage!.execute({ operations: [edit('export-report')], rationale: '避免漏验最终导出的内容。' }) as { pending_id: string };
    assert.deepEqual(db.list().map(({ title, summary, rationale }) => ({ title, summary, rationale })),
      [{ title: 'export-report', summary: 'Export reports.', rationale: '避免漏验最终导出的内容。' }]);
    const diff = db.details(staged.pending_id).diff;
    assert.match(diff, /-Write the report\./); assert.match(diff, /\+Verify the final report\./);
    assert.match(diff, / unchanged-69/);
    assert.equal(readFileSync(first, 'utf8'), body);
  } finally { db.close(); tmp.cleanup(); }
});

test('startup migrates known legacy Skill folders and activity without breaking later undo', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  const legacy = (name: string) => join(tmp.dir('state/pi/skills/verify/' + name), 'SKILL.md');
  const dir = (name: string) => join(config.dataDir, 'pi', 'miku-skills', 'verify', name);
  const old = legacy('local-page-verify'), collision = legacy('collision'), untracked = legacy('untracked');
  const note = join(tmp.dir('state/pi/skills/verify/local-page-verify/references'), 'guide.md');
  const newMain = join(dir('local-page-verify'), 'SKILL.md'), newNote = join(dir('local-page-verify'), 'references', 'guide.md');
  const initial = original.replace('export-report', 'local-page-verify'), after = initial + 'Extra check.\n';
  const authored = new Candidates(config.dataDir);
  const candidate = (name: string, main: string, before: string | null, content: string, more: { main: string; path: string; before: null; after: string }[] = []) =>
    authored.stage(name, 'old record', source, [{ main, path: main, before, after: content }, ...more])!;
  const created = candidate('local-page-verify', old, null, initial, [{ main: old, path: note, before: null, after: 'Guide.\n' }]);
  const patched = candidate('local-page-verify', old, initial, after);
  const skipped = candidate('collision', collision, null, initial.replace('local-page-verify', 'collision'));
  authored.saveDraft('draft', JSON.stringify({ ids: [patched], entries: [['local-page-verify', old, [{ main: old, path: old, before: initial, after }]]] }));
  authored.close();
  const recorded = new DatabaseSync(join(config.dataDir, 'skill-candidates.sqlite'));
  try {
    for (const id of [created, patched, skipped]) recorded.prepare("UPDATE candidates SET body=json_set(body,'$.status','applied','$.auto',json('true')) WHERE id=?").run(id);
    recorded.prepare("UPDATE candidates SET body=json_set(body,'$.createdDirectories',json(?)) WHERE id=?").run(JSON.stringify([dirname(note), dirname(old), dirname(dirname(old))]), created);
    recorded.prepare('INSERT INTO skill_activity (name,path,usedAt,managed,pinned) VALUES (?,?,?,1,1)').run('local-page-verify', dirname(old), '2026-12-10T00:00:00.000Z');
  } finally { recorded.close(); }
  writeFileSync(old, after);
  writeFileSync(note, 'Guide.\n');
  writeFileSync(untracked, 'This user folder has no candidate.');
  writeFileSync(collision, 'Legacy collision.');
  const keptTarget = join(tmp.dir('state/pi/miku-skills/verify/collision'), 'SKILL.md');
  writeFileSync(keptTarget, 'Existing destination.');
  const open = () => startServer(config, new ControlledFactory());
  let app = await open();
  try {
    assert.equal(existsSync(dirname(old)), false);
    assert.equal(readFileSync(newMain, 'utf8'), after);
    assert.equal(readFileSync(newNote, 'utf8'), 'Guide.\n');
    assert.deepEqual(app.work.skills.list().find(item => item.id === created)?.files, [newNote, newMain].sort((a,b) => a.localeCompare(b)));
    assert.equal(JSON.parse(app.work.skills.candidates.draft('draft')!).entries[0][1], newMain);
    const activity = new DatabaseSync(join(config.dataDir, 'skill-candidates.sqlite'));
    try { assert.deepEqual({ ...activity.prepare('SELECT path,usedAt,pinned FROM skill_activity WHERE name=?').get('local-page-verify') },
      { path: dir('local-page-verify'), usedAt: '2026-12-10T00:00:00.000Z', pinned: 1 }); }
    finally { activity.close(); }
    assert.equal(readFileSync(collision, 'utf8'), 'Legacy collision.');
    assert.equal(readFileSync(keptTarget, 'utf8'), 'Existing destination.');
    assert.deepEqual(app.work.skills.list().find(item => item.id === skipped)?.files, [collision]);
    assert.equal(readFileSync(untracked, 'utf8'), 'This user folder has no candidate.');
    await app.close();
    app = await open();
    assert.equal(readFileSync(newMain, 'utf8'), after);
    assert.deepEqual(app.work.skills.list().find(item => item.id === patched)?.files, [newMain]);
    await assert.rejects(request(config.dataDir, '/skills/' + created + '/undo', {}), /后续|变化/);
    await request(config.dataDir, '/skills/' + patched + '/undo', {});
    assert.equal(readFileSync(newMain, 'utf8'), initial);
    await request(config.dataDir, '/skills/' + created + '/undo', {});
    assert.equal(existsSync(dir('local-page-verify')), false);
    assert.equal(existsSync(untracked), true);
    assert.equal(existsSync(collision), true);
  } finally { await app.close(); tmp.cleanup(); }
});

test('a worker can still use ordinary Pi write and edit on a user Skill', async () => {
  const steps = ['write', 'edit'];
  const f = await fixture({}, (packet, response) => {
    if (packet.tools?.some((tool: Packet) => tool.function.name === 'task_start')) return answer(response, 'received');
    const next = steps.shift();
    if (next === 'write') return answer(response, { name: next, args: { path: skill, content: original } });
    if (next === 'edit') return answer(response, { name: next, args: { path: skill, edits: [{ oldText: 'Write the report.', newText: 'Verify after writing.' }] } });
    return answer(response, 'done');
  });
  const skill = join(f.tmp.dir('state/pi/skills/export-report'), 'SKILL.md');
  const app = await startServer(f.config);
  try {
    const task = app.work.delegate('直接改我的 Skill', '用户明确要求直接改 Skill 文件', f.cwd);
    await app.work.wait(task.sessionId);
    assert.equal(app.work.getRun(task.runId).status, 'returned');
    assert.match(readFileSync(skill, 'utf8'), /Verify after writing/);
    assert.deepEqual(app.work.skills.list(), []);
  } finally { await app.close(); await f.close(); }
});

test('a hung Hermes scanner times out before a candidate or file is written', async t => {
  const tmp = temporary(), data = tmp.dir('state'), root = tmp.dir('state/pi/miku-skills');
  const db = new Candidates(data);
  const spawn = childProcess.spawn;
  let exited = Promise.resolve();
  let launch!: () => void;
  const launched = new Promise<void>(resolve => { launch = resolve; });
  const mock = t.mock.method(childProcess, 'spawn', (..._args: Parameters<typeof spawn>) => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['pipe', 'pipe', 'pipe'] });
    exited = new Promise<void>(resolve => child.once('close', () => resolve()));
    launch();
    return child;
  });
  syncBuiltinESMExports();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const review = new SkillReview(root, () => [], () => true, db, source);
    const pending = review.tools()[2]!.execute({ operations: [{ name: 'export-report', action: 'create', content: original }] });
    const rejected = assert.rejects(pending, /超时.*未暂存/);
    await launched;
    t.mock.timers.tick(15000);
    await rejected; await exited;
    assert.deepEqual(db.list(), []);
    assert.equal(existsSync(join(root, 'export-report')), false);
  } finally {
    t.mock.timers.reset();
    mock.mock.restore();
    syncBuiltinESMExports();
    db.close(); tmp.cleanup();
  }
});

test('a previously staged external candidate still cannot write outside the shared Skill library', async () => {
  const tmp = temporary(), work = new WorkService({ dataDir: tmp.dir('state'), factory: new ControlledFactory(), companionPrompt: '' });
  const path = join(tmp.dir('external/export-report'), 'SKILL.md');
  writeFileSync(path, original);
  try {
    const id = work.skills.candidates.stage('export-report', 'old fixture', source,
      [{ main: path, path, before: original, after: original + 'new paragraph' }])!;
    await assert.rejects(work.skills.decide(id, 'approve'), /涉及用户的 Skill/);
    assert.equal(readFileSync(path, 'utf8'), original);
    assert.equal((await work.skills.decide(id, 'reject')).status, 'rejected');
  } finally { await work.close(); tmp.cleanup(); }
});

test('scan rejection is reported in review result even when the model gives a plain final reply', { timeout: 25000 }, async () => {
  const f = await fixture({}, (packet, response) => {
    const review = isForkReview(packet);
    const hasResult = packet.messages.at(-1)?.role === 'tool';
    if (review && !hasResult) return answer(response, { name: 'skill_manage', args: { operations: [
      { name: 'export-report', action: 'create', content: original },
      { name: 'export-report', action: 'write_file', file_path: 'assets/blocked.exe', file_content: 'plain blocker fixture' },
    ] } });
    return answer(response, '没有新做法');
  });
  const app = await startServer(f.config);
  try {
    const work = app.work, s = work.createSession('user', '扫描回归', f.cwd);
    await work.send(s.id, '交付测试材料'); await work.wait(s.id);
    const review = work.skills.request(s.id)!; await work.wait(review.reviewId!);
    const { candidates, reviews } = await request<SkillsOverview>(f.config.dataDir, '/skills');
    assert.equal(candidates.length, 0);
    assert.equal(reviews[0]?.status, 'returned');
    assert.match(reviews[0]!.result!, /^未能提交改动：.*binary_file/);
    assert.doesNotMatch(reviews[0]!.result!, /没有新候选/);
    assert.equal(existsSync(join(f.pi, 'miku-skills/export-report')), false);
  } finally { await app.close(); await f.close(); }
});

test('Hermes ordered operations, fresh reads, persistent diff/approval/undo, script checks and file conflicts', async () => {
  const tmp = temporary(), data = tmp.dir('state'), base = tmp.dir('state/pi/miku-skills/export-report'), path = join(base, 'SKILL.md');
  const scripts = tmp.dir('state/pi/miku-skills/export-report/scripts'), elsewhere = tmp.dir('elsewhere');
  writeFileSync(path, original);
  let db = new Candidates(data);
  try {
    const review = new SkillReview(tmp.dir('state/pi/miku-skills'), () => [{ name: 'export-report', description: 'export', filePath: path }], () => true, db, source, undefined, undefined, true);
    const [list, view, manage] = review.tools();
    const patch = { name: 'export-report', action: 'patch', old_string: 'Write the report.', new_string: 'Write and reopen the report.' };
    assert.equal((await list!.execute({}) as { count: number }).count, 1);
    await assert.rejects(manage!.execute({ operations: [patch] }), /重读/);
    await view!.execute({ name: patch.name });
    await assert.rejects(manage!.execute({ operations: [patch, { ...patch, old_string: 'wrong' }] }), /不匹配/);
    await assert.rejects(manage!.execute({ operations: [{ ...patch, file_path: 'scripts/../wrong' }] }), /相对路径/);
    symlinkSync(elsewhere, join(scripts, 'linked'), 'junction');
    await assert.rejects(manage!.execute({ operations: [{ name: patch.name, action: 'write_file', file_path: 'scripts/linked/out.js', file_content: '1' }] }), /链接/);
    await manage!.execute({ operations: [patch, { name: patch.name, action: 'write_file', file_path: 'scripts/check.mjs', file_content: 'export const answer = 42;' }] });
    const staged = await view!.execute({name: patch.name}) as { linked_files: Record<string, string[]> };
    assert.deepEqual(staged.linked_files.scripts, ['scripts/check.mjs']);
    const [id] = await review.finish();
    assert.ok(id); assert.equal(readFileSync(path,'utf8'), original);
    assert.equal(db.details(id).reason, 'Export reports.');
    assert.equal(db.details(id).rationale, undefined);
    assert.ok(!existsSync(join(scripts,'check.mjs')));
    assert.match(db.details(id).diff, /\+Write and reopen/);
    assert.match(db.details(id).checks!.join(' '), /语法通过/);
    db.close(); db = new Candidates(data);
    writeFileSync(path, original + 'manual');
    await assert.rejects(db.decide(id,'approve'), /已经变化/);
    assert.match(db.details(id).conflicts.join(' '), /manual/);
    assert.ok(!existsSync(join(scripts,'check.mjs')));
    writeFileSync(path, original);
    assert.equal((await db.decide(id,'approve')).status,'applied');
    assert.equal((await db.decide(id,'approve')).status,'applied');
    const script = join(scripts,'check.mjs');
    writeFileSync(script,'later edit');
    await assert.rejects(db.decide(id,'undo'), /已经变化/);
    assert.match(readFileSync(path,'utf8'), /reopen/);
    writeFileSync(script,'export const answer = 42;');
    await db.decide(id,'undo'); assert.equal(readFileSync(path,'utf8'), original); assert.ok(!existsSync(script));
    const noChange = new SkillReview(base, () => [], () => true, db, source, undefined, undefined, true);
    assert.deepEqual(await noChange.finish(), []);
    const create = noChange.tools()[2]!;
    await create.execute({ operations: [{ name: 'new-method', action: 'create', content: original.replace('export-report','new-method') }] });
    const [newId] = await noChange.finish(); assert.ok(newId);
    await db.decide(newId,'reject'); assert.ok(!existsSync(join(base,'new-method','SKILL.md')));
  } finally { db.close(); tmp.cleanup(); }
});

test('interrupted multi-file approval can be resumed after restart without overwriting intervening edits', async () => {
  const tmp = temporary(), data = tmp.dir('state'), dir = tmp.dir('project');
  const first = join(dir, 'first.txt'), second = join(dir, 'second.txt');
  writeFileSync(first, 'old first'); writeFileSync(second, 'old second');
  let candidates = new Candidates(data);
  try {
    const id = candidates.stage('existing', 'paired edits', source, [
      { path: first, before: 'old first', after: 'new first' },
      { path: second, before: 'old second', after: 'new second' },
    ])!;
    candidates.close();
    // Recreate the durable state of a process killed after its first rename.
    const journal = new DatabaseSync(join(data, 'skill-candidates.sqlite'));
    try {
      journal.prepare("UPDATE candidates SET body=json_set(body,'$.status','applying') WHERE id=?").run(id);
    } finally { journal.close(); }
    writeFileSync(first, 'new first');
    candidates = new Candidates(data);
    assert.deepEqual(candidates.details(id).conflicts, []);
    writeFileSync(second, 'manual correction');
    await assert.rejects(candidates.decide(id, 'approve'), /已经变化/);
    assert.match(candidates.details(id).conflicts.join(' '), /manual correction/);
    assert.equal(readFileSync(first, 'utf8'), 'new first');
    writeFileSync(second, 'old second');
    assert.equal((await candidates.decide(id, 'approve')).status, 'applied');
    assert.equal(readFileSync(second, 'utf8'), 'new second');
    await candidates.decide(id, 'undo');
    assert.equal(readFileSync(first, 'utf8'), 'old first');
    assert.equal(readFileSync(second, 'utf8'), 'old second');
  } finally { candidates.close(); tmp.cleanup(); }
});

test('ordinary session counts model iterations including final text, Pi review tool allowlist, worker manual review, no-op and exclusion', { timeout: 60000 }, async () => {
  let reviewStarted = 0;
  const f = await fixture({ defaultTools: ['read'] }, (packet, res) => {
    const names = (packet.tools ?? []).map((t: {function: {name: string}}) => t.function.name);
    const lastUser = packet.messages.findLastIndex((m: {role: string}) => m.role === 'user');
    const messages = packet.messages.slice(lastUser);
    const tools = messages.filter((m: {role:string}) => m.role === 'tool');
    if (isForkReview(packet)) {
      if (!tools.length) reviewStarted++;
      if (packet.messages.some((m: Packet) => m.role === 'user' && messageText(m) === 'NO_CHANGE')) return answer(res,'Nothing to save.');
      if (!tools.length) return answer(res,{name:'skill_view',args:{name:'export-report'}});
      if (tools.length === 1) return answer(res,{name:'skill_manage',args:{operations:[{name:'export-report',action:'patch',old_string:'Write the report.',new_string:'Verify the exported report.'}]}});
      return answer(res,'已根据实际导出结果补充核对步骤。');
    }
    if (names.includes('task_start') || !names.length) return answer(res,'完成');
    if (tools.length) return answer(res,'Delivery verified.');
    const read = { name: 'read', args: { path: 'input.txt' } };
    return answer(res, [read, read]);
  });
  f.config.skills = { creation_nudge_interval: 4, write_approval: true };
  const skillDir = f.tmp.dir('state/pi/miku-skills/export-report');
  writeFileSync(join(skillDir,'SKILL.md'),original);
  writeFileSync(join(f.cwd,'input.txt'),'TOOL_EVIDENCE');
  const server = await startServer(f.config);
  const {work}=server;
  try {
    const user = work.createSession('user','普通会话',f.cwd);
    await work.send(user.id,'First correction'); await work.wait(user.id);
    assert.equal(work.snapshot().runs.find(r => r.sessionId === user.id)?.evidence?.toolIterations, 1);
    assert.equal(work.skills.status().length,0);
    await work.send(user.id,'Second correction'); await work.wait(user.id);
    await until(()=>work.skills.status()[0]?.status === 'returned',20000);
    assert.equal(reviewStarted,1);
    const reviews = f.requests.filter(isForkReview);
    assert.ok(!JSON.stringify(reviews[0]!.messages).includes(skillReviewDelegationNote));
    const names = reviews[0]!.tools.map((t: {function:{name:string}})=>t.function.name).sort();
    assert.deepEqual(names,['read','skill_manage','skill_view','skills_list']);
    assert.match(JSON.stringify(reviews[0]!.messages),/TOOL_EVIDENCE/);
    assert.match(JSON.stringify(reviews[0]!.messages),/First correction/);
    assert.equal(work.skills.list().length,1);
    assert.equal(server.work.snapshot().sessions.length,2);
    assert.equal(readFileSync(join(skillDir,'SKILL.md'),'utf8'),original);
    await work.send(user.id,'Third correction'); await work.wait(user.id);
    assert.equal(work.skills.status().length,1);
    const worker = work.delegate('核对','NO_CHANGE',f.cwd);
    await work.wait(worker.sessionId);
    await request(f.config.dataDir,'/skills/review',{sessionId:worker.sessionId});
    await until(()=>work.skills.status().find(r=>r.sourceId===worker.sessionId)?.status==='returned',20000);
    assert.equal(work.skills.status().find(r=>r.sourceId===worker.sessionId)?.result, '复盘完成，没有需要改的做法。');
    assert.equal(work.skills.list().length,1);
    await assert.rejects(request(f.config.dataDir,'/skills/review',{sessionId:work.companionId}),/允许复盘/);
    assert.equal(work.skills.list(true).length,1);
    const all=await request<SkillsOverview>(f.config.dataDir,'/skills');
    assert.equal(all.candidates.length,1);
    const hidden=work.skills.status()[0]!.id;
    await assert.rejects(request<SessionRecord>(f.config.dataDir,'/sessions/'+hidden+'/history'),/Skill 列表/);
  } finally { await server.close(); await f.close(); }
});

for (const writeApproval of [true, false]) test(writeApproval
  ? 'a pending review yields the last worker slot and resumes its saved edits without replaying the source task'
  : 'a direct review yields the last worker slot and resumes with applied IDs but no draft overlay', async () => {
  const tmp = temporary(), config = loadConfig(tmp.dir('state'));
  config.maxWorkers = 1;
  config.skills!.write_approval = writeApproval;
  config.auxiliary = { background_review: { enabled: false } };
  const factory = new ControlledFactory();
  const open = factory.open.bind(factory);
  let passes = 0, release: (()=>void) | undefined;
  factory.open = async options => {
    const handle = await open(options);
    if (!options.skillReview) return handle;
    return { ...handle, run: async () => {
      passes++;
      if (passes === 1) {
        const manage = options.tools!.find(t => t.name === 'skill_manage')!;
        await manage.execute({ operations: [{ action: 'create', name: 'new-method', content: original.replace('export-report','new-method') }] });
        options.onEvent({type:'review-usage', iterations:9, inputTokens:125});
        await new Promise<void>(resolve => { release = resolve; });
        throw new Error('yielded');
      }
      assert.deepEqual(options.reviewUsage, {iterations:9, inputTokens:125});
      const restored = await options.tools!.find(t=>t.name==='skill_view')!.execute({name:'new-method'});
      assert.match(JSON.stringify(restored), /Write the report/);
      return {text:'保存新方法'};
    }, abort: async () => release?.() };
  };
  const server = await startServer(config,factory);
  try {
    const work=server.work, project=tmp.dir('project');
    const sourceSession=work.createSession('user','前台',project);
    await work.send(sourceSession.id,'first input');
    await until(()=>factory.pending.has(sourceSession.id));
    assert.equal(work.skills.request(sourceSession.id)?.status,'after-turn');
    factory.finish(sourceSession.id); await until(()=>Boolean(release));
    const next=work.createSession('user','另一项工作',project);
    await work.send(next.id,'higher priority');
    await until(()=>factory.pending.has(next.id));
    assert.equal(work.skills.status()[0]?.status,'queued');
    assert.equal(work.skills.list().length,1);
    if (!writeApproval) assert.deepEqual(JSON.parse(work.skills.candidates.draft(work.skills.status()[0]!.id)!), {
      ids: [work.skills.list()[0]!.id], writeApproval: false, entries: [],
    });
    factory.finish(next.id);
    await until(()=>work.skills.status()[0]?.status==='returned');
    assert.equal(work.skills.list().length,1);
    if (!writeApproval) assert.equal(work.skills.status()[0]?.result, '新建做法『new-method』');
    assert.equal(passes,2);
    assert.equal(factory.inputs.filter(i=>i.text==='first input').length,1);
  } finally {release?.();await server.close();tmp.cleanup();}
});

test('forked review preserves the worker wire prefix, blocks writes, cancels dialogs and summarizes staged candidates', { timeout: 30000 }, async () => {
  const blocked = [
    { name: 'bash', args: { command: 'echo changed > bash-side-effect.txt' } },
    { name: 'edit', args: { path: 'input.txt', oldText: 'ORIGINAL_FILE', newText: 'changed' } },
    { name: 'write', args: { path: 'write-side-effect.txt', content: 'changed' } },
    { name: 'work_deliver', args: { paths: ['input.txt'] } },
  ];
  const focus = '只复盘怎样核对报表';
  const f = await fixture({ defaultTools: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'] }, (packet, res) => {
    if (!isForkReview(packet)) return answer(res, 'ORIGINAL_FINAL');
    const recent = packet.messages.slice(packet.messages.findLastIndex((m: Packet) => m.role === 'user') + 1);
    const results = recent.filter((m: Packet) => m.role === 'tool').length;
    if (!results) return answer(res, [...blocked,
      { name: 'read', args: { path: 'input.txt' } }, { name: 'skills_list', args: {} },
      { name: 'skill_view', args: { name: 'export-report' } },
    ]);
    if (results === 7) return answer(res, { name: 'skill_manage', args: { operations: [
      { name: 'new-method', action: 'create', content: original.replace('export-report', 'new-method') },
    ] } });
    if (results === 8) return answer(res, { name: 'skill_manage', args: { operations: [
      { name: 'export-report', action: 'patch', old_string: 'Write the report.', new_string: 'Verify the report.' },
    ] } });
    return answer(res, 'UNTRUSTED_MODEL_SUMMARY');
  });
  const work = new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: '',
    notifyCompanion: false, automaticSkillReviews: false, skillWriteApproval: true });
  try {
    const input = join(f.cwd, 'input.txt'), skill = join(f.tmp.dir('state/pi/miku-skills/export-report'), 'SKILL.md');
    writeFileSync(input, 'ORIGINAL_FILE');
    writeFileSync(skill, original);
    writeFileSync(join(f.cwd, 'AGENTS.md'), 'PROJECT_CONTEXT_FOR_BOTH');
    writeFileSync(join(f.pi, 'trust.json'), JSON.stringify({ [f.cwd]: true }));
    writeFileSync(join(f.tmp.dir('project/.pi/extensions'), 'dialogs.js'), `export default pi => {
      pi.on('before_agent_start', async (event, ctx) => {
        if (!event.prompt?.startsWith('Review the conversation above')) return;
        const values = [await ctx.ui.confirm('review confirm', 'do not accept'), await ctx.ui.select('review select', ['yes']),
          await ctx.ui.input('review input'), await ctx.ui.editor('review editor', 'prefilled'),
          await ctx.ui.custom(() => { throw new Error('review must not open a custom dialog'); })];
        ctx.ui.notify('REVIEW_DIALOGS ' + JSON.stringify(values));
      });
    };`);
    const task = work.delegate('报表', 'ORIGINAL_INPUT', f.cwd);
    await work.wait(task.sessionId);
    const { session, run } = work.taskResult(task.id);
    assert.equal(run.status, 'returned', run.error);
    const end = run.evidence!.end;
    const sourceBranch = piEntries(session.ref!).slice(1);
    assert.equal(sourceBranch.at(-1)?.id, end);
    appendFileSync(session.ref!, JSON.stringify({ type: 'message', id: 'deadbeef', parentId: end,
      timestamp: new Date().toISOString(), message: { role: 'user', content: 'AFTER_REVIEW_BOUNDARY', timestamp: Date.now() } }) + '\n');
    const sourceBytes = readFileSync(session.ref!);
    const workerWire = f.requests.at(-1)!;
    const review = work.skills.request(session.id, true, focus)!.reviewId!;
    await until(() => ['returned','failed'].includes(work.skills.status()[0]?.status ?? ''), 20000);
    const status = work.skills.status()[0]!;
    assert.equal(status.status, 'returned', status.error);
    const reviewRef = work.getSession(review).ref!;
    assert.equal(dirname(reviewRef), join(f.config.dataDir, 'sessions', review));
    const reviewEntries = piEntries(reviewRef);
    assert.deepEqual(reviewEntries.slice(1, 1 + sourceBranch.length), sourceBranch);
    assert.ok(!reviewEntries.some(entry => entry.id === 'deadbeef'));
    assert.deepEqual(readFileSync(session.ref!), sourceBytes);
    const [first, afterBatch] = f.requests.filter(isForkReview);
    assert.deepEqual(first!.tools, workerWire.tools);
    const workerContract = workerWire.messages[0].content.match(/你所在的任务已在后台运行[^\n]+\n你的最后一条回复是给 Miku 的工作回报。[^\n]+/)?.[0];
    assert.ok(workerContract);
    assert.match(workerContract, /前台运行[\s\S]*实际成果[\s\S]*验证情况/);
    const [system, ...history] = workerWire.messages;
    assert.deepEqual(first!.messages.slice(0, -2), [{ ...system, content: system.content.replace(workerContract + '\n', '') }, ...history]);
    assert.equal(first!.messages.at(-2).role, 'assistant');
    assert.equal(first!.messages.at(-2).content, 'ORIGINAL_FINAL');
    assert.equal(first!.messages.at(-1).role, 'user');
    assert.equal(messageText(first!.messages.at(-1)), [
      skillReviewPrompt, skillReviewToolNotice, skillReviewDelegationNote, skillReviewFocus + '\n' + focus,
    ].join('\n\n'));
    assert.ok(workerWire.messages[0].content.includes(foregroundSkillGuidance(true)));
    assert.match(workerWire.messages[0].content, /PROJECT_CONTEXT_FOR_BOTH/);
    assert.match(workerWire.messages[0].content, /只有用户明确要求直接编辑技能文件/);
    const toolResults = afterBatch!.messages.filter((m: Packet) => m.role === 'tool');
    for (const [i, call] of blocked.entries()) assert.match(messageText(toolResults[i]), new RegExp('Background review denied non-whitelisted tool: ' + call.name + '\\..*Do not retry ' + call.name));
    assert.match(messageText(toolResults[4]), /ORIGINAL_FILE/);
    assert.match(messageText(toolResults[5]), /export-report/);
    assert.match(messageText(toolResults[6]), /Write the report/);
    assert.equal(existsSync(join(f.cwd, 'bash-side-effect.txt')), false);
    assert.equal(existsSync(join(f.cwd, 'write-side-effect.txt')), false);
    assert.equal(readFileSync(input, 'utf8'), 'ORIGINAL_FILE');
    assert.equal(readFileSync(skill, 'utf8'), original);
    assert.ok(status.notices?.some(notice => notice.text === 'REVIEW_DIALOGS [false,null,null,null,null]'));
    assert.equal(work.skills.list().length, 2);
    assert.equal(status.result, '待确认：新建做法『new-method』；修改做法『export-report』');
    assert.match(JSON.stringify(reviewEntries.at(-1)?.message), /UNTRUSTED_MODEL_SUMMARY/);
  } finally { await work.close(); await f.close(); }
});

test('candidate summary uses the main file before and after, including deletion and support-only edits', () => {
  const tmp = temporary(), dir = tmp.dir('state');
  const candidates = new Candidates(dir);
  try {
    const main = join(dir, 'export-report', 'SKILL.md');
    const ids = [candidates.stage('export-report', 'delete', source, [{ main, path: main, before: original, after: null }], [], { title: '旧做法' })!,
      candidates.stage('export-report', 'add support', source, [{ main, path: join(dirname(main), 'references', 'ref.md'), before: null, after: '# Notes' }])!];
    assert.equal(candidates.summarize(ids), '删除做法『旧做法』；修改做法『export-report』');
  } finally { candidates.close(); tmp.cleanup(); }
});

test('a forked review reopens the same Pi file after yielding to a worker', { timeout: 30000 }, async () => {
  const f = await fixture({}, (packet, res) => {
    if (!isForkReview(packet)) return answer(res, 'foreground text');
    // Let the first request be cancelled by the real queue, not by the provider.
    if (JSON.stringify(packet.messages.at(-1)).includes('请从当前复盘记录继续')) return answer(res, 'Nothing to save.');
  });
  const work = new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: '',
    maxWorkers: 1, notifyCompanion: false, automaticSkillReviews: false });
  try {
    const first = work.delegate('first', 'original task', f.cwd);
    await work.wait(first.sessionId);
    const id = work.skills.request(first.sessionId)!.reviewId!;
    await until(() => f.requests.some(isForkReview), 15000);
    const ref = work.getSession(id).ref!;
    const initial = piEntries(ref);
    assert.equal(initial.filter(e => e.message?.role === 'user').length, 2);
    const next = work.delegate('next', 'higher priority task', f.cwd);
    await work.wait(next.sessionId);
    await until(() => work.skills.status()[0]?.status === 'returned', 15000);
    assert.equal(work.getSession(id).ref, ref);
    assert.equal(readdirSync(dirname(ref)).filter(name => name.endsWith('.jsonl')).length, 1);
    assert.deepEqual(piEntries(ref).slice(0, initial.length), initial);
    assert.equal(f.requests.filter(isForkReview).length, 2);
    assert.match(JSON.stringify(f.requests.filter(isForkReview).at(-1)!.messages.at(-1)), /请从当前复盘记录继续/);
  } finally { await work.close(); await f.close(); }
});

test('a record without evidence.end still sends the legacy review JSON and legacy tools', { timeout: 25000 }, async () => {
  const f = await fixture();
  const work = new WorkService({ dataDir: f.config.dataDir, factory: new PiFactory(f.config), companionPrompt: '',
    notifyCompanion: false, automaticSkillReviews: false });
  try {
    const task = work.delegate('legacy', 'OLD_WORK', f.cwd);
    await work.wait(task.sessionId);
    const { session, run } = work.taskResult(task.id);
    const db = new DatabaseSync(join(f.config.dataDir, 'work.sqlite'));
    try { db.prepare("UPDATE runs SET body=json_remove(body,'$.evidence.end') WHERE id=?").run(run.id); }
    finally { db.close(); }
    const id = work.skills.request(session.id, true, 'legacy focus')!.reviewId!;
    await work.wait(id);
    const legacy = f.requests.at(-1)!;
    assert.equal(legacy.messages[0].content, skillReviewPrompt + '\n\n' + skillReviewFocus + '\nlegacy focus\n\n'
      + '<model>\nYou are powered by the model fixture (provider: fixture).\n</model>\n\n<cwd>\n'
      + f.cwd.replaceAll('\\','/') + '\n</cwd>');
    assert.deepEqual(legacy.tools.map((t: Packet) => t.function.name).sort(), ['read_file','search_files','skill_manage','skill_view','skills_list']);
    assert.deepEqual(JSON.parse(messageText(legacy.messages.at(-1))), { work: [{ input: 'OLD_WORK', corrections: [], finalReply: 'FINAL_FIXTURE' }] });
    assert.equal(piEntries(work.getSession(id).ref!)[0]!.parentSession, undefined);
    assert.equal(work.skills.status()[0]?.result, '复盘完成，没有需要改的做法。');
  } finally { await work.close(); await f.close(); }
});

test('review-only aggregate input budget ends a tool loop without limiting the foreground Pi session', {timeout:30000},async()=>{
  let reviews=0;
  const f=await fixture({},(packet,response)=>{
    if(isForkReview(packet)){
      reviews++;
      return answer(response,{name:'skills_list',args:{}},1000);
    }
    return answer(response,'delivery',1000);
  });
  f.config.auxiliary={background_review:{enabled:false,max_input_tokens:1}};
  const server=await startServer(f.config);
  try{
    const work=server.work,s=work.createSession('user','预算',f.cwd);
    await work.send(s.id,'work');await work.wait(s.id);
    const review=work.skills.request(s.id);assert.ok(review?.reviewId);await work.wait(review.reviewId);
    assert.equal(reviews,1);
    assert.equal(work.skills.status()[0]?.status,'returned');
    assert.equal(work.skills.status()[0]?.result,'复盘达到累计输入 token预算。复盘完成，没有需要改的做法。');
    assert.equal(work.skills.list().length,0);
  }finally{await server.close();await f.close();}
});

test('the fifteenth text-only iteration starts one review; repeat and focused reviews see the full source', {timeout:60000}, async () => {
  const f = await fixture({}, (_packet,res) => answer(res,'four'));
  assert.equal(f.config.skills?.creation_nudge_interval,15);
  f.config.auxiliary = {background_review:{enabled:true,provider:'missing-provider',model:'unavailable'}};
  const server = await startServer(f.config);
  try {
    const work = server.work, session = work.createSession('user','计数',f.cwd);
    assert.deepEqual(await request(f.config.dataDir,'/skills/sources'), []);
    for (let i=1; i<=15; i++) {
      await work.send(session.id,'Plain text question ' + i); await work.wait(session.id);
      if (i<15) assert.equal(work.skills.status().length,0);
    }
    await until(()=>work.skills.status()[0]?.status==='returned',15000);
    const turns = work.snapshot().runs.filter(r=>r.sessionId===session.id);
    assert.equal(turns.length,15);
    assert.ok(turns.every(r=>r.evidence?.modelIterations===1 && r.evidence.toolIterations===0));
    assert.equal(work.skills.status().length,1);
    assert.equal(work.skills.list().length,0);
    for (const focus of ['', '只看第一轮的纠正']) {
      const result = work.skills.request(session.id,true,focus);
      assert.ok(result?.reviewId); await work.wait(result.reviewId);
    }
    const reviews = f.requests.filter(isForkReview);
    assert.equal(reviews.length,3);
    assert.ok(reviews.every(p=>p.model==='fixture'));
    assert.match(JSON.stringify(reviews.at(-1)!.messages), /prioritize it over the general instructions above/);
    for (const p of reviews) {
      assert.match(JSON.stringify(p.messages), /Plain text question 1\b/);
      assert.match(JSON.stringify(p.messages), /Plain text question 15/);
    }
  } finally {await server.close(); await f.close();}
});

test('a foreground proposal immediately stages without activation and restarts the iteration counter', {timeout:30000}, async()=>{
  const f = await fixture({}, (packet,res)=>{
    const last = packet.messages.at(-1);
    if (last.role==='user' && !packet.tools?.some((t:{function:{name:string}})=>t.function.name==='search_files') && JSON.stringify(last.content).includes('CREATE_FOREGROUND')) return answer(res,{name:'skill_manage',args:{
      operations:[{name:'export-report', action:'create',content:original}]}});
    return answer(res,'done');
  });
  f.config.skills = {creation_nudge_interval:3, write_approval:true};
  const server = await startServer(f.config);
  try {
    const work=server.work,s=work.createSession('user','前台提案',f.cwd);
    for(const input of ['one','two','CREATE_FOREGROUND','next']) {await work.send(s.id,input);await work.wait(s.id);}
    assert.equal(work.skills.list().length,1);
    assert.equal(work.skills.status().length,0);
    assert.ok(!existsSync(join(f.pi,'miku-skills/export-report/SKILL.md')));
    const record=work.snapshot().runs.find(r=>r.input==='CREATE_FOREGROUND')!;
    assert.equal(record.evidence?.skillManaged,true);
    assert.equal(record.evidence?.modelIterations,1);
    await work.send(s.id,'three');await work.wait(s.id);
    await until(()=>work.skills.status()[0]?.status==='returned',12000);
  } finally {await server.close();await f.close();}
});

test('separate skill batches are independently durable, protected during approval, and ordered only by file dependencies',async()=>{
  const tmp=temporary(),dir=tmp.dir('skills'), db=new Candidates(tmp.dir('state'));
  const review=new SkillReview(dir,()=>[],()=>true,db,source,undefined,undefined,true);
  const [,view,manage,read,search]=review.tools();
  const commit=(...operations:object[]) => manage!.execute({operations}) as Promise<{pending_id:string}>;
  const add=(name:string)=>({name,action:'create',content:original.replace('export-report',name)});
  const note=(name:string,content:string)=>({name,action:'write_file',file_path:'references/guide.txt',file_content:content});
  try {
    writeFileSync(join(tmp.dir('skills/preexisting'),'notes.txt'),'keep');
    await assert.rejects(commit(add('preexisting')),/非空/);
    const a=(await commit(add('alpha'))).pending_id;
    const b=(await commit(add('bravo'))).pending_id;
    assert.equal(db.list().length,2);
    await assert.rejects(commit(note('alpha','one'),note('alpha','two')),/同批/);
    await assert.rejects(commit(note('alpha','x'.repeat(100001))),/100000/);
    await assert.rejects(commit({name:'alpha',action:'edit',content:'---\ndescription: D\n---\nbody\n'}),/name/);
    await assert.rejects(commit({name:'alpha',action:'write_file',file_path:'assets/example.exe',file_content:'plain test marker'}),/binary_file/);
    const badScript=(await commit({name:'alpha',action:'write_file',file_path:'scripts/example.mjs',file_content:'export const = ;'})).pending_id;
    assert.match(db.details(badScript).checks!.join(' '),/语法检查失败/);
    await assert.rejects(db.decide(badScript,'approve'),/语法检查失败/);
    assert.ok(!existsSync(join(dir,'alpha/scripts/example.mjs')));
    await db.decide(badScript,'reject');
    await assert.rejects(read!.execute({path:join(tmp.root,'not-a-skill.txt')}),/只能读取/);
    const c=(await commit(note('alpha','    A  B\n    second line'))).pending_id;
    const path=join(dir,'alpha/references/guide.txt');
    await assert.rejects(db.decide(c,'approve'),/请先启用/);
    await db.decide(a,'approve');await db.decide(c,'approve');
    assert.match(JSON.stringify(await read!.execute({path,offset:2,limit:1})),/2\|    second line/);
    assert.match(JSON.stringify(await search!.execute({pattern:'A\\s+B'})),/guide.txt/);
    await view!.execute({name:'alpha',file_path:'references/guide.txt'});
    const d=(await commit({name:'alpha',action:'patch',file_path:'references/guide.txt',old_string:'A  B\nsecond line',new_string:'replacement\n'})).pending_id;
    assert.ok(d); await db.decide(d,'approve');
    assert.match(readFileSync(path,'utf8'),/replacement/);
    await assert.rejects(db.decide(a,'undo'),/后续/);
    await db.decide(d,'undo'); await db.decide(c,'undo');await db.decide(a,'undo');
    assert.ok(!existsSync(join(dir,'alpha')));
    const pending=db.decide(b,'approve');await db.decide(b,'reject');
    await assert.rejects(pending,/状态/);assert.ok(!existsSync(join(dir,'bravo/SKILL.md')));
    const legacy=db.stage('old','unscanned',source,[{path:join(dir,'old/assets/old.exe'),before:null,after:'plain test marker'}])!;
    await assert.rejects(db.decide(legacy,'approve'),/binary_file/);
  }finally{db.close();tmp.cleanup();}
});

test('review config preserves explicit overrides; invalid auxiliary budget falls back independently',()=>{
  const t=temporary(), dir=t.dir('state');
  try {
    for(const [value,expected] of [[0,0],['8',8],['unknown',15]]) {
      writeFileSync(join(dir,'config.json'),JSON.stringify({skills:{creation_nudge_interval:value},auxiliary:{background_review:{max_input_tokens:'auto'}}}));
      const config=loadConfig(dir);
      assert.equal(config.skills?.creation_nudge_interval,expected);
      assert.equal(config.auxiliary?.background_review.max_input_tokens,undefined);
    }
  }finally{t.cleanup();}
});

test('skill write approval defaults off and reads an explicit true from config.json', () => {
  const tmp = temporary(), dir = tmp.dir('state');
  try {
    assert.equal(loadConfig(dir).skills?.write_approval, false);
    writeFileSync(join(dir, 'config.json'), JSON.stringify({ skills: { write_approval: true } }));
    assert.equal(loadConfig(dir).skills?.write_approval, true);
  } finally { tmp.cleanup(); }
});

const createSkill = (name = 'export-report') => ({ action: 'create', name, content: original.replace('export-report', name) });
const manageCall = (...operations: object[]) => ({ name: 'skill_manage', args: { operations } });
const viewCall = { name: 'skill_view', args: { name: 'export-report' } };

for (const patch of [false, true]) test(patch
  ? 'direct review creates then patches from disk and can undo both writes in reverse order'
  : 'direct review applies before returning its tool result and can restore the original', { timeout: 30000 }, async () => {
  const edited = original.replace('Write the report.', 'Verify the report.');
  const concurrentEdit = edited + 'External edit after approval.\n';
  let afterCreate: string | undefined, afterPatch: string | undefined;
  const f = await fixture({}, (packet, res) => {
    if (!isForkReview(packet)) return answer(res, 'source complete');
    const tools = packet.messages.filter((m: Packet) => m.role === 'tool');
    if (!tools.length) return answer(res, manageCall(createSkill()));
    if (tools.length === 1) {
      afterCreate = readFileSync(path, 'utf8');
      if (patch) return answer(res, viewCall);
    }
    if (patch && tools.length === 2) return answer(res, manageCall({ name: 'export-report', action: 'patch', old_string: 'Write the report.', new_string: 'Verify the report.' }));
    if (patch && tools.length === 3) {
      afterPatch = readFileSync(path, 'utf8');
      writeFileSync(path, concurrentEdit);
      return answer(res, viewCall);
    }
    return answer(res, 'model reply is not the review summary');
  });
  const path = join(f.pi, 'miku-skills/export-report/SKILL.md');
  const app = await startServer(f.config);
  try {
    const { work } = app, task = work.delegate('报表', '检查导出', f.cwd);
    await work.wait(task.sessionId);
    const review = work.skills.request(task.sessionId)!.reviewId!;
    await work.wait(review);
    const status = work.skills.status()[0]!;
    assert.equal(status.status, 'returned', status.error);
    assert.equal(afterCreate, original);
    const results = f.requests.filter(isForkReview).at(-1)!.messages.filter((m: Packet) => m.role === 'tool');
    assert.match(messageText(results[0]), /"applied":\s*true/);
    const [newest, older] = work.skills.list();
    assert.equal(work.skills.list().length, patch ? 2 : 1);
    for (const item of work.skills.list()) { assert.equal(item.status, 'applied'); assert.equal(item.auto, true); }
    assert.equal(status.result, '新建做法『export-report』' + (patch ? '；修改做法『export-report』' : ''));
    assert.equal(readFileSync(path, 'utf8'), patch ? concurrentEdit : original);
    if (patch) {
      assert.equal(afterPatch, edited);
      assert.match(messageText(results[1]), /Write the report\./);
      assert.match(messageText(results[2]), /"applied":\s*true/);
      assert.match(messageText(results[3]), /External edit after approval\./);
      await assert.rejects(work.skills.decide(newest!.id, 'undo'), /已经变化/);
      writeFileSync(path, edited);
      await assert.rejects(work.skills.decide(older!.id, 'undo'), /后续|变化/);
      assert.equal((await work.skills.decide(newest!.id, 'undo')).status, 'reverted');
      assert.equal(readFileSync(path, 'utf8'), original);
    }
    assert.equal((await work.skills.decide((older ?? newest)!.id, 'undo')).status, 'reverted');
    assert.equal(existsSync(path), false);
  } finally { await app.close(); await f.close(); }
});

test('direct review reports approval syntax failure to the model and discards its pending candidate', { timeout: 30000 }, async () => {
  const f = await fixture({}, (packet, res) => {
    if (isForkReview(packet) && packet.messages.at(-1)?.role !== 'tool') return answer(res, manageCall(createSkill(), {
      name: 'export-report', action: 'write_file', file_path: 'scripts/invalid.mjs', file_content: 'export const = ;',
    }));
    return answer(res, 'finished');
  });
  const app = await startServer(f.config);
  try {
    const { work } = app, task = work.delegate('写法语法检查', '完成工作', f.cwd);
    await work.wait(task.sessionId);
    const review = work.skills.request(task.sessionId)!.reviewId!;
    await work.wait(review);
    const response = f.requests.filter(isForkReview).at(-1)!.messages.at(-1)!;
    assert.equal(response.role, 'tool');
    assert.match(messageText(response), /语法检查失败/);
    assert.match(work.skills.status()[0]!.result!, /^未能提交改动：.*语法检查失败/);
    assert.deepEqual(work.skills.list(), []);
    assert.equal(existsSync(join(f.pi, 'miku-skills/export-report')), false);
  } finally { await app.close(); await f.close(); }
});

test('skills settings persist and emit SSE, and new foreground workers use the current gate and wording', { timeout: 30000 }, async () => {
  const f = await fixture({}, (packet, res) => {
    const last = packet.messages.at(-1);
    const match = last?.role === 'user' && /^CREATE ([a-z-]+)$/.exec(messageText(last));
    return answer(res, match ? manageCall(createSkill(match[1])) : 'finished');
  });
  const path = join(f.config.dataDir, 'config.json');
  const saved = { model: f.config.model, skills: { creation_nudge_interval: 19, future: 'keep' }, future: { keep: true } };
  writeFileSync(path, JSON.stringify(saved));
  const app = await startServer(loadConfig(f.config.dataDir));
  const abort = new AbortController(), received: ServerEvent[] = [];
  const listening = events(f.config.dataDir, event => { received.push(event); }, abort.signal);
  const get = () => request<SkillsOverview>(f.config.dataDir, '/skills');
  const post = (writeApproval: boolean) => request<SkillsSettings>(f.config.dataDir, '/skills/settings', { writeApproval });
  try {
    await until(() => received.some(e => e.type === 'snapshot'));
    assert.equal((await get()).writeApproval, false);
    await assert.rejects(request(f.config.dataDir, '/skills/settings', { writeApproval: 'true' }), /布尔值/);
    for (const [writeApproval, name] of [[true, 'approval-method'], [false, 'direct-method']] as const) {
      const count = received.filter(e => e.type === 'skills').length;
      assert.deepEqual(await post(writeApproval), { writeApproval });
      await until(() => received.filter(e => e.type === 'skills').length > count);
      assert.equal((await get()).writeApproval, writeApproval);
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...saved, skills: { ...saved.skills, write_approval: writeApproval } });
      const task = app.work.delegate('测试做法', 'CREATE ' + name, f.cwd);
      await app.work.wait(task.sessionId);
      const entry = (await get()).candidates.find(c => c.name === name)!;
      assert.equal(entry.status, writeApproval ? 'pending' : 'applied');
      assert.equal(entry.auto, writeApproval ? undefined : true);
      const file = join(f.pi, 'miku-skills', name, 'SKILL.md');
      if (writeApproval) assert.equal(existsSync(file), false);
      else assert.equal(readFileSync(file, 'utf8'), createSkill(name).content);
      const wire = f.requests.find(packet => messageText(packet.messages.at(-1)) === 'CREATE ' + name)!;
      const guidance = messageText(wire.messages[0]);
      assert.ok(guidance.includes(foregroundSkillGuidance(writeApproval)));
      assert.match(guidance, writeApproval ? /propose a fix.*skill_manage/ : /fix it with skill_manage\(action='patch'\)/);
      assert.match(guidance, writeApproval ? /propose an update before finishing/ : /update it before finishing/);
      assert.equal(guidance.includes('Changes are staged until the user approves them.'), writeApproval);
      assert.match(guidance, /When you work out a non-trivial workflow, record it with skill_manage for future reuse\./);
      const tool = wire.tools.find((t: Packet) => t.function.name === 'skill_manage');
      assert.ok(tool.function.description.endsWith(writeApproval ? '成功时整批暂存为一项候选，用户启用后写入正式文件。'
        : '成功时立即写入，用户可以在「做法」中撤销。'));
      await app.work.wait(app.work.companionId);
    }
  } finally { abort.abort(); await listening; await app.close(); await f.close(); }
});

test('review changes only appear once in the main environment, never in own time or as an outreach trigger', { timeout: 10000 }, async () => {
  // Keep the accumulated hour on the same side of the local 05:00 boundary.
  const clock = workClock();
  const noon = new Date(clock.now()).setHours(12, 0, 0, 0) - clock.now();
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory,
    now: () => clock.now() + noon, random: () => 0, defaultModel: () => ({ provider: 'fake', id: 'fake' }) });
  const db = work.skills.candidates, cwd = tmp.dir('project'), root = tmp.dir('state/pi/miku-skills');
  const open = work.createSession('user', '普通会话', cwd), hidden = work.getSession(work.companionId);
  const seed = (name: string, id = open.id, title?: string, review = true) => db.stage(name, 'reason', { ...source, sessionId: id }, [
    { path: join(root, name, 'SKILL.md'), before: null, after: createSkill(name).content },
  ], [], title === undefined ? undefined : { title }, true, review)!;
  const main = work.companionId;
  try {
    work.reportPresence('here'); clock.tick(work, 0);
    await until(() => factory.pending.has(main));
    factory.finish(main, '早。'); await work.wait(main);

    seed('pending-method');
    const auto = seed('auto-method'), manual = seed('manual-method'), rejected = seed('rejected-method');
    seed('hidden-method', hidden.id);
    seed('pending-method', hidden.id); // All sources of a proposal must be eligible for review.
    const visiblePending = seed('visible-pending', open.id, '周报格式');
    const others = Array.from({ length: 3 }, (_, i) => 'extra-method-' + i);
    for (const name of others) seed(name);
    seed('direct-method', open.id, undefined, false);
    await db.decide(auto, 'approve', undefined, true);
    await db.decide(manual, 'approve');
    await db.decide(rejected, 'reject');
    clock.tick(work, 10 * 60_000); // Skill changes cannot trigger outreach.
    assert.equal(work.snapshot().runs.some(run => run.trigger === 'outreach'), false);
    assert.equal(work.snapshot().activity.running, false);
    // A greeting doesn't count as unanswered, so the first ordinary chat is due at 45 minutes.
    clock.tick(work, 35 * 60_000);
    await until(() => factory.pending.has(main));
    assert.equal(work.snapshot().runs.at(-1)?.trigger, 'outreach');
    assert.doesNotMatch(factory.inputs.at(-1)!.text, /新的做法|周报格式|auto-method/);
    factory.finish(main, 'NO_REPLY'); await work.wait(main);
    clock.tick(work, 15 * 60_000); // The first own-time threshold is one hour of presence.
    const ownId = () => factory.opened.find(o => o.ownTime)?.id;
    await until(() => !!ownId() && factory.pending.has(ownId()!));
    assert.equal(factory.inputs.filter(item => item.id === main).length, 2);
    assert.doesNotMatch(factory.inputs.find(item => item.id === ownId())!.text, /新的做法|周报格式|auto-method/);
    factory.finish(ownId()!, '整理了一下。');
    await until(() => !work.snapshot().activity.running);

    const first = work.submit(main, '工作有更新：完成。', 'notification');
    await work.wait(main);
    assert.equal(work.getRun(first.id).status, 'returned');
    const env = factory.environments.at(-1)!.text;
    assert.match(env, /「周报格式」等对方确认/);
    assert.match(env, /「auto-method」已用上/);
    for (const name of others) assert.ok(env.includes(`「${name}」等对方确认`));
    assert.doesNotMatch(env, /hidden-method|「pending-method」|manual-method|direct-method|rejected-method/);
    assert.equal(factory.inputs.at(-1)!.text, '工作有更新：完成。');
    await db.decide(visiblePending, 'approve');
    work.submit(main, '接着聊');
    clock.tick(work);
    await until(() => factory.pending.has(main));
    assert.doesNotMatch(factory.environments.at(-1)!.text, /新的做法/);
    factory.finish(main, '好。'); await work.wait(main);
    assert.equal(db.details(visiblePending).title, '周报格式');
  } finally { await work.close(); tmp.cleanup(); }
});

test('ordinary chat receives skill changes once before replying, never on a greeting or again after restart', async () => {
  const tmp = temporary(), factory = new ControlledFactory(), dataDir = tmp.dir('state');
  const clock = workClock();
  const options = { dataDir, companionPrompt: '', factory, now: clock.now,
    defaultModel: () => ({ provider: 'fake', id: 'fake' }) };
  let work = new WorkService(options);
  const db = work.skills.candidates, id = work.companionId;
  try {
    const session = work.createSession('user', '做法来源', tmp.dir('project'));
    const seed = (name: string) => db.stage(name, 'reason', { ...source, sessionId: session.id }, [
      { path: join(dataDir, 'pi', 'miku-skills', name, 'SKILL.md'), before: null, after: createSkill(name).content },
    ], [], undefined, true, true)!;
    const first = seed('first-method'), other = seed('other-method');
    work.setOwnTimeLevel('off');
    work.reportPresence('here'); clock.tick(work, 0);
    await until(() => factory.pending.has(id));
    assert.equal(work.snapshot().runs.at(-1)?.trigger, 'greeting');
    assert.doesNotMatch(factory.inputs.at(-1)!.text, /新的做法|first-method|other-method/);
    factory.finish(id, '早。'); await work.wait(id);

    const reply = async (text: string, check: (environment: string) => void) => {
      const run = await work.send(id, '说说工作做法');
      clock.tick(work);
      await until(() => factory.pending.has(id));
      assert.equal(factory.inputs.at(-1)!.text, '说说工作做法');
      check(factory.environments.at(-1)!.text);
      factory.finish(id, text); await work.wait(id);
      assert.equal(work.getRun(run.runId).status, 'returned');
    };
    await reply('好，说说工作。', env => {
      assert.match(env, /「first-method」等对方确认/);
      assert.match(env, /「other-method」等对方确认/);
      assert.ok(!env.includes(first) && !env.includes(other), 'candidate IDs stay out of the environment');
    });
    await db.decide(first, 'reject');
    await db.decide(other, 'approve');
    await reply('好。', env => assert.doesNotMatch(env, /新的做法/));
    seed('later-method');
    await reply('接着聊。', env => {
      assert.match(env, /「later-method」等对方确认/);
      assert.doesNotMatch(env, /first-method|other-method/);
    });
    await work.close();
    work = new WorkService(options);
    await reply('继续聊。', env => assert.doesNotMatch(env, /新的做法|first-method|other-method|later-method/));
  } finally { await work.close(); tmp.cleanup(); }
});

test('a routed review digests the compacted branch and extends the exact 24-message tail past tool results', { timeout: 45000 }, async()=>{
  const f=await fixture({},(packet,res)=>{
    if (packet.messages.at(-1)?.role === 'user' && ['Record 1', 'Record 3'].includes(messageText(packet.messages.at(-1))))
      return answer(res, { name: 'read', args: { path: 'data.txt' } });
    return answer(res,'answer');
  });
  writeFileSync(join(f.cwd,'data.txt'),'routed tool result');
  const path=join(f.pi,'models.json'), models=JSON.parse(readFileSync(path,'utf8'));
  models.providers.fixture.models.push({...models.providers.fixture.models[0],id:'reviewer'});
  writeFileSync(path,JSON.stringify(models));
  f.config.auxiliary={background_review:{enabled:false,provider:'fixture',model:'reviewer'}};
  const server=await startServer(f.config);
  try {
    const work=server.work,s=work.createSession('user','异模型',f.cwd);
    for(let i=1;i<=14;i++){await work.send(s.id,'Record '+i);await work.wait(s.id);}
    const ref = work.getSession(s.id).ref!;
    const entries = piEntries(ref);
    const firstUser = entries.findIndex(e => e.message?.role === 'user');
    const user = entries[firstUser]!;
    const timestamp = user.timestamp;
    const compact = { type:'compaction', id:'b0010001', parentId:'b0010000', firstKeptEntryId:'b0010001',
      timestamp, tokensBefore:100, summary:'COMPACTION_TARGET' };
    entries.splice(firstUser, 0, { type:'message', id:'b0010000', parentId:user.parentId, timestamp,
      message:{ role:'user', timestamp:user.message.timestamp, content:'OBSOLETE_RAW_HISTORY' } }, compact);
    user.parentId = compact.id;
    writeFileSync(ref, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n');
    const review=work.skills.request(s.id);assert.ok(review?.reviewId);await work.wait(review.reviewId);
    const p=f.requests.find(p=>p.model==='reviewer');assert.ok(p);
    const material=JSON.stringify(p.messages);
    assert.match(material,/Earlier conversation digest/);assert.match(material,/USER: Record 1/);
    assert.match(material,/Record 14/);
    assert.match(material,/COMPACTION_TARGET/);
    assert.match(material,/ASSISTANT\[tools: read\]/);
    assert.doesNotMatch(material,/OBSOLETE_RAW_HISTORY/);
    const fork = piEntries(work.getSession(review.reviewId).ref!).flatMap(e => e.type === 'message' && e.message.role !== 'system' ? [e.message] : []);
    const sourceMessages = entries.flatMap(e => e.type === 'message' && e.message.role !== 'system' ? [e.message] : []);
    assert.equal(sourceMessages.at(-24)?.role,'toolResult');
    assert.equal(fork.length, 1 + 25 + 2); // digest, extended tail, review prompt and response
    assert.match(fork[0]?.content, /^\[Earlier conversation digest/);
    assert.equal(fork[1]?.role,'assistant');
    assert.deepEqual(fork.slice(1,-2), sourceMessages.slice(-25));
  }finally{await server.close();await f.close();}
});

for (const { name, feedback, skillManaged, iterations, reviewed } of [
  { name: 'first worker delivery below the threshold does not review', feedback: undefined, skillManaged: false, iterations: 1, reviewed: false },
  { name: 'first worker delivery at the threshold reviews without feedback', feedback: undefined, skillManaged: false, iterations: 15, reviewed: true },
  { name: 'a follow-up to a delivered worker reviews below the threshold', feedback: 'followUp', skillManaged: false, iterations: 1, reviewed: true },
  { name: 'steering during the first worker turn reviews below the threshold', feedback: 'steer', skillManaged: false, iterations: 1, reviewed: true },
  { name: 'skill_manage in the latest worker turn returns to the threshold rule', feedback: 'followUp', skillManaged: true, iterations: 1, reviewed: false },
  { name: 'a worker that used skill_manage can still review on reaching the threshold', feedback: 'followUp', skillManaged: true, iterations: 15, reviewed: true },
] as const) test(name, async () => {
  const tmp = temporary(), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: tmp.dir('state'), companionPrompt: '', factory, notifyCompanion: false });
  try {
    const task = work.delegate('报表', '生成报表', tmp.dir('project'));
    const id = task.sessionId;
    const finish = async (modelIterations: number, skillManaged = false) => {
      await until(() => factory.pending.has(id));
      const pending = factory.pending.get(id)!;
      factory.pending.delete(id);
      pending.resolve({ text: '已交付', evidence: { end: 'entry', toolIterations: 0, modelIterations, skillManaged } });
      await work.wait(id);
    };
    if (feedback === 'followUp') {
      await finish(1);
      assert.equal(work.skills.status().length, 0);
      await work.send(id, '更改标题', feedback, 'delegation');
    } else if (feedback === 'steer') {
      await until(() => factory.pending.has(id));
      const receipt = await work.send(id, '更改标题', feedback, 'delegation');
      assert.equal(receipt.delivery, 'steering');
      assert.equal(work.skills.status().length, 0);
    }
    await finish(iterations, skillManaged);
    const reviews = work.skills.status();
    assert.equal(reviews.length, reviewed ? 1 : 0);
    if (reviewed) {
      const review = reviews[0]!;
      assert.equal(review.sourceId, id);
      await until(() => factory.pending.has(review.id));
      factory.finish(review.id); await work.wait(review.id);
      assert.equal(work.skills.status().length, 1);
    }
  } finally { await work.close(); tmp.cleanup(); }
});

test('scheduled work skips threshold reviews, remains selectable manually, and reviews after feedback', async()=>{
  const tmp=temporary(), factory=new ControlledFactory();
  let now=Date.now();
  const work=new WorkService({dataDir:tmp.dir('state'),companionPrompt:'',factory,skillInterval:2,now:()=>now,notifyCompanion:false});
  try {
    work.saveSchedule({title:'daily',goal:'scheduled',cwd:tmp.dir('task'),when:'in 1h'});
    now+=3600000;work.backgroundTick();
    const job=work.taskResult(work.listSchedules()[0]!.lastTaskId!);
    await until(()=>factory.pending.has(job.session.id));
    factory.pending.get(job.session.id)!.resolve({text:'done',evidence:{end:'entry',toolIterations:0,modelIterations:2}});
    await work.wait(job.session.id);
    assert.equal(work.skills.status().length,0);
    assert.ok(work.skills.sources().some(s=>s.id===job.session.id));
    const manual=work.skills.request(job.session.id);assert.ok(manual?.reviewId);
    await until(()=>factory.pending.has(manual.reviewId!));factory.finish(manual.reviewId);
    await work.wait(manual.reviewId);assert.equal(work.skills.status()[0]?.status,'returned');
    const followUp = await work.send(job.session.id, '下次导出保留小数', 'followUp', 'delegation');
    await until(() => factory.inputs.some(input => input.text === '下次导出保留小数'));
    factory.pending.get(job.session.id)!.resolve({ text: '已改好', evidence: { end: 'follow-up', toolIterations: 0, modelIterations: 1 } });
    await work.wait(job.session.id);
    const review = work.skills.status()[0]!;
    assert.notEqual(review.id, manual.reviewId);
    assert.deepEqual(work.getSession(review.id).skillReview?.runIds, [followUp.runId]);
    await until(() => factory.pending.has(review.id)); factory.finish(review.id);
    await work.wait(review.id); assert.equal(work.skills.status()[0]?.status, 'returned');
  }finally{await work.close();tmp.cleanup();}
});

test('a failed review resumes its budget after restart; newer source work gets a fresh full review',async()=>{
  const tmp=temporary(),dataDir=tmp.dir('state'),cwd=tmp.dir('project');
  let factory=new ControlledFactory();
  const options={dataDir,companionPrompt:'',automaticSkillReviews:false,notifyCompanion:false};
  let work=new WorkService({...options,factory});
  try {
    const s=work.createSession('user','resume',cwd);
    await work.send(s.id,'source one');await until(()=>factory.pending.has(s.id));factory.finish(s.id);await work.wait(s.id);
    const first=work.skills.request(s.id)!.reviewId!;await until(()=>factory.pending.has(first));
    factory.opened.findLast(o=>o.id===first)!.onEvent({type:'review-usage',iterations:15,inputTokens:733});
    await work.close();
    factory=new ControlledFactory();work=new WorkService({...options,factory});
    assert.equal(work.skills.status()[0]?.status,'interrupted');
    assert.equal(factory.inputs.length,0);
    assert.equal(work.skills.request(s.id)?.reviewId,first);
    await until(()=>factory.pending.has(first));
    assert.deepEqual(factory.opened.findLast(o=>o.id===first)!.reviewUsage,{iterations:15,inputTokens:733});
    factory.pending.get(first)!.reject(new Error('fixture model unavailable'));await work.wait(first);
    await work.send(s.id,'source two');await until(()=>factory.pending.has(s.id));factory.finish(s.id);await work.wait(s.id);
    const second=work.skills.request(s.id)!.reviewId!;
    assert.notEqual(second,first);await until(()=>factory.pending.has(second));
    const material=factory.inputs.find(i=>i.id===second)!.text;
    assert.match(material,/source one/);assert.match(material,/source two/);
    factory.finish(second);await work.wait(second);
  }finally{await work.close();tmp.cleanup();}
});
