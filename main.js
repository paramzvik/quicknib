'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require('electron');
const fs = require('fs').promises;
const path = require('path');

let mainWindow = null;

// ponytail: 50MB read cap. Notepad, not an IDE — bigger files aren't the job.
const MAX_FILE_BYTES = 50 * 1024 * 1024;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 500,
    minHeight: 350,
    title: 'Notepad',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Intercept window close so the renderer can prompt for unsaved changes.
  mainWindow.on('close', (e) => {
    if (mainWindow && !mainWindow.__forceClose) {
      e.preventDefault();
      mainWindow.webContents.send('menu', 'before-quit');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// ---- Menu ----------------------------------------------------------------

function sendMenu(action) {
  if (mainWindow) mainWindow.webContents.send('menu', action);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';

  const template = [
    ...(isMac
      ? [{
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        }]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new') },
        { label: 'Open…', accelerator: 'CmdOrCtrl+O', click: () => openFileDialog() },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenu('save-as') },
        { type: 'separator' },
        { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => sendMenu('close-tab') },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
        { type: 'separator' },
        { label: 'Find', accelerator: 'CmdOrCtrl+F', click: () => sendMenu('find') },
        { label: 'Find and Replace', accelerator: 'CmdOrCtrl+Alt+F', click: () => sendMenu('replace') },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Theme', accelerator: 'CmdOrCtrl+Shift+T', click: () => sendMenu('toggle-theme') },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => sendMenu('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => sendMenu('zoom-out') },
        { label: 'Reset Zoom', accelerator: 'CmdOrCtrl+0', click: () => sendMenu('zoom-reset') },
        { type: 'separator' },
        { role: 'reload' },
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      role: 'window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'front' }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---- File dialogs + IO ---------------------------------------------------

async function openFileDialog() {
  if (!mainWindow) return;
  const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
    properties: ['openFile', 'multiSelections'],
  });
  if (canceled) return;
  for (const filePath of filePaths) {
    await readAndSend(filePath);
  }
}

async function readAndSend(filePath) {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size > MAX_FILE_BYTES) {
      dialog.showErrorBox('File too large', `${path.basename(filePath)} exceeds the ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB limit.`);
      return;
    }
    const content = await fs.readFile(filePath, 'utf8');
    if (mainWindow) mainWindow.webContents.send('file-opened', { path: filePath, content });
  } catch (err) {
    dialog.showErrorBox('Could not open file', `${filePath}\n\n${err.message}`);
  }
}

// Renderer asks main to save. Returns the path written (for Save As), or null on cancel/error.
ipcMain.handle('save-file', async (_evt, { path: filePath, content }) => {
  try {
    let target = filePath;
    if (!target) {
      const { canceled, filePath: chosen } = await dialog.showSaveDialog(mainWindow, {
        title: 'Save',
      });
      if (canceled || !chosen) return { path: null, canceled: true };
      target = chosen;
    }
    await fs.writeFile(target, content, 'utf8');
    return { path: target, canceled: false };
  } catch (err) {
    dialog.showErrorBox('Could not save file', err.message);
    return { path: null, error: err.message };
  }
});

// Explicit Save As: always prompt.
ipcMain.handle('save-file-as', async (_evt, { content, defaultPath }) => {
  try {
    const { canceled, filePath: chosen } = await dialog.showSaveDialog(mainWindow, {
      title: 'Save As',
      defaultPath: defaultPath || undefined,
    });
    if (canceled || !chosen) return { path: null, canceled: true };
    await fs.writeFile(chosen, content, 'utf8');
    return { path: chosen, canceled: false };
  } catch (err) {
    dialog.showErrorBox('Could not save file', err.message);
    return { path: null, error: err.message };
  }
});

// Renderer-driven confirm for unsaved changes.
ipcMain.handle('confirm-unsaved', async (_evt, { name }) => {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `Do you want to save the changes you made to ${name || 'this document'}?`,
    detail: "Your changes will be lost if you don't save them.",
  });
  return response; // 0 Save, 1 Don't Save, 2 Cancel
});

// Renderer signals it's safe to actually close the window (after handling dirty tabs).
ipcMain.on('do-quit', () => {
  if (mainWindow) {
    mainWindow.__forceClose = true;
    mainWindow.close();
  } else {
    app.quit();
  }
});

// Open a file that was double-clicked in Finder (macOS).
const pendingOpenFiles = [];
app.on('open-file', (event, filePath) => {
  event.preventDefault();
  if (mainWindow && mainWindow.webContents) {
    readAndSend(filePath);
  } else {
    pendingOpenFiles.push(filePath);
  }
});

// ---- App lifecycle -------------------------------------------------------

app.whenReady().then(() => {
  buildMenu();
  createWindow();

  mainWindow.webContents.once('did-finish-load', () => {
    for (const f of pendingOpenFiles.splice(0)) readAndSend(f);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
