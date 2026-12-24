'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, shell, screen, protocol, nativeTheme, Tray, globalShortcut, nativeImage } = require('electron');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { contentForDisk } = require('./renderer/textops.js');
const { resolveUnderRoot } = require('./pathguard.js');
const notecrypto = require('./notecrypto.js');
const { toggleAction, shouldLock } = require('./windowstate.js');
const { renameInPlace, planNewFile } = require('./renameops.js');

// The renderer is served over app:// rather than file:// so the bundle can be a
// code-split ES module — file:// origins are opaque and reject module scripts.
const RENDERER_ROOT = path.join(__dirname, 'renderer');
const RENDERER_URL = 'app://quicknib/index.html';

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
function mimeFor(filePath) {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
}

let mainWindow = null;
let tray = null;
let currentShortcut = null;

const DEFAULT_SHORTCUT = 'Control+Option+J';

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

// True on the first launch when opened at login: start silently in the menu bar
// without showing the window. Reset after the first paint.
let startHidden = false;

// ---- Note encryption + lock state ------------------------------------------
// AES key for scratch notes and session.json, unwrapped from the Keychain at startup.
let noteKey = null;
// False until Touch ID / password succeeds; flips back after 5 min inactive.
let unlocked = false;
// When QuickNib last stopped being in front (hidden or lost focus); null while in front.
let inactiveSince = null;
let authInFlight = null;
let lockMessage = null;
// Session loaded at startup; handed to the renderer only after the first unlock.
let startupSession = {};
let sessionDelivered = false;
let rendererLoaded = false;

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

function sessionFile() {
  return userDataFile('session.json');
}

function persistSession(session) {
  // Until the restored session reaches the renderer, its store is empty; saving
  // it (e.g. quitting while still locked) would wipe every tab.
  if (!sessionDelivered || !noteKey) return true;
  try {
    notecrypto.writeEncryptedFileSync(sessionFile(), JSON.stringify(session || {}), noteKey);
    return true;
  } catch (err) {
    console.error('persistSession failed', err);
    return false;
  }
}

// Reads session.json (encrypted or legacy plaintext). A file that exists but
// cannot be decrypted is moved aside rather than silently replaced, so a
// Keychain problem never turns into lost tabs.
function loadSession() {
  const file = sessionFile();
  let buf;
  try {
    buf = fsSync.readFileSync(file);
  } catch {
    return {};
  }
  try {
    const parsed = JSON.parse(notecrypto.decryptToText(buf, noteKey));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (err) {
    const aside = userDataFile(`session.unreadable-${Date.now()}.json`);
    try {
      fsSync.renameSync(file, aside);
    } catch {
      /* ignore */
    }
    dialog.showErrorBox(
      'Could not restore your open notes',
      `The saved session could not be read (${err.message}). It was kept as:\n${aside}`
    );
    return {};
  }
}

// Loads the Keychain-wrapped key and encrypts any legacy plaintext notes in place.
// Fails closed: without a key QuickNib quits rather than write notes in the clear.
function initNoteEncryption() {
  const { safeStorage } = require('electron');
  try {
    noteKey = notecrypto.loadOrCreateKey({
      keyFile: userDataFile('notes.key'),
      wrapper: safeStorage,
      encryptedDataDirs: [scratchDir()],
      encryptedDataFiles: [sessionFile()],
    });
  } catch (err) {
    dialog.showErrorBox('QuickNib cannot open your notes', err.message);
    app.quit();
    return false;
  }

  const result = notecrypto.migrateDirSync(scratchDir(), noteKey);
  try {
    const buf = fsSync.readFileSync(sessionFile());
    if (!notecrypto.isEncrypted(buf)) {
      notecrypto.writeEncryptedFileSync(sessionFile(), buf.toString('utf8'), noteKey);
      result.encrypted++;
    }
  } catch (err) {
    if (err.code !== 'ENOENT') result.failed.push({ file: sessionFile(), error: err.message });
  }
  if (result.encrypted) console.log(`Encrypted ${result.encrypted} legacy note file(s).`);
  if (result.failed.length) {
    console.error('note encryption failed for', result.failed);
    dialog.showErrorBox(
      'Some notes could not be encrypted',
      result.failed.map((f) => `${f.file}: ${f.error}`).join('\n')
    );
  }
  return true;
}

// Scratch notes are encrypted on disk; files opened from elsewhere stay plain.
async function readTextFile(filePath) {
  if (isScratchPath(filePath)) return notecrypto.readEncryptedFile(filePath, noteKey);
  return fs.readFile(filePath, 'utf8');
}

async function writeTextFile(filePath, text) {
  if (isScratchPath(filePath)) return notecrypto.writeEncryptedFile(filePath, text, noteKey);
  return fs.writeFile(filePath, text, 'utf8');
}

// First TRUNCATE_OPEN_BYTES of a file, for the oversized-file path.
async function readTextPrefix(filePath) {
  if (isScratchPath(filePath)) {
    return (await readTextFile(filePath)).slice(0, TRUNCATE_OPEN_BYTES);
  }
  const fh = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(TRUNCATE_OPEN_BYTES);
    const { bytesRead } = await fh.read(buf, 0, TRUNCATE_OPEN_BYTES, 0);
    return buf.slice(0, bytesRead).toString('utf8');
  } finally {
    await fh.close();
  }
}

