import { checkScripts } from './checks.js';
import { scanChanges } from './hermes.js';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTwoFilesPatch } from 'diff';
import { checkedFile, contents, Curator } from './curator.js';

export type CandidateStatus = 'pending' | 'applying' | 'applied' | 'rejected' | 'reverting' | 'reverted';
export interface SkillChange { main?: string; path: string; before: string | null; after: string | null; }
export interface SkillSource { sessionId: string; title: string; runIds: string[]; }
interface CandidateDescription { title: string; summary?: string; rationale?: string; }
export interface SkillCandidate {
  id: string; name: string; reason: string; status: CandidateStatus; sources: SkillSource[];
  changes: SkillChange[]; createdDirectories?: string[]; checks?: string[]; createdAt: string;
  title?: string; summary?: string; rationale?: string; auto?: true; review?: true;
}

function readCandidate(body: unknown): SkillCandidate {
  // Do not expose the retired flag from saved candidates.
  const { mentioned: _, ...item } = JSON.parse(String(body)) as SkillCandidate & { mentioned?: boolean };
  return item;
}

function replaceFile(path: string, content: string | null) {
  checkedFile(path);
  if (content === null) { unlinkSync(path); return; }
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), '.' + randomUUID() + '.tmp');
  const mode = lstatSync(path, { throwIfNoEntry: false })?.mode ?? 0o600;
  const fd = openSync(temporary, 'wx', mode);
  try {
    try { writeFileSync(fd, content); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(temporary, path);
  } finally { if (existsSync(temporary)) unlinkSync(temporary); }
}

const below = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

