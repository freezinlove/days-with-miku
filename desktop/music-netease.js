import { validId } from './music-cache.js';
import { cloudLibrary, readMusicPage, readPlaylistPages, partialImport } from './music-cloud.js';
import { neteaseApi } from './netease-api.js';
import { playbackRefusal } from './music-stream.js';

const networkError = '暂时连不上网易云音乐，请稍后重试。';
const restricted = '网易云音乐暂时限制了请求，请稍后重试。';
const expired = '网易云音乐登录已过期，请重新扫码。';
const playlistError = '无法完整读取歌单，请确认有权访问后重试。';
const label = value => String(value ?? '').replace(/[\r\n\t]/g, ' ').slice(0, 200);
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
  const singers=song.ar ?? song.artists;
  const artist=Array.isArray(singers) ? singers.map(a=>a?.name).filter(Boolean).join(' / ') : '';
  const cover=song.al?.picUrl || song.album?.picUrl;
  return { file: songKey(song.id), title: label(song.name), artist: label(artist),
    cover:typeof cover==='string' ? cover : '' };
}

// The detail response often contains only the first page of tracks. Keep the
// original order, including unavailable songs, even if the detail batch is sparse.
export async function readAlbum(id, call, progress, allowPartial=false) {
  if (!validId(id)) throw Error(playlistError);
  const {playlist} = await call('playlist_detail',{id});
  if (String(playlist?.id)!==id) throw Error(playlistError);
  const name=label(playlist.name) || '未命名歌单';
  const rows=Array.isArray(playlist.tracks) ? playlist.tracks : [];
  const order=playlist.trackIds ?? rows;
  const keys=items=>items.map(t=>String(t?.id)).filter(validId);
  const ids=Array.isArray(order) ? keys(order) : [];
  const expected=Math.max(Array.isArray(order) ? order.length : 0,rows.length,Number(playlist.trackCount)||0);
  const truncated=!Array.isArray(order) || ids.length!==expected || (!ids.length && playlist.trackCount!==0);
  if (truncated && !allowPartial) throw Error(playlistError);
  if (!ids.length && rows.length) ids.push(...keys(rows));
  const songs=new Map();
  function collect(batch) {
    if (!Array.isArray(batch)) throw Error(playlistError);
    for (const song of batch) if (validId(String(song?.id))) songs.set(String(song.id),trackInfo(song));
  }
  collect(rows);
  const missing=ids.filter(id=>!songs.has(id));
  const present=ids.length-missing.length;
  progress?.(present,expected);
  const size=500;
  // Batches have explicit IDs. Keep completed batches even when a sibling
  // fails, but only publish songs in the order supplied by this playlist.
  const read=async offset=>{
    const batch=missing.slice(offset,offset+size);
    const result=await call('song_detail',{ids:batch.join(',')});
    collect(result.songs);
    return batch.length;
  };
  try {
    await readPlaylistPages(size,read,(n,offset)=>({loaded:offset+n,total:missing.length}),
      loaded=>progress?.(present+loaded,expected),missing.length);
    if (truncated) throw Error(playlistError);
  } catch (error) {
    const tracks=ids.map(id=>songs.get(id)).filter(Boolean);
    return {id,name,tracks,updated:Date.now(),...partialImport(allowPartial,error,tracks.length,expected)};
  }
  const tracks=ids.map(id=>songs.get(id) ?? {file:songKey(id),title:'歌曲暂不可用',artist:'',blocked:true});
  return {id,name,tracks,updated:Date.now()};
}

export async function neteaseLibrary(options) {
  const api = options.api ?? neteaseApi();
  async function begin() {
    const { body } = await api.call('login_qr_key');
    const key = body?.data?.unikey;
    if (!key) throw Error(networkError);
    const qr = await api.call('login_qr_create', { key, qrimg:true });
    if (!qr.body?.data?.qrimg) throw Error('二维码已失效，请刷新。');
    let cookie;
    return { image:qr.body.data.qrimg, async poll() {
      if (cookie) {
        const { body } = await api.call('login_status', { cookie });
        const profile = body.data?.profile;
        const uid = String(profile?.userId ?? body.data?.account?.id ?? '');
        if (!validId(uid)) throw Error('暂时无法确认网易云账号，请重试。');
        return { uid, cookie, name:label(profile?.nickname) || '网易云用户' };
      }
      const result = await api.call('login_qr_check', { key });
      const {body} = result;
      if (body.code === 800) return 'expired';
      if (body.code === 801) return 'waiting';
      if (body.code === 802) return 'confirm';
      if (body.code !== 803) throw Error(networkError);
      const pairs = (result.cookie ?? []).map(line => line.split(';')[0]).filter(s => /^(MUSIC_U|__csrf|MUSIC_R_T)=/.test(s));
      if (!pairs.some(s => s.startsWith('MUSIC_U='))) throw Error('未收到登录凭据，请重新扫码。');
      cookie = pairs.join('; ');
      return 'authorized';
    }};
  }
  function session(owner, check, signal) {
    return async (method, args) => {
      check();
      const { body } = await api.call(method, { ...args, cookie:owner.cookie }, signal);
      check();
      if ([301, 302, 401].includes(body.code)) throw Object.assign(Error(expired), {code:'expired'});
      if ([-460, -462, 429].includes(body.code)) throw Object.assign(Error(restricted), { code:'limited' });
      if (method === 'song_url_v1' && [403,504].includes(body.code))
        throw Object.assign(Error(networkError), {code:body.code===403 ? 'denied':'timeout',status:body.code});
      if ([502,503,504].includes(body.code)) throw Object.assign(Error(networkError), { code:'transient',kind:body.kind });
      if (body.code===403) throw Object.assign(Error(playlistError),{code:'denied'});
      if (body.code !== 200) throw Error(body.code === 404 ? playlistError : networkError);
      return body;
    };
  }
  async function library(account, check) {
    const call = session(account, check), seen = new Set(), list = [];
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
  async function audio(owner, track, check, signal) {
    const id = track.file.slice('netease-song:'.length);
    if (!validId(id)) return { error:'unavailable' };
    const { data } = await session(owner, check, signal)('song_url_v1', { id, level:'standard', crypto:'weapi' });
    const item = data?.[0];
    if (!item || String(item.id) !== id) return {error:'invalid'};
    if (item.code===429) throw Object.assign(Error(restricted),{code:'limited'});
    if ([502,503,504].includes(item.code)) return {error:'network'};
    if (item.freeTrialInfo) return { error:'trial' };
    if (!item.url || item.code !== 200) return {error:playbackRefusal(item)};
    return { url:item.url };
  }
  const libraryStore = await cloudLibrary(options, {
    source:'netease', title:'网易云音乐', begin, library, audio, stop:api.stop,
    playlistId:(text,signal)=>playlistId(text,options.request,signal),
    warmup:api.preconnect,
    album:(owner,id,check,signal,progress,allowPartial)=>{
      const call=session(owner,check,signal);
      return readAlbum(id,(method,args)=>readMusicPage(()=>call(method,args),check,signal),progress,allowPartial);
    },
  });
  if (libraryStore.status().signedIn) void api.warmup?.();
  return libraryStore;
}
