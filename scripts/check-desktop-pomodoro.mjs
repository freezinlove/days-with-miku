import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

const status = () => request(process.env.MIKU_HOME, '/pomodoro');

function actions(window) {
  const read = code => window.webContents.executeJavaScript(code);
  const until = async (code, ms = 10000) => {
    const deadline = Date.now() + ms;
    while (!await read(code)) {
      if (Date.now() > deadline) throw Error('等待 Electron 番茄钟界面超时：' + code);
      await wait(50);
    }
  };
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  return { read, until, click };
}

/** Check visible controls, reminders, the shared CRT countdown and focus behavior. */
export async function checkPomodoroFlow(window, shot = async () => {}, realInput) {
  const a = actions(window);
  if (realInput) a.click = realInput.click;
  const dismiss = realInput ? realInput.escape : () => a.click('.focus-more');
  const panelOpen = "!document.querySelector('.focus-panel').hidden";
  const idle = `document.querySelector('.focus-start')?.checkVisibility() && !document.querySelector('#focus-clock').inert`;
  await a.until(idle);
  await a.until("document.querySelector('#ws').hidden");
  assert.equal(await a.read("!!document.querySelector('[data-page=focus]')"), false, '设置页不再有番茄钟一页');
  await a.click('.focus-more');
  await a.until("!document.querySelector('#focus-clock').hidden && /轮，共/.test(document.querySelector('.focus-total').textContent)");
  await a.until(panelOpen);
  await wait(320);
  await shot('pomodoro-clock-idle');
  const type = (name,value) => a.read(`(() => {
    const input=document.querySelector('[name=${name}]');
    input.value=${JSON.stringify(value)};
    input.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await type('work','3');
  await type('work','');
  await dismiss();
  await a.until('!(' + panelOpen + ')');
  assert.equal(await a.read("document.querySelector('.focus-dial').textContent"),'25:00');
  assert.equal(await a.read("document.querySelector('[name=work]').value"),'25');
  await a.click('.focus-more');
  await a.until(panelOpen);
  await a.read("document.querySelector('.focus-panel details').open=true");
  const bell = "document.querySelector('[data-level=chimeVolume]')";
  await a.until(bell + '.checkVisibility()');
  assert.equal(await a.read(bell + '.valueAsNumber'), 100);
  await a.read(`(() => {
    const slider=${bell};
    slider.value=35;
    for (const type of ['input','change']) slider.dispatchEvent(new Event(type,{bubbles:true}));
  })()`);
  await a.until('miku.prefs.get().then(p=>p.chimeVolume===.35 && p.volume===undefined)');
  await a.read(bell + '.focus()');
  for (const type of ['keyDown','char','keyUp']) window.webContents.sendInputEvent({
    type, keyCode: type === 'char' ? '\r' : 'Enter',
  });
  await shot('pomodoro-chime-volume');
  assert.equal((await status()).phase, undefined, '调节铃声音量时按 Enter 不会启动专注');
  await a.click('[name=longEnabled]');
  // Native mouse events are queued. Observe both transitions before editing
  // or checking the field, even on a busy renderer.
  await a.until("!document.querySelector('[name=longEvery]').disabled");
  await type('longEvery','0');
  await a.click('[name=longEnabled]');
  await a.until("document.querySelector('[name=longEvery]').disabled");
  assert.equal(await a.read("document.querySelector('[name=longEvery]').value"),'4');
  await a.read(`(() => {
    const original=CanvasRenderingContext2D.prototype.fillText;
    window.focusFrames=[];
    CanvasRenderingContext2D.prototype.fillText=function(text,...args){
      if(this.canvas.width===768 && this.canvas.height===576) window.focusFrames.push(text);
      return original.call(this,text,...args);
    };
    window.stopFocusProbe=()=>{ CanvasRenderingContext2D.prototype.fillText=original; };
  })()`);
  await a.click('.focus-start');
  try {
    await a.until("document.querySelector('[data-focus=pause]')?.checkVisibility() && !document.querySelector('#focus-clock').inert");
  } catch (cause) {
    const state = await status().catch(() => undefined);
    throw Error('点击开始后桌面没有显示倒计时；后台' + (state?.phase ? (state.phase.paused ? '已暂停' : '正在计时') : '仍是空闲'), { cause });
  }
  const {phase:running,settings} = await status();
  assert.equal(settings.work,25);
  assert.equal(settings.longEnabled,false);
  assert.equal(settings.longEvery,4);
  assert.equal(running?.kind, 'work');
  assert.equal(running.paused, false);
  const time = "document.querySelector('.focus-dial').textContent.trim()";
  const shown = await a.read(time);
  assert.match(shown, /^\d{2}:\d{2}$/);
  await a.until(time + ' !== ' + JSON.stringify(shown));
  assert.ok(await a.read(time) < shown, '表盘时间应递减');
  assert.ok((await status()).phase.remainingMs < running.remainingMs, '倒计时应递减');
  assert.equal(await a.read("!!document.querySelector('.focus-ring')"),false);
  for (const action of ['pause','end']) assert.ok(await a.read(`document.querySelector('[data-focus=${action}]').checkVisibility()`));
  const frames = await a.read("stopFocusProbe(); window.focusFrames.slice(window.focusFrames.findIndex(t=>/^\\d{2}:\\d{2}$/.test(t)))");
  assert.ok(frames.length>=2 && frames.every(t=>/^\d{2}:\d{2}$/.test(t)),'CRT 应当只画倒计时数字');
  assert.equal(frames.at(-1),await a.read(time));
  await shot('pomodoro-clock-running');
  if (!realInput) {
    window.setContentSize(1600, 900);
    await a.until('innerWidth===1600 && innerHeight===900');
    const dimmed = "document.body.hasAttribute('data-focus-idle')";
    const page = window.webContents;
    const pointer = async (type, selector) => {
      const at = await a.read(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()`);
      page.sendInputEvent({ type, ...at, button:'left', clickCount:1 });
    };
    await pointer('mouseMove', '#stage');
    await a.read('document.activeElement.blur()');
    await shot('focus-controls-visible');
    await a.until(dimmed);
    await wait(350);
    assert.equal(await a.read("getComputedStyle(document.querySelector('#rail-top')).opacity"), '0.2');
    assert.equal(await a.read("getComputedStyle(document.querySelector('.focus-dial')).opacity"), '1');
    await shot('focus-controls-dimmed');
    await pointer('mouseMove', '.focus-dial');
    await a.until('!(' + dimmed + ')');
    // Chromium only paints keyboard focus in the foreground. Focusing the
    // window also resets the idle timer, so do it before waiting for dimming.
    window.focus();
    page.focus();
    await a.until('document.hasFocus()');
    await pointer('mouseMove', '#stage');
    await a.until(dimmed);
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Tab' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Tab' });
    await a.until('!(' + dimmed + ')');
    assert.ok(await a.read("document.activeElement.matches(':focus-visible')"));
    await a.read('document.activeElement.blur()');
    await a.until(dimmed);
    await a.read(`(() => {const p=document.querySelector('#chat-peek');p.innerHTML='<div class="sys">模拟待确认</div>';p.hidden=false})()`);
    await a.until('!(' + dimmed + ')');
    await a.read("document.querySelector('#chat-peek').hidden=true");
    await a.until(dimmed);
    await pointer('mouseDown', '[data-focus=pause]');
    await pointer('mouseUp', '[data-focus=pause]');
    await a.until("document.querySelector('[data-focus=resume]')?.checkVisibility()");
    assert.equal(await a.read(dimmed), false, '第一次点击就暂停');
    await a.click('[data-focus=resume]');
    await a.until("document.querySelector('[data-focus=pause]')?.checkVisibility()");
    const song = await a.read('mikuCheck.music().index');
    await a.click('#music [data-m=next]');
    await a.until('mikuCheck.music().index!==' + song);
    assert.equal(await a.read("!!document.querySelector('#focus-hint.on')"), false);
    await a.read('mikuCheck.openCrt()');
    await a.until("document.querySelector('#focus-hint.on')?.textContent==='诶，说好一起专注的。'");
    assert.equal(await a.read('mikuCheck.shot()'), 'main');
    await wait(3100);
    const crt = await a.read(`(() => {
      for(let y=480;y<715;y+=16) for(let x=300;x<510;x+=16)
        if (mikuCheck.crtHit(x,y)) return {x,y};
    })()`);
    assert.ok(crt);
    for (const type of ['mouseMove','mouseDown','mouseUp']) page.sendInputEvent({type,...crt,button:'left',clickCount:1});
    await a.until("document.querySelector('#focus-hint.on')?.checkVisibility({visibilityProperty:true,opacityProperty:true})");
    await wait(250);
    assert.equal(await a.read('mikuCheck.shot()'), 'main');
    await shot('focus-crt-reminder');
    await a.click('[data-focus=pause]');
    await a.until("document.querySelector('[data-focus=resume]')?.checkVisibility()");
    await a.read('mikuCheck.openCrt()');
    await a.until("document.body.dataset.shot==='crt'");
    assert.equal(await a.read(dimmed), false);
    await a.until('mikuCheck.scene().camera.arrived');
    await a.read("mikuCheck.playGame('leek-loop')");
    await a.until('mikuCheck.playing()');
    await a.click('[data-focus=resume]');
    await a.until("document.body.dataset.shot==='main'");
    assert.equal(await a.read('mikuCheck.playing()'), false);
    assert.equal(await a.read(dimmed), false);
  }
  // She types through the focus phase even with nothing of her own running.
  await a.until("window.mikuCheck?.scene()?.action === 'typing'", 30_000);
  assert.equal(await a.read("window.mikuCheck.scene().monitor"), 'replay', '打字时显示器是 PowerShell');
  const activePhase = (await status()).phase;
  const beforeResume = await a.read('mikuCheck.frames()');
  window.minimize(); await wait(3000);
  const hiddenFrames = await a.read('mikuCheck.frames()');
  assert.ok(hiddenFrames <= beforeResume+3);
  window.restore(); window.focus(); await wait(500);
  const afterPhase = (await status()).phase;
  assert.equal(afterPhase.id,activePhase.id);
  assert.equal(afterPhase.paused,false);
  assert.ok(afterPhase.remainingMs < activePhase.remainingMs);
  assert.ok(await a.read('mikuCheck.frames()') > hiddenFrames);
  console.log('专注打字时最小化与恢复、后台计时连续通过');

  await a.click('.focus-dial');
  await a.until(panelOpen);
  assert.match(await a.read("document.querySelector('.focus-today').textContent"), /^今日专注/);
  await a.click('[data-focus=pause]');
  await a.until("!!document.querySelector('[data-focus=resume]') && !document.querySelector('#focus-clock').inert");
  const paused = (await status()).phase;
  assert.equal(paused.id, running.id);
  assert.equal(paused.paused, true);
  assert.match(await a.read("document.querySelector('.focus-stage').textContent"), /已暂停$/);
  await a.click('[data-focus=resume]');
  await a.until("!!document.querySelector('[data-focus=pause]') && !document.querySelector('#focus-clock').inert");
  const resumed = (await status()).phase;
  assert.equal(resumed.id, running.id);
  assert.equal(resumed.paused, false);

  // Reminders can change while a focus runs; long rest waits for the set to end.
  await a.read("document.querySelector('.focus-panel details').open = true");
  assert.equal(await a.read("document.querySelector('[name=longRest]').disabled"), true, '进行中不能改长休息');
  const sound = (await status()).settings.sound;
  await a.click('[name=sound]');
  const deadline = Date.now() + 5000;
  while ((await status()).settings.sound === sound) {
    if (Date.now() > deadline) throw Error('计时与提醒里的阶段提示音没有生效');
    await wait(50);
  }
  await shot('pomodoro-clock-panel');
  assert.equal(await a.read(bell + '.checkVisibility()'), false);
  await a.click('[name=sound]');
  await a.until(bell + '.checkVisibility()');
  assert.equal(await a.read(bell + '.valueAsNumber'), 35);
  // Close the panel: the countdown stays on the dial and the CRT.
  await dismiss();
  await a.until('!(' + panelOpen + ')');
  await wait(1200);
  await shot('pomodoro-crt-countdown');

  await a.click('.focus-dial');
  await a.until(panelOpen);
  await a.click('[data-focus=skip]');
  await a.until("document.querySelector('.focus-stage').textContent.includes('短休息') && !document.querySelector('#focus-clock').inert");
  assert.equal((await status()).phase.kind,'rest');
  assert.equal(await a.read("document.body.hasAttribute('data-focus-idle')"), false);
  if (!realInput) {
    await dismiss();
    await a.read('mikuCheck.openCrt()');
    await a.until('mikuCheck.playing() && mikuCheck.scene().camera.arrived');
    await a.read('mikuCheck.leaveCrt()');
    await a.until("document.body.dataset.shot==='main'");
    await a.click('.focus-dial');
  }
  await a.click('[data-focus=end]');
  await a.until(idle);
  assert.equal((await status()).phase, undefined);
  assert.equal(await a.read("document.body.hasAttribute('data-focus-idle')"), false);
  console.log('番茄钟：桌面时钟、开始、常驻控制和倒计时、专注时打字、暂停、继续、提醒、CRT 倒计时和结束通过。');
}
