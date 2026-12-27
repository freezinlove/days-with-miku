import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export function inside(parent: string, child: string) {
  const path = relative(parent,child);
  return path !== '..' && !path.startsWith('..'+sep) && !isAbsolute(path);
}

export function overlaps(a: string, b: string) { return inside(a,b) || inside(b,a); }

// Reject redirected parents as well as the final link. Keep file IDs as
// strings: Windows IDs cannot safely be represented by JS numbers.
export function identity(path: string, directory = false) {
  const stat = lstatSync(path,{bigint:true});
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) ||
      relative(resolve(path),realpathSync.native(path))) throw Error('文件位置已变化，或包含链接。');
  return { id:[stat.dev,stat.ino,stat.birthtimeNs].join(':'), size:Number(stat.size), time:Number(stat.mtimeMs),
    version:[stat.dev,stat.ino,stat.birthtimeNs,stat.size,stat.mtimeNs,stat.ctimeNs].join(':') };
}

export function existing(path: string, directory = false) {
  try { return identity(path,directory); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
}

export function readMarker(file: string) {
  const info = existing(file);
  if (!info) return;
  if (info.size > 32768) throw Error('位置登记文件异常。');
  return readFileSync(file,'utf8').trim();
}

export function saveMarker(file: string, value: string) {
  const before = existing(file);
  const temp = join(resolve(file,'..'),'.miku-'+randomUUID()+'.tmp');
  writeFileSync(temp,value+'\n',{flag:'wx',mode:0o600,flush:true});
  try {
    if (existing(file)?.version !== before?.version) throw Error('位置登记已变化。');
    renameSync(temp,file);
  } catch (error) {
    try { unlinkSync(temp); } catch {}
    throw error;
  }
}

export function filePrefix(path: string, bytes: number) {
  const fd = openSync(path,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw Error('文件已变化。');
    const buf = Buffer.alloc(Math.min(bytes, stat.size));
    return buf.subarray(0,readSync(fd,buf,0,buf.length,0));
  } finally { closeSync(fd); }
}
