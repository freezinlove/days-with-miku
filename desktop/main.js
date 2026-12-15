// Windows shell. Owns the window, starts or joins the user's backend, and relays the
// product protocol to the page. The page never sees the backend token.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, protocol, session, shell } from 'electron';
import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { loadConfig } from '../dist/config.js';
import { closePreview, openPreview, resultOpenPath, servePreview } from './preview.js';
import { desktopPomodoro } from './pomodoro.js';
import { desktopPresence } from './presence.js';
import { events, request, sendRoomAction, sendTyping } from '../dist/client.js';

const root = fileURLToPath(new URL('../', import.meta.url));
// Own name, so preferences live in their own user-data folder.
app.setName('Days with Miku');
// Keep the scene clock running during the one-minute grace period without
// overriding the page's visibility (including full occlusion on Windows).
app.commandLine.appendSwitch('disable-background-timer-throttling');
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (mainWindow.isVisible()) mainWindow.focus();
  // A window still loading will show itself at ready-to-show.
});
const config = loadConfig();
const prefsPath = () => join(app.getPath('userData'), 'desktop.json');
const audio = new Set(['.mp3', '.ogg', '.flac', '.wav', '.m4a', '.aac', '.opus']);
const desktopUrl = 'miku://app/web/index.html';
let pomodoro, presence, mainWindow, composerId;

function prefs() {
  try { return JSON.parse(readFileSync(prefsPath(), 'utf8')); } catch { return {}; }
}
function savePrefs(value) {
  const next = { ...prefs(), ...value };
  writeFileSync(prefsPath(), JSON.stringify(next, null, 2));
  return next;
}
const bundledMusic = join(root, 'music');
const musicFolder = () => prefs().musicFolder || bundledMusic;

// The backend outlives the window. Join a running one, otherwise start it detached.
async function ensureBackend() {
  try { await request(config.dataDir, '/health'); return; } catch { /* start below */ }
  const log = openSync(resolve(config.dataDir, 'server.log'), 'a');
  const child = spawn(process.execPath, [join(root, 'dist/server.js')], {
    detached: true, windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MIKU_HOME: config.dataDir },
  });
  closeSync(log);
  child.unref();
  for (let i = 0; i < 150; i++) {
    await wait(100);
    try { await request(config.dataDir, '/health'); return; } catch { /* not ready */ }
  }
  throw new Error('后台没有启动，请查看 ' + resolve(config.dataDir, 'server.log'));
}

// miku://app/<mount>/<path>: the page, the scene engine, the locked scene bundle, Three.js and music.
function mounts() {
  const lock = JSON.parse(readFileSync(join(root, 'scene-assets.lock.json'), 'utf8'));
  return {
    web: join(root, 'web'), scene: join(root, 'scene'), assets: join(root, 'scene-assets', lock.bundle),
    three: join(root, 'node_modules/three/build'), addons: join(root, 'node_modules/three/examples/jsm'),
    pdfjs: join(root, 'node_modules/pdfjs-dist'), syntax: join(root,'node_modules/@highlightjs/cdn-assets/es'),
    videojs: join(root, 'node_modules/@videojs/cdn'), csv: join(root, 'node_modules/papaparse'),
    fonts: join(root, 'node_modules/@fontsource/noto-sans-sc'),
  };
}
protocol.registerSchemesAsPrivileged([{ scheme: 'miku', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } }]);

function serve() {
  const base = mounts();
  // Only the desktop document can use the ordinary copy-to-clipboard permission.
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
    permission === 'clipboard-sanitized-write' && origin === 'miku://app');
  session.defaultSession.setPermissionRequestHandler((_contents, permission, answer, details) =>
    answer(permission === 'clipboard-sanitized-write' && details.isMainFrame && details.requestingUrl === 'miku://app/web/index.html'));
  protocol.handle('miku', async requestInfo => {
    const url = new URL(requestInfo.url);
    if (url.hostname !== 'app') return servePreview(requestInfo);
    const [mount, ...rest] = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const dir = ['/dist/preview.js', '/dist/model-limits.js'].includes(url.pathname) ? join(root, 'dist') :
      url.pathname === '/shared/stickers.json' ? join(root, 'shared') :
      mount === 'music' ? musicFolder() : Object.hasOwn(base, mount) && base[mount];
    if (!dir) return new Response('not found', { status: 404 });
    const file = resolve(dir, rest.join('/') || 'index.html');
    if (!file.startsWith(resolve(dir) + sep)) return new Response('forbidden', { status: 403 });
    if (mount === 'music' && !audio.has(extname(file).toLowerCase())) return new Response('forbidden', { status: 403 });
    const response = await net.fetch(pathToFileURL(file).href, { headers: requestInfo.headers });
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(response.body, { status: response.status, headers });
  });
}

