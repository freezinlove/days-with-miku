import { readFile, rm } from 'node:fs/promises';
import { openMusicCache, saveFile, validId } from './music-cache.js';
import { join } from 'node:path';
import { neteaseApi } from './netease-api.js';

const networkError = '暂时连不上网易云音乐，请稍后重试。';
const restricted = '网易云音乐暂时限制了请求，请稍后重试。';
const expired = '网易云音乐登录已过期，请重新扫码。';
const playlistError = '无法完整读取歌单，请确认有权访问后重试。';
const label = value => String(value ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 200);
const albumKey = id => 'netease:' + id;
const songKey = id => 'netease-song:' + id;
// Only follow NetEase share pages. A pasted link must never become a generic URL fetch.
export async function playlistId(text, request = fetch, signal) {
  if (validId(text)) return text;
  const raw = String(text).match(/https?:\/\/[^\s，。“”<>]+/i)?.[0];
  if (raw) {
    let url = URL.parse(raw);
    for (let n = 0; n < 5 && url; n++) {
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
          !['music.163.com','y.music.163.com','163cn.tv','163cn.link'].includes(url.hostname)) break;
      url.protocol = 'https:';
      if (url.hostname.endsWith('.163.com')) {
        const page = url.hash.startsWith('#/') ? new URL(url.hash.slice(1), url.origin) : url;
        const path = /^\/(?:m\/)?playlist(?:\/(\d+))?\/?$/.exec(page.pathname);
        const id = path?.[1] ?? page.searchParams.get('id');
        if (path && validId(id)) return id;
      }
      const response = await request(url, { redirect:'manual', credentials:'omit', signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000) });
      await response.body?.cancel();
      const location = response.headers.get('location');
      if (!location) break;
      url = URL.parse(location, url);
    }
  }
  throw Error('请粘贴网易云音乐的歌单链接或歌单 ID。');
}

function trackInfo(song) {
  const artist = (song.ar ?? song.artists ?? []).map(a => a.name).join(' / ');
  return { file: songKey(song.id), title: label(song.name), artist: label(artist),
    cover: song.al?.picUrl || song.album?.picUrl || '' };
}

// The detail response often contains only the first page of tracks. Keep the
// original order, including unavailable songs, even if the detail batch is sparse.
export async function readAlbum(id, call) {
  if (!validId(id)) throw Error(playlistError);
  const { playlist } = await call('playlist_detail', { id });
  const ids = (playlist?.trackIds ?? playlist?.tracks ?? []).map(t => String(t.id));
  if (String(playlist?.id) !== id || ids.some(id => !validId(id)) ||
      ids.length < playlist.trackCount || (!ids.length && playlist.trackCount !== 0)) throw Error(playlistError);
  const songs = new Map((playlist.tracks ?? []).map(t => [String(t.id), trackInfo(t)]));
  const missing = ids.filter(id => !songs.has(id));
  for (let i = 0; i < missing.length; i += 500) {
    const { songs: batch } = await call('song_detail', { ids: missing.slice(i, i + 500).join(',') });
    if (!Array.isArray(batch)) throw Error(playlistError);
    for (const song of batch) songs.set(String(song.id), trackInfo(song));
  }
  const tracks = ids.map(id => songs.get(id) ?? { file:songKey(id), title:'歌曲暂不可用', artist:'', blocked:true });
  return { id, name:label(playlist.name), tracks, updated:Date.now() };
}

