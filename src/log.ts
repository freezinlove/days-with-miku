import { closeSync, constants, copyFileSync, fstatSync, ftruncateSync, openSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { existing, filePrefix, identity, readMarker, saveMarker } from './storage-files.js';

export const logLimit = 5 * 1024 * 1024;

// The backend inherits an append-only descriptor. Do not replace its inode.
// An unrelated .1/.2 file, replaced log or unrecognized index stops rotation.
export function rotateLog(data:string) {
  const file = join(data,'server.log'), index = file+'.archives';
  const current = existing(file);
  if (!current || current.size < logLimit) return;
  const record = readMarker(index);
  if (!record) return;
  const previous = JSON.parse(record);
  const one = file+'.1', two = file+'.2';
  const first = existing(one), last = existing(two);
  if (previous.current !== current.id || first?.version !== previous.one || last?.version !== previous.two) return;
  const staged = file+'.rotating';
  copyFileSync(file,staged,constants.COPYFILE_EXCL);
  const copied = identity(staged);
  if (identity(file).version !== current.version || copied.size !== current.size) {
    if (identity(staged).version === copied.version) unlinkSync(staged);
    return;
  }
  if (last) {
    if (identity(two).version !== previous.two) return;
    unlinkSync(two);
  }
  if (first) renameSync(one,two);
  renameSync(staged,one);
  saveMarker(index,JSON.stringify({current:current.id,one:identity(one).version,two:existing(two)?.version}));
  const fd = openSync(file,'r+');
  try {
    const stat = fstatSync(fd,{bigint:true});
    if (identity(file).version === current.version && [stat.dev,stat.ino,stat.birthtimeNs].join(':') === current.id)
      ftruncateSync(fd,0);
  } finally { closeSync(fd); }
}

export function openLog(data:string) {
  const file = join(data,'server.log'), index = file+'.archives';
  const before = existing(file);
  const fd = openSync(file,'a',0o600);
  try {
    if (!existing(index) && (!before || before.size === 0 || filePrefix(file,8192).toString('utf8').includes('Days with Miku 后台已启动')))
      saveMarker(index,JSON.stringify({current:identity(file).id}));
    rotateLog(data);
  } catch { /* A busy archive cannot block startup. */ }
  return fd;
}