export class Candidates {
  private readonly db: DatabaseSync;
  readonly library: Curator;
  readonly directory: string;
  constructor(dataDir: string, readonly keyNames: string[] = [], readonly changed: (manualChange?: boolean) => void = () => {}, now = Date.now) {
    this.db = new DatabaseSync(join(dataDir, 'skill-candidates.sqlite'));
    this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS candidates (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE IF NOT EXISTS review_drafts (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
    this.directory = resolve(dataDir, 'pi', 'miku-skills');
    mkdirSync(this.directory, { recursive: true });
    this.library = new Curator(this.db, this.directory, changed, now);
    this.migrateCreatedSkills(resolve(dataDir, 'pi', 'skills'));
  }
  private migrateCreatedSkills(legacy: string) {
    const candidates = this.all();
    const folders = new Set(candidates.filter(item => ['applied', 'applying', 'reverting'].includes(item.status))
      .flatMap(item => item.changes.filter(change => change.before === null && change.after !== null
        && basename(change.path) === 'SKILL.md' && (!change.main || change.main === change.path))
        .map(change => dirname(change.path)))
      .filter(folder => below(legacy, folder) && !relative(legacy, folder).split(sep).some(part => part.startsWith('.'))));
    for (const folder of folders) {
      const target = join(this.directory, relative(legacy, folder));
      const activity = this.db.prepare('SELECT archivePath FROM skill_activity WHERE path=? AND archivedAt IS NOT NULL').get(folder);
      const archive = typeof activity?.archivePath === 'string' && below(join(legacy, '.archive'), activity.archivePath)
        ? activity.archivePath : undefined;
      const newArchive = archive && join(this.directory, relative(legacy, archive));
      const from = archive ?? folder, to = newArchive ?? target;
      try {
        if (!lstatSync(checkedFile(join(from, 'SKILL.md')), { throwIfNoEntry: false })?.isFile()
          || (archive && lstatSync(folder, { throwIfNoEntry: false }))
          || lstatSync(checkedFile(target), { throwIfNoEntry: false }) || lstatSync(checkedFile(to), { throwIfNoEntry: false })) continue;
        mkdirSync(dirname(to), { recursive: true });
        renameSync(from, to);
      } catch { continue; } // Leave the original files and records alone if the move cannot be made.

      const remap = (path: string) => !relative(folder, path) ? target
        : below(folder, path) ? join(target, relative(folder, path)) : path;
      const changePaths = (change: SkillChange) => ({ ...change, path: remap(change.path), ...(change.main && { main: remap(change.main) }) });
      try {
        this.checkpoint(() => {
          for (const item of candidates) {
            if (!item.changes.some(change => below(folder, change.path) || (change.main && below(folder, change.main)))) continue;
            item.changes = item.changes.map(changePaths);
            item.createdDirectories = item.createdDirectories?.map(remap).filter(dir => item.changes.some(change => below(dir, change.path)));
            this.save(item);
          }
          for (const row of this.db.prepare('SELECT id,body FROM review_drafts').all()) {
            const draft = JSON.parse(String(row.body));
            const entries: [string, string, SkillChange[]][] = Array.isArray(draft) ? draft : draft.entries;
            if (!entries.some(([, main]) => below(folder, main))) continue;
            const updated = entries.map(([name, main, changes]) => [name, remap(main), changes.map(changePaths)]);
            this.saveDraft(String(row.id), JSON.stringify(Array.isArray(draft) ? updated : { ...draft, entries: updated }));
          }
          this.db.prepare('UPDATE skill_activity SET path=? WHERE path=?').run(target, folder);
          if (archive && newArchive) this.db.prepare('UPDATE skill_activity SET archivePath=? WHERE path=? AND archivePath=?').run(newArchive, target, archive);
        });
      } catch (error) {
        renameSync(to, from);
        throw error;
      }
    }
  }
  // Checkpoint staged edits while a lower-priority review yields its worker slot.
  draft(id: string): string | undefined {
    const row = this.db.prepare('SELECT body FROM review_drafts WHERE id=?').get(id);
    return row ? String(row.body) : undefined;
  }
  saveDraft(id: string, body?: string) {
    if (body === undefined) this.db.prepare('DELETE FROM review_drafts WHERE id=?').run(id);
    else this.db.prepare('INSERT OR REPLACE INTO review_drafts VALUES (?,?)').run(id, body);
  }
  close() { this.db.close(); }
  private all(): SkillCandidate[] {
    return this.db.prepare('SELECT body FROM candidates ORDER BY rowid DESC').all().map(row => readCandidate(row.body));
  }
  list() { return this.all().map(({ changes, createdDirectories, review, ...item }) => ({ ...item, title: item.title ?? item.name, files: changes.map(change => change.path) })); }
  reviewChanges(allowed: (sessionId: string) => boolean) {
    return this.all().flatMap(({ id, name, title, sources, status, auto, review }) =>
      review && (status === 'pending' || (status === 'applied' && auto)) && sources.every(s => allowed(s.sessionId))
        ? [{ id, title: title ?? name, status }] : []);
  }
  // Pi's current loader may predate a skill created in this session. Only add manifests we wrote here.
  autoCreatedFiles(sessionId: string) {
    return new Set(this.all().filter(item => item.status === 'applied' && item.auto && item.sources.some(s => s.sessionId === sessionId))
      .flatMap(item => item.changes.filter(c => c.path === c.main && c.before === null && c.after !== null).map(c => c.path)));
  }
  private find(id: string): SkillCandidate {
    const row = this.db.prepare('SELECT body FROM candidates WHERE id=?').get(id);
    if (!row) throw new Error('找不到 Skill 候选');
    return readCandidate(row.body);
  }
  summarize(ids: string[]) {
    return ids.map(id => {
      const { name, title, changes } = this.find(id);
      const names = name.split(', ');
      const main = changes.find(change => (change.main === change.path || (!change.main && basename(change.path) === 'SKILL.md'))
        && (names.length === 1 || basename(dirname(change.path)) === names[0]));
      const action = main?.before === null ? '新建' : main?.after === null ? '删除' : '修改';
      return action + '做法『' + (title ?? name) + '』';
    }).join('；');
  }
  details(id: string) {
    const { changes, createdDirectories, review, ...item } = this.find(id);
    const conflicts: string[] = [];
    if (['pending', 'applied', 'applying', 'reverting'].includes(item.status)) {
      for (const change of changes) {
        try {
          const applying = item.status === 'pending' || item.status === 'applying';
          const expected = applying ? change.before : change.after;
          const current = contents(change.path);
          if ((item.status === 'applying' || item.status === 'reverting') && current === (applying ? change.after : change.before)) continue;
          if (expected !== current) conflicts.push(createTwoFilesPatch('候选依据/' + change.path, '当前文件/' + change.path, expected ?? '', current ?? ''));
        } catch (error) { conflicts.push(String(error)); }
      }
    }
    return { ...item, title: item.title ?? item.name, conflicts, diff: changes.map(change => createTwoFilesPatch(
      change.before === null ? '/dev/null' : change.path, change.after === null ? '/dev/null' : change.path,
      change.before ?? '', change.after ?? '', undefined, undefined, { context: Infinity })).join('\n') };
  }
  private save(candidate: SkillCandidate) {
    this.db.prepare('INSERT INTO candidates VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body').run(candidate.id, JSON.stringify(candidate));
  }
  stage(name: string, reason: string, source: SkillSource, changes: SkillChange[], checks: string[] = [], metadata?: CandidateDescription, deduplicate = true, review = false): string | undefined {
    changes = changes.filter(change => change.before !== change.after).sort((a,b) => a.path.localeCompare(b.path));
    if (!changes.length) return;
    const rows = deduplicate ? this.db.prepare("SELECT body FROM candidates WHERE json_extract(body,'$.status')='pending' AND json_extract(body,'$.changes[0].path')=?").all(changes[0]!.path) : [];
    const existing = rows.map(row => readCandidate(row.body)).find(item =>
      !!item.review === review && item.changes.length === changes.length && item.changes.every((c,i) =>
        c.path === changes[i]!.path && c.before === changes[i]!.before && c.after === changes[i]!.after));
    if (existing) {
      if (!existing.sources.some(item => JSON.stringify(item) === JSON.stringify(source))) existing.sources.push(source);
      existing.title ??= metadata?.title;
      existing.summary ??= metadata?.summary;
      existing.rationale ??= metadata?.rationale;
      this.save(existing); return existing.id;
    }
    const candidate: SkillCandidate = { id: randomUUID(), name, reason, ...metadata, status: 'pending', changes, checks, sources: [source],
      createdAt: new Date().toISOString(), ...(review && { review: true }) };
    this.save(candidate);
    return candidate.id;
  }
  discardPending(id: string) {
    this.db.prepare("DELETE FROM candidates WHERE id=? AND json_extract(body,'$.status')='pending'").run(id);
  }
  checkpoint<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = operation(); this.db.exec('COMMIT'); return value; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  async decide(id: string, action: 'approve' | 'reject' | 'undo', authorize: () => void = () => {}, auto = false) {
    authorize();
    let item = this.find(id);
    if (action === 'approve' && (item.status === 'pending' || item.status === 'applying')) {
      for (const change of item.changes) checkedFile(change.path);
      await scanChanges(item.changes, this.keyNames);
      await checkScripts(item.changes, true);
      authorize();
      item = this.find(id); // A concurrent decision may have finished while scanning.
    }
    const final = action === 'approve' ? 'applied' : action === 'reject' ? 'rejected' : 'reverted';
    if (item.status === final) return this.details(id);
    if (action === 'reject') {
      if (item.status !== 'pending') throw new Error('只能拒绝待审候选');
    } else {
      const undo = action === 'undo';
      const progress = undo ? 'reverting' : 'applying';
      const resuming = item.status === progress;
      if (!resuming && item.status !== (undo ? 'applied' : 'pending')) throw new Error('候选状态与操作不符');
      if (!undo) {
        for (const change of item.changes) {
          if (!change.main) continue; // Old persisted candidates have no manifest field.
          checkedFile(change.main);
          const created = item.changes.some(f => f.path === change.main && f.before === null && f.after !== null);
          if (!created && change.path !== change.main && contents(change.main) === null)
            throw new Error('请先启用创建此技能的候选。');
          if (!resuming && created && change.path === change.main && existsSync(dirname(change.main)) && readdirSync(dirname(change.main)).length)
            throw new Error('技能目录已经变化，不能接管非空目录。');
        }
      }
      const files = item.changes.map(change => ({ path: change.path, before: undo ? change.after : change.before, after: undo ? change.before : change.after }));
      const check = (file: typeof files[number]) => {
        const current = contents(file.path);
        if (resuming && current === file.after) return false;
        if (current !== file.before) throw new Error('技能文件已经变化，请查看并处理差异：' + file.path);
        return true;
      };
      files.forEach(check);
      if (!undo && !resuming) {
        const created = new Set<string>();
        for (const file of files) {
          for (let dir = dirname(file.path); !existsSync(dir); dir = dirname(dir)) created.add(dir);
        }
        item.createdDirectories = [...created].sort((a,b) => b.length - a.length);
      }
      if (undo && item.changes.some(c => c.path === c.main && c.before === null)) {
        const depends = this.all().some(other => other.id !== id && ['applied','applying','reverting'].includes(other.status)
          && other.changes.some(c => item.changes.some(base => base.path === base.main && base.before === null && base.path === c.main)));
        if (depends) throw new Error('请先撤回此技能后续启用的候选。');
      }
      if (item.status !== progress) { item.status = progress; this.save(item); this.changed(); }
      for (const file of files) if (check(file)) replaceFile(file.path, file.after);
      if (undo) for (const dir of item.createdDirectories ?? []) {
        checkedFile(dir);
        if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
      }
    }
    if (final === 'applied' && auto) item.auto = true;
    item.status = final;
    this.checkpoint(() => {
      if (action !== 'reject') this.library.touch(item.changes, !!item.review, action === 'undo');
      this.save(item);
    });
    this.changed(!auto && action !== 'reject');
    return this.details(id);
  }
}
