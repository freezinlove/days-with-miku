import { existsSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { registration, MissingDataDirectory, userDataDir } from '../config.js';

// Read before WorkStore has a chance to initialize tables in an empty folder.
export function dataIdentity(directory:string) {
  const db = new DatabaseSync(join(directory,'work.sqlite'),{readOnly:true});
  try {
    const ids = db.prepare("SELECT id, json_extract(body,'$.id') AS saved FROM sessions WHERE json_extract(body,'$.role')='companion'").all();
    const id=ids[0]?.id;
    if (ids.length!==1 || typeof id!=='string' || !id || ids[0]?.saved!==id) throw Error('无法确认 Miku 的身份。');
    return id;
  } finally { db.close(); }
}

export function checkRegisteredHome(directory:string,root=userDataDir()) {
  const record=registration(directory,root);
  if (!record || (record.id==='initializing' && !existsSync(join(directory,'work.sqlite')))) return;
  let id;
  try { id=dataIdentity(directory); }
  catch { throw new MissingDataDirectory('原来的聊天数据库缺失或不可读，请检查数据位置或选择备份。'); }
  if (record.id!==undefined && record.id!=='initializing' && record.id!==id)
    throw new MissingDataDirectory('当前位置的 Miku 身份与原记录不一致，请重新核对数据目录。');
}

export function verifyDataCopy(directory: string, remap?: (key: string, value: unknown) => unknown) {
  let original = directory;
  for (const [file, tables] of Object.entries({
    'work.sqlite': ['sessions', 'schedules', 'runs', 'pending_items', 'life'],
    'skill-candidates.sqlite': ['candidates', 'review_drafts'],
    'focus.sqlite': [], 'arcade.sqlite': [],
  })) {
    const path = join(directory, file);
    if (!existsSync(path)) {
      if (file === 'work.sqlite') throw Error('此目录缺少 work.sqlite。请选择已有的 Miku 数据目录。');
      continue;
    }
    const db = new DatabaseSync(path, { readOnly: !remap });
    try {
      if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw Error(file + ' 完整性检查失败。');
      if (file === 'work.sqlite') {
        const cwd = db.prepare("SELECT json_extract(body,'$.cwd') AS cwd FROM sessions WHERE json_extract(body,'$.role')='companion'").get()?.cwd;
        if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw Error('找不到原有的 Miku 身份，已取消切换。');
        if (basename(cwd) === 'companion-workspace') original = dirname(cwd);
      }
      if (!remap) continue;
      db.exec('BEGIN IMMEDIATE');
      for (const table of tables) {
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
        const update = db.prepare('UPDATE ' + table + ' SET body=? WHERE rowid=?');
        for (const row of db.prepare('SELECT rowid, body FROM ' + table).iterate()) {
          const value = JSON.parse(String(row.body));
          // Pi history is immutable. A subsequent move must not replace the
          // paths that identify the original user message with the last copy.
          if (table === 'runs' && value.startedAt && value.folderRefs && !value.sentFolderRefs &&
              JSON.stringify(remap('folderRefs',value.folderRefs)) !== JSON.stringify(value.folderRefs))
            value.sentFolderRefs = value.folderRefs;
          const body = JSON.stringify(value, remap);
          if (body !== row.body) update.run(body, row.rowid!);
        }
      }
      db.exec('COMMIT');
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { db.close(); }
  }
  return original;
}
