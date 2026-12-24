'use strict';

// Drives the real main.js with a fake Electron: press the global shortcut,
// finish (or cancel) the Touch ID helper, then check where the window ended up.

const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');

const MAIN_JS = require.resolve('../main.js');

class FakeWindow extends EventEmitter {
  constructor() {
    super();
    this.visible = false;
    this.focused = false;
    this.sent = [];
    this.webContents = Object.assign(new EventEmitter(), {
      send: (channel, payload) => this.sent.push({ channel, payload }),
    });
  }
  loadURL() {}
  isDestroyed() { return false; }
  isMinimized() { return false; }
  isFullScreen() { return false; }
  isVisible() { return this.visible; }
  isFocused() { return this.focused; }
  getBounds() { return { x: 0, y: 0, width: 1000, height: 700 }; }
  moveTop() {}
  show() {
    this.visible = true;
    this.emit('show');
  }
  hide() {
    this.visible = false;
    this.loseFocus();
    this.emit('hide');
  }
  focus() {
    if (this.focused) return;
    this.focused = true;
    this.emit('focus');
  }
  loseFocus() {
    if (!this.focused) return;
    this.focused = false;
    this.emit('blur');
  }
}

// Starts main.js as if opened at login: running in the menu bar, window hidden, locked.
async function startApp(t) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'quicknib-unlock-'));
  const windows = [];
  const prompts = [];
  let pressShortcut = null;

  const electron = {
    app: Object.assign(new EventEmitter(), {
      name: 'QuickNib',
      isPackaged: false,
      dock: { hide() {} },
      getPath: () => userData,
      getLoginItemSettings: () => ({ wasOpenedAtLogin: true, openAtLogin: true }),
      whenReady: () => Promise.resolve(),
      show() {},
      hide() {},
      focus() {},
      quit() {},
    }),
    BrowserWindow: class extends FakeWindow {
      constructor() {
        super();
        windows.push(this);
      }
    },
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
    Tray: class extends EventEmitter {
      setToolTip() {}
      setIgnoreDoubleClickEvents() {}
      setContextMenu() {}
    },
    dialog: { showErrorBox: (title, body) => assert.fail(`${title}: ${body}`) },
    globalShortcut: {
      register: (_accelerator, callback) => {
        pressShortcut = callback;
        return true;
      },
      unregister() {},
      unregisterAll() {},
    },
    ipcMain: { on() {}, handle() {} },
    nativeImage: { createFromPath: () => ({ isEmpty: () => false }) },
    nativeTheme: new EventEmitter(),
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(text),
      decryptString: (buf) => buf.toString(),
    },
    screen: { getAllDisplays: () => [] },
    shell: {},
  };

  const originalLoad = Module._load;
  const originalExecFile = childProcess.execFile;
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  t.after(() => {
    Module._load = originalLoad;
    childProcess.execFile = originalExecFile;
    Object.defineProperty(process, 'platform', originalPlatform);
    delete require.cache[MAIN_JS];
    fs.rmSync(userData, { recursive: true, force: true });
  });

  Module._load = function load(request, ...rest) {
    return request === 'electron' ? electron : originalLoad.call(this, request, ...rest);
  };
  // The system auth dialog takes focus from QuickNib and does not give it back.
  childProcess.execFile = (_file, _args, _options, callback) => {
    prompts.push(callback);
    windows[0].loseFocus();
  };
  Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'darwin' });

  delete require.cache[MAIN_JS];
  require(MAIN_JS);
  await settle();

  const win = windows[0];
  win.webContents.emit('did-finish-load');
  win.emit('ready-to-show');
  assert.equal(win.isVisible(), false, 'starts hidden in the menu bar');
  assert.equal(prompts.length, 0, 'starts without prompting');

  return {
    win,
    prompts,
    pressShortcut: () => pressShortcut(),
    lockStates: () => win.sent.filter((m) => m.channel === 'lock-state').map((m) => m.payload),
    async finishAuth({ ok }) {
      const err = ok ? null : Object.assign(new Error('cancelled'), { code: 1 });
      prompts.at(-1)(err, '', ok ? '' : 'Cancelled.');
      await settle();
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('one shortcut press + successful unlock leaves the window in front (regression)', async (t) => {
  const app = await startApp(t);
  app.pressShortcut();
  assert.equal(app.win.isFocused(), false, 'the auth dialog has focus');

  await app.finishAuth({ ok: true });

  assert.equal(app.win.isVisible(), true);
  assert.equal(app.win.isFocused(), true);
  assert.equal(app.lockStates().at(-1).locked, false);
  assert.equal(app.prompts.length, 1, 'bringing the window back must not prompt again');
});

test('window hidden while the auth dialog is open: a successful unlock shows it', async (t) => {
  const app = await startApp(t);
  app.pressShortcut();
  app.win.hide();

  await app.finishAuth({ ok: true });

  assert.equal(app.win.isVisible(), true);
  assert.equal(app.win.isFocused(), true);
});

test('cancelled unlock: stays locked, does not take focus or prompt again', async (t) => {
  const app = await startApp(t);
  app.pressShortcut();

  await app.finishAuth({ ok: false });

  assert.equal(app.win.isFocused(), false);
  assert.equal(app.lockStates().at(-1).locked, true);
  assert.equal(app.prompts.length, 1);
});

test('shortcut after a cancelled unlock prompts again, and success brings the window to front', async (t) => {
  const app = await startApp(t);
  app.pressShortcut();
  await app.finishAuth({ ok: false });

  app.pressShortcut();
  assert.equal(app.prompts.length, 2);
  await app.finishAuth({ ok: true });

  assert.equal(app.win.isFocused(), true);
});

test('repeated presses while the auth dialog is open share one prompt', async (t) => {
  const app = await startApp(t);
  app.pressShortcut();
  app.win.loseFocus();
  app.pressShortcut();

  assert.equal(app.prompts.length, 1);
});

test('after unlocking, the next shortcut press hides the window', async (t) => {
  const app = await startApp(t);
  app.pressShortcut();
  await app.finishAuth({ ok: true });

  app.pressShortcut();

  assert.equal(app.win.isVisible(), false);
});
