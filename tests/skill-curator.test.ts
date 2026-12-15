import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { events, request } from '../src/client.js';
import { PiFactory } from '../src/harness/index.js';
import type { ServerEvent, SkillEntry, SkillsOverview } from '../src/protocol.js';
import { startServer } from '../src/server.js';
import { WorkService, type RunRecord, type WorkEvent } from '../src/work/index.js';
import { ControlledFactory, temporary, until } from './helpers.js';
import { answer, fixture, type Packet } from './model-fixture.js';

const hour = 3_600_000, day = 24 * hour;
const epoch = Date.parse('2026-12-06T00:00:00Z');
const iso = (time: number) => new Date(time).toISOString();
const manifest = (name: string) => `---\nname: ${name}\ndescription: Method for ${name}.\n---\nFollow the verified steps.\n`;
const create = (name: string, category?: string) => ({ name, category, action: 'create', content: manifest(name) });
const manage = (...operations: object[]) => ({ name: 'skill_manage', args: { operations } });
const view = (name: string) => ({ name: 'skill_view', args: { name } });
const put = (directory: string, name?: string) => {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'SKILL.md');
  writeFileSync(file, name ? manifest(name) : '---\ndescription: Uses directory name.\n---\nFallback.\n');
  return file;
};
const activityDb = (dataDir: string) => new DatabaseSync(join(dataDir, 'skill-candidates.sqlite'));
const lastRun = (db: DatabaseSync) => db.prepare('SELECT lastRunAt FROM skill_curator').get()?.lastRunAt;
const row = (db: DatabaseSync, name: string) => db.prepare('SELECT * FROM skill_activity WHERE name=?').get(name);
const message = (value: Packet) => typeof value.content === 'string' ? value.content
  : value.content?.filter((part: Packet) => part.type === 'text').map((part: Packet) => part.text).join('') ?? '';

