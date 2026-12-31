// QQ Music's web API. The signed-in account only travels to the two fixed API
// origins. Share links, covers and the audio CDN never receive login headers.
import { randomInt } from 'node:crypto';
import { qqAudioHost, playbackRefusal } from './music-stream.js';

const service = 'https://u.y.qq.com/cgi-bin/musicu.fcg';
const origin = 'https://y.qq.com/';
const errors = {
  expired:'QQ 音乐登录已过期，请重新扫码。',
  limited:'QQ 音乐暂时限制了请求，请稍后重试。',
  denied:'QQ 音乐未授权访问，请检查账号和歌单权限。',
  transient:'暂时连不上 QQ 音乐，请稍后重试。',
  timeout:'QQ 音乐加载超时，请重试。',
};
function problem(code,status) {
  throw Object.assign(Error(errors[code]), {code,status});
}

function validate(value) {
  const code = Number(value?.code ?? value?.result ?? 0);
  if ([301,401,1000].includes(code)) problem('expired');
  if (code === 429) problem('limited');
  if (code !== 0 || !value || typeof value !== 'object') problem('denied');
}

// This is the site's ordinary request-verification field, not a login token.
function requestTag(value) {
  let tag = 5381;
  for (const char of value) tag = (tag * 33 + char.charCodeAt(0)) | 0;
  return String(tag & 0x7fffffff);
}

export function qqApi(request) {
  const guid = String(randomInt(1, 2 ** 32));
  async function send(owner, url, payload, signal) {
    const {cookie, uid} = owner;
    const uin = uid.slice(1);
    const key = cookie.qm_keyst || cookie.qqmusic_key || cookie.music_key || cookie.wxskey;
    if (!key) problem('expired');
    const headers = {Referer:origin, Cookie:Object.entries(cookie).map(([k,v])=>k+'='+v).join('; ')};
    const options = {headers, credentials:'omit', redirect:'error', cache:'no-store'};
    if (payload) {
      headers['Content-Type'] = 'application/json';
      options.method = 'POST';
      options.body = JSON.stringify({comm:{uin,authst:key,format:'json',ct:19,cv:0}, ...payload});
    } else {
      url.searchParams.set('g_tk', requestTag(key));
      url.searchParams.set('loginUin', uin);
      url.searchParams.set('format','json');
      url.searchParams.set('platform','yqq.json');
      url.searchParams.set('inCharset','utf8');
      url.searchParams.set('outCharset','utf-8');
      url.searchParams.set('notice','0');
      url.searchParams.set('needNewCode','0');
    }
    const timeout = AbortSignal.timeout(15000);
    const check = () => {
      signal?.throwIfAborted();
      if (timeout.aborted) problem(payload?.req_0?.method==='CgiGetVkey'?'timeout':'transient');
    };
    options.signal = signal ? AbortSignal.any([timeout,signal]) : timeout;
    const response = await request(url.toString(),options).catch(()=>null);
    check();
    if (response?.status === 401) problem('expired',401);
    if (response?.status === 403) problem('denied',403);
    if (response?.status === 429) problem('limited',429);
    if (!response?.ok) problem('transient',response?.status);
    const data = await response.json().catch(()=>null);
    check();
    if (!data) problem('transient');
    validate(data);
    return data;
  }
  async function get(owner, path, params, signal) {
    const url = new URL('https://c.y.qq.com/'+path);
    url.search = new URLSearchParams(params).toString();
    return (await send(owner,url,null,signal)).data;
  }
  async function call(owner, module, method, param, signal) {
    const response = await send(owner,service,{req_0:{module,method,param}},signal);
    const block = response.req_0;
    validate(block);
    if (!block.data) problem('transient');
    return block.data;
  }
  return {
    profile: (owner,signal) => get(owner,'rsc/fcgi-bin/fcg_get_profile_homepage.fcg',
      {cid:205360838,userid:owner.uid.slice(1),reqfrom:1,hostUin:0},signal),
    albums: (owner,created,offset,size,signal) => created
      ? get(owner,'rsc/fcgi-bin/fcg_user_created_diss',{hostUin:0,hostuin:owner.uid.slice(1),sin:offset,size},signal)
      : get(owner,'fav/fcgi-bin/fcg_get_profile_order_asset.fcg',
        {ct:20,cid:205360956,userid:owner.uid.slice(1),reqtype:3,sin:offset,ein:offset+size},signal),
    page: (owner,id,offset,size,signal) => call(owner,'music.srfDissInfo.DissInfo','CgiGetDiss',{
      disstid:id === 'liked' ? 0 : Number(id), dirid:id === 'liked' ? 201 : 0,
      song_begin:offset, song_num:size, orderlist:true, tag:true, userinfo:true, onlysonglist:false,
    },signal),
    async play(owner, mid, mediaMid, signal) {
      const data = await call(owner,'vkey.GetVkeyServer','CgiGetVkey',{
        guid,uin:owner.uid.slice(1),loginflag:1,platform:'20',songmid:[mid],songtype:[0],
        filename:['M500'+mediaMid+'.mp3'],
      },signal);
      const item = data.midurlinfo?.[0];
      if (!item || (item.songmid && item.songmid !== mid)) return {error:'invalid'};
      const code = Number(item.result ?? 0);
      if ([301,401,1000].includes(code)) problem('expired');
      if (code === 429) problem('limited');
      if (Number(item.trial) || Number(item.is_trial) || /^\/?L4/i.test(item.purl)) return {error:'trial'};
      if (!item.purl || code !== 0) return {error:playbackRefusal(item)};
      if (typeof item.purl !== 'string' || !/^\/?M500[\w-]+\.mp3(?:\?|$)/i.test(item.purl)) return {error:'invalid'};
      let first;
      for (const base of data.sip ?? []) {
        const url = URL.parse(item.purl,base);
        if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port || !qqAudioHost(url.hostname)) continue;
        url.protocol = 'https:';
        if (!first) first = url;
        else if (url.hostname !== first.hostname) return {url:first.href,backup:url.href};
      }
      return first ? {url:first.href} : {error:'network'};
    },
  };
}
