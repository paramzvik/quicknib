'use strict';

const { Editor } = require('./editor.js');
const { TabStore } = require('./tabs.js');
const { displayName } = require('./languages.js');
const { renderMarkdown } = require('./markdown.js');
const { convertLineEndings, trimTrailingWhitespace, textStats } = require('./textops.js');

// ---- persisted view prefs ----
const PREFS_KEY = 'notepad.prefs';
const DEFAULT_PREFS = { dark: true, fontSize: 14, wordWrap: false, indent: { type: 'spaces', width: 2 }, trimOnSave: false };
function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    return { ...DEFAULT_PREFS, ...saved, indent: { ...DEFAULT_PREFS.indent, ...(saved.indent || {}) } };
  } catch {
    return { ...DEFAULT_PREFS };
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
const previewEl = document.getElementById('preview');
const statusPos = document.getElementById('status-pos');
const statusEol = document.getElementById('status-eol');
const statusLang = document.getElementById('status-lang');
const statusChars = document.getElementById('status-chars');

document.documentElement.dataset.theme = prefs.dark ? 'dark' : 'light';

// ---- markdown preview state ----
let previewVisible = false;

// ---- editor ----
const editor = new Editor(editorHost, {
  dark: prefs.dark,
  fontSize: prefs.fontSize,
  wordWrap: prefs.wordWrap,
  indent: prefs.indent,
  onChange: (content) => {
    if (store.active) store.updateContent(store.active.id, content);
    if (previewVisible) renderPreview();
  },
  onCursor: ({ line, col }) => {
    statusPos.textContent = `Ln ${line}, Col ${col}`;
    const { chars, words, lines } = textStats(editor.getContent());
    statusChars.textContent = `${lines} lines · ${words} words · ${chars} chars`;
  },
});

// ---- tab store + rendering ----
const store = new TabStore(renderTabs);

// Track which tab the editor currently displays, to avoid clobbering edits.
let displayedTabId = null;

// The tab id currently being dragged for reorder (null when not dragging).
let draggingTabId = null;

function renderTabs(tabs, activeId) {
  tabBar.innerHTML = '';
  for (const tab of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === activeId ? ' active' : '');
    el.dataset.id = tab.id;
    el.draggable = true;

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

    // ---- drag to reorder ----
    el.addEventListener('dragstart', (e) => {
      draggingTabId = tab.id;
      el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      // Some platforms require data to be set for the drag to start.
      try { e.dataTransfer.setData('text/plain', String(tab.id)); } catch { /* ignore */ }
    });
    el.addEventListener('dragend', () => {
      draggingTabId = null;
      el.classList.remove('dragging');
      document.querySelectorAll('.tab.drop-target').forEach((t) => t.classList.remove('drop-target'));
    });
    el.addEventListener('dragover', (e) => {
      if (draggingTabId == null || draggingTabId === tab.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('drop-target');
    });
    el.addEventListener('dragleave', () => el.classList.remove('drop-target'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drop-target');
      if (draggingTabId == null || draggingTabId === tab.id) return;
      const targetIdx = store.tabs.findIndex((t) => t.id === tab.id);
      store.moveTab(draggingTabId, targetIdx);
      draggingTabId = null;
    });

    tabBar.appendChild(el);
  }

  // Sync editor content to the active tab if it changed.
  const active = tabs.find((t) => t.id === activeId) || null;
  if (active && active.id !== displayedTabId) {
    editor.setDocument(active.content, active.language);
    displayedTabId = active.id;
    editor.focus();
    // A newly-focused tab that isn't markdown should hide the preview.
    syncPreviewVisibility(active);
  }
  if (!active) {
    displayedTabId = null;
    setPreviewVisible(false);
  }
  if (active && previewVisible) renderPreview();
  updateStatus(active);
  scheduleSessionSave();
}

function updateStatus(tab) {
  if (!tab) {
    statusLang.textContent = '';
    statusEol.textContent = '';
    statusPos.textContent = '';
    statusChars.textContent = '';
    document.title = 'Notepad';
    return;
  }
  statusLang.textContent = displayName(tab.language);
  statusEol.textContent = `UTF-8  ${tab.eol || 'LF'}`;
  document.title = (tab.dirty ? '● ' : '') + tab.name + ' — Notepad';
}

function switchTo(id) {
  store.activate(id);
}

// ---- markdown preview ----
function renderPreview() {
  const tab = store.active;
  if (!tab) return;
  previewEl.innerHTML = renderMarkdown(editor.getContent());
}

function setPreviewVisible(on) {
  previewVisible = on;
  previewEl.classList.toggle('hidden', !on);
  if (on) renderPreview();
}

// Only markdown tabs can show the preview; hide it for anything else.
function syncPreviewVisibility(tab) {
  if (previewVisible && (!tab || tab.language !== 'markdown')) {
    setPreviewVisible(false);
  }
}

function togglePreview() {
  const tab = store.active;
  if (!tab || tab.language !== 'markdown') {
    // Nudge: preview only applies to markdown. Do nothing loud.
    return;
  }
  setPreviewVisible(!previewVisible);
}

// ---- file operations ----
function newTab() {
  store.newTab();
}

// Optionally trim trailing whitespace before writing. If it changes the active
// editor's content, push the trimmed text back into the editor so the view matches disk.
function contentForSave(tab) {
  if (!prefs.trimOnSave) return tab.content;
  const trimmed = trimTrailingWhitespace(tab.content);
  if (trimmed !== tab.content) {
    store.updateContent(tab.id, trimmed);
    if (tab.id === displayedTabId) editor.setDocument(trimmed, tab.language);
  }
  return trimmed;
}

async function saveActive() {
  const tab = store.active;
  if (!tab) return false;
  const res = await window.api.saveFile({ path: tab.path, content: contentForSave(tab) });
  if (res && res.path) {
    store.markSaved(tab.id, res.path);
    return true;
  }
  return false;
}

async function saveActiveAs() {
  const tab = store.active;
  if (!tab) return false;
  const res = await window.api.saveFileAs({ content: contentForSave(tab), defaultPath: tab.path || tab.name });
  if (res && res.path) {
    store.markSaved(tab.id, res.path);
    return true;
  }
  return false;
}

// Save a specific tab that already has a path (used by auto-save on blur).
async function saveTabIfPathed(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (!tab || !tab.path || !tab.dirty) return;
  const res = await window.api.saveFile({ path: tab.path, content: contentForSave(tab) });
  if (res && res.path) store.markSaved(tab.id, res.path);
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

// Quit flow: snapshot the session, prompt for each dirty tab, then tell main to quit.
// Guarded against re-entrancy: a second quit gesture while a save dialog is open must
// not start a parallel run (which would double-prompt and race the session write).
let quitInProgress = false;
async function handleBeforeQuit() {
  if (quitInProgress) return;
  quitInProgress = true;
  try {
    // Cancel any pending debounced save so a late fire-and-forget write can't race
    // (or overwrite) the awaited snapshot below.
    clearTimeout(sessionTimer);

    // Snapshot EVERYTHING currently open BEFORE closing dirty tabs, and await the
    // write so it reaches disk before the process exits. Capturing here (not after
    // the loop) means tabs the user chooses to Save — which closeTab removes from the
    // store — are still in the restored session, and a dirty tab the user declines to
    // save is preserved with its unsaved content (crash-recovery semantics).
    await window.api.saveSessionAwait(store.serialize());

    for (const tab of store.dirtyTabs()) {
      const ok = await closeTab(tab.id);
      if (!ok) {
        quitInProgress = false; // user cancelled → stay open, allow future quits
        return;
      }
    }
    window.api.quit();
  } catch (err) {
    // Never let a rejected IPC call leave the app unquittable: log and quit anyway.
    console.error('quit flow error:', err);
    window.api.quit();
  }
}

// ---- session persistence (debounced) ----
let sessionTimer = null;
function scheduleSessionSave() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSessionNow, 500);
}
function saveSessionNow() {
  window.api.saveSession(store.serialize());
}

