'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, screen } = require('electron');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');

let mainWindow = null;

// True once the user has asked to quit the whole app (Cmd+Q, menu Quit, dock Quit).
// Distinguishes "quit the app" from "close this window" so the close handler knows
// whether to let the process terminate after the renderer clears dirty tabs.
let isQuitting = false;

// ponytail: 50MB read cap. Notepad, not an IDE — bigger files aren't the job.
const MAX_FILE_BYTES = 50 * 1024 * 1024;

// ---- small JSON persistence in userData -----------------------------------
// One tiny helper for window-state.json, recent-files.json, session.json.
function userDataFile(name) {
  return path.join(app.getPath('userData'), name);
}
function readJson(name, fallback) {
  try {
    return JSON.parse(fsSync.readFileSync(userDataFile(name), 'utf8'));
  } catch {
    return fallback;
  }
}
// Returns true on success, false if the write failed. Callers that don't care
// (recent files, window bounds) can ignore it; the session-save path checks it so
// the renderer's await reports the real disk outcome instead of a hardcoded true.
function writeJson(name, data) {
  try {
    fsSync.writeFileSync(userDataFile(name), JSON.stringify(data), 'utf8');
    return true;
  } catch (err) {
    console.error('writeJson failed for', name, err);
    return false;
  }
}

// Single source of truth for persisting the session to disk (DRY: both the
// fire-and-forget and the awaitable IPC handlers route through here).
function persistSession(session) {
  return writeJson('session.json', session || {});
}

// Recent files list (most-recent first, capped).
const RECENT_MAX = 10;
let recentFiles = [];

function addRecent(filePath) {
  if (!filePath) return;
  recentFiles = [filePath, ...recentFiles.filter((p) => p !== filePath)].slice(0, RECENT_MAX);
  writeJson('recent-files.json', recentFiles);
  buildMenu(); // rebuild so the Open Recent submenu reflects the change
}

function clearRecent() {
  recentFiles = [];
  writeJson('recent-files.json', recentFiles);
  buildMenu();
}

// Return saved window bounds if they exist and are visible on some display.
function savedBounds() {
  const b = readJson('window-state.json', null);
  if (!b || typeof b.width !== 'number' || typeof b.height !== 'number') return null;
  // Reject bounds fully outside every display (e.g. a monitor was unplugged).
  const displays = screen.getAllDisplays();
  const onScreen = displays.some((d) => {
    const wa = d.workArea;
    return (
      typeof b.x === 'number' &&
      typeof b.y === 'number' &&
      b.x < wa.x + wa.width &&
      b.x + b.width > wa.x &&
      b.y < wa.y + wa.height &&
      b.y + b.height > wa.y
    );
  });
  // If we have size but no valid position, keep size and let the OS place it.
  if (!onScreen) return { width: b.width, height: b.height };
  return b;
}

let saveBoundsTimer = null;
function persistBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isFullScreen() || mainWindow.isMinimized()) return;
  const bounds = mainWindow.getBounds();
  clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => writeJson('window-state.json', bounds), 400);
}

