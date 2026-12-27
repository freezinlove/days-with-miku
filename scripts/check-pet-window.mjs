import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { app, BrowserWindow, Menu, protocol, screen } from 'electron';
import { desktopPet } from '../desktop/pet.js';

protocol.registerSchemesAsPrivileged([{scheme:'miku',privileges:{standard:true,secure:true,supportFetchAPI:true}}]);
async function until(check) {
  for (let i=0;i<250;i++) {
    if (await check()) return;
    await delay(20);
  }
  throw Error('fufu 窗口验收超时');
}

app.whenReady().then(async()=>{
  const room=new BrowserWindow({show:false});
  await room.loadURL('about:blank');
  const {workArea,scaleFactor}=screen.getPrimaryDisplay();
  assert.equal(scaleFactor,Number(app.commandLine.getSwitchValue('force-device-scale-factor')));
  // Odd dimensions make repeated native pixel rounding observable at 150% too.
  const start={x:workArea.x+81,y:workArea.y+81,width:261,height:277};
  const prefs={petInput:false,petScale:125,petPosition:start};
  const saved=[];
  const pet=desktopPet(room,()=>prefs,v=>saved.push(v.petPosition),()=>{},()=>{});
  pet.pause(false);
  await until(()=>pet.state()==='pet');
  const win=BrowserWindow.getAllWindows().find(w=>w!==room);
  const view=js=>win.webContents.executeJavaScript(js);
  const checkBounds=offset=>{
    const actual=win.getBounds();
    for (const key of ['x','y','width','height']) {
      const expected=start[key]+(['x','y'].includes(key)?offset:0);
      assert(Math.abs(actual[key]-expected)<=2,key+' '+actual[key]+' expected '+expected);
    }
  };
  for (let i=0;i<20;i++) {
    pet.configure({...prefs,petScale:150});
    pet.configure(prefs);
    let sample=0;
    screen.getCursorScreenPoint=()=>{
      const point=sample++===1 ? 240 : 300;
      return {x:point,y:point};
    };
    await view("fufu.drag('start'); fufu.drag('move'); fufu.drag('move'); fufu.drag('end')");
    await until(()=>saved.length===i+1);
    assert.deepEqual(saved[i],start);
  }
  let step=0;
  screen.getCursorScreenPoint=()=>{
    const point=300-Math.min(step++,64);
    return {x:point,y:point};
  };
  await view("fufu.drag('start'); for(let i=0;i<64;i++) fufu.drag('move')");
  await until(()=>step>=65);
  checkBounds(-64);
  // A display change cancels the drag and returns to the saved position.
  screen.emit('display-metrics-changed');
  screen.getCursorScreenPoint=()=>({x:310,y:310});
  await view("fufu.drag('move'); fufu.drag('end')");
  checkBounds(0);
  assert.equal(saved.length,20);
  // Squeeze into a temporary small screen, then restore through each display event.
  const matching=screen.getDisplayMatching;
  const small={x:workArea.x,y:workArea.y,width:300,height:300};
  for (const event of ['display-metrics-changed','display-added']) {
    screen.getDisplayMatching=()=>({bounds:small,workArea:small});
    screen.emit('display-removed');
    assert(win.getBounds().x<start.x-20,'小屏幕应挤压 fufu');
    screen.getDisplayMatching=matching;
    screen.emit(event);
    checkBounds(0);
  }
  // Growing against the left edge clamps. Shrinking must return to the same edge.
  prefs.petPosition={...start,x:workArea.x};
  pet.configure({...prefs,petScale:200});
  assert(win.getBounds().width>start.width+100);
  pet.configure(prefs);
  assert(Math.abs(win.getBounds().x-workArea.x)<=2,'贴边缩放后应回到原位');
  assert.equal(saved.length,20);
  pet.letter('2','preview');
  await until(()=>view("!document.querySelector('#mail').hidden"));
  room.webContents.forcefullyCrashRenderer();
  await until(()=>view("document.querySelector('#mail').hidden && !document.querySelector('.current').textContent"));
  assert.equal(await view("document.querySelector('#count b').textContent"),'2');
  // Hold the native menu completion until after a replacement pet has its own menu.
  const nativePopup=Menu.prototype.popup;
  const popups=[];
  Menu.prototype.popup=function({callback}) { popups.push({menu:this,callback}); };
  try {
    await view('fufu.menu()');
    await until(()=>popups.length===1);
    popups[0].menu.items.find(item=>item.label==='这次先隐藏').click();
    await until(()=>win.isDestroyed());
    assert(pet.status().hidden);
    pet.setHidden(false);
    await until(()=>pet.state()==='pet');
    const current=BrowserWindow.getAllWindows().find(w=>w!==room);
    const evaluate=js=>current.webContents.executeJavaScript(js);
    let ignores;
    const ignore=current.setIgnoreMouseEvents.bind(current);
    current.setIgnoreMouseEvents=(v,...args)=>{ignores=v;ignore(v,...args);};
    await evaluate('fufu.hit(true)');
    await until(()=>ignores===false);
    await evaluate('fufu.menu()');
    await until(()=>popups.length===2);
    popups[0].callback();
    await evaluate('fufu.menu()');
    await delay(80);
    assert.equal(popups.length,2,'旧回调不能清除新窗口的右键菜单');
    popups[1].callback();
    await evaluate('fufu.hit(true)');
    await until(()=>ignores===false);
    await evaluate('fufu.hit(false)');
    await until(()=>ignores===true);
  } finally { Menu.prototype.popup=nativePopup; }
  console.log(scaleFactor*100+'% 拖动、显示器变化与恢复、贴边及反复缩放、松手、房间崩溃清除正文通过');
  app.exit(0);
}).catch(error=>{
  console.error(error);
  app.exit(1);
});