test('Pi skill usage and review provenance reach the shared HTTP library', { timeout: 90_000 }, async () => {
  let now = epoch;
  const reads = new Map<string, { path: string; offset?: number }>();
  const f = await fixture({}, (packet, res) => {
    const last = packet.messages.at(-1)!;
    const input = message(last);
    const tool = last.role === 'tool';
    if (!tool && reads.has(input)) return answer(res, { name: 'read', args: reads.get(input)! });
    if (!tool && input === 'FRONT_CREATE') return answer(res, manage(create('foreground')));
    if (!tool && input === 'VIEW') return answer(res, view('existing'));
    if (input.includes('CURATOR_AUTO')) return answer(res, view('review-view'));
    if (tool && input.includes('Method for review-view.')) return answer(res, manage(
      create('aging', 'classified'), create('fixed'), create('recently-used'), create('recently-edited')));
    if (!tool && input.includes('CURATOR_APPROVAL')) return answer(res, manage(create('approval')));
    if (!tool && input === 'EDIT') return answer(res, manage({
      name: 'recently-edited', action: 'write_file', file_path: 'references/update.txt', file_content: 'Follow the revised steps.',
    }));
    return answer(res, 'fixture done');
  });
  const data = f.config.dataDir, root = join(f.pi, 'miku-skills');
  f.config.auxiliary!.background_review.enabled = false;
  const shared = put(join(root, 'tools', 'actual-dir'), 'existing');
  put(join(root, 'fallback'));
  put(join(root, '.ignored', 'hidden-skill'), 'hidden-skill');
  put(join(root, 'review-view'), 'review-view');
  const external = put(join(f.cwd, '.pi', 'skills', 'external'), 'external');
  const packageHome = f.tmp.dir('local-package');
  writeFileSync(join(packageHome, 'package.json'), JSON.stringify({ name: 'test-skill-package', pi: { skills: ['skills'] } }));
  const packaged = put(join(packageHome, 'skills', 'packaged'), 'packaged');
  writeFileSync(join(f.pi, 'settings.json'), JSON.stringify({ cacheWarming: 'off', packages: [packageHome] }));
  writeFileSync(join(f.pi, 'trust.json'), JSON.stringify({ [f.cwd]: true }));
  reads.set('READ_SHARED', { path: relative(f.cwd, shared) });
  reads.set('READ_EXTERNAL', { path: external });
  reads.set('READ_PACKAGE', { path: packaged });
  reads.set('READ_BAD_OFFSET', { path: shared, offset: 999 });
  reads.set('READ_RECENT', { path: join(root, 'recently-used', 'SKILL.md') });
  const app = await startServer(f.config, new PiFactory(f.config), () => now);
  const work = app.work, db = activityDb(data);
  const abort = new AbortController(), invalidations: ServerEvent[] = [];
  const listening = events(data, event => { if (event.type === 'skills') invalidations.push(event); }, abort.signal);
  const get = () => request<SkillsOverview>(data, '/skills');
  const library = (name: string, action: 'pin' | 'restore', body: object = {}) =>
    request<SkillEntry>(data, `/skills/library/${encodeURIComponent(name)}/${action}`, body);
  const turn = async (id: string, input: string) => {
    const receipt = await work.send(id, input);
    if (id === work.companionId) { now += 3000; work.backgroundTick(); }
    await work.wait(id);
    assert.equal(work.getRun(receipt.runId).status, 'returned', work.getRun(receipt.runId).error);
  };
  try {
    assert.deepEqual((await get()).skills.map(item => item.name), ['existing', 'fallback', 'review-view']);
    assert.deepEqual((await get()).skills[1], { name: 'fallback', description: 'Uses directory name.', managed: false, pinned: false });
    const worker = work.delegate('Foreground', 'READ_SHARED', f.cwd);
    await work.wait(worker.sessionId);
    assert.equal(row(db, 'existing')?.usedAt, iso(now));
    now++;
    await turn(worker.sessionId, 'READ_BAD_OFFSET');
    assert.equal(row(db, 'existing')?.usedAt, iso(epoch));
    assert.ok(work.snapshot().runs.some(run => run.notices?.some(item => /Offset 999/.test(item.text))));
    await turn(worker.sessionId, 'READ_EXTERNAL');
    await turn(worker.sessionId, 'READ_PACKAGE');
    assert.equal(row(db, 'external'), undefined);
    assert.equal(row(db, 'packaged'), undefined);
    await turn(worker.sessionId, 'VIEW');
    assert.equal(row(db, 'existing')?.usedAt, iso(now));
    now++;
    await turn(worker.sessionId, '/skill:existing fixture arguments');
    assert.match(message(f.requests.at(-1)!.messages.at(-1)), /^<skill name="existing"/);
    assert.equal((await get()).skills.find(item => item.name === 'existing')?.usedAt, iso(now));
    await turn(worker.sessionId, '/skill:packaged check');
    assert.match(message(f.requests.at(-1)!.messages.at(-1)), /^<skill name="packaged"/);
    assert.equal(row(db, 'packaged'), undefined);
    await turn(worker.sessionId, 'FRONT_CREATE');
    assert.equal(row(db, 'foreground')?.managed, 0);
    assert.equal(row(db, 'foreground')?.touchedAt, iso(now));
    assert.equal(row(db, 'existing')?.managed, 0);

    const auto = work.skills.request(worker.sessionId, true, 'CURATOR_AUTO')!;
    await work.wait(auto.reviewId!);
    assert.equal(row(db, 'review-view')?.usedAt, iso(now));
    assert.equal(row(db, 'aging')?.managed, 1);
    assert.equal(row(db, 'aging')?.managedAt, iso(now));
    assert.equal(row(db, 'aging')?.touchedAt, iso(now));
    const createdAt = now;
    work.skills.setWriteApproval(true);
    const approval = work.skills.request(worker.sessionId, true, 'CURATOR_APPROVAL')!;
    await work.wait(approval.reviewId!);
    const proposal = (await get()).candidates.find(item => item.name === 'approval')!;
    assert.equal(proposal.status, 'pending');
    assert.equal(row(db, 'approval'), undefined);
    assert.equal((await get()).skills.some(item => item.name === 'approval'), false);
    await work.wait(work.companionId);
    now += 2 * hour;
    work.backgroundTick();
    assert.equal(lastRun(db), iso(now));
    const seed = now;
    now = createdAt + day;
    await request(data, `/skills/${proposal.id}/approve`, {});
    assert.equal(row(db, 'approval')?.managed, 1);
    assert.equal(row(db, 'approval')?.managedAt, iso(now));
    work.skills.setWriteApproval(false);
    await work.wait(work.companionId);
    await turn(worker.sessionId, 'READ_RECENT');
    // A new runtime sees the reviews' files. Adding a new support file does
    // not require a prior view, isolating the effect of touchedAt.
    const opened = work.delegate('Old runtime', 'EDIT', f.cwd);
    await work.wait(opened.sessionId);
    await work.wait(work.companionId);
    assert.equal(row(db, 'recently-used')?.usedAt, iso(now));
    assert.equal(row(db, 'recently-edited')?.touchedAt, iso(now));
    assert.equal(row(db, 'recently-edited')?.usedAt, null);
    assert.equal(row(db, 'recently-edited')?.managedAt, iso(createdAt));
    assert.match(readFileSync(join(root, 'recently-edited', 'references', 'update.txt'), 'utf8'), /revised/);
    assert.equal((await library('fixed', 'pin', { pinned: true })).pinned, true);
    await assert.rejects(library('fixed', 'pin', { pinned: 'false' }), /布尔值/);
    await assert.rejects(library('bad/name', 'pin', { pinned: true }), /无效技能名称/);

    const original = join(root, 'classified', 'aging');
    const archive = join(root, '.archive');
    const duplicate = put(join(archive, 'aging'), 'aging');
    const asset = join(original, 'asset.txt');
    writeFileSync(asset, 'entire directory preserved');
    now = seed + 7 * day - 1;
    work.backgroundTick();
    assert.equal(lastRun(db), iso(seed));
    now = createdAt + 30 * day;
    const previousEvents = invalidations.length;
    work.backgroundTick();
    await until(() => invalidations.length > previousEvents);
    assert.equal(lastRun(db), iso(now));
    const moved = join(archive, 'aging-' + iso(now).slice(0, 19).replace(/[-T:]/g, ''));
    assert.equal(row(db, 'aging')?.archivePath, moved);
    assert.equal(readFileSync(join(moved, 'asset.txt'), 'utf8'), 'entire directory preserved');
    assert.equal(readFileSync(duplicate, 'utf8'), manifest('aging'));
    assert.equal(existsSync(original), false);
    const entries = (await get()).skills;
    assert.deepEqual(entries.find(item => item.name === 'aging'), { name: 'aging', description: 'Method for aging.',
      managed: true, pinned: false, archivedAt: iso(now) });
    for (const name of ['fixed','foreground','existing','approval','recently-used','recently-edited']) {
      assert.equal(entries.find(item => item.name === name)?.archivedAt, undefined, name);
    }

    const system = (input: string) => {
      const packet = f.requests.findLast(packet => message(packet.messages.at(-1)) === input);
      assert.ok(packet);
      return packet.messages.filter((item: Packet) => item.role === 'system' || item.role === 'developer').map(message).join('\n');
    };
    await turn(opened.sessionId, 'OLD_RUNTIME');
    assert.match(system('OLD_RUNTIME'), /<name>aging<\/name>/);
    const fresh = work.createSession('user', 'New runtime', f.cwd);
    await turn(fresh.id, 'NEW_RUNTIME');
    assert.doesNotMatch(system('NEW_RUNTIME'), /<name>aging<\/name>/);

    const conflict = put(original, 'local-original');
    await assert.rejects(library('aging', 'restore'), /原位置已存在/);
    assert.equal(readFileSync(conflict, 'utf8'), manifest('local-original'));
    unlinkSync(conflict); rmdirSync(original);
    const sameName = put(join(root, 'elsewhere'), 'aging');
    await assert.rejects(library('aging', 'restore'), /同名 Skill/);
    assert.equal(readFileSync(sameName, 'utf8'), manifest('aging'));
    unlinkSync(sameName); rmdirSync(dirname(sameName));
    assert.ok(existsSync(moved));
    rmdirSync(dirname(original));
    now += hour;
    const restoredNotice = invalidations.length;
    const restored = await library('aging', 'restore');
    assert.equal(restored.managed, true);
    assert.equal(restored.archivedAt, undefined);
    assert.equal(row(db, 'aging')?.touchedAt, iso(now));
    assert.equal(row(db, 'aging')?.archivePath, null);
    assert.equal(readFileSync(asset, 'utf8'), 'entire directory preserved');
    assert.equal(existsSync(moved), false);
    await until(() => invalidations.length > restoredNotice);
    await turn(fresh.id, 'AFTER_RESTORE');
    assert.match(system('AFTER_RESTORE'), /<name>aging<\/name>/);

    const pinNotice = invalidations.length;
    assert.equal((await library('fixed', 'pin', { pinned: false })).pinned, false);
    await until(() => invalidations.length > pinNotice);
    assert.equal(row(db, 'fixed')?.touchedAt, iso(createdAt));
    now = createdAt + 37 * day;
    work.backgroundTick();
    assert.ok(existsSync(original));
    assert.equal(row(db, 'aging')?.archivedAt, null);
    assert.equal(row(db, 'fixed')?.archivedAt, iso(now));
    assert.ok(invalidations.every(event => Object.keys(event).sort().join() === 'seq,sessionId,type'));
  } finally { abort.abort(); await listening; db.close(); await app.close(); await f.close(); }
});

