'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('edgeTab', {
  onState: (callback) => ipcRenderer.on('edge-tab:state', (_event, state) => callback(state)),
  setMouseIgnore: (ignore) => ipcRenderer.send('edge-tab:mouse-ignore', Boolean(ignore)),
});
