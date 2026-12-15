import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parse } from 'yaml';
import type { SkillEntry } from '../protocol.js';
import type { SkillChange } from './candidates.js';

export const skillIdentifier = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
export function safeSegment(name: string) {
  return !!name && name !== '.' && name !== '..' && !/[<>:"|?*\\/\x00-\x1f]/.test(name)
    && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

// Check the physical path on every operation. An ancestor may have become a
// link or junction since review (or since the directory was archived).
export function checkedFile(path: string): string {
  path = resolve(path);
  let parent = path;
  while (!existsSync(parent)) {
    if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('技能路径含失效链接');
    const next = dirname(parent);
    if (next === parent) throw new Error('技能目录不可用');
    parent = next;
  }
  if (relative(realpathSync(parent), parent)) throw new Error('技能路径已被链接重定向，请重新复盘');
  return path;
}

export function contents(path: string): string | null {
  checkedFile(path);
  if (!existsSync(path)) return null;
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}

type Manifest = Pick<SkillEntry, 'name' | 'description'> & { path: string };
interface Activity {
  name: string; path: string; usedAt: string | null; touchedAt: string | null;
  managed: number; managedAt: string | null; pinned: number; archivedAt: string | null; archivePath: string | null;
}

const hour = 60 * 60 * 1000, day = 24 * hour;
const iso = (time: number) => new Date(time).toISOString();
const hidden = (part: string) => part.startsWith('.') || part === 'node_modules';
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });

function header(content: string | null): { name?: unknown; description?: unknown } {
  const match = content?.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  try { return match ? parse(match[1]!) ?? {} : {}; } catch { return {}; }
}

function within(root: string, path: string) {
  const rel = relative(root, path);
  return rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel) ? rel.split(sep) : undefined;
}

export class Curator {
  private readonly root: string;
  private readonly archive: string;
  constructor(private db: DatabaseSync, root: string, private changed: () => void, private now: () => number) {
    this.root = root;
    this.archive = join(this.root, '.archive');
    db.exec(`
      CREATE TABLE IF NOT EXISTS skill_activity (
        name TEXT PRIMARY KEY, path TEXT NOT NULL, usedAt TEXT, touchedAt TEXT,
        managed INTEGER NOT NULL DEFAULT 0, managedAt TEXT, pinned INTEGER NOT NULL DEFAULT 0,
        archivedAt TEXT, archivePath TEXT
      );
      CREATE TABLE IF NOT EXISTS skill_curator (id INTEGER PRIMARY KEY CHECK (id=1), lastRunAt TEXT NOT NULL);
    `);
  }

  private manifest(file: string): Manifest | undefined {
    checkedFile(file);
    if (!stat(file)?.isFile()) return;
    const { name, description } = header(contents(file));
    if (basename(file) !== 'SKILL.md' && !(typeof description === 'string' && description.trim())) return;
    const path = dirname(file);
    return { path, name: typeof name === 'string' && name ? name : basename(path),
      description: typeof description === 'string' && description.trim() ? description : undefined };
  }

  private activeManifest(file: string) {
    const parts = within(this.root, file);
    if (!parts || parts.some(hidden) || (basename(file) !== 'SKILL.md' && !(parts.length === 1 && file.endsWith('.md')))) return;
    return this.manifest(file);
  }

  private active(): Manifest[] {
    if (!stat(this.root)?.isDirectory()) return [];
    checkedFile(this.root);
    const found: Manifest[] = [];
    const visit = (dir: string) => {
      const main = join(dir, 'SKILL.md');
      if (stat(main)?.isFile()) {
        const skill = this.manifest(main);
        if (skill) found.push(skill);
        return;
      }
      for (const item of readdirSync(dir, { withFileTypes: true })) {
        if (hidden(item.name)) continue;
        const file = join(dir, item.name);
        if (item.isDirectory()) visit(file);
        else if (dir === this.root && item.isFile() && item.name.endsWith('.md')) {
          const skill = this.manifest(file);
          if (skill) found.push(skill);
        }
      }
    };
    visit(this.root);
    return found;
  }

