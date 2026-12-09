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

/** The rail button opens a small popover: start, the ring and tip, typing through focus, pause,
 *  resume and end; long rest and reminders in settings. `shot(name)` saves a screenshot. */
export async function checkPomodoroFlow(window, shot = async () => {}, realInput) {
  const a = actions(window);
  if (realInput) a.click = realInput.click;
  const dismiss = realInput ? realInput.escape : () => a.read("document.querySelector('#focus-pop').hidePopover()");
  const open = "document.querySelector('#focus-pop').matches(':popover-open')";
  await a.until("!!document.querySelector('.focus-btn')");
  // A fresh profile has no model, so startup opens settings once its checks finish; let that land first.
  await a.until("document.querySelector('#ws .wh b')?.textContent.trim() === '设置'");
  await a.click('[data-nav=close]');
  await a.click('.focus-btn');
  await a.until(open + " && /轮，共/.test(document.querySelector('.focus-now').textContent)");
  const box = await a.read("(({width, height}) => ({width, height}))(document.querySelector('#focus-pop').getBoundingClientRect())");
  assert.ok(box.width <= 400 && box.height <= 260, `番茄钟应是小弹层，实际 ${Math.round(box.width)}×${Math.round(box.height)}`);
  assert.equal(await a.read("!!document.querySelector('#ws .focus-form')"), false, '不再有番茄钟大面板');
  assert.equal(await a.read("!!document.querySelector('#focus-pop [name=longRest], #focus-pop [name=sound]')"), false, '长休息和提示音不在弹层里');
  await shot('pomodoro-popover-idle');
  await a.click('[data-focus=start]');
  try {
    await a.until("!document.querySelector('[data-focus=end]').hidden && document.querySelector('.focus-btn').classList.contains('timing')");
  } catch (cause) {
    const state = await status().catch(() => undefined);
    throw Error('点击开始后桌面没有显示计时；后台' + (state?.phase ? (state.phase.paused ? '已暂停' : '正在计时') : '仍是空闲'), { cause });
  }
  const running = (await status()).phase;
  assert.equal(running?.kind, 'work');
  assert.equal(running.paused, false);
  assert.equal(await a.read("document.querySelector('.focus-fields').hidden"), true, '进行中不显示时长输入');
  const line = "document.querySelector('.focus-now').textContent";
  assert.match(await a.read(line), /^专注 · 第 1\/\d+ 轮 · \d{2}:\d{2}$/);
  assert.match(await a.read("document.querySelector('.focus-today').textContent"), /^今日专注/);
  const shown = await a.read(line);
  await a.until(line + ' !== ' + JSON.stringify(shown));
  assert.ok((await status()).phase.remainingMs < running.remainingMs, '倒计时应递减');
  const ring = "parseFloat(document.querySelector('.focus-btn circle').style.strokeDasharray)";
  const before = await a.read(ring);
  await a.until(`${ring} > ${before}`);
  await shot('pomodoro-popover-running');
  // She types through the focus phase even with nothing of her own running.
  await a.until("window.mikuCheck?.scene()?.action === 'typing'", 30_000);
  assert.equal(await a.read("window.mikuCheck.scene().monitor"), 'replay', '打字时显示器是 PowerShell');

  await a.click('[data-focus=pause]');
  await a.until("document.querySelector('[data-focus=pause]').textContent === '继续' && !document.querySelector('.focus-form').inert");
  const paused = (await status()).phase;
  assert.equal(paused.id, running.id);
  assert.equal(paused.paused, true);
  assert.match(await a.read("document.querySelector('.focus-btn .tip').textContent"), /已暂停$/);
  await a.click('[data-focus=pause]');
  await a.until("document.querySelector('[data-focus=pause]').textContent === '暂停' && !document.querySelector('.focus-form').inert");
  const resumed = (await status()).phase;
  assert.equal(resumed.id, running.id);
  assert.equal(resumed.paused, false);
  // Close the popover: the countdown stays on the CRT and the ring keeps going.
  await dismiss();
  await wait(1200);
  await shot('pomodoro-crt-countdown');

  // Long rest and reminders live in settings; reminders can change while a focus runs.
  await a.click('[data-open=settings]');
  await a.until("!!document.querySelector('[data-page=focus]')");
  await a.click('[data-page=focus]');
  await a.until("!!document.querySelector('[data-focus-set=sound]')");
  assert.equal(await a.read("document.querySelector('[data-focus-set=longRest]').disabled"), true, '进行中不能改长休息');
  const sound = (await status()).settings.sound;
  await a.click('[data-focus-set=sound]');
  const deadline = Date.now() + 5000;
  while ((await status()).settings.sound === sound) {
    if (Date.now() > deadline) throw Error('设置页的阶段提示音没有生效');
    await wait(50);
  }
  await shot('pomodoro-settings');
  await a.click('[data-focus-set=sound]');
  await a.click('[data-nav=close]');

  await a.click('.focus-btn');
  await a.until(open);
  await a.click('[data-focus=end]');
  await a.until("!document.querySelector('.focus-btn').classList.contains('timing') && document.querySelector('.focus-btn .tip').textContent === '番茄钟'");
  assert.equal((await status()).phase, undefined);
  await dismiss();
  console.log('番茄钟：小弹层、开始、倒计时与外圈、专注时打字、暂停、继续、CRT 倒计时、设置页提醒和结束通过。');
}
