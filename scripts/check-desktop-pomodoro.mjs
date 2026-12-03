import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { app, Notification, powerMonitor, shell } from 'electron';
import { request } from '../dist/client.js';

const start = "document.querySelector('.focus-setup [type=submit]').click()";
const toggle = "document.querySelector('.focus-toggle').click()";
const dial = "document.querySelector('.focus-dial').click()";
const status = () => request(process.env.MIKU_HOME, '/pomodoro');

function actions(window) {
  const page = window.webContents;
  const read = code => page.executeJavaScript(code);
  const until = async code => {
    const deadline = Date.now() + 10000;
    while (!await read(code)) {
      if (Date.now() > deadline) throw Error('等待 Electron 番茄钟界面超时：' + code);
      await wait(50);
    }
  };
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  return { page, read, until, click };
}

async function useRoomCamera({ page, read }) {
  // The board camera has no desktop button. Exercise its real Three.js route in this isolated test.
  const source = readFileSync(new URL('../web/app/main.js', import.meta.url), 'utf8').split('\n');
  const lineNumber = source.findIndex(line => line.includes('const run = store.companionRun();'));
  assert.ok(lineNumber >= 0);
  const debug = page.debugger;
  debug.attach();
  try {
    await debug.sendCommand('Debugger.enable');
    const ready = Promise.withResolvers();
    const message = (_event, method, params) => {
      if (method === 'Debugger.paused') ready.resolve(params.callFrames[0].callFrameId);
    };
    debug.on('message', message);
    try {
      const { breakpointId } = await debug.sendCommand('Debugger.setBreakpointByUrl', { lineNumber, url: 'miku://app/web/app/main.js' });
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('找不到 Electron 的实时镜头')), 4000); });
      const callFrameId = await Promise.race([ready.promise, timeout]).finally(() => clearTimeout(timer));
      const value = await debug.sendCommand('Debugger.evaluateOnCallFrame', {
        callFrameId,
        expression: `(() => {
          const shot = stage.shot;
          globalThis.checkCamera = {
            set(id) { stage.shot = () => {}; shot(id); syncShot(); },
            release() { stage.shot = shot; },
            state: () => stage.state().camera,
          };
          return true;
        })()`,
        returnByValue: true,
      });
      assert.equal(value.result.value, true);
      await debug.sendCommand('Debugger.removeBreakpoint', { breakpointId });
      await debug.sendCommand('Debugger.resume');
      await read("checkCamera.state().target");
      await debug.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      assert.equal(await read("getComputedStyle(document.querySelector('.focus-dial')).animationName"), 'none');
      await debug.sendCommand('Emulation.setEmulatedMedia', { features: [] });
    } finally { debug.off('message', message); }
  } finally { debug.detach(); }
}

