// Windows shell. Owns the window, starts or joins the user's backend, and relays the
// product protocol to the page. The page never sees the backend token.
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, Tray, Notification, net, powerMonitor, protocol, session, shell } from 'electron';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { appendFileSync, constants, closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { closeDesktop, stopDesktop, maintain, replaceLegacyBackend, startupConfig, stopWhenIdle } from './maintenance.js';
import { mirrorUrl, releaseUpdates } from './updates.js';
import { closePreview, openPreview, resultOpenPath, servePreview, serveRange } from './preview.js';
import { desktopPomodoro } from './pomodoro.js';
import { desktopPresence } from './presence.js';
import { desktopPet } from './pet.js';
import { isMusicFile, musicDirectory, musicTags, playlists } from './music-folder.js';
import { events, request, sendRoomAction, sendTyping } from '../dist/client.js';

const root = fileURLToPath(new URL('../', import.meta.url));
// Own name, so preferences live in their own user-data folder.
app.setName('Days with Miku');
// Keep the scene clock running during the one-minute grace period without
// overriding the page's visibility (including full occlusion on Windows).
app.commandLine.appendSwitch('disable-background-timer-throttling');
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', showWindow);
let tray, trayMenu, pet, muteAway = false;
function showWindow() {
  const win = mainWindow;
  if (!win || win.isDestroyed() || exiting) return;
  if (win.webContents.isCrashed()) win.reload();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function reportAudio() {
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isCrashed()) return;
  win.webContents.send('app:audio', { muteAway,
    background: !win.isFocused() || win.isMinimized() || !win.isVisible() });
}

function setupTray(icon) {
  if (process.platform !== 'win32') return;
  try {
    tray = new Tray(icon);
    tray.setToolTip(app.getName());
    tray.on('click', showWindow);
    trayMenu = Menu.buildFromTemplate([
      { label: '打开 Days with Miku', click: showWindow },
      { label:'fufu', submenu:[
        { id:'pet-enabled', label:'启用 fufu', type:'checkbox', checked:pet.status().enabled,
          click:item=>{
            try { savePrefs({petEnabled:item.checked}); }
            catch { item.checked=!item.checked; dialog.showErrorBox('无法保存 fufu 设置','请检查桌面配置目录是否可写。'); }
          } },
        { label:'暂停键鼠联动', id:'pet-pause', enabled:pet.status().input,
          click:()=>pet.disableInput() },
        { label:'这次先隐藏', click:()=>pet.hide() },
        { label:'重置位置', click:()=>pet.reset() },
      ] },
      { id: 'mute-away', label: '失去焦点时静音', type: 'checkbox', checked: muteAway, click: item => {
        try { savePrefs({ muteAway: item.checked }); }
        catch {
          item.checked = muteAway;
          dialog.showErrorBox('无法保存静音设置', '请检查桌面配置目录是否可写。');
        }
      } },
      { type: 'separator' },
      { label: '退出', click: requestExit },
    ]);
    tray.setContextMenu(trayMenu);
  } catch (error) {
    trayMenu = undefined;
    tray?.destroy();
    tray = undefined;
    console.warn('系统托盘不可用，关窗将安全退出', error.message);
  }
}

async function requestExit() {
  if (maintaining || exiting || !mainWindow) return;
  maintaining = true;
  pet?.pause(true);
  try {
    if (!await closeDesktop(mainWindow, config.dataDir, pomodoro, presence)) return;
    exiting = true;
    mainWindow?.destroy();
  } catch (error) {
    dialog.showErrorBox('未能确认后台退出', error.message.includes('npm run cli') ? '后台连接已断开，请重新选择退出。' : error.message);
  } finally { maintaining = false; if (!exiting) pet?.pause(false); }
}

let config, updates, maintaining = false, exiting = false;
const prefsPath = () => join(app.getPath('userData'), 'desktop.json');
const desktopUrl = 'miku://app/web/index.html';
let pomodoro, presence, mainWindow, composerId;

function prefs() {
  try { return JSON.parse(readFileSync(prefsPath(), 'utf8')); } catch { return {}; }
}
let inputPaused=false;
function savePrefs(value) {
  const next = { ...prefs(), ...value };
  // A failed pause stays in force until persisted or explicitly reversed.
  if (inputPaused && value.petInput!==true) next.petInput=false;
  try {
    writeFileSync(prefsPath(), JSON.stringify(next, null, 2));
    inputPaused=false;
  } catch (error) {
    if (pet && value.petInput===false) {
      inputPaused=true;
      pet.configure({...next,petInput:false});
      if (trayMenu) trayMenu.getMenuItemById('pet-pause').enabled=false;
    }
    throw error;
  }
  if (pet && ['petEnabled','petInput','petPreview','petScale'].some(key=>Object.hasOwn(value,key))) {
    pet.configure(next);
    if (trayMenu) {
      trayMenu.getMenuItemById('pet-enabled').checked = pet.status().enabled;
      trayMenu.getMenuItemById('pet-pause').enabled = pet.status().input;
    }
  }
  if (Object.hasOwn(value, 'muteAway')) {
    muteAway = !!next.muteAway;
    if (trayMenu) trayMenu.getMenuItemById('mute-away').checked = muteAway;
    reportAudio();
  }
  return next;
}
const bundledMusic = join(root, 'music');
const musicFolder = () => prefs().musicFolder || bundledMusic;
let playableFolder, activeFiles = [], tags;

function musicChanged() {
  tags = undefined;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('music:changed');
}
const music = musicDirectory(musicChanged);
const albums = () => playlists(prefs(), bundledMusic);
function migrateMusicFolder() {
  const old = prefs();
  if (old.musicFolder && !old.playlists) savePrefs({ playlists: playlists(old, bundledMusic).slice(1) });
}

// A terminal may already have started a backend for this profile.
async function ensureBackend() {
  const compatible = health => health?.protocol === 1 && health.version === appVersion && health.desktopExit;
  const existing = await request(config.dataDir, '/health').catch(() => null);
  if (existing) {
    if (compatible(existing)) return true;
    if (!existing.protocol) {
      if (!await replaceLegacyBackend(config.dataDir)) return false;
    } else await stopWhenIdle(config.dataDir);
  }
  const log = openSync(resolve(config.dataDir, 'server.log'), 'a');
  const child = spawn(process.execPath, [join(root, 'dist/server.js')], {
    detached: true, windowsHide: true, stdio: ['ignore', log, log],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', MIKU_HOME: config.dataDir,
      ...(app.isPackaged ? { MIKU_PYTHON: join(process.resourcesPath, 'python', 'python.exe') } : {}) },
  });
  closeSync(log);
  child.unref();
  for (let i = 0; i < 150; i++) {
    await wait(100);
    const health = await request(config.dataDir, '/health').catch(() => null);
    if (compatible(health)) return true;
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
      mount === 'music' ? playableFolder || musicFolder() : Object.hasOwn(base, mount) && base[mount];
    if (!dir) return new Response('not found', { status: 404 });
    const file = resolve(dir, rest.join('/') || 'index.html');
    if (!file.startsWith(resolve(dir) + sep)) return new Response('forbidden', { status: 403 });
    if (mount === 'music' && !isMusicFile(file)) return new Response('forbidden', { status: 403 });
    // Electron's file fetch can ignore Range, making a seek after pause
    // restart the song. Serve only the runner's local audio as seekable media.
    const runnerAudio = /^\/web\/games\/(music\/note-runner\/0[1-6]\.mp3|art\/note-runner-cheer\.ogg)$/.test(url.pathname);
    if (runnerAudio && !existsSync(file)) return new Response('not found', { status: 404 });
    const response = runnerAudio
      ? await serveRange(file, file.endsWith('.ogg') ? 'audio/ogg' : 'audio/mpeg', requestInfo, new Headers())
      : await net.fetch(pathToFileURL(file).href, { headers: requestInfo.headers });
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', "frame-ancestors 'none'");
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    if (mount === 'music') headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, headers });
  });
}

