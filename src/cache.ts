import { mkdirSync, mkdtempSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { gunzipSync } from 'node:zlib';
import { basename, dirname, isAbsolute, join, parse, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { userDataDir } from './config.js';
import { existing, filePrefix, identity, inside, overlaps, readMarker, saveMarker } from './storage-files.js';

const owner = '.miku-cache-owner';
const hour = 3600_000;
export const cacheLimit = 1024 ** 3;
const targetBytes = 800 * 1024 ** 2;
const app = fileURLToPath(new URL('../',import.meta.url));
const installation = basename(resolve(app)) === 'app' && basename(dirname(resolve(app))) === 'resources' ? resolve(app,'../..') : app;
export type Cache = { root:string; data:string; path:string; preferred:string; fallback:boolean; custom:boolean };

// Only the installed NSIS delta base and its matching map qualify. A file
// named installer.exe alone, or anything in pending/, isn't proof of ownership.
export function updateBase(dir:string) {
  const exe = join(dir,'installer.exe'), map = join(dir,'current.blockmap'), pending = join(dir,'pending');
  const busy = () => !!existing(pending,true) && readdirSync(pending).length > 0;
  try {
    const base = identity(exe), block = existing(map);
    const header = filePrefix(exe,2*1024*1024);
    if (!header.subarray(0,2).equals(Buffer.from('MZ')) || !header.includes('NullsoftInst') ||
        !header.includes(Buffer.from('Days with Miku','utf16le'))) return;
    let matched = false;
    if (block && block.size < 4*1024*1024) {
      const contents = gunzipSync(filePrefix(map,block.size),{maxOutputLength:16*1024*1024});
      const parsed = JSON.parse(contents.toString('utf8'));
      matched = parsed.files?.length === 1 && parsed.files[0].sizes.reduce((n:number,v:number)=>n+v,0) === base.size;
    }
    if (block && !matched) return;
    const bytes = base.size + (matched ? block!.size : 0);
    return {bytes,blocked:busy(),clear() {
      if (busy() || identity(exe).version !== base.version || existing(map)?.version !== block?.version)
        throw Error('更新文件已变化，请稍后再试。');
      unlinkSync(exe);
      if (matched && identity(map).version === block!.version) unlinkSync(map);
      return bytes;
    }};
  } catch { return; }
}

function location(data: string, fixed: string) {
  // Tests and explicitly isolated profiles never inherit the daily cache.
  const registered = readMarker(join(fixed,'data-directory'));
  const root = registered && !relative(registered,data) ? fixed : data;
  return { root, index:join(root,'cache-directory'), standard:join(root,root === data ? '.miku-cache' : 'Cache') };
}

function validate(path: string, data: string, standard: string) {
  if (!isAbsolute(path) || path === parse(path).root || path.startsWith('\\\\') ||
      (path !== standard && (overlaps(path,data) || overlaps(path,installation) || overlaps(path,standard) ||
       basename(path) !== 'Cache' || basename(dirname(path)) !== 'Days with Miku')))
    throw Error('请在个人数据、安装目录和原缓存目录之外选择本地文件夹。');
}

function claim(path:string, root:string, create:boolean) {
  if (!existing(path,true)) {
    if (!create) throw Error('缓存目录不可用。');
    const parent = dirname(path);
    if (!existing(parent,true)) {
      identity(dirname(parent),true);
      mkdirSync(parent,{mode:0o700});
    }
    identity(parent,true);
    mkdirSync(path,{mode:0o700});
  }
  const marker = join(path,owner);
  const id = identity(path,true).id;
  const saved = readMarker(marker);
  const previous = saved && JSON.parse(saved);
  if (saved === undefined ? (!create || readdirSync(path).length) : previous?.root !== root || previous?.id !== id)
    throw Error('此位置已有其他内容，请选择空的缓存目录。');
  const dirs:Record<string,string> = {};
  for (const name of ['web','temp','web/web-search-cache']) {
    const sub = join(path,name);
    const existingDir = existing(sub,true);
    if (existingDir) {
      if (previous?.dirs?.[name] !== existingDir.id) throw Error('缓存子目录已变化，已停止操作。');
    } else {
      if (!create) throw Error('缓存目录不可用。');
      mkdirSync(sub,{mode:0o700});
    }
    dirs[name] = identity(sub,true).id;
  }
  const stamp = JSON.stringify({root,id,dirs});
  if (saved === undefined) writeFileSync(marker,stamp,{flag:'wx',mode:0o600,flush:true});
  else if (stamp !== saved && create) saveMarker(marker,stamp);
  if (create) {
    const probe = mkdtempSync(join(path,'.check-'));
    rmdirSync(probe);
  }
}

// Never follow an invalid registration and never overwrite the preferred path
// just because a removable drive wasn't mounted at startup.
export function openCache(data: string, fixed = userDataDir()): Cache {
  const {root,index,standard} = location(data,fixed);
  const preferred = readMarker(index) || standard;
  let path = preferred;
  try {
    validate(path,data,standard);
    claim(path,root,true);
  } catch (e) {
    if (path === standard) throw e;
    path = standard;
    claim(path,root,true);
  }
  return {root,data,path,preferred,custom:preferred !== standard,fallback:path !== preferred};
}

export function selectCache(cache: Cache, parent?: string) {
  const {root,index,standard} = location(cache.data,cache.root);
  if (parent) identity(parent,true);
  const path = parent ? join(parent,'Days with Miku','Cache') : standard;
  validate(path,cache.data,standard);
  if (parent && path !== cache.path && overlaps(path,cache.path)) throw Error('不能选择与现有缓存重叠的位置。');
  claim(path,root,true);
  if ((readMarker(index) || standard) !== cache.preferred) throw Error('缓存位置已被更改，请重新打开设置。');
  saveMarker(index,path);
  return {...cache,path,preferred:path,custom:path !== standard,fallback:false};
}

export function restoreCache(cache: Cache, previous: Cache) {
  const index = join(cache.root,'cache-directory');
  if (readMarker(index) === cache.path) saveMarker(index,previous.preferred);
}

let runtime: Cache | undefined;
export function configureCache(data: string) {
  try { runtime = openCache(data); } catch { runtime = undefined; }
  // The plugin's sweep is less selective than ours. Never lend it the
  // application cache or the user's Pi directory directly.
  return runtime;
}

function fetchPayload(file:string) {
  if (!/^[\w-]+\.json$/.test(basename(file))) return false;
  try {
    identity(file);
    const head=filePrefix(file,1024).toString('utf8');
    const id=/^\{"id":"([\w-]+)","type":"fetch","timestamp":\d+,"urls":\[/.exec(head)?.[1];
    return !!id && id+'.json' === basename(file);
  } catch { return false; }
}

function pluginStamp(path:string) {
  return JSON.stringify([identity(path,true).id,identity(join(path,'web-search-cache'),true).id]);
}

function pluginFolder(path:string) {
  try {
    return /^pi-[a-zA-Z0-9]{6}$/.test(basename(path)) && readMarker(join(path,owner))===pluginStamp(path);
  } catch { return false; }
}

// One directory per trusted cache generation. Pi deletes old *.json on
// session restore as well as on writes. Retire a contaminated generation
// without moving or deleting anything from it.
export function prepareWebCache() {
  let base:string|undefined;
  if (runtime) {
    try { claim(runtime.path,runtime.root,false); base=join(runtime.path,'web'); }
    catch { /* never allow Pi to fall back to a personal folder */ }
  }
  const clean = (path:string) => {
    if (!pluginFolder(path)) return false;
    try {
      const dir=join(path,'web-search-cache');
      return readdirSync(dir).every(name=>fetchPayload(join(dir,name)));
    } catch { return false; }
  };
  const current=process.env.PI_WEB_ACCESS_CACHE_ROOT;
  if (current && dirname(current)===(base ?? tmpdir()) && clean(current)) return current;
  let next:string|undefined;
  if (base) {
    try { next=readdirSync(base).map(n=>join(base!,n)).find(clean); } catch { base=undefined; }
  }
  if (!next) {
    const create=(parent:string)=>{
      const path=mkdtempSync(join(parent,'pi-'));
      mkdirSync(join(path,'web-search-cache'),{mode:0o700});
      writeFileSync(join(path,owner),pluginStamp(path),{flag:'wx',mode:0o600});
      return path;
    };
    try { next=create(base ?? tmpdir()); }
    catch { next=create(tmpdir()); }
  }
  process.env.PI_WEB_ACCESS_CACHE_ROOT=next;
  return next;
}

// Each short-lived job has its own lease. Unmarked legacy TEMP folders are
// intentionally never swept, even when their names look familiar.
const live = new Map<string,string>();
export function temporaryDirectory(kind:'drafts'|'reader'|'web'|'review'|'pictures', cache = runtime) {
  let folder: string | undefined;
  if (cache) {
    try {
      claim(cache.path,cache.root,false);
      folder = mkdtempSync(join(cache.path,'temp',kind+'-'+process.pid+'-'));
      writeFileSync(join(folder,owner),identity(folder,true).id,{flag:'wx',mode:0o600});
    } catch { folder = undefined; }
  }
  folder ??= mkdtempSync(join(tmpdir(),'miku-'+kind+'-'));
  live.set(folder,identity(folder,true).id);
  return folder;
}

// Never recursively remove a directory selected by the user. Even a private
// job directory can acquire unrelated files or be replaced while in use.
export function releaseTemporary(folder:string) {
  const id = live.get(folder);
  live.delete(folder);
  const kind = basename(folder).replace(/^miku-/,'');
  function clear(dir:string) {
    identity(dir,true);
    for (const entry of readdirSync(dir,{withFileTypes:true})) {
      const file = join(dir,entry.name);
      if (entry.isDirectory() && kind.startsWith('reader-') && readerFolder(relative(folder,file).replaceAll('\\','/'))) clear(file);
      else if (entry.isFile() && temporaryFile(kind,relative(folder,file).replaceAll('\\','/'))) {
        identity(file);
        unlinkSync(file);
      }
    }
    if (dir === folder && readMarker(join(dir,owner)) === id && readdirSync(dir).length === 1) unlinkSync(join(dir,owner));
    try { rmdirSync(dir); } catch { /* unknown contents */ }
  }
  try { if (id && id === identity(folder,true).id) clear(folder); } catch { /* retry on a later launch */ }
}

function inactive(folder:string, now:number) {
  const match = /^(drafts|reader|web|review|pictures)-([1-9]\d{0,9})-[a-zA-Z0-9]{6}$/.exec(basename(folder));
  if (!match) return false;
  const stat = identity(folder,true);
  if ((match[1]!=='pictures' && stat.time > now - 24*hour) || readMarker(join(folder,owner)) !== stat.id) return false;
  try { process.kill(Number(match[2]),0); return false; }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ESRCH'; }
}

type Entry = {file:string; version:string; size:number; time:number; lease?:string};
async function list(path:string) {
  try { identity(path,true); return await readdir(path,{withFileTypes:true}); }
  catch { return []; }
}

async function cachedFiles(cache:Cache, now:number) {
  claim(cache.path,cache.root,false);
  const files:Entry[] = [], dirs:{path:string; id:string}[] = [];
  const base = join(cache.path,'web');
  const roots = [base];
  for (const e of await list(base)) {
    const path = join(base,e.name);
    if (e.isDirectory() && pluginFolder(path)) roots.push(path);
  }
  for (const path of roots) {
    const web = join(path,'web-search-cache');
    for (const entry of await list(web)) {
      const file = join(web,entry.name);
      if (!entry.isFile() || !fetchPayload(file)) continue;
      try { files.push({file,...identity(file)}); } catch { /* replaced or locked */ }
    }
  }
  const temp = join(cache.path,'temp');
  for (const entry of await list(temp)) {
    if (!entry.isDirectory()) continue;
    const lease = join(temp,entry.name);
    try {
      if (!inactive(lease,now)) continue;
      const collect = async (dir:string) => {
        for (const e of await list(dir)) {
          const file = join(dir,e.name);
          if (e.isDirectory()) {
            if (entry.name.startsWith('reader-') && readerFolder(relative(lease,file).replaceAll('\\','/'))) await collect(file);
            continue;
          }
          if (!e.isFile() || e.name === owner) continue;
          if (!temporaryFile(entry.name,relative(lease,file).replaceAll('\\','/'))) continue;
          const stat = identity(file);
          if (entry.name.startsWith('pictures-') || stat.time <= now-24*hour) files.push({file,lease,...stat});
        }
        dirs.push({path:dir,id:identity(dir,true).id});
      };
      await collect(lease);
    } catch { /* not an owned, inactive directory */ }
  }
  return {files,dirs};
}

// Only the disposable Chromium reader profile uses these names. The user's
// desktop session (including Local Storage and GPU data) is never traversed.
const readerRoots = new Set(['Network','DawnGraphiteCache','DawnWebGPUCache','GPUCache','GrShaderCache','ShaderCache',
  'Cache','Code Cache','Shared Dictionary','GPUPersistentCache','blob_storage','Local Storage','Session Storage','Extension State']);
function readerFolder(name:string) {
  if (readerRoots.has(name)) return true;
  return /^(?:Cache\/(?:Cache_Data|No_Vary_Search)|Shared Dictionary\/cache|Code Cache\/(?:js|wasm))(?:\/index-dir)?$/.test(name) ||
    /^(?:Local Storage\/leveldb|blob_storage\/[\da-f-]{36}|GPUPersistentCache\/DawnGraphiteCache(?:\/[A-Z0-9]{32})?)$/.test(name);
}

function temporaryFile(folder:string, file:string) {
  if (folder.startsWith('drafts-')) return /^miku-(paste|annotation)-[\da-f-]{36}\.png$/.test(file);
  if (folder.startsWith('web-')) return file === 'web-search.json';
  if (folder.startsWith('review-')) return /^miku-review-[\da-f-]{36}\.txt$/.test(file);
  if (folder.startsWith('pictures-')) return /^original\.(?:png|jpeg|webp|gif|avif|bmp)$/.test(file);
  if (folder.startsWith('reader-')) {
    return /^(?:Local State|Preferences|(?:declarative_performance_observer\.db|DIPS|Shared Dictionary\/db)(?:-journal)?)$/.test(file) ||
      /^Network\/(?:(?:Cookies|Trust Tokens)(?:-journal)?|NetworkDataMigrated|Network Persistent State)$/.test(file) ||
      /^(?:Local Storage\/leveldb|Session Storage|Extension State)\/(?:\d+\.(?:log|ldb)|CURRENT|LOCK|LOG(?:\.old)?|MANIFEST-\d+)$/.test(file) ||
      /^GPUPersistentCache\/DawnGraphiteCache\/[A-Z0-9]{32}\/cache\.(?:db(?:-wal|-shm)?|journal)$/.test(file) ||
      /^(?:DawnGraphiteCache|DawnWebGPUCache|GPUCache|GrShaderCache|ShaderCache|Cache\/Cache_Data|Code Cache\/(?:js|wasm)|Shared Dictionary\/cache)\/(?:index(?:-dir\/the-real-index)?|data_\d+|f_[a-f\d]+|[a-f\d]+_\d)$/.test(file);
  }
  return false;
}

// Only the main Pi session stages originals. Its own live leases aren't
// included in the cleanup scan. Leave room for one new picture under pressure.
export async function pictureBudget() {
  const size = runtime && await manageCache(runtime,'size').catch(()=>undefined);
  return Math.max(20*1024*1024,cacheLimit-(size?.bytes ?? 0));
}

export async function manageCache(cache:Cache, action:'size'|'clear'|'auto', now=Date.now()) {
  const {files,dirs} = await cachedFiles(cache,now);
  let bytes = files.reduce((n,f)=>n+f.size,0), removed = 0, failed = 0;
  if (action === 'size') return {bytes,removed,failed};
  const trim = bytes > cacheLimit;
  for (const entry of files.sort((a,b)=>a.time-b.time)) {
    if (action === 'auto' && !entry.lease && now-entry.time < hour && (!trim || bytes <= targetBytes)) continue;
    try {
      claim(cache.path,cache.root,false);
      if (!entry.lease) {
        const parent = dirname(dirname(entry.file));
        if ((parent !== join(cache.path,'web') && !pluginFolder(parent)) || !fetchPayload(entry.file)) continue;
      }
      if (entry.lease && (!inside(entry.lease,entry.file) ||
          readMarker(join(entry.lease,owner)) !== identity(entry.lease,true).id)) continue;
      if (identity(entry.file).version !== entry.version) continue;
      unlinkSync(entry.file);
      bytes -= entry.size;
      removed += entry.size;
    } catch { failed++; }
  }
  for (const {path:dir,id} of dirs) {
    try {
      claim(cache.path,cache.root,false);
      if (identity(dir,true).id !== id) continue;
      const names = readdirSync(dir);
      if (names.length === 1 && names[0] === owner && readMarker(join(dir,owner)) === identity(dir,true).id)
        unlinkSync(join(dir,owner));
      rmdirSync(dir); // empty directories only
    } catch { /* unknown or live contents stay */ }
  }
  return {bytes,removed,failed};
}
