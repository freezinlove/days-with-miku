// The only surface the page gets: product requests and events, plus a few desktop operations.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (channel, callback) => {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => { ipcRenderer.removeListener(channel, handler); };
};

const desktopPage = process.isMainFrame && location.href === 'miku://app/web/index.html';
// Document visibility controls room rendering. Main handles focus and desktop presence.
if (desktopPage) {
  const report = () => void ipcRenderer.invoke('presence:visible', document.visibilityState === 'visible').catch(() => {});
  document.addEventListener('visibilitychange', report);
  // A closing document no longer owns a frame by the time the last IPC arrives.
  window.addEventListener('pagehide', () => document.removeEventListener('visibilitychange', report), { once:true });
  window.addEventListener('DOMContentLoaded', report);
}

if (desktopPage) contextBridge.exposeInMainWorld('miku', {
  cancelDiscovery: id => void ipcRenderer.invoke('directory:cancel', id).catch(() => {}),
  sceneCheck: process.argv.includes('--miku-scene-check'),
  focusTrace: process.argv.includes('--miku-debug-focus') ?
    (kind, action, reason) => void ipcRenderer.invoke('focus:trace', kind, action, reason).catch(() => {}) : undefined,
  request: (path, body) => ipcRenderer.invoke('api:request', path, body).catch(error => {
    throw new Error(error.message.replace(/^Error invoking remote method 'api:request': Error:\s*/, ''));
  }),
  onEvent: callback => listen('api:event', callback),
  onConnection: callback => listen('api:connection', callback),
  pet: {
    supported: process.platform === 'win32',
    settings: () => ipcRenderer.invoke('pet:settings'),
    onSettings: callback => listen('pet:settings',callback),
    onChat: callback => listen('pet:chat',callback),
    onSurface: callback => listen('pet:surface',callback),
    attention: (badge,text) => ipcRenderer.invoke('pet:attention',badge,text),
  },
  onRoomVisibility: callback => listen('room:visibility', callback),
  roomParked: () => ipcRenderer.invoke('room:parked'),
  music: { list: () => ipcRenderer.invoke('music:list'), choose: () => ipcRenderer.invoke('music:choose'),
    tags: folder => ipcRenderer.invoke('music:tags', folder),
    counts: () => ipcRenderer.invoke('music:counts'),
    account: (source) => ipcRenderer.invoke('music:account', source),
    login: (source, method) => ipcRenderer.invoke('music:login', source, method),
    poll: (serial, source) => ipcRenderer.invoke('music:poll', serial, source),
    cancel: (serial, source) => ipcRenderer.invoke('music:cancel', serial, source),
    logout: (source) => ipcRenderer.invoke('music:logout', source),
    library: (source) => ipcRenderer.invoke('music:library', source),
    refreshAll: () => ipcRenderer.invoke('music:refresh-all'),
    onAccount: callback => listen('music:account-changed',callback),
    onImport: callback => listen('music:import-progress',callback),
    warm: recovered => ipcRenderer.invoke('music:warm', recovered===true),
    remember: (folder,file,seconds) => ipcRenderer.invoke('music:remember',folder,file,seconds),
    add: (id, selection, source) => ipcRenderer.invoke('music:add', id, selection, source),
    cancelAdd: (id, source) => ipcRenderer.invoke('music:cancel-add', id, source),
    problem: src => ipcRenderer.invoke('music:problem', src),
    timing: src => ipcRenderer.invoke('music:timing', src),
    prepare: (folder, file, slot, id, preload) => ipcRenderer.invoke('music:prepare', folder, file, slot, id, preload),
    cancelPrepare: (slot, id) => ipcRenderer.invoke('music:cancel-prepare', slot, id),
    edit: (action, folder, name) => ipcRenderer.invoke('music:edit', action, folder, name),
    onChanged: callback => listen('music:changed', callback) },
  files: { pick: () => ipcRenderer.invoke('files:pick'), pickFolder: () => ipcRenderer.invoke('files:pick-folder'),
    // Dropped files carry their path only through webUtils; main tells files from folders.
    dropped: files => ipcRenderer.invoke('files:kinds', [...files].map(file => webUtils.getPathForFile(file)).filter(Boolean)),
    info: path => ipcRenderer.invoke('files:info', path),
    openFolder: path => ipcRenderer.invoke('files:open-folder',path),
    paste: bytes => ipcRenderer.invoke('files:paste', bytes),
    capture: rect => ipcRenderer.invoke('files:capture', rect) },
  preview: { missing: path => ipcRenderer.invoke('preview:missing', path),
    document: path => ipcRenderer.invoke('preview:document', path),
    open: (taskId, file, runId) => ipcRenderer.invoke('preview:open', taskId, file, runId), openPath: (taskId,file,runId,folder) => ipcRenderer.invoke('preview:open-path',taskId,file,runId,folder), close: url => ipcRenderer.invoke('preview:close', url),
    onChanged: callback => listen('preview:changed', callback) },
  chatLinkMenu: target => ipcRenderer.invoke('chat:link-menu', target).catch(error => {
    throw new Error(error.message.replace(/^Error invoking remote method 'chat:link-menu': Error:\s*/, ''));
  }),
  shell: { open: target => ipcRenderer.invoke('shell:open', target), show: target => ipcRenderer.invoke('shell:show', target) },
  app: { onAudio: callback => listen('app:audio', callback),
    cache: action => ipcRenderer.invoke('app:cache',action),
    onMaintenance: callback => listen('app:maintenance', callback),
    info: () => ipcRenderer.invoke('app:info'), update: (action, version) => ipcRenderer.invoke('app:update', action, version),
    setFullScreen: active => ipcRenderer.invoke('app:fullscreen', active),
    onFullScreen: callback => listen('app:fullscreen-state', callback),
    onUpdate: callback => listen('app:update-state', callback), maintain: (action, version, confirmed) => ipcRenderer.invoke('app:maintain', action, version, confirmed) },
  prefs: { get: () => ipcRenderer.invoke('prefs:get'), set: value => ipcRenderer.invoke('prefs:set', value) },
  pomodoro: { command: (action, values) => ipcRenderer.invoke('pomodoro:command', action, values),
    onChime: callback => listen('pomodoro:chime', callback),
    onState: callback => listen('pomodoro:state', callback) },
});
