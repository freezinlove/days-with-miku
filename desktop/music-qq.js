import { cloudLibrary, readMusicPage, readPlaylistPages, partialImport } from './music-cloud.js';
import { validPlaylist } from './music-cache.js';
import { qqApi } from './qq-api.js';

const incomplete = '无法完整读取 QQ 音乐歌单，请稍后重试。';
const clean = value => String(value ?? '').replace(/[\r\n\t]/g,' ').trim().slice(0,200);
const mid = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(value) ? value : '';
const hosts = new Set(['y.qq.com','i.y.qq.com','c.y.qq.com','c6.y.qq.com','u.y.qq.com','y.qq.cn','y.tencentmusic.com']);

export async function qqPlaylistId(text, request = fetch, signal) {
  if (validPlaylist('qq',text) && text !== 'liked') return text;
  const raw = String(text).match(/https?:\/\/[^\s，。“”<>]+/i)?.[0];
  let url = raw && URL.parse(raw);
  for (let n=0; n<5 && url; n++) {
    if (!hosts.has(url.hostname) || !/^https?:$/.test(url.protocol) || url.port || url.username || url.password) break;
    url.protocol = 'https:';
    const route = url.pathname.match(/^\/n\/(?:ryqq(?:_v2)?|yqq)\/playlist\/(\d+)(?:\.html)?\/?$/i);
    const id = route?.[1] ?? (/\/(?:taoge|playlist|songlist)(?:\.html)?\/?$/i.test(url.pathname)
      ? url.searchParams.get('id') || url.searchParams.get('disstid') : null);
    if (id && id !== 'liked' && validPlaylist('qq',id)) return id;
    if (!/^\/(?:base\/fcgi-bin\/u$|s\/|m\/)/.test(url.pathname)) break;
    const limit = AbortSignal.timeout(8000);
    const response = await request(url.href,{credentials:'omit', redirect:'manual',
      signal:signal ? AbortSignal.any([signal,limit]) : limit}).catch(()=>null);
    signal?.throwIfAborted();
    if (!response) throw Error('无法打开 QQ 音乐分享链接，请重试。');
    await response.body?.cancel();
    const dest = response.headers.get('location');
    url = dest && URL.parse(dest,url);
  }
  throw Error('请粘贴 QQ 音乐的歌单链接或歌单 ID。');
}

function track(row, index) {
  const song = row?.track_info ?? row?.songInfo ?? row?.songinfo ?? row?.song ?? row ?? {};
  const key = mid(song.mid || song.songmid);
  const album = mid(song.album?.mid || song.albummid);
  const singers = song.singer || song.singers;
  const artist = Array.isArray(singers) ? singers.map(s=>s?.name).filter(Boolean).join(' / ') : song.singername;
  return {file:'qq-song:' + (key || 'missing-'+index), title:clean(song.name || song.songname || song.title) || '歌曲暂不可用',
    artist:clean(artist), mediaMid:mid(song.file?.media_mid || song.strMediaMid || song.media_mid) || key,
    cover:album ? 'https://y.gtimg.cn/music/photo_new/T002R300x300M000'+album+'.jpg' : '',
    blocked:!key};
}

function total(page) {
  let count;
  for (const value of [page.total_song_num, page.dirinfo?.songnum, page.totalNum]) {
    if (value == null) continue;
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) throw Error(incomplete);
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0 || (count !== undefined && count !== n)) throw Error(incomplete);
    count = n;
  }
  return count;
}

