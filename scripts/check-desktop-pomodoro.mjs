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

/** The desk clock: start, the dial and its phase edge, typing through focus, pause, resume,
 *  reminders under "计时与提醒", the CRT countdown and end. `shot(name)` saves a screenshot. */
export async function checkPomodoroFlow(window, shot = async () => {}, realInput) {
  const a = actions(window);
  if (realInput) a.click = realInput.click;
  const dismiss = realInput ? realInput.escape : () => a.click('.focus-panel-close');
  const panelOpen = "!document.querySelector('.focus-panel').hidden";
  const idle = "!!document.querySelector('.focus-toggle') && !document.querySelector('.focus-toggle').hidden";
  await a.until(idle);
  // A fresh profile has no model, so startup opens settings once its checks finish; let that land first.
  await a.until("document.querySelector('#ws .wh b')?.textContent.trim() === '设置'");
  await a.click('[data-nav=close]');
  assert.equal(await a.read("!!document.querySelector('[data-page=focus]')"), false, '设置页不再有番茄钟一页');
  await a.click('.focus-toggle');
  await a.until("!document.querySelector('#focus-clock').hidden && /轮，共/.test(document.querySelector('.focus-total').textContent)");
  await shot('pomodoro-clock-idle');
  await a.click('.focus-setup [type=submit]');
  try {
    await a.until("document.querySelector('.focus-dial')?.checkVisibility({ visibilityProperty: true })");
  } catch (cause) {
    const state = await status().catch(() => undefined);
    throw Error('点击开始后桌面没有显示倒计时；后台' + (state?.phase ? (state.phase.paused ? '已暂停' : '正在计时') : '仍是空闲'), { cause });
  }
  const running = (await status()).phase;
  assert.equal(running?.kind, 'work');
  assert.equal(running.paused, false);
  const time = "document.querySelector('.focus-dial').textContent.trim()";
  const shown = await a.read(time);
  assert.match(shown, /^\d{2}:\d{2}$/);
  await a.until(time + ' !== ' + JSON.stringify(shown));
  assert.ok(await a.read(time) < shown, '表盘时间应递减');
  assert.ok((await status()).phase.remainingMs < running.remainingMs, '倒计时应递减');
  const edge = "parseFloat(document.querySelector('.focus-ring').style.getPropertyValue('--xp'))";
  const before = await a.read(edge);
  await a.until(`${edge} > ${before}`);
  await shot('pomodoro-clock-running');
  // She types through the focus phase even with nothing of her own running.
  await a.until("window.mikuCheck?.scene()?.action === 'typing'", 30_000);
  assert.equal(await a.read("window.mikuCheck.scene().monitor"), 'replay', '打字时显示器是 PowerShell');

  await a.click('.focus-dial');
  await a.until(panelOpen);
  assert.match(await a.read("document.querySelector('.focus-today').textContent"), /^今日专注/);
  await a.click('.focus-running [data-focus=pause]');
  await a.until("!!document.querySelector('.focus-running [data-focus=resume]') && !document.querySelector('#focus-clock').inert");
  const paused = (await status()).phase;
  assert.equal(paused.id, running.id);
  assert.equal(paused.paused, true);
  assert.match(await a.read("document.querySelector('.focus-stage').textContent"), /已暂停$/);
  await a.click('.focus-running [data-focus=resume]');
  await a.until("!!document.querySelector('.focus-running [data-focus=pause]') && !document.querySelector('#focus-clock').inert");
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
  await a.click('[name=sound]');
  // Close the panel: the countdown stays on the dial and the CRT.
  await dismiss();
  await a.until('!(' + panelOpen + ')');
  await wait(1200);
  await shot('pomodoro-crt-countdown');

  await a.click('.focus-dial');
  await a.until(panelOpen);
  await a.click('.focus-running [data-focus=end]');
  await a.until(idle + " && document.querySelector('.focus-dial').hidden");
  assert.equal((await status()).phase, undefined);
  console.log('番茄钟：桌面时钟、开始、倒计时与外圈、专注时打字、暂停、继续、提醒、CRT 倒计时和结束通过。');
}
