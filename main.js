'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, screen, protocol, nativeTheme } = require('electron');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');

let mainWindow = null;

// Active fs.watch handles for open files, keyed by absolute path.
const fileWatchers = new Map();

// Paths the app itself is currently writing; watcher events for these are ignored
// so saving a file does not re-trigger a "changed on disk" prompt.
const pendingWrites = new Set();

// BrowserWindows that should be allowed to close without running the unsaved-changes flow.
const forceCloseWindows = new WeakSet();

// Directories allowed for notepad:// local image reads (dirs of open files).
const allowedReadRoots = new Set();

// True once the user has asked to quit the whole app (Cmd+Q, menu Quit, dock Quit).
let isQuitting = false;

// ponytail: 50MB hard cap; large files may open truncated instead of failing.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const TRUNCATE_OPEN_BYTES = 1 * 1024 * 1024; // open first 1MB when over cap

// ---- small JSON persistence in userData -----------------------------------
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
function writeJson(name, data) {
  try {
    fsSync.writeFileSync(userDataFile(name), JSON.stringify(data), 'utf8');
    return true;
  } catch (err) {
    console.error('writeJson failed for', name, err);
    return false;
  }
}

function persistSession(session) {
  return writeJson('session.json', session || {});
}

const RECENT_MAX = 10;
let recentFiles = [];

function addRecent(filePath) {
  if (!filePath) return;
  recentFiles = [filePath, ...recentFiles.filter((p) => p !== filePath)].slice(0, RECENT_MAX);
  writeJson('recent-files.json', recentFiles);
  buildMenu();
}

function clearRecent() {
  recentFiles = [];
  writeJson('recent-files.json', recentFiles);
  buildMenu();
}

function savedBounds() {
  const b = readJson('window-state.json', null);
  if (!b || typeof b.width !== 'number' || typeof b.height !== 'number') return null;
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

  mainWindow.on('close', (e) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen() && !mainWindow.isMinimized()) {
      writeJson('window-state.json', mainWindow.getBounds());
    }
    if (!mainWindow || mainWindow.isDestroyed() || forceCloseWindows.has(mainWindow)) return;
    // On macOS a plain window close (red button) should not quit the app;
    // Windows/Linux close the window as part of quitting the app.
    const isAppQuit = isQuitting || process.platform !== 'darwin';
    e.preventDefault();
    mainWindow.webContents.send('menu', 'before-quit', { mode: isAppQuit ? 'quit' : 'close-window' });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    syncWatchers([]);
  });
}

// ---- Menu ----------------------------------------------------------------

