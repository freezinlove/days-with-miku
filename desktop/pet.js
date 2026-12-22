import { app, BrowserWindow, dialog, ipcMain, Menu, net, Notification, powerMonitor, screen, session } from 'electron';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { roomUnfocused } from './presence.js';

const root = fileURLToPath(new URL('../',import.meta.url));
const keyCount = JSON.parse(readFileSync(join(root,'web','pet','keys.json'),'utf8')).length;
const petURL = 'miku://pet/index.html';
const top = 92; // Space for one letter. Excluded from hit testing while empty.
const scales=[50,75,100,125,150,200];
const prefsForPet = p => ({
  enabled:p.petEnabled !== false, input:p.petInput !== false,
  preview:p.petPreview !== false,
  scale:Number.isInteger(p.petScale) ? Math.max(50,Math.min(200,p.petScale)) : 100,
});

function servePet() {
  const isolated = session.fromPartition('fufu');
  isolated.setPermissionRequestHandler((_page,_permission,done) => done(false));
  isolated.setPermissionCheckHandler(() => false);
  const files = new Set(['/index.html','/pet.css','/pet.js','/player.js','/keyboard.js',
    '/keys.json','/portrait.js','/desk.js','/letter.js','/stars.js','/director/pet.js']);
  isolated.protocol.handle('miku', request => {
    const {hostname,pathname} = new URL(request.url);
    if (hostname !== 'pet' || !files.has(pathname)) return new Response(null,{status:404});
    const file = join(root,'web',pathname.startsWith('/director/')?'':'pet',pathname);
    return net.fetch(pathToFileURL(file).href);
  });
  return isolated;
}

// Bound the IPC payload to display positions. Never accept text, commands or paths.
function frame(line) {
  if (line.length>1024) return;
  let data;
  try { data=JSON.parse(line); } catch { return; }
  if (!Array.isArray(data) || data.length!==8) return;
  const [x,y,held,hits,beat,buttons,pressed,wheel]=data;
  const slots = a => Array.isArray(a) && a.length<=keyCount && a.every(n=>Number.isInteger(n) && n>=0 && n<keyCount);
  if ([x,y].every(n=>Number.isFinite(n) && Math.abs(n)<=1) && slots(held) && slots(hits) &&
      typeof beat==='boolean' && [buttons,pressed].every(n=>Number.isInteger(n) && n>=0 && n<=31) &&
      [0,1,-1].includes(wheel)) return data;
}

function watchDesktop(input, visibility, accept, failed, inputFailed) {
  const python = app.isPackaged ? join(process.resourcesPath,'python','python.exe') : 'python';
  const child = spawn(python,['-I','-B','-S',join(root,'desktop','pet-input.py'),...(input ? ['--input'] : [])],{
    windowsHide:true, stdio:['pipe','pipe','ignore'], cwd:root,
    env:{SystemRoot:process.env.SystemRoot,Path:process.env.Path},
  });
  const lines = createInterface({input:child.stdout});
  let stopped=false;
  function stop() {
    if (stopped) return;
    stopped=true;
    lines.close();
    child.stdin.destroy();
    child.kill();
  }
  function fail() { if (!stopped) { stop(); failed(); } }
  child.stdin.on('error',fail);
  child.once('error',fail);
  child.once('close',fail);
  lines.on('line',line=>{
    if (stopped) return;
    if (line==='input-unavailable') return inputFailed();
    if (line==='true' || line==='false') return visibility(line==='true');
    const data=input && frame(line);
    if (data) accept(data);
    else fail();
  });
  return {stop, startInput() { if (input && !stopped) child.stdin.write('1'); }};
}

