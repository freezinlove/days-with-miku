import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statfsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, registerDataDir, userDataDir } from './config.js';
import { overlaps, readMarker } from './storage-files.js';
import { checkRegisteredHome, dataIdentity, verifyDataCopy } from './work/index.js';

const incomplete = '.miku-incomplete';
const ephemeral = new Set(['server.json', 'server.lock', 'server.log', 'server.log.1', 'server.log.2', 'server.log.archives', 'server.log.rotating', 'data-directory', 'data-identity', 'cache-directory', '.miku-cache']);
const paths = new Set(['cwd', 'ref', 'path', 'file', 'main', 'apiKeyFile', 'personaPath', 'filePath', 'source']);
const lists = new Set(['attachments', 'directiveAttachments', 'folderRefs', 'writtenFiles', 'files', 'createdDirectories', 'packages', 'skills', 'extensions', 'prompts', 'themes']);

function inside(root: string, path: string) {
  const part = relative(root, path);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}

async function digest(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

function lock(directory: string) {
  const file = join(directory, 'server.lock');
  try { writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 }); }
  catch { throw Error('目录仍被占用或不可写，未切换数据。'); }
  return () => unlinkSync(file);
}

export async function transferData(action: string, source: string, destination: string, root = userDataDir()) {
  if (!['backup', 'move', 'locate'].includes(action) || !isAbsolute(destination)) throw Error('无效的数据操作。');
  const app = realpathSync(fileURLToPath(new URL('../', import.meta.url)));
  const install = basename(app) === 'app' && basename(dirname(app)) === 'resources' ? resolve(app, '../..') : app;
  let target = action === 'locate' ? realpathSync(destination)
    : join(realpathSync(resolve(destination, '..')), parse(destination).base);
  if (target === parse(target).root || target.startsWith('\\\\') || inside(install, target) || inside(target, install))
    throw Error('请选择安装目录之外的本地专用文件夹。');
  if (action === 'locate') source = target;
  const from = realpathSync(source);
  if (action==='move') checkRegisteredHome(source,root);
  const cache = readMarker(join(root, 'cache-directory'));
  if (overlaps(target, join(root, 'Cache')) || (cache && isAbsolute(cache) && overlaps(target, cache)))
    throw Error('请选择缓存目录之外的位置。');
  if (existsSync(join(from, incomplete))) throw Error('此备份还没有完成。');
  const release = lock(from);
  try {
    const previous = verifyDataCopy(from);
    if (action === 'locate') {
      if (!relative(previous, target)) {
        loadConfig(target);
        registerDataDir(target, root, dataIdentity(target));
        return;
      }
      target += '-Recovered-' + Date.now();
    }
    if (inside(from, target) || inside(target, from) || existsSync(target))
      throw Error('目标目录已存在或与原数据重叠，请另选位置。');
    if (action === 'move' && realpathSync(readFileSync(join(root, 'data-directory'), 'utf8').trim()) !== from)
      throw Error('数据位置已被其他进程更改。');
    const files: string[] = [], directories: string[] = [];
    let size = 0;
    function collect(folder: string) {
      for (const entry of readdirSync(join(from, folder), { withFileTypes: true })) {
        if (!folder && ephemeral.has(entry.name)) continue;
        const name = join(folder, entry.name);
        if (entry.isDirectory() && !entry.isSymbolicLink()) { directories.push(name); collect(name); }
        else if (entry.isFile()) { files.push(name); size += statSync(join(from, name)).size; }
        else throw Error('存在链接或特殊文件，请先处理：' + name);
      }
    }
    collect('');
    const space = statfsSync(resolve(target, '..'));
    if (space.bavail * space.bsize < size + 16 * 1024 * 1024) throw Error('目标磁盘空间不足。');
    mkdirSync(target);
    writeFileSync(join(target, incomplete), '', { flag: 'wx' });
    for (const folder of directories) mkdirSync(join(target, folder));
    for (const name of files) {
      const original = join(from, name), copy = join(target, name);
      await copyFile(original, copy);
      if (await digest(original) !== await digest(copy)) throw Error('备份校验失败：' + name);
    }
    const relocate = (value: unknown): unknown => Array.isArray(value) ? value.map(relocate)
      : typeof value === 'string' && isAbsolute(value) && inside(previous, value) ? join(target, relative(previous, value)) : value;
    const remap = (key: string, value: unknown) => paths.has(key) || lists.has(key) ? relocate(value) : value;
    verifyDataCopy(target, remap);
    for (const name of ['config.json', 'model-connections.json', 'pi/settings.json']) {
      const file = join(target, name);
      if (existsSync(file)) writeFileSync(file, JSON.stringify(JSON.parse(readFileSync(file, 'utf8')), remap, 2) + '\n');
    }
    loadConfig(target);
    unlinkSync(join(target, incomplete));
    if (action !== 'backup') registerDataDir(target, root, dataIdentity(target));
  } finally { release(); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , action, source, target] = process.argv;
  try {
    if (action==='verify') checkRegisteredHome(source!);
    else await transferData(action!, source!, target!);
  }
  catch (error) {
    const message = error instanceof Error && !(error instanceof SyntaxError) ? error.message : '数据文件损坏，请检查原目录。';
    process.stdout.write(message.slice(0, 450));
    process.exitCode = 1;
  }
}