const RECENT_MAX = 10;
let recentFiles = [];

function addRecent(filePath) {
  if (!filePath) return;
  recentFiles = [filePath, ...recentFiles.filter((p) => p !== filePath)].slice(0, RECENT_MAX);
  writeJson('recent-files.json', recentFiles);
  buildMenu();
  updateTrayMenu();
}

function removeRecent(filePath) {
  if (!recentFiles.includes(filePath)) return;
  recentFiles = recentFiles.filter((p) => p !== filePath);
  writeJson('recent-files.json', recentFiles);
  buildMenu();
  updateTrayMenu();
}

function renameRecent(oldPath, newPath) {
  if (!recentFiles.includes(oldPath)) return;
  recentFiles = recentFiles.map((p) => (p === oldPath ? newPath : p));
  writeJson('recent-files.json', recentFiles);
  buildMenu();
  updateTrayMenu();
}

function clearRecent() {
  recentFiles = [];
  writeJson('recent-files.json', recentFiles);
  buildMenu();
  updateTrayMenu();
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

// ---- Global shortcut ------------------------------------------------------

function shortcutFile() {
  return readJson('shortcut.json', { shortcut: DEFAULT_SHORTCUT });
}

function loadShortcut() {
  return shortcutFile().shortcut || DEFAULT_SHORTCUT;
}

function saveShortcut(shortcut) {
  writeJson('shortcut.json', { shortcut });
}

function registerGlobalShortcut(shortcut) {
  if (!shortcut) return false;
  const ok = globalShortcut.register(shortcut, () => {
    toggleWindow();
  });
  if (!ok) {
    console.error('Failed to register global shortcut:', shortcut);
    return false;
  }
  currentShortcut = shortcut;
  saveShortcut(shortcut);
  return true;
}

function unregisterGlobalShortcut() {
  if (currentShortcut) {
    try {
      globalShortcut.unregister(currentShortcut);
    } catch (err) {
      console.error('Failed to unregister global shortcut:', currentShortcut, err);
    }
    currentShortcut = null;
  }
}

// ---- Tray / menu-bar helpers ---------------------------------------------

function scratchDir() {
  const dir = path.join(app.getPath('userData'), 'scratch');
  if (!fsSync.existsSync(dir)) {
    try {
      fsSync.mkdirSync(dir, { recursive: true });
    } catch (err) {
      console.error('failed to create scratch dir', err);
    }
  }
  return dir;
}

function isScratchPath(filePath) {
  return !!filePath && path.resolve(filePath).startsWith(scratchDir() + path.sep);
}

function trayIconPath() {
  const unpacked = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : null;
  const candidates = process.platform === 'darwin'
    ? [
        unpacked && path.join(unpacked, 'assets', 'trayTemplate@2x.png'),
        path.join(__dirname, 'assets', 'trayTemplate@2x.png'),
        unpacked && path.join(unpacked, 'assets', 'trayTemplate.png'),
        path.join(__dirname, 'assets', 'trayTemplate.png'),
      ]
    : [
        unpacked && path.join(unpacked, 'assets', 'trayTemplate.png'),
        path.join(__dirname, 'assets', 'trayTemplate.png'),
      ];
  for (const candidate of candidates) {
    if (candidate && fsSync.existsSync(candidate)) return candidate;
  }
  return path.join(__dirname, 'assets', 'trayTemplate.png');
}

function createTray() {
  if (tray) return;
  const icon = nativeImage.createFromPath(trayIconPath());
  if (icon.isEmpty()) {
    console.error('Tray icon failed to load:', iconPath);
  }
  tray = new Tray(icon);
  tray.setToolTip('QuickNib');
  tray.setIgnoreDoubleClickEvents(true);
  tray.on('click', () => toggleWindow());
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const visible = mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized();
  const contextMenu = Menu.buildFromTemplate([
    { label: visible ? 'Hide QuickNib' : 'Show QuickNib', click: () => toggleWindow() },
    { type: 'separator' },
    { label: 'New Tab', click: () => sendMenu('new') },
    { label: 'Open File…', click: () => openFileDialog() },
    { label: 'Preferences…', click: () => openSettingsPanel() },
    { label: 'Releases…', click: () => shell.openExternal(RELEASES_URL) },
    { type: 'separator' },
    { label: 'Quit', click: () => quitApp() },
  ]);
  tray.setContextMenu(contextMenu);
}

function showWindow() {
  // macOS: un-hide the app in case a prior hideWindow() used app.hide() (which
  // we do to hand focus back to the previous app). No-op if not hidden.
  if (process.platform === 'darwin') app.show();
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.moveTop();
    mainWindow.focus();
  }
  // Menu-bar (LSUIElement) apps are not always activated by show()+focus();
  // without this the window can come up behind the app in front.
  if (process.platform === 'darwin') app.focus({ steal: true });
  updateTrayMenu();
  // An explicit show (shortcut, tray, Dock) may prompt for Touch ID.
  checkLock({ prompt: true });
}

function hideWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (!mainWindow.isFullScreen() && !mainWindow.isMinimized()) {
      writeJson('window-state.json', mainWindow.getBounds());
    }
    mainWindow.hide();
  }
  // macOS: hide the whole app so focus returns to the previously active app
  // (Cmd+H semantics). Lets you keep typing in whatever was in front.
  if (process.platform === 'darwin') app.hide();
  updateTrayMenu();
}

function toggleWindow() {
  const exists = !!mainWindow && !mainWindow.isDestroyed();
  const action = toggleAction({
    exists,
    visible: exists && mainWindow.isVisible(),
    minimized: exists && mainWindow.isMinimized(),
    focused: exists && mainWindow.isFocused(),
  });
  if (action === 'hide') hideWindow();
  else showWindow();
}

// ---- Lock (Touch ID / Mac password) ----------------------------------------

function authBinaryPath() {
  const unpacked = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : null;
  const candidates = [unpacked && path.join(unpacked, 'native', 'auth'), path.join(__dirname, 'native', 'auth')];
  return candidates.find((c) => c && fsSync.existsSync(c)) || path.join(__dirname, 'native', 'auth');
}

// Runs the LocalAuthentication helper. Exit 0 = ok, 1 = cancelled/failed, 2 = unavailable.
function runAuthHelper() {
  return new Promise((resolve) => {
    execFile(authBinaryPath(), ['unlock your QuickNib notes'], { timeout: 5 * 60 * 1000 }, (err, _stdout, stderr) => {
      if (!err) return resolve({ ok: true });
      const detail = String(stderr || err.message || '').trim();
      if (err.code === 1) return resolve({ ok: false, error: detail || 'Unlock was cancelled.' });
      resolve({ ok: false, error: `Unlock is unavailable: ${detail || err.message}` });
    });
  });
}

