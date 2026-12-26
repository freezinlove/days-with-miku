// Per-account, local-only playlist metadata. The index is the commit point:
// unlisted track files can never make an aborted import appear on restart.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const validId = id => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id);
const validAlbum = a => validId(a?.id) && typeof a.name === 'string' &&
  (a.alias == null || typeof a.alias === 'string');
function validTracks(rows) {
  return Array.isArray(rows) && rows.every(t => typeof t?.file === 'string' && /^netease-song:[1-9]\d{0,18}$/.test(t?.file) &&
    typeof t.title === 'string' && typeof t.artist === 'string' &&
    (t.cover == null || typeof t.cover === 'string') && (t.blocked == null || typeof t.blocked === 'boolean'));
}

export async function saveFile(path, bytes, check) {
  const temp = path + '.tmp';
  try {
    await writeFile(temp, bytes, { mode:0o600 });
    check?.();
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force:true }).catch(() => {});
    throw error;
  }
}

export async function openMusicCache(directory, uid) {
  if (!validId(uid)) throw Error('无效的音乐账号。');
  const dir = join(directory, 'netease', 'accounts', uid);
  const index = join(dir, 'playlists.json');
  const legacy = join(directory, 'netease-playlists.json');
  const file = id => join(dir, 'playlist-' + id + '.json');
  let entries = [], loaded;
  const find = id => entries.find(a => a.id === id);
  async function saveIndex(next, check) {
    await mkdir(dir, { recursive:true });
    await saveFile(index, JSON.stringify({ uid, albums:next }), check);
    entries = next;
  }
  async function put(album, check) {
    const { id, name, alias, updated, tracks } = album;
    await mkdir(dir, { recursive:true });
    await saveFile(file(id), JSON.stringify({ id, tracks }), check);
    return { id, name, alias, updated, count:tracks.length };
  }

  const store = { albums:() => entries, find, tracks, add, refresh, edit, clear };

  // Migrate the original single-file format only for its actual owner. Keep
  // the original until all files and the new index are durable.
  try {
    const saved = JSON.parse(await readFile(index, 'utf8'));
    if (saved.uid === uid && Array.isArray(saved.albums)) entries = saved.albums.filter(validAlbum);
  } catch (error) {
    if (error.code !== 'ENOENT') return store;
    try {
      const saved = JSON.parse(await readFile(legacy, 'utf8'));
      if (saved.uid === uid && Array.isArray(saved.albums)) {
        const migrated = [];
        for (const a of saved.albums.filter(validAlbum)) {
          migrated.push(validTracks(a.tracks) ? await put(a) : { id:a.id, name:a.name, alias:a.alias });
        }
        await saveIndex(migrated);
        await rm(legacy,{force:true});
      }
    } catch { /* Missing, damaged or read-only caches cannot block the room. */ }
  }

  async function tracks(id) {
    const entry = find(id);
    if (!entry) return;
    if (loaded?.id === id) return loaded.tracks;
    try {
      const data = JSON.parse(await readFile(file(id), 'utf8'));
      if (data.id !== id || !validTracks(data.tracks) || data.tracks.length !== entry.count) return;
      if (entry === find(id)) loaded = data;
      return data.tracks;
    } catch { return undefined; }
  }

  async function add(albums, check) {
    const added = [];
    try {
      for (const album of albums) {
        check();
        if (!find(album.id)) added.push(await put(album, check));
      }
      if (added.length) await saveIndex([...entries, ...added], check);
      return added.length;
    } catch (error) {
      for (const a of added) await rm(file(a.id), { force:true }).catch(() => {});
      throw error;
    }
  }
  async function refresh(album) {
    const current = find(album.id);
    if (!current) return;
    const meta = await put({ ...album, alias:current.alias });
    await saveIndex(entries.map(a => a === current ? meta : a));
    if (loaded?.id === current.id) loaded = { id:current.id, tracks:album.tracks };
  }
  async function edit(id, alias) {
    const entry = find(id);
    if (!entry) throw Error('歌单已移除。');
    if (alias) return saveIndex(entries.map(a => a === entry ? { ...a, alias } : a));
    await saveIndex(entries.filter(a => a !== entry));
    if (loaded?.id === id) loaded = undefined;
    await rm(file(id), {force:true});
  }
  async function clear() {
    entries = [];
    loaded = undefined;
    await rm(dir, { recursive:true, force:true });
    const previous = await readFile(legacy, 'utf8').then(JSON.parse).catch(() => null);
    if (previous?.uid === uid) await rm(legacy,{force:true});
  }
  return store;
}
