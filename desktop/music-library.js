import { app, BrowserWindow, dialog, safeStorage, session } from 'electron';
import { streamMedia } from './music-stream.js';
import { randomUUID } from 'node:crypto';
import { musicDirectory, musicTags, playlists } from './music-folder.js';
import { neteaseLibrary } from './music-netease.js';

// Keep the file-system selection independent. An online playlist key can never
// become a file path, be watched by fs.watch, or be passed to the Windows shell.
export async function desktopMusic({ handle, prefs, savePrefs, bundled, notify }) {
  let playable, activeFiles = [], tags, adding, mediaSession;
  const streams = [null, null];
  const localFolder = () => prefs().musicFolder || bundled;
  const localAlbums = () => playlists(prefs(), bundled);
  const current = () => {
    const key = prefs().onlinePlaylist;
    return key && cloud.find(key) ? key : localFolder();
  };
  function changed() { tags = undefined; notify(); }
  const local = musicDirectory(changed);
  const cloud = await neteaseLibrary({ directory:app.getPath('userData'), safeStorage, changed,
    accountChanged(status, switched) {
      if (switched) {
        adding?.controller.abort();
        streams.fill(null);
        const p = prefs();
        if (p.onlinePlaylist || p.track?.startsWith('netease-song:')) {
          // A read-only preference file must not keep a previous account's UI alive.
          try { savePrefs({ onlinePlaylist:'', track:'' }); }
          catch { console.warn('无法清除上一次的歌单选择。'); }
        }
        void mediaSession?.clearCache().catch(() => {});
      }
      notify(status);
    },
  });
  const old = prefs();
  if (old.musicFolder && !old.playlists) savePrefs({ playlists:localAlbums().slice(1) });
  const all = () => [...localAlbums(), ...cloud.summaries()];

  handle('music:list', async function list() {
    const folder = current(), online = !!cloud.find(folder);
    const listing = online ? await cloud.listing(folder) : await local.list(folder);
    if (!listing || current() !== folder) return list();
    if (!online && !listing.unavailable) {
      playable = folder;
      activeFiles = listing.files;
    }
    return { ...listing, playlists:all() };
  });
  handle('music:tags', (_event, folder) => {
    if (folder !== playable || folder !== current() || folder === bundled) return [];
    return tags ??= musicTags(folder, activeFiles);
  });
  handle('music:counts', () => Promise.all(all().map(async ({ folder, source, count }) =>
    ({ folder, count:source === 'netease' ? count : (await local.scan(folder)).files?.length }))));
  handle('music:choose', async event => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender),
      { properties:['openDirectory'], defaultPath: localFolder() });
    const folder = result.filePaths[0];
    if (result.canceled || !folder) return;
    const items = localAlbums();
    const next = playlists({ playlists:items, musicFolder:folder }, bundled);
    if (items.length === next.length) throw Error('这个文件夹已经在歌单里了。');
    savePrefs({ playlists:next.slice(1) });
    changed();
  });
  function select(key) {
    if (cloud.find(key)) {
      savePrefs({ onlinePlaylist:key });
      local.stop();
    } else {
      savePrefs({ onlinePlaylist:'', musicFolder:key === bundled ? '' : key });
      local.select(key);
    }
    streams.fill(null);
  }
  handle('music:edit', async (_event, action, folder, name) => {
    const items = localAlbums();
    const item = items.find(p => p.folder === folder);
    const online = cloud.find(folder);
    if (!item && !online) throw Error('歌单已变化，请重新选择。');
    if (action === 'select') {
      if (folder === current()) return;
      select(folder);
    }
    else {
      if (item?.bundled) throw Error('内置歌单不能修改。');
      if (action === 'refresh' && online) return cloud.refresh(folder);
      const rename = action === 'rename' && typeof name === 'string' && name.trim().slice(0,200);
      if (!rename && action !== 'remove') throw Error('请填写歌单名称。');
      const reset = !rename && folder === current();
      if (online) {
        await cloud.edit(folder, rename);
        if (reset && prefs().onlinePlaylist === folder) { select(bundled); changed(); }
        return;
      }
      if (rename) item.name = rename;
      else items.splice(items.indexOf(item), 1);
      const clearFolder = !rename && folder === localFolder();
      savePrefs({ playlists:items.slice(1), ...(clearFolder && { musicFolder:'' }) });
      if (reset) local.select(bundled);
    }
    changed();
  });
  handle('music:account', () => cloud.status());
  handle('music:login', () => cloud.startLogin());
  handle('music:poll', (_, serial) => cloud.poll(serial));
  handle('music:cancel', (_, serial) => cloud.cancel(serial));
  handle('music:logout', () => cloud.logout());
  handle('music:library', () => cloud.library());
  handle('music:add', async (_, id, selection) => {
    adding?.controller.abort();
    const job = adding = { id, controller:new AbortController() };
    try { return await cloud.add(selection,job.controller.signal); }
    catch (error) {
      if (job.controller.signal.aborted) return null;
      throw error;
    } finally {
      if (adding === job) adding = undefined;
    }
  });
  handle('music:cancel-add', (_, id) => {
    if (adding && adding.id === id) adding.controller.abort();
  });

  // The active element and its single lookahead each hold an opaque stream ticket.
  handle('music:prepare', async (_, folder, file, slot) => {
    if (folder !== current() || ![0,1].includes(slot)) return { error:'changed' };
    const ticket = streams[slot] = { token:randomUUID(), folder };
    try {
      const result = await cloud.media(folder, file, 'audio');
      if (streams[slot] !== ticket || folder !== current()) return { error:'changed' };
      if (result.error) return result;
      ticket.url = result.url;
      return { src:'/netease/audio/' + ticket.token };
    } catch (error) {
      return { error:error.code === 'limited' ? 'limited' : cloud.status().signedIn ? 'network' : 'expired' };
    }
  });

  // Chromium reports unsupported media for both a failed HTTP request and
  // invalid bytes. Only an actual successful transfer can imply a bad track.
  handle('music:problem', (_, src) => {
    const ticket = streams.find(s => s && src === '/netease/audio/' + s.token);
    return ticket ? ticket.problem || 'network' : 'changed';
  });

  async function serve(request, [kind, id]) {
    const missing = () => new Response(null, { status:404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') return missing();
    const ticket = kind === 'audio' && id && streams.find(s => s?.token === id && s.folder === current());
    try {
      let raw = ticket?.url;
      if (kind === 'cover' && id) raw = (await cloud.media(current(), id, 'cover')).url;
      if (!raw) return missing();
      mediaSession ??= session.fromPartition('miku-netease-media');
      const response = await streamMedia(raw, request, kind, (url, options) => mediaSession.fetch(url, options));
      if (ticket) ticket.problem = response.ok || response.status === 404 ? 'unavailable' :
        response.status === 429 ? 'limited' : 'network';
      return response;
    } catch {
      if (ticket && !request.signal.aborted) ticket.problem = 'network';
      return new Response(null, { status:502 });
    }
  }
  return { folder:() => playable || localFolder(), serve,
    recover:() => { if (!cloud.find(current())) local.recover(); },
    stop:() => { adding?.controller.abort(); local.stop(); cloud.stop(); } };
}
