'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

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
  // Awaitable session save used on the quit path: unlike the fire-and-forget send()
  // above, awaiting the invoke() guarantees the write ran before the process exits.
  // Resolves to true on success, false if the disk write failed.
  saveSessionAwait: (session) => ipcRenderer.invoke('save-session-await', session),
  revealInFinder: (filePath) => ipcRenderer.send('reveal-in-finder', filePath),
  openPath: (filePath) => ipcRenderer.send('open-path', filePath),
  // Electron 32+ removed File.path; webUtils.getPathForFile is the supported way
  // to resolve a dropped/selected File to an absolute path from the renderer.
  pathForFile: (file) => {
    try {
      return webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(file) : (file && file.path) || null;
    } catch {
      return (file && file.path) || null;
    }
  },
  print: () => ipcRenderer.send('print'),
  exportPdf: (payload) => ipcRenderer.invoke('export-pdf', payload),
  quit: () => ipcRenderer.send('do-quit'),
});
