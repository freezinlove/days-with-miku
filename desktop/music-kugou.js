import { cloudLibrary, readMusicPage, readPlaylistPages, partialImport } from './music-cloud.js';
import { validId, validPlaylist } from './music-cache.js';
import { kugouApi } from './kugou-api.js';

const incomplete = '无法完整读取酷狗音乐歌单，请稍后重试。';
const clean = value => typeof value === 'string' ? value.replace(/[\r\n\t]/g,' ').trim().slice(0,200) : '';
const collection = id => validPlaylist('kugou',id);
const hosts = new Set(['www.kugou.com','m.kugou.com','activity.kugou.com','h5.kugou.com','t1.kugou.com']);
const unsupported = '无法确认酷狗歌单，请在酷狗音乐中收藏后从账号歌单选择。';

export async function kugouPlaylistId(text, request, signal) {
  if (collection(text)) return text;
  const raw = String(text).match(/https?:\/\/[^\s，。“”<>]+/i)?.[0];
  let url = raw && URL.parse(raw);
  for (let n=0; n<5 && url; n++) {
    if (!hosts.has(url.hostname) || !/^https?:$/.test(url.protocol) || url.port || url.username || url.password) break;
    const page = /^\/songlist\/(collection_[\d_]+|gcid_[a-z0-9]+)\/?$/i.exec(url.pathname);
    const share = ['activity.kugou.com','h5.kugou.com'].includes(url.hostname) && /^\/(?:page|apps)\//.test(url.pathname);
    const short = url.hostname === 't1.kugou.com' && /^\/[a-z0-9_-]+\/?$/i.test(url.pathname);
    if (!page && !share && !short) break;
    if (page && collection(page[1])) return page[1];
    const id = url.searchParams.get('global_collection_id') || url.searchParams.get('global_specialid');
    if ((page || share) && collection(id)) return id;
    if (!page && !short) break;
    // A gcid is opaque. Accept only an explicit collection ID from KuGou's
    // own page, never import the preview rows or infer an ID from the title.
    if (page) url = new URL('/songlist/'+page[1]+'/', 'https://m.kugou.com');
    url.protocol = 'https:';
    const timeout = AbortSignal.timeout(8000);
    const response = await request(url.href,{redirect:'manual',credentials:'omit',
      headers:{'User-Agent':'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Mobile Safari/537.36'},
      signal:signal ? AbortSignal.any([timeout,signal]) : timeout}).catch(()=>null);
    signal?.throwIfAborted();
    if (!response) throw Error('无法打开酷狗音乐分享链接，请重试。');
    if (page && response.ok) {
      const html = await response.text().catch(()=>'');
      const match = /window\.\$output\s*=\s*(\{[\s\S]*?\})\s*;?\s*<\/script>/.exec(html);
      if (!match) break;
      let output;
      try { output = JSON.parse(match[1]); } catch { break; }
      const confirmed = output?.info?.listinfo?.global_collection_id || output?.global_collection_id;
      if (output?.encode_gic === page[1] && collection(confirmed)) return confirmed;
      break;
    }
    await response.body?.cancel();
    const location = response.headers.get('location');
    url = location && URL.parse(location,url);
  }
  throw Error(unsupported);
}

function count(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  if (!Number.isSafeInteger(value) || value < 0) throw Error(incomplete);
  return value;
}

async function catalog(api,owner,check) {
  const albums = new Map();
  const size = 100;
  let total, read = 0;
  for (let page = 1;; page++) {
    check();
    const data = await api.albums(owner,page,size);
    check();
    if (!Array.isArray(data?.info)) throw Error(incomplete);
    const reported = data.list_count ?? data.total;
    if (reported != null) {
      if (total != null && total !== count(reported)) throw Error(incomplete);
      total = count(reported);
    }
    const before = albums.size;
    for (const row of data.info) {
      const id = row?.global_collection_id;
      if (!collection(id) || albums.has(id)) continue;
      const liked = Number(row.is_def) === 2;
      albums.set(id,{id,name:liked ? '我喜欢' : clean(row.name) || '未命名歌单',count:count(row.count),
        owned:liked || String(row.list_create_userid) === owner.uid, liked});
    }
    read += data.info.length;
    if (data.info.length && before === albums.size) throw Error(incomplete);
    if (total == null ? data.info.length < size : read >= total) {
      if (total != null && albums.size !== total) throw Error(incomplete);
      break;
    }
    if (!data.info.length) throw Error(incomplete);
  }
  return [...albums.values()].sort((a,b)=>Number(b.liked)-Number(a.liked));
}

