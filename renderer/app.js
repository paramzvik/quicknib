'use strict';

const { Editor } = require('./editor.js');
const { TabStore } = require('./tabs.js');
const { displayName } = require('./languages.js');

// ---- persisted view prefs ----
const PREFS_KEY = 'notepad.prefs';
function loadPrefs() {
  try {
    return { dark: true, fontSize: 14, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  } catch {
    return { dark: true, fontSize: 14 };
  }
}
function savePrefs(p) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch { /* ignore */ }
}

const prefs = loadPrefs();
const FONT_MIN = 8;
const FONT_MAX = 40;

// ---- DOM refs ----
const tabBar = document.getElementById('tab-bar');
const editorHost = document.getElementById('editor');
const statusPos = document.getElementById('status-pos');
const statusLang = document.getElementById('status-lang');
const statusChars = document.getElementById('status-chars');

document.documentElement.dataset.theme = prefs.dark ? 'dark' : 'light';

// ---- editor ----
const editor = new Editor(editorHost, {
  dark: prefs.dark,
  fontSize: prefs.fontSize,
  onChange: (content) => {
    if (store.active) store.updateContent(store.active.id, content);
  },
  onCursor: ({ line, col, chars }) => {
    statusPos.textContent = `Ln ${line}, Col ${col}`;
    statusChars.textContent = `${chars} chars`;
  },
});

// ---- tab store + rendering ----
const store = new TabStore(renderTabs);

// Track which tab the editor currently displays, to avoid clobbering edits.
let displayedTabId = null;

function renderTabs(tabs, activeId) {
  tabBar.innerHTML = '';
  for (const tab of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === activeId ? ' active' : '');
    el.dataset.id = tab.id;

    const label = document.createElement('span');
    label.className = 'tab-label';
    label.textContent = (tab.dirty ? '● ' : '') + tab.name;
    label.title = tab.path || tab.name;
    el.appendChild(label);

    const close = document.createElement('span');
    close.className = 'tab-close';
    close.textContent = '×';
    close.title = 'Close tab';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeTab(tab.id);
    });
    el.appendChild(close);

    el.addEventListener('click', () => switchTo(tab.id));
    tabBar.appendChild(el);
  }

  // Sync editor content to the active tab if it changed.
  const active = tabs.find((t) => t.id === activeId) || null;
  if (active && active.id !== displayedTabId) {
    editor.setDocument(active.content, active.language);
    displayedTabId = active.id;
    editor.focus();
  }
  if (!active) {
    displayedTabId = null;
  }
  updateStatus(active);
}

function updateStatus(tab) {
  if (!tab) {
    statusLang.textContent = '';
    statusPos.textContent = '';
    statusChars.textContent = '';
    document.title = 'Notepad';
    return;
  }
  statusLang.textContent = displayName(tab.language);
  document.title = (tab.dirty ? '● ' : '') + tab.name + ' — Notepad';
}

function switchTo(id) {
  store.activate(id);
}

// ---- file operations ----
function newTab() {
  store.newTab();
}

async function saveActive() {
  const tab = store.active;
  if (!tab) return false;
  const res = await window.api.saveFile({ path: tab.path, content: tab.content });
  if (res && res.path) {
    store.markSaved(tab.id, res.path);
    return true;
  }
  return false;
}

async function saveActiveAs() {
  const tab = store.active;
  if (!tab) return false;
  const res = await window.api.saveFileAs({ content: tab.content, defaultPath: tab.path || tab.name });
  if (res && res.path) {
    store.markSaved(tab.id, res.path);
    return true;
  }
  return false;
}

// Close a tab, prompting to save if dirty. Returns true if it closed.
async function closeTab(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (!tab) return true;
  if (tab.dirty) {
    const choice = await window.api.confirmUnsaved({ name: tab.name });
    if (choice === 2) return false;            // Cancel
    if (choice === 0) {                          // Save
      store.activate(id);
      const saved = await saveActive();
      if (!saved) return false;                  // save cancelled → abort close
    }
    // choice === 1 (Don't Save) → fall through and discard
  }
  store.close(id);
  return true;
}

// Quit flow: close every dirty tab (prompting), then tell main to close.
async function handleBeforeQuit() {
  // Iterate over a snapshot of dirty tabs; any Cancel aborts the whole quit.
  const dirty = store.dirtyTabs();
  for (const tab of dirty) {
    const ok = await closeTab(tab.id);
    if (!ok) return; // user cancelled → stay open
  }
  window.api.quit();
}

// ---- theme + zoom ----
function toggleTheme() {
  prefs.dark = !prefs.dark;
  editor.setTheme(prefs.dark);
  document.documentElement.dataset.theme = prefs.dark ? 'dark' : 'light';
  savePrefs(prefs);
}

function zoom(delta) {
  prefs.fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, prefs.fontSize + delta));
  editor.setFontSize(prefs.fontSize);
  savePrefs(prefs);
}
function zoomReset() {
  prefs.fontSize = 14;
  editor.setFontSize(prefs.fontSize);
  savePrefs(prefs);
}

// ---- menu wiring (from main via preload) ----
window.api.onMenu((action) => {
  switch (action) {
    case 'new': newTab(); break;
    case 'save': saveActive(); break;
    case 'save-as': saveActiveAs(); break;
    case 'close-tab': if (store.active) closeTab(store.active.id); break;
    case 'find': editor.openFind(); break;
    case 'replace': editor.openFind(); break; // CM search panel includes replace
    case 'toggle-theme': toggleTheme(); break;
    case 'zoom-in': zoom(1); break;
    case 'zoom-out': zoom(-1); break;
    case 'zoom-reset': zoomReset(); break;
    case 'before-quit': handleBeforeQuit(); break;
    default: break;
  }
});

window.api.onFileOpened(({ path, content }) => {
  store.openFile(path, content);
});

// ---- startup ----
newTab(); // start with one blank Untitled tab
editor.focus();
