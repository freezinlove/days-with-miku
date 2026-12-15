import { statSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { parseSessionEntries, SessionManager, type FileEntry } from '@earendil-works/pi-coding-agent';

const MiB = 1024 ** 2;
const pending = new Map<string, Promise<SessionManager>>();

// A read-only view for the four history projections. Per-line SDK parsing yields
// between disk reads. Pi still owns entry format, migration, indexing and branches.
async function readLarge(file: FileHandle, size: number, ref: string) {
  const entries: FileEntry[] = [];
  for await (const line of file.readLines({ end: size - 1, highWaterMark: 4 * MiB })) {
    entries.push(...parseSessionEntries(line));
  }
  const header = entries[0];
  if (header?.type !== 'session' || typeof header.id !== 'string') throw new Error('Invalid Pi session: ' + ref);
  return SessionManager.inMemory(typeof header.cwd === 'string' ? header.cwd : undefined, undefined, entries);
}

export async function readSession(ref: string) {
  if (statSync(ref).size < 8 * MiB) return SessionManager.open(ref);
  const file = await open(ref, 'r');
  try {
    // Bound each read to the opened file. Appends and replacement files get a new read.
    const { dev, ino, size, mtimeMs, ctimeMs } = await file.stat();
    const key = JSON.stringify([ref, dev, ino, size, mtimeMs, ctimeMs]);
    const existing = pending.get(key);
    if (existing) return existing;
    const reading = readLarge(file, size, ref);
    pending.set(key, reading);
    try { return await reading; }
    finally { pending.delete(key); }
  } finally { await file.close(); }
}