function sendMenu(action, payload) {
  if (mainWindow) mainWindow.webContents.send('menu', action, payload);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const isDev = !app.isPackaged;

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
        ...(!isMac
          ? [
              { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => sendMenu('open-settings') },
              { type: 'separator' },
            ]
          : []),
        { label: 'New Tab', accelerator: 'CmdOrCtrl+N', click: () => sendMenu('new') },
        { label: 'New from Clipboard', accelerator: 'CmdOrCtrl+Shift+V', click: () => sendMenu('new-from-clipboard') },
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
        { label: 'Quick Open…', accelerator: 'CmdOrCtrl+P', click: () => sendMenu('quick-open') },
        { label: 'Reopen Closed Tab', accelerator: 'CmdOrCtrl+Shift+N', click: () => sendMenu('reopen-tab') },
        { type: 'separator' },
        { label: 'Save', accelerator: 'CmdOrCtrl+S', click: () => sendMenu('save') },
        { label: 'Save As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenu('save-as') },
        { label: 'Save All', accelerator: 'CmdOrCtrl+Alt+S', click: () => sendMenu('save-all') },
        { type: 'separator' },
        { label: 'Reload from Disk', click: () => sendMenu('reload-from-disk') },
        { label: 'Reveal in Finder', click: () => sendMenu('reveal-in-finder') },
        { label: 'Copy Path', click: () => sendMenu('copy-path') },
        { label: 'Copy Filename', click: () => sendMenu('copy-filename') },
        { type: 'separator' },
        // ⌘P is Quick Open (above). Print uses ⇧⌘P so both stay one keystroke away.
        { label: 'Print…', accelerator: 'CmdOrCtrl+Shift+P', click: () => sendMenu('print') },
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
        { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => sendMenu('find-next') },
        { label: 'Find Previous', accelerator: 'CmdOrCtrl+Shift+G', click: () => sendMenu('find-prev') },
        { label: 'Find and Replace', accelerator: 'CmdOrCtrl+Alt+F', click: () => sendMenu('replace') },
        { type: 'separator' },
        { label: 'Go to Line…', accelerator: 'Control+G', click: () => sendMenu('goto-line') },
        { label: 'Toggle Bookmark', accelerator: 'F2', click: () => sendMenu('toggle-bookmark') },
        { label: 'Next Bookmark', accelerator: 'CmdOrCtrl+F2', click: () => sendMenu('next-bookmark') },
        { label: 'Previous Bookmark', accelerator: 'Shift+F2', click: () => sendMenu('prev-bookmark') },
        { type: 'separator' },
        { label: 'Toggle Comment', accelerator: 'CmdOrCtrl+/', click: () => sendMenu('toggle-comment') },
        { type: 'separator' },
        { label: 'UPPERCASE', click: () => sendMenu('case-upper') },
        { label: 'lowercase', click: () => sendMenu('case-lower') },
        { label: 'Title Case', click: () => sendMenu('case-title') },
        { label: 'iNVERT cASE', click: () => sendMenu('case-invert') },
        { type: 'separator' },
        { label: 'Format JSON', click: () => sendMenu('format-json') },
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
        {
          label: 'Encoding',
          submenu: [
            { label: 'UTF-8', type: 'checkbox', checked: true, enabled: false },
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
        { label: 'Toggle Split View', accelerator: 'CmdOrCtrl+\\', click: () => sendMenu('toggle-split') },
        { type: 'separator' },
        {
          label: 'Indentation',
          submenu: [
            { label: 'Indent Using Spaces', click: () => sendMenu('indent-type', 'spaces') },
            { label: 'Indent Using Tabs', click: () => sendMenu('indent-type', 'tabs') },
            { type: 'separator' },
            { label: 'Width: 2', click: () => sendMenu('indent-width', 2) },
            { label: 'Width: 4', click: () => sendMenu('indent-width', 4) },
            { label: 'Width: 8', click: () => sendMenu('indent-width', 8) },
          ],
        },
        { type: 'separator' },
        { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: () => sendMenu('zoom-in') },
        { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: () => sendMenu('zoom-out') },
        { label: 'Reset Zoom', accelerator: 'CmdOrCtrl+0', click: () => sendMenu('zoom-reset') },
        ...(isDev
          ? [
              { type: 'separator' },
              { role: 'reload' },
              { role: 'toggleDevTools' },
            ]
          : []),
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
      const mb = Math.round(MAX_FILE_BYTES / 1024 / 1024);
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'warning',
        buttons: [`Open first ${Math.round(TRUNCATE_OPEN_BYTES / 1024 / 1024)} MB`, 'Cancel'],
        defaultId: 0,
        cancelId: 1,
        message: `${path.basename(filePath)} is larger than ${mb} MB`,
        detail: 'Opening the whole file may use a lot of memory. You can open a truncated prefix instead (read-only until you Save As).',
      });
      if (response !== 0) return;
      const fh = await fs.open(filePath, 'r');
      try {
        const buf = Buffer.alloc(TRUNCATE_OPEN_BYTES);
        const { bytesRead } = await fh.read(buf, 0, TRUNCATE_OPEN_BYTES, 0);
        const content = buf.slice(0, bytesRead).toString('utf8');
        if (mainWindow) {
          mainWindow.webContents.send('file-opened', {
            path: filePath,
            content,
            truncated: true,
          });
        }
        addRecent(filePath);
      } finally {
        await fh.close();
      }
      return;
    }
    const content = await fs.readFile(filePath, 'utf8');
    if (mainWindow) mainWindow.webContents.send('file-opened', { path: filePath, content, truncated: false });
    addRecent(filePath);
  } catch (err) {
    dialog.showErrorBox('Could not open file', `${filePath}\n\n${err.message}`);
  }
}

function isPathUnderRoot(root, candidate) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function pathIsAllowed(filePath) {
  const resolved = path.resolve(filePath);
  for (const root of allowedReadRoots) {
    if (isPathUnderRoot(root, resolved)) return true;
  }
  return false;
}

function syncWatchers(paths) {
  const wanted = new Set((paths || []).filter(Boolean));
  allowedReadRoots.clear();
  for (const p of wanted) {
    try {
      allowedReadRoots.add(path.dirname(path.resolve(p)));
    } catch {
      /* ignore */
    }
  }
  for (const [p, watcher] of fileWatchers) {
    if (!wanted.has(p)) {
      watcher.close();
      fileWatchers.delete(p);
    }
  }
  for (const p of wanted) {
    if (fileWatchers.has(p)) continue;
    try {
      const watcher = fsSync.watch(p, () => {
        if (pendingWrites.has(p)) return;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('file-changed', p);
        }
      });
      fileWatchers.set(p, watcher);
    } catch (err) {
      console.error('watch failed for', p, err);
    }
  }
}
ipcMain.on('watch-files', (_evt, paths) => syncWatchers(paths));

