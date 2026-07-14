'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// The single, explicit boundary between the sandboxed renderer and Node/main.
// Renderer never touches fs or ipcRenderer directly.
contextBridge.exposeInMainWorld('api', {
  // main → renderer events (menu clicks, file opened from dialog/Finder, quit request)
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action) => cb(action)),
  onFileOpened: (cb) => ipcRenderer.on('file-opened', (_e, payload) => cb(payload)),
  onRestoreSession: (cb) => ipcRenderer.on('restore-session', (_e, session) => cb(session)),

  // renderer → main requests
  saveFile: (payload) => ipcRenderer.invoke('save-file', payload),
  saveFileAs: (payload) => ipcRenderer.invoke('save-file-as', payload),
  confirmUnsaved: (payload) => ipcRenderer.invoke('confirm-unsaved', payload),
  saveSession: (session) => ipcRenderer.send('save-session', session),
  quit: () => ipcRenderer.send('do-quit'),
});
