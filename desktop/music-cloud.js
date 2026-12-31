import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { openMusicCache, saveFile, validAccount, validPlaylist } from './music-cache.js';

// Import and refresh share two detail requests. Catalog, authorization and
// playback use their own paths and never wait behind a long playlist.
const waiting = [];
let active = 0;
export async function readMusicPage(read,check,signal) {
  if (active < 2) active++;
  else await new Promise(resolve=>waiting.push(resolve));
  try {
    check();
    try { return await read(); }
    catch (error) {
      if (error.code !== 'transient') throw error;
      await wait(350,undefined,{signal});
      check();
      return await read();
    }
  } finally {
    if (waiting.length) waiting.shift()();
    else active--;
  }
}

// Read the first page alone unless the exact IDs are known. Consume pairs
// in order. If a page shrinks, discard the speculative offset and continue
// serially from the actual end, without ever publishing a gap.
export async function readPlaylistPages(size, read, append, progress, total) {
  let loaded=0, parallel=true;
  while (total==null || loaded<total) {
    const offsets=[loaded];
    if (parallel && loaded+size<total) offsets.push(loaded+size);
    const pages=offsets.map(offset=>read(offset,size));
    // Observe both rejections immediately, even if the later page arrives first.
    const settled=Promise.allSettled(pages);
    try {
      for (const [i,page] of pages.entries()) {
        const data=await page;
        if (offsets[i]!==loaded) continue;
        const before=loaded;
        ({loaded,total}=append(data,loaded));
        if (loaded-before!==size) parallel=false;
        progress?.(loaded,total);
      }
    } finally { await settled; }
  }
}

// A refresh must always deliver a complete snapshot. Only initial imports
// may keep verified rows after a truncated page or an interrupted request.
export function partialImport(allowed, error, loaded, expected) {
  if (!allowed || !loaded || error.name!=='Error' ||
      (error.code && !['transient','timeout','limited'].includes(error.code))) throw error;
  return {partial:true,
    expected:Number.isSafeInteger(expected) && expected>loaded ? expected : undefined,
    limited:error.code==='limited'};
}

