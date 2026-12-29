// Exercise the real Electron network stack against loopback. Mocking fetch
// would miss Chromium's handling of redirects, cookies and range headers.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { session } from 'electron';
import { musicRequest, loginTransport } from '../desktop/music-request.js';
import { onlineStream, streamMedia } from '../desktop/music-stream.js';
import { neteaseApi } from '../desktop/netease-api.js';

export async function checkMusicRequest() {
  const profile = session.fromPartition('music-network-check',{cache:false});
  const qr = loginTransport(session.fromPartition('music-login-check',{cache:false}));
  const received = [], connections = new Set();
  const server = createServer((req,res) => {
    received.push({path:req.url,headers:req.headers});
    if (req.url === '/authorize') {
      connections.add(req.socket);
      let body='';
      req.on('data',chunk=>body+=chunk);
      req.on('end',()=>{
        const params = new URLSearchParams(body);
        const ok = req.method === 'POST' && req.headers.cookie === 'MUSIC_U=fixture-only' &&
          params.has('params') && params.has('encSecKey') && !body.includes('fixture-only');
        res.writeHead(ok ? 200 : 400,{'Content-Type':'application/json'});
        res.end(JSON.stringify({code:200}));
      });
      return;
    } else if (req.url === '/login') {
      res.writeHead(302,{'Set-Cookie':['first=1','second=2'],Location:'/approved'});
    } else if (req.url === '/media') {
      res.writeHead(206,{'Content-Type':'audio/wav','Content-Range':'bytes 5-8/9'});
      res.write('test');
    } else if (req.url === '/stall') {
      res.writeHead(206,{'Content-Type':'audio/mpeg'});
      res.flushHeaders();
      return;
    } else if (req.url === '/pending') {
      res.writeHead(200,{'Content-Type':'audio/wav'});
      res.write('start');
      return;
    } else if (req.url.startsWith('http://')) {
      res.writeHead(200);
      res.write('proxy');
    } else if (/^\/30[12378]$/.test(req.url)) {
      res.writeHead(Number(req.url.slice(1)),{Location:'/media'});
    } else res.writeHead(400);
    res.end();
  });
  let socks = false;
  server.on('clientError',(error,socket) => {
    // A deliberately unavailable SOCKS5 proxy. Observe only the version byte.
    if (error.rawPacket?.[0] === 5) socks = true;
    socket.destroy();
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  try {
    const {port} = server.address();
    const base = 'http://127.0.0.1:'+port;
    const netease=neteaseApi((url,init)=>{
      assert.equal(url,'https://music.163.com/weapi/song/enhance/player/url/v1');
      assert.equal(init.redirect,'error');
      assert.equal(init.credentials,'omit');
      assert.equal(init.headers.Referer,'https://music.163.com/');
      return musicRequest(profile,base+'/authorize',{...init,headers:{...init.headers,Referer:base+'/'}});
    });
    try {
      await netease.warmup();
      for (const id of ['1','2','3']) {
        const result=await netease.call('song_url_v1',{id,level:'standard',crypto:'weapi',cookie:'MUSIC_U=fixture-only'});
        assert.equal(result.body.code,200);
      }
      assert.equal(connections.size,1,'连续取得网易云播放授权应复用连接');
      console.log('网易云播放请求通过 · 真实 SDK、模拟响应、3 次授权复用 1 条连接');
    } finally { netease.stop(); }
    received.length=0;
    const options = {redirect:'manual',signal:AbortSignal.timeout(12000)};
    const redirect = await qr(base+'/login',{...options,method:'POST',body:'fixture',headers:{Cookie:'fixture=ok'}});
    assert.equal(redirect.status,302);
    assert.equal(redirect.headers.get('location'),'/approved');
    assert.deepEqual(redirect.headers.getSetCookie(),['first=1','second=2']);
    assert.equal(received.length,1);
    assert.equal(received[0].headers.cookie,'fixture=ok');

    const request = new Request(base,{headers:{range:'bytes=5-',cookie:'private',authorization:'private'},signal:options.signal});
    for (const status of [301,302,303,307,308]) {
      const result = await streamMedia('https://aqqmusic.tc.qq.com/'+status,request,'audio',
        (url,init)=>musicRequest(profile,base+new URL(url).pathname,init),'qq');
      assert.equal(result.status,206);
      assert.equal(result.headers.get('content-range'),'bytes 5-8/9');
      assert.equal(await result.text(),'test');
      assert.deepEqual(received.slice(-2).map(x=>x.path),['/'+status,'/media']);
    }
    for (const {headers} of received.slice(1)) {
      assert.equal(headers.range,'bytes=5-');
      assert.equal(headers.cookie,undefined);
      assert.equal(headers.authorization,undefined);
    }
    const ctrl = new AbortController();
    const ticket = {source:'qq',url:'https://aqqmusic.tc.qq.com/stall',backup:'https://mock.stream.qqmusic.qq.com/media',
      controller:new AbortController()};
    const switched = await onlineStream(ticket, request, (url,init)=>musicRequest(profile,base+new URL(url).pathname,init),500);
    assert.equal(await switched.text(),'test');
    assert.deepEqual(received.slice(-2).map(x=>x.path),['/stall','/media']);
    assert.equal(received.at(-1).headers.range,'bytes=5-');
    assert.equal(received.at(-1).headers.cookie,undefined);
    const pending = await musicRequest(profile,base+'/pending',{...options,signal:ctrl.signal});
    const bytes = pending.text();
    ctrl.abort();
    await assert.rejects(bytes);

    // Only the temporary test partition uses this local proxy. Nothing is forwarded.
    await profile.setProxy({mode:'fixed_servers',proxyRules:'127.0.0.1:'+port,proxyBypassRules:'<-loopback>'});
    const proxied = await musicRequest(profile,base+'/via-proxy',options);
    assert.equal(await proxied.text(),'proxy');
    await profile.setProxy({mode:'fixed_servers',proxyRules:'socks5://127.0.0.1:'+port,proxyBypassRules:'<-loopback>'});
    assert.match(await profile.resolveProxy(base),/^SOCKS5 /);
    const before = received.length;
    await assert.rejects(musicRequest(profile,base+'/no-direct',options));
    assert.ok(socks);
    assert.equal(received.length,before,'代理失败时不能自行直连');
    await profile.setProxy({mode:'fixed_servers',proxyRules:'http=socks5://127.0.0.1:'+port+',http://127.0.0.1:'+port,proxyBypassRules:'<-loopback>'});
    const fallback = await musicRequest(profile,base+'/fallback',options);
    assert.equal(await fallback.text(),'proxy');
    console.log('音乐网络通过 · 手动跳转、登录响应、分段读取、取消、分区代理');
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