async function layout(window, capture) {
  const a = actions(window);
  const { page, read, until, click } = a;
  await until("!!document.querySelector('.focus-total')?.textContent");
  assert.equal(await read("document.querySelector('#input').disabled"), true);
  async function showXp(value) {
    const db = new DatabaseSync(join(process.env.MIKU_HOME, 'focus.sqlite'));
    try {
      db.prepare("INSERT INTO focus VALUES (?, 'pomodoro', ?, ?) ON CONFLICT(id) DO UPDATE SET ms=excluded.ms")
        .run('screenshot-focus', '2020-01-01', value * 36000);
    } finally { db.close(); }
    await until(`document.querySelector('.focus-ring').getAttribute('aria-valuenow')==='${value}'`);
    assert.equal(await read("document.querySelector('.focus-ring').style.getPropertyValue('--xp')"), value + '%');
  }
  assert.ok(window.getSize().every((size, i) => Math.abs(size - [1600, 900][i]) <= 1));
  await read("document.querySelector('[data-nav=close]')?.click()");
  window.focus();
  page.focus();
  const snap = async (size, name) => {
    if (!capture) return;
    await wait(250);
    const image = await page.capturePage();
    assert.ok(!image.isEmpty());
    writeFileSync(join(capture.dir, size + '-' + name + capture.suffix + '.jpg'), image.toJPEG(89));
  };
  const dialContrast = async () => {
    const colors = await read(`(() => {
      const { color } = getComputedStyle(document.querySelector('.focus-dial'));
      const { backgroundColor } = getComputedStyle(document.querySelector('.focus-face'));
      return [color, backgroundColor].map(css=>css.match(/[\\d.]+/g).map(Number));
    })()`);
    const [ink, [r, g, b, alpha]] = colors;
    const luminance = color => color.map(v => v / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
      .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
    for (const backdrop of [0, 255]) {
      const plate = [r, g, b].map(v => v * alpha + backdrop * (1 - alpha));
      assert.ok((luminance(ink) + .05) / (luminance(plate) + .05) > 7);
    }
  };
  for (const [width, height] of [[1600, 900], [960, 540]]) {
    const name = width + 'x' + height;
    window.setSize(width, height);
    const measured = window.getSize();
    assert.ok(measured.every((size, i) => Math.abs(size - [width, height][i]) <= 2), `Window requested ${width}×${height}, measured ${measured.join('×')}`);
    await until(`innerWidth <= ${width} && innerHeight <= ${height}`);
    await showXp(width === 1600 ? 0 : 50);
    await read("document.querySelector('.focus-toggle').focus()");
    await until("getComputedStyle(document.querySelector('.focus-toggle .tip')).opacity==='1'");
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    page.sendInputEvent({ type: 'char', keyCode: 'Enter' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until("!document.querySelector('#focus-clock').hidden && !document.querySelector('.focus-setup').hidden");
    assert.deepEqual(await read("['work','rest','rounds'].map(name=>document.querySelector('[name='+name+']').value)"), ['25','05','4']);
    await click('.focus-more');
    assert.equal(await read("document.querySelector('.focus-total').textContent"), '4 轮，共 1 小时 55 分');
    assert.match(await read("document.querySelector('#focus-panel footer').textContent"), width === 1600 ? /Lv\.1.*0\/100 XP/ : /Lv\.1.*50\/100 XP/);
    await click('.focus-panel-close');
    const face = await read("(() => {const f=document.querySelector('.focus-face'); f.dataset.observed='yes'; return f.getBoundingClientRect().toJSON()})()");
    assert.equal(await read("getComputedStyle(document.querySelector('.focus-setup .focus-primary')).backgroundColor"), 'rgb(57, 197, 187)');
    if (width === 1600) await snap(name, 'clock-0xp');
    await showXp(width === 1600 ? 50 : 99);
    if (width === 960) await read("document.querySelector('#stage').style.filter='brightness(1.65)'");
    await snap(name, width === 1600 ? 'clock-50xp' : 'clock-99xp-bright');
    await read(start);
    await until("!document.querySelector('.focus-dial').hidden");
    assert.match(await read("document.querySelector('.focus-dial').textContent"), /^\d{2}:\d{2}$/);
    assert.equal(await read("document.querySelector('.focus-face').dataset.observed"), 'yes');
    assert.deepEqual(await read("document.querySelector('.focus-face').getBoundingClientRect().toJSON()"), face);
    assert.equal(await read("document.querySelector('.focus-ring').getAttribute('aria-valuenow')"), width === 1600 ? '50' : '99');
    await dialContrast();
    await read("document.activeElement.blur()");
    if (width === 1600) await snap(name, 'clock-running');
    await read("document.querySelector('#stage').style.filter=''");
    await click('#chat-toggle');
    assert.equal(await read("document.querySelector('#chat-toggle').getAttribute('aria-expanded')"), 'true');
    await read("document.querySelector('.focus-dial').focus()");
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    page.sendInputEvent({ type: 'char', keyCode: 'Enter' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until("!document.querySelector('#focus-panel').hidden");
    await click('[data-open=settings]');
    await until("!document.querySelector('#ws').hidden && document.querySelector('#focus-panel').hidden");
    await read("Promise.all(document.getElementById('ws').getAnimations().map(a=>a.finished)).then(()=>true)");
    const separate = await read(`(() => {
      const box = s => document.querySelector(s).getBoundingClientRect();
      const dial=box('.focus-face'), settings=box('#ws'), tasks=box('[data-open=tasks]'), music=box('#music .bar'), chat=box('#chat');
      return [dial.left >= settings.right, dial.top > box('[data-nav=close]').bottom, dial.top > tasks.bottom, dial.top > music.bottom, dial.left > chat.right];
    })()`);
    assert.deepEqual(separate, [true, true, true, true, true]);
    await click('[data-nav=close]');
    await click('#chat-toggle');
    await read(dial);
    if (width === 1600) {
      await click('[data-focus=end]');
      await until("!document.querySelector('.focus-toggle').hidden && document.querySelector('#focus-panel').hidden");
    } else {
      await click('[data-focus=fold]');
      await until("!document.querySelector('.focus-toggle').hidden && document.querySelector('#focus-panel').hidden");
      await read(toggle);
      await until("!document.querySelector('.focus-dial').hidden && document.querySelector('#focus-panel').hidden");
    }
  }

  async function settleCamera() {
    let frame;
    const deadline = Date.now() + 14_000;
    while (Date.now() < deadline) {
      await wait(230);
      const current = await read("JSON.stringify(checkCamera.state())");
      if (current === frame) return;
      frame = current;
    }
    throw Error('实时镜头没有停在目标位置 ' + frame);
  }
  await useRoomCamera(a);
  for (const id of ['phone', 'board', 'main']) {
    await read(`checkCamera.set(${JSON.stringify(id)})`);
    await until(`document.body.dataset.shot===${JSON.stringify(id)} && !document.querySelector('.focus-dial').hidden`);
    await settleCamera();
  }
  await read("checkCamera.release()");
  await click('[data-crt]');
  await until("document.body.dataset.shot==='crt' && getComputedStyle(document.querySelector('#rail-top')).display==='none'");
  await settleCamera();
  await click('#back-scene');
  await until("document.body.dataset.shot==='main' && getComputedStyle(document.querySelector('#rail-top')).display!=='none'");
  await read("delete globalThis.checkCamera");
  await click('[data-open=hide]');
  assert.equal(await read("document.querySelector('#ui').inert"), true);
  await read("document.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }))");
  assert.equal(await read("document.querySelector('#ui').inert"), false);
  await read(dial);
  await click('[data-focus=end]');
  await until("!document.querySelector('.focus-toggle').hidden && document.querySelector('#focus-panel').hidden");
  return a;
}

export async function checkDesktopPomodoro(window, capture) {
  const { page, read, until, click } = await layout(window, capture);
  await read(toggle);
  await read("document.querySelector('[name=work]').value=1");
  await read(start);
  await until("!document.querySelector('.focus-dial').hidden");
  const running = (await status()).phase;
  const shown = [];
  const supportsNotifications = Notification.isSupported();
  let beeps = 0;
  const beep = shell.beep, show = Notification.prototype.show;
  shell.beep = () => { beeps++; };
  Notification.prototype.show = function () { shown.push(this.silent); return show.call(this); };
  try {
    window.minimize();
    assert.equal(window.isMinimized(), true);
    await wait(2300);
    const live = (await status()).phase;
    assert.equal(live.id, running.id);
    assert.ok(live.remainingMs < running.remainingMs - 1000);
    const command = (action, change = {}) => read(`miku.pomodoro.command(${JSON.stringify(action)},${JSON.stringify(change)})`);
    window.minimize();
    let phase = (await command('skip', { phaseId: live.id })).state.phase;
    assert.equal(phase.kind, 'rest');
    assert.equal(beeps, 1);
    assert.equal((await status()).settings.notifications, true);
    assert.deepEqual(shown, supportsNotifications ? [true] : []);
    await command('settings', { settings: { sound: false } });
    phase = (await command('skip', { phaseId: phase.id })).state.phase;
    assert.equal(phase.kind, 'work');
    assert.equal(beeps, 1);
    assert.equal(shown.length, supportsNotifications ? 2 : 0);
    await command('settings', { settings: { sound: true, notifications: false } });
    phase = (await command('skip', { phaseId: phase.id })).state.phase;
    assert.equal(phase.kind, 'rest');
    assert.equal(beeps, 2);
    assert.equal(shown.length, supportsNotifications ? 2 : 0);
    window.restore();
    const reloaded = new Promise(resolve => page.once('did-finish-load', resolve));
    page.reload();
    await reloaded;
    await until("!document.querySelector('.focus-dial')?.hidden && document.querySelector('#loading').hidden");
    assert.equal((await status()).phase.id, phase.id);
    assert.equal(shown.length, supportsNotifications ? 2 : 0);
    assert.equal(await read("document.querySelectorAll('.focus-dial').length"), 1);

    powerMonitor.emit('suspend');
    await until("miku.pomodoro.command('status').then(r=>r.state.phase.paused)");
    assert.equal(await read("getComputedStyle(document.querySelector('[data-focus=resume]')).backgroundColor"), 'rgb(57, 197, 187)');
    const asleep = await status();
    await wait(1200);
    powerMonitor.emit('resume');
    assert.equal((await status()).phase.remainingMs, asleep.phase.remainingMs);
    await until("miku.pomodoro.command('status').then(r=>r.state.phase.paused)");
    await wait(200);
    await command('resume', { phaseId: phase.id });
    assert.equal((await status()).phase.paused, false);

    app.once('before-quit', event => event.preventDefault());
    const closed = new Promise(resolve => window.once('closed', resolve));
    window.close();
    await closed;
    const saved = await status();
    assert.equal(saved.phase.paused, true);
    assert.equal(saved.phase.id, phase.id);
    const opening = new Promise(resolve => app.once('browser-window-created', (_event, next) => resolve(next)));
    app.emit('activate');
    const next = await opening;
    if (next.webContents.isLoadingMainFrame() || next.webContents.getURL() === '') {
      await new Promise(resolve => next.webContents.once('did-finish-load', resolve));
    }
    const reopened = actions(next);
    await reopened.until("document.querySelector('#loading').hidden && !document.querySelector('.focus-dial')?.hidden");
    assert.deepEqual(await status(), saved);
    await reopened.read(dial);
    await reopened.until("document.querySelector('[data-focus=resume]')?.textContent==='继续'");
    await reopened.click('[data-focus=end]');
    await reopened.until("!document.querySelector('.focus-toggle').hidden && document.querySelector('#focus-panel').hidden");
    console.log('Desktop Pomodoro verified: two window sizes, four camera views, keyboard, minimization, notification preferences, reload, sleep hook and close/reopen.');
    return next;
  } finally {
    shell.beep = beep;
    Notification.prototype.show = show;
  }
}