// Only this layer owns the local account, metadata commits and import lifetime.
// Each source handles its own login flow, identifiers and access decisions.
export async function cloudLibrary({directory, safeStorage, changed, accountChanged = () => {}, now = Date.now}, provider) {
  const {source, title} = provider;
  const expired = title + '登录已过期，请重新扫码。';
  const authPath = join(directory, source + '-session.bin');
  const prefix = source + ':';
  let account, cache, challenge, profileOwner, loginSerial = 0, limitedUntil = 0;
  const refreshing = new Map(), refreshFailures = new Map();
  try {
    const saved = JSON.parse((await safeStorage.decryptStringAsync(await readFile(authPath))).result);
    if (validAccount(source, saved?.uid)) {
      cache = await openMusicCache(directory, saved.uid, source);
      account = saved;
    }
  } catch { /* first use or unavailable OS key */ }

  // Serialize file commits only. Do not queue network calls behind other requests.
  let writing = Promise.resolve();
  function commit(write) {
    const result = writing.then(write);
    writing = result.catch(() => {});
    return result;
  }
  function publish(switched) {
    refreshing.clear();
    refreshFailures.clear();
    limitedUntil = 0;
    profileOwner = undefined;
    accountChanged(accountInfo(), switched);
    changed();
  }
  async function setAccount(next, valid) {
    const bytes = await safeStorage.encryptStringAsync(JSON.stringify(next));
    return commit(async () => {
      if (!valid()) return false;
      const switched = account?.uid !== next.uid;
      const library = switched ? await openMusicCache(directory, next.uid, source) : cache;
      if (!valid()) return false;
      try {
        await saveFile(authPath, bytes, () => { if (!valid()) throw Error(expired); });
      } catch (error) {
        if (!valid()) return false;
        throw error;
      }
      account = next;
      cache = library;
      publish(switched);
      return true;
    });
  }
  function status() {
    return { name:account?.name ?? '', signedIn:!!account?.cookie, expired:!!account && !account.cookie };
  }
  // QR approval may precede the display name. Enrich the saved session in
  // place: replacing the account would invalidate pending streams and imports.
  function accountInfo() {
    const owner = account;
    if (owner?.cookie && provider.profileName && profileOwner !== owner) {
      profileOwner = owner;
      void provider.profileName(owner).then(name => {
        if (account !== owner) return;
        if (!name) { profileOwner = undefined; return; }
        if (name === owner.name) return;
        return commit(async () => {
          if (account !== owner) return;
          const bytes = await safeStorage.encryptStringAsync(JSON.stringify({...owner,name}));
          await saveFile(authPath,bytes);
          owner.name = name;
          accountChanged(status(),false);
        });
      }).catch(() => {
        // A failed profile lookup shouldn't invalidate a working login.
        if (profileOwner === owner) profileOwner = undefined;
      });
    }
    return status();
  }
  function cancel(serial) {
    if (!challenge || challenge.serial !== serial) return;
    challenge.controller.abort();
    challenge = undefined;
  }
  async function startLogin(options) {
    cancel(challenge?.serial);
    const active = challenge = {serial:++loginSerial, controller:new AbortController()};
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw Error('系统安全存储不可用，暂时无法登录。');
      if (active !== challenge) throw Error('登录已取消。');
      active.login = await provider.begin(active.controller.signal, options);
      if (active !== challenge) throw Error('登录已取消。');
      return { serial:active.serial, image:active.login.image };
    } catch (error) {
      if (active.controller.signal.aborted) return {serial:active.serial};
      cancel(active.serial);
      throw error;
    }
  }
  async function poll(serial) {
    const active = challenge;
    if (!active?.login || serial !== active.serial) return 'expired';
    let result;
    try { result = await active.login.poll(); }
    catch (error) {
      if (active.controller.signal.aborted) return 'cancelled';
      throw error;
    }
    if (active !== challenge) return 'expired';
    if (typeof result === 'string') {
      if (result === 'expired' || result === 'refused') cancel(serial);
      return result;
    }
    if (!validAccount(source,result?.uid) || !result.cookie) throw Error('暂时无法确认音乐账号，请重试。');
    if (!await setAccount(result, () => active === challenge)) return 'expired';
    cancel(serial);
    return 'ok';
  }
  function stop() {
    cancel(challenge?.serial);
    provider.stop?.();
  }
  async function logout() {
    stop();
    await commit(async () => {
      await rm(authPath, { force:true });
      const previous = cache;
      account = cache = undefined;
      publish(true);
      await previous?.clear();
    });
  }
  async function request(owner, action, signal) {
    const check = () => {
      signal?.throwIfAborted();
      if (!owner?.cookie || owner !== account) throw Error(expired);
    };
    check();
    try {
      const result = await action(check);
      check();
      return result;
    } catch (error) {
      check();
      if (error.code === 'expired') {
        await setAccount({uid:owner.uid,name:owner.name}, () => account === owner && !signal?.aborted);
        signal?.throwIfAborted();
        throw Error(expired);
      }
      if (error.code === 'limited') limit();
      throw error;
    }
  }
  function limit() { limitedUntil = now()+60000; }
  /** @returns {Promise<Array<{id:string, name:string, count:number, owned:boolean}>>} */
  async function library() {
    const owner = account;
    const items = await request(owner, check => provider.library(owner, check));
    // The picker can return immediately. Keep updating the saved tracks even
    // if it closes, and never publish a new count without the corresponding rows.
    if (owner === account) void refreshSaved(items);
    return items;
  }
  const find = key => typeof key === 'string' && key.startsWith(prefix) && cache?.find(key.slice(prefix.length));
  const summaries = () => (cache?.albums() ?? []).map(a => ({
    source, folder:prefix + a.id, name:a.alias || a.name, count:a.count, partial:a.partial, expected:a.expected,
    refreshState:refreshing.has(prefix + a.id) ? 'loading' : refreshFailures.has(prefix + a.id) ? 'failed' : undefined,
  }));
  async function add(selection, signal, progress) {
    const owner = account;
    return request(owner, async check => {
      const ids = typeof selection === 'string' ? [await provider.playlistId(selection, signal)] : selection;
      if (!Array.isArray(ids) || !ids.length || ids.some(id => !validPlaylist(source,id))) throw Error('请检查歌单编号。');
      const queue = [...new Set(ids)];
      let index=0, added=0, failure, stopped;
      async function consume() {
        while (index < queue.length && !stopped) {
          const id=queue[index++];
          check();
          if (cache.find(id)) { progress?.(id,'saved'); continue; }
          progress?.(id,'loading');
          try {
            if (now()<limitedUntil) throw Object.assign(Error(),{code:'limited'});
            const album=await provider.album(owner,id,check,signal,(loaded,total)=>{
              check();
              progress?.(id,'loading',loaded,total);
            },true);
            check();
            if (!album.tracks.length) throw Object.assign(Error('没有读到曲目，请稍后重试。'),{code:'empty'});
            if (album.limited) limit();
            await commit(async()=>{
              check();
              const n=await cache.add([album],check);
              added+=n;
              if (n) changed();
            });
            if (album.partial) progress?.(id,'partial',album.tracks.length,album.expected);
            else progress?.(id,'saved');
          } catch (error) {
            check();
            const reason = ['expired','limited','transient','timeout','denied','empty'].includes(error.code)
              ? error.code : error.code ? 'storage' : 'incomplete';
            progress?.(id,reason);
            failure ??= error;
            if (reason==='expired' || reason==='limited') stopped=error;
          }
        }
      }
      await Promise.resolve();
      await Promise.all([consume(),consume()]);
      if (stopped) {
        for (;index<queue.length;index++) progress?.(queue[index],stopped.code);
        throw stopped;
      }
      if (failure && (!progress || typeof selection==='string')) throw failure;
      return added;
    }, signal);
  }
  function refresh(key) {
    const old = find(key);
    if (!old) throw Error('歌单已移除。');
    if (!refreshing.has(key)) {
      const owner = account;
      const job = request(owner, check => {
        if (now() < limitedUntil) throw Error(title + '暂时限制了请求，请稍后重试。');
        return provider.album(owner, old.id, check);
      }).then(next => commit(async () => {
        if (owner !== account || !find(key) || refreshing.get(key) !== job) return;
        if (next.partial) throw Error('未能完整读取歌单。');
        await cache.refresh(next);
        refreshFailures.delete(key);
      })).catch(error => {
        if (refreshing.get(key) === job) refreshFailures.set(key,now());
        throw error;
      }).finally(() => {
        if (refreshing.get(key) !== job) return;
        refreshing.delete(key);
        changed();
      });
      refreshing.set(key, job);
      changed();
    }
    return refreshing.get(key);
  }
  // Explicit refresh includes shared links and same-size replacements. When
  // browsing the catalog, only fetch details for entries that visibly changed.
  async function refreshSaved(items) {
    const owner = account;
    const catalog = items && new Map(items.map(item => [item.id,item]));
    let failed = 0, skipped = false;
    for (const entry of cache?.albums() ?? []) {
      const key = prefix + entry.id;
      if (account !== owner || !owner?.cookie) { failed++; continue; }
      if (!find(key)) continue;
      if (catalog) {
        const item = catalog.get(entry.id);
        if (entry.partial || !item || (!refreshFailures.has(key) && item.count === entry.count && item.name === entry.name)) continue;
      }
      if (now() < limitedUntil && !refreshing.has(key)) {
        refreshFailures.set(key,now());
        skipped = true;
        failed++;
        continue;
      }
      try { await refresh(key); }
      catch { failed++; }
    }
    if (skipped && account === owner) changed();
    return failed;
  }
  function edit(key, alias) {
    const library = cache, entry = find(key);
    return commit(async () => {
      if (!entry || library !== cache) throw Error('歌单已变化，请重试。');
      await library.edit(entry.id, alias);
      if (!alias) {
        refreshing.delete(key);
        refreshFailures.delete(key);
      }
      changed();
    });
  }
  async function listing(key) {
    const album = find(key), library = cache;
    if (!album) return;
    const rows = await library.tracks(album.id);
    if (cache !== library || !find(key)) return;
    // A failure notification also reloads the current list. Don't turn that
    // notification into an immediate retry loop. Manual retries stay available.
    const failure = refreshFailures.get(key);
    if (!album.partial && account?.cookie && now() >= limitedUntil && (failure == null || now() - failure >= 60000) &&
        (!rows || !album.updated || now() - album.updated > 1800000))
      void refresh(key).catch(() => {});
    return { folder:key, updated:album.updated, tracks:rows?.map(({ file, title, artist, blocked, cover }) =>
      ({ file, title, artist, blocked, cover:!!cover })), expired:!account?.cookie, unavailable:!rows, source };
  }
  async function media(key, file, kind, signal) {
    const entry = find(key), owner = account;
    const track = entry && (await cache.tracks(entry.id))?.find(t => t.file === file);
    if (owner !== account || !find(key)) return { error:'changed' };
    if (!track || track.blocked) return { error:'unavailable' };
    if (kind === 'cover') return { url:track.cover };
    if (!account?.cookie) return { error:'expired' };
    if (now() < limitedUntil) return { error:'limited' };
    return request(owner, check => provider.audio(owner, track, check, signal), signal);
  }
  return { status, accountInfo, startLogin, poll, cancel, logout, library, add, summaries, listing, refresh, refreshSaved, edit, find, media, stop, limit, warmup:provider.warmup };
}
