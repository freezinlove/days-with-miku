// Launch the production entry with a fresh local profile and a loopback model fixture.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { app } from 'electron';
import { request } from '../dist/client.js';
import { seedConversation, checkDesktopControls } from './check-desktop-controls.mjs';
import { checkDesktopPomodoro } from './check-desktop-pomodoro.mjs';
import { checkDesktopWrite } from './check-desktop-write.mjs';

const profile = mkdtempSync(join(tmpdir(), 'miku-desktop-check-'));
app.setPath('userData', profile);
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
const dpi125 = process.argv.includes('--dpi125');
if (dpi125) app.commandLine.appendSwitch('force-device-scale-factor', '1.25');
const evidence = process.argv.includes('--screenshots') && fileURLToPath(new URL('../docs/acceptance/desktop-delegation/', import.meta.url));
if (evidence) mkdirSync(evidence, { recursive: true });
process.env.MIKU_HOME = join(profile, 'state');
seedConversation(process.env.MIKU_HOME);

const deadline = Date.now() + 90000;
const timeout = setTimeout(() => { console.error('Desktop check timed out'); app.exit(1); }, 170000);
app.once('browser-window-created', async (_event, window) => {
  let code = 1;
  try {
    await new Promise(resolve => window.webContents.once('did-finish-load', resolve));
    let page = window.webContents;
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
    const capture = evidence ? { dir: evidence, suffix: dpi125 ? '-125pct' : '' } : undefined;
    const active = await checkDesktopPomodoro(window, capture);
    await checkDesktopControls(active, capture);
    page = active.webContents;
    await page.executeJavaScript("document.querySelector('[data-open=tasks]').click()");
    assert.match(await page.executeJavaScript("document.querySelector('#ws').textContent"), /还没有交给她的事/);
    await page.executeJavaScript("document.querySelector('[data-nav=close]').click()");
    await checkDesktopWrite(active, profile);
    console.log('Desktop ready: room, preload, bundled music, local backend and empty task list');
    code = 0;
  } catch (error) { console.error(error); }
  finally {
    await request(process.env.MIKU_HOME, '/shutdown', {}).catch(() => {});
    clearTimeout(timeout);
    app.exit(code);
  }
});
await import('../desktop/main.js');
