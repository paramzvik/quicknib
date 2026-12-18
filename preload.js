'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

// The single, explicit boundary between the sandboxed renderer and Node/main.
contextBridge.exposeInMainWorld('api', {
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action, payload) => cb(action, payload)),
  onFileOpened: (cb) => ipcRenderer.on('file-opened', (_e, payload) => cb(payload)),
  onRestoreSession: (cb) => ipcRenderer.on('restore-session', (_e, session) => cb(session)),
  onFileChanged: (cb) => ipcRenderer.on('file-changed', (_e, path) => cb(path)),
  onNativeThemeUpdated: (cb) =>
    ipcRenderer.on('native-theme-updated', (_e, info) => cb(info)),
  onLockState: (cb) => ipcRenderer.on('lock-state', (_e, state) => cb(state)),
  requestUnlock: () => ipcRenderer.invoke('request-unlock'),
  deleteNote: (payload) => ipcRenderer.invoke('delete-note', payload),
  renameFile: (payload) => ipcRenderer.invoke('rename-file', payload),

  saveFile: (payload) => ipcRenderer.invoke('save-file', payload),
  saveFileAs: (payload) => ipcRenderer.invoke('save-file-as', payload),
  autosave: (payload) => ipcRenderer.invoke('autosave', payload),
  getGlobalShortcut: () => ipcRenderer.invoke('get-global-shortcut'),
  setGlobalShortcut: (shortcut) => ipcRenderer.invoke('set-global-shortcut', shortcut),
  getOpenAtLogin: () => ipcRenderer.invoke('get-open-at-login'),
  setOpenAtLogin: (enabled) => ipcRenderer.invoke('set-open-at-login', enabled),
  confirmUnsaved: (payload) => ipcRenderer.invoke('confirm-unsaved', payload),
  confirmUnsavedAll: (payload) => ipcRenderer.invoke('confirm-unsaved-all', payload),
  confirmFileChanged: (payload) => ipcRenderer.invoke('confirm-file-changed', payload),
  readFile: (filePath) => ipcRenderer.invoke('read-file', filePath),
  readFileTruncated: (filePath) => ipcRenderer.invoke('read-file-truncated', filePath),
  ocrImage: (bytes) => ipcRenderer.invoke('ocr-image', bytes),
  watchFiles: (paths) => ipcRenderer.send('watch-files', paths),
  saveSession: (session) => ipcRenderer.send('save-session', session),
  saveSessionAwait: (session) => ipcRenderer.invoke('save-session-await', session),
  getRecentFiles: () => ipcRenderer.invoke('get-recent-files'),
  revealInFinder: (filePath) => ipcRenderer.send('reveal-in-finder', filePath),
  openPath: (filePath) => ipcRenderer.send('open-path', filePath),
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
  closeWindow: () => ipcRenderer.send('close-window'),
  quitCancelled: () => ipcRenderer.send('quit-cancelled'),
});
