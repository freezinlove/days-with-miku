// Only the QR image leaves this process. Login is opt-in and local to the
// current challenge. Neither the room nor the model receives a login ticket.
const loginHosts = new Set(['ssl.ptlogin2.qq.com','ptlogin2.qq.com','ptlogin2.graph.qq.com','ssl.ptlogin2.graph.qq.com','graph.qq.com',
  'open.weixin.qq.com','lp.open.weixin.qq.com','u.y.qq.com']);
const retry = '暂时无法连接 QQ 音乐，请重试。';
const failed = 'QQ 音乐没有完成授权，请刷新二维码再试。';

function imageData(bytes) {
  const mime = bytes[0] === 137 && bytes.toString('ascii',1,4)==='PNG' ? 'png' :
    bytes[0] === 255 && bytes[1] === 216 ? 'jpeg' : '';
  if (!mime || bytes.length < 100 || bytes.length > 512*1024) throw Error('未能获取 QQ 音乐二维码，请刷新。');
  return 'data:image/' + mime + ';base64,' + bytes.toString('base64');
}

function account(body, method) {
  const data = body.data ?? {};
  const id = String(data.str_musicid || body.uin || '').replace(/^o?0*/,'');
  const key = body.musickey;
  if (!/^[1-9]\d{0,19}$/.test(id) || typeof key !== 'string' || !key || /[;\r\n]/.test(key)) throw Error(failed);
  const wx = method === 'wx';
  const cookie = {uin:id,login_type:wx?'2':'1',qm_keyst:key,qqmusic_key:key};
  if (wx) cookie.wxuin = 'o'+id.padStart(10,'0');
  return {uid:(wx?'w':'q')+id,cookie,name:String(data.nick || data.nickname || 'QQ 音乐用户').slice(0,100)};
}

const failures = {
  auth_invalid:'授权已失效，请重新扫码。',
  rate_limited:'QQ 音乐暂时限制了登录请求，请稍后再试。',
  device_limit:'QQ 音乐登录设备已达上限，请在手机上管理登录设备。',
  account_restricted:'QQ 音乐暂时限制了该账号的登录。',
};

export async function qqLogin(signal, method='qq', request) {
  if (method !== 'qq' && method !== 'wx') throw Error('请使用手机 QQ 或微信扫码。');
  const {default:create} = await import('qqmusic-api-enhanced/module/login_qr_create.js');
  const {default:check} = await import('qqmusic-api-enhanced/module/login_qr_check.js');
  let scanned = false, pending, exchanging = false;
  const confirmation = Promise.withResolvers();

  async function send(raw, init={}) {
    const url = URL.parse(raw);
    if (!url || url.protocol !== 'https:' || url.port || url.username || url.password ||
        !loginHosts.has(url.hostname)) throw Error(failed);
    const longPoll = url.hostname === 'lp.open.weixin.qq.com';
    if (longPoll && scanned) url.searchParams.set('last','404');
    const timeout = init.signal ?? AbortSignal.timeout(15000);
    const response = await request(url.href,{...init,redirect:'manual',cache:'no-store',
      credentials:'omit',signal:AbortSignal.any([signal,timeout])});
    if (response.status >= 400) throw Error(retry);
    return response;
  }

  // Keep the signed-in identity as a string. Some WeChat user IDs exceed
  // Number.MAX_SAFE_INTEGER. Do not persist the QQ or WeChat browser session.
  async function exchange(module, action, param, options) {
    exchanging = true;
    confirmation.resolve('authorized');
    const comm = {platform:'yqq',ct:24,cv:0,format:'json',tmeLoginType:method==='qq'?2:1,...options.comm};
    const res = await send('https://u.y.qq.com/cgi-bin/musicu.fcg',{
      method:'POST',headers:{Referer:'https://y.qq.com/','Content-Type':'application/json'},
      body:JSON.stringify({comm,req_0:{module,method:action,param}}),
    });
    const json = JSON.parse(await res.text(), (k,v,ctx) =>
      k==='musicid' && typeof v==='number' && !Number.isSafeInteger(v) ? ctx.source : v);
    const block = json.req_0;
    const code = json.code || block?.code || block?.data?.code || 0;
    return {status:res.status,body:code ? {code} : block?.data, cookie:code ? [] : res.headers.getSetCookie()};
  }

  let ticket, image;
  try {
    const result = await create({type:method},async (url,options)=>{
      const res = await send(url,options);
      const body = method==='qq' ? Buffer.from(await res.arrayBuffer()) : await res.text();
      return {body,cookie:res.headers.getSetCookie()};
    });
    ticket = result.body;
    if (method==='qq') {
      if (!ticket.qrsig || !ticket.ptqrtoken) throw Error();
      image = imageData(Buffer.from(ticket.qrimg.split(',')[1],'base64'));
    } else {
      if (!/^[\w-]{8,64}$/.test(ticket.uuid || '')) throw Error();
      const res = await send(ticket.qrurl,{headers:{Referer:'https://open.weixin.qq.com/'}});
      image = imageData(Buffer.from(await res.arrayBuffer()));
    }
  } catch {
    signal.throwIfAborted();
    throw Error('暂时无法获取 QQ 音乐二维码，请刷新重试。');
  }

  async function status() {
    const {body} = await check(ticket,undefined,{fetch:send,cgi:exchange});
    signal.throwIfAborted();
    if (body.warn) throw Error(retry);
    if (body.code===200) return account(body,method);
    if (body.code===800) return 'expired';
    if (body.code===803) return 'refused';
    if (body.code===802) scanned=true;
    if (body.code===801 || body.code===802) return scanned ? 'confirm' : 'waiting';
    throw Error(failures[body.reason] || failed);
  }
  return {image, async poll(){
    // Report the phone confirmation before the music service finishes.
    // After that point the original code is single-use, even on a timeout.
    if (exchanging) return pending;
    pending ??= status().catch(error=>{
      signal.throwIfAborted();
      if (Object.values(failures).includes(error.message)) throw error;
      throw Error(exchanging ? failed : retry);
    });
    try { return await Promise.race([pending,confirmation.promise]); }
    finally { if (!exchanging) pending=undefined; }
  }};
}