function sendLockState() {
  if (!mainWindow || mainWindow.isDestroyed() || !rendererLoaded) return;
  mainWindow.webContents.send('lock-state', { locked: !unlocked, message: lockMessage });
}

// Single in-flight prompt: repeated shortcut presses share one dialog.
function requestUnlock() {
  if (unlocked) return Promise.resolve(true);
  if (authInFlight) return authInFlight;
  authInFlight = (async () => {
    const res = await runAuthHelper();
    if (res.ok) {
      unlocked = true;
      inactiveSince = null;
      lockMessage = null;
    } else {
      lockMessage = res.error;
    }
    sendLockState();
    if (res.ok) {
      deliverSessionOnce();
      // The auth dialog took focus and macOS may return it to another app.
      showWindow();
    }
    return res.ok;
  })().finally(() => {
    authInFlight = null;
  });
  return authInFlight;
}

// prompt=true only for explicit shows. Focus changes just lock and show the
// lock screen: prompting on focus would re-open the dialog right after Cancel.
function checkLock({ prompt }) {
  if (shouldLock({ unlocked, inactiveSince, now: Date.now() })) {
    if (unlocked) {
      unlocked = false;
      lockMessage = null;
      sendLockState();
    }
    if (prompt) requestUnlock();
  } else {
    inactiveSince = null;
  }
}

function markInactive() {
  if (unlocked && inactiveSince == null) inactiveSince = Date.now();
}

// Restored tabs and queued file opens reach the renderer only once unlocked.
function deliverSessionOnce() {
  if (sessionDelivered || !unlocked || !rendererLoaded) return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  sessionDelivered = true;
  mainWindow.webContents.send('restore-session', startupSession);
  startupSession = {};
  for (const f of pendingOpenFiles.splice(0)) readAndSend(f);
}

function quitApp() {
  isQuitting = true;
  if (mainWindow && !mainWindow.isDestroyed()) {
    forceCloseWindows.add(mainWindow);
    mainWindow.close();
  } else {
    app.quit();
  }
}

function createWindow() {
  const restored = savedBounds();
  mainWindow = new BrowserWindow({
    width: 1000,
    height: 700,
    minWidth: 500,
    minHeight: 350,
    ...(restored || {}),
    title: 'QuickNib',
    show: false,
    // Minimal chrome: hide the title bar (traffic lights float over the content)
    // and give the window a translucent vibrancy backdrop.
    titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
    trafficLightPosition: process.platform === 'darwin' ? { x: 13, y: 8 } : undefined,
    vibrancy: process.platform === 'darwin' ? 'under-window' : undefined,
    visualEffectState: 'active',
    backgroundColor: process.platform === 'darwin' ? '#00000000' : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false, // skips Chromium's spellcheck service + dictionary in RAM
    },
  });

  mainWindow.on('resize', persistBounds);
  mainWindow.on('move', persistBounds);

  mainWindow.loadURL(RENDERER_URL);

  mainWindow.on('close', (e) => {
    if (!mainWindow || mainWindow.isDestroyed() || forceCloseWindows.has(mainWindow)) return;

    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen() && !mainWindow.isMinimized()) {
      writeJson('window-state.json', mainWindow.getBounds());
    }

    if (isQuitting) {
      // Let the renderer snapshot session, then finish quitting.
      e.preventDefault();
      mainWindow.webContents.send('menu', 'before-quit', { mode: 'quit' });
      return;
    }

    // Plain close hides the menu-bar app without quitting (and returns focus
    // to the previous app, same as a shortcut toggle-off).
    e.preventDefault();
    hideWindow();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    syncWatchers([]);
    updateTrayMenu();
  });

  mainWindow.on('show', updateTrayMenu);
  mainWindow.on('hide', updateTrayMenu);

  // Inactivity clock for the 5-minute relock.
  mainWindow.on('hide', markInactive);
  mainWindow.on('blur', markInactive);
  mainWindow.on('focus', () => checkLock({ prompt: false }));

  mainWindow.webContents.on('did-finish-load', () => {
    rendererLoaded = true;
    sendLockState();
    deliverSessionOnce();
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !startHidden) mainWindow.show();
    startHidden = false; // only suppress the very first paint (login launch)
  });
}

