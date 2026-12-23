import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { nativeImage } from 'electron';

// Drive the real curtain at deterministic timestamps, away from performance sampling.
export async function captureRibbonReference(window, output) {
  const result = await window.webContents.executeJavaScript(`(async()=>{
    const {createCurtain,ribbonMs}=await import('/web/ui/curtain.js');
    const dialog=document.querySelector('#curtain').cloneNode(true);
    dialog.removeAttribute('id');dialog.removeAttribute('open');document.body.append(dialog);
    const raf=window.requestAnimationFrame,caf=window.cancelAnimationFrame;
    let frame,serial=0;
    const shots={},hidden=[];
    let opaque=false;
    window.requestAnimationFrame=callback=>{frame=callback;return ++serial};
    window.cancelAnimationFrame=()=>{frame=undefined};
    const curtain=createCurtain(dialog,value=>{opaque=value});
    function step(at){const callback=frame;frame=undefined;callback(10000+at)}
    try {
      curtain.resume(()=>{},true,()=>{});
      for(const at of [0,50,100,200,350,500,950,1400,1800,1899]) {
        step(at); if(opaque)hidden.push(at); shots[at]=dialog.querySelector('canvas').toDataURL();
      }
      const openBeforeEnd=dialog.open;
      step(ribbonMs);
      const closedAtEnd=!dialog.open;

      // A stalled or advanced greeting pose must not drive the ribbon clock.
      let action='seated-greeting', skipped, same=true;
      const stage={state:()=>({action,frame:70}),skipGreeting(){action='seated-idle'}};
      const open=()=>curtain.opening(stage,value=>{skipped=value});
      open();
      for(const [at,url] of Object.entries(shots)){
        step(Number(at));
        same &&= dialog.querySelector('canvas').toDataURL()===url && opaque===hidden.includes(Number(at));
      }
      step(ribbonMs);
      const waiting=dialog.open && !opaque && dialog.querySelector('canvas').width===0 && skipped===undefined;
      action='seated-idle';step(ribbonMs+20);
      const greeted=!dialog.open && skipped===false;
      action='seated-greeting';open();step(0);
      const coveredBeforeSkip=opaque;
      dialog.click();
      const earlySkip=coveredBeforeSkip && !opaque && !dialog.open && skipped && action==='seated-idle';
      return {duration:ribbonMs,openBeforeEnd,closedAtEnd,shots,hidden,same,waiting,greeted,earlySkip};
    } finally {
      curtain.dismiss();dialog.remove();window.requestAnimationFrame=raf;window.cancelAnimationFrame=caf;
    }
  })()`);
  result.alphaCoverage={};
  for (const [at,url] of Object.entries(result.shots)) {
    const image=nativeImage.createFromDataURL(url), pixels=image.toBitmap();
    let transparent=0;
    for(let i=3;i<pixels.length;i+=4) if(pixels[i]<255) transparent++;
    result.alphaCoverage[at]={transparent,pixels:pixels.length/4};
    if(result.hidden.includes(Number(at))) assert.equal(transparent,0,'不可跳过未完全遮住的房间');
    writeFileSync(join(output,`ribbon-${at}.png`),image.toPNG());
  }
  delete result.shots;
  writeFileSync(join(output,'ribbon-reference.json'),JSON.stringify(result,null,2));
  assert.ok(result.hidden.includes(0) && !result.hidden.includes(950));
  assert.equal(result.duration,1900);
  assert.ok(result.openBeforeEnd && result.closedAtEnd);
  assert.ok(result.same && result.waiting && result.greeted && result.earlySkip);
  console.log('开场与恢复的彩带画面、独立计时、1900ms 结束和跳过问候通过');
}

export async function checkRibbonCases(window, output) {
  const page=window.webContents, read=code=>page.executeJavaScript(code);
  const covered='document.querySelector("#curtain").open';
  const rows={};
  async function until(code, ms=5000) {
    const end=Date.now()+ms;
    while(!await read(code)) {
      if(Date.now()>end) throw Error('彩带状态超时 '+code);
      await wait(30);
    }
  }
  async function begin() {
    page.send('room:visibility',{mode:'paused',long:true,awayMs:65000});
    await until(covered);
    const count=await read('mikuCheck.frames()');
    page.send('room:visibility',{mode:'visible',long:true,awayMs:65000});
    await until(`mikuCheck.frames()>${count}`);
    assert.ok(await read(covered));
    return Date.now();
  }
  const esc=()=>{page.sendInputEvent({type:'keyDown',keyCode:'Escape'});page.sendInputEvent({type:'keyUp',keyCode:'Escape'});};
  try {
    const start=await begin();
    await wait(60);
    const before=await read('[mikuCheck.frames(),mikuCheck.scene().frame]');
    await wait(120);
    const after=await read('[mikuCheck.frames(),mikuCheck.scene().frame]');
    assert.equal(after[0],before[0],'完全遮挡期间不重复绘制房间');
    assert.notEqual(after[1],before[1],'遮挡期间仍推进动作');
    await until('!'+covered);
    assert.ok(await read('mikuCheck.frames()')>after[0]);
    rows.fullMs=Date.now()-start;
    assert.ok(rows.fullMs>=1700 && rows.fullMs<2600);
    for(const [name,delay,skip] of [['early',80,()=>read('document.querySelector("#curtain").click()')],['middle',800,esc],['late',1650,esc]]) {
      await read('document.querySelector("#chat-open").focus()');
      await begin();await wait(delay);
      const frames=await read('mikuCheck.frames()');
      await skip();await until('!'+covered,700);
      if(name==='early')assert.ok(await read('mikuCheck.frames()')>frames,'跳过时应立即补画');
      rows[name]=true;
      assert.equal(await read('document.activeElement.id'),'chat-open');
    }
    await begin();await wait(350);window.unmaximize();window.setContentSize(1280,720);await wait(350);
    assert.ok(await read('document.querySelector("#curtain canvas").width===Math.min(1920,Math.ceil(innerWidth*devicePixelRatio))'));
    await until('!'+covered);rows.resize=true;
    await begin();await wait(400);window.minimize();await wait(350);window.restore();window.focus();
    await until('!'+covered);rows.rehide=true;
    // Simulate a lost draw at the first reveal, not just at resume().
    await begin(); await wait(100);
    await read(`(() => {
      const renderer=mikuCheck.stage().renderer, render=renderer.render;
      renderer.render=function(){renderer.render=render;throw Error('fixture: reveal failed')};
      document.querySelector('#curtain').click();
    })()`);
    const retry="document.querySelector('#curtain .resume-error button')";
    await until(retry+'.checkVisibility()');
    assert.ok(await read(covered));
    await read(retry+'.click()');
    await until('!'+covered);
    rows.revealRetry=true;
    const inspector=page.debugger;inspector.attach();
    try {
      await inspector.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
      await until('matchMedia("(prefers-reduced-motion: reduce)").matches');
      const start=await begin();await until('!'+covered,1000);rows.reducedMs=Date.now()-start;
      assert.ok(rows.reducedMs<700);
    } finally { inspector.detach(); }
    console.log('完整彩带、三阶段跳过、焦点、缩放、再次隐藏、减少动态效果检查通过',rows);
  } finally { writeFileSync(join(output,'ribbon-cases.json'),JSON.stringify(rows,null,2)); }
}