// ---- theme + zoom + wrap + indent ----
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

function toggleWordWrap() {
  prefs.wordWrap = editor.toggleWordWrap();
  savePrefs(prefs);
}

function setIndentType(type) {
  prefs.indent = { ...prefs.indent, type };
  editor.setIndent(prefs.indent);
  savePrefs(prefs);
}
function setIndentWidth(width) {
  prefs.indent = { ...prefs.indent, width };
  editor.setIndent(prefs.indent);
  savePrefs(prefs);
}

// ---- new editor/file actions ----
function insertDateTime() {
  // Locale date + time, e.g. "7/14/2026, 3:04:22 PM"
  editor.insertText(new Date().toLocaleString());
}

function trimActiveWhitespace() {
  const tab = store.active;
  if (!tab) return;
  const trimmed = trimTrailingWhitespace(editor.getContent());
  if (trimmed !== editor.getContent()) {
    editor.setDocument(trimmed, tab.language);
    store.updateContent(tab.id, trimmed);
  }
}

function convertEol(target) {
  const tab = store.active;
  if (!tab) return;
  const converted = convertLineEndings(editor.getContent(), target);
  editor.setDocument(converted, tab.language);
  store.setEol(tab.id, target, converted);
}

function reopenClosedTab() {
  store.reopenClosed();
}

