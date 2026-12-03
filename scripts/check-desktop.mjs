// Launch the production entry with a fresh local profile and a loopback model fixture.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { app, screen } from 'electron';
import { request } from '../dist/client.js';
import { seedConversation, checkDesktopControls } from './check-desktop-controls.mjs';
import { checkDesktopPomodoro, checkPomodoroFlow } from './check-desktop-pomodoro.mjs';
import { checkDesktopWrite } from './check-desktop-write.mjs';

const profile = mkdtempSync(join(tmpdir(), 'miku-desktop-check-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
const dpi125 = process.argv.includes('--dpi125');
if (dpi125) app.commandLine.appendSwitch('force-device-scale-factor', '1.25');
const evidence = process.argv.includes('--screenshots') && fileURLToPath(new URL('../docs/acceptance/desktop-delegation/', import.meta.url));
if (evidence) mkdirSync(evidence, { recursive: true });
process.env.MIKU_HOME = join(profile, 'state');
const detailed = dpi125 || Boolean(evidence) || process.argv.includes('--emulate-viewport') || process.argv.includes('--detailed');
if (detailed) seedConversation(process.env.MIKU_HOME);

const emulatedViews = new WeakSet();
function restoreDesktopViewport(page) {
  if (emulatedViews.delete(page)) page.disableDeviceEmulation();
}

async function resizeDesktop(window, width, height) {
  const page = window.webContents;
  restoreDesktopViewport(page);
  const { workAreaSize } = screen.getDisplayMatching(window.getBounds());
  // Reproduce a constrained runner on a full-size display.
  const constrained = process.argv.includes('--emulate-viewport');
  const physical = [Math.min(width, workAreaSize.width, constrained ? 1024 : width),
    Math.min(height, workAreaSize.height, constrained ? 768 : height)];
  const before = window.getSize();
  if (!before.every((size, i) => Math.abs(size - physical[i]) <= 2)) {
    console.log(`Resizing desktop from ${before.join('×')} to ${physical.join('×')} for layout ${width}×${height}`);
    window.setSize(...physical);
  }
  const outer = window.getSize(), content = window.getContentSize();
  const native = outer.every((size, i) => Math.abs(size - [width, height][i]) <= 2);
  if (!native) {
    if (evidence) throw Error(`Native screenshots requested at ${width}×${height}, window measured ${outer.join('×')}`);
    const scale = Math.min(1, content[0] / width, content[1] / height);
    const viewport = { width, height };
    page.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: viewport, viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0, viewSize: viewport, scale });
    emulatedViews.add(page);
    console.log(`Desktop layout ${width}×${height} emulated in native window ${outer.join('×')}`);
  }
  const expected = native ? content : [width, height];
  const end = Date.now() + 10000;
  for (;;) {
    const viewport = await page.executeJavaScript('[innerWidth, innerHeight]');
    if (viewport.every((size, i) => Math.abs(size - expected[i]) <= 1)) return;
    if (Date.now() > end) throw Error(`Desktop viewport expected ${expected.join('×')}, measured ${viewport.join('×')} in native window ${outer.join('×')}`);
    await wait(50);
  }
}

const deadline = Date.now() + 90000;
let stage = 'startup';
const timeout = setTimeout(() => { console.error('Desktop check timed out during ' + stage); app.exit(1); }, 300000);
app.once('browser-window-created', async (_event, window) => {
  let code = 1;
  try {
    await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    const page = window.webContents;
    while (!await page.executeJavaScript("document.querySelector('#loading').hidden && !!document.querySelector('[data-open=tasks]')")) {
      if (Date.now() > deadline) throw Error('Room or task controls did not load');
      await wait(200);
    }
    const ready = await page.executeJavaScript("window.miku.request('/health')");
    assert.equal(ready.status, 'ready');
    const music = await page.executeJavaScript("window.miku.music.list()");
    assert.equal(music.folder, fileURLToPath(new URL('../music', import.meta.url)));
    assert.ok(music.files.length > 0, 'The bundled playlist is empty');
    const playlist = readFileSync(new URL('../music/playlist.m3u8', import.meta.url), 'utf8').trimEnd().split(/\r?\n/);
    assert.deepEqual(music.files.slice(0, playlist.length), playlist);
    const trackUrl = '/music/' + encodeURIComponent(music.files[0]);
    assert.equal(await page.executeJavaScript(`fetch(${JSON.stringify(trackUrl)}).then(r => r.ok)`), true);
    if (dpi125) assert.equal(await page.executeJavaScript('devicePixelRatio'), 1.25);

    if (detailed) {
      const capture = evidence ? { dir: evidence, suffix: dpi125 ? '-125pct' : '' } : undefined;
      stage = '番茄钟详细验收';
      const active = await checkDesktopPomodoro(window, capture, resizeDesktop);
      stage = '模型设置与聊天详细验收';
      await checkDesktopControls(active, capture, resizeDesktop, restoreDesktopViewport);
    } else {
      await page.executeJavaScript("document.querySelector('[data-open=tasks]').click()");
      assert.match(await page.executeJavaScript("document.querySelector('#ws').textContent"), /还没有交给她的事/);
      await page.executeJavaScript("document.querySelector('[data-nav=close]').click()");
      console.log('桌面启动：房间、后台、歌单和任务列表通过。');
      stage = '番茄钟';
      let clockFailed = false;
      try { await checkPomodoroFlow(window); }
      catch (error) { console.error(error); clockFailed = true; }

      stage = '模型设置与委托写文件';
      await checkDesktopWrite(window, profile);
      if (clockFailed) return;
    }
    code = 0;
  } catch (error) { console.error(stage, error); }
  finally {
    await request(process.env.MIKU_HOME, '/shutdown', {}).catch(() => {});
    clearTimeout(timeout);
    app.exit(code);
  }
});
await import('../desktop/main.js');
