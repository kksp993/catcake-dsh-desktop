'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bubbleHost', {
  onRender: (callback) => ipcRenderer.on('bubble:render', (_event, payload) => callback(payload)),
  onPlacement: (callback) => ipcRenderer.on('bubble:placement', (_event, payload) => callback(payload)),
  reportSize: (payload) => ipcRenderer.send('bubble:measured', payload),
});