// Move the active tab one slot left (-1) or right (+1) in the tab bar.
function moveActiveTab(delta) {
  const tab = store.active;
  if (!tab) return;
  const idx = store.tabs.findIndex((t) => t.id === tab.id);
  store.moveTab(tab.id, idx + delta);
}

function revealInFinder() {
  const tab = store.active;
  if (tab && tab.path) window.api.revealInFinder(tab.path);
}

async function exportPdf() {
  const tab = store.active;
  await window.api.exportPdf({ defaultName: tab ? tab.name.replace(/\.[^.]+$/, '') : 'document' });
}

// ---- settings panel ----
const settingsOverlay = document.getElementById('settings-overlay');
const setTheme = document.getElementById('set-theme');
const setFont = document.getElementById('set-font');
const setFontVal = document.getElementById('set-font-val');
const setIndentTypeEl = document.getElementById('set-indent-type');
const setIndentWidthEl = document.getElementById('set-indent-width');
const setWrap = document.getElementById('set-wrap');
const setTrim = document.getElementById('set-trim');

// Reflect current prefs into the settings controls.
function syncSettingsUI() {
  setTheme.value = prefs.dark ? 'dark' : 'light';
  setFont.value = String(prefs.fontSize);
  setFontVal.textContent = `${prefs.fontSize}px`;
  setIndentTypeEl.value = prefs.indent.type;
  setIndentWidthEl.value = String(prefs.indent.width);
  setWrap.checked = !!prefs.wordWrap;
  setTrim.checked = !!prefs.trimOnSave;
}

function openSettings() {
  syncSettingsUI();
  settingsOverlay.classList.remove('hidden');
}
function closeSettings() {
  settingsOverlay.classList.add('hidden');
  editor.focus();
}

// Each control drives the SAME pref-mutating helpers the menu items use, so there's
// one source of truth for applying a preference (DRY).
setTheme.addEventListener('change', () => {
  const wantDark = setTheme.value === 'dark';
  if (wantDark !== prefs.dark) toggleTheme();
});
setFont.addEventListener('input', () => {
  const px = Math.min(FONT_MAX, Math.max(FONT_MIN, parseInt(setFont.value, 10) || 14));
  prefs.fontSize = px;
  editor.setFontSize(px);
  savePrefs(prefs);
  setFontVal.textContent = `${px}px`;
});
setIndentTypeEl.addEventListener('change', () => setIndentType(setIndentTypeEl.value));
setIndentWidthEl.addEventListener('change', () => setIndentWidth(parseInt(setIndentWidthEl.value, 10)));
setWrap.addEventListener('change', () => {
  if (setWrap.checked !== prefs.wordWrap) toggleWordWrap();
});
setTrim.addEventListener('change', () => {
  prefs.trimOnSave = setTrim.checked;
  savePrefs(prefs);
});

