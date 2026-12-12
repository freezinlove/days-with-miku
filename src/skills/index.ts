import { existsSync, readdirSync, statSync } from 'node:fs';
import { patchSkill, scanChanges } from './hermes.js';
import { checkScripts } from './checks.js';
import { parse } from 'yaml';
import { basename, dirname, isAbsolute, join, matchesGlob, relative, resolve, sep } from 'node:path';
import type { AppTool, SkillResource } from '../harness/index.js';
import { Candidates, type SkillChange, type SkillSource } from './candidates.js';
import { checkedFile, contents, safeSegment, skillIdentifier } from './curator.js';

export { Candidates };
export type CandidateList = ReturnType<Candidates['list']>;
export type CandidateDetails = ReturnType<Candidates['details']>;

export { foregroundSkillGuidance, skillReviewDelegationNote, skillReviewFocus, skillReviewPrompt, skillReviewToolNotice } from './prompt.js';

const string = { type: 'string' };
function schema(properties: Record<string, unknown>, required: string[]) {
  return { type: 'object', properties, required, additionalProperties: false };
}
function operation(action: string, properties: Record<string, unknown>, required: string[]) {
  return schema({ name: string, action: { type: 'string', enum: [action] }, ...properties }, ['name','action',...required]);
}
const operations = { type: 'array', minItems: 1, maxItems: 20, items: { anyOf: [
  operation('create', { content: string, category: string }, ['content']),
  operation('patch', { old_string: string, new_string: string, replace_all: { type: 'boolean' }, file_path: string }, ['old_string','new_string']),
  operation('patch', { content: string }, ['content']),
  operation('write_file', { file_path: string, file_content: string }, ['file_path','file_content']),
  operation('remove_file', { file_path: string }, ['file_path']),
] } };
function field(args: Record<string, unknown>, key: string): string {
  if (typeof args[key] !== 'string') throw new Error('请提供 ' + key);
  return args[key] as string;
}
const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$/;
function supportPath(main: string, path: string) {
  if (!path || path === 'SKILL.md') return checkedFile(main);
  const parts = path.split('/');
  if (basename(main) !== 'SKILL.md' || parts.length < 2 || !['references','templates','scripts','assets'].includes(parts[0]!)
    || !parts.every(safeSegment)) throw new Error('请使用技能目录内的 references/、templates/、scripts/ 或 assets/ 相对路径');
  return checkedFile(join(dirname(main), ...parts));
}

