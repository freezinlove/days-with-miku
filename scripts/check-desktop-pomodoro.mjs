import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { request } from '../dist/client.js';

const start = "document.querySelector('.focus-setup [type=submit]').click()";
const toggle = "document.querySelector('.focus-toggle').click()";
const dial = "document.querySelector('.focus-dial').click()";
const status = () => request(process.env.MIKU_HOME, '/pomodoro');

function actions(window) {
  const read = code => window.webContents.executeJavaScript(code);
  const until = async code => {
    const deadline = Date.now() + 10000;
    while (!await read(code)) {
      if (Date.now() > deadline) throw Error('等待 Electron 番茄钟界面超时：' + code);
      await wait(50);
    }
  };
  const click = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`);
  return { read, until, click };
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