function relay(window, abort) {
  let initialized = false;
  void events(config.dataDir, event => {
    if (window.isDestroyed() || abort.signal.aborted) return;
    if (event.type === 'snapshot') composerId = event.composerId;
    window.webContents.send('api:event', event);
  }, abort.signal, connected => {
    if (window.isDestroyed() || abort.signal.aborted) return;
    if (connected && initialized) presence.reconnect();
    if (connected) initialized = true;
    if (!connected) composerId = undefined;
    window.webContents.send('api:connection', connected);
  }, { desktop: true });
}

function handle(channel, action) {
  ipcMain.handle(channel, (event, ...args) => {
    if (event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== desktopUrl) throw Error('请求来源无效');
    return action(event, ...args);
  });
}

handle('api:request', async (_event, path, body) => {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('无效的请求路径');
  if (path === '/typing') return sendTyping(config.dataDir, body, composerId);
  // Visibility can change while the window or backend is already closing.
  if (path === '/room-action') return composerId ? sendRoomAction(config.dataDir, body?.action, composerId).catch(() => null) : null;
  return request(config.dataDir, path, body, 60000);
});
handle('music:list', async () => {
  const folder = musicFolder();
  try {
    const names = (await readdir(folder, { withFileTypes: true }))
      .filter(entry => entry.isFile() && audio.has(extname(entry.name).toLowerCase())).map(entry => entry.name).sort();
    if (relative(bundledMusic, folder) === '') {
      const playlist = await readFile(join(bundledMusic, 'playlist.m3u8'), 'utf8').catch(() => '');
      const remaining = new Set(names);
      const ordered = playlist.split(/\r?\n/).filter(name => remaining.delete(name));
      return { folder, files: [...ordered, ...remaining] };
    }
    return { folder, files: names };
  } catch { return { folder, files: [] }; }
});
handle('music:choose', async event => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'], defaultPath: musicFolder() });
  if (!result.canceled && result.filePaths[0]) savePrefs({ musicFolder: result.filePaths[0] });
  return musicFolder();
});
handle('files:pick', async event => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openFile', 'multiSelections'] });
  return result.canceled ? [] : result.filePaths;
});
handle('files:pick-folder', async event => {
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'] });
  return result.canceled ? null : result.filePaths[0] ?? null;
});
handle('files:kinds', async (_event, paths) => Promise.all((Array.isArray(paths) ? paths : []).filter(path => typeof path === 'string')
  .map(async path => ({ path, directory: await stat(path).then(info => info.isDirectory(), () => false) }))));