function relay(window, abort) {
  void events(config.dataDir, event => {
    if (window.isDestroyed() || abort.signal.aborted) return;
    if (event.type === 'snapshot') {
      composerId = event.composerId;
      presence.connect(composerId);
    }
    window.webContents.send('api:event', event);
  }, abort.signal, connected => {
    if (window.isDestroyed() || abort.signal.aborted) return;
    if (!connected) { composerId = undefined; presence.connect(undefined); }
    window.webContents.send('api:connection', connected);
  }, { desktop: true });
}

function handle(channel, action) {
  ipcMain.handle(channel, (event, ...args) => {
    // A request queued before teardown can outlive its main frame.
    const frame = event.senderFrame;
    if (!frame || frame.isDestroyed() || event.sender.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return;
    if (event.sender !== mainWindow.webContents || frame !== event.sender.mainFrame || frame.url !== desktopUrl) throw Error('请求来源无效');
    return action(event, ...args);
  });
}

if (process.env.MIKU_DEBUG_FOCUS === '1') {
  handle('focus:trace', (_event, kind, action, reason) => {
    if (!['voice', 'director'].includes(kind) ||
        ![action, reason].every(value => typeof value === 'string' && /^[a-z0-9A-B/-]{1,64}$/.test(value))) return;
    appendFileSync(resolve(config.dataDir, 'server.log'), '[' + kind + '] ' + new Date().toISOString() + ' ' + action + ' ' + reason + '\n');
  });
}

const discoveries = new Map();
handle('directory:cancel', (_event, id) => discoveries.get(id)?.abort());
handle('api:request', async (_event, path, body) => {
  if (typeof path !== 'string' || !path.startsWith('/')) throw new Error('无效的请求路径');
  if (['/maintenance', '/shutdown', '/presence'].includes(new URL('http://127.0.0.1' + path).pathname)) throw Error('请通过桌面应用操作后台。');
  if (path === '/typing') return sendTyping(config.dataDir, body, composerId);
  // Visibility can change while the window or backend is already closing.
  if (path === '/room-action') return composerId ? sendRoomAction(config.dataDir, body?.action, composerId).catch(() => null) : null;
  if (servicing && body !== undefined) throw Error('正在维护数据，请稍后再试。');
  if (path === '/connections/discover' && typeof body?.discoveryId === 'string') {
    const { discoveryId, ...input } = body;
    const controller = new AbortController();
    discoveries.set(discoveryId, controller);
    try { return await request(config.dataDir, path, input, 60000, controller.signal); }
    catch (error) { if (!controller.signal.aborted) throw error; }
    finally { if (discoveries.get(discoveryId) === controller) discoveries.delete(discoveryId); }
    return;
  }
  return request(config.dataDir, path, body, 60000).catch(error => {
    if (error.message.includes('npm run cli')) throw Error('后台暂时无法连接，请稍后再试。');
    throw error;
  });
});
handle('music:list', async () => {
  const folder = musicFolder();
  const listing = await music.list(folder);
  if (folder === musicFolder() && !listing.unavailable) {
    playableFolder = folder;
    activeFiles = listing.files;
  }
  return { ...listing, playlists: albums() };
});
handle('music:tags', (_event, folder) => {
  if (folder !== playableFolder || folder !== musicFolder() || folder === bundledMusic) return [];
  return tags ??= musicTags(folder, activeFiles);
});
handle('music:counts', async () => Promise.all(albums().map(async ({ folder }) =>
  ({ folder, count: (await music.scan(folder)).files?.length }))));
handle('music:choose', async event => {
  const current = musicFolder();
  const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'], defaultPath: current });
  const folder = result.filePaths[0];
  if (result.canceled || !folder) return;
  const items = albums();
  const next = playlists({ playlists: items, musicFolder: folder }, bundledMusic);
  if (items.length === next.length) throw Error('这个文件夹已经在歌单里了。');
  savePrefs({ playlists: next.slice(1) });
  musicChanged();
});
handle('music:edit', async (_event, action, folder, name) => {
  const items = albums();
  const item = items.find(p => p.folder === folder);
  if (!item) throw Error('歌单已变化，请重新选择。');
  if (action === 'select') {
    savePrefs({ musicFolder: item.bundled ? '' : folder, playlists: items.slice(1) });
    music.select(folder);
  } else {
    if (item.bundled) throw Error('内置歌单不能修改。');
    if (action === 'rename' && typeof name === 'string' && name.trim()) item.name = name.trim();
    else if (action === 'remove') items.splice(items.indexOf(item), 1);
    else throw Error('请填写歌单名称。');
    const reset = action === 'remove' && folder === musicFolder();
    savePrefs({ playlists: items.slice(1), ...(reset && { musicFolder: '' }) });
    if (reset) music.select(bundledMusic);
  }
  musicChanged();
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
// Never probe a network path automatically from a message.
handle('preview:missing', async (_event, path) => {
  // Only a confirmed missing local file permits a same-turn correction.
  if (typeof path !== 'string' || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path)) return false;
  try { await stat(path); return false; }
  catch (error) { return error.code === 'ENOENT' || error.code === 'ENOTDIR'; }
});
handle('preview:document', async (_event, path) => {
  if (typeof path !== 'string' || !/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(path) || !/\.(?:md|markdown)$/i.test(path)) return false;
  try {
    await access(path, constants.R_OK);
    return (await stat(path)).isFile();
  } catch { return false; }
});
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
handle('app:info', async () => ({ dataDir: config.dataDir, version: appVersion, canMove: process.env.MIKU_HOME === undefined,
  update: updates?.get(), fullScreen: mainWindow.isFullScreen() }));
handle('app:fullscreen', (event, active) => {
  if (typeof active !== 'boolean') throw Error('无效的显示模式');
  BrowserWindow.fromWebContents(event.sender).setFullScreen(active);
});
handle('app:update', (_event, action, version) => {
  if (!updates || maintaining || exiting) throw Error('暂时无法更新。');
  return updates.action(action, version);
});
let servicing = false;
function beginMaintenance() {
  servicing = true;
  pet?.pause(true);
  mainWindow.webContents.send('app:maintenance', true);
}
async function pauseForMaintenance() {
  beginMaintenance();
  await pomodoro.pausePolling();
}
let busyUpdate;
async function installUpdate(version, confirmed) {
  if (!updates) throw Error('当前版本不支持自动更新。');
  const prior = busyUpdate;
  busyUpdate = undefined;
  let stopped = false;
  try {
    // Protect drafts, but keep the timer ticking through a slow feed or hash check.
    beginMaintenance();
    const installed = await updates.install(version, async () => {
      await pomodoro.pausePolling();
      const { pid, desktopExit } = await request(config.dataDir, '/health');
      if (!desktopExit || !Number.isSafeInteger(pid) || pid <= 0) throw Error('无法确认后台状态。');
      const force = confirmed === true && prior?.pid === pid && prior.version === version;
      stopped = await stopDesktop(config.dataDir, pomodoro, pid, force);
      if (!stopped) busyUpdate = { pid, version };
      return stopped;
    });
    if (!installed) return { busy: !!busyUpdate };
  } catch (error) {
    if (!stopped) throw error;
    if (!await ensureBackend().catch(() => false)) throw Error('后台未能恢复，请重新打开应用。');
    throw Error('未能启动安装程序，请重试或手动下载。');
  }
  exiting = true;
  pomodoro.close();
  presence.close();
  app.quit();
}

handle('app:maintain', async (_event, action, version, confirmed) => {
  if (maintaining || exiting) throw Error('操作进行中，请稍候。');
  maintaining = true;
  try {
    if (action === 'install') return await installUpdate(version, confirmed);
    if (updates?.get().phase === 'downloading') throw Error('正在下载更新，请稍后重试。');
    return await maintain(mainWindow, action, config.dataDir, ensureBackend, () => { exiting = true; }, pauseForMaintenance);
  } finally {
    if (servicing && !exiting) {
      servicing = false;
      pet?.pause(false);
      mainWindow?.webContents.send('app:maintenance', false);
      pomodoro.resumePolling();
    }
    maintaining = false;
  }
});
handle('prefs:get', async () => prefs());
handle('pet:settings', () => pet?.status());
handle('pet:attention', (_event,badge,text) => pet?.letter(badge,text));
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
    webPreferences: {
      preload: join(root, 'desktop/preload.cjs'), contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required',
      additionalArguments: [
        ...(!app.isPackaged && process.env.MIKU_PERF_OUTPUT && process.argv.includes('--perf') ? ['--miku-scene-check'] : []),
        ...(process.env.MIKU_DEBUG_FOCUS === '1' ? ['--miku-debug-focus'] : []),
      ],
    },
  });
  // The taskbar otherwise pins the development host (electron.exe) without our entry point.
  if (process.platform === 'win32' && !app.isPackaged) {
    window.setAppDetails({
      appId: 'freezinlove.DaysWithMiku', appIconPath: icon, relaunchDisplayName: app.getName(),
      relaunchCommand: '"' + process.execPath + '" "' + fileURLToPath(import.meta.url) + '"',
    });
  }
  muteAway = !!prefs().muteAway;
  if (process.platform==='win32') pet=desktopPet(window,prefs,savePrefs,chat=>{
    showWindow();
    if (chat && !exiting) window.webContents.send('pet:chat');
  }, presence.updatePresence);
  setupTray(icon);
  window.once('ready-to-show', () => window.show());
  for (const event of ['focus', 'blur', 'hide', 'show', 'minimize', 'restore']) window.on(event, reportAudio);
  window.webContents.on('did-finish-load', reportAudio);
  window.on('session-end', () => { exiting = true; pet?.pause(true); pomodoro.close(); presence.close(); });
  let lastCrash = 0;
  window.webContents.on('render-process-gone', () => {
    if (exiting || !window.isVisible()) return;
    // Avoid a reload loop. A later tray click can retry after a repeated crash.
    if (Date.now() - lastCrash > 10000) window.reload();
    else dialog.showErrorBox('房间加载失败', '可从系统托盘重新打开窗口。后台任务仍在运行。');
    lastCrash = Date.now();
  });
  pomodoro.bind(window);
  presence.bind(window);
  window.on('close', event => {
    if (exiting) return;
    event.preventDefault();
    if (maintaining) return;
    if (!tray || tray.isDestroyed()) return void requestExit();
    window.hide();
    presence.toTray();
    if (!prefs().trayHint && Notification.isSupported()) {
      try {
        const hint = new Notification({ title: app.getName(), body: '仍在后台运行。可从系统托盘打开或退出。', silent: true });
        hint.on('click', showWindow);
        hint.show();
        savePrefs({ trayHint: true });
      } catch (error) { console.warn('托盘提示未能显示', error.message); }
    }
  });
  editMenu(window);
  const reportMode = () => window.webContents.send('app:fullscreen-state', window.isFullScreen());
  window.on('enter-full-screen', reportMode);
  window.on('leave-full-screen', reportMode);
  window.webContents.on('before-input-event', (event, input) => {
    if (input.key !== 'F11' || input.alt || input.control || input.meta || input.shift) return;
    event.preventDefault();
    if (input.type === 'keyDown' && !input.isAutoRepeat) window.setFullScreen(!window.isFullScreen());
  });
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
  window.on('focus', () => music.recover());
  window.on('closed', () => { mainWindow = undefined; music.stop(); release(); });
  await window.loadURL(desktopUrl);
}