test('Curator waits for all work and first eligible tick only seeds; linked dirs warn without blocking others', async () => {
  let now = epoch;
  const tmp = temporary(), data = tmp.dir('state'), factory = new ControlledFactory();
  const work = new WorkService({ dataDir: data, companionPrompt: '', factory, notifyCompanion: false, automaticSkillReviews: false, now: () => now });
  const db = activityDb(data), runs = new DatabaseSync(join(data, 'work.sqlite'));
  const notices: WorkEvent[] = [];
  work.subscribe(event => { if (event.type === 'notice') notices.push(event); });
  try {
    const root = join(data, 'pi', 'miku-skills');
    const pending = work.createSession('user', 'queued-only', tmp.dir('project'));
    const run: RunRecord = { id: 'admission-queue-fixture', sessionId: pending.id, input: 'queued', source: 'user',
      status: 'queued', startedAt: '', directives: [] };
    runs.prepare('INSERT INTO runs VALUES (?,?)').run(run.id, JSON.stringify(run));
    work.backgroundTick();
    assert.equal(lastRun(db), undefined, 'queued alone blocks initialization');
    runs.prepare('DELETE FROM runs WHERE id=?').run(run.id);
    // Seed aged rows to test the first tick before any Curator timestamp exists.
    for (const name of ['aging','link','missing']) {
      const path = join(root, name);
      if (name === 'aging') put(path, name);
      else if (name === 'link') {
        const outside = tmp.dir('outside');
        put(outside, name);
        symlinkSync(outside, path, 'junction');
      }
      db.prepare('INSERT INTO skill_activity (name,path,managed,managedAt) VALUES (?,?,1,?)').run(name, path, iso(epoch - 31 * day));
    }
    const userSkill = join(data, 'pi', 'skills', 'user-retired');
    put(userSkill, 'user-retired');
    db.prepare('INSERT INTO skill_activity (name,path,managed,managedAt) VALUES (?,?,1,?)').run('user-retired', userSkill, iso(epoch - 31 * day));
    await work.send(work.companionId, 'busy');
    now += 3000; work.backgroundTick();
    await until(() => factory.pending.has(work.companionId));
    now += 3 * hour;
    work.backgroundTick();
    assert.equal(lastRun(db), undefined, 'active companion blocks initialization');
    factory.finish(work.companionId); await work.wait(work.companionId);
    now += 2 * hour - 1;
    work.backgroundTick();
    assert.equal(lastRun(db), undefined, 'less than two hours idle');
    now++;
    work.backgroundTick();
    assert.equal(lastRun(db), iso(now));
    assert.ok(existsSync(join(root, 'aging', 'SKILL.md')));
    assert.equal(existsSync(join(root, '.archive')), false);
    now += 7 * day;
    work.backgroundTick();
    assert.equal(lastRun(db), iso(now));
    assert.equal(row(db, 'aging')?.archivedAt, iso(now));
    assert.equal(row(db, 'link')?.archivedAt, null);
    assert.equal(row(db, 'missing')?.archivedAt, null);
    assert.equal(row(db, 'user-retired')?.archivedAt, null);
    assert.ok(existsSync(join(userSkill, 'SKILL.md')));
    assert.ok(existsSync(join(root, 'link', 'SKILL.md')));
    assert.equal(notices.length, 1);
    assert.equal(notices[0]!.level, 'warning');
    assert.match(notices[0]!.text!, /链接重定向/);
    assert.equal(work.snapshot().storageError, undefined);
  } finally { runs.close(); db.close(); await work.close(); tmp.cleanup(); }
});
