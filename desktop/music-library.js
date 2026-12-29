import { app, BrowserWindow, dialog, safeStorage, session } from 'electron';
import { kugouAudioHosts, onlineStream, streamMedia } from './music-stream.js';
import { randomUUID } from 'node:crypto';
import { musicDirectory, musicTags, playlists } from './music-folder.js';
import { qqLibrary } from './music-qq.js';
import { qqLogin } from './qq-login.js';
import { loginTransport, musicRequest } from './music-request.js';
import { neteaseLibrary } from './music-netease.js';
import { kugouLibrary } from './music-kugou.js';

// Keep the file-system selection independent. An online playlist key can never
// become a file path, be watched by fs.watch, or be passed to the Windows shell.
export async function desktopMusic({ handle, prefs, savePrefs, bundled, notify, logFailure }) {
  let playable, activeFiles = [], tags;
  const adding = new Map(), media = new Map();
  const streams = [null, null];
  function clearStreams() {
    for (const ticket of streams) ticket?.controller.abort();
    streams.fill(null);
  }
  function mediaProfile(source) {
    if (!media.has(source)) media.set(source,session.fromPartition('miku-'+source+'-media'));
    return media.get(source);
  }
  // Only log bounded categories, never upstream messages, URLs or identifiers.
  const reported = new Map();
  function report(source,stage,reason,status) {
    if (reason === 'changed') return;
    const code = ['invalid','expired','limited','network','unavailable','trial','paid','timeout','denied'].includes(reason) ? reason : 'unknown';
    const message = [source,stage,code,Number.isInteger(status) ? status : '-'].join(' ');
    const key = source + stage;
    const last = reported.get(key);
    if (last?.message === message && Date.now()-last.at < 30000) return;
    reported.set(key,{message,at:Date.now()});
    logFailure?.(message);
  }
  const localFolder = () => prefs().musicFolder || bundled;
  const localAlbums = () => playlists(prefs(), bundled);
  function changed() { tags = undefined; notify(); }
  const local = musicDirectory(changed);
  const options = source => ({
    directory:app.getPath('userData'), safeStorage, changed,
    request:(url,init) => musicRequest(session.fromPartition('miku-'+source+'-api',{cache:false}),url,init),
    accountChanged(status, switched) {
      if (switched) {
        adding.get(source)?.controller.abort();
        const p = prefs();
        if (p.onlinePlaylist?.startsWith(source+':') || (!p.onlinePlaylist && p.track?.startsWith(source+'-song:'))) {
          clearStreams();
          try { savePrefs({ onlinePlaylist:'', track:'' }); }
          catch { console.warn('无法清除上一次的歌单选择。'); }
        }
        void media.get(source)?.clearCache().catch(() => {});
      }
      notify({...status,source});
    },
  });
  const loginRequest = loginTransport(session.fromPartition('miku-qq-login',{cache:false}));
  const clouds = new Map([
    ['netease',await neteaseLibrary(options('netease'))],
    ['qq',await qqLibrary({...options('qq'), begin:(signal,method)=>qqLogin(signal,method,loginRequest)})],
    ['kugou',await kugouLibrary(options('kugou'))],
  ]);
  const platform = (source='netease') => {
    const cloud = clouds.get(source);
    if (!cloud) throw Error('不支持的音乐平台。');
    return cloud;
  };
  function onlineSource(key) {
    const source = typeof key === 'string' && key.split(':',1)[0];
    return clouds.get(source)?.find(key) ? source : undefined;
  }
  const current = () => {
    const key = prefs().onlinePlaylist;
    return onlineSource(key) ? key : localFolder();
  };
  const old = prefs();
  if (old.musicFolder && !old.playlists) savePrefs({ playlists:localAlbums().slice(1) });
  const all = () => [...localAlbums(), ...[...clouds.values()].flatMap(c=>c.summaries())];

  handle('music:list', async function list() {
    const folder = current(), online = clouds.get(onlineSource(folder));
    const listing = online ? await online.listing(folder) : await local.list(folder);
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
    ({ folder, count:clouds.has(source) ? count : (await local.scan(folder)).files?.length }))));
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
    if (onlineSource(key)) {
      savePrefs({ onlinePlaylist:key });
      local.stop();
    } else {
      savePrefs({ onlinePlaylist:'', musicFolder:key === bundled ? '' : key });
      local.select(key);
    }
    clearStreams();
  }
  handle('music:edit', async (_event, action, folder, name) => {
    const items = localAlbums();
    const item = items.find(p => p.folder === folder);
    const online = clouds.get(onlineSource(folder));
    if (!item && !online) throw Error('歌单已变化，请重新选择。');
    if (action === 'select') {
      if (folder === current()) return;
      select(folder);
    }
    else {
      if (item?.bundled) throw Error('内置歌单不能修改。');
      if (action === 'refresh' && online) return online.refresh(folder);
      const rename = action === 'rename' && typeof name === 'string' && name.trim().slice(0,200);
      if (!rename && action !== 'remove') throw Error('请填写歌单名称。');
      const reset = !rename && folder === current();
      if (online) {
        await online.edit(folder, rename);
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
  // KuGou's QR and catalog use different origins. Let Chromium establish
  // the catalog connection while the user scans or opens playlist settings.
  function warmCatalog(source) {
    if (source === 'kugou')
      session.fromPartition('miku-kugou-api',{cache:false}).preconnect({url:'https://gateway.kugou.com'});
  }
  if (onlineSource(current()) === 'kugou' && platform('kugou').status().signedIn) warmCatalog('kugou');
  handle('music:account', (_,source) => {
    const info=platform(source).accountInfo();
    if (info.signedIn) warmCatalog(source);
    return info;
  });
  handle('music:login', (_,source,method) => {
    warmCatalog(source);
    return platform(source).startLogin(method);
  });
  handle('music:poll', (_,serial,source) => platform(source).poll(serial));
  handle('music:cancel', (_,serial,source) => platform(source).cancel(serial));
  handle('music:logout', (_,source) => platform(source).logout());
  handle('music:library', (_,source) => platform(source).library());
  handle('music:refresh-all', async () => {
    const failures = await Promise.all([...clouds.values()].map(cloud => cloud.refreshSaved()));
    return failures.reduce((sum,count) => sum + count,0);
  });
  handle('music:add', async (_, id, selection, source='netease') => {
    const cloud = platform(source);
    adding.get(source)?.controller.abort();
    const job = { id, controller:new AbortController() };
    adding.set(source, job);
    try { return await cloud.add(selection,job.controller.signal); }
    catch (error) {
      if (job.controller.signal.aborted) return null;
      throw error;
    } finally {
      if (adding.get(source) === job) adding.delete(source);
    }
  });
  handle('music:cancel-add', (_, id, source='netease') => {
    const job = adding.get(source);
    if (job && job.id === id) job.controller.abort();
  });

  // The active element and its single lookahead each hold an opaque stream ticket.
  handle('music:cancel-prepare', (_, slot, id) => {
    const ticket = (slot === 0 || slot === 1) && streams[slot];
    if (!ticket || ticket.id !== id) return;
    streams[slot] = null;
    ticket.controller.abort();
  });
  handle('music:prepare', async (_, folder, file, slot, id) => {
    const source = onlineSource(folder), cloud = clouds.get(source);
    if (!cloud || folder !== current() || ![0,1].includes(slot) || typeof id !== 'string' || !id) return { error:'changed' };
    streams[slot]?.controller.abort();
    const ticket = streams[slot] = { id, token:randomUUID(), folder, source, file, controller:new AbortController() };
    try {
      // Connect in the same media partition while the authorization is in
      // flight. Only open sockets here, never request audio speculatively.
      if (source === 'kugou' && cloud.status().signedIn) {
        const profile = mediaProfile(source);
        for (const host of kugouAudioHosts) profile.preconnect({url:'https://'+host});
      }
      const result = await cloud.media(folder, file, 'audio', ticket.controller.signal);
      if (streams[slot] !== ticket || folder !== current()) return { error:'changed' };
      if (result.error) {
        report(source,'prepare',result.error);
        return result;
      }
      ticket.url = result.url;
      ticket.backup = result.backup;
      return { src:'/'+source+'/audio/' + ticket.token };
    } catch (error) {
      if (streams[slot] !== ticket || folder !== current()) return {error:'changed'};
      const reason = ['limited','denied','timeout'].includes(error.code) ? error.code :
        cloud.status().signedIn ? 'network' : 'expired';
      report(source,'prepare',reason,error.status);
      return {error:reason};
    }
  });

  // Chromium reports unsupported media for both a failed HTTP request and
  // invalid bytes. Only an actual successful transfer can imply a bad track.
  handle('music:problem', (_, src) => {
    const ticket = streams.find(s => s && src === '/'+s.source+'/audio/' + s.token);
    if (!ticket) return 'changed';
    if (ticket.source !== 'netease' && ticket.problem === 'network') return 'transfer';
    return ticket.problem || 'network';
  });

  async function serve(request, source, [kind, id]) {
    const missing = () => new Response(null, { status:404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') return missing();
    if (source !== onlineSource(current())) return missing();
    const cloud = platform(source);
    const ticket = kind === 'audio' && id && streams.find(s => s?.token === id && s.folder === current());
    try {
      let raw = ticket?.url;
      if (kind === 'cover' && id) raw = (await cloud.media(current(), id, 'cover')).url;
      if (!raw) return missing();
      if (source !== onlineSource(current())) return missing();
      const mediaSession = mediaProfile(source);
      let status;
      const fetchMedia = async (url, options) => {
        status = undefined;
        const result = await musicRequest(mediaSession,url,options);
        status = result.status;
        return result;
      };
      const response = ticket && source !== 'netease'
        ? await onlineStream(ticket, request, fetchMedia)
        : await streamMedia(raw, request, kind, fetchMedia,source);
      if (ticket) ticket.problem = response.ok || response.status === 404 ? 'unavailable' :
        response.status === 429 ? 'limited' : response.status === 415 ? 'invalid' :
        response.status === 403 ? 'denied' : response.status === 504 ? 'timeout' : 'network';
      if (ticket && !response.ok && !request.signal.aborted && !ticket.controller.signal.aborted)
        report(source,'stream',ticket.problem,status);
      return response;
    } catch {
      if (ticket && !request.signal.aborted && !ticket.controller.signal.aborted) {
        ticket.problem = 'network';
        report(source,'stream',ticket.problem);
      }
      return new Response(null, { status:502 });
    }
  }
  return { folder:() => playable || localFolder(), serve,
    recover:() => { if (!onlineSource(current())) local.recover(); },
    stop() {
      clearStreams();
      for (const job of adding.values()) job.controller.abort();
      local.stop();
      for (const cloud of clouds.values()) cloud.stop();
    } };
}
