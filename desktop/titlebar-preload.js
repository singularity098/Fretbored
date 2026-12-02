// The title bar's link to main.js: its buttons, and the theme colours the page sends.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const init = ipcRenderer.sendSync('fb:init');

contextBridge.exposeInMainWorld('titlebar', {
  init,
  action: (a) => ipcRenderer.send('fb:window', a),
  onColors: (cb) => ipcRenderer.on('fb:colors', (e, c) => cb(c)),
  onMaximized: (cb) => ipcRenderer.on('fb:maximized', (e, m) => cb(m)),
});