// Stop on a moving or repeated page instead of replacing a good cache with a partial list.
export async function qqAlbum(api, owner, id, check, signal, progress, allowPartial=false) {
  if (!validPlaylist('qq',id)) throw Error(incomplete);
  const tracks = [], seen = new Set();
  const size = 100;
  let name, count;
  const read=offset=>readMusicPage(()=>api.page(owner,id,offset,size,signal),check,signal);
  function append(data) {
    check();
    const rows = data?.songlist;
    const detail = data?.dirinfo;
    if (!Array.isArray(rows) || Number(data.code || data.subcode || 0)) throw Error(incomplete);
    const actual = detail?.disstid ?? detail?.tid ?? detail?.dissid;
    if (id !== 'liked' && actual && String(actual) !== id) throw Error(incomplete);
    name ||= clean(detail?.title || detail?.dissname || detail?.name) || (id==='liked' ? '我喜欢' : 'QQ 音乐歌单');
    // A contradictory total on the first page need not discard its rows.
    let reported;
    try { reported=total(data); }
    catch (error) { if (tracks.length || !allowPartial) throw error; }
    if (count != null && reported != null && reported !== count) throw Error(incomplete);
    count ??= reported;
    const page = rows.map((row,i)=>track(row,tracks.length+i));
    const fingerprint = page.map(t=>t.blocked ? '' : t.file).join(',');
    if (page.length && seen.has(fingerprint)) throw Error(incomplete);
    seen.add(fingerprint);
    tracks.push(...page);
    const marker = data.hasmore ?? data.hasMore;
    // A short page alone doesn't prove that a playlist shrank or was cleared.
    if (count === undefined || (marker != null && ![0,1,'0','1',true,false].includes(marker))) throw Error(incomplete);
    const more = marker == null ? tracks.length < count : Number(marker) === 1;
    if (more ? !rows.length || tracks.length>=count : tracks.length!==count) throw Error(incomplete);
    return {loaded:tracks.length,total:count};
  }
  try {
    await readPlaylistPages(size,read,append,progress);
  } catch (error) {
    return {id,name,tracks,updated:Date.now(),...partialImport(allowPartial,error,tracks.length,count)};
  }
  return {id,name,updated:Date.now(),tracks};
}

async function userPlaylists(api,owner,check) {
  const albums = new Map();
  for (const owned of [true,false]) {
    const size = owned ? 200 : 80;
    for (let offset=0;;) {
      check();
      const data = await api.albums(owner,owned,offset,size);
      check();
      const rows = owned ? data?.disslist : data?.cdlist;
      if (!Array.isArray(rows)) throw Error(incomplete);
      const before = albums.size;
      for (const row of rows) {
        const liked = owned && String(row.dirid ?? row.dirId) === '201';
        const id = liked ? 'liked' : String(row.dissid || row.tid || row.diss_id || row.id || '');
        const name = clean(row.diss_name || row.dissname || row.name || row.title);
        if (!validPlaylist('qq',id) || albums.has(id) || /^(QQ空间背景音乐|空间背景音乐)$/i.test(name)) continue;
        const count = Number(row.song_cnt ?? row.songnum ?? row.total_song_num ?? row.song_count ?? 0);
        albums.set(id,{id, name:liked ? '我喜欢' : name || '未命名歌单', owned, count:Number.isSafeInteger(count) ? count : 0});
      }
      offset += rows.length;
      const count = Number(data.total ?? data.totalnum ?? data.sum);
      if (Number.isFinite(count) ? offset >= count : rows.length < size) break;
      if (!rows.length || before === albums.size) throw Error(incomplete);
    }
  }
  if (!albums.has('liked')) {
    check();
    const first = await api.page(owner,'liked',0,1);
    if (!Array.isArray(first?.songlist)) throw Error(incomplete);
    albums.set('liked',{id:'liked',name:'我喜欢',owned:true,count:total(first) ?? first.songlist.length});
  }
  return [...albums.values()].sort((a,b)=>Number(b.id==='liked')-Number(a.id==='liked'));
}

export function qqLibrary(options) {
  const {request, begin, api=qqApi(request)} = options;
  return cloudLibrary(options,{
    source:'qq',title:'QQ 音乐',
    begin:(signal,method)=>begin(signal,method,request),
    async profileName(owner) {
      const data = await api.profile(owner);
      const user = data?.creator ?? data?.user ?? data?.profile ?? data;
      const name = clean(user?.nick || user?.nickname || user?.name);
      return name === 'QQ 音乐用户' ? '' : name;
    },
    playlistId:(text,signal)=>qqPlaylistId(text,request,signal),
    library:(owner,check)=>userPlaylists(api,owner,check),
    album:(...args)=>qqAlbum(api,...args),
    async audio(owner,track,check,signal) {
      const key = mid(track.file.slice('qq-song:'.length));
      if (!key) return {error:'unavailable'};
      // pay_play describes the catalog entry, not this account's entitlement.
      return api.play(owner,key,mid(track.mediaMid) || key,signal);
    },
  });
}