// ---- Menu ----------------------------------------------------------------

function sendMenu(action, payload) {
  // While locked, menu shortcuts (Print, Quick Open, …) must not reach notes.
  if (!unlocked) return;
  if (mainWindow) mainWindow.webContents.send('menu', action, payload);
}

// Settings live in an in-window panel, so the window must be visible before we
// tell the renderer to open it — otherwise the panel opens inside a hidden window
// (e.g. clicking Preferences from the tray while the window is hidden).
function openSettingsPanel() {
  showWindow();
  sendMenu('open-settings');
}

// ---- Releases ---------------------------------------------------------------
// No in-app updater: electron-updater kept a background check alive for a flow
// that could never self-install (the app is unsigned). Menu link only.

const RELEASES_URL = 'https://github.com/paramzvik/quicknib/releases/latest';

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
            { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => openSettingsPanel() },
            { label: 'Releases…', click: () => shell.openExternal(RELEASES_URL) },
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
              { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => openSettingsPanel() },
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
        // ⌘⌫ stays "delete to line start" in the editor, so this uses ⇧⌘⌫.
        { label: 'Delete Note…', accelerator: 'CmdOrCtrl+Shift+Backspace', click: () => sendMenu('delete-note') },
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
        { label: 'Bold', accelerator: 'CmdOrCtrl+B', click: () => sendMenu('format-bold') },
        { label: 'Italic', accelerator: 'CmdOrCtrl+I', click: () => sendMenu('format-italic') },
        { label: 'Bulleted List', accelerator: 'CmdOrCtrl+Shift+8', click: () => sendMenu('list-bullet') },
        { label: 'Numbered List', accelerator: 'CmdOrCtrl+Shift+7', click: () => sendMenu('list-number') },
        { label: 'Checklist', accelerator: 'CmdOrCtrl+Shift+9', click: () => sendMenu('toggle-checkbox') },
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
        { label: 'Toggle Zen Mode', accelerator: 'CmdOrCtrl+.', click: () => sendMenu('toggle-zen') },
        { label: 'Auto-Hide Tab Bar', accelerator: 'CmdOrCtrl+Shift+.', click: () => sendMenu('toggle-auto-hide-tabbar') },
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
  showWindow();
  for (const filePath of filePaths) {
    await readAndSend(filePath);
  }
}

async function readAndSend(filePath) {
  if (!unlocked || !sessionDelivered) {
    // Opened while locked (Finder, Open Recent, tray): hold until unlocked.
    if (!pendingOpenFiles.includes(filePath)) pendingOpenFiles.push(filePath);
    return;
  }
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
      const content = await readTextPrefix(filePath);
      if (mainWindow) {
        mainWindow.webContents.send('file-opened', {
          path: filePath,
          content,
          truncated: true,
        });
      }
      addRecent(filePath);
      return;
    }
    const content = await readTextFile(filePath);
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
    const content = await readTextFile(filePath);
    return { content, truncated: false };
  } catch (err) {
    return { error: err.message };
  }
});

ipcMain.handle('read-file-truncated', async (_evt, filePath) => {
  try {
    return { content: await readTextPrefix(filePath), truncated: true };
  } catch (err) {
    return { error: err.message };
  }
});

// ---- OCR (paste-an-image) -------------------------------------------------

function ocrBinaryPath() {
  const unpacked = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked') : null;
  const candidates = [
    unpacked && path.join(unpacked, 'native', 'ocr'),
    path.join(__dirname, 'native', 'ocr'),
  ];
  for (const candidate of candidates) {
    if (candidate && fsSync.existsSync(candidate)) return candidate;
  }
  return path.join(__dirname, 'native', 'ocr');
}

ipcMain.handle('ocr-image', async (_evt, bytes) => {
  const tmpPath = path.join(os.tmpdir(), `notepad-ocr-${crypto.randomUUID()}.png`);
  try {
    await fs.writeFile(tmpPath, Buffer.from(bytes));
    const text = await new Promise((resolve, reject) => {
      execFile(ocrBinaryPath(), [tmpPath], { timeout: 15000 }, (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve(stdout.trim());
      });
    });
    return { ok: true, text };
  } catch (err) {
    console.error('ocr-image failed', err);
    return { ok: false, error: err.message };
  } finally {
    fs.unlink(tmpPath).catch(() => {});
  }
});