ipcMain.handle('read-file', async (_evt, filePath) => {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size > MAX_FILE_BYTES) {
      return {
        error: null,
        truncated: true,
        content: null,
        tooLarge: true,
        size: stat.size,
      };
    }
    const content = await fs.readFile(filePath, 'utf8');
    return { content, truncated: false };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('read-file-truncated', async (_evt, filePath) => {
  try {
    const fh = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(TRUNCATE_OPEN_BYTES);
      const { bytesRead } = await fh.read(buf, 0, TRUNCATE_OPEN_BYTES, 0);
      return { content: buf.slice(0, bytesRead).toString('utf8'), truncated: true };
    } finally {
      await fh.close();
    }
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('save-file', async (_evt, { path: filePath, content }) => {
  let target = filePath;
  try {
    if (!target) {
      const { canceled, filePath: chosen } = await dialog.showSaveDialog(mainWindow, {
        title: 'Save',
      });
      if (canceled || !chosen) return { path: null, canceled: true };
      target = chosen;
    }
    pendingWrites.add(target);
    await fs.writeFile(target, content, 'utf8');
    addRecent(target);
    return { path: target, canceled: false };
  } catch (err) {
    dialog.showErrorBox('Could not save file', err.message);
    return { path: null, error: err.message };
  } finally {
    setTimeout(() => pendingWrites.delete(target), 300);
  }
});

ipcMain.handle('save-file-as', async (_evt, { content, defaultPath }) => {
  let chosen;
  try {
    const { canceled, filePath: picked } = await dialog.showSaveDialog(mainWindow, {
      title: 'Save As',
      defaultPath: defaultPath || undefined,
    });
    if (canceled || !picked) return { path: null, canceled: true };
    chosen = picked;
    pendingWrites.add(chosen);
    await fs.writeFile(chosen, content, 'utf8');
    addRecent(chosen);
    return { path: chosen, canceled: false };
  } catch (err) {
    dialog.showErrorBox('Could not save file', err.message);
    return { path: null, error: err.message };
  } finally {
    if (chosen) setTimeout(() => pendingWrites.delete(chosen), 300);
  }
});

ipcMain.handle('confirm-unsaved', async (_evt, { name }) => {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Save', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `Do you want to save the changes you made to ${name || 'this document'}?`,
    detail: "Your changes will be lost if you don't save them.",
  });
  return response;
});

ipcMain.handle('confirm-unsaved-all', async (_evt, { count, names }) => {
  const list = (names || []).slice(0, 5).join('\n');
  const more = count > 5 ? `\n…and ${count - 5} more` : '';
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Save All', "Don't Save", 'Cancel'],
    defaultId: 0,
    cancelId: 2,
    message: `You have ${count} unsaved document${count === 1 ? '' : 's'}.`,
    detail: list + more,
  });
  return response;
});

// 0 = Reload from disk, 1 = Keep my edits
ipcMain.handle('confirm-file-changed', async (_evt, { name }) => {
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Reload from Disk', 'Keep My Edits'],
    defaultId: 1,
    cancelId: 1,
    message: `${name || 'This file'} has changed on disk`,
    detail: 'You have unsaved changes in this tab. Reload discards your local edits.',
  });
  return response;
});

ipcMain.on('save-session', (_evt, session) => {
  persistSession(session);
});

ipcMain.handle('save-session-await', (_evt, session) => {
  return persistSession(session);
});

ipcMain.handle('get-recent-files', () => recentFiles.slice());

ipcMain.on('reveal-in-finder', (_evt, filePath) => {
  if (filePath) shell.showItemInFolder(filePath);
});

ipcMain.on('open-path', (_evt, filePath) => {
  if (filePath) readAndSend(filePath);
});

ipcMain.on('print', () => {
  if (mainWindow) mainWindow.webContents.print({ silent: false, printBackground: true });
});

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

ipcMain.on('quit-cancelled', () => {
  isQuitting = false;
  if (mainWindow && !mainWindow.isDestroyed()) {
    forceCloseWindows.delete(mainWindow);
  }
});

ipcMain.on('do-quit', () => {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    forceCloseWindows.add(mainWindow);
  }
  app.quit();
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      forceCloseWindows.delete(mainWindow);
      isQuitting = false;
    }
  }, 1000);
});

ipcMain.on('close-window', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    forceCloseWindows.add(mainWindow);
    mainWindow.close();
  }
});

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
  const session = readJson('session.json', {});

  // Custom protocol for Markdown local images. Path must be under an allowed root
  // (directory of an open file) so previews cannot read arbitrary filesystem paths.
  protocol.handle('notepad', async (request) => {
    try {
      const url = new URL(request.url);
      let filePath = url.searchParams.get('path');
      if (!filePath) {
        // Backward-compatible: notepad://encodedPath
        filePath = decodeURIComponent(url.pathname || '');
      } else {
        filePath = decodeURIComponent(filePath);
      }
      if (!filePath || filePath.includes('\0')) {
        return new Response('Forbidden', { status: 403 });
      }
      const resolved = path.resolve(filePath);
      if (!pathIsAllowed(resolved)) {
        console.error('notepad protocol denied:', resolved);
        return new Response('Forbidden', { status: 403 });
      }
      const data = await fs.readFile(resolved);
      return new Response(data);
    } catch (err) {
      console.error('notepad protocol error:', err);
      return new Response('Not found', { status: 404 });
    }
  });

  buildMenu();
  createWindow();

  mainWindow.webContents.once('did-finish-load', () => {
    mainWindow.webContents.send('restore-session', session && typeof session === 'object' ? session : {});
    for (const f of pendingOpenFiles.splice(0)) readAndSend(f);
  });

  // System theme changes — notify renderer so "System" mode can follow.
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('native-theme-updated', {
        shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
      });
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || isQuitting) app.quit();
});
