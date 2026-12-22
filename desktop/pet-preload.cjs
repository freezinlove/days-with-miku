const { contextBridge, ipcRenderer } = require('electron');

// The pet cannot invoke the product API, approve requests or navigate to a URL.
if (process.isMainFrame && location.href === 'miku://pet/index.html') {
  contextBridge.exposeInMainWorld('fufu', {
    ready: () => ipcRenderer.send('pet:ready'),
    frames: fn => ipcRenderer.on('pet:frame', (_event, data) => fn(data)),
    letters: fn => ipcRenderer.on('pet:letter', (_event, data) => fn(data)),
    drag: phase => ipcRenderer.send('pet:drag',phase),
    display: fn => ipcRenderer.on('pet:display', (_event, point) => fn(point)),
    hit: active => ipcRenderer.send('pet:hit',active),
    open: () => ipcRenderer.send('pet:open'),
    menu: () => ipcRenderer.send('pet:menu'),
  });
}
