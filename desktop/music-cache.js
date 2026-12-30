// Per-account, local-only playlist metadata. The index is the commit point:
// unlisted track files can never make an aborted import appear on restart.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const validId = id => typeof id === 'string' && /^[1-9]\d{0,18}$/.test(id);
export function validAccount(source,id) {
  if (source === 'qq') return typeof id === 'string' && /^[qw][1-9]\d{0,19}$/.test(id);
  if (source === 'kugou') return validId(id) && Number.isSafeInteger(Number(id));
  return source === 'netease' && validId(id);
}
export function validPlaylist(source,id) {
  if (source === 'qq') return id === 'liked' || validId(id) && Number.isSafeInteger(Number(id));
  if (source === 'kugou') return typeof id === 'string' && /^collection(?:_\d{1,19}){4}$/.test(id);
  return source === 'netease' && validId(id);
}
const validAlbum = (source,a) => validPlaylist(source,a?.id) && typeof a.name === 'string' &&
  (a.alias == null || typeof a.alias === 'string');
function validTracks(rows,source) {
  const file = source === 'qq' ? /^qq-song:[a-zA-Z0-9_-]{1,64}$/ :
    source === 'kugou' ? /^kugou-song:(?:[a-f0-9]{32}(?:-\d+)?|missing-\d+)$/ : /^netease-song:[1-9]\d{0,18}$/;
  return Array.isArray(rows) && rows.every(t => typeof t?.file === 'string' && file.test(t.file) &&
    (source !== 'kugou' || ((t.albumId == null || validId(t.albumId)) && (t.audioId == null || validId(t.audioId)))) &&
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

export async function openMusicCache(directory, uid, source='netease') {
  if (!validAccount(source,uid)) throw Error('无效的音乐账号。');
  const dir = join(directory, source, 'accounts', uid);
  const index = join(dir, 'playlists.json');
  const legacy = join(directory, 'netease-playlists.json');
  const file = ({id, alternate}) => join(dir, 'playlist-' + id + (alternate ? '.alt.json' : '.json'));
  let entries = [], loaded;
  const find = id => entries.find(a => a.id === id);
  async function saveIndex(next, check) {
    await mkdir(dir, { recursive:true });
    await saveFile(index, JSON.stringify({ uid, albums:next }), check);
    entries = next;
  }
  async function put(album, check) {
    if (!validAlbum(source,album) || !validTracks(album.tracks,source)) throw Error('无效的歌单数据。');
    const { id, name, alias, updated, tracks, alternate = false } = album;
    await mkdir(dir, { recursive:true });
    await saveFile(file(album), JSON.stringify({ id, tracks }), check);
    return { id, name, alias, updated, count:tracks.length, alternate,
      ...(album.partial ? {partial:true,expected:album.expected} : {}) };
  }

  const store = { albums:() => entries, find, tracks, add, refresh, edit, clear };

  // Migrate the original single-file format only for its actual owner. Keep
  // the original until all files and the new index are durable.
  try {
    const saved = JSON.parse(await readFile(index, 'utf8'));
    if (saved.uid === uid && Array.isArray(saved.albums)) entries = saved.albums.filter(a=>validAlbum(source,a));
  } catch (error) {
    if (source !== 'netease' || error.code !== 'ENOENT') return store;
    try {
      const saved = JSON.parse(await readFile(legacy, 'utf8'));
      if (saved.uid === uid && Array.isArray(saved.albums)) {
        const migrated = [];
        for (const a of saved.albums.filter(a=>validAlbum(source,a))) {
          migrated.push(validTracks(a.tracks,source) ? await put(a) : { id:a.id, name:a.name, alias:a.alias });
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
      const data = JSON.parse(await readFile(file(entry), 'utf8'));
      if (data.id !== id || !validTracks(data.tracks,source) || data.tracks.length !== entry.count) return;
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
      for (const a of added) await rm(file(a), { force:true }).catch(() => {});
      throw error;
    }
  }
  async function refresh(album) {
    const current = find(album.id);
    if (!current) return;
    // Write to the inactive file. A failed index swap must leave the last
    // committed version readable, including across a crash or restart.
    const meta = await put({ ...album, alias:current.alias, alternate:!current.alternate });
    try {
      await saveIndex(entries.map(a => a === current ? meta : a));
    } catch (error) {
      await rm(file(meta), { force:true }).catch(() => {});
      throw error;
    }
    if (loaded?.id === current.id) loaded = { id:current.id, tracks:album.tracks };
    await rm(file(current), { force:true }).catch(() => {});
  }
  async function edit(id, alias) {
    const entry = find(id);
    if (!entry) throw Error('歌单已移除。');
    if (alias) return saveIndex(entries.map(a => a === entry ? { ...a, alias } : a));
    await saveIndex(entries.filter(a => a !== entry));
    if (loaded?.id === id) loaded = undefined;
    await rm(file(entry), {force:true}).catch(() => {});
  }
  async function clear() {
    entries = [];
    loaded = undefined;
    await rm(dir, { recursive:true, force:true });
    if (source !== 'netease') return;
    const previous = await readFile(legacy, 'utf8').then(JSON.parse).catch(() => null);
    if (previous?.uid === uid) await rm(legacy,{force:true});
  }
  return store;
}
