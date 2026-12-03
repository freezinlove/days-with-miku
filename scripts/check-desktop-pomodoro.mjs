import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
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

async function startClock({ read, until }) {
  await read(start);
  try {
    await until("document.querySelector('.focus-dial')?.checkVisibility({ visibilityProperty: true })");
  } catch (cause) {
    let state;
    try { state = await status(); }
    catch (error) { throw Error('点击开始后，后台状态查询失败，无法确认是否开始。' + error.message, { cause }); }
    if (!state.phase) throw Error('点击开始后，后台仍是空闲，桌面没有显示倒计时。', { cause });
    const phase = state.phase.paused ? '已暂停' : '正在计时';
    throw Error('点击开始后，后台' + phase + '，桌面没有显示倒计时。', { cause });
  }
}

export async function checkPomodoroFlow(window) {
  const a = actions(window);
  await a.until("!!document.querySelector('.focus-total')?.textContent");
  await a.read(toggle);
  await startClock(a);
  const running = (await status()).phase;
  assert.equal(running?.kind, 'work');
  assert.equal(running.paused, false);
  const time = "document.querySelector('.focus-dial').textContent.trim()";
  const shown = await a.read(time);
  assert.match(shown, /^\d{2}:\d{2}$/);
  await a.until(time + ' !== ' + JSON.stringify(shown));
  const next = await a.read(time);
  assert.match(next, /^\d{2}:\d{2}$/);
  assert.ok(next < shown, '表盘时间应递减');
  assert.ok((await status()).phase.remainingMs < running.remainingMs);

  await a.read(dial);
  await a.click('[data-focus=pause]');
  await a.until("!!document.querySelector('[data-focus=resume]') && !document.querySelector('#focus-clock').inert");
  const paused = (await status()).phase;
  assert.equal(paused.id, running.id);
  assert.equal(paused.paused, true);
  await a.click('[data-focus=resume]');
  await a.until("!!document.querySelector('[data-focus=pause]') && !document.querySelector('#focus-clock').inert");
  const resumed = (await status()).phase;
  assert.equal(resumed.id, running.id);
  assert.equal(resumed.paused, false);
  await a.click('[data-focus=end]');
  await a.until("!document.querySelector('.focus-toggle').hidden && document.querySelector('.focus-dial').hidden");
  assert.equal((await status()).phase, undefined);
  console.log('番茄钟：开始、倒计时递减、暂停、继续和结束通过。');
}

async function layout(window, capture, resizeDesktop) {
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
    await resizeDesktop(window, width, height);
    await showXp(width === 1600 ? 0 : 50);
    await read("document.querySelector('.focus-toggle').focus()");
    assert.equal(await read("document.activeElement.matches('.focus-toggle')"), true);
    page.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' });
    page.sendInputEvent({ type: 'char', keyCode: 'Enter' });
    page.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until("!document.querySelector('#focus-clock').hidden && !document.querySelector('.focus-setup').hidden");
    assert.deepEqual(await read("['work','rest','rounds'].map(name=>document.querySelector('[name='+name+']').value)"), ['25','05','4']);
    await click('.focus-more');
    assert.equal(await read("document.querySelector('.focus-total').textContent"), '4 轮，共 1 小时 55 分');
    assert.match(await read("document.querySelector('#focus-panel footer').textContent"), width === 1600 ? /Lv\.1.*0\/100 XP/ : /Lv\.1.*50\/100 XP/);
    await click('.focus-panel-close');
    assert.equal(await read("getComputedStyle(document.querySelector('.focus-setup .focus-primary')).backgroundColor"), 'rgb(57, 197, 187)');
    if (width === 1600) await snap(name, 'clock-0xp');
    await showXp(width === 1600 ? 50 : 99);
    if (width === 960) await read("document.querySelector('#stage').style.filter='brightness(1.65)'");
    await snap(name, width === 1600 ? 'clock-50xp' : 'clock-99xp-bright');
    await startClock(a);
    assert.match(await read("document.querySelector('.focus-dial').textContent"), /^\d{2}:\d{2}$/);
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
    await until(`(() => {
      const box = s => document.querySelector(s).getBoundingClientRect();
      const dial = box('.focus-face');
      return dial.left >= box('#ws').right && dial.left > box('#chat').right
        && ['[data-nav=close]', '[data-open=tasks]', '#music .bar'].every(s => dial.top > box(s).bottom);
    })()`);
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

  // Exercise the user's reduced-motion preference with the real stylesheet.
  page.debugger.attach();
  try {
    await page.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    assert.equal(await read("getComputedStyle(document.querySelector('.focus-dial')).animationName"), 'none');
  } finally { page.debugger.detach(); }
  await click('[data-crt]');
  await until("document.body.dataset.shot==='crt' && getComputedStyle(document.querySelector('#rail-top')).display==='none'");
  await click('#back-scene');
  await until("document.body.dataset.shot==='main' && getComputedStyle(document.querySelector('#rail-top')).display!=='none'");
  await click('[data-open=hide]');
  assert.equal(await read("document.querySelector('#ui').inert"), true);
  await read("document.dispatchEvent(new KeyboardEvent('keydown', { key:'Escape', bubbles:true }))");
  assert.equal(await read("document.querySelector('#ui').inert"), false);
  await read(dial);
  await click('[data-focus=end]');
  await until("!document.querySelector('.focus-toggle').hidden && document.querySelector('#focus-panel').hidden");
  return a;
}

export async function checkDesktopPomodoro(window, capture, resizeDesktop) {
  const { page, read, until, click } = await layout(window, capture, resizeDesktop);
  await read(toggle);
  await read("document.querySelector('[name=work]').value=1");
  await startClock({ read, until });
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
    console.log('Desktop Pomodoro verified: two window sizes, CRT navigation, keyboard, minimization, notification preferences, reload, sleep hook and close/reopen.');
    return next;
  } finally {
    shell.beep = beep;
    Notification.prototype.show = show;
  }
}