// Legacy manual save APIs kept for compatibility; the renderer now uses autosave.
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
    await writeTextFile(target, content);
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
    await writeTextFile(chosen, content);
    addRecent(chosen);
    return { path: chosen, canceled: false };
  } catch (err) {
    dialog.showErrorBox('Could not save file', err.message);
    return { path: null, error: err.message };
  } finally {
    if (chosen) setTimeout(() => pendingWrites.delete(chosen), 300);
  }
});

// ---- Autosave ------------------------------------------------------------

async function nextScratchPath() {
  const dir = scratchDir();
  let n = 1;
  while (true) {
    const candidate = path.join(dir, `Untitled ${n}.txt`);
    try {
      await fs.access(candidate, fsSync.constants.F_OK);
      n++;
    } catch {
      return candidate;
    }
  }
}

ipcMain.handle('autosave', async (_evt, { path: filePath, content, eol, trim }) => {
  let target = filePath;
  try {
    if (!target) {
      target = await nextScratchPath();
    }
    pendingWrites.add(target);
    const disk = contentForDisk(content || '', { eol: eol || 'LF', trim: !!trim });
    await writeTextFile(target, disk);
    if (!filePath) addRecent(target);
    return { path: target, ok: true };
  } catch (err) {
    console.error('autosave failed for', target, err);
    return { path: target, ok: false, error: err.message };
  } finally {
    setTimeout(() => pendingWrites.delete(target), 300);
  }
});

// ---- Confirmation dialogs (still used sparingly) -------------------------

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

// ---- Session persistence -------------------------------------------------

ipcMain.on('save-session', (_evt, session) => {
  persistSession(session);
});

ipcMain.handle('save-session-await', (_evt, session) => {
  return persistSession(session);
});

ipcMain.handle('get-recent-files', () => recentFiles.slice());

ipcMain.handle('get-global-shortcut', () => {
  return currentShortcut || loadShortcut();
});

ipcMain.handle('set-global-shortcut', (_evt, shortcut) => {
  const trimmed = String(shortcut || '').trim();
  if (!trimmed) return { ok: false, error: 'Shortcut cannot be empty' };
  const previous = currentShortcut || loadShortcut();
  unregisterGlobalShortcut();
  if (registerGlobalShortcut(trimmed)) {
    return { ok: true, shortcut: trimmed };
  }
  // Restore the previous shortcut if the new one fails.
  registerGlobalShortcut(previous);
  return { ok: false, error: 'Shortcut is already taken or invalid' };
});

ipcMain.handle('get-open-at-login', () => app.getLoginItemSettings().openAtLogin);

ipcMain.handle('set-open-at-login', (_evt, enabled) => {
  const openAtLogin = !!enabled;
  // openAsHidden so it starts silently in the menu bar, not with a window popped.
  app.setLoginItemSettings({ openAtLogin, openAsHidden: openAtLogin });
  return app.getLoginItemSettings().openAtLogin;
});

async function ensureScratchFiles(session) {
  if (!session || !Array.isArray(session.tabs)) return;
  const dir = scratchDir();
  for (const tab of session.tabs) {
    if (!tab.path || !tab.path.startsWith(dir + path.sep)) continue;
    try {
      await fs.access(tab.path);
    } catch {
      try {
        await writeTextFile(tab.path, tab.content || '');
      } catch (err) {
        console.error('failed to recreate scratch file', tab.path, err);
      }
    }
  }
}

// ---- Delete note + unlock -------------------------------------------------