document.getElementById('settings-close').addEventListener('click', closeSettings);
settingsOverlay.addEventListener('click', (e) => {
  if (e.target === settingsOverlay) closeSettings(); // click backdrop to dismiss
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !settingsOverlay.classList.contains('hidden')) closeSettings();
});

// Ctrl+Tab / Ctrl+Shift+Tab rotate tabs from the menu accelerators. Additionally,
// honor a bare Shift+Tab as tab-rotate WHEN the editor does not have focus — inside
// the editor, Shift+Tab must stay as outdent (a code-editing essential), so we only
// hijack it when focus is elsewhere (e.g. the tab bar or chrome).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
  const inEditor = document.activeElement && document.activeElement.closest && document.activeElement.closest('.cm-editor');
  if (inEditor) return; // let CodeMirror outdent
  e.preventDefault();
  store.activateRelative(1);
});

// ---- menu wiring (from main via preload) ----
window.api.onMenu((action) => {
  switch (action) {
    case 'new': newTab(); break;
    case 'save': saveActive(); break;
    case 'save-as': saveActiveAs(); break;
    case 'close-tab': if (store.active) closeTab(store.active.id); break;
    case 'find': editor.openFind(); break;
    case 'replace': editor.openFind(); break; // CM search panel includes replace
    case 'goto-line': editor.gotoLine(); break;
    case 'toggle-comment': editor.toggleComment(); break;
    case 'dup-line': editor.duplicateLine(); break;
    case 'move-line-up': editor.moveLine('up'); break;
    case 'move-line-down': editor.moveLine('down'); break;
    case 'insert-datetime': insertDateTime(); break;
    case 'trim-whitespace': trimActiveWhitespace(); break;
    case 'eol-lf': convertEol('LF'); break;
    case 'eol-crlf': convertEol('CRLF'); break;
    case 'reopen-tab': reopenClosedTab(); break;
    case 'reveal-in-finder': revealInFinder(); break;
    case 'print': window.api.print(); break;
    case 'export-pdf': exportPdf(); break;
    case 'toggle-theme': toggleTheme(); break;
    case 'toggle-word-wrap': toggleWordWrap(); break;
    case 'toggle-preview': togglePreview(); break;
    case 'zoom-in': zoom(1); break;
    case 'zoom-out': zoom(-1); break;
    case 'zoom-reset': zoomReset(); break;
    case 'next-tab': store.activateRelative(1); break;
    case 'prev-tab': store.activateRelative(-1); break;
    case 'move-tab-left': moveActiveTab(-1); break;
    case 'move-tab-right': moveActiveTab(1); break;
    case 'open-settings': openSettings(); break;
    case 'before-quit': handleBeforeQuit(); break;
    default: break;
  }
});

window.api.onFileOpened(({ path, content }) => {
  store.openFile(path, content);
});

// Restore a previous session on startup, if one was sent. Otherwise open a blank tab.
let started = false;
window.api.onRestoreSession((session) => {
  if (started) return;
  started = true;
  const restored = store.restore(session);
  if (!restored) {
    newTab();
  }
  editor.focus();
});

// Auto-save pathed dirty tabs when the window loses focus (no silent Save-As).
window.addEventListener('blur', () => {
  for (const tab of store.dirtyTabs()) {
    if (tab.path) saveTabIfPathed(tab.id);
  }
});

// Drag-and-drop files onto the window to open them. The renderer can't read the
// file itself (sandboxed), but Electron exposes the dropped file's path; we hand
// that to main, which reads it through the normal open flow.
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.stopPropagation();
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const files = e.dataTransfer && e.dataTransfer.files;
  if (!files || files.length === 0) return;
  for (const f of files) {
    const p = window.api.pathForFile(f);
    if (p) window.api.openPath(p);
  }
});

// ---- startup fallback ----
// If main never sends restore-session (e.g. run standalone), still show a tab.
setTimeout(() => {
  if (!started) {
    started = true;
    newTab();
    editor.focus();
  }
}, 600);