function createWindow() {
  const restored = savedBounds();
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 500,
    minHeight: 350,
    ...(restored || {}),
    title: 'Notepad',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });

  mainWindow.on('resize', persistBounds);
  mainWindow.on('move', persistBounds);

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Intercept window close so the renderer can prompt for unsaved changes and
  // persist its session BEFORE the window goes away.
  mainWindow.on('close', (e) => {
    // Persist final bounds synchronously before we might tear down.
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen() && !mainWindow.isMinimized()) {
      writeJson('window-state.json', mainWindow.getBounds());
    }
    // __forceClose is set once the renderer has finished handling dirty tabs and
    // saving the session; only then do we allow the window to actually close.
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
            { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => sendMenu('open-settings') },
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
        {
          label: 'Open Recent',
          submenu:
            recentFiles.length === 0
              ? [{ label: 'No Recent Files', enabled: false }]
              : [
                  ...recentFiles.map((p) => ({
                    label: path.basename(p),
                    sublabel: p,
                    click: () => readAndSend(p),
                  })),
                  { type: 'separator' },
                  { label: 'Clear Menu', click: () => clearRecent() },
                ],
        },
        { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+N', click: () => sendMenu('reopen-tab') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenu('save-as') },
        { type: 'separator' },
        { label: 'Reveal in Finder', click: () => sendMenu('reveal-in-finder') },
        { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => sendMenu('print') },
        { label: 'Export to PDF…', click: () => sendMenu('export-pdf') },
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
        { type: 'separator' },
        { label: 'Go to Line…', accelerator: 'CmdOrCtrl+G', click: () => sendMenu('goto-line') },
        { label: 'Toggle Comment', accelerator: 'CmdOrCtrl+/', click: () => sendMenu('toggle-comment') },
        { type: 'separator' },
        { label: 'Duplicate Line', accelerator: 'Shift+Alt+Down', click: () => sendMenu('dup-line') },
        { label: 'Move Line Up', accelerator: 'Alt+Up', click: () => sendMenu('move-line-up') },
        { label: 'Move Line Down', accelerator: 'Alt+Down', click: () => sendMenu('move-line-down') },
        { type: 'separator' },
        { label: 'Insert Date and Time', accelerator: 'F5', click: () => sendMenu('insert-datetime') },
        { label: 'Trim Trailing Whitespace', click: () => sendMenu('trim-whitespace') },
        {
          label: 'Line Endings',
          submenu: [
            { label: 'Convert to LF (Unix)', click: () => sendMenu('eol-lf') },
            { label: 'Convert to CRLF (Windows)', click: () => sendMenu('eol-crlf') },
          ],
        },
      ],
    },
    {
      label: 'View',
      submenu: [
        { label: 'Toggle Theme', accelerator: 'CmdOrCtrl+Shift+T', click: () => sendMenu('toggle-theme') },
        { label: 'Toggle Word Wrap', accelerator: 'CmdOrCtrl+Alt+W', click: () => sendMenu('toggle-word-wrap') },
        { label: 'Toggle Markdown Preview', accelerator: 'CmdOrCtrl+Shift+M', click: () => sendMenu('toggle-preview') },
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
      label: 'Window',
      role: 'window',
      submenu: [
        { label: 'Next Tab', accelerator: 'Control+Tab', click: () => sendMenu('next-tab') },
        { label: 'Previous Tab', accelerator: 'Control+Shift+Tab', click: () => sendMenu('prev-tab') },
        { type: 'separator' },
        { label: 'Move Tab Left', accelerator: 'CmdOrCtrl+Shift+[', click: () => sendMenu('move-tab-left') },
        { label: 'Move Tab Right', accelerator: 'CmdOrCtrl+Shift+]', click: () => sendMenu('move-tab-right') },
        { type: 'separator' },
        { role: 'minimize' },
        { role: 'zoom' },
        { role: 'front' },
      ],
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
    addRecent(filePath);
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
    addRecent(target);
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
    addRecent(chosen);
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

// Session persistence: renderer sends its open-tab snapshot; we store it.
// Fire-and-forget — used during normal editing (debounced).
ipcMain.on('save-session', (_evt, session) => {
  persistSession(session);
});

// Awaitable variant used on the quit path. Both handlers write synchronously on the
// main side; the difference is IPC delivery: send() is fire-and-forget (the renderer
// may exit before the message is drained) whereas invoke() lets the renderer await
// delivery, so the write is guaranteed to have run before the process terminates.
// Returns the REAL disk outcome so the renderer can react to a failed write.
ipcMain.handle('save-session-await', (_evt, session) => {
  return persistSession(session); // true on success, false if the write failed
});

// Reveal a file in Finder.
ipcMain.on('reveal-in-finder', (_evt, filePath) => {
  if (filePath) shell.showItemInFolder(filePath);
});

// Open a file path (e.g. from a drag-and-drop onto the window).
ipcMain.on('open-path', (_evt, filePath) => {
  if (filePath) readAndSend(filePath);
});

// Print the current window contents (native print dialog).
ipcMain.on('print', () => {
  if (mainWindow) mainWindow.webContents.print({ silent: false, printBackground: true });
});

// Export the current window contents to a user-chosen PDF file.
ipcMain.handle('export-pdf', async (_evt, { defaultName }) => {
  if (!mainWindow) return { ok: false };
  const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
    title: 'Export to PDF',
    defaultPath: (defaultName || 'document') + '.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    const data = await mainWindow.webContents.printToPDF({ printBackground: true });
    await fs.writeFile(filePath, data);
    return { ok: true, path: filePath };
  } catch (err) {
    dialog.showErrorBox('Could not export PDF', err.message);
    return { ok: false, error: err.message };
  }
});

// Renderer signals it's safe to actually quit (dirty tabs handled, session saved).
// We mark the window force-closable and call app.quit() so the PROCESS terminates —
// on macOS closing the window alone does not quit the app (window-all-closed is a
// no-op there), which is the bug this fixes.
ipcMain.on('do-quit', () => {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.__forceClose = true;
  }
  app.quit();
  // Defense-in-depth: if app.quit() is somehow aborted (a future listener vetoes,
  // or the OS keeps the window), don't leave __forceClose permanently armed — that
  // would let a later manual window close bypass the unsaved-changes prompt.
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.__forceClose = false;
      isQuitting = false;
    }
  }, 1000);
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
  recentFiles = readJson('recent-files.json', []);
  // Session is the object shape produced by TabStore.serialize(): { activeIndex, tabs }.
  // Default to an empty object; the renderer's restore() treats a missing/empty tabs
  // array as "nothing to restore" and opens a blank tab instead.
  const session = readJson('session.json', {});
  buildMenu();
  createWindow();

  mainWindow.webContents.once('did-finish-load', () => {
    // Hand the persisted session to the renderer; restore() decides whether to
    // reopen tabs or fall back to a single blank Untitled tab.
    mainWindow.webContents.send('restore-session', session && typeof session === 'object' ? session : {});
    for (const f of pendingOpenFiles.splice(0)) readAndSend(f);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Any app-level quit request (Cmd+Q, menu Quit, dock → Quit) sets the intent flag.
// The window's close handler still vetoes ONCE so the renderer can handle dirty tabs
// and persist the session; the renderer then calls do-quit, which re-runs app.quit()
// with __forceClose set, and this time the close is allowed through.
app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  // If the user actually asked to quit, honor it on every platform. On macOS, apps
  // normally stay alive when their window closes — but here closing the window IS the
  // quit gesture (single-window notepad), so quit when that was the intent.
  if (process.platform !== 'darwin' || isQuitting) app.quit();
});
