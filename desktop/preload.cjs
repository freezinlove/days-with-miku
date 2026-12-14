// The only surface the page gets: product requests and events, plus a few desktop operations.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (channel, callback) => {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

const desktopPage = process.isMainFrame && location.href === 'miku://app/web/index.html';
// Presence: the window counts as here while the page is visible; a fully covered or minimized
// window turns hidden. Main combines this with window and system events.
if (desktopPage) {
  const report = () => void ipcRenderer.invoke('presence:visible', document.visibilityState === 'visible').catch(() => {});
  document.addEventListener('visibilitychange', report);
  window.addEventListener('DOMContentLoaded', report);
}

if (desktopPage) contextBridge.exposeInMainWorld('miku', {
  request: (path, body) => ipcRenderer.invoke('api:request', path, body).catch(error => {
    throw new Error(error.message.replace(/^Error invoking remote method 'api:request': Error:\s*/, ''));
  }),
  onEvent: callback => listen('api:event', callback),
  onConnection: callback => listen('api:connection', callback),
  onRoomVisibility: callback => listen('room:visibility', callback),
  roomParked: () => ipcRenderer.invoke('room:parked'),
  music: { list: () => ipcRenderer.invoke('music:list'), choose: () => ipcRenderer.invoke('music:choose') },
  files: { pick: () => ipcRenderer.invoke('files:pick'), pickFolder: () => ipcRenderer.invoke('files:pick-folder'),
    // Dropped files carry their path only through webUtils; main tells files from folders.
    dropped: files => ipcRenderer.invoke('files:kinds', [...files].map(file => webUtils.getPathForFile(file)).filter(Boolean)),
    capture: rect => ipcRenderer.invoke('files:capture', rect) },
  preview: { open: (taskId, file, runId) => ipcRenderer.invoke('preview:open', taskId, file, runId), openPath: (taskId,file,runId,folder) => ipcRenderer.invoke('preview:open-path',taskId,file,runId,folder), close: url => ipcRenderer.invoke('preview:close', url),
    onChanged: callback => listen('preview:changed', callback) },
  chatLinkMenu: target => ipcRenderer.invoke('chat:link-menu', target).catch(error => {
    throw new Error(error.message.replace(/^Error invoking remote method 'chat:link-menu': Error:\s*/, ''));
  }),
  shell: { open: target => ipcRenderer.invoke('shell:open', target), show: target => ipcRenderer.invoke('shell:show', target) },
  app: { info: () => ipcRenderer.invoke('app:info') },
  prefs: { get: () => ipcRenderer.invoke('prefs:get'), set: value => ipcRenderer.invoke('prefs:set', value) },
  pomodoro: { command: (action, values) => ipcRenderer.invoke('pomodoro:command', action, values),
    onState: callback => listen('pomodoro:state', callback) },
});
