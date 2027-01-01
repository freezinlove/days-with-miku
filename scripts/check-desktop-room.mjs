import assert from 'node:assert/strict';
import { app, dialog } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

export async function checkRoom(window, profile, capture) {
  const page = window.webContents;
  const read = js => page.executeJavaScript(js);
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  async function until(js, ms = 15000) {
    const end = Date.now() + ms;
    while (!await read(js)) {
      if (Date.now() > end) throw Error('等待超时 ' + js + ' ' + await read('JSON.stringify(mikuCheck.scene()).slice(0,400)'));
      await wait(70);
    }
  }
  window.show();
  window.focus();
  window.setContentSize(1280,720);
  if (await read('document.querySelector("#chat").classList.contains("closed")')) await click('#chat-open');
  const checkClose = async () => {
    const box = await read(`(() => {
      const close = document.getElementById('chat-close'), r = close.getBoundingClientRect();
      const music = document.querySelector('.music .ctl button'), hit = music.getBoundingClientRect();
      const style = getComputedStyle(close), icon = button => getComputedStyle(button.querySelector('.i'));
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      return { x, y, aligned: r.left === document.getElementById('stream').getBoundingClientRect().left &&
        r.top >= 0 && r.bottom <= document.getElementById('stream').getBoundingClientRect().top + 1 &&
        r.width === hit.width && r.height === hit.height && icon(close).width === icon(music).width &&
        icon(close).height === icon(music).height && style.borderWidth === '0px' &&
        style.backgroundColor === 'rgba(0, 0, 0, 0)' && close.contains(document.elementFromPoint(x,y)) };
    })()`);
    assert.ok(box.aligned, '收起按钮应与聊天左边缘对齐，与音乐控件同尺寸、透明无边框且不遮挡消息');
    return box;
  };
  const touch = async () => {
    const {x,y} = await read('mikuCheck.head()');
    for (const type of ['mouseMove','mouseDown','mouseUp']) page.sendInputEvent({
      type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1,
    });
  };
  await until('innerWidth===1280 && innerHeight===720 && !document.body.matches(".opening,.away,[data-intro]")');
  await wait(400);
  const close = await checkClose();
  await read("document.querySelector('#input').value='未发送的草稿'");
  for (const type of ['mouseDown','mouseUp']) page.sendInputEvent({
    type, x:Math.round(close.x), y:Math.round(close.y), button:'left', clickCount:1,
  });
  await until("document.activeElement.id==='chat-open' && !document.querySelector('#chat-close').checkVisibility()");
  await click('#chat-open');
  assert.equal(await read("document.querySelector('#input').value"), '未发送的草稿');
  await read("document.querySelector('#input').value=''");
  window.setContentSize(960,540);
  page.setZoomFactor(1.25);
  await wait(400);
  await checkClose();
  await capture('chat-close-125');
  await read("document.getElementById('chat-close').focus()");
  for (const type of ['keyDown','char','keyUp']) page.sendInputEvent({type,keyCode:'Enter'});
  await until("document.activeElement.id==='chat-open' && !document.body.classList.contains('chat-full')");
  page.setZoomFactor(1);
  window.setContentSize(1280,720);
  await click('#chat-open');
  await wait(400);
  await until('mikuCheck.scene().ready && mikuCheck.scene().camera.arrived && ["phone-reading","seated-idle","typing","handheld-play"].includes(mikuCheck.scene().action)', 30000);
  await touch();
  await until('!!document.querySelector(".touch-sparkle svg")');
  assert.equal(await read('document.querySelectorAll(".touch-sparkle .spark-dot").length'),3);
  assert.ok(await read('document.body.classList.contains("chat-full")'));
  await wait(170);
  await capture('touch-stars');
  await until('!mikuCheck.scene().touching && !mikuCheck.scene().touchCooling');
  await touch();
  await until('mikuCheck.scene().touching');
  await touch();
  await until('!document.body.classList.contains("chat-full")', 1400);
  await until('!mikuCheck.scene().touching');
  await click('#chat-open');
  await wait(650);
  await read(`(() => {
    const stream = document.querySelector('#stream');
    for (let i = 0; i < 32; i++) stream.append(stream.querySelector('.m').cloneNode(true));
    for (const who of ['her','me']) {
      const row = document.createElement('div');
      row.className = 'm tail ' + who;
      row.innerHTML = '<div class="av"></div><div class="bub">' + '这是一条用于检查聊天换行的长消息。'.repeat(4) + '</div>';
      stream.append(row);
    }
    stream.scrollTop = 65;
    stream.dispatchEvent(new Event('scroll'));
  })()`);
  await until('!document.querySelector("#chat-latest").hidden');
  assert.ok(await read(`(() => {
    const stream = document.querySelector('#stream');
    return getComputedStyle(stream).maskImage.includes('100%') &&
      Math.abs(stream.getBoundingClientRect().bottom - document.querySelector('#comp').getBoundingClientRect().top) < 2;
  })()`));
  await capture('chat-bottom');
  await click('#chat-latest');
  assert.ok(await read('!getComputedStyle(document.querySelector("#stream")).maskImage.includes("100%")'));
  const chatLayout = () => read(`(() => {
    const stream = document.querySelector('#stream');
    const rows = [...stream.querySelectorAll('.m')].slice(-2);
    return { width:stream.clientWidth, bottom:stream.scrollHeight-stream.scrollTop-stream.clientHeight,
      avatars:rows.map(row=>row.querySelector('.av').checkVisibility({visibilityProperty:true})),
      sizes:rows.map(row=>{const b=row.querySelector('.bub');return [b.offsetWidth,b.offsetHeight]}) };
  })()`);
  const wide = await chatLayout();
  assert.deepEqual(wide.avatars,[true,true]);
  await click('[data-open=settings]');
  const transition = await read(`(() => {
    const animation = document.querySelector('#ws').getAnimations().find(a => a.effect.getKeyframes().some(f => f.opacity === '0'));
    if (!animation) return null;
    const timing = animation.effect.getTiming();
    return {duration:timing.duration, easing:timing.easing, steps:animation.effect.getKeyframes().length};
  })()`);
  if (!await read('matchMedia("(prefers-reduced-motion: reduce)").matches')) {
    assert.ok([400,520].includes(transition?.duration));
    assert.notEqual(transition.easing, 'linear');
    assert.equal(transition.steps, 2);
  }
  await click('[data-page=general]');
  await until('!!document.querySelector("[data-resolution]")');
  await until('!document.querySelector("#chat").getAnimations().length');
  const narrow = await chatLayout();
  assert.ok(narrow.width < wide.width && Math.abs(narrow.bottom) <= 1);
  assert.deepEqual(narrow.avatars,[false,false]);
  assert.deepEqual(narrow.sizes,wide.sizes);
  assert.equal(await read('document.querySelector("[data-volume]").value'), '50');
  assert.equal(await read('!!document.querySelector("[data-maintain=exit]")'), false);
  const width = 'document.querySelector("#stage canvas").width';
  window.setContentSize(2560,1440);
  await until(width + '===2560');
  await click('[data-resolution="1080p"]');
  await until(width + '===1920');
  await click('[data-resolution="2k"]');
  await until(width + '===2560');
  window.setContentSize(1280,720);
  await until(width + '===1280');
  await click('[data-mute-away]');
  await read(`(() => {
    window.alertSounds = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      window.alertSounds.push({ rate:this.playbackRate.value, duration:this.buffer.duration, time: args[0] });
      return start.apply(this, args);
    };
  })()`);
  await read("document.querySelector('#input').value='保留草稿'");
  await until('mikuCheck.audioGain()===1');
  await until('mikuCheck.radio().position>0 && mikuCheck.radio().gain===1');
  const initialFile=await read('mikuCheck.music().activeFile');
  page.send('app:audio',{muteAway:true,background:true});
  await wait(50);
  page.send('app:audio',{muteAway:true,background:false});
  await wait(380);
  assert.ok(await read('mikuCheck.radio().gain===1 && !mikuCheck.radio().paused'), '短暂失焦不应打断播放');
  const toggleRadio=()=>click('#music [data-m=pp]');
  const fading='mikuCheck.radio().gain>0 && mikuCheck.radio().gain<1';
  await toggleRadio();
  await until(fading);
  await until('mikuCheck.radio().paused && mikuCheck.radio().gain===0');
  const manual=await read('mikuCheck.radio().position');
  page.send('app:audio',{muteAway:true,background:true});
  await wait(200);
  page.send('app:audio',{muteAway:true,background:false});
  await wait(300);
  assert.equal(await read('mikuCheck.radio().position'),manual,'聚焦不能覆盖手动暂停');
  await toggleRadio();
  await until(fading);
  await until('mikuCheck.radio().gain===1 && !mikuCheck.radio().paused');
  window.minimize();
  await until('mikuCheck.audioGain()>0 && mikuCheck.audioGain()<1', 2000);
  await until('mikuCheck.audioGain()===0', 2000);
  await until('mikuCheck.radio().paused && mikuCheck.radio().gain===0');
  const away=await read('mikuCheck.radio().position');
  await wait(550);
  assert.equal(await read('mikuCheck.radio().position'),away,'最小化期间播放位置保持不变');
  window.restore();
  window.focus();
  await until('mikuCheck.audioGain()>0 && mikuCheck.audioGain()<1', 2000);
  await until('mikuCheck.audioGain()===1', 2000);
  await until('mikuCheck.radio().gain===1 && !mikuCheck.radio().paused');
  const resumed=await read('mikuCheck.radio().position');
  assert.equal(await read('mikuCheck.music().activeFile'),initialFile);
  assert.ok(resumed>away && resumed-away<3,'重新聚焦从原位置继续');
  console.log('电台淡出、手动暂停、失焦与恢复通过', {manual,away,resumed});
  await read('window.roomModes = []; void miku.onRoomVisibility(v=>roomModes.push(v))');
  window.minimize();
  await wait(3200);
  window.close();
  await wait(1100);
  assert.equal(window.isVisible(), false);
  assert.equal(await read('mikuCheck.audioGain()'), 0);
  await read("window.alertSounds = []; void 0");
  page.send('pomodoro:chime', 'rest');
  await wait(850);
  const notes = await read("window.alertSounds");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].rate, 1);
  assert.ok(Math.abs(notes[0].duration - .822) < .01);
  page.send('pomodoro:chime', 'work');
  await wait(400);
  assert.ok(await read('alertSounds.length===2 && alertSounds[1].rate===1 && Math.abs(alertSounds[1].duration-.8)<.01'));
  const beforeGrace = await read('mikuCheck.frames()');
  await wait(500);
  assert.equal(await read('mikuCheck.frames()'), beforeGrace, '托盘宽限期内不应绘制不可见场景');
  await until('roomModes.at(-1)?.mode==="paused"',6500);
  const elapsed = await read('roomModes.at(-1).awayMs');
  assert.ok(elapsed>=10000 && elapsed<12500, '托盘继承最小化时长 '+elapsed);
  await wait(300);
  const count = await read('mikuCheck.frames()');
  await wait(350);
  assert.equal(await read('mikuCheck.frames()'), count);
  app.emit('second-instance');
  await until('mikuCheck.audioGain()===1 && mikuCheck.frames()>' + count);
  assert.equal(await read('document.querySelector("#input").value'), '保留草稿');
  assert.equal(await read('document.querySelector("[data-volume]").value'), '50');
  assert.ok(await read('roomModes.at(-1).long'));
  const home = process.env.MIKU_HOME;
  const before = (await request(home, '/health')).pid;
  const previous = [dialog.showOpenDialog,dialog.showMessageBox];
  dialog.showOpenDialog = async () => ({ canceled:false, filePaths:[profile] });
  dialog.showMessageBox = async () => ({response:1});
  try {
    await read(`window.clockErrors = []; void miku.pomodoro.onState(s => {if(s.error) clockErrors.push(s.error)})`);
    const message = await read("miku.app.maintain('backup')");
    assert.match(message, /^已备份到 /);
    assert.ok(existsSync(join(message.slice('已备份到 '.length),'work.sqlite')));
    assert.notEqual((await request(home, '/health')).pid, before);
    await wait(1500);
    assert.deepEqual(await read('clockErrors'), []);
    assert.equal(await read("document.querySelector('#maintenance').open"), false);
    assert.equal((await read("miku.pomodoro.command('status')")).error, undefined);
  } finally { [dialog.showOpenDialog,dialog.showMessageBox] = previous; }
  console.log('轻触、渐隐、渲染分辨率、音量、托盘和停服备份通过');
}
