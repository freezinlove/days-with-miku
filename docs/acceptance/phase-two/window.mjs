// Run a page check in its own temporary Electron profile without a backend or the 3D engine.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export function checkWindow(check, ...args) {
  const dir = mkdtempSync(join(tmpdir(), 'miku-ui-check-'));
  app.setPath('userData', dir);
  const url = path => pathToFileURL(resolve(path)).href;
  const html = readFileSync('web/index.html', 'utf8').replace(/<script[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/<link.*href="\/fonts.*>/g, '').replace('href="style.css"', 'href="' + url('web/style.css') + '"');
  writeFileSync(join(dir, 'check.html'), html);
  app.whenReady().then(async () => {
    const win = new BrowserWindow({show:false,width:1366,height:800,webPreferences:{backgroundThrottling:false}});
    await win.loadFile(join(dir,'check.html'));
    console.log(await win.webContents.executeJavaScript('(' + check.toString() + ')(...' + JSON.stringify([url('.')+'/', ...args]) + ')'));
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
}