export function desktopPet(room, prefs, save, openRoom, reportVisible) {
  const isolated=servePet();
  let config=prefsForPet(prefs()), pet, timer, watcher, drag, shown=false, blocked=false;
  let locked=powerMonitor.getSystemIdleState(60)==='locked', asleep=false, paused=false, hidden=false;
  let badge='0', preview='', unavailable=false;
  let menu, starting=false, retries=0, startupTimer, surface;
  const recoveryDelays=[1000,3000,10000];
  function allowed() {
    return config.enabled && !paused && !locked && !asleep && !hidden &&
      !room.isDestroyed() && (!room.isVisible() || room.isMinimized() || roomUnfocused(room));
  }
  function visible(value) {
    starting=false;
    shown = value;
    reportVisible();
    const next=locked || asleep || blocked || (unavailable==='guard' && allowed()) ? 'private' : shown ? 'pet' : 'room';
    if (next==='private') preview='';
    if (next!==surface && !room.isDestroyed() && !room.webContents.isCrashed())
      room.webContents.send('pet:surface',next);
    surface=next;
  }
  function close(fade = false) {
    clearTimeout(timer);
    clearTimeout(startupTimer);
    menu?.closePopup(pet);
    watcher?.stop();
    watcher=drag=undefined;
    if (!config.enabled || !config.preview || paused || hidden) preview='';
    blocked=false;
    const w=pet;
    pet=undefined;
    const animate=fade && shown;
    visible(false);
    if (!w || w.isDestroyed()) return;
    if (animate && !w.webContents.isCrashed()) {
      w.setIgnoreMouseEvents(true);
      w.webContents.send('pet:display',null);
      setTimeout(()=>{ if (!w.isDestroyed()) w.destroy(); },150);
    } else w.destroy();
  }
  function position(saved,scale=config.scale) {
    const valid=saved && [saved.x,saved.y,saved.width,saved.height].every(Number.isSafeInteger);
    if (!valid) saved=undefined;
    const area=screen.getDisplayMatching(valid ? saved : room.getBounds()).workArea;
    const art=Math.max(1,Math.min(Math.round(209*scale/100),area.width,Math.floor((area.height-top)*1054/748)));
    // Small pets still need room for a legible letter and its bounce.
    const width=Math.min(area.width,Math.max(236,art));
    const height=top+Math.round(art*748/1054);
    const fit=(start,size,span,value)=> Math.max(start,Math.min(start+span-size,
      Number.isSafeInteger(value)?value:start+span-size-20));
    const x=fit(area.x,width,area.width,saved && saved.x+saved.width-width);
    const y=fit(area.y,height,area.height,saved && saved.y+saved.height-height);
    return {bounds:{x,y,width,height},art};
  }
  function displayLayout(art) {
    const {x,y}=screen.getCursorScreenPoint(), bounds=pet.getBounds();
    pet.setIgnoreMouseEvents(true,{forward:true});
    pet.webContents.send('pet:display',{x:x-bounds.x,y:y-bounds.y,art});
  }
  function resize(saved) {
    const {bounds,art}=position(saved);
    pet.setBounds(bounds);
    if (shown) displayLayout(art);
    return bounds;
  }
  function sendLetter() {
    if (shown) pet.webContents.send('pet:letter',{badge,text:preview});
  }
  function letter(label,text) {
    if (typeof label!=='string' || !/^(?:[0-9]{1,2}|99\+)$/.test(label) || typeof text!=='string') return;
    badge=label;
    // Cache only the current shared preview. Its owner clears it after six seconds.
    preview=config.enabled && config.preview && surface!=='private' && badge!=='0' ? text.slice(0,512) : '';
    sendLetter();
  }
  function sendSettings() {
    if (!room.isDestroyed() && !room.webContents.isCrashed())
      room.webContents.send('pet:settings',{...config,unavailable});
  }
  function create() {
    if (!allowed() || pet) { if (!pet) visible(false); return; }
    const window=pet=new BrowserWindow({
      ...position(prefs().petPosition).bounds, frame:false, transparent:true, show:false, hasShadow:false,
      resizable:false, focusable:false, skipTaskbar:true, alwaysOnTop:true, fullscreenable:false,
      webPreferences:{session:isolated, sandbox:true, contextIsolation:true, nodeIntegration:false,
        preload:join(root,'desktop','pet-preload.cjs')},
    });
    window.setMenu(null);
    const page=window.webContents;
    const started=Date.now();
    function fail() {
      if (pet!==window) return;
      if (Date.now()-started>30000) retries=0;
      unavailable='guard';
      close();
      sendSettings();
      if (allowed() && retries<recoveryDelays.length)
        timer=setTimeout(create,recoveryDelays[retries++]);
    }
    startupTimer=setTimeout(fail,5000);
    const hide=()=>{ if (window===pet && !blocked) { hidden=true;sync(); } };
    window.on('hide',hide);
    window.on('minimize',hide);
    page.setWindowOpenHandler(()=>({action:'deny'}));
    page.on('will-frame-navigate',event=>event.preventDefault());
    page.on('render-process-gone',fail);
    window.once('closed',()=>{if (window===pet) { pet=undefined; close(); }});
    // Wait for the first drawing and the frame/letter listeners. A compositor
    // ready-to-show event can precede async module and JSON imports.
    page.ipc.once('pet:ready',event=>{
      if (window!==pet || !allowed() || event.senderFrame!==page.mainFrame ||
          event.senderFrame?.url!==petURL) return;
      function display(suppress) {
        if (window!==pet || !allowed()) return;
        clearTimeout(startupTimer);
        if (unavailable==='guard') { unavailable=false; sendSettings(); }
        blocked=suppress;
        if (blocked) {
          menu?.closePopup(window);
          visible(false);
          drag=undefined;
          preview='';
          page.send('pet:display',null);
          window.hide();
          return;
        }
        if (shown) return;
        displayLayout(position(window.getBounds()).art);
        window.showInactive();
        visible(true);
        sendLetter();
        if (config.input && !unavailable && !prefs().petInputHint && Notification.isSupported()) {
          const hint=new Notification({title:'Fufu 已开启全局键鼠联动',silent:true,
            body:'桌宠可见时，输入密码也会触发动作。不会保存或上传输入。右键 Fufu 可暂停联动。'});
          hint.once('show',()=>update({petInputHint:true}));
          hint.show();
        }
        watcher?.startInput();
      }
      watcher=watchDesktop(config.input,display,data=>{
        if (window===pet && shown) page.send('pet:frame',data);
      },fail,()=>{
        if (window!==pet) return;
        unavailable='input';
        sendSettings();
        page.send('pet:frame',[0,0,[],[],false,0,0,0]);
      });
    });
    window.loadURL(petURL).catch(fail);
  }
  function sync() {
    clearTimeout(timer);
    if (allowed()) {
      if (!pet) {
        starting=true;
        retries=0;
        timer=setTimeout(create,room.isVisible() && !room.isMinimized() ? 200 : 40);
      }
    } else close(!locked && !asleep && !paused && !room.isDestroyed());
  }
  function configure(next) {
    const previous=config;
    config=prefsForPet(next);
    if (previous.enabled===config.enabled && previous.input===config.input && previous.preview===config.preview) {
      if (pet && previous.scale!==config.scale) resize(pet.getBounds());
      sendSettings();
      return;
    }
    unavailable=false;
    close();
    sendSettings();
    sync();
  }
  function update(values) {
    try { save(values); } catch { console.warn('无法保存桌宠偏好'); }
  }
  function disableInput() {
    // Stopping input must not depend on a successful preferences write.
    watcher?.stop();
    try { save({petInput:false}); }
    catch {
      dialog.showErrorBox('未能保存设置','本次联动已停止。下次启动时，请再次检查键鼠联动开关。');
    }
  }
  function restore() { hidden=false; sync(); }
  for (const name of ['hide','minimize','blur']) room.on(name,sync);
  for (const name of ['restore','show','focus']) room.on(name,restore);
  room.once('closed',()=>close());
  powerMonitor.on('lock-screen',()=>{ locked=true; sync(); });
  powerMonitor.on('unlock-screen',()=>{ locked=false; sync(); });
  powerMonitor.on('suspend',()=>{ asleep=true; sync(); });
  powerMonitor.on('resume',()=>{ asleep=false; sync(); });
  for (const event of ['display-removed','display-metrics-changed']) screen.on(event,()=>{
    if (pet) resize(pet.getBounds());
  });
  function listen(name,fn) {
    ipcMain.on(name,(event,value)=>{
      if (shown && pet && event.sender===pet.webContents && event.senderFrame===event.sender.mainFrame &&
          event.senderFrame?.url===petURL) fn(value);
    });
  }
  listen('pet:hit',hit=>{
    if (!drag && !menu && typeof hit==='boolean') pet.setIgnoreMouseEvents(!hit,{forward:true});
  });
  listen('pet:open',()=>openRoom(true));
  listen('pet:drag',phase=>{
    if (phase==='start') drag={bounds:pet.getBounds(),cursor:screen.getCursorScreenPoint()};
    if (!drag) return;
    if (phase==='move') {
      const {bounds,cursor}=drag, point=screen.getCursorScreenPoint();
      const x=bounds.x+point.x-cursor.x, y=bounds.y+point.y-cursor.y;
      if (Math.hypot(x-bounds.x,y-bounds.y)>4) drag.moved=true;
      pet.setPosition(x,y);
    }
    if (phase==='end') {
      const moved=drag.moved;
      drag=undefined;
      if (moved) update({petPosition:resize(pet.getBounds())});
    }
  });
  listen('pet:menu',()=>{
    if (menu) return;
    const owner=pet;
    const popup=menu=Menu.buildFromTemplate([
      {label:'打开 Days with Miku',click:()=>openRoom(false)},
      {label:'调整大小',submenu:[...new Set([...scales,config.scale])].sort((a,b)=>a-b).map(scale=>({
        label:scale+'%',type:'radio',checked:scale===config.scale,click:()=>{
          if (pet && scale!==config.scale) update({petScale:scale,petPosition:position(pet.getBounds(),scale).bounds});
        },
      }))},
      {label:'暂停键鼠联动',enabled:config.input,click:disableInput},
      {label:'这次先隐藏',click:()=>{hidden=true;sync();}},
    ]);
    // Windows needs a foreground owner to dismiss a native menu on outside click.
    const dismiss=()=>popup.closePopup(owner);
    owner.setFocusable(true);
    owner.focus();
    owner.once('blur',dismiss);
    popup.popup({window:owner,callback:()=>{
      owner.off('blur',dismiss);
      menu=undefined;
      if (owner.isDestroyed()) return;
      owner.setFocusable(false);
      if (owner===pet && shown) displayLayout(position(owner.getBounds()).art);
    }});
  });
  return {configure,letter,disableInput, state:()=>shown ? 'pet' : starting ? 'starting' : 'away',
    status:()=>({...config,unavailable}), pause(value) {paused=value;sync();},
    reset() {update({petPosition:null}); if (pet) resize();},
    hide() {hidden=true;sync();} };
}