function track(row, index, occurrences) {
  // KuGou counts shielded entries but can omit everything except fileid and shield.
  if (row?.shield === 1 || row?.shield === '1') {
    if (!validId(String(row.fileid))) return;
    return {file:'kugou-song:missing-'+index,title:'歌曲暂不可用',artist:'',cover:'',blocked:true};
  }
  const audio = row?.audio_info;
  const hash = [audio?.hash_128,audio?.hash,row?.hash].find(h=>typeof h === 'string' && /^[a-f0-9]{32}$/i.test(h))?.toLowerCase();
  const name = clean(row?.name), split = name.indexOf(' - ');
  if (!name && !hash) return;
  const singers = Array.isArray(row?.singerinfo) && row.singerinfo.map(s=>clean(s?.name)).filter(Boolean).join(' / ');
  const cover = clean(row?.album_info?.cover || row?.cover || row?.trans_param?.union_cover).replace('{size}','400');
  const albumId = String(row?.album_info?.album_id || row?.albuminfo?.id || row?.album_id);
  const audioId = String(row?.mixsongid || row?.add_mixsongid || row?.album_audio_id);
  // The player addresses a row by file, including when the same song appears twice.
  let key = 'missing-'+index;
  if (hash) {
    const n = occurrences.get(hash) || 0;
    occurrences.set(hash,n+1);
    key = hash+(n ? '-'+n : '');
  }
  return {file:'kugou-song:'+key, title:(split > 0 ? name.slice(split+3) : name) || '歌曲暂不可用',
    artist:singers || (split > 0 ? name.slice(0,split) : ''), cover, blocked:!hash,
    albumId:validId(albumId) ? albumId : undefined, audioId:validId(audioId) ? audioId : undefined};
}

export async function kugouAlbum(api,owner,id,check,signal,progress,allowPartial=false) {
  if (!collection(id)) throw Error(incomplete);
  const tracks = [], entryIds = new Set(), pages = new Set(), occurrences = new Map();
  let total, name, version, firstEntry, recheck = false, skipped = false;
  const read=(offset,size)=>readMusicPage(()=>api.page(owner,id,offset,size,signal),check,signal);
  function validate(data,offset) {
    check();
    const info = data?.list_info, songs = data?.songs;
    // Only the first page is guaranteed to carry list_info.
    if (!Array.isArray(songs) || (data.begin_idx != null && count(data.begin_idx) !== offset)) throw Error(incomplete);
    if ((offset === 0 || info?.global_collection_id != null) && info?.global_collection_id !== id) throw Error(incomplete);
    if (total == null) {
      name = Number(info.is_def) === 2 ? '我喜欢' : clean(info.name);
      firstEntry = songs[0]?.fileid;
    }
    const n = count(data.count);
    if ((info?.count != null && count(info.count) !== n) || (total != null && total !== n) ||
        offset + songs.length > n || (!songs.length && n)) throw Error(incomplete);
    const current = info?.list_ver == null ? undefined : count(info.list_ver);
    if (total == null) {
      total = n;
      version = current;
      if (!name || (songs.length < n && version == null)) throw Error(incomplete);
    } else if (offset && current == null) recheck = true;
    else if (current !== version) throw Error(incomplete);
    return songs;
  }
  function append(data,offset) {
    let songs, firstPageError;
    try { songs=validate(data,offset); }
    catch (error) {
      // The identity and starting offset must be confirmed before keeping
      // any rows. Conflicting counters only preclude following more pages.
      if (!allowPartial || offset || !name || !Array.isArray(data?.songs)) throw error;
      firstPageError=error;
      songs=data.songs;
    }
    const fingerprint = songs.map(s=>s?.fileid || s?.hash || s?.audio_info?.hash_128 || s?.name).join(',');
    if (pages.has(fingerprint)) throw Error(incomplete);
    pages.add(fingerprint);
    for (const row of songs) {
      // fileid identifies a playlist entry. Multiple entries may have the same audio hash.
      const entry = String(row?.fileid);
      const item=entryIds.has(entry) ? undefined : track(row,tracks.length,occurrences);
      if (!item) {
        if (!allowPartial) throw Error(incomplete);
        skipped=true;
        continue;
      }
      if (validId(entry)) entryIds.add(entry);
      tracks.push(item);
    }
    if (firstPageError) throw firstPageError;
    return {loaded:offset+songs.length,total};
  }
  try {
    await readPlaylistPages(300,read,append,progress);
    if (recheck) {
      const [first] = validate(await read(0,1),0);
      if (!first || String(first.fileid) !== String(firstEntry)) throw Error(incomplete);
    }
    if (skipped) throw Error(incomplete);
  } catch (error) {
    return {id,name,tracks,updated:Date.now(),...partialImport(allowPartial,error,tracks.length,total)};
  }
  return {id,name,tracks,updated:Date.now()};
}

export function kugouLibrary(options) {
  const api = options.api ?? kugouApi(options.request);
  return cloudLibrary(options,{
    source:'kugou', title:'酷狗音乐', begin:api.begin,
    library:(owner,check)=>catalog(api,owner,check),
    playlistId:(text,signal)=>kugouPlaylistId(text,options.request,signal),
    album:(...args)=>kugouAlbum(api,...args),
    async audio(owner,track,check,signal) {
      const hash = /^kugou-song:([a-f0-9]{32})(?:-\d+)?$/.exec(track.file)?.[1];
      return hash ? api.play(owner,hash,track,signal) : {error:'unavailable'};
    },
  });
}
