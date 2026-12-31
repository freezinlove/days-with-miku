// Standard KuGou app protocol. Request fields adapted from MakcRe/KuGouMusicApi
// (MIT, see THIRD_PARTY_NOTICES.md). Only the fixed gateway receives the session.
import { createHash, randomBytes } from 'node:crypto';
import { validAccount } from './music-cache.js';
import { kugouAudioHost, playbackRefusal } from './music-stream.js';

const login = 'https://login-user.kugou.com';
const gateway = 'https://gateway.kugou.com';
const appid = 1005;
const md5 = text => createHash('md5').update(text).digest('hex');
const messages = {
  expired:'酷狗音乐登录已过期，请重新扫码。',
  limited:'酷狗音乐暂时限制了请求，请稍后重试。',
  denied:'无法读取酷狗音乐歌单，请确认账号有访问权限。',
  timeout:'酷狗音乐加载超时，请重试。',
  transient:'暂时连不上酷狗音乐，请稍后重试。',
};
function fail(code,status) {
  throw Object.assign(Error(messages[code]), {code,status});
}

function playback(data, hash, code) {
  // Only a known track-level refusal may advance the queue. A malformed
  // response or a changed CDN affects every track, so stop on this one.
  if (code !== 0 || (data.hash != null && String(data.hash).toLowerCase() !== hash)) return {error:'invalid'};
  if (data.status === 2 || data.status === '2') {
    const refusal = playbackRefusal(data);
    if (refusal==='unavailable' && [0,'0'].includes(data.priv_status)) return {error:'restricted'};
    return {error:refusal};
  }
  if (data.status !== 1 && data.status !== '1') return {error:'invalid'};
  if ([data.is_free_part,data.is_trial,data.IsFreePart,data.free_part].some(v=>v===1 || v==='1' || v===true)) return {error:'trial'};
  let first;
  for (const raw of [data.url,data.backupUrl].flat()) {
    const url = typeof raw === 'string' && URL.parse(raw);
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port || !kugouAudioHost(url.hostname)) continue;
    url.protocol = 'https:';
    if (!first) first = url;
    else if (first.hostname !== url.hostname) return {url:first.href,backup:url.href};
  }
  return first ? {url:first.href} : {error:'invalid'};
}

export function kugouApi(request) {
  async function send(owner,path,fields,signal,router,payload) {
    const {mid,token} = owner.cookie;
    const web = path.startsWith('/v2/');
    if (!web && (!token || !mid || !validAccount('kugou',owner.uid))) fail('expired');
    const clienttime = Math.floor(Date.now()/1000);
    const params = {dfid:'-',mid,uuid:'-',appid,clientver:20489,clienttime,
      ...(!web && {userid:owner.uid,token}), ...fields};
    const body = payload && JSON.stringify(payload);
    const salt = web ? 'NVPh5oo715z5DIWAeQlhMDsWXXQV4hwt' : 'OIlwieks28dk2k092lksi2UIkp';
    const pairs = Object.keys(params).sort().map(k=>k+'='+params[k]);
    if (web) pairs.sort();
    params.signature = md5(salt+pairs.join('')+(body || '')+salt);
    const headers = {mid,dfid:'-',clienttime:String(clienttime),'kg-rc':'1','kg-rec':'1',
      'kg-thash':'5d816a0','kg-rf':'B9EDA08A64250DEFFBCADDEE00F8F25F',
      'User-Agent':'Android15-1070-11083-46-0-DiscoveryDRADProtocol-wifi'};
    if (router) headers['x-router'] = router;
    if (body) headers['Content-Type'] = 'application/json';
    const timeout = AbortSignal.timeout(path === '/v5/url' ? 20000 : 15000);
    const url = (web ? login : gateway)+path+'?'+new URLSearchParams(params);
    let response, json;
    try {
      response = await request(url,{headers,body,method:body ? 'POST':'GET',credentials:'omit',
        cache:'no-store',redirect:'error',signal:signal ? AbortSignal.any([signal,timeout]) : timeout});
      if (response.ok) json = await response.json();
      else await response.body?.cancel();
    } catch (error) {
      signal?.throwIfAborted();
      if (path === '/v5/url' && timeout.aborted) fail('timeout');
      if (path === '/v5/url' && response?.ok && error.name === 'SyntaxError') return {error:'invalid'};
      fail('transient');
    }
    const rawCode = json?.error_code ?? json?.errcode ?? 0;
    const code = typeof rawCode === 'string' && /^-?\d+$/.test(rawCode) ? Number(rawCode) : rawCode;
    if (response.status === 429 || code === 429) fail('limited',response.status);
    if (!web && (response.status === 401 || [20010,20017,20018,20028,30768,51002].includes(code))) fail('expired',response.status);
    if (response.status === 403) fail('denied',403);
    if (!response.ok) fail('transient',response.status);
    if (path === '/v5/url') return playback(json ?? {}, fields.hash, code);
    if (Number(json?.status) !== 1 || code !== 0 || !json.data) fail(web ? 'transient' : 'denied');
    return json.data;
  }

  async function begin(signal) {
    const mid = BigInt('0x'+randomBytes(16).toString('hex')).toString();
    const device = {cookie:{mid}};
    const qr = await send(device,'/v2/qrcode',{appid:1001,srcappid:2919,type:1,plat:4,
      qrcode_txt:'https://h5.kugou.com/apps/loginQRCode/html/index.html?appid='+appid+'&'},signal);
    const key = qr.qrcode, image = qr.qrcode_img;
    if (!/^[a-z0-9]{16,64}$/i.test(key) || !/^data:image\/(?:png|jpeg|gif);base64,[A-Za-z0-9+/=]+$/.test(image))
      throw Error('无法获取酷狗音乐二维码，请刷新。');
    return {image,async poll() {
      const data = await send(device,'/v2/get_userinfo_qrcode',{srcappid:2919,plat:4,qrcode:key},signal);
      switch (Number(data.status)) {
        case 0: return 'expired';
        case 1: return 'waiting';
        case 2: return 'confirm';
        case 4: {
          const uid = String(data.userid);
          if (!validAccount('kugou',uid) || typeof data.token !== 'string' || !data.token) fail('transient');
          return {uid,cookie:{mid,token:data.token},name:String(data.nickname || '酷狗音乐用户').slice(0,200)};
        }
        default: return 'expired';
      }
    }};
  }
  return {
    begin,
    albums:(owner,page,pagesize) => send(owner,'/v7/get_all_list',{plat:1},undefined,'cloudlist.service.kugou.com',
      {userid:Number(owner.uid),token:owner.cookie.token,total_ver:979,type:2,page,pagesize}),
    page:(owner,id,offset,size,signal) => send(owner,'/pubsongs/v2/get_other_list_file_nofilt',{
      area_code:1,begin_idx:offset,plat:1,type:1,mode:1,personal_switch:1,
      extend_fields:'abtags,hot_cmt,popularization',pagesize:size,global_collection_id:id,
    },signal),
    play(owner,hash,track,signal) {
      const {mid} = owner.cookie;
      return send(owner,'/v5/url',{
        hash,album_id:track.albumId || 0,album_audio_id:track.audioId || 0,area_code:1,ssa_flag:'is_fromtrack',
        version:11430,clientver:11430,page_id:151369488,quality:128,behavior:'play',pid:2,cmd:26,pidversion:3001,
        IsFreePart:0,ppage_id:'463467626,350369493,788954147',cdnBackup:1,module:'',
        key:md5(hash+'57ae12eb6890223e355ccfcb74edf70d'+appid+mid+owner.uid),
      },signal,'trackercdn.kugou.com');
    },
  };
}