app.whenReady().then(async () => {
  config = await startupConfig();
  if (!config) return app.quit();
  migrateMusicFolder();
  serve();
  if (app.isPackaged && process.platform === 'win32') {
    app.setAppUserModelId('freezinlove.DaysWithMiku');
    const { default: updater } = await import('electron-updater');
    updates = releaseUpdates(appVersion, prefs, savePrefs, state => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('app:update-state', state);
    }, {
      cacheDir: join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'days-with-miku-updater'),
      github: () => new updater.NsisUpdater(),
      mirror: () => new updater.NsisUpdater({ provider: 'generic', url: mirrorUrl, useMultipleRangeRequest: false }),
    });
    updates.start();
  }
  // Keep Electron's development notification identity separate from the window's taskbar ID.
  if (process.platform === 'win32' && !app.isPackaged) app.setAppUserModelId(process.execPath);
  pomodoro = desktopPomodoro((path, body) => request(config.dataDir, path, body, 2500), showWindow);
  presence = desktopPresence(body => request(config.dataDir, '/presence', body, 2500),
    powerMonitor, () => pet?.state() ?? 'away');
  if (!await ensureBackend()) return app.quit();
  await open();
  app.on('activate', showWindow);
}).catch(error => {
  dialog.showErrorBox('Days with Miku', error instanceof SyntaxError ? '配置文件不是有效的 JSON。' : String(error.message ?? error));
  app.quit();
});
app.on('before-quit', event => {
  if (exiting || !mainWindow) return;
  event.preventDefault();
  void requestExit();
});
app.on('window-all-closed', () => { tray?.destroy(); app.quit(); });