  private row(name: string) {
    return this.db.prepare('SELECT * FROM skill_activity WHERE name=?').get(name) as Activity | undefined;
  }

  private entry(skill: Manifest, row?: Activity): SkillEntry {
    const { name, description } = skill;
    return { name, description, usedAt: row?.usedAt ?? undefined, managed: !!row?.managed, pinned: !!row?.pinned,
      archivedAt: row?.archivedAt ?? undefined };
  }

  private activeEntry(skill: Manifest) {
    const row = this.row(skill.name);
    const active = row && !row.archivedAt ? { ...row, managed: row.path === skill.path ? row.managed : 0 } : undefined;
    return this.entry(skill, active);
  }

  private archivedManifest(row: Activity): Manifest {
    if (!row.archivePath || within(this.archive, row.archivePath)?.length !== 1) throw new Error('归档 Skill 路径无效');
    const skill = this.manifest(join(row.archivePath, 'SKILL.md'));
    if (!skill) throw new Error('归档 Skill 文件不存在');
    return { ...skill, name: row.name };
  }

  list(): SkillEntry[] {
    const entries = this.active().map(skill => this.activeEntry(skill));
    const archived = this.db.prepare('SELECT * FROM skill_activity WHERE archivedAt IS NOT NULL').all() as unknown as Activity[];
    for (const row of archived) {
      if (!within(this.root, row.path)) continue;
      let skill: Manifest = { name: row.name, path: row.archivePath ?? row.path };
      try { skill = this.archivedManifest(row); } catch { /* Keep the record visible if its files are unavailable. */ }
      entries.push(this.entry(skill, row));
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  use(target: { path: string } | { name: string }) {
    const skill = 'path' in target ? this.activeManifest(target.path) : this.active().find(skill => skill.name === target.name);
    if (!skill || this.row(skill.name)?.archivedAt) return;
    const at = iso(this.now());
    const result = this.db.prepare(`INSERT INTO skill_activity (name,path,usedAt) VALUES (?,?,?)
      ON CONFLICT(name) DO UPDATE SET usedAt=excluded.usedAt
      WHERE usedAt IS NULL OR usedAt<excluded.usedAt`).run(skill.name, skill.path, at);
    if (result.changes) this.changed();
  }

  // Called within the candidate checkpoint after writes, including when an
  // interrupted candidate finishes applying. Only a new review create opts in.
  touch(changes: SkillChange[], review: boolean, undo: boolean) {
    const mains = new Set(changes.flatMap(change => change.main ?? (basename(change.path) === 'SKILL.md' ? [change.path] : [])));
    const at = iso(this.now());
    for (const main of mains) {
      const parts = within(this.root, main);
      if (!parts || parts.some(hidden)) continue;
      const edit = changes.find(change => change.path === main);
      const before = edit && (undo ? edit.after : edit.before);
      const previousName = before && header(before).name;
      const skill = this.activeManifest(main);
      const oldName = typeof previousName === 'string' && previousName ? previousName : (edit ? undefined : skill?.name) ?? basename(dirname(main));
      const old = this.row(oldName);
      const own = old?.path === dirname(main) && !old.archivedAt ? old : undefined;
      if (!skill || (edit && oldName !== skill.name)) {
        if (own) this.db.prepare('DELETE FROM skill_activity WHERE name=?').run(oldName);
      }
      if (!skill || this.row(skill.name)?.archivedAt) continue;
      const created = !!edit && before === null;
      const managed = created ? Number(review && !undo) : own?.managed ?? 0;
      this.db.prepare(`INSERT INTO skill_activity (name,path,usedAt,touchedAt,managed,managedAt,pinned) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(name) DO UPDATE SET touchedAt=excluded.touchedAt, managed=excluded.managed,
          managedAt=excluded.managedAt, usedAt=excluded.usedAt, pinned=excluded.pinned
        WHERE path=excluded.path`).run(skill.name, skill.path, created ? null : own?.usedAt ?? null, at,
        managed, created && managed ? at : own?.managedAt ?? null, created ? 0 : own?.pinned ?? 0);
    }
  }

  tick(now: number, idle: (cutoff: string) => boolean, warn: (error: unknown) => void) {
    const last = this.db.prepare('SELECT lastRunAt FROM skill_curator WHERE id=1').get()?.lastRunAt;
    if (typeof last === 'string' && now - Date.parse(last) < 7 * day) return;
    if (!idle(iso(now - 2 * hour))) return;
    const at = iso(now);
    this.db.prepare('INSERT OR REPLACE INTO skill_curator VALUES (1,?)').run(at);
    if (!last) return;

    const rows = this.db.prepare('SELECT * FROM skill_activity WHERE managed=1 AND pinned=0 AND archivedAt IS NULL').all() as unknown as Activity[];
    let moved = false;
    for (const row of rows) {
      const times = [row.usedAt, row.touchedAt, row.managedAt].flatMap(value => value ? [Date.parse(value)] : []);
      if (!times.length || !(now - Math.max(...times) >= 30 * day)) continue;
      try {
        if (!within(this.root, row.path) || !stat(row.path)) continue;
        const skill = this.activeManifest(join(row.path, 'SKILL.md'));
        if (skill?.name !== row.name || !skillIdentifier.test(row.name) || !safeSegment(row.name)) continue;
        mkdirSync(checkedFile(this.archive), { recursive: true });
        let dest = join(this.archive, row.name);
        for (let collision = now; stat(dest); collision += 1000) {
          dest = join(this.archive, row.name + '-' + iso(collision).slice(0, 19).replace(/[-T:]/g, ''));
        }
        this.move(row.path, dest, () => this.db.prepare('UPDATE skill_activity SET archivedAt=?,archivePath=? WHERE name=?')
          .run(at, dest, row.name));
        moved = true;
      } catch (error) { warn(error); }
    }
    if (moved) this.changed();
  }

  private move(from: string, to: string, save: () => void) {
    checkedFile(from);
    if (stat(to)) throw new Error('Skill 目标位置已存在');
    checkedFile(to);
    mkdirSync(dirname(to), { recursive: true });
    renameSync(from, to);
    try { save(); }
    catch (error) { renameSync(to, from); throw error; }
  }

  restore(name: string): SkillEntry {
    this.validateName(name);
    const row = this.row(name);
    if (!row?.archivedAt) throw new Error('未找到已归档的 Skill');
    const parts = within(this.root, row.path);
    if (!parts || parts.some(hidden)) throw new Error('Skill 原位置无效');
    if (stat(row.path)) throw new Error('Skill 原位置已存在，无法恢复');
    if (this.active().some(skill => skill.name === name)) throw new Error('共享目录已有同名 Skill，无法恢复');
    const skill = this.archivedManifest(row);
    this.move(row.archivePath!, row.path, () => this.db.prepare(
      'UPDATE skill_activity SET archivedAt=NULL,archivePath=NULL,touchedAt=? WHERE name=?').run(iso(this.now()), name));
    this.changed();
    return this.entry(skill, this.row(name));
  }

  pin(name: string, pinned: boolean): SkillEntry {
    this.validateName(name);
    const row = this.row(name);
    const skill = row?.archivedAt ? this.archivedManifest(row) : this.active().find(skill => skill.name === name);
    if (!skill) throw new Error('未找到此 Skill');
    this.db.prepare(`INSERT INTO skill_activity (name,path,pinned) VALUES (?,?,?)
      ON CONFLICT(name) DO UPDATE SET pinned=excluded.pinned`).run(name, row?.archivedAt ? row.path : skill.path, Number(pinned));
    this.changed();
    return row?.archivedAt ? this.entry(skill, this.row(name)) : this.activeEntry(skill);
  }

  private validateName(name: string) {
    if (!skillIdentifier.test(name) || !safeSegment(name)) throw new Error('无效技能名称');
  }
}
