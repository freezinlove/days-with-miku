import { execFile } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { DefaultPackageManager, SettingsManager, loadSkills, parseFrontmatter, type ResolvedPaths } from '@earendil-works/pi-coding-agent';
import type { AppConfig } from '../config.js';
import type { ResourceAddResult, ResourceDetail, ResourceImportSources, ResourceInfo, ResourceItem } from '../protocol.js';
import { capturePiPackageOutput, checkPiMcp, piResourceHelpers, webAccessId, webAccessName } from './native.js';

const exec = promisify(execFile);
const webAccessExclusion = '-' + webAccessId;
const skillFile = 'SKILL.md';
const skillName = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
// Characters that would be read as a pattern by git sparse-checkout, or are unsafe in a folder name.
const unsafePath = /[\\:*?[\]!#\r\n\0]/;
interface GitHubLink { owner: string; repo: string; ref?: string; path: string }
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const within = (root: string, path: string) => {
  const rel = relative(root, path);
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

function publicSource(source: string) {
  // Git sources may wrap a URL. Never disclose userinfo, query parameters or fragments.
  return source.replace(/([a-z]+:\/\/)(?:[^/\s]*@)?([^/\s?#]+)([^?\s#]*)(?:[?#]\S*)?/gi, '$1$2$3');
}

function mcpSource(config: unknown) {
  if (record(config)) {
    if (typeof config.url === 'string' && URL.canParse(config.url)) {
      const url = new URL(config.url);
      return url.origin + url.pathname.replace(/\$\{[^}]*\}/g, '…');
    }
    // Show the executable only, not its arguments, shell fragments or environment.
    if (typeof config.command === 'string' && !/[&|;<>\r\n]/.test(config.command)) {
      const name = basename(config.command);
      if (name && (isAbsolute(config.command) || !/\s/.test(name))) return name;
    }
  }
  return 'MCP 配置';
}

function jsonObject(path: string, label: string): Record<string, unknown> {
  if (!existsSync(path)) return {};
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error(label + ' 无法读取，请检查 ' + path); }
  if (!record(value)) throw new Error(label + ' 应为 JSON 对象，请检查 ' + path);
  return value;
}

function writeJson(path: string, value: unknown) {
  const temporary = join(dirname(path), '.' + randomUUID() + '.tmp');
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally { if (existsSync(temporary)) rmSync(temporary); }
}

function packageError(cause: unknown): Error {
  const error = cause as NodeJS.ErrnoException;
  const message = error?.message ?? '';
  if (error?.code === 'ENOENT' || /(?:is not recognized|not found|无法将.+识别为).*(?:command|命令)|spawn .* ENOENT/i.test(message)) {
    return new Error(/^(?:spawn )?git\b/i.test(message) ? '没有找到 Git，请安装后重试。' : '没有找到 npm 或配置的包管理器，请安装后重试。');
  }
  if (/ETARGET|No matching version|ERR_PNPM_NO_MATCHING_VERSION|couldn.t find remote ref|pathspec .*did not match|error: remote ref does not exist/i.test(message)) {
    return new Error('找不到指定版本，请核对版本或提交后重试。');
  }
  if (/ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|ERR_SOCKET_TIMEOUT|timed? ?out|could not resolve host|unable to access|network|CERT_/i.test(message)) {
    return new Error('下载连接失败，请检查网络或代理后重试。');
  }
  if (/E404|ERR_PNPM_FETCH_404|repository not found/i.test(message)) return new Error('找不到此包或仓库，请核对来源与访问权限。');
  if (/Path does not exist/.test(message)) return new Error('找不到本地资源，请核对路径。');
  return new Error('Pi 未能处理此包，请检查来源、包管理器和共享目录权限。');
}

// Pi's built-in MCP extension also resolves its credentials/config through this
// process-level setting. A backend process owns exactly one Miku data directory.
export function configurePiDirectory(dataDir: string): string {
  const directory = resolve(dataDir, 'pi');
  mkdirSync(join(directory, 'miku-skills'), { recursive: true });
  process.env.PI_CODING_AGENT_DIR = directory;
  return directory;
}

export class PiResources {
  readonly directory: string;
  private changing = false;
  // Background adds, in memory only: a package install keyed by its source, or a GitHub Skill copy
  // keyed by 'github:<repo>@<commit>:<paths>'. A failure stays as a row until the user removes it.
  private readonly installs = new Map<string, { kind: 'package' | 'skill'; name?: string; source?: string; error?: string }>();
  private readonly extensionFailures = new Set<string>();

  constructor(config: AppConfig, private changed: (skillsChanged?: boolean) => void = () => {}, private readonly webAccess = false) {
    this.directory = resolve(config.dataDir, 'pi');
  }

  private async setWebAccessEnabled(enabled: boolean) {
    const { settings } = this.manager();
    const paths = settings.getGlobalSettings().extensions ?? [];
    if (enabled === !paths.includes(webAccessExclusion)) return;
    settings.setExtensionPaths(enabled ? paths.filter(path => path !== webAccessExclusion) : [...paths, webAccessExclusion]);
    await settings.flush();
    this.checkSettings(settings);
  }

  extensionDiagnostics(loaded: string[], failed: string[]) {
    let changed = false;
    for (const path of loaded) if (this.extensionFailures.delete(path)) changed = true;
    for (const path of failed) if (!this.extensionFailures.has(path)) { this.extensionFailures.add(path); changed = true; }
    if (changed) this.changed();
  }

  private get mcpConfig() { return resolve(this.directory, 'mcp.json'); }

  private mcpSettings() {
    const settings = jsonObject(this.mcpConfig, 'MCP 配置');
    const servers = settings.mcpServers ?? {};
    if (!record(servers)) throw new Error('mcpServers 应为 JSON 对象，请检查 ' + this.mcpConfig);
    return { settings, servers };
  }

  private manager(settings?: SettingsManager) {
    mkdirSync(this.directory, { recursive: true });
    settings ??= SettingsManager.create(this.directory, this.directory, { projectTrusted: false });
    this.checkSettings(settings);
    const packages = new DefaultPackageManager({ cwd: this.directory, agentDir: this.directory, settingsManager: settings,
      builtinExtensions: this.webAccess ? [webAccessName] : [] });
    capturePiPackageOutput(packages);
    return { settings, packages };
  }

  private checkSettings(settings: SettingsManager) {
    const [error] = settings.drainErrors();
    if (!error) return;
    // Some Node JSON errors quote the input. Keep Pi's path and parser position,
    // but never echo settings contents (e.g. malformed embedded credentials).
    const message = error.error.message.split(/\r?\n/, 1)[0]!;
    const safe = error.error instanceof SyntaxError
      ? message.replace(/,?\s*".*?"\s+is not valid JSON.*|".*"/g, '').replace(/\s+/g, ' ').trim() || 'JSON 语法错误'
      : message;
    throw new Error('Pi 设置：' + (error.path ?? error.scope) + '：' + safe);
  }

  private skills(path: string) {
    return loadSkills({ cwd: this.directory, agentDir: this.directory, includeDefaults: false, skillPaths: [path] });
  }

  private get mikuSkills() { return join(this.directory, 'miku-skills'); }

  private isMikuSkill(path: string) {
    return within(this.mikuSkills, path) || (existsSync(path) && existsSync(this.mikuSkills)
      && within(realpathSync(this.mikuSkills), realpathSync(path)));
  }

  private editable(path: string) {
    const root = join(this.directory, 'skills');
    if (!within(root, path) || !existsSync(path)) return false;
    return within(join(realpathSync(this.directory), 'skills'), realpathSync(path));
  }

  private packageItem(source: string, installed: boolean, resources: ResolvedPaths): ResourceItem {
    const belongs = (r: ResolvedPaths['skills'][number]) =>
      r.metadata.scope === 'user' && r.metadata.origin === 'package' && r.metadata.source === source;
    const skills = resources.skills.filter(belongs);
    const prompts = resources.prompts.filter(belongs), extensions = resources.extensions.filter(belongs);
    const themes = resources.themes.filter(belongs);
    const contents = {
      skills: skills.flatMap(r => this.skills(r.path).skills.filter(skill => !this.isMikuSkill(skill.filePath)).map(skill => skill.name)),
      prompts: prompts.map(r => basename(r.path, extname(r.path))),
      extensions: extensions.map(r => basename(r.path)),
    };
    const enabled = [...skills, ...prompts, ...extensions, ...themes].filter(r => r.enabled);
    const visible = publicSource(source);
    const status = !installed ? 'missing' : extensions.some(r => r.enabled && this.extensionFailures.has(r.path)) ? 'failed'
      : enabled.length ? 'ok' : skills.length || prompts.length || extensions.length || themes.length ? 'disabled' : 'failed';
    const summary = [
      contents.skills.length ? 'Skill：' + contents.skills.join('、') : '',
      contents.prompts.length ? '提示模板：' + contents.prompts.join('、') : '',
      contents.extensions.length ? '扩展：' + contents.extensions.join('、') + '（会以你的权限运行代码）' : '',
      themes.length ? '主题：' + themes.map(r => basename(r.path, extname(r.path))).join('、') : '',
    ].filter(Boolean).join('；');
    const shortName = basename(visible.replace(/^npm:/, '').replaceAll('\\', '/'));
    return { id: 'package:' + visible, kind: 'package',
      name: visible.startsWith('npm:') ? shortName.replace(/@.+$/, '') : shortName.replace(/\.git(?=@|$)/, ''),
      source: visible, status, contents, ...(summary ? { summary } : {}),
      ...(status === 'missing' ? { error: '找不到已登记的包。' } : status === 'failed'
        ? { error: enabled.length ? '包内扩展加载失败，已跳过。' : '未发现可用的 Pi 资源。' } : {}),
    };
  }

  async list(): Promise<ResourceInfo> {
    const { packages } = this.manager();
    const configured = packages.listConfiguredPackages().filter(item => item.scope === 'user');
    const paths = await packages.resolve(async () => 'skip');
    const items = new Map<string, ResourceItem>();
    if (this.webAccess) {
      const enabled = paths.extensions.some(item => item.path === webAccessId && item.enabled);
      items.set(webAccessId, { id: webAccessId, source: webAccessId, name: 'pi-web-access', kind: 'package', builtin: true,
        status: !enabled ? 'disabled' : this.extensionFailures.has(webAccessId) ? 'failed' : 'ok',
        summary: '应用内置扩展，提供网页搜索与内容读取。' });
    }
    for (const { source, installedPath } of configured) {
      const item = this.packageItem(source, !!installedPath, paths);
      items.set(item.id, item);
    }
    for (const [key, { kind, name, source, error }] of this.installs) {
      const status = error ? 'failed' : 'installing';
      if (kind === 'skill') items.set('import:' + key, { id: 'import:' + key, kind, name: name!, source: source!, status, ...(error ? { error } : {}) });
      else { const item = this.packageItem(key, false, paths); items.set(item.id, { ...item, status, ...(error ? { error } : {}) }); }
    }
    const packaged = new Set(paths.skills.filter(r => r.metadata.origin === 'package')
      .flatMap(r => this.skills(r.path).skills.map(s => realpathSync(s.filePath))));
    for (const r of paths.skills.filter(r => r.metadata.origin !== 'package')) {
      const { skills } = this.skills(r.path);
      const expected = statSync(r.path, { throwIfNoEntry: false })?.isDirectory() ? join(r.path, skillFile) : r.path;
      for (const { name, description, filePath: path } of skills.length ? skills : [{ name: basename(dirname(expected)), description: undefined, filePath: expected }]) {
        const id = 'skill:' + path;
        if (this.isMikuSkill(path) || items.has(id) || (existsSync(path) && packaged.has(realpathSync(path)))) continue;
        const status = !existsSync(path) ? 'missing' : !r.enabled ? 'disabled' : skills.length ? 'ok' : 'failed';
        items.set(id, { id, kind: 'skill', name, summary: description, source: dirname(path), path,
          editable: this.editable(path), status, ...(status === 'failed' ? { error: '无法读取 Skill 名称或描述。' } : {}) });
      }
    }
    const { servers } = this.mcpSettings();
    if (Object.keys(servers).length) {
      const { validateMcp } = await piResourceHelpers();
      for (const [name, config] of Object.entries(servers)) {
        const id = 'mcp:' + name, invalid = typeof validateMcp(name, config) === 'string';
        items.set(id, { id, kind: 'mcp', name, source: mcpSource(config),
          status: invalid ? 'failed' : record(config) && config.enabled === false ? 'disabled' : 'ok',
          ...(invalid ? { error: 'MCP 配置无效，请检查命令或地址。' } : {}) });
      }
    }
    // Pi loads one Skill per name; mark every loaded item that brings a name another one also brings.
    const owners = new Map<string, ResourceItem[]>();
    const own = (name: string, item?: ResourceItem) => { if (item) owners.set(name, [...new Set([...owners.get(name) ?? [], item])]); };
    for (const item of items.values()) if (item.kind === 'skill' && (item.status === 'ok' || item.status === 'failed')) own(item.name, item);
    for (const r of paths.skills) if (r.enabled && r.metadata.origin === 'package' && r.metadata.scope === 'user')
      for (const { name, filePath } of this.skills(r.path).skills) if (!this.isMikuSkill(filePath)) own(name, items.get('package:' + publicSource(r.metadata.source)));
    const mikuNames = new Set(this.skills(this.mikuSkills).skills.map(skill => skill.name));
    for (const [name, group] of owners) if (group.length > 1 || mikuNames.has(name)) for (const item of group) item.duplicate = true;
    return { directory: this.directory, mcpConfig: this.mcpConfig,
      packages: configured.map(item => ({ source: publicSource(item.source), installed: !!item.installedPath })), items: [...items.values()] };
  }

  async detail(id: string): Promise<ResourceDetail> {
    const item = (await this.list()).items.find(item => item.id === id);
    if (!item) throw new Error('找不到此资源');
    return item.path && existsSync(item.path) ? { ...item, body: readFileSync(item.path, 'utf8') } : item;
  }

  private async addMcp(source: string) {
    let input: unknown;
    try { input = JSON.parse(source); } catch { throw new Error('MCP JSON 格式无效，请检查后重试。'); }
    if (!record(input)) throw new Error('请提供 MCP JSON 对象。');
    if (input.inputs !== undefined || /\$\{input:/i.test(JSON.stringify(input))) throw new Error('暂不支持 VS Code 的输入变量，请改用环境变量。');
    const incoming = input.mcpServers ?? input.servers ?? input;
    if (!record(incoming) || !Object.keys(incoming).length) throw new Error('请提供至少一个 MCP 服务。');
    const { validateMcp, mcpNamespace } = await piResourceHelpers();
    const { settings, servers } = this.mcpSettings();
    const names = Object.keys(incoming), used = new Set(Object.keys(servers).map(mcpNamespace));
    for (const [name, entry] of Object.entries(incoming)) {
      if (record(entry) && entry.type === 'sse') throw new Error('不支持旧 SSE，请使用 stdio 或 Streamable HTTP。');
      if (typeof validateMcp(name, entry) === 'string') throw new Error('MCP 配置无效，请检查服务名称、命令或 URL。');
      const namespace = mcpNamespace(name);
      if (used.has(namespace)) throw new Error('已有同名的 MCP 服务，请先移除原配置。');
      used.add(namespace);
    }
    writeJson(this.mcpConfig, { ...settings, mcpServers: { ...servers, ...incoming } });
    return '已添加 MCP「' + names.join('、') + '」';
  }

  private importSkill(path: string) {
    const file = resolve(path, skillFile);
    const { skills } = this.skills(file);
    const skill = skills[0];
    const name = skill && parseFrontmatter(readFileSync(file, 'utf8')).frontmatter.name;
    if (typeof name !== 'string' || !skillName.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name))
      throw new Error('SKILL.md 需要有效的 name 和 description。');
    const root = join(this.directory, 'skills'), target = join(root, name);
    mkdirSync(root, { recursive: true });
    if (relative(join(realpathSync(this.directory), 'skills'), realpathSync(root))) throw new Error('共享 Skill 目录不能指向外部位置。');
    if (lstatSync(target, { throwIfNoEntry: false })) throw new Error('已有同名 Skill，请先移除或改名。');
    const temporary = mkdtempSync(join(this.directory, '.skill-'));
    try {
      cpSync(path, join(temporary, name), { recursive: true, filter: file => {
        const info = lstatSync(file);
        if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) throw new Error('Skill 包含链接或特殊文件，请移除后再导入。');
        return true;
      } });
      renameSync(join(temporary, name), target);
    } finally { rmSync(temporary, { force: true, recursive: true }); }
    return '已添加 Skill「' + name + '」';
  }

  // A GitHub link: the repository root, `tree/<ref>/<folder>` or `blob/<ref>/…/SKILL.md`.
  // Other GitHub pages are refused rather than treated as a package source.
  private gitHubLink(url: URL): GitHubLink {
    const parts = url.pathname.split('/').filter(Boolean).map(part => { try { return decodeURIComponent(part); } catch { return part; } });
    const [owner, rawRepo, kind, ref, ...rest] = parts;
    const repo = rawRepo?.replace(/\.git$/, '');
    const fail = () => { throw new Error('请贴仓库、Skill 目录或 SKILL.md 的 GitHub 链接。'); };
    if (!owner || !repo || ![owner, repo].every(value => /^[\w.-]+$/.test(value) && !['.', '..'].includes(value))) return fail();
    if (parts.length > 2 && !((kind === 'tree' || kind === 'blob') && ref && !ref.startsWith('-'))) return fail();
    if (rest.some(part => ['.', '..'].includes(part) || unsafePath.test(part))) return fail();
    let path = rest;
    if (kind === 'blob') {
      if (rest.at(-1)?.toLowerCase() !== skillFile.toLowerCase()) throw new Error('请贴 SKILL.md 或 Skill 目录的链接。');
      path = rest.slice(0, -1);
    }
    return { owner, repo, ref: parts.length > 2 ? ref : undefined, path: path.join('/') };
  }

  private async gitCheckout(link: GitHubLink, ref: string, run: (git: (...args: string[]) => Promise<string>, dir: string) => Promise<void>, sparse?: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'miku-skill-'));
    const git = async (...args: string[]) => (await exec('git', args, { cwd: dir, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })).stdout;
    try {
      try {
        await git('init', '--quiet');
        await git('remote', 'add', 'origin', 'https://github.com/' + link.owner + '/' + link.repo + '.git');
        if (sparse) await git('sparse-checkout', 'set', '--', ...sparse);
        await git('fetch', '--depth=1', '--filter=blob:none', 'origin', ref);
      } catch (error) { throw packageError(error); }
      await run(git, dir);
    } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }); }
  }

  // Reads which Skills a link points at without changing anything: only the file list and each
  // SKILL.md are downloaded. A failure or timeout here leaves no state behind.
  private async scanGitHub(link: GitHubLink) {
    let commit = '', skills: { path: string; name: string; description?: string }[] = [], piPackage = false, single = false;
    await this.gitCheckout(link, link.ref ?? 'HEAD', async (git, dir) => {
      commit = (await git('rev-parse', 'FETCH_HEAD')).trim();
      const files = (await git('ls-tree', '-r', '--name-only', '-z', 'FETCH_HEAD')).split('\0').filter(Boolean);
      const prefix = link.path, inside = (file: string) => !prefix || file.startsWith(prefix + '/');
      if (prefix && !files.some(inside)) throw new Error('仓库里没有这个路径，请核对链接。');
      const manifests = files.filter(file => inside(file) && file.split('/').at(-1) === skillFile && !file.split('/').some(part => unsafePath.test(part)))
        .map(file => file.slice(0, -skillFile.length - 1)).sort((a, b) => a.length - b.length);
      // A Skill's own subfolders are part of it, not further Skills.
      const folders = manifests.filter((folder, i) => !manifests.slice(0, i).some(outer => !outer || folder.startsWith(outer + '/')));
      single = folders[0] === prefix;
      const wanted = [...(single ? [prefix] : folders).map(folder => (folder ? folder + '/' : '') + skillFile), ...(!prefix && files.includes('package.json') ? ['package.json'] : [])];
      if (wanted.length) {
        try {
          await git('sparse-checkout', 'set', '--no-cone', ...wanted.map(file => '/' + file));
          await git('checkout', '--quiet', '--detach', 'FETCH_HEAD');
        } catch (error) { throw packageError(error); }
      }
      skills = (single ? [prefix] : folders).flatMap(folder => {
        const { frontmatter } = parseFrontmatter(readFileSync(join(dir, folder, skillFile), 'utf8'));
        return typeof frontmatter.name === 'string' && skillName.test(frontmatter.name)
          ? [{ path: folder, name: frontmatter.name, ...(typeof frontmatter.description === 'string' ? { description: frontmatter.description } : {}) }] : [];
      }).sort((a, b) => a.path.localeCompare(b.path));
      if (!prefix) {
        let manifest: unknown;
        try { manifest = files.includes('package.json') ? JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) : undefined; } catch { /* Not a package manifest. */ }
        piPackage = (record(manifest) && record(manifest.pi)) || files.some(file => /^extensions\/(?:[^/]+\.(?:[cm]?[jt]s|[jt]sx)|[^/]+\/index\.[jt]s)$/i.test(file));
      }
    });
    return { commit, skills, piPackage, single };
  }

  // Copies the chosen Skill folders of one commit into pi/skills. Skills that cannot be copied
  // (a name already there, an invalid SKILL.md) are reported; the others are kept.
  private async importGitHub(link: GitHubLink, commit: string, folders: string[]) {
    const added: string[] = [], skipped: string[] = [];
    await this.gitCheckout(link, commit, async (git, dir) => {
      try { await git('checkout', '--quiet', '--detach', 'FETCH_HEAD'); } catch (error) { throw packageError(error); }
      for (const folder of folders) {
        try { added.push(this.importSkill(join(dir, ...folder.split('/').filter(Boolean))).replace(/^已添加 Skill「(.+)」$/, '$1')); }
        catch (error) { skipped.push('「' + (folder.split('/').at(-1) || link.repo) + '」' + (error as Error).message); }
      }
    }, folders.every(Boolean) ? folders : undefined);
    if (!added.length) throw new Error(skipped.length === 1 ? skipped[0]!.replace(/^「[^」]*」/, '') : '都没有添加：' + skipped.join('；'));
    return '已添加 Skill「' + added.join('」「') + '」' + (skipped.length ? '；没有添加 ' + skipped.join('；') : '');
  }

  private async install(source: string): Promise<string> {
    const { packages } = this.manager();
    const alreadyInstalled = packages.getInstalledPath(source, 'user');
    let installed = false;
    try {
      try { await packages.install(source); installed = true; }
      catch (error) { throw packageError(error); }
      const scratch = SettingsManager.inMemory({ packages: [source] }, { projectTrusted: false });
      const paths = await this.manager(scratch).packages.resolve(async () => 'skip');
      const path = packages.getInstalledPath(source, 'user');
      if (path && statSync(join(path, skillFile), { throwIfNoEntry: false })?.isFile()) {
        const message = this.importSkill(path);
        if (!alreadyInstalled) await packages.remove(source);
        return message;
      }
      // Pi treats an unknown local directory as a fallback extension path.
      // It is only an entry when there is code at the path or a directory entry point.
      paths.extensions = paths.extensions.filter(r => r.metadata.source !== source ||
        (statSync(r.path, { throwIfNoEntry: false })?.isFile() ? /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(r.path)
          : ['index.ts', 'index.js'].some(file => statSync(join(r.path, file), { throwIfNoEntry: false })?.isFile())));
      paths.skills = paths.skills.filter(r => r.metadata.source !== source || this.skills(r.path).skills.length > 0);
      const item = this.packageItem(source, !!path, paths);
      if (item.status !== 'ok' && item.status !== 'disabled')
        throw new Error('这不是 Pi 包，未发现 Skill、提示模板、扩展或主题。');
      const latest = this.manager();
      latest.packages.addSourceToSettings(source);
      await latest.settings.flush();
      this.checkSettings(latest.settings);
      return '已安装「' + item.name + '」' + (item.summary ? '。' + item.summary : '');
    } catch (error) {
      if (installed && !alreadyInstalled) {
        // A native Pi command may have registered the same source while we installed.
        const registered = this.manager().packages.listConfiguredPackages().some(item =>
          item.installedPath && item.installedPath === packages.getInstalledPath(source, 'user'));
        if (!registered) await packages.remove(source).catch(() => {});
      }
      throw error;
    }
  }

  // Runs one shared-resource change, in the background when asked: the row shows it as installing
  // until it ends, and a failure stays on the row with its reason.
  private async start(key: string, entry: { kind: 'package' | 'skill'; name?: string; source?: string }, run: () => Promise<string>,
    background: boolean, failed?: (error: unknown) => void): Promise<ResourceAddResult & { status: 200 | 202 }> {
    if (this.installs.has(key) && !this.installs.get(key)!.error) return { status: 202, message: '已在安装' };
    if (this.changing) throw new Error('正在修改共享资源，请等操作完成。');
    this.manager(); // Fail before accepting a background operation if settings are corrupt.
    this.changing = true;
    if (background) {
      this.installs.set(key, entry);
      this.changed();
      void run().then(() => this.installs.delete(key), error => {
        this.installs.set(key, { ...entry, error: error.message });
        failed?.(error);
      }).finally(() => { this.changing = false; this.changed(entry.kind === 'skill' && !this.installs.has(key)); });
      const id = entry.kind === 'skill' ? 'import:' + key : 'package:' + publicSource(key);
      return { status: 202, message: entry.kind === 'skill' ? '正在添加…' : '正在安装…', id };
    }
    try {
      const message = await run();
      this.installs.delete(key);
      this.changed(entry.kind === 'skill');
      return { status: 200, message };
    } finally { this.changing = false; }
  }

  private async loadedSkillNames() {
    const { packages } = this.manager();
    const paths = await packages.resolve(async () => 'skip');
    return new Set([...paths.skills.filter(r => r.enabled).map(r => r.path), this.mikuSkills]
      .flatMap(path => this.skills(path).skills.map(skill => skill.name)));
  }

  async importSources(home = process.env.HOME || homedir()): Promise<ResourceImportSources> {
    const sources: ResourceImportSources['sources'] = [];
    for (const [app, folder] of [['Codex', '.codex'], ['Claude Code', '.claude']] as const) {
      const dir = resolve(home, folder, 'skills');
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      const skills: ResourceImportSources['sources'][number]['skills'] = [];
      const scan = (path: string) => {
        const file = join(path, skillFile);
        if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
          try {
            const { frontmatter: { name, description } } = parseFrontmatter(readFileSync(file, 'utf8'));
            if (typeof name === 'string' && skillName.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)
              && typeof description === 'string' && description.trim()) {
              skills.push({ name, description: description.trim(), path, exists: false });
            }
          } catch { /* A malformed manifest must not hide the other Skills. */ }
        }
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name !== '.git' && entry.name !== 'node_modules') scan(join(path, entry.name));
        }
      };
      scan(dir);
      skills.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
      sources.push({ app, dir, skills });
    }
    if (sources.some(source => source.skills.length)) {
      const names = await this.loadedSkillNames();
      for (const { skills } of sources) for (const skill of skills) skill.exists = names.has(skill.name);
    }
    return { sources };
  }

  async add(input: string, background: boolean, failed?: (error: unknown) => void,
    choice?: { commit?: unknown; skills?: unknown }): Promise<ResourceAddResult & { status: 200 | 202 }> {
    let source = input.trim();
    if (!source) throw new Error('请提供资源来源。');
    if (source.startsWith('[')) throw new Error('请使用 MCP JSON 对象，不支持 TOML。');
    const helpers = await piResourceHelpers();
    const url = URL.canParse(source) ? new URL(source) : undefined;
    if (url && /^https?:$/.test(url.protocol) && url.hostname === 'github.com') {
      const link = this.gitHubLink(url), visible = 'https://github.com/' + link.owner + '/' + link.repo + (link.path ? '/' + link.path : '');
      const copy = (commit: string, skills: { path: string; name?: string }[]) => this.start(
        'github:' + link.owner + '/' + link.repo + '@' + commit + ':' + skills.map(skill => skill.path).join(','),
        { kind: 'skill', name: skills.map(skill => skill.name || skill.path.split('/').at(-1) || link.repo).join('、'), source: visible },
        () => this.importGitHub(link, commit, skills.map(skill => skill.path)), background, failed);
      if (choice?.skills !== undefined) {
        const { commit, skills } = choice;
        if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit)) throw new Error('请重新读取这个仓库后再选择。');
        if (!Array.isArray(skills) || !skills.length || skills.some(path => typeof path !== 'string'
          || path.split('/').some(part => !part || ['.', '..'].includes(part) || unsafePath.test(part)))) throw new Error('请至少选择一个 Skill。');
        return copy(commit, skills.map(path => ({ path })));
      }
      const scan = await this.scanGitHub(link);
      if (scan.single && scan.skills.length) return copy(scan.commit, scan.skills);
      if (scan.single) throw new Error('SKILL.md 需要有效的 name 和 description。');
      if (scan.piPackage) {
        // A real Pi package keeps its registration, so Pi can update it and load its extensions.
        source = 'git:https://github.com/' + link.owner + '/' + link.repo + (link.ref ? '@' + link.ref : '');
        return this.start(source, { kind: 'package' }, () => this.install(source), background, failed);
      }
      if (!scan.skills.length) throw new Error('这个仓库里没有找到 Skill，也不是 Pi 包。');
      if (scan.skills.length === 1) return copy(scan.commit, scan.skills);
      if (!background) throw new Error('这里有 ' + scan.skills.length + ' 个 Skill：' + scan.skills.map(skill => skill.name).join('、') + '。请贴其中一个 Skill 目录的链接。');
      const { items } = await this.list();
      const names = new Set([...items.flatMap(item => item.kind === 'skill' ? [item.name] : item.contents?.skills ?? []),
        ...this.skills(this.mikuSkills).skills.map(skill => skill.name)]);
      return { status: 200, message: '', choose: { source: input.trim(), commit: scan.commit,
        skills: scan.skills.map(skill => ({ ...skill, exists: names.has(skill.name) })) } };
    }
    const isPackage = !source.startsWith('{');
    let localSkill: string | undefined;
    if (isPackage && helpers.isLocalPath(source)) {
      const path = helpers.resolvePath(source, this.directory, { trim: true, homeDir: process.env.HOME || homedir() });
      const info = statSync(path, { throwIfNoEntry: false });
      if (info?.isDirectory() && statSync(join(path, skillFile), { throwIfNoEntry: false })?.isFile()) localSkill = path;
      else if (info?.isFile() && basename(path).toLowerCase() === skillFile.toLowerCase()) localSkill = dirname(path);
      else if (info?.isFile() && extname(path).toLowerCase() === '.zip') throw new Error('请先解压 zip，再选择解压出来的 Skill 文件夹。');
      else if (info) source = path;
      else if (/^(?:@[\w.-]+\/)?[\w-][\w.-]*(?:@[\w.*^~+<>=|-]+)?$/.test(source)) source = 'npm:' + source;
      else throw new Error('找不到本地资源，请核对路径，或粘贴 MCP JSON。');
    }
    if (publicSource(source) !== source && isPackage) throw new Error('包来源请勿包含凭据、查询参数或片段。');
    if (!isPackage) return this.start(source, { kind: 'package' }, () => this.addMcp(source), false);
    if (localSkill) { const folder = localSkill; return this.start(folder, { kind: 'skill' }, async () => this.importSkill(folder), false); }
    return this.start(source, { kind: 'package' }, () => this.install(source), background, failed);
  }

  async check(id: string) {
    if (!id.startsWith('mcp:')) throw new Error('只能检查 MCP 服务。');
    const name = id.slice(4), { servers } = this.mcpSettings();
    if (!Object.hasOwn(servers, name)) throw new Error('找不到此 MCP 服务。');
    return checkPiMcp(this.directory, name);
  }

  async change(action: 'remove' | 'enable' | 'disable', id: string, busy: () => boolean = () => false, legacy = false): Promise<string> {
    if (this.changing) throw new Error('正在修改共享资源，请等操作完成。');
    this.changing = true;
    try {
      if (!legacy && id.startsWith('import:')) {
        // A background copy from GitHub: its row can only be dismissed once it has failed.
        const entry = this.installs.get(id.slice(7));
        if (!entry) throw new Error('找不到此资源。');
        if (!entry.error) throw new Error('正在添加，等完成后再处理。');
        if (action !== 'remove') throw new Error('没有添加成功，只能移除这一行。');
        this.installs.delete(id.slice(7));
      } else if (id === webAccessId) {
        if (!this.webAccess) throw new Error('找不到此资源。');
        if (action === 'remove') throw new Error('联网扩展由应用内置，只能停用，不能移除。');
        await this.setWebAccessEnabled(action === 'enable');
        this.changed();
        return action === 'enable' ? '已启用联网扩展。' : '已停用联网扩展。';
      } else if (!legacy && id.startsWith('mcp:')) {
        const name = id.slice(4), { settings, servers } = this.mcpSettings(), entry = servers[name];
        if (!Object.hasOwn(servers, name)) throw new Error('找不到此 MCP 服务。');
        if (action === 'remove') delete servers[name];
        else {
          if (!record(entry)) throw new Error('MCP 配置无效，请先移除后重新添加。');
          servers[name] = { ...entry, enabled: action === 'enable' };
        }
        writeJson(this.mcpConfig, { ...settings, mcpServers: servers });
      } else if (action !== 'remove') {
        if (legacy) throw new Error('找不到此资源。');
        if (id.startsWith('skill:')) await this.setSkillEnabled(id, action === 'enable');
        else if (id.startsWith('package:')) await this.setPackageEnabled(id.slice(8), action === 'enable');
        else throw new Error('找不到此资源。');
      } else if (!legacy && id.startsWith('skill:')) {
        const { path, editable } = await this.detail(id);
        if (!path) throw new Error('找不到此 Skill。');
        const root = join(this.directory, 'skills');
        if (editable && this.editable(path)) {
          const folder = dirname(path);
          const target = basename(path) === skillFile && within(root, folder) && relative(realpathSync(folder), folder) === '' ? folder : path;
          rmSync(target, { recursive: target === folder });
          // A Skill added again under the same name must not come back switched off.
          await this.setSkillPatterns(path, 'clear');
        } else {
          // External skills stay on disk. Pi's shared exclusion removes them from loading.
          await this.setSkillPatterns(path, 'exclude');
        }
      } else {
        if (!legacy && !id.startsWith('package:')) throw new Error('找不到此资源。');
        const visible = legacy ? id : id.slice(8);
        const { packages } = this.manager();
        const registered = packages.listConfiguredPackages().find(item => item.scope === 'user' &&
          (publicSource(item.source) === visible || (legacy && isAbsolute(visible) && item.installedPath === visible)));
        if (!registered && !this.installs.has(visible)) throw new Error('此来源未安装，请使用资源清单中的来源。');
        if (registered) {
          const { isLocalPath, parseGitUrl } = await piResourceHelpers();
          const source = registered.source;
          if ((source.startsWith('npm:') || (!isLocalPath(source) && parseGitUrl(source))) && busy())
            throw new Error('有工作正在运行，请结束后再移除。');
          try { await packages.remove(source); } catch (error) { throw packageError(error); }
          const latest = this.manager();
          latest.packages.removeSourceFromSettings(source);
          await latest.settings.flush();
          this.checkSettings(latest.settings);
          this.saveFilters(source, undefined);
        }
        this.installs.delete(visible);
      }
      // Enable/disable and package operations already change Pi's settings fingerprint.
      this.changed(action === 'remove' && id.startsWith('skill:'));
      const label = id.startsWith('mcp:') ? ' MCP' : '';
      return action === 'remove' ? '已移除资源。' : (action === 'enable' ? '已启用' : '已停用') + label + '。';
    } finally { this.changing = false; }
  }

  // The same exact-path patterns `pi config` writes: `-path` stops loading a skill, the file stays.
  private async setSkillPatterns(path: string, mode: 'clear' | 'exclude' | 'include') {
    const paths = [path, ...(basename(path) === skillFile ? [dirname(path)] : [])];
    const targets = new Set(paths.flatMap(path => [path, relative(this.directory, path)]));
    const { settings } = this.manager();
    const current = settings.getGlobalSettings().skills ?? [];
    const kept = current.filter(entry => !(/^[!+-]/.test(entry) && targets.has(entry.slice(1))));
    const added = mode === 'exclude' ? paths.map(path => '-' + path) : mode === 'include' ? ['+' + path] : [];
    if (kept.length === current.length && !added.length) return;
    settings.setSkillPaths([...kept, ...added]);
    await settings.flush();
    this.checkSettings(settings);
  }

  private async setSkillEnabled(id: string, enabled: boolean) {
    const item = (await this.list()).items.find(item => item.id === id);
    if (!item?.path) throw new Error('找不到此 Skill。');
    await this.setSkillPatterns(item.path, enabled ? 'clear' : 'exclude');
    // A broader exclusion still applies; an exact inclusion overrides it.
    if (enabled && (await this.list()).items.find(item => item.id === id)?.status === 'disabled') await this.setSkillPatterns(item.path, 'include');
  }

  // Filters a package had before it was switched off, so switching it on restores them.
  private get filtersFile() { return join(this.directory, 'miku-package-filters.json'); }
  private saveFilters(source: string, filters: Record<string, unknown> | undefined) {
    const saved = jsonObject(this.filtersFile, '扩展包过滤记录');
    if (filters) saved[source] = filters;
    else if (Object.hasOwn(saved, source)) delete saved[source];
    else return;
    writeJson(this.filtersFile, saved);
  }

  // Pi's package filters: `[]` loads none of a type. Switching off keeps the package's own filters
  // aside; switching on puts them back (or drops the empty filters when there were none).
  private async setPackageEnabled(visible: string, enabled: boolean) {
    const kinds = ['extensions', 'skills', 'prompts', 'themes'] as const;
    const { settings } = this.manager();
    const packages = [...(settings.getGlobalSettings().packages ?? [])];
    const index = packages.findIndex(entry => publicSource(typeof entry === 'string' ? entry : entry.source) === visible);
    if (index < 0) throw new Error('找不到此扩展包。');
    const current = packages[index]!;
    const entry = typeof current === 'string' ? { source: current } : { ...current };
    const off = kinds.every(kind => entry[kind]?.length === 0);
    if (!enabled && !off) this.saveFilters(entry.source, Object.fromEntries(kinds.filter(kind => entry[kind] !== undefined).map(kind => [kind, entry[kind]])));
    if (enabled && off) {
      const saved = jsonObject(this.filtersFile, '扩展包过滤记录')[entry.source];
      for (const kind of kinds) delete entry[kind];
      if (record(saved)) for (const kind of kinds) if (Array.isArray(saved[kind])) entry[kind] = saved[kind] as string[];
      this.saveFilters(entry.source, undefined);
    } else if (!enabled) for (const kind of kinds) entry[kind] = [];
    packages[index] = Object.keys(entry).length > 1 ? entry : entry.source;
    settings.setPackages(packages);
    await settings.flush();
    this.checkSettings(settings);
  }
}
