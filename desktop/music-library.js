import { app, BrowserWindow, dialog, powerMonitor, safeStorage, session } from 'electron';
import { kugouAudioHosts, networkKind, onlineStream, streamMedia } from './music-stream.js';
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
  const streams = Array(4).fill(null);
  function clearStreams(matches = () => true) {
    for (const [i,ticket] of streams.entries()) if (ticket && matches(ticket)) {
      streams[i]=null;
      ticket.controller.abort();
    }
  }
  function forget(matches) {
    clearStreams(t=>matches(t.folder));
    const positions = {...prefs().musicPositions};
    for (const key of Object.keys(positions)) if (matches(key)) delete positions[key];
    savePrefs({musicPositions:positions});
  }
  function mediaProfile(source) {
    if (!media.has(source)) media.set(source,session.fromPartition('miku-'+source+'-media'));
    return media.get(source);
  }
  // Only log bounded categories, never upstream messages, URLs or identifiers.
  const reported = new Map();
  function report(source,stage,reason,status,elapsed) {
    if (reason === 'changed') return;
    const code = ['invalid','expired','limited','network','unavailable','trial','paid','vip','purchase','restricted','timeout','denied',
      'dns','proxy','tls','reset','offline','refused','transient','incomplete','storage','stale'].includes(reason) ? reason : 'unknown';
    const message = [source,stage,code,Number.isInteger(status) ? status : '-'].join(' ');
    const key = source + stage;
    const last = reported.get(key);
    if (last?.message === message && Date.now()-last.at < 30000) return;
    reported.set(key,{message,at:Date.now()});
    logFailure?.(message+(Number.isFinite(elapsed) ? ' '+Math.round(elapsed)+'ms' : ''));
  }
  const localFolder = () => prefs().musicFolder || bundled;
  const localAlbums = () => playlists(prefs(), bundled);
  function changed() { tags = undefined; notify(); }
  const local = musicDirectory(changed);
  const options = source => ({
    directory:app.getPath('userData'), safeStorage, changed,
    request:async(url,init) => {
      const start=performance.now();
      try { return await musicRequest(session.fromPartition('miku-'+source+'-api',{cache:false}),url,init); }
      catch (error) {
        if (!init?.signal?.aborted || init.signal.reason?.name==='TimeoutError')
          report(source,'api',networkKind(error),undefined,performance.now()-start);
        throw error;
      }
    },
    accountChanged(status, switched) {
      if (switched) {
        adding.get(source)?.controller.abort();
        lastHosts.delete(source);
        warmed.delete(source);
        try { forget(key=>key.startsWith(source+':')); } catch { console.warn('无法清除歌单播放位置。'); }
        const p = prefs();
        if (p.onlinePlaylist?.startsWith(source+':') || (!p.onlinePlaylist && p.track?.startsWith(source+'-song:'))) {
          try { savePrefs({ onlinePlaylist:'', track:'' }); }
          catch { console.warn('无法清除上一次的歌单选择。'); }
        }
        void media.get(source)?.clearCache().catch(() => {});
      }
      notify({...status,source,switched});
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
    return { ...listing, playlists:all(), position:prefs().musicPositions?.[folder] };
  });
  handle('music:remember', (_, folder, file, seconds) => {
    if (!Number.isFinite(seconds) || seconds<0 || !streams.some(t=>t && t.folder===folder && t.file===file)) return;
    const positions={...prefs().musicPositions,[folder]:{file,seconds:Math.floor(seconds)}};
    savePrefs({musicPositions:positions,...(folder===current() && {track:file})});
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
    // Existing tickets stay valid during a handoff and a short return to the last track.
    // Only the selected folder can mint new tickets.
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
        if (!rename) forget(key=>key===folder);
        if (reset && prefs().onlinePlaylist === folder) { select(bundled); changed(); }
        return;
      }
      if (rename) item.name = rename;
      else items.splice(items.indexOf(item), 1);
      const clearFolder = !rename && folder === localFolder();
      savePrefs({ playlists:items.slice(1), ...(clearFolder && { musicFolder:'' }) });
      if (!rename) forget(key=>key===folder);
      if (reset) local.select(bundled);
    }
    changed();
  });
  const warmed=new Map(), lastHosts=new Map(), timers=new Set();
  function warm(source,reason) {
    const cloud=platform(source);
    if (reason!=='login' && !cloud.status().signedIn) return;
    const last=warmed.get(source);
    if (last && Date.now()-last.at<15000) return last.hosts;
    if (source==='netease') {
      // The authorization itself opens the SDK connection. Sending an
      // additional probe at that point would compete for a second socket.
      if (reason!=='prepare') void cloud.warmup?.(reason==='resume');
    } else {
      const profile=session.fromPartition('miku-'+source+'-api',{cache:false});
      for (const host of source==='qq'?['u.y.qq.com','c.y.qq.com']:['gateway.kugou.com'])
        profile.preconnect({url:'https://'+host});
    }
    const hosts=new Set(source==='kugou'?kugouAudioHosts:source==='qq'?['aqqmusic.tc.qq.com']:[]);
    if (lastHosts.has(source)) hosts.add(lastHosts.get(source));
    for (const host of hosts) mediaProfile(source).preconnect({url:'https://'+host});
    warmed.set(source,{at:Date.now(),hosts});
    return hosts;
  }
  function warmServices(recovered=false) {
    if (recovered) warmed.clear();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    const first=onlineSource(current());
    const reason=recovered?'resume':'startup';
    let offset=0;
    for (const source of clouds.keys()) {
      if (source===first) {warm(source,reason);continue;}
      const timer=setTimeout(()=>{timers.delete(timer);warm(source,reason);},++offset*1200);
      timers.add(timer);
    }
  }
  function resume() { warmServices(true); }
  powerMonitor.on('resume',resume);
  handle('music:warm',(_,recovered)=>warmServices(recovered===true));
  if (onlineSource(current())) warm(onlineSource(current()));
  handle('music:account', (_,source) => {
    const info=platform(source).accountInfo();
    if (info.signedIn) warm(source);
    return info;
  });
  handle('music:login', (_,source,method) => {
    warm(source,'login');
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
  handle('music:add', async (_event, id, selection, source='netease') => {
    const cloud = platform(source);
    adding.get(source)?.controller.abort();
    const job = { id, controller:new AbortController() };
    adding.set(source, job);
    const results=[];
    const progress=(album,state,loaded,total)=>{
      if (adding.get(source)!==job || job.controller.signal.aborted) return;
      if (state!=='loading' && state!=='saved' && state!=='partial') report(source,'import',state);
      const entry={id,source,album,state,loaded,total};
      if (state!=='loading') results.push(entry);
      if (!_event.sender.isDestroyed()) _event.sender.send('music:import-progress',entry);
    };
    try {
      const count=await cloud.add(selection,job.controller.signal,progress);
      return {count,results};
    }
    catch (error) {
      if (job.controller.signal.aborted) return null;
      if (Array.isArray(selection) && results.length) return {results,count:results.filter(r=>r.state==='saved' || r.state==='partial').length};
      throw error;
    } finally {
      if (adding.get(source) === job) adding.delete(source);
    }
  });
  handle('music:cancel-add', (_, id, source='netease') => {
    const job = adding.get(source);
    if (job && job.id === id) job.controller.abort();
  });

  // Active, two lookaheads and a recent player each own one revocable ticket.
  handle('music:cancel-prepare', (_, slot, id) => {
    const ticket = Number.isInteger(slot) && streams[slot];
    if (!ticket || ticket.id !== id) return;
    streams[slot] = null;
    ticket.controller.abort();
  });
  handle('music:prepare', async (_, folder, file, slot, id, preload) => {
    const source = onlineSource(folder), cloud = clouds.get(source);
    if (folder !== current() || !Number.isInteger(slot) || slot<0 || slot>=streams.length ||
        typeof id !== 'string' || !id || (!cloud && (folder!==playable || !activeFiles.includes(file)))) return { error:'changed' };
    streams[slot]?.controller.abort();
    const ticket = streams[slot] = { id, token:randomUUID(), folder, source, file, controller:new AbortController() };
    if (!cloud) return {src:'/music/'+ticket.token+'/'+encodeURIComponent(file)};
    const start=performance.now();
    try {
      // Connect in the same media partition while the authorization is in
      // flight. Only open sockets here, never request audio speculatively.
      ticket.preconnected=warm(source,'prepare');
      const result = await cloud.media(folder, file, 'audio', ticket.controller.signal);
      if (streams[slot] !== ticket || folder !== current()) return { error:'changed' };
      if (result.error) {
        report(source,preload?'preload':'prepare',result.error,undefined,performance.now()-start);
        return result;
      }
      ticket.metrics={authorizationMs:Math.round(performance.now()-start),preload:!!preload};
      ticket.url = result.url;
      ticket.backup = result.backup;
      return { src:'/'+source+'/audio/' + ticket.token };
    } catch (error) {
      if (streams[slot] !== ticket || folder !== current()) return {error:'changed'};
      const reason = ['limited','denied','timeout'].includes(error.code) ? error.code :
        cloud.status().signedIn ? 'network' : 'expired';
      if (reason==='network' || reason==='timeout') warmed.delete(source);
      report(source,preload?'preload':'prepare',error.kind || reason,error.status,performance.now()-start);
      return {error:reason};
    }
  });

  // Chromium reports unsupported media for both a failed HTTP request and
  // invalid bytes. Only an actual successful transfer can imply a bad track.
  handle('music:timing', (_,src) => streams.find(t=>t && src==='/'+t.source+'/audio/'+t.token)?.metrics);
  handle('music:problem', (_, src) => {
    const ticket = streams.find(s => s && src === '/'+s.source+'/audio/' + s.token);
    if (!ticket) return 'changed';
    if (ticket.backup && ticket.problem === 'network') return 'transfer';
    return ticket.problem || 'network';
  });

  async function serve(request, source, [kind, id]) {
    const missing = () => new Response(null, { status:404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') return missing();
    const cloud = platform(source);
    const ticket = kind === 'audio' && id && streams.find(s => s?.token === id && s.source === source && cloud.find(s.folder));
    const start=performance.now();
    try {
      let raw = ticket?.url;
      if (kind === 'cover' && id && source===onlineSource(current())) raw = (await cloud.media(current(), id, 'cover')).url;
      if (!raw) return missing();
      if (!ticket && source !== onlineSource(current())) return missing();
      const mediaSession = mediaProfile(source);
      let status, host, headersAt;
      const fetchMedia = async (url, options) => {
        status = undefined;
        const result = await musicRequest(mediaSession,url,options).catch(error=>{
          if (ticket && !request.signal.aborted && !ticket.controller.signal.aborted)
            report(source,'connect',options.signal.aborted?'timeout':networkKind(error),undefined,performance.now()-start);
          throw error;
        });
        status = result.status;
        headersAt=performance.now();
        host=new URL(url).hostname;
        return result;
      };
      const first=ticket?.url;
      const response = ticket
        ? await onlineStream(ticket, request, fetchMedia)
        : await streamMedia(raw, request, kind, fetchMedia,source);
      if (!ticket || request.signal.aborted || ticket.controller.signal.aborted) return response;
      if (response.status===429) cloud.limit();
      if (response.ok && request.method==='GET' && host) {
        lastHosts.set(source,host);
        if (ticket.metrics.headersMs==null) Object.assign(ticket.metrics,{
          headersMs:Math.round(headersAt-start),firstByteMs:Math.round(performance.now()-start),
          alternate:first!==ticket.url,preconnectRequested:ticket.preconnected?.has(host) ?? false,
        });
      }
      ticket.problem = response.ok || response.status === 404 ? 'unavailable' :
        response.status === 429 ? 'limited' : response.status === 415 ? 'invalid' :
        response.status === 410 ? 'stale' : response.status === 403 ? 'denied' : response.status === 504 ? 'timeout' : 'network';
      if (!response.ok)
        report(source,'stream',ticket.problem,status,performance.now()-start);
      return response;
    } catch {
      if (ticket && !request.signal.aborted && !ticket.controller.signal.aborted) {
        ticket.problem = 'network';
        report(source,'stream',ticket.problem,undefined,performance.now()-start);
      }
      return new Response(null, { status:502 });
    }
  }
  return { folder:(token,file) => streams.find(t=>t && !t.source && t.token===token && t.file===file)?.folder, serve,
    recover:() => { if (!onlineSource(current())) local.recover(); },
    stop() {
      powerMonitor.off('resume',resume);
      for (const timer of timers) clearTimeout(timer);
      clearStreams();
      for (const job of adding.values()) job.controller.abort();
      local.stop();
      for (const cloud of clouds.values()) cloud.stop();
    } };
}
