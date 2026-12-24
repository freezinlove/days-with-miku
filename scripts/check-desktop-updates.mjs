import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { ipcMain } from 'electron';

// Isolated desktop check only. No real feed, installer or user profile.
export async function checkUpdateNotice(window, capture) {
  const page = window.webContents;
  const read = code => page.executeJavaScript(code);
  const click = selector => read('document.querySelector(' + JSON.stringify(selector) + ').click()');
  async function until(code) {
    for (let i=0; i<200; i++) {
      if (await read(code)) return;
      await wait(50);
    }
    throw Error('Timeout: ' + code);
  }
  async function snapshot(name, selector) {
    await read('new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))');
    assert.ok(await read(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      const { x, y, width, height } = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(x + width/2, y + height/2));
    })()`), selector + ' must be reachable');
    await capture(name);
  }
  const version = '0.2.0', installs = [];
  let finish, busy = true, resume;
  const checking = new Promise(resolve => { resume = resolve; });
  function publish(phase, v = version) {
    const value = { phase, version:v, percent:46 };
    page.send('app:update-state', value);
    return value;
  }
  ipcMain.removeHandler('app:update');
  ipcMain.removeHandler('app:maintain');
  ipcMain.handle('app:update', async (_event, action, v) => {
    assert.equal(action, 'download');
    await checking;
    publish('downloading', v);
    return new Promise(resolve => { finish = () => resolve(publish('ready', v)); });
  });
  ipcMain.handle('app:maintain', (_event, action, v, confirmed) => {
    installs.push([action,v,confirmed]);
    return { busy:busy && !confirmed };
  });

  const primary = '#update-notice .b1', close = '#update-notice [data-dismiss]';
  await read("localStorage.setItem('room-tour','done')");
  publish('available');
  await until("!!document.querySelector('#curtain[open] #update-notice:not([hidden])')");
  await until("getComputedStyle(document.querySelector('#update-notice')).opacity==='1'");
  await snapshot('update-greeting', primary);
  await click(primary);
  await until("document.querySelector('#update-notice .b1:disabled')?.textContent==='正在检查…'");
  await snapshot('update-checking', primary);
  resume();
  await until("document.querySelector('#update-notice progress').value===46");
  await click(close);
  assert.ok(await read("document.querySelector('#curtain').open"));
  finish();
  await until("!!document.querySelector('[data-open=settings] .dot.red')");
  assert.equal(installs.length,0);
  assert.ok(await read("document.querySelector('#update-notice').hidden"));
  await click('#curtain');
  await until("!document.body.dataset.intro && !document.body.classList.contains('opening')");
  publish('available','0.2.1');
  await until("!document.querySelector('#update-notice').hidden");
  await click(primary);
  await until("!document.querySelector('#update-notice progress').hidden");
  finish();
  await until("document.querySelector('#update-confirm').open");
  assert.equal(await read('document.activeElement.value'),'cancel');
  await snapshot('update-busy', '#update-confirm .b1');
  await click('#update-confirm .b2');
  await wait(100);
  assert.equal(installs.length,1);
  await click(primary);
  await until("document.querySelector('#update-confirm').open");
  await click('#update-confirm .b1');
  await wait(150);
  assert.deepEqual(installs.at(-1),['install','0.2.1',true]);
  busy = false;
  publish('available','0.2.2');
  await until("document.querySelector('#update-notice b').textContent.includes('0.2.2')");
  await click(primary);
  await until("!document.querySelector('#update-notice progress').hidden");
  finish();
  await wait(150);
  assert.deepEqual(installs.at(-1),['install','0.2.2',false]);
  const links = [];
  ipcMain.removeHandler('shell:open');
  ipcMain.handle('shell:open', (_event, url) => { links.push(url); });
  for (const mirror of [false, true]) {
    page.send('app:update-state', { phase: 'available', version: mirror ? '0.2.4' : '0.2.3', error: '网络中断', mirror });
    await until(`document.querySelector('#update-notice b').textContent.includes('${mirror ? '0.2.4' : '0.2.3'}')`);
    await click('#update-notice [data-manual]');
  }
  assert.deepEqual(links, ['https://github.com/freezinlove/days-with-miku/releases/latest',
    'https://cnb.cool/freezinlove/days-with-miku/-/releases/tag/stable']);
  console.log('开场可操作、关闭后不重启、红点、新版本重提示、忙时确认和空闲一键更新通过。');
}