export class SkillReview {
  private readonly reads = new Map<string, string | null>();
  private drafts = new Map<string, { main: string; changes: Map<string, SkillChange> }>();
  private ids: string[] = [];
  private legacy = false;
  private pending = Promise.resolve();
  private currentSkills: SkillResource[] = [];
  readonly writeApproval: boolean;
  constructor(private newSkillsDir: string, private catalog: () => SkillResource[] | Promise<SkillResource[]>, private allowed: () => boolean,
    private store: Candidates, private source: SkillSource, private reviewId?: string, private cwd = newSkillsDir, writeApproval = false) {
    const body = reviewId && store.draft(reviewId);
    this.writeApproval = writeApproval;
    if (body) {
      const state = JSON.parse(body);
      this.legacy = Array.isArray(state);
      if (!this.legacy) this.writeApproval = state.writeApproval ?? true; // Older checkpoints contain pending candidates.
      const entries: [string, string, SkillChange[]][] = this.legacy ? state : state.entries;
      this.ids = this.legacy ? [] : state.ids;
      for (const [name, main, changes] of entries) this.drafts.set(name, { main, changes: new Map(changes.map(c => [c.path,c])) });
    }
  }
  private resources() {
    if (!this.allowed()) throw new Error('当前工作已结束或来源会话不支持复盘');
    return this.currentSkills;
  }
  private owned(path: string, packaged = false) {
    const rel = relative(this.newSkillsDir, checkedFile(path));
    if (packaged || !rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))
      throw new Error('用户的 Skill 只读，请新建一个 Skill。');
  }
  private list(category?: string) {
    const entries = new Map(this.resources().map(skill => [skill.name, skill]));
    for (const [name, draft] of this.drafts) {
      const content = draft.changes.get(draft.main)?.after;
      if (content) {
        const header = content.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
        if (header) entries.set(name, { name, filePath: draft.main, description: parse(header[1]!).description });
      }
    }
    const skills = [...entries.values()].map(({ name, description, filePath }) => {
      const parts = filePath.replaceAll('\\', '/').split('/');
      const root = Math.max(parts.lastIndexOf('skills'), parts.lastIndexOf('miku-skills'));
      const group = root >= 0 && parts.length - root >= 4 ? parts[root + 1] : undefined;
      return { name, description, category: group };
    }).filter(skill => !category || skill.category === category)
      .sort((a, b) => (a.category ?? '').localeCompare(b.category ?? '') || a.name.localeCompare(b.name));
    return { success: true, skills, categories: [...new Set(skills.flatMap(s => s.category ? [s.category] : []))],
      count: skills.length, hint: '用 skill_view 读取技能及支持文件。' };
  }
  private main(name: string) {
    const skill = this.resources().find(item => item.name === name);
    const path = this.drafts.get(name)?.main ?? (skill && checkedFile(skill.filePath));
    if (!path) throw new Error('技能不存在，请先用 skills_list 查看');
    return path;
  }
  private view(name: string, relative: string, markRead = true) {
    const main = this.main(name), path = supportPath(main, relative);
    const disk = contents(path);
    if (markRead) this.reads.set(path, disk);
    const draft = this.drafts.get(name)?.changes.get(path);
    const content = draft ? draft.after : disk;
    if (content === null) throw new Error('技能文件不存在');
    const files = !relative && basename(main) === 'SKILL.md' ? ['references','templates','scripts','assets'].flatMap(dir => {
      const root = supportPath(main, dir + '/.listing');
      if (!existsSync(dirname(root))) return [];
      return readdirSync(dirname(root), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && !entry.isSymbolicLink())
        .map(entry => join(entry.parentPath, entry.name).slice(dirname(main).length + 1).replaceAll('\\','/'));
    }) : undefined;
    const linked: Record<string, string[]> = {};
    if (files) {
      const available = new Set(files);
      for (const change of this.drafts.get(name)?.changes.values() ?? []) {
        if (change.path === main) continue;
        const path = change.path.slice(dirname(main).length + 1).replaceAll('\\', '/');
        if (change.after === null) available.delete(path);
        else available.add(path);
      }
      for (const path of [...available].sort()) (linked[path.split('/')[0]!] ??= []).push(path);
    }
    return { success: true, name, path, content, linked_files: Object.keys(linked).length ? linked : null };
  }
  private async manage(args: Record<string, unknown>, touched: Set<string>, deltas: Map<string,SkillChange>) {
    const resources = this.resources();
    const name = field(args, 'name');
    const action = args.action === 'patch' && args.content !== undefined ? 'edit' : field(args, 'action');
    const filePath = args.file_path === undefined ? '' : field(args, 'file_path');
    let main: string;
    if (action === 'create') {
      if (!skillIdentifier.test(name) || !safeSegment(name)) throw new Error('无效技能名称');
      if (this.drafts.has(name) || resources.some(item => item.name === name) || this.store.library.list().some(item => item.name === name && !item.archivedAt))
        throw new Error('已有同名技能，请换一个名字。');
      const category = args.category === undefined ? '' : field(args, 'category');
      if (category && (!identifier.test(category) || !safeSegment(category))) throw new Error('无效分类名称');
      main = checkedFile(resolve(this.newSkillsDir, category.trim(), name, 'SKILL.md'));
      if (existsSync(dirname(main)) && readdirSync(dirname(main)).length) throw new Error('已有非空目录，不能接管');
    } else {
      main = this.main(name);
      this.owned(main, resources.some(item => item.filePath === main && item.packaged));
    }
    const file = supportPath(main, filePath);
    const support = file !== main;
    if (touched.has(file) && action !== 'patch') throw new Error('同批完整覆盖会丢弃先前操作，请合并修改或使用 patch');
    touched.add(file);
    if ((action === 'write_file' || action === 'remove_file') && !support) throw new Error('请提供支持文件的 file_path');
    if ((action === 'create' || action === 'edit') && support) throw new Error('create/edit 用于 SKILL.md');
    const disk = contents(file);
    const draft = this.drafts.get(name) ?? { main, changes: new Map<string, SkillChange>() };
    const previous = draft.changes.get(file);
    if (action === 'create' && disk !== null) throw new Error('技能文件已存在');
    if ((disk !== null || this.reads.has(file)) && this.reads.get(file) !== disk) throw new Error('请先用 skill_view 重读这个文件，再基于现有内容修改');
    if (previous && previous.before !== disk && previous.after !== disk) throw new Error('复盘期间文件已变化，请重新复盘');
    const current = previous ? previous.after : disk;
    let after: string | null;
    if (action === 'patch') {
      const old = field(args, 'old_string'), replacement = field(args, 'new_string');
      if (!old || current === null) throw new Error('原文不匹配，请重新读取');
      after = await patchSkill(current, old, replacement, args.replace_all === true);
    } else if (action === 'remove_file') {
      if (current === null) throw new Error('支持文件不存在');
      after = null;
    } else if (action === 'create' || action === 'edit' || action === 'write_file') {
      after = field(args, action === 'write_file' ? 'file_content' : 'content');
    } else throw new Error('未知技能操作');
    if (after !== null && support && Buffer.byteLength(after) > 1_048_576) throw new Error('支持文件超过 Hermes 的 1 MiB 限制');
    if (after !== null && Array.from(after).length > 100_000) throw new Error('超过 Hermes 的 100000 字符限制');
    if (after !== null && !support) {
      const parts = after.replace(/^\uFEFF/,'').match(/^---\r?\n([\s\S]*?)\r?\n---\s*\n([\s\S]*)$/);
      if (!parts || !parts[2]!.trim()) throw new Error('SKILL.md 需要 YAML 文件头和非空正文');
      const metadata = parse(parts[1]!);
      if (typeof metadata?.description !== 'string' || !metadata.description.trim() || typeof metadata.name !== 'string') {
        throw new Error('请提供技能名称 name 和描述 description');
      }
      if (!skillIdentifier.test(metadata.name) || !safeSegment(metadata.name)) throw new Error('SKILL.md 的 name 无效');
      if (action === 'create' && metadata.name !== basename(dirname(main))) throw new Error('技能目录名必须与 SKILL.md 的 name 一致');
      const previousHeader = current?.replace(/^\uFEFF/,'').match(/^---\r?\n([\s\S]*?)\r?\n---/);
      if (Array.from(metadata.description).length > 60 && (!previousHeader || parse(previousHeader[1]!)?.description !== metadata.description)) throw new Error('Hermes 要求新写的技能描述在 60 字符内');
      if (Array.from(metadata.description).length > 1024) throw new Error('技能描述超过 1024 字符');
    }
    deltas.set(file, { main, path: file, before: deltas.has(file) ? deltas.get(file)!.before : current, after });
    draft.changes.set(file, { main, path: file, before: disk, after });
    this.drafts.set(name, draft);
    return { staged: true, name, path: filePath || 'SKILL.md' };
  }
  private async batch(args: Record<string, unknown>) {
    if (!Array.isArray(args.operations) || !args.operations.length || args.operations.length > 20) throw new Error('每批应包含 1—20 项操作');
    await this.finishLegacy();
    const previous = this.drafts;
    this.drafts = structuredClone(previous);
    try {
      const touched = new Set<string>(), deltas = new Map<string, SkillChange>();
      const names = new Set<string>(), actions: string[] = [];
      for (const op of args.operations) {
        await this.manage(op, touched, deltas);
        names.add(op.name);
        actions.push(op.action + ' ' + op.name + (op.file_path ? '/' + op.file_path : ''));
      }
      const first = this.drafts.get(names.values().next().value!)!;
      const raw = first.changes.get(first.main)?.after ?? contents(first.main);
      const header = raw?.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const metadata = header && parse(header[1]!);
      const summary = typeof metadata?.description === 'string' ? metadata.description.trim() || undefined : undefined;
      const rationale = args.rationale === undefined ? undefined : field(args, 'rationale').trim().split(/\r?\n/, 1)[0] || undefined;
      const id = await this.submit([...names].join(', '), rationale ?? summary ?? '建议更新这个 Skill。', [...deltas.values()], {
        title: typeof metadata?.name === 'string' && metadata.name.trim() ? metadata.name : [...names].join(', '),
        summary, rationale,
      });
      return this.writeApproval ? { success: true, staged: !!id, pending_id: id, changes: actions }
        : { success: true, applied: !!id, candidate_id: id, changes: actions };
    }
    catch (error) { this.drafts = previous; throw error; }
  }
  private readPath(path: string, markRead = true) {
    for (const entry of this.list().skills) {
      const main = this.main(entry.name);
      const rel = relative(dirname(main), resolve(path)).replaceAll('\\', '/');
      if (resolve(path) === main) return this.view(entry.name, '', markRead);
      if (basename(main) === 'SKILL.md' && /^(references|scripts|assets|templates)\//.test(rel))
        return this.view(entry.name, rel, markRead);
    }
    throw new Error('只能读取来源会话可见的技能文件');
  }
  private async search(args: Record<string, unknown>) {
    const pattern = field(args, 'pattern'), filesOnly = args.target === 'files';
    const expression = filesOnly ? undefined : new RegExp(pattern);
    const scope = typeof args.path === 'string' && args.path !== '.' ? resolve(this.cwd, args.path) : undefined;
    const results: {path: string; line?: number; text?: string; count?: number}[] = [];
    for (const item of this.list().skills) {
      const main = this.main(item.name), doc = this.view(item.name, '', false);
      const paths = [main, ...Object.values(doc.linked_files ?? {}).flat().map(p => join(dirname(main), p))];
      for (const path of paths) {
        const rel = scope && relative(scope, path);
        if (rel && (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel))) continue;
        const glob = filesOnly ? pattern : args.file_glob;
        if (typeof glob === 'string' && !matchesGlob(basename(path), glob) && !matchesGlob(relative(dirname(main),path), glob)) continue;
        if (filesOnly) { results.push({path}); continue; }
        let content: string;
        try { content = path === main ? doc.content : this.readPath(path, false).content; }
        catch (error) { if (error instanceof TypeError && 'code' in error && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') continue; throw error; }
        const lines = content.split(/\r?\n/);
        let count = 0;
        const indices = new Set<number>();
        for (const [i,line] of lines.entries()) if (expression!.test(line)) {
          count++;
          if (args.output_mode === 'count' || args.output_mode === 'files_only') continue;
          const context = Math.max(0, Number(args.context ?? 0));
          for (let j = Math.max(0,i-context); j <= Math.min(lines.length-1,i+context); j++) indices.add(j);
        }
        if (!count) continue;
        if (args.output_mode === 'count') results.push({path,count});
        else if (args.output_mode === 'files_only') results.push({path});
        else for (const i of indices) results.push({path, line:i+1, text:lines[i]});
      }
    }
    if (filesOnly && args.order === 'modified') {
      const time = (p: string) => statSync(p, {throwIfNoEntry:false})?.mtimeMs ?? 0;
      results.sort((a,b) => time(b.path) - time(a.path));
    }
    const offset = Math.max(0,Number(args.offset ?? 0));
    return results.slice(offset, offset + Number(args.limit ?? 50));
  }
  tools(readOnlyFiles = true): AppTool[] {
    const tools: AppTool[] = [
      { name: 'skills_list', description: '列出来源会话可用的 Pi 技能名称和描述。', parameters: schema({ category: string }, []),
        execute: async args => this.list(args.category === undefined ? undefined : field(args, 'category')) },
      { name: 'skill_view', description: '读取现有技能或指定支持文件的当前内容，含本轮已提交的改动。', parameters: schema({ name: string, file_path: string }, ['name']),
        execute: async args => {
          const name = field(args, 'name'), doc = this.view(name, args.file_path === undefined ? '' : field(args, 'file_path'));
          const main = this.main(name);
          if (!this.currentSkills.some(skill => skill.filePath === main && skill.packaged)) this.store.library.use({ path: main });
          return doc;
        } },
      { name: 'skill_manage', description: '提交有序 operations，单项也用数组。只写她自己的 Skill，用户的 Skill 只读，修改前先读取。可用 rationale 一句话说明为什么值得改。' + (this.writeApproval
        ? '成功时整批暂存为一项候选，用户启用后写入正式文件。' : '成功时立即写入，用户可以在「做法」中撤销。'),
        parameters: schema({ operations, rationale: string }, ['operations']),
        execute: async args => this.batch(args) },
    ];
    if (readOnlyFiles) tools.push(
      { name: 'read_file', description: '读取可见技能文件，返回行号和分页位置。', parameters: schema({path: string, offset: {type:'integer',minimum:1}, limit:{type:'integer',minimum:1,maximum:2000}}, ['path']),
        execute: async args => {
          const path = resolve(this.cwd, field(args,'path')), doc = this.readPath(path, false);
          const lines = doc.content.split(/\r?\n/), first = Math.max(0,Number(args.offset ?? 1)-1);
          const shown: string[] = [];
          let size = 0;
          for (const [i,line] of lines.slice(first,first+Math.min(2000,Number(args.limit ?? 2000))).entries()) {
            const numbered = (first+i+1) + '|' + line;
            if (size && size + numbered.length > 100_000) break;
            shown.push(numbered); size += numbered.length+1;
          }
          if (!first && shown.length === lines.length) this.reads.set(path, contents(path));
          return {path, content:shown.join('\n'), total_lines:lines.length, next_offset:first+shown.length<lines.length ? first+shown.length+1 : undefined};
        } },
      { name: 'search_files', description: '在可见技能内按正则搜内容或按 glob 搜文件。', parameters: schema({
        pattern:string, path:string, target:{enum:['content','files'],type:'string'}, file_glob:string,
        limit:{type:'integer'}, offset:{type:'integer'}, context:{type:'integer'},
        order:{enum:['discovery','modified'],type:'string'}, output_mode:{enum:['content','files_only','count'],type:'string'},
      }, ['pattern']), execute: args => this.search(args) });
    // Pi can dispatch parallel tools from the same assistant message. A batch sees only complete earlier batches.
    return tools.map(tool => ({ ...tool, execute: args => {
      const result = this.pending.then(async () => {
        if (!this.allowed()) throw new Error('当前工作已结束或来源会话不支持复盘');
        this.currentSkills = [...await this.catalog()];
        for (const filePath of this.store.autoCreatedFiles(this.source.sessionId)) {
          // The loader's index may be stale, but the document must always come from disk.
          const name = basename(dirname(filePath));
          if (this.currentSkills.some(skill => skill.name === name || skill.filePath === filePath)) continue;
          try {
            const header = contents(filePath)?.replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
            const description = header && parse(header[1]!)?.description;
            if (typeof description === 'string') this.currentSkills.push({ name, description, filePath });
          } catch { /* A removed or invalid manifest no longer belongs in the index. */ }
        }
        return tool.execute(args);
      });
      this.pending = result.then(() => {}, () => {});
      return result;
    } }));
  }
  private async submit(name: string, reason: string, edits: SkillChange[], metadata?: { title: string; summary?: string; rationale?: string }) {
    const changes = edits.filter(c => c.before !== c.after);
    if (!changes.length) {
      if (!this.writeApproval) this.clearDrafts(edits);
      return;
    }
    for (const change of changes) this.owned(change.path);
    await scanChanges(changes, this.store.keyNames);
    const checks = await checkScripts(changes);
    const authorize = () => { if (!this.allowed()) throw new Error('当前工作已结束或来源会话不支持复盘'); };
    authorize();
    if (!this.writeApproval) {
      // This transient candidate must be distinct from any manually staged proposal.
      const id = this.store.stage(name, reason, this.source, changes, checks, metadata, false, !!this.reviewId && !this.legacy);
      if (!id) return;
      try { await this.store.decide(id, 'approve', authorize, true); }
      catch (error) { this.store.discardPending(id); throw error; }
      this.clearDrafts(edits);
      this.ids.push(id);
      this.saveDraft(this.ids);
      return id;
    }
    const id = this.store.checkpoint(() => {
      const id = this.store.stage(name, reason, this.source, changes, checks, metadata, true, !!this.reviewId && !this.legacy);
      const ids = id && !this.ids.includes(id) ? [...this.ids, id] : this.ids;
      this.saveDraft(ids);
      return id;
    });
    if (id) {
      if (!this.ids.includes(id)) this.ids.push(id);
      this.store.changed();
    }
    return id;
  }
  private clearDrafts(edits: SkillChange[]) {
    const paths = new Set(edits.map(edit => edit.path));
    for (const path of paths) this.reads.delete(path);
    for (const [name, draft] of this.drafts) {
      for (const path of paths) draft.changes.delete(path);
      if (!draft.changes.size) this.drafts.delete(name);
    }
  }
  private saveDraft(ids: string[]) {
    if (this.reviewId) this.store.saveDraft(this.reviewId, JSON.stringify({ ids, writeApproval: this.writeApproval,
      entries: [...this.drafts].map(([n,d]) => [n,d.main,[...d.changes.values()]]) }));
  }
  private async finishLegacy() {
    if (this.legacy) {
      await this.submit([...this.drafts.keys()].join(', '), '恢复原复盘草稿', [...this.drafts.values()].flatMap(d => [...d.changes.values()]));
      this.legacy = false;
    }
  }
  async finish() {
    await this.pending;
    await this.finishLegacy();
    return this.ids;
  }
}
