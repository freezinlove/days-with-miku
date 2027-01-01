import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, powerMonitor, screen } from 'electron';
import { request } from '../dist/client.js';
import { slotFor } from '../web/pet/keyboard.js';

// Run the ordinary server with its existing clock seam, in the disposable
// check profile. Never shorten outreach intervals in production.
export async function preparePet() {
  const child=spawn(process.execPath,['--input-type=module','-e',`
    import { loadConfig } from './dist/config.js';
    import { startServer } from './dist/server.js';
    let offset=0;
    const app=await startServer(loadConfig(),undefined,()=>Date.now()+offset);
    process.on('message', ms=>{offset+=ms; app.work.backgroundTick();});
    process.on('disconnect',()=>app.close());
    process.send('ready');
  `],{env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,stdio:['ignore','ignore','inherit','ipc']});
  await new Promise((resolve,reject)=>{
    child.once('message',resolve);
    child.once('error',reject);
    child.once('exit',code=>reject(Error('测试服务提前退出 '+code)));
  });
  return ms=>child.send(ms);
}

export async function checkPet(room,capture,advanceClock,trayMenu) {
  // The main desktop suite uses 100%, which masks fractional DPI rounding.
  for (const scale of [1.25,1.5,1.75]) {
    const {stdout}=await promisify(execFile)(process.execPath,[
      '--force-device-scale-factor='+scale,'--user-data-dir='+join(app.getPath('userData'),'pet-'+scale),
      'scripts/check-pet-window.mjs',
    ],{windowsHide:true,timeout:30000});
    console.log(stdout.trim());
  }
  app.on('browser-window-created',(_,w)=>{
    w.webContents.on('console-message', e=>{ if (e.level==='error') console.error('fufu',e.message,e.lineNumber); });
  });
  const read=js=>room.webContents.executeJavaScript(js);
  const click=s=>read(`document.querySelector('${s}').click()`);
  const trayClick=id=>trayMenu().getMenuItemById(id).click(undefined,room);
  function checkTray(enabled,hidden=false) {
    const items=trayMenu().items.filter(item=>item.type!=='separator');
    assert.deepEqual(items.map(item=>item.label),[
      '打开 Days with Miku','失去焦点时暂停音乐',enabled?'关闭 fufu':'启用 fufu',
      ...(enabled?[hidden?'恢复显示 fufu':'本次隐藏 fufu']:[]),'退出',
    ]);
    assert(!items.some(item=>item.submenu));
  }
  const other=()=>BrowserWindow.getAllWindows().find(w=>w!==room && w.webContents.getURL()==='miku://pet/index.html');
  const until=async (predicate,label)=>{
    const end=Date.now()+20000;
    while (!await predicate()) {
      if (Date.now()>end) throw Error('等待超时 '+label);
      await delay(60);
    }
  };
  const take=async (w,name)=>{
    if (!process.env.MIKU_CHECK_SHOTS) return;
    const shot=await w.webContents.capturePage();
    writeFileSync(join(process.env.MIKU_CHECK_SHOTS,name+'.png'),shot.toPNG());
  };
  const next=async ()=>{
    await until(()=>other()?.isVisible(),'fufu 显示');
    const w=other();
    assert.equal(w.isFocused(),false);
    assert(w.isAlwaysOnTop());
    assert.equal(w.webContents.getURL(),'miku://pet/index.html');
    assert.equal(await w.webContents.executeJavaScript('typeof window.miku'), 'undefined');
    await until(()=>w.webContents.executeJavaScript('document.querySelector("canvas").width===Math.round(document.querySelector("canvas").clientWidth*devicePixelRatio)'),'高清画布');
    await until(()=>w.webContents.executeJavaScript("getComputedStyle(document.body).opacity==='1'"),'淡入');
    assert.equal(await read('miku.pet.settings().then(s=>s.unavailable)'),false);
    return w;
  };
  room.focus();
  await until(()=>read('document.querySelectorAll("#stream .say").length===3'),'初见结束');
  await read("miku.prefs.set({trayHint:true})");
  await click('[data-open=settings]');
  await click('[data-page=pet]');
  await until(()=>read("!!document.querySelector('[data-pet=petEnabled]')"),'设置');
  assert(await read('miku.pet.settings().then(s=>s.enabled && s.preview)'));
  checkTray(true);
  await click('[data-pet=petEnabled]');
  await until(()=>read('miku.pet.settings().then(s=>!s.enabled)'),'关闭 fufu');
  checkTray(false);
  trayClick('pet-enabled');
  await until(()=>read("document.querySelector('.pet-sample').style.aspectRatio!==''"),'试用');
  checkTray(true);
  const previewWidth=()=>read("document.querySelector('.pet-sample').clientWidth");
  const original=await previewWidth();
  await read(`{const el=document.querySelector('[data-pet-scale]');el.focus();el.value=134;el.dispatchEvent(new Event('input'))}`);
  assert(Math.abs(await previewWidth()-original*134/100)<2);
  const scale=()=>read('miku.pet.settings().then(s=>s.scale)');
  assert.equal(await scale(),100);
  await read("document.querySelector('[data-pet-scale]').dispatchEvent(new Event('change'))");
  await until(async()=>await scale()===134,'缩放保存');
  const saved=JSON.parse(readFileSync(join(app.getPath('userData'),'desktop.json'),'utf8'));
  assert.equal(saved.petScale,134);
  await read('miku.prefs.set({petPosition:{x:25,y:30,width:280,height:291}})');
  await click('[data-pet-position]');
  await until(()=>read('miku.prefs.get().then(p=>p.petPosition===null)'),'位置单独重置');
  assert.equal(await scale(),134);
  await click('[data-pet-reset]');
  await until(async()=>await scale()===100 && await previewWidth()===original,'缩放重置');
  assert.equal(await read('miku.pet.settings().then(s=>s.input)'),false);
  await read("document.querySelector('.pet-sample').scrollIntoView({block:'center'})");
  await delay(280);
  await capture('pet-settings');
  await click('#ws [data-nav=close]');
  room.focus();
  await read("document.querySelector('#chat-open').click();document.querySelector('#input').value='保留这份草稿'");
  const together = async () => (await request(process.env.MIKU_HOME,'/activity?year='+new Date().getFullYear())).togetherTotalMs;
  await until(async ()=>(await together())>0, '房间开始计时');
  await until(()=>room.isFocused() && !other(), '聚焦房间后收起 fufu');
  // Keep foreground ownership in this test process while minimizing the room.
  const away=new BrowserWindow({width:400,height:300,skipTaskbar:true,show:false});
  room.once('closed',()=>{ if (!away.isDestroyed()) away.destroy(); });
  try {
    await away.loadURL('about:blank');
    away.show();
    away.focus();
    await until(()=>other()?.isVisible(),'失焦显示');
    assert(room.isVisible() && !room.isMinimized() && away.isFocused());
    room.focus();
    await until(()=>!other(),'聚焦收起');
    away.focus();
    await until(()=>away.isFocused(),'最小化前切到辅助窗口');
  } catch(error) { away.destroy(); throw error; }
  room.minimize();
  const mini=await next();
  await take(mini,'idle');
  const view=js=>mini.webContents.executeJavaScript(js);
  const before=mini.getBounds();
  assert.equal(await view("document.querySelector('canvas').clientWidth"),209);
  const point={x:Math.round(before.width/2),y:before.height-80,button:'left',clickCount:1};
  mini.webContents.sendInputEvent({type:'mouseDown',...point});
  await until(()=>view("!!document.querySelector('.pet-stars')"),'按下立即冒星');
  await delay(145);
  await take(mini,'pat');
  mini.webContents.sendInputEvent({type:'mouseUp',...point});
  await until(()=>view("!document.querySelector('.pet-stars')"),'特效自行回收');
  mini.webContents.send('pet:letter',{badge:'99+',text:'一条足够长的消息，用来验收 fufu 调整大小时的文字和信封位置。'});
  await delay(420);
  for (const percent of [50,75,125,150,200,100]) {
    await read(`miku.prefs.set({petScale:${percent}})`);
    const width=Math.round(209*percent/100);
    await until(()=>view(`document.querySelector('canvas').clientWidth===${width}`),'调整 fufu '+percent);
    const bounds=mini.getBounds();
    assert.equal(bounds.x+bounds.width,before.x+before.width);
    assert.equal(bounds.y+bounds.height,before.y+before.height);
    assert(await view(`['canvas','#count b','#mail'].every(selector=>{
      const el=document.querySelector(selector),r=el.getBoundingClientRect();
      return r.width>0 && r.left>=0 && r.top>=0 && r.right<=innerWidth && r.bottom<=innerHeight+1;
    }) && document.elementFromPoint(1,1)?.closest('button')==null &&
      parseFloat(getComputedStyle(document.querySelector('#mail')).fontSize)>=13`));
    await delay(90);
    await take(mini,'size-'+percent);
  }
  mini.webContents.send('pet:letter',{badge:'0',text:''});
  await delay(300);
  console.log('滑条预览、保存与重置、六档缩放及来信边界通过');
  const pixels=()=>mini.webContents.executeJavaScript('document.querySelector("canvas").toDataURL()');
  const idle=await pixels();
  const chord=[slotFor('KeyW'),slotFor('KeyD')];
  mini.webContents.send('pet:frame',[.7,.25,chord,chord,false,1,1,1]);
  await until(async ()=>(await pixels())!==idle,'按键动画');
  await delay(250);
  const pressed=await pixels();
  await take(mini,'chord');
  mini.webContents.send('pet:frame',[-.8,-.2,[],[],false,0,0,0]);
  await delay(450);
  assert.notEqual(await pixels(),pressed);
  await take(mini,'release');
  const full=new BrowserWindow({...screen.getDisplayMatching(mini.getBounds()).bounds, frame:false, show:false,
    backgroundColor:'#233841',skipTaskbar:true});
  try {
    await full.loadURL('data:text/html,<title>fufu fullscreen check</title><body style="background:%23233841;color:white">fufu fullscreen check</body>');
    full.show();
    full.setFullScreen(true);
    await until(()=>full.isFullScreen(),'进入全屏');
    // Windows can reassign focus during the fullscreen transition.
    await delay(200);
    full.focus();
    const hwnd=w=>w.getNativeWindowHandle().readBigUInt64LE().toString();
    const run=promisify(execFile);
    // Electron can report focus before Windows gives the fixture the foreground.
    const foreground=async()=> (await run('python',['-I','-B','-S','-c',`
import ctypes as c, sys
from ctypes import wintypes as w
user=c.WinDLL('user32')
user.GetForegroundWindow.restype=w.HWND
window=w.HWND(int(sys.argv[1]))
user.SetForegroundWindow(window)
print(int(user.GetForegroundWindow()==window.value))
`,hwnd(full)],{windowsHide:true,encoding:'utf8'})).stdout.trim()==='1';
    await until(foreground,'全屏测试窗口取得系统焦点');
    async function checkAbove(window) {
      // Wait past the old 400 ms hide interval. Visibility alone doesn't establish stacking order.
      await delay(800);
      const {stdout}=await run('python',['-I','-B','-S','-c',`
import ctypes as c, sys
from ctypes import wintypes as w
user=c.WinDLL('user32')
user.GetForegroundWindow.restype=w.HWND
pet,full=map(int,sys.argv[1:])
order=[]
@c.WINFUNCTYPE(w.BOOL,w.HWND,w.LPARAM)
def visit(hwnd,_):
    if hwnd in (pet,full):
        order.append(hwnd)
    return len(order)<2
user.EnumWindows(visit,0)
print(int(user.GetForegroundWindow()==full),int(order==[pet,full]))
`,hwnd(window),hwnd(full)],{windowsHide:true,encoding:'utf8'});
      assert.equal(stdout.trim(),'1 1','全屏窗口保有系统焦点，fufu 在它上方');
      assert(window.isVisible() && window.isAlwaysOnTop());
    }
    await checkAbove(mini);
    const beforeKey=await pixels();
    mini.webContents.send('pet:frame',[.7,.25,chord,chord,false,1,1,1]);
    await until(async ()=>(await pixels())!==beforeKey,'全屏时键鼠动画');
    mini.webContents.send('pet:frame',[0,0,[],[],false,0,0,0]);
    powerMonitor.emit('suspend');
    await until(()=>!other(),'休眠时收起 fufu');
    powerMonitor.emit('resume');
    await checkAbove(await next());
    // Keep the room open, return to it to change mute, then switch back to fullscreen.
    const prefsPath=join(app.getPath('userData'),'desktop.json');
    const beforeHide=readFileSync(prefsPath,'utf8');
    trayClick('pet-hidden');
    await until(()=>!other(),'全屏时从托盘隐藏');
    checkTray(true,true);
    assert.equal(readFileSync(prefsPath,'utf8'),beforeHide,'本次隐藏不写入偏好');
    room.restore();
    room.focus();
    await until(()=>room.isFocused(),'返回房间');
    await click('[data-open=settings]');
    await click('[data-page=general]');
    await until(()=>read("!!document.querySelector('[data-mute-away]')"),'静音开关');
    await click('[data-mute-away]');
    await until(()=>trayMenu().getMenuItemById('mute-away').checked,'设置同步托盘');
    await click('[data-page=pet]');
    await until(()=>read("document.querySelector('[data-pet-hint]')?.textContent.includes('本次已隐藏')"),'设置同步临时隐藏');
    await click('#ws [data-nav=close]');
    full.focus();
    await until(foreground,'重新切至全屏');
    await delay(500);
    assert(!other(),'改静音再切回全屏不应重现');
    powerMonitor.emit('lock-screen');
    powerMonitor.emit('unlock-screen');
    powerMonitor.emit('suspend');
    powerMonitor.emit('resume');
    room.minimize();
    await delay(500);
    assert(!other(),'锁屏、休眠、最小化不应取消隐藏');
    checkTray(true,true);
    trayClick('pet-hidden');
    checkTray(true);
    assert(trayMenu().getMenuItemById('mute-away').checked);
    await checkAbove(await next());
    trayClick('mute-away');
    trayClick('pet-hidden');
    await until(()=>!other(),'关闭前再次隐藏');
    trayClick('pet-enabled');
    checkTray(false);
    assert.equal(JSON.parse(readFileSync(prefsPath,'utf8')).petEnabled,false);
    trayClick('pet-enabled');
    checkTray(true);
    await next();
    console.log('托盘一级菜单、临时隐藏、切换失焦静音、全屏恢复及重新启用通过');
    console.log('全屏前后出现均置顶、保持前台焦点和键鼠动画通过');
  } finally { full.destroy(); away.focus(); }
  await until(()=>other()?.isVisible(),'退出全屏');
  room.restore();
  room.focus();
  await until(()=>!other(),'还原');
  room.close();
  const pet=await next();
  const inspect=js=>pet.webContents.executeJavaScript(js);
  await take(pet,'classic');
  pet.webContents.send('pet:frame',[.35,.15,chord,chord,false,2,2,-1]);
  await delay(220);
  await take(pet,'classic-down');
  const long='做完啦，一起看看吧？这是一条应该只显示一行的长消息，剩余部分用省略号显示。';
  let answer='第一封信\n\n'+long;
  const relay=createServer((req,res)=>{
    req.resume();
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end('data: '+JSON.stringify({choices:[{index:0,delta:{role:'assistant',content:answer},finish_reason:'stop'}]})+'\n\ndata: [DONE]\n\n');
  });
  await new Promise(done=>relay.listen(0,'127.0.0.1',done));
  try {
    const home=process.env.MIKU_HOME;
    const {id}=await request(home,'/connections/test-and-save',{api:'openai-completions',name:'fufu 测试',
      catalog:[],baseUrl:'http://127.0.0.1:'+relay.address().port+'/v1',apiKey:'fixture',models:['fixture'],testModel:'fixture'});
    await request(home,'/desktop-model',{role:'companion',provider:id,id:'fixture'});
    await request(home,'/own-time',{level:'off'});
    await request(home,'/messages',{text:'测试桌面来信'});
    const dot="document.querySelector('#chat-open .badge').textContent";
    const label="document.querySelector('#count b').textContent";
    const message="document.querySelector('#mail .current').textContent";
    await until(()=>inspect(message+"==='第一封信'"),'第一条原文');
    const first=Date.now();
    assert.equal(await read(dot),'1');
    assert.equal(await inspect(label),'1');
    await take(pet,'first');
    await until(async ()=>(await inspect(message))===long,'下一条覆盖');
    const interval=Date.now()-first;
    assert(interval>=1200);
    console.log('原文逐条替换，间隔',interval,'ms');
    assert.equal(await read(dot),'2');
    assert.equal(await inspect(label),'2');
    assert(await inspect(`(()=>{const el=document.querySelector('#mail .current'),s=getComputedStyle(el);
      return el.scrollWidth>el.clientWidth && s.whiteSpace==='nowrap' && s.textOverflow==='ellipsis'})()`));
    await take(pet,'letter');
    await until(()=>inspect("document.querySelector('#mail').hidden"),'收起预览');
    assert.equal(await inspect("document.querySelector('#count b').textContent"),'2');
    await inspect("document.querySelector('#count').click()");
    await until(()=>!other() && room.isVisible() && read("document.body.matches('.chat-full') && document.querySelector('#chat-open .badge').textContent==='0'"),'回房已读');
    assert.equal(await read("document.querySelector('#input').value"),'保留这份草稿');
    await read("document.querySelector('#input').value=''; document.querySelector('#input').dispatchEvent(new Event('input'))");
    room.close();
    const again=await next();
    await until(()=>read("document.body.classList.contains('away')"),'房间离场');
    const before=await together();
    answer='窗边那朵花开啦。';
    advanceClock(95*60000);
    await until(async ()=>(await again.webContents.executeJavaScript(message))===answer,'后台日常主动来信');
    assert.equal((await request(home,'/snapshot')).runs.at(-1).trigger,'outreach');
    assert((await together())-before >= 95*60000);
    await take(again,'preview');
    console.log('主动来信、点击信封回房及草稿保留通过');
    powerMonitor.emit('lock-screen');
    await until(()=>!other(),'锁屏');
    powerMonitor.emit('unlock-screen');
    const unlocked=await next();
    assert(await unlocked.webContents.executeJavaScript("document.querySelector('#mail').hidden"));
    assert.equal(await unlocked.webContents.executeJavaScript(label),await read(dot));
    await read("miku.prefs.set({petPreview:false})");
    const privatePet=await next();
    answer='不在桌面上展示这条消息';
    await request(home,'/messages',{text:'只显示信封'});
    await until(()=>privatePet.webContents.executeJavaScript(label+"==='2'"),'隐藏正文仍同步未读');
    assert.equal(await privatePet.webContents.executeJavaScript(message),'');
    advanceClock(86*60000);
    await until(async ()=>(await together())-before >= 181*60000, 'fufu 累计超过三小时');
    const elapsed=(await together())-before;
    assert(elapsed<182*60000,'房间与 fufu 切换不重复累计');
    answer='回来啦，坐一会儿吧。';
    await privatePet.webContents.executeJavaScript("document.querySelector('#count').click()");
    await until(()=>!other() && room.isVisible() && room.isFocused() && read("!document.hidden && document.hasFocus()"),'信封回房并聚焦');
    // Advance the existing virtual clock after the focus IPC reaches the backend.
    await delay(250);
    advanceClock(5500);
    await until(async ()=>(await request(home,'/snapshot')).runs.some(r=>r.trigger==='greeting' && r.result===answer),'fufu 陪伴后的回房问候');
    console.log('fufu 累计 181 分钟、点击回房和久别问候通过');
    away.destroy();
    await read("miku.prefs.set({petEnabled:false})");
    await until(()=>!other(),'关闭');
    room.show();
    room.focus();
    await until(()=>read("!document.hidden && !document.body.classList.contains('away') && document.hasFocus()"),'回房完成');
    await delay(350);
  } finally {relay.closeAllConnections();relay.close();}
}
