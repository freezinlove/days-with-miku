// Isolated desktop test. Replace only the community client and CDN, never use a real account.
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { session } from 'electron';
import { checkMusicRequest } from './check-music-request.mjs';

export function installFixture() {
  registerHooks({ resolve(specifier, context, next) {
    if (specifier === './qq-login.js' && context.parentURL.endsWith('/desktop/music-library.js'))
      return {url:import.meta.url,shortCircuit:true};
    if (specifier === './netease-api.js' && context.parentURL.endsWith('/desktop/music-netease.js'))
      return { url:import.meta.url, shortCircuit:true };
    return next(specifier, context);
  } });
}

let polls = 0, libraryStarted = false;
const verify = Promise.withResolvers();
const firstLibrary = Promise.withResolvers();
let blockImport, waitForNext, expireAt, brokenSong, offlineSong, deniedSong;
let preparingNext = false;
const trackRequests = [];
export function neteaseApi() {
  return {
    stop() {},
    async call(method, args) {
      if (expireAt === method) return {body:{code:301}};
      switch (method) {
        case 'login_qr_key': return {body:{data:{unikey:'mock'}}};
        case 'login_qr_create': return {body:{data:{qrimg:'data:image/svg+xml,' +
          encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><text x="20" y="62">TEST ONLY</text></svg>')}}};
        case 'login_qr_check': return {body:{code:++polls === 1 ? 802 : 803},cookie:['MUSIC_U=fixture-only; HttpOnly']};
        case 'login_status':
          await verify.promise;
          return {body:{data:{profile:{userId:7,nickname:'房间试听'}}}};
        case 'user_playlist':
          libraryStarted = true;
          await firstLibrary.promise;
          return {body:{code:200, playlist:[{ id:10, name:'喜欢的音乐', trackCount:3, userId:7 },
          { id:11, name:'收藏的长歌单 · 用来检查窄窗口中歌单名称的截断', trackCount:3, userId:8 },
          ...Array.from({length:85}, (_,i) => ({ id:12+i, name:'测试歌单 ' + (i + 1), trackCount:1500, userId:7 }))]}};
        case 'playlist_detail':
          return {body:{code:200, playlist:{ id:args.id, name:'喜欢的音乐',
          trackCount:3, trackIds:[{id:5},{id:6},{id:7}],tracks:[] }}};
        case 'song_detail':
          if (blockImport) await blockImport.promise;
          return {body:{code:200, songs:[5,6,7].map(id => ({
            id, name:id === 7 ? '长曲名测试 · 星空下的夏夜与远方的灯火（演奏版）' : '试听测试 ' + id, ar:[{ name:'测试歌手' }], al:{ picUrl:'https://fixture.music.126.net/cover'+id },
          }))}};
        case 'song_url_v1':
          assert.equal(args.crypto, 'weapi');
          trackRequests.push(args.id);
          if (args.id === '7') {
            preparingNext = true;
            if (waitForNext) await waitForNext.promise;
            else await wait(600);
          }
          return {body:{code:200,data:[{id:args.id,code:200,freeTrialInfo:args.id === '5' ? {} : null,
            url:'https://fixture.music.126.net/' + args.id}]}};
        default: throw Error('Unexpected method ' + method);
      }
    },
  };
}

// Keep the official web sign-in out of offline runs; exercise the real QQ
// adapter and both media partitions against deterministic responses.
export function qqLogin(signal, method) {
  assert.ok(['qq','wx'].includes(method));
  let step=0;
  const image='data:image/svg+xml,'+encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><text x="20" y="62">TEST '+method+'</text></svg>');
  return {image,async poll() {
    signal.throwIfAborted();
    if (step++===0) return 'confirm';
    if (step===2) return 'authorized';
    return {uid:'q7',name:'QQ 音乐用户',cookie:{qm_keyst:'fixture-only'}};
  }};
}

function tone() {
  const bytes = Buffer.alloc(44 + 8000 * 2 * 12);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length-8,4);
  bytes.write('WAVEfmt ',8);
  bytes.writeUInt32LE(16,16);
  bytes.writeUInt16LE(1,20);
  bytes.writeUInt16LE(1,22);
  bytes.writeUInt32LE(8000,24);
  bytes.writeUInt32LE(16000,28);
  bytes.writeUInt16LE(2,32);
  bytes.writeUInt16LE(16,34);
  bytes.write('data',36);
  bytes.writeUInt32LE(bytes.length-44,40);
  for (let i=44;i<bytes.length;i+=2) bytes.writeInt16LE(Math.round(16000*Math.sin(i*.1)),i);
  return bytes;
}

export async function checkNetease(win, capture) {
  await checkMusicRequest();
  const connections=new Set();
  for (const name of ['qq-api','qq-media','netease-media'])
    session.fromPartition('miku-'+name,{cache:!name.endsWith('-api')}).preconnect=({url})=>connections.add(url);
  const page = win.webContents, read = code => page.executeJavaScript(code, true);
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  async function until(expression) {
    for (let i=0; i<180; i++) {
      if (await read(expression)) return;
      await wait(80);
    }
    throw Error('超时 ' + expression + ' / ' + await read(`JSON.stringify([document.querySelector('[data-cloud-note]')?.textContent, mikuCheck.music().index, mikuCheck.music().playing, mikuCheck.music().playbackError,window.testAudio?.readyState, window.testAudio?.error?.message])`) + ' / ' + requests);
  }
  const audio = tone(), requests = [];
  let holdAudio;
  session.fromPartition('miku-netease-media').protocol.handle('https', async req => {
    const path = new URL(req.url).pathname;
    requests.push(path);
    if (path === offlineSong) return new Response(null,{status:503});
    if (path === deniedSong) return new Response(null,{status:403});
    if (path === brokenSong) return new Response('invalid',{headers:{'content-type':'audio/wav'}});
    if (path === '/cover6') {
      if (requests.filter(p=>p===path).length===1) return new Response(null,{status:503});
      const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
      return new Response(png,{headers:{'content-type':'image/png'}});
    }
    if (path.startsWith('/cover')) return new Response(null,{status:404});
    if (holdAudio?.path === path) await holdAudio.promise;
    const range = req.headers.get('range');
    const start = Number(/bytes=(\d+)-/.exec(range)?.[1] ?? 0);
    const headers = { 'content-type':'audio/wav', 'content-length':String(audio.length-start), 'accept-ranges':'bytes' };
    if (range) headers['content-range'] = 'bytes ' + start + '-' + (audio.length-1) + '/' + audio.length;
    return new Response(audio.subarray(start),{ status:range ? 206 : 200, headers });
  });
  const qqTransfers = [];
  // Synthetic silent MPEG-1 Layer III frames. Match the mislabelled
  // range response from QQ without contacting a real media host.
  const silent = Buffer.alloc(417 * 620);
  for (let i = 0; i < silent.length; i += 417) silent.set([0xff,0xfb,0x90,0],i);
  let authorizations = 0, qqOffline = false;
  let qqSongs = [5,6,7], qqCatalogRequests = 0, holdCatalog, failCatalog = false, holdDetail, partial = false;
  session.fromPartition('miku-qq-api').protocol.handle('https',async req=>{
    const path = new URL(req.url).pathname;
    if (path.endsWith('fcg_get_profile_homepage.fcg')) return Response.json({code:0,data:{creator:{nick:'测试 QQ'}}});
    if (path.endsWith('fcg_user_created_diss')) {
      qqCatalogRequests++;
      if (holdCatalog) await holdCatalog.promise;
      if (failCatalog) return new Response(null,{status:503});
      return Response.json({code:0,data:{disslist:[
        {dirid:201,song_cnt:1},{tid:10,diss_name:'QQ 自建',song_cnt:qqSongs.length}]}});
    }
    if (path.endsWith('fcg_get_profile_order_asset.fcg')) return Response.json({code:0,data:{cdlist:[{dissid:22,dissname:'QQ 收藏',songnum:3}]}});
    const {method,param}=(await req.json()).req_0;
    if (method === 'CgiGetVkey' && param.songmid[0] === 'Key6') authorizations++;
    if (method==='CgiGetDiss' && holdDetail) await holdDetail.promise;
    if (method==='CgiGetDiss' && partial) return Response.json({code:0,req_0:{code:0,data:{songlist:[]}}});
    const songs = param.dirid===201 ? [5] : qqSongs;
    const data = method==='CgiGetDiss' ? {total_song_num:songs.length,dirinfo:{title:'QQ 自建'},songlist:songs.map(i=>({
      mid:'Key'+i,file:{media_mid:'File'+i},name:'QQ 曲目 '+i,singer:[{name:'QQ 歌手'}],pay:{pay_play:i===5?1:0},
    }))} : {sip:['http://aqqmusic.tc.qq.com/','https://test.stream.qqmusic.qq.com/'],midurlinfo:[{songmid:param.songmid[0],
      result:param.songmid[0]==='Key5'?104003:0,purl:param.songmid[0]==='Key5'?'':param.filename[0]}]};
    return Response.json({code:0,req_0:{code:0,data}});
  });
  session.fromPartition('miku-qq-media').protocol.handle('https',req=>{
    assert.equal(req.headers.get('cookie'),null);
    assert.match(new URL(req.url).pathname,/^\/M500File[67]\.mp3$/);
    qqTransfers.push(new URL(req.url).hostname);
    if (qqOffline) return new Response(null,{status:503});
    if (qqTransfers.length === 1) return new Response(null,{status:401});
    if (new URL(req.url).pathname === '/M500File6.mp3') {
      const start = Number(/^bytes=(\d+)-/.exec(req.headers.get('range'))?.[1] || 0);
      return new Response(silent.subarray(start),{status:206,headers:{
        'Content-Type':'application/x-www-form-urlencoded',
        'Content-Range':'bytes '+start+'-'+(silent.length-1)+'/'+silent.length,
        'Content-Length':String(silent.length-start),'Accept-Ranges':'bytes',
      }});
    }
    return new Response(audio,{headers:{'content-type':'audio/wav'}});
  });
  page.setAudioMuted(true);
  win.setContentSize(960,540);
  await read(`(() => {
    window.playedAt = 0;
    const get = AnalyserNode.prototype.getByteFrequencyData;
    AnalyserNode.prototype.getByteFrequencyData = function(out) {
      get.call(this,out);
      if(mikuCheck.music().online && out.some(x => x > 10)) window.signalSeen = true;
    };
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function() {
      if(this.src.includes('/netease/audio/') || this.src.includes('/qq/audio/') || this.src.includes('/kugou/audio/')) {
        window.testAudio=this;
        if (!this.observed) {
          this.observed=true;
          this.addEventListener('playing',()=>{window.playedAt=performance.now()});
        }
      }
      return play.call(this);
    };
  })()`);
  async function checkPlayerWidth() {
    assert.ok(await read(`(() => {
      const row = document.getElementById('music');
      const title = row.querySelector('.tt b');
      if (row.querySelector('.tt span') || row.querySelector('.tt').textContent !== title.textContent) return false;
      const layout = () => [...row.querySelectorAll('.bar,.ctl button')].map(node => {
        const r = node.getBoundingClientRect(); return [r.left, r.right, r.width];
      }).flat().join(',');
      const before = layout();
      const original = title.textContent;
      try {
        const range = document.createRange();
        for (const quote of ['’','‘']) {
          title.textContent='Don'+quote+'t';
          range.setStart(title.firstChild,3);
          range.setEnd(title.firstChild,4);
          if (range.getBoundingClientRect().width >= parseFloat(getComputedStyle(title).fontSize)*.5) return false;
        }
        title.textContent='雨';
        if (before!==layout() || title.scrollWidth>title.clientWidth) return false;
        title.textContent='夜晚的路灯与漫长的夏日'.repeat(8);
        return before===layout() && title.clientWidth===title.parentElement.clientWidth &&
          title.scrollWidth>title.clientWidth && getComputedStyle(title).textOverflow==='ellipsis';
      } finally { title.textContent=original; }
    })()`), '右上角只有曲名，弯撇号使用窄字形，宽度固定，溢出显示省略号');
  }
  await click('[data-open=settings]');
  await until("!!document.querySelector('[data-page=playlists]')");
  await click('[data-page=playlists]');
  await until("!!document.querySelector('[data-login]')");
  await checkPlayerWidth();
  await click('[data-login]');
  await until("!!document.querySelector('.music-qr[data-state=waiting] img')?.naturalWidth");
  await click('#ws [data-nav=back]');
  await until("!document.querySelector('.music-step') && document.activeElement.matches('[data-login]')");
  await click('[data-login]');
  await until("!!document.querySelector('.music-qr[data-state=waiting] img')?.naturalWidth");
  await wait(450);
  async function checkPanel() {
    assert.ok(await read(`(() => {
      const view = document.querySelector('#ws .set .pg>.music-step');
      if (!view || document.querySelector('dialog[open]')) return false;
      const panel = view.parentElement.getBoundingClientRect(), rect = view.getBoundingClientRect();
      return rect.x >= panel.x && rect.right <= panel.right+1 && rect.y >= panel.y-1 && rect.bottom <= panel.bottom+1 &&
        view.scrollWidth <= view.clientWidth+1 && document.querySelector('#ws [data-nav=back]').checkVisibility();
    })()`), '音乐操作应在设置面板中完成');
  }
  await checkPanel();
  await capture('netease-login');
  const qrRect = () => read("document.querySelector('.music-qr').getBoundingClientRect().toJSON()");
  const initial = await qrRect();
  await until("!!document.querySelector('.music-qr[data-state=confirm]')");
  await wait(210);
  assert.equal(await read("getComputedStyle(document.querySelector('.music-qr img')).opacity"),'0');
  await capture('netease-confirm');
  await until("!!document.querySelector('.music-qr[data-state=authorized] .spin')");
  await wait(420);
  assert.deepEqual(await qrRect(),initial);
  assert.equal(await read('miku.music.account().then(a=>a.signedIn)'),false);
  assert.ok(await read("document.querySelector('[data-cloud-note]').textContent.includes('授权成功')"));
  await capture('netease-authorized');
  verify.resolve();
  await until("!!document.querySelector('.music-qr[data-state=success]')");
  assert.deepEqual(await qrRect(),initial);
  await wait(150);
  assert.ok(libraryStarted, '成功反馈期间已开始加载歌单');
  await capture('netease-success');
  await until("!!document.querySelector('.album-placeholder') && document.querySelector('[data-refresh-library]').ariaBusy==='true'");
  await wait(260);
  assert.ok(await read("document.querySelector('[data-refresh-library] .i').checkVisibility({visibilityProperty:true})"));
  await capture('netease-library-loading');
  firstLibrary.resolve();
  await until("document.querySelectorAll('.cloud-albums label').length===87");
  await click('.cloud-albums input');
  await wait(360);
  assert.ok(await read(`(() => {
    const box=document.querySelector('.cloud-check input:checked').getBoundingClientRect();
    const tick=document.querySelector('.cloud-check input:checked+.i').getBoundingClientRect();
    return Math.abs(box.x+box.width/2-tick.x-tick.width/2)<.5 && Math.abs(box.y+box.height/2-tick.y-tick.height/2)<.5;
  })()`));
  await capture('netease-library');
  page.setZoomFactor(1.25);
  await wait(350);
  await checkPanel();
  await checkPlayerWidth();
  await capture('netease-zoom');
  assert.ok(await read(`(() => {
    const list = document.querySelector('.cloud-albums');
    const add = document.querySelector('.music-picker [data-add]');
    return list.scrollHeight > list.clientHeight && list.clientHeight > 80 && add.getBoundingClientRect().bottom<=innerHeight;
  })()`));
  assert.ok(await read(`['.music-picker','.music-picker .cloud-albums'].every(q=>{
    const el=document.querySelector(q);
    return el.clientWidth+1>=el.scrollWidth && el.getBoundingClientRect().bottom<=innerHeight;
  })`));
  page.setZoomFactor(1);
  await wait(200);
  blockImport = Promise.withResolvers();
  await click('[data-add]');
  await until("document.querySelector('[data-cloud-note]').textContent==='正在读取 0 / 3 首'");
  assert.equal(await read("document.querySelector('.music-picker [data-cancel]').textContent"),'停止导入');
  assert.equal(await read("document.querySelector('.cloud-albums label small').textContent"),'0 / 3 首');
  await click('.music-picker [data-cancel]');
  await until("!document.querySelector('.music-picker')");
  blockImport.resolve();
  blockImport = undefined;
  await wait(300);
  assert.equal(await read('mikuCheck.music().playlists.length'),1,'取消导入不应提交');
  await click('[data-add-menu]');
  await click('[data-library]');
  await until("!!document.querySelector('.cloud-albums input')");
  await click('.cloud-albums input');
  await click('[data-add]');
  await until('mikuCheck.music().playlists.length === 2');
  await click('[data-album]:last-child [data-select-album]');
  await until("mikuCheck.music().activeFile==='netease-song:6' && window.testAudio?.currentTime > .4");
  assert.ok(requests.includes('/6') && !requests.includes('/5'));
  assert.equal(await read('mikuCheck.music().tracks[0].reason'),'仅试听');
  await until('mikuCheck.music().artwork?.width===320');
  assert.equal(requests.filter(p=>p==='/cover6').length,2,'临时封面错误仅重试一次');
  await click('[data-m=pp]');
  await until('!mikuCheck.music().playing');
  await read("miku.music.edit('refresh',mikuCheck.music().folder)");
  await wait(200);
  assert.equal(await read('mikuCheck.music().playing'),false);
  await click('[data-m=pp]');
  await until('mikuCheck.music().playing');
  await click('[data-m=next]');
  await until('mikuCheck.music().pending');
  await click('[data-m=prev]');
  await wait(1000);
  assert.equal(await read('mikuCheck.music().index'),1);
  assert.ok(!requests.includes('/7'));
  await click('[data-playback-mode=repeat]');
  await until("mikuCheck.music().playbackMode==='repeat'");
  await read('testAudio.currentTime=testAudio.duration-.1');
  await until("mikuCheck.music().playing && testAudio.currentTime > .3 && testAudio.currentTime < 2");
  await click('[data-playback-mode=order]');
  await until("mikuCheck.music().playbackMode==='order'");
  async function nextLatency() {
    await read("window.playedAt=0;window.clickedAt=performance.now();document.querySelector('[data-m=next]').click()");
    await until("mikuCheck.music().index===2 && mikuCheck.music().playing && window.playedAt>window.clickedAt");
    return Math.round(await read("window.playedAt-window.clickedAt"));
  }
  const cold=await nextLatency();
  await click('[data-m=prev]');
  await until("mikuCheck.music().index===1 && mikuCheck.music().playing && testAudio.currentTime>2.8");
  const warm=await nextLatency();
  console.log('固定 600ms 选曲延迟，未预载 / 已预载（ms）',cold,warm);
  assert.ok(warm<cold, '已预载曲目不再等待解析');
  await capture('netease-long-title');
  await read('testAudio.currentTime=testAudio.duration-.1');
  await until("mikuCheck.music().index===1 && mikuCheck.music().playing");
  await until("window.signalSeen===true");
  win.setContentSize(1350,800);
  await wait(500);
  await capture('netease-playing');
  win.setContentSize(1800,1013);
  await wait(480);
  await checkPlayerWidth();
  await capture('netease-wide');
  for (const active of [false,true]) {
    const pos = await read(`(() => {
      const r = document.querySelector('.album-choice[aria-current=${active}]').getBoundingClientRect();
      return { x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2) };
    })()`);
    page.sendInputEvent({type:'mouseMove', ...pos});
    await until(`!!document.querySelector('.album-choice[aria-current=${active}]:hover')`);
    await wait(300);
    assert.ok(await read(`(() => {
      const selected = document.querySelector('.album-choice[aria-current=true]'), regular = document.querySelector('.album-choice[aria-current=false]');
      const css = el => getComputedStyle(el);
      const clear = 'rgba(0, 0, 0, 0)';
      return [selected,regular].every(b => css(b).backgroundColor===clear) &&
        css(selected.parentElement).backgroundColor===css(document.querySelector('.set nav [aria-current=page]')).backgroundColor &&
        css(regular.querySelector('.album-play')).color===css(regular.matches(':hover') ? regular : document.querySelector('[data-add-menu]')).color &&
        css(regular.parentElement).backgroundColor ${active ? '===' : '!=='} clear;
    })()`), '歌单整行统一着色，播放控件沿用纸面按钮文字色');
    await capture(active ? 'netease-current-hover' : 'netease-hover');
  }
  await click('[data-add-menu]');
  await wait(250);
  await capture('netease-add');
  await click('[data-share]');
  await until("!!document.querySelector('.music-picker')");
  await wait(250);
  await checkPanel();
  await capture('netease-share');
  blockImport = Promise.withResolvers();
  await read("const linkField=document.querySelector('.music-picker input');linkField.value='https://music.163.com/#/playlist?id=11';linkField.dispatchEvent(new Event('input'))");
  await click('.music-picker [data-add]');
  await until("document.querySelector('[data-cloud-note]').textContent==='正在读取 0 / 3 首'");
  page.sendInputEvent({type:'keyDown',keyCode:'Escape'});
  page.sendInputEvent({type:'keyUp',keyCode:'Escape'});
  await until("!document.querySelector('.music-picker') && document.activeElement.matches('[data-add-menu]')");
  blockImport.resolve();
  blockImport = undefined;
  await click('[data-add-menu]');
  await click('[data-library]');
  await until("!!document.querySelector('.cloud-albums input:disabled')");
  await wait(280);
  await checkPanel();
  await capture('netease-library-wide');
  await read(`document.querySelector('.music-picker input[type=search]').value='长歌单';
    document.querySelector('.music-picker input[type=search]').dispatchEvent(new Event('input'))`);
  assert.equal(await read("document.querySelectorAll('.cloud-albums label:not([hidden])').length"),1);
  await click('#ws [data-nav=back]');
  await until("!document.querySelector('.music-picker')");
  await click('#ws [data-nav=close]');
  await until("document.querySelector('#ws').hidden");
  await read('mikuCheck.openCrt()');
  await until("mikuCheck.shot()==='crt' && mikuCheck.scene().camera.arrived");
  async function crtPoint(field, value) {
    const point = await read(`(() => {
      for (let y=12;y<innerHeight;y+=9) for (let x=20;x<innerWidth;x+=9)
        if (mikuCheck.crtHit(x,y)?.[${JSON.stringify(field)}]===${value}) return {x,y};
    })()`);
    assert.ok(point, 'CRT 应保留选歌界面 ' + field + ' ' + value);
    page.sendInputEvent({type:'mouseMove',...point});
    for (const type of ['mouseDown','mouseUp']) page.sendInputEvent({type,...point,button:'left',clickCount:1});
  }
  await wait(300);
  await capture('netease-crt');
  await crtPoint('playlist',-1);
  await until('!mikuCheck.music().online && mikuCheck.music().playing && !mikuCheck.music().pending');
  await crtPoint('track',2);
  await until('mikuCheck.music().index===2 && !mikuCheck.music().pending');
  await crtPoint('playlist',1);
  await until("mikuCheck.music().activeFile==='netease-song:6' && mikuCheck.music().playing");
  // A stream ticket can arrive long before the first audio bytes.
  async function slowTrack(index, path, cancel) {
    const before = requests.length;
    holdAudio = {path, ...Promise.withResolvers()};
    try {
      await crtPoint('track',index);
      for (let i=0; i<100 && !requests.slice(before).includes(path); i++) await wait(50);
      assert.ok(requests.slice(before).includes(path), '应已取得地址并请求音频');
      await wait(600);
      assert.deepEqual(await read(`(() => {
        const {pending,playing,activeFile}=mikuCheck.music();
        return {pending,playing,activeFile,spinner:!!document.querySelector('#music.connecting'),
          action:document.querySelector('#music .pp').getAttribute('aria-label')};
      })()`), {pending:true,playing:true,activeFile:'netease-song:6',spinner:true,action:'暂停'}, '加载时保留旧歌和暂停控制');
      assert.ok(await read("document.querySelector('#music .tt').textContent.includes('正在加载') && document.querySelector('#music .tt').textContent.includes(mikuCheck.music().activeTitle)"));
      await capture('music-switching');
      if (cancel) await click('[data-m=pp]');
    } finally {
      holdAudio.resolve();
      holdAudio = undefined;
    }
  }
  await slowTrack(2,'/7',true);
  await until("!mikuCheck.music().pending && !mikuCheck.music().playing && testAudio.paused && !document.querySelector('#music.connecting')");
  assert.equal(await read('mikuCheck.music().activeFile'),'netease-song:7','暂停后可完成交接但不能自己响起');
  await crtPoint('track',2);
  await until("mikuCheck.music().playing && testAudio.currentTime>.2");
  await read('mikuCheck.leaveCrt()');
  await click('[data-open=settings]');
  await until("!!document.querySelector('[data-page=playlists]')");
  await click('[data-page=playlists]');
  await until("!!document.querySelector('[data-logout]')?.checkVisibility()");
  const cloudRow = '[data-album]:last-child';
  await click(cloudRow+' [data-album-menu]');
  await click(cloudRow+' [data-rename]');
  await read("document.querySelector('.album-name').value='未提交的名称'");
  await read("miku.music.edit('refresh',mikuCheck.music().folder)");
  await wait(200);
  assert.equal(await read("document.activeElement.matches('.album-name') && document.activeElement.value"), '未提交的名称');
  await read("document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");

  // Flush a refresh while a click is taking over a still-loading prefetch.
  const playB = async () => {
    if (await read("mikuCheck.music().online && mikuCheck.music().index===2")) {
      await read("testAudio.currentTime=0");
      await click('[data-m=prev]');
      await until("mikuCheck.music().activeFile==='netease-song:6' && !mikuCheck.music().pending");
    }
    await read("testAudio.currentTime=0");
    await click('[data-playback-mode=repeat]');
    await until("mikuCheck.music().playbackMode==='repeat'");
    await click('[data-album]:first-child [data-select-album]');
    await until('!mikuCheck.music().online && !mikuCheck.music().pending');
    await click(cloudRow+' [data-select-album]');
    await until("mikuCheck.music().activeFolder==='netease:10' && !mikuCheck.music().pending");
    if (await read('mikuCheck.music().index===2')) {
      await read("testAudio.currentTime=0");
      await click('[data-m=prev]');
    }
    await until("mikuCheck.music().activeFile==='netease-song:6' && testAudio.currentTime>.1");
    await click('[data-playback-mode=order]');
    await until("mikuCheck.music().playbackMode==='order'");
  };
  preparingNext = false;
  waitForNext = Promise.withResolvers();
  await playB();
  for (let i=0;i<100 && !preparingNext;i++) await wait(60);
  assert.ok(preparingNext);
  await click('[data-m=next]');
  await until('mikuCheck.music().pending');
  await read("miku.music.edit('refresh',mikuCheck.music().folder)");
  await wait(200);
  waitForNext.resolve();
  waitForNext = undefined;
  await until("mikuCheck.music().index===2 && testAudio.currentTime>2");
  assert.equal(await read("fetch(testAudio.src,{headers:{Range:'bytes=10-'}}).then(r=>r.status)"),206);
  assert.ok(await read("mikuCheck.music().tracks[2].artist==='测试歌手' && !document.querySelector('#music').textContent.includes('测试歌手')"));

  await playB();
  brokenSong='/7';
  await click('[data-m=next]');
  await until('mikuCheck.music().index===1 && mikuCheck.music().playing && !mikuCheck.music().playbackError');
  brokenSong=undefined;
  await playB();
  offlineSong='/7';
  const start=trackRequests.length;
  await click('[data-m=next]');
  await until('!!mikuCheck.music().playbackError');
  assert.deepEqual(trackRequests.slice(start),['7','7'],'网络故障只重试当前歌曲一次');
  offlineSong=undefined;
  deniedSong='/7';
  const deniedStart=trackRequests.length;
  assert.ok(await read("mikuCheck.music().playing && mikuCheck.music().activeFile==='netease-song:6'"));
  await click('#music .tt b');
  await until("mikuCheck.music().playbackError==='网易云音乐拒绝了播放请求，点击重试'");
  assert.deepEqual(trackRequests.slice(deniedStart),['7'],'音频拒绝不会变成网络超时或自动重新授权');
  deniedSong=undefined;
  await click('#music .tt b');
  await until("mikuCheck.music().activeFile==='netease-song:7' && mikuCheck.music().playing");

  // Expiration is a separate account event, even if a local album is playing.
  await click('[data-album]:first-child [data-select-album]');
  await until('!mikuCheck.music().online');
  expireAt='playlist_detail';
  await read("miku.music.edit('refresh','netease:10').catch(()=>{})");
  await until("document.querySelector('[data-login]').checkVisibility()");
  async function reauthorize(){
    expireAt=undefined;
    await click('[data-login]');
    await until("!!document.querySelector('.cloud-albums input')");
    await click('.music-picker [data-cancel]');
  }
  await reauthorize();
  await playB();
  expireAt='song_url_v1';
  await until("document.querySelector('[data-login]').checkVisibility()");
  assert.ok(await read("mikuCheck.music().index===1 && mikuCheck.music().playing && testAudio.currentTime>=1.5"));
  await click('[data-m=pp]');
  await until('testAudio.paused');
  const when=await read('testAudio.currentTime');
  await reauthorize();
  assert.ok(await read("mikuCheck.music().index===1 && !mikuCheck.music().playing"));
  assert.equal(await read('testAudio.currentTime'),when);
  await click('[data-logout]');
  await until("!!document.querySelector('.music-logout')");
  await wait(200);
  await checkPanel();
  await click('[data-confirm-logout]');
  await until("!mikuCheck.music().online && mikuCheck.music().playlists.length===1");
  assert.equal(await read('miku.music.account().then(a=>a.signedIn)'),false);
  console.log('网易云模拟服务通过 · 扫码、歌单、试听跳过、音频信号、刷新与暂停、快速切歌、循环、连播、退出');

  await reauthorize();
  await click('[data-add-menu]');
  await click('[data-library=netease]');
  await until("!!document.querySelector('.cloud-albums input')");
  await click('.cloud-albums input');
  await click('[data-add]');
  await until("mikuCheck.music().playlists.some(p=>p.folder==='netease:10')");
  const select = async key => {
    await click('[data-album="'+key+'"] [data-select-album]');
    await until('mikuCheck.music().activeFolder==='+JSON.stringify(key)+' && !mikuCheck.music().pending');
    await until('mikuCheck.music().activeFolder==='+JSON.stringify(key)+' && mikuCheck.music().playing && !mikuCheck.music().pending && testAudio.currentTime>.15');
  };
  await select('netease:10');
  const neteaseSrc=await read('testAudio.src');
  await click('[data-login=qq]');
  await until("!!document.querySelector('.music-qr[data-state=waiting] img')?.naturalWidth");
  assert.ok(await read("document.querySelector('[data-qr-method=qq]').getAttribute('aria-pressed')==='true'"));
  await click('[data-qr-method=wx]');
  await until("!!document.querySelector('.music-qr[data-state=waiting] img')?.naturalWidth && document.querySelector('[data-cloud-note]').textContent.includes('微信')");
  await checkPanel();
  await wait(200);
  await capture('qq-qr-wechat');
  await until("!!document.querySelector('.music-qr[data-state=confirm]')");
  await until("!!document.querySelector('.cloud-albums input[value=liked]')");
  assert.equal(await read("document.querySelectorAll('.cloud-albums input').length"),3);
  await until("document.querySelector('[data-source=qq] [data-account]').textContent==='测试 QQ'");
  await checkPanel();
  await click('.cloud-albums input[value="10"]');
  await read("document.querySelector('.cloud-search input').value='自建'; document.querySelector('.cloud-search input').dispatchEvent(new Event('input'))");
  holdCatalog = Promise.withResolvers();
  const beforeRefresh = qqCatalogRequests;
  await read("document.querySelector('.cloud-search input').focus()");
  page.sendInputEvent({type:'keyDown',keyCode:'Tab'});
  page.sendInputEvent({type:'keyUp',keyCode:'Tab'});
  await until("document.activeElement.matches('[data-refresh-library]')");
  for (const type of ['keyDown','char','keyUp']) page.sendInputEvent({type,keyCode:'Enter'});
  await until("document.querySelector('[data-refresh-library]').ariaBusy==='true' && document.querySelector('[data-add]').disabled");
  await click('[data-refresh-library]');
  assert.ok(await read("document.querySelector('.cloud-albums input:checked').checkVisibility()"));
  failCatalog = true;
  holdCatalog.resolve();
  await until("!!document.querySelector('[data-cloud-note].bad')");
  assert.equal(qqCatalogRequests,beforeRefresh+1);
  failCatalog = false;
  await click('[data-refresh-library]');
  await until("!document.querySelector('[data-add]').disabled && !document.querySelector('[data-cloud-note].bad')");
  assert.ok(await read("document.activeElement.matches('[data-refresh-library]')"));
  assert.equal(await read("document.querySelector('.cloud-search input').value"),'自建');
  assert.equal(await read("document.querySelectorAll('.cloud-albums label:not([hidden]) input:checked').length"),1);
  await click('[data-add]');
  await until("mikuCheck.music().playlists.some(p=>p.folder==='qq:10')");
  assert.equal(await read('testAudio.src'),neteaseSrc);
  await capture('both-music-accounts');
  await select('qq:10');
  await until("mikuCheck.music().index===1 && mikuCheck.music().tracks[0].reason==='暂不可用'");
  assert.ok(await read("testAudio.src.includes('/qq/audio/') && mikuCheck.music().tracks[1].artist==='QQ 歌手'"));
  assert.deepEqual(qqTransfers.slice(0,2),['aqqmusic.tc.qq.com','test.stream.qqmusic.qq.com']);
  assert.equal(authorizations,1);
  const sought=await read("fetch(testAudio.src,{headers:{Range:'bytes=417-'}}).then(async r=>[r.status,r.headers.get('content-type'),(await r.arrayBuffer()).byteLength])");
  assert.deepEqual(sought,[206,'audio/mpeg',silent.length-417]);
  console.log('QQ 音乐通过 · 单次授权、主线路 401 自动切换、误标 MP3 实际起播及非零分段续读');
  const originalSrc = await read('testAudio.src');
  holdDetail = Promise.withResolvers();
  qqSongs = [5,6,7,8];
  await click('[data-add-menu]'); await click('[data-library=qq]');
  await until("document.querySelector('.cloud-albums label:has(input[value=\"10\"]) small')?.textContent.includes('4 首')");
  await click('.music-picker [data-cancel]');
  assert.equal(await read('mikuCheck.music().tracks.length'),3);
  const sync = "document.querySelector('[data-album=\"qq:10\"] .album-sync')";
  await until(sync+".dataset.state==='loading'");
  partial = true;
  holdDetail.resolve();
  await until(sync+".dataset.state==='failed' && "+sync+".checkVisibility()");
  assert.equal(await read('mikuCheck.music().tracks.length'),3);
  assert.equal(await read('testAudio.src'),originalSrc);
  partial = false;
  await click('[data-album="qq:10"] [data-album-menu]');
  await click('[data-album="qq:10"] [data-refresh-album]');
  await until("mikuCheck.music().tracks.length===4 && document.querySelector('[data-album=\"qq:10\"] [data-count]').textContent==='4 首'");
  await until(sync+'.hidden');
  qqSongs = [5,6,7,9];
  await click('[data-refresh-all]');
  await until("mikuCheck.music().tracks.at(-1).file==='qq-song:Key9' && document.querySelector('[data-refresh-all]').ariaBusy==='false'");
  assert.equal(await read('testAudio.src'),originalSrc);
  assert.ok(await read('mikuCheck.music().playing'));
  qqSongs = [5,6,7];
  await click('[data-refresh-all]');
  await until("mikuCheck.music().tracks.length===3 && document.querySelector('[data-refresh-all]').ariaBusy==='false'");
  await click('#ws [data-nav=close]');
  await until("document.querySelector('#ws').hidden");
  await read('mikuCheck.openCrt()');
  await until("mikuCheck.shot()==='crt' && mikuCheck.scene().camera.arrived");
  await wait(300);
  await crtPoint('playlist',-1);
  await until("mikuCheck.music().activeFolder==='netease:10' && testAudio.src.includes('/netease/audio/')");
  await crtPoint('playlist',1);
  await until("mikuCheck.music().activeFolder==='qq:10' && testAudio.src.includes('/qq/audio/') && mikuCheck.music().playing");
  await crtPoint('track',2);
  await until("mikuCheck.music().activeFile==='qq-song:Key7' && mikuCheck.music().playing");
  await crtPoint('track',1);
  await until("mikuCheck.music().activeFile==='qq-song:Key6' && mikuCheck.music().playing");
  await read('mikuCheck.leaveCrt()');
  await click('[data-open=settings]');
  await until("!!document.querySelector('[data-page=playlists]')");
  await click('[data-page=playlists]');
  await until("!!document.querySelector('[data-logout=netease]')?.checkVisibility()");
  // Exercise KuGou's real adapter, including account routing and paging.
  const collection = 'collection_3_7_2_0';
  const kgSongs = Array.from({length:100},(_,i)=>i+1);
  let kgPolls = 0, kgInvalid = true, kgHold, kgOverlap = false;
  const kgMedia = [], kgOffsets = [], kgRequests = [];
  const secondPage=Promise.withResolvers();
  const kgProfile=session.fromPartition('miku-kugou-api');
  const kgMediaProfile=session.fromPartition('miku-kugou-media');
  const warmHosts=new Set();
  const slowMusic=process.argv.includes('--slow-music');
  kgMediaProfile.preconnect=({url})=>warmHosts.add(url);
  let kgCatalogs=0, warmed=false, partialImport=true, collectionReads=0;
  kgProfile.preconnect=({url})=>{warmed=url==='https://gateway.kugou.com'};
  kgProfile.protocol.handle('https', async req=>{
    const {pathname,searchParams:q} = new URL(req.url);
    const ok = data=>Response.json({status:1,error_code:0,data});
    if (pathname==='/v2/qrcode') return ok({qrcode:'testkey123456789',
      qrcode_img:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='});
    if (pathname==='/v2/get_userinfo_qrcode') return ok(++kgPolls===1 ? {status:2} :
      {status:4,userid:7,nickname:'测试酷狗',token:'fixture-only'});
    assert.equal(q.get('token'),'fixture-only');
    if (pathname==='/v7/get_all_list') {
      kgCatalogs++;
      const liked={name:'默认收藏',global_collection_id:collection,is_def:2,count:kgSongs.length,list_create_userid:7};
      if (kgOverlap) return ok({list_count:2,info:[liked,liked]});
      return ok({list_count:2,info:[liked,
        {name:'酷狗收藏',global_collection_id:'collection_3_8_3_0',count:3,list_create_userid:8}]});
    }
    if (pathname==='/pubsongs/v2/get_other_list_file_nofilt') {
      const offset=Number(q.get('begin_idx'));
      const size=Math.min(60,Number(q.get('pagesize')));
      if (q.get('global_collection_id')!==collection) {
        collectionReads++;
        return ok({begin_idx:offset,count:3,list_info:{global_collection_id:partialImport ? collection : 'collection_3_8_3_0',
          name:'酷狗收藏',count:3,list_ver:1},
          songs:[1,2,3].map(i=>({name:'收藏 '+i,fileid:i,hash:String(i).padStart(32,'0')}))});
      }
      kgOffsets.push([offset,size]);
      if (offset===60) await secondPage.promise;
      return ok({begin_idx:offset,count:kgSongs.length,
        list_info:offset ? {} : {global_collection_id:collection,is_def:2,name:'默认收藏',count:kgSongs.length,list_ver:9},
        songs:partialImport && offset ? [] : kgSongs.slice(offset,offset+size).map(i=>i===3 ? {fileid:i,shield:1} :
          {fileid:i,hash:String(i).padStart(32,'0'),name:'酷狗歌手 - 歌曲 '+i})});
    }
    assert.equal(pathname,'/v5/url');
    const hash=q.get('hash');
    kgRequests.push(Number(hash));
    if (kgInvalid) return Response.json({});
    if (kgHold) {
      await kgHold.promise;
      return Response.json({status:0,error_code:20018});
    }
    if ([4,7,8].includes(Number(hash))) return Response.json({status:2,hash,priv_status:0,need_vip:Number(hash)===7});
    if (slowMusic && Number(hash)===2) await wait(13700);
    return Response.json({status:1,hash,is_free_part:Number(hash)===1?1:0,url:['http://fsandroid.tx.kugou.com/'+Number(hash)],
      backupUrl:['http://fsmobile.kugou.com/'+Number(hash)]});
  });
  kgMediaProfile.protocol.handle('https', async req=>{
    assert.equal(req.headers.get('cookie'),null);
    assert.equal(new URL(req.url).protocol,'https:');
    if (new URL(req.url).hostname==='fsandroid.tx.kugou.com') return new Response(null,{status:503});
    assert.equal(new URL(req.url).hostname,'fsmobile.kugou.com');
    kgMedia.push(new URL(req.url).pathname);
    if (slowMusic && new URL(req.url).pathname==='/2') await wait(6550);
    return new Response(audio,{headers:{'Content-Type':'audio/wav'}});
  });
  win.setContentSize(960,540);
  page.setZoomFactor(1.25);
  await click('[data-add-menu]'); await click('[data-library=kugou]');
  await until("!!document.querySelector('.music-qr[data-state=waiting] img')?.naturalWidth");
  assert.ok(await read("document.querySelector('[data-cloud-note]').textContent.includes('酷狗音乐 App')"));
  await checkPanel();
  await capture('kugou-login');
  await until("document.querySelectorAll('.cloud-albums input').length===2");
  await checkPanel();
  assert.ok(warmed);
  await click('.music-picker [data-cancel]');
  await click('[data-add-menu]'); await click('[data-library=kugou]');
  await until("document.querySelectorAll('.cloud-albums input').length===2");
  assert.equal(kgCatalogs,1,'重新打开酷狗选择页时复用最近列表');
  await click('.cloud-albums input');
  kgOverlap=true;
  await click('[data-refresh-library]');
  await until("!!document.querySelector('[data-cloud-note].bad')");
  assert.equal(await read("document.querySelectorAll('.cloud-albums input').length"),2);
  assert.ok(await read("document.querySelector('.cloud-albums input').checked"));
  kgOverlap=false;
  await click('[data-refresh-library]');
  await until("!document.querySelector('[data-add]').disabled && !document.querySelector('[data-cloud-note].bad')");
  assert.equal(kgCatalogs,3,'手动刷新每次都应发起请求');
  await click('.cloud-albums label:last-child input');
  await capture('kugou-library');
  await click('.music-picker [data-add]');
  await until("document.querySelector('.cloud-albums label small').textContent==='60 / 100 首'");
  await until("document.querySelector('[data-cloud-note]').textContent==='已处理 1 / 2 个歌单，1 个失败'");
  await checkPanel();
  await capture('music-import-progress');
  secondPage.resolve();
  await until("document.querySelector('[data-add]')?.textContent==='重试 1 个歌单' && !document.querySelector('[data-add]').disabled");
  assert.equal(await read("document.querySelector('.music-picker [data-cancel]').textContent"),'完成');
  assert.equal(await read("document.querySelectorAll('.cloud-albums input:disabled:checked').length"),1);
  assert.equal(await read("document.querySelector('.cloud-albums label small').textContent"),'未完整导入');
  assert.ok(await read("document.querySelector('[data-cloud-note]').textContent.includes('1 个未完整导入')"));
  await capture('music-partial-import');
  partialImport=false;
  await click('.music-picker [data-add]');
  await until("mikuCheck.music().playlists.length===5 && !document.querySelector('.music-step')");
  assert.equal(collectionReads,2);
  await read("miku.music.edit('remove','kugou:collection_3_8_3_0')");
  await until("mikuCheck.music().playlists.length===4 && !document.querySelector('.music-step')");
  assert.deepEqual(kgOffsets,[[0,60],[60,60]],'只重试完全失败的歌单');
  const savedKg='[data-album="kugou:'+collection+'"]';
  const savedRow='document.querySelector('+JSON.stringify(savedKg)+')';
  await until(savedRow+".querySelector('[data-count]').textContent==='60 / 100 首' && !"+savedRow+".querySelector('.album-partial').hidden");
  await read(savedRow+".scrollIntoView({block:'end'})");
  await checkPlayerWidth();
  await wait(300);
  await capture('music-incomplete-saved');
  partialImport=true;
  await click(savedKg+' [data-album-menu]');
  await click(savedKg+' [data-refresh-album]');
  await until(savedRow+".querySelector('.album-sync').dataset.state==='failed'");
  assert.equal(await read(savedRow+".querySelector('[data-count]').textContent"),'60 / 100 首');
  assert.ok(await read("document.querySelector('.music-shelf [data-note]').textContent.includes('已保留原有曲目')"));
  partialImport=false;
  await capture('three-music-accounts');
  page.setZoomFactor(1);
  await click('[data-album="kugou:'+collection+'"] [data-select-album]');
  await until("mikuCheck.music().playbackError==='酷狗音乐返回异常，点击重试'");
  assert.deepEqual(kgRequests,[1],'接口异常不应遍历整份歌单');
  assert.equal(await read("mikuCheck.music().tracks.filter(t=>t.reason).length"),0);
  kgInvalid=false;
  kgHold=Promise.withResolvers();
  await click('#music .tt b');
  for (let i=0;i<100 && kgRequests.length<2;i++) await wait(50);
  assert.deepEqual(kgRequests,[1,1]);
  assert.deepEqual([...warmHosts],['https://fsandroid.tx.kugou.com','https://fsmobile.kugou.com']);
  assert.deepEqual(kgMedia,[],'等待授权时只预连接，不应传输音频');
  await read("Promise.all([0,1,2,3].map(slot=>miku.music.cancelPrepare(slot,'stale-id')))");
  assert.ok(await read('mikuCheck.music().pending'),'旧请求的取消消息不得结束新的加载');
  assert.ok(await read("mikuCheck.music().activeFolder==='qq:10' && mikuCheck.music().playing"));
  await read("document.querySelector('[data-album^=\"kugou:\"]').scrollIntoView({block:'end'})");
  await wait(300);
  await capture('music-cross-platform');
  await click('[data-album="qq:10"] [data-select-album]');
  await until("!mikuCheck.music().pending && mikuCheck.music().folder==='qq:10'");
  // Wait for the main process to receive the preceding cancellation.
  await read("miku.music.account('kugou')");
  kgHold.resolve();
  kgHold=undefined;
  await wait(200);
  assert.ok(await read("miku.music.account('kugou').then(a=>a.signedIn)"),'取消后忽略迟到的登录失效结果');
  await click('[data-album="kugou:'+collection+'"] [data-select-album]');
  if (slowMusic) await wait(13700);
  await until("mikuCheck.music().activeFolder==='kugou:"+collection+"' && mikuCheck.music().playing && mikuCheck.music().tracks[0].reason==='仅试听'");
  assert.ok(await read("!mikuCheck.music().artwork"),'无图时使用项目的默认封面');
  warmHosts.clear();
  await read("window.dispatchEvent(new Event('online'))");
  await until("miku.music.account('kugou').then(info=>info.signedIn)");
  assert.ok(warmHosts.has('https://fsmobile.kugou.com'),'网络恢复不应受预连接冷却影响');
  if (slowMusic) {
    const duration=await read("performance.getEntriesByName('music:kugou')[0].duration");
    assert.ok(duration>=20000,'慢授权和首段音频缓冲分别计时');
    console.log('酷狗慢线路实际起播（模拟授权 13700ms、备用线路 6550ms）',Math.round(duration),'ms');
  }
  assert.ok(await read(`['netease','qq','kugou'].every(source=>{
    const entries=performance.getEntriesByName('music:'+source,'measure');
    const item=entries[0];
    return entries.length===1 && item.duration>=item.detail.prepareMs && item.detail.firstDataMs>=0;
  })`));
  assert.equal(await read("mikuCheck.music().tracks[1].artist"),'酷狗歌手');
  assert.ok(kgMedia.includes('/2') && !kgMedia.includes('/1'));
  await until("!!performance.getEntriesByName('music:kugou:network')[0]");
  assert.ok(await read("performance.getEntriesByName('music:kugou:network')[0].detail.alternate"));
  assert.ok(connections.has('https://u.y.qq.com') && connections.has('https://aqqmusic.tc.qq.com'));
  assert.equal(await read("mikuCheck.music().tracks.length"),60,'部分歌单可以正常播放');
  const beforeRefreshSrc=await read("testAudio.src");
  kgSongs.push(101);
  await click('[data-refresh-all]');
  await until("mikuCheck.music().tracks.length===101 && document.querySelector('[data-refresh-all]').ariaBusy==='false'");
  assert.equal(await read('testAudio.src'),beforeRefreshSrc,'补全歌单不应中断正在播放的曲目');
  assert.ok(await read(savedRow+".querySelector('.album-partial').hidden && "+savedRow+".querySelector('[data-count]').textContent==='101 首'"));
  await capture('music-incomplete-repaired');
  await until("testAudio.currentTime>1.6");
  for (let i=0;i<80 && !kgMedia.includes('/6');i++) await wait(50);
  assert.ok(kgMedia.includes('/5') && kgMedia.includes('/6') && !kgMedia.includes('/7'),'最多串行预载两首可用歌曲');
  assert.ok(await read("mikuCheck.music().tracks[2].blocked"));
  assert.equal(await read("mikuCheck.music().tracks[3].reason"),'权限受限');
  await click('[data-m=next]');
  await until('mikuCheck.music().index===4 && mikuCheck.music().playing && !mikuCheck.music().pending');
  assert.ok(!kgRequests.includes(3) && !kgMedia.includes('/3'),'不可用占位保留原位，不发起播放请求');
  assert.equal(kgRequests.filter(n=>n===4).length,1,'已明确不可用的预载项不应在下一首时重复请求');
  assert.equal(kgRequests.filter(n=>n===5).length,1,'下一首应复用已预载的歌曲');
  await until("mikuCheck.music().tracks[7].reason==='权限受限'");
  assert.equal(await read("mikuCheck.music().tracks[6].reason"),'需会员');
  await wait(600);
  assert.ok(!kgRequests.includes(9),'连续两首不可用后应停止后台探测');
  const retained=await read('testAudio.src'), savedTime=await read('testAudio.currentTime');
  await select('qq:10');
  await select('kugou:'+collection);
  assert.equal(await read('testAudio.src'),retained,'短时间切回不应重复授权');
  const returnedTime=await read('testAudio.currentTime');
  assert.ok(returnedTime>=savedTime-.1,'切回进度 '+returnedTime+' / '+savedTime);
  assert.equal(await read('mikuCheck.music().index'),4);
  await select('qq:10');
  await click('[data-logout=kugou]');await click('[data-confirm-logout]');
  await until("mikuCheck.music().playlists.length===3 && mikuCheck.music().playing");
  console.log('酷狗音乐模拟服务通过 · 三平台共存、扫码、分页复核、异常停止、取消、试听跳过、刷新、切歌和账号退出');
  const qqSrc=await read('testAudio.src');
  await click('[data-logout=netease]'); await click('[data-confirm-logout]');
  await until('mikuCheck.music().playlists.length===2');
  assert.ok(await read("mikuCheck.music().playing && mikuCheck.music().folder==='qq:10'"));
  assert.equal(await read('testAudio.src'),qqSrc);
  await click('[data-m=next]');
  await until("mikuCheck.music().playing && mikuCheck.music().index===2 && !mikuCheck.music().pending");
  await click('[data-add-menu]');await click('[data-share]');
  await read("document.querySelector('.music-picker input').value='123'; document.querySelector('.music-picker input').dispatchEvent(new Event('input'))");
  assert.ok(await read("document.querySelector('.music-picker [data-add]').disabled"));
  await click('[data-id-source=qq]');
  await click('.music-picker [data-add]');
  await until("mikuCheck.music().playlists.some(p=>p.folder==='qq:123')");
  // Both approved endpoints fail. Stop the spinner, don't request another
  // authorization in a loop, and recover only after an explicit retry.
  qqOffline = true;
  const before = qqTransfers.length;
  await click('[data-album="qq:123"] [data-select-album]');
  await until("mikuCheck.music().folder==='qq:123' && mikuCheck.music().playbackError==='QQ 音乐连接失败，点击重试'");
  await wait(480);
  assert.equal(qqTransfers.length,before+2);
  assert.ok(await read("!mikuCheck.music().pending && !document.querySelector('#music.connecting')"));
  qqOffline = false;
  await click('#music .tt b');
  await until("mikuCheck.music().activeFolder==='qq:123' && mikuCheck.music().playing && testAudio.currentTime>.15");
  await click('[data-add-menu]'); await click('[data-library=qq]');
  await until("!!document.querySelector('.cloud-albums input[value=liked]')");
  await click('.cloud-albums input[value=liked]'); await click('.music-picker [data-add]');
  await until("!!document.querySelector('[data-album=\"qq:liked\"]')");
  await click('[data-album="qq:liked"] [data-select-album]');
  await until("mikuCheck.music().tracks.length===1 && mikuCheck.music().playbackError==='这首歌暂不可用，点击重试'");
  const logs = readFileSync(join(process.env.MIKU_HOME,'server.log'),'utf8').split(/\r?\n/).filter(s=>s.startsWith('[music] '));
  assert.ok(logs.some(s=>s.includes('qq stream network 503')));
  assert.ok(logs.every(s=>/^\[music\] [\dT:Z.-]+ (qq|netease|kugou) (stream|prepare|preload|import|api|connect) [a-z]+ (\d{3}|-)( \d+ms)?$/.test(s)),
    '播放日志只记录时间、平台、阶段、分类和可用的响应码');
  await click('[data-logout=qq]');await click('[data-confirm-logout]');
  await until("!mikuCheck.music().online && mikuCheck.music().playlists.length===1");
  console.log('QQ 音乐模拟服务通过 · 账号、刷新失败与恢复、权限判断、播放、切歌、同 ID 隔离、另一平台退出、数字 ID');
}