export async function neteaseLibrary({ directory, safeStorage, changed, accountChanged = (_status, _switched) => {},
  api = neteaseApi(), now = Date.now }) {
  const authPath = join(directory, 'netease-session.bin');
  let account, cache, challenge, loginSerial = 0, limitedUntil = 0;
  const refreshing = new Map();
  try {
    const saved = JSON.parse((await safeStorage.decryptStringAsync(await readFile(authPath))).result);
    if (validId(saved?.uid)) {
      cache = await openMusicCache(directory, saved.uid);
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
    limitedUntil = 0;
    accountChanged(status(), switched);
    changed();
  }
  async function setAccount(next, valid) {
    const bytes = await safeStorage.encryptStringAsync(JSON.stringify(next));
    return commit(async () => {
      if (!valid()) return false;
      const switched = account?.uid !== next.uid;
      const library = switched ? await openMusicCache(directory,next.uid) : cache;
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
  async function startLogin() {
    const serial = ++loginSerial;
    challenge = undefined;
    if (!await safeStorage.isAsyncEncryptionAvailable()) throw Error('系统安全存储不可用，暂时无法登录。');
    const { body } = await api.call('login_qr_key');
    const key = body?.data?.unikey;
    if (!key) throw Error(networkError);
    const qr = await api.call('login_qr_create', { key, qrimg:true });
    if (serial !== loginSerial || !qr.body?.data?.qrimg) throw Error('二维码已失效，请刷新。');
    challenge = { key, serial };
    return { image:qr.body.data.qrimg, serial };
  }
  function cancel(serial) {
    if (serial === challenge?.serial) challenge = undefined;
  }
  async function poll(serial) {
    const active = challenge;
    if (!active || active.serial !== serial) return 'expired';
    if (!active.cookie) {
      const { body, cookie } = await api.call('login_qr_check', { key:active.key });
      if (challenge !== active || body.code === 800) { cancel(serial); return 'expired'; }
      if (body.code === 801) return 'waiting';
      if (body.code === 802) return 'confirm';
      if (body.code !== 803) throw Error(networkError);
      // Never send a Set-Cookie header, profile or raw SDK result to the page.
      const pairs = (cookie ?? []).map(line => line.split(';')[0]).filter(s => /^(MUSIC_U|__csrf|MUSIC_R_T)=/.test(s));
      if (!pairs.some(s => s.startsWith('MUSIC_U='))) throw Error('未收到登录凭据，请重新扫码。');
      active.cookie = pairs.join('; ');
      // Publish authorization now. The next poll finishes the sign-in without
      // querying the QR endpoint again or exposing the credential to the page.
      return 'authorized';
    }
    const { body } = await api.call('login_status', { cookie:active.cookie });
    if (active !== challenge) return 'expired';
    const profile = body.data?.profile;
    const uid = String(profile?.userId ?? body.data?.account?.id ?? '');
    if (!validId(uid)) throw Error('暂时无法确认网易云账号，请重试。');
    if (!await setAccount({ uid, cookie:active.cookie, name:label(profile?.nickname) || '网易云用户' },
      () => challenge === active)) return 'expired';
    if (challenge === active) challenge = undefined;
    return 'ok';
  }
  async function logout() {
    ++loginSerial;
    challenge = undefined;
    api.stop();
    await commit(async () => {
      await rm(authPath, { force:true });
      const previous = cache;
      account = cache = undefined;
      publish(true);
      await previous?.clear();
    });
  }
  function session(signal) {
    const owner = account;
    if (!owner?.cookie) throw Error(expired);
    return async (method, args) => {
      signal?.throwIfAborted();
      if (account !== owner) throw Error(expired);
      const { body } = await api.call(method, { ...args, cookie:owner.cookie });
      signal?.throwIfAborted();
      if (account !== owner) throw Error(expired);
      if ([301, 302, 401].includes(body.code)) {
        await setAccount({ uid:owner.uid, name:owner.name }, () => account === owner);
        throw Error(expired);
      }
      if ([-460, -462, 429].includes(body.code)) throw Object.assign(Error(restricted), { code:'limited' });
      if ([502,503,504].includes(body.code)) throw Object.assign(Error(networkError), { code:'transient' });
      if (body.code !== 200) throw Error(body.code === 403 || body.code === 404 ? playlistError : networkError);
      return body;
    };
  }
  async function library() {
    const call = session(), seen = new Set(), list = [];
    for (let offset = 0;;) {
      const { playlist, more } = await call('user_playlist', { uid:account.uid, offset, limit:100 });
      if (!Array.isArray(playlist)) throw Error(playlistError);
      const before = list.length;
      for (const p of playlist) {
        const id = String(p.id);
        if (!validId(id) || seen.has(id)) continue;
        seen.add(id);
        list.push({ id, name:label(p.name), count:p.trackCount, owned:String(p.userId) === account.uid });
      }
      if (!more) return list;
      if (before === list.length) throw Error(playlistError);
      offset += playlist.length;
    }
  }
  const find = key => typeof key === 'string' && key.startsWith('netease:') && cache?.find(key.slice(8));
  const summaries = () => (cache?.albums() ?? []).map(a => ({
    source:'netease', folder:albumKey(a.id), name:a.alias || a.name, count:a.count,
  }));
  async function add(selection, signal) {
    const owner = account, call = session(signal);
    const ids = typeof selection === 'string' ? [await playlistId(selection,fetch,signal)] : selection;
    if (!Array.isArray(ids) || !ids.length || ids.some(id => !validId(id))) throw Error(playlistError);
    const check = () => {
      signal?.throwIfAborted();
      if (owner !== account) throw Error(expired);
    };
    const incoming = [];
    for (const id of new Set(ids)) {
      check();
      if (!cache.find(id)) incoming.push(await readAlbum(id, call));
    }
    return commit(async () => {
      check();
      const added = await cache.add(incoming,check);
      if (added) changed();
      return added;
    });
  }
  function refresh(key) {
    const old = find(key);
    if (!old) throw Error('歌单已移除。');
    if (!refreshing.has(key)) {
      const owner = account;
      const job = readAlbum(old.id, session()).then(next => commit(async () => {
        if (owner !== account || !find(key) || refreshing.get(key) !== job) return;
        await cache.refresh(next);
        changed();
      })).finally(() => { if (refreshing.get(key) === job) refreshing.delete(key); });
      refreshing.set(key, job);
    }
    return refreshing.get(key);
  }
  function edit(key, alias) {
    const library = cache, entry = find(key);
    return commit(async () => {
      if (!entry || library !== cache) throw Error('歌单已变化，请重试。');
      await library.edit(entry.id, alias);
      if (!alias) refreshing.delete(key);
      changed();
    });
  }
  async function listing(key) {
    const album = find(key), library = cache;
    if (!album) return;
    const rows = await library.tracks(album.id);
    if (cache !== library || !find(key)) return;
    if (account?.cookie && (!rows || !album.updated || Date.now() - album.updated > 1800000))
      void refresh(key).catch(() => {});
    return { folder:key, updated:album.updated, tracks:rows?.map(({ cover, ...t }) =>
      ({ ...t, cover:!!cover })), expired:!account?.cookie, unavailable:!rows, source:'netease' };
  }
  async function media(key, file, kind) {
    const entry = find(key), owner = account;
    const track = entry && (await cache.tracks(entry.id))?.find(t => t.file === file);
    if (owner !== account || !find(key)) return { error:'changed' };
    if (!track || track.blocked) return { error:'unavailable' };
    if (kind === 'cover') return { url:track.cover };
    if (!account?.cookie) return { error:'expired' };
    const id = file.slice('netease-song:'.length);
    if (!validId(id)) return { error:'unavailable' };
    // Use the same web session as login_status and user_playlist. Never try
    // alternative accounts, channels or qualities when the platform declines.
    if (now() < limitedUntil) return { error:'limited' };
    const { data } = await session()('song_url_v1', { id, level:'standard', crypto:'weapi' }).catch(error => {
      if (error.code === 'limited' && account === owner) limitedUntil = now() + 60000;
      throw error;
    });
    const item = data?.[0];
    if (item?.freeTrialInfo) return { error:'trial' };
    if (!item?.url || String(item.id) !== id || item.code !== 200) return { error:'unavailable' };
    return { url:item.url };
  }
  return { status, startLogin, poll, cancel, logout, library, add, summaries, listing, refresh, edit, find, media,
    stop:api.stop };
}