// Only QuickNib's own scratch notes can be deleted; for any other file the
// renderer just closes the tab. Deleted notes go to the Trash (still encrypted).
ipcMain.handle('delete-note', async (_evt, { path: filePath, name } = {}) => {
  if (!unlocked) return { action: 'cancel' };
  if (filePath && !isScratchPath(filePath)) return { action: 'close' };
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Move to Trash', 'Cancel'],
    defaultId: 0,
    cancelId: 1,
    message: `Delete "${name || 'Untitled'}"?`,
    detail: filePath
      ? 'The note is moved to the Trash. It stays encrypted there.'
      : 'This note was never saved. It will be discarded.',
  });
  if (response !== 0) return { action: 'cancel' };
  if (!filePath) return { action: 'deleted' };
  pendingWrites.add(filePath); // the watcher must not report our own delete as a change
  try {
    await shell.trashItem(filePath);
  } catch (err) {
    // Already gone counts as deleted; anything else keeps the tab open.
    if (fsSync.existsSync(filePath)) {
      dialog.showErrorBox('Could not delete note', err.message);
      return { action: 'error', error: err.message };
    }
  } finally {
    setTimeout(() => pendingWrites.delete(filePath), 300);
  }
  removeRecent(filePath);
  return { action: 'deleted' };
});

ipcMain.handle('request-unlock', () => requestUnlock());

// Tab double-click rename. Existing files are renamed in their own folder;
// a never-saved tab is created in the scratch folder under the new name.
// Refuses (never overwrites) when the name is taken.
ipcMain.handle('rename-file', async (_evt, { path: filePath, newName, content } = {}) => {
  if (!unlocked) return { ok: false, error: 'QuickNib is locked.' };
  if (!filePath) {
    const plan = await planNewFile(scratchDir(), newName);
    if (!plan.ok) return plan;
    pendingWrites.add(plan.path);
    try {
      await writeTextFile(plan.path, content || '');
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      setTimeout(() => pendingWrites.delete(plan.path), 300);
    }
    addRecent(plan.path);
    return { ok: true, path: plan.path, created: true };
  }
  // The watcher must not report our own rename as an outside change.
  pendingWrites.add(filePath);
  let result;
  try {
    result = await renameInPlace(filePath, newName);
  } finally {
    setTimeout(() => pendingWrites.delete(filePath), 300);
  }
  if (result.ok && !result.unchanged) renameRecent(filePath, result.path);
  return result;
});

// ---- Misc IPC ------------------------------------------------------------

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
    showWindow();
    readAndSend(filePath);
  } else {
    pendingOpenFiles.push(filePath);
  }
});

// ---- App lifecycle -------------------------------------------------------

app.whenReady().then(async () => {
  recentFiles = readJson('recent-files.json', []);
  if (!initNoteEncryption()) return;
  const session = loadSession();
  startupSession = session;

  await ensureScratchFiles(session);

  // Custom protocol for Markdown local images. Path must be under an allowed root
  // (directory of an open file) so previews cannot read arbitrary filesystem paths.
  // Serves the renderer directory (and nothing outside it) to the app:// origin.
  // fs is asar-aware, so this works identically in dev and in the packaged app.
  protocol.handle('app', async (request) => {
    try {
      const resolved = resolveUnderRoot(RENDERER_ROOT, new URL(request.url).pathname);
      if (!resolved) return new Response('Forbidden', { status: 403 });
      const data = await fs.readFile(resolved);
      return new Response(data, { headers: { 'Content-Type': mimeFor(resolved) } });
    } catch (err) {
      console.error('app protocol error:', err);
      return new Response('Not found', { status: 404 });
    }
  });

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

  if (process.platform === 'darwin') {
    app.dock.hide();
    startHidden = app.getLoginItemSettings().wasOpenedAtLogin;
  }

  buildMenu();
  createWindow();
  createTray();
  if (!startHidden) showWindow();

  const initialShortcut = loadShortcut();
  if (!registerGlobalShortcut(initialShortcut)) {
    // Fall back to the default if the saved shortcut is unavailable.
    registerGlobalShortcut(DEFAULT_SHORTCUT);
  }

  // System theme changes — notify renderer so "System" mode can follow.
  nativeTheme.on('updated', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('native-theme-updated', {
        shouldUseDarkColors: nativeTheme.shouldUseDarkColors,
      });
    }
  });

  app.on('activate', () => {
    showWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});