handle('files:capture', async (event, rect) => {
  const image = await event.sender.capturePage(rect);
  const file = join(app.getPath('temp'), `miku-annotation-${Date.now()}.png`);
  writeFileSync(file, image.toPNG());
  return file;
});
const resultRequest = path => request(config.dataDir, path);
async function openResultPath(taskId, file, runId, reveal) {
  const path = await resultOpenPath(resultRequest, taskId, file, runId);
  if (reveal) return shell.showItemInFolder(path);
  const error = await shell.openPath(path);
  if (error) throw Error(error);
}
handle('preview:open', (event, taskId, selected, runId) => openPreview(event.sender.id, resultRequest, taskId, selected, runId));
handle('preview:open-path', (_event, taskId, file, runId, folder) => openResultPath(taskId, file, runId, folder));
handle('preview:close', (_event, url) => closePreview(url));
handle('chat:link-menu', async (event, target) => {
  let commands;
  if (target?.kind === 'web') {
    const { href } = target;
    const url = typeof href === 'string' && /^https?:\/\//i.test(href) && !/[\x00-\x1f\x7f]/.test(href) && URL.parse(href);
    if (!url || !['http:', 'https:'].includes(url.protocol)) throw Error('网页链接无效');
    commands = [
      ['在默认浏览器中打开', () => shell.openExternal(url.href)],
      ['复制链接地址', () => clipboard.writeText(href)],
    ];
  } else if (target?.kind === 'file') {
    const { taskId, file, runId } = target;
    if (typeof file !== 'string' || !file || file.includes('\0') ||
        (taskId === undefined ? !isAbsolute(file) : typeof taskId !== 'string' || !taskId) ||
        (runId !== undefined && (typeof runId !== 'string' || !taskId))) throw Error('文件路径无效');
    commands = [
      ['在应用中预览', async () => { await resultOpenPath(resultRequest, taskId, file, runId); return true; }],
      ['用默认应用打开', () => openResultPath(taskId, file, runId, false)],
      ['在文件资源管理器中显示', () => openResultPath(taskId, file, runId, true)],
      ['复制完整路径', async () => clipboard.writeText(await resultOpenPath(resultRequest, taskId, file, runId, { original:true }))],
    ];
  } else throw Error('链接目标无效');

  const window = BrowserWindow.fromWebContents(event.sender);
  return new Promise(resolve => {
    const menu = Menu.buildFromTemplate(commands.map(([label, run]) => ({
      label, click: () => resolve(Promise.resolve().then(run)),
    })));
    menu.popup({ window, frame:event.senderFrame, callback: () => setImmediate(resolve) });
  });
});
handle('shell:open', async (_event, target) => {
  if (typeof target !== 'string') return;
  if (/^https?:\/\//.test(target)) return shell.openExternal(target);
  if (existsSync(target)) return shell.openPath(target);
  throw new Error('找不到 ' + target);
});
handle('shell:show', async (_event, target) => { if (typeof target === 'string' && existsSync(target)) shell.showItemInFolder(target); });
// The app's own version; started as `electron desktop/main.js`, app.getVersion() would report Electron's.
const appVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
handle('app:info', async () => ({ dataDir: config.dataDir, version: appVersion }));
handle('prefs:get', async () => prefs());
handle('prefs:set', async (_event, value) => savePrefs(value && typeof value === 'object' ? value : {}));
handle('pomodoro:command', (_event, action, values) => pomodoro.command(action, values));
handle('presence:visible', (_event, visible) => presence.visible(visible));
handle('room:parked', () => presence.parked());

function editMenu(window) {
  const page = window.webContents;
  page.on('context-menu', async (_event, params) => {
    if (params.frame !== page.mainFrame || params.frameURL !== desktopUrl) return;
    const target = params.sourceType === 'keyboard' ? 'document.activeElement' :
      `document.elementFromPoint(${Number(params.x)},${Number(params.y)})`;
    const field = await page.executeJavaScript(`!!${target}?.matches('#ws .set textarea, #ws .set input:not([type=checkbox],[type=range])')`).catch(() => false);
    if (!field || page.isDestroyed() || page.getURL() !== desktopUrl) return;
    const { isEditable, editFlags: f } = params;
    Menu.buildFromTemplate([
      { label: '撤销', role: 'undo', enabled: isEditable && f.canUndo },
      { label: '重做', role: 'redo', enabled: isEditable && f.canRedo },
      { type: 'separator' },
      { label: '剪切', role: 'cut', enabled: isEditable && f.canCut },
      { label: '复制', role: 'copy', enabled: f.canCopy },
      { label: '粘贴', role: 'paste', enabled: isEditable && f.canPaste },
      { type: 'separator' },
      { label: '全选', role: 'selectAll', enabled: f.canSelectAll },
    ]).popup({ window, frame: params.frame });
  });
}

async function open() {
  if (mainWindow) return;
  const icon = join(root, 'desktop', 'miku.ico');
  const window = mainWindow = new BrowserWindow({
    width: 1600, height: 900, minWidth: 960, minHeight: 540, backgroundColor: '#000000', title: 'Days with Miku',
    icon,
    autoHideMenuBar: true, show: false,
    webPreferences: { preload: join(root, 'desktop/preload.cjs'), contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required' },
  });
  // The taskbar otherwise pins the development host (electron.exe) without our entry point.
  if (process.platform === 'win32' && !app.isPackaged) {
    window.setAppDetails({
      appId: 'freezinlove.DaysWithMiku', appIconPath: icon, relaunchDisplayName: app.getName(),
      relaunchCommand: '"' + process.execPath + '" "' + fileURLToPath(import.meta.url) + '"',
    });
  }
  window.once('ready-to-show', () => window.show());
  pomodoro.bind(window);
  presence.bind(window);
  let closing = false, detached = false;
  window.on('close', event => {
    if (detached) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void Promise.all([
      pomodoro.detach().catch(error => console.error('番茄钟关窗保存失败', error.message)),
      presence.close(),
    ]).finally(() => {
      detached = true;
      if (!window.isDestroyed()) window.close();
    });
  });
  editMenu(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-frame-navigate', event => {
    const url = new URL(event.url);
    const allowed = event.isMainFrame ? url.href === 'miku://app/web/index.html' :
      url.protocol === 'miku:' && url.hostname.startsWith('result-');
    if (!allowed) event.preventDefault();
  });
  const owner = window.webContents.id;
  let stream;
  const release = () => { stream?.abort(); closePreview(owner); };
  window.webContents.on('did-finish-load', () => {
    release(); stream = new AbortController(); relay(window, stream);
  });
  window.on('closed', () => { mainWindow = undefined; release(); });
  await window.loadURL(desktopUrl);
}

app.whenReady().then(async () => {
  serve();
  // Keep Electron's development notification identity separate from the window's taskbar ID.
  if (process.platform === 'win32' && !app.isPackaged) app.setAppUserModelId(process.execPath);
  pomodoro = desktopPomodoro((path, body) => request(config.dataDir, path, body, 2500));
  presence = desktopPresence((state, restored) => request(config.dataDir, '/presence', { state, restored, desktop:true }, 2500));
  try { await ensureBackend(); }
  catch (error) { dialog.showErrorBox('Days with Miku', String(error.message ?? error)); }
  await open();
  app.on('activate', () => void open());
});
// Closing the window leaves the backend and its workers running.
app.on('window-all-closed', () => app.quit());
