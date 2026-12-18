'use strict';

const { Editor } = require('./editor.js');
const { TabStore } = require('./tabs.js');
const { isDeleteNoteShortcut } = require('./keys.js');
const { editableBase, resolveRename } = require('./filename.js');
const { displayName, LANGUAGES } = require('./languages.js');
const {
  convertLineEndings,
  trimTrailingWhitespace,
  textStats,
  toUpperCase,
  toLowerCase,
  toTitleCase,
  invertCase,
  formatJson,
  contentForDisk,
  escapeHtml,
} = require('./textops.js');

// ---- persisted view prefs ----
const PREFS_KEY = 'notepad.prefs';
const DEFAULT_PREFS = {
  themeMode: 'system', // 'system' | 'dark' | 'light'
  fontSize: 14,
  wordWrap: false,
  indent: { type: 'spaces', width: 2 },
  trimOnSave: false,
  restoreSession: true,
  zenMode: false, // hide tab bar + status bar for a distraction-free view
  autoHideTabBar: false, // tab bar stays hidden, reveals on hover near the top
};

function loadPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    // Migrate legacy { dark: bool } → themeMode
    let themeMode = saved.themeMode;
    if (!themeMode) {
      if (typeof saved.dark === 'boolean') themeMode = saved.dark ? 'dark' : 'light';
      else themeMode = DEFAULT_PREFS.themeMode;
    }
    return {
      ...DEFAULT_PREFS,
      ...saved,
      themeMode,
      indent: { ...DEFAULT_PREFS.indent, ...(saved.indent || {}) },
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}
function savePrefs(p) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

const prefs = loadPrefs();
const FONT_MIN = 8;
const FONT_MAX = 40;

function systemPrefersDark() {
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function resolveDark(mode) {
  if (mode === 'dark') return true;
  if (mode === 'light') return false;
  return systemPrefersDark();
}

// ---- DOM refs ----
const tabBar = document.getElementById('tab-bar');
const tabHotzone = document.getElementById('tab-hotzone');
const editorHost = document.getElementById('editor');
const editorSplitHost = document.getElementById('editor-split');
const splitPane = document.getElementById('split-pane');
const splitTabSelect = document.getElementById('split-tab-select');
const previewEl = document.getElementById('preview');
const statusBar = document.getElementById('status-bar');
const statusPos = document.getElementById('status-pos');
const statusEol = document.getElementById('status-eol');
const statusLang = document.getElementById('status-lang');
const statusChars = document.getElementById('status-chars');
const statusExtra = document.getElementById('status-extra');
const tabContextMenu = document.getElementById('tab-context-menu');
const langMenu = document.getElementById('lang-menu');

let isDark = resolveDark(prefs.themeMode);
document.documentElement.dataset.theme = isDark ? 'dark' : 'light';

// Per-tab editor view state (must be declared before any Editor callbacks).
let displayedTabId = null;
let displayedLanguage = null;
let displayedContent = '';
const editorState = new Map();
let draggingTabId = null;

// ---- markdown preview state ----
let previewVisible = false;
let previewTimer = null;

// Split view
let splitEnabled = false;
let splitTabId = null;
let splitDisplayedTabId = null;
let splitDisplayedContent = '';
let splitDisplayedLanguage = null;

// Paths that have changed on disk since the tab was last saved/loaded.
const changedOnDisk = new Set();

let lastStatsText = '0 lines · 0 words · 0 chars';
function updateStatsText(content) {
  const { chars, words, lines } = textStats(content);
  lastStatsText = `${lines} lines · ${words} words · ${chars} chars`;
}

// Pasted an image: OCR it (macOS Vision, via main process) and insert the
// recognized text in its place.
async function ocrAndInsert(targetEditor, file) {
  statusExtra.textContent = 'Recognizing…';
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const res = await window.api.ocrImage(bytes);
    if (res.ok) {
      targetEditor.insertText(res.text);
      statusExtra.textContent = res.text ? '' : 'No text found in image';
    } else {
      statusExtra.textContent = `OCR failed: ${res.error}`;
    }
  } catch (err) {
    statusExtra.textContent = `OCR failed: ${err.message}`;
  }
}

// ---- primary editor ----
const editor = new Editor(editorHost, {
  dark: isDark,
  fontSize: prefs.fontSize,
  wordWrap: prefs.wordWrap,
  indent: prefs.indent,
  onChange: (content) => {
    displayedContent = content;
    if (store.active) store.updateContent(store.active.id, content);
    if (store.active) scheduleAutosave(store.active);
    updateStatsText(content);
    if (store.active) statusChars.textContent = lastStatsText;
    if (previewVisible) scheduleRenderPreview();
    // Keep split pane in sync if it shows the same tab.
    if (splitEnabled && splitTabId === store.activeId && splitEditor) {
      if (splitDisplayedContent !== content) {
        splitEditor.setDocument(content, store.active.language, store.active.bookmarks || []);
        splitDisplayedContent = content;
        splitDisplayedLanguage = store.active.language;
        splitDisplayedTabId = store.active.id;
      }
    }
  },
  onCursor: ({ line, col }) => {
    statusPos.textContent = `Ln ${line}, Col ${col}`;
    statusChars.textContent = lastStatsText;
  },
  onBookmarksChange: (lines) => {
    if (store.active) store.setBookmarks(store.active.id, lines);
  },
  onImagePaste: (file) => ocrAndInsert(editor, file),
});

// Secondary editor (lazy-created when split opens)
let splitEditor = null;
function ensureSplitEditor() {
  if (splitEditor) return splitEditor;
  splitEditor = new Editor(editorSplitHost, {
    dark: isDark,
    fontSize: prefs.fontSize,
    wordWrap: prefs.wordWrap,
    indent: prefs.indent,
    onChange: (content) => {
      if (splitTabId == null) return;
      splitDisplayedContent = content;
      store.updateContent(splitTabId, content);
      const tab = store.tabs.find((t) => t.id === splitTabId);
      if (tab) scheduleAutosave(tab);
      if (store.activeId === splitTabId) {
        // Primary is same tab — refresh primary only if content diverged.
        if (displayedContent !== content) {
          editor.setDocument(content, store.tabs.find((t) => t.id === splitTabId)?.language || 'plaintext');
          displayedContent = content;
        }
      }
    },
    onCursor: () => {},
    onBookmarksChange: (lines) => {
      if (splitTabId != null) store.setBookmarks(splitTabId, lines);
    },
    onImagePaste: (file) => ocrAndInsert(splitEditor, file),
  });
  return splitEditor;
}

// ---- tab store + rendering ----
const store = new TabStore(renderTabs);

// ---- tab rename (double-click the tab name) ----
// { id, value, error, busy, selStart, selEnd, justStarted } while editing.
let renaming = null;
let rerenderingTabs = false;

function startRename(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (!tab) return;
  const base = editableBase(tab.name);
  renaming = { id, value: base, error: null, busy: false, selStart: 0, selEnd: base.length, justStarted: true };
  renderTabs(store.tabs, store.activeId);
}

function cancelRename() {
  if (!renaming) return;
  renaming = null;
  renderTabs(store.tabs, store.activeId);
  editor.focus();
}

function buildRenameBox(el) {
  el.draggable = false;
  el.classList.add('renaming');
  const input = document.createElement('input');
  input.className = 'tab-rename';
  input.type = 'text';
  input.spellcheck = false;
  input.value = renaming.value;
  input.setAttribute('aria-label', 'Rename file');
  if (renaming.error) {
    input.classList.add('error');
    input.setAttribute('aria-invalid', 'true');
  }
  input.addEventListener('input', () => {
    renaming.value = input.value;
    if (renaming.error) {
      renaming.error = null;
      input.classList.remove('error');
      removeRenameError();
    }
  });
  input.addEventListener('keydown', (e) => {
    e.stopPropagation(); // keep Escape/Enter away from other handlers
    if (e.key === 'Enter') {
      e.preventDefault();
      commitRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelRename();
    }
  });
  // Finder-style: clicking away commits. Ignore the blur caused by re-rendering.
  input.addEventListener('blur', () => {
    if (!rerenderingTabs && renaming && !renaming.busy) commitRename();
  });
  for (const type of ['click', 'mousedown', 'dblclick', 'auxclick']) {
    input.addEventListener(type, (e) => e.stopPropagation());
  }
  el.appendChild(input);
  if (renaming.error) {
    // On <body>, positioned under the tab: the tab bar scrolls and would clip it.
    const err = document.createElement('div');
    err.id = 'tab-rename-error';
    err.setAttribute('role', 'alert');
    err.textContent = renaming.error;
    document.body.appendChild(err);
    requestAnimationFrame(() => {
      if (!el.isConnected || !err.isConnected) return;
      const r = el.getBoundingClientRect();
      err.style.left = `${Math.max(4, r.left)}px`;
      err.style.top = `${r.bottom + 4}px`;
    });
  }
  return input;
}

function removeRenameError() {
  document.getElementById('tab-rename-error')?.remove();
}

function showRenameError(st, message) {
  if (renaming !== st) return;
  st.error = message;
  st.selStart = 0;
  st.selEnd = st.value.length;
  st.justStarted = true; // refocus so the user can fix it
  renderTabs(store.tabs, store.activeId);
}

async function commitRename() {
  const st = renaming;
  if (!st || st.busy) return;
  const tab = store.tabs.find((t) => t.id === st.id);
  if (!tab) {
    cancelRename();
    return;
  }
  const local = resolveRename(tab.path ? tab.name : null, st.value);
  if (!local.ok) {
    showRenameError(st, local.error);
    return;
  }
  if (tab.path && local.name === tab.name) {
    cancelRename();
    return;
  }
  st.busy = true;
  try {
    // Write pending edits under the old name first, so nothing is lost or
    // left behind in the old file.
    clearTimeout(autosaveTimers.get(tab.id));
    autosaveTimers.delete(tab.id);
    await autosaveInFlight.get(tab.id);
    if (tab.dirty) await autosaveTab(tab.id);
    const current = store.tabs.find((t) => t.id === st.id);
    if (!current) {
      renaming = null;
      return;
    }
    const res = await window.api.renameFile({
      path: current.path,
      newName: st.value,
      content: current.path ? undefined : diskContentForTab(current),
    });
    if (renaming !== st) return; // cancelled meanwhile
    if (!res || !res.ok) {
      showRenameError(st, (res && res.error) || 'Rename failed.');
      return;
    }
    renaming = null;
    changedOnDisk.delete(current.path);
    if (res.created) store.markSaved(current.id, res.path);
    else store.renamePath(current.id, res.path);
    editor.focus();
  } finally {
    st.busy = false;
  }
}

function renderTabs(tabs, activeId) {
  const prevInput = tabBar.querySelector('input.tab-rename');
  const hadRenameFocus = !!prevInput && document.activeElement === prevInput;
  if (prevInput && renaming) {
    renaming.selStart = prevInput.selectionStart;
    renaming.selEnd = prevInput.selectionEnd;
  }
  if (renaming && !tabs.some((t) => t.id === renaming.id)) renaming = null;
  removeRenameError();
  rerenderingTabs = true;
  tabBar.innerHTML = '';
  rerenderingTabs = false;
  tabBar.classList.toggle('renaming', !!renaming);
  for (const tab of tabs) {
    const el = document.createElement('div');
    el.className = 'tab' + (tab.id === activeId ? ' active' : '');
    el.dataset.id = tab.id;
    el.draggable = true;

    if (renaming && renaming.id === tab.id) {
      const input = buildRenameBox(el);
      tabBar.appendChild(el);
      if (hadRenameFocus || renaming.justStarted) {
        // Synchronously, now that it is in the page: no frame where typing is lost.
        input.focus();
        input.setSelectionRange(renaming.selStart, renaming.selEnd);
      }
      renaming.justStarted = false;
      continue;
    }

    const label = document.createElement('span');
    label.className = 'tab-label';
    const diskChanged = tab.path && changedOnDisk.has(tab.path);
    label.textContent =
      (tab.dirty ? '● ' : '') +
      (diskChanged ? '↻ ' : '') +
      (tab.truncated ? '✂ ' : '') +
      tab.name;
    label.title =
      (tab.path || tab.name) +
      (tab.truncated ? ' (truncated open)' : '') +
      (diskChanged ? ' (changed on disk)' : '');
    el.appendChild(label);
    label.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      startRename(tab.id);
    });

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
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeTab(tab.id);
      }
    });
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showTabContextMenu(e, tab.id);
    });

    el.addEventListener('dragstart', (e) => {
      draggingTabId = tab.id;
      el.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try {
        e.dataTransfer.setData('text/plain', String(tab.id));
      } catch {
        /* ignore */
      }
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

  const active = tabs.find((t) => t.id === activeId) || null;
  if (active) {
    const switched = active.id !== displayedTabId;
    const contentChanged = displayedContent !== active.content;
    const languageChanged = active.language !== displayedLanguage;

    if (switched || contentChanged || languageChanged) {
      if (displayedTabId != null) {
        editorState.set(displayedTabId, {
          selection: editor.getSelection(),
          scroll: editor.getScroll(),
        });
        // Persist bookmarks from editor into store before leave.
        store.setBookmarks(displayedTabId, editor.getBookmarks());
      }

      if (switched || contentChanged) {
        editor.setDocument(active.content, active.language, active.bookmarks || []);
        displayedTabId = active.id;
        displayedLanguage = active.language;
        displayedContent = active.content;
        const incoming = editorState.get(active.id);
        if (incoming) {
          editor.setSelection(incoming.selection);
          editor.setScroll(incoming.scroll);
        }
      } else if (languageChanged) {
        editor.setLanguage(active.language);
        displayedLanguage = active.language;
      }

      editor.focus();
      syncPreviewVisibility(active);
    }
  } else {
    displayedTabId = null;
    displayedLanguage = null;
    displayedContent = '';
    setPreviewVisible(false);
  }

  if (active && previewVisible) renderPreview();
  updateStatus(active);
  updateChromeVisibility();
  scheduleSessionSave();
  scheduleWatchFiles();
  refreshSplitSelect();
  syncSplitEditor();

  for (const id of editorState.keys()) {
    if (!tabs.some((t) => t.id === id)) editorState.delete(id);
  }

  // If split tab was closed, pick another.
  if (splitEnabled && splitTabId != null && !tabs.some((t) => t.id === splitTabId)) {
    splitTabId = tabs.find((t) => t.id !== activeId)?.id ?? tabs[0]?.id ?? null;
    refreshSplitSelect();
    syncSplitEditor();
  }
}

let watchTimer = null;
function scheduleWatchFiles() {
  clearTimeout(watchTimer);
  watchTimer = setTimeout(() => {
    window.api.watchFiles(store.tabs.map((t) => t.path).filter(Boolean));
  }, 500);
}

// ---- markdown formatting (shortcuts / menu only; no toolbar) ----
// Bold/Italic/Lists are markdown-syntax insertions, meaningful only for prose
// tabs (markdown or plain text), not code files.
function formattable(tab) {
  return !!tab && (tab.language === 'markdown' || tab.language === 'plaintext');
}

function applyFormat(fmt) {
  if (!formattable(store.active)) return;
  if (fmt === 'bold') editor.applyWrap('**');
  else if (fmt === 'italic') editor.applyWrap('*');
  else if (fmt === 'bullet') editor.applyList('bullet');
  else if (fmt === 'number') editor.applyList('number');
}

// Clicking a checkbox in the markdown preview toggles it in the source document
// (by its position among all checkboxes, which matches source order).
previewEl.addEventListener('change', (e) => {
  const box = e.target;
  if (!box || box.tagName !== 'INPUT' || box.type !== 'checkbox') return;
  const boxes = previewEl.querySelectorAll('input[type="checkbox"]');
  const idx = Array.prototype.indexOf.call(boxes, box);
  if (idx >= 0) editor.toggleCheckboxN(idx);
});

// ---- minimal chrome: auto-hide tab bar (1 tab) + Zen mode ----
let zenMode = !!prefs.zenMode;
let autoHideTabBar = !!prefs.autoHideTabBar;

function updateChromeVisibility() {
  // Tab bar hides in Zen mode or when there's nothing to switch between.
  tabBar.classList.toggle('hidden', zenMode || store.tabs.length <= 1);
  // Status bar stays visible normally; Zen mode hides it too.
  statusBar.classList.toggle('hidden', zenMode);
  // Auto-hide: tab bar floats over the editor, revealed by hovering the top edge.
  tabBar.classList.toggle('auto-hide', autoHideTabBar && !zenMode);
  tabHotzone.classList.toggle('hidden', !autoHideTabBar || zenMode || store.tabs.length <= 1);
}

function toggleZenMode() {
  zenMode = !zenMode;
  prefs.zenMode = zenMode;
  savePrefs(prefs);
  updateChromeVisibility();
  editor.focus();
}

function toggleAutoHideTabBar() {
  autoHideTabBar = !autoHideTabBar;
  prefs.autoHideTabBar = autoHideTabBar;
  savePrefs(prefs);
  updateChromeVisibility();
  editor.focus();
}

// ---- two-finger swipe to switch tabs (overscroll-style) ----
// A two-finger horizontal swipe is the same gesture as horizontal scrolling, so
// we only switch tabs once the editor can't scroll further in that direction —
// wide code files still scroll; word-wrapped notes switch immediately.
const SWIPE_THRESHOLD = 60; // accumulated overscroll px before a switch fires
let swipeAccumX = 0;
let swipeCooldown = false;
let swipeResetTimer = null;

document.addEventListener(
  'wheel',
  (e) => {
    if (swipeCooldown) return;
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) { swipeAccumX = 0; return; } // vertical scroll
    const dir = Math.sign(e.deltaX);
    if (editor.canScrollX(dir)) { swipeAccumX = 0; return; } // let content scroll first
    swipeAccumX += e.deltaX;
    clearTimeout(swipeResetTimer);
    swipeResetTimer = setTimeout(() => { swipeAccumX = 0; }, 150);
    if (Math.abs(swipeAccumX) < SWIPE_THRESHOLD) return;
    // Swipe left (dir > 0): go to the next tab, or open a NEW tab when already on
    // the last one. Swipe right (dir < 0): previous tab; nothing on the first.
    const idx = store.tabs.findIndex((t) => t.id === store.activeId);
    if (dir > 0) {
      if (idx >= store.tabs.length - 1) newTab();
      else store.activateRelative(1);
    } else if (idx > 0) {
      store.activateRelative(-1);
    } else {
      swipeAccumX = 0;
      return; // first tab, nothing to the left
    }
    swipeAccumX = 0;
    swipeCooldown = true;
    setTimeout(() => { swipeCooldown = false; }, 600);
  },
  { passive: true }
);

function updateStatus(tab) {
  if (!tab) {
    statusLang.textContent = '';
    statusEol.textContent = '';
    statusPos.textContent = '';
    statusChars.textContent = '';
    statusExtra.textContent = '';
    document.title = 'QuickNib';
    return;
  }
  statusLang.textContent = displayName(tab.language) + (tab.langOverride ? ' *' : '');
  statusEol.textContent = `UTF-8  ${tab.eol || 'LF'}`;
  statusExtra.textContent = tab.truncated ? 'truncated' : '';
  document.title = (tab.dirty ? '● ' : '') + tab.name + ' — QuickNib';
}

function switchTo(id) {
  store.activate(id);
}

// ---- markdown preview ----
// markdown-it + highlight.js live in their own chunk, loaded the first time the
// preview is opened. Never opening it means they are never parsed or resident.
let markdownModule = null;
function loadMarkdown() {
  if (!markdownModule) markdownModule = import('./markdown.js');
  return markdownModule;
}

async function renderPreview() {
  const tab = store.active;
  if (!tab) return;
  const { renderMarkdown } = await loadMarkdown();
  // The active tab can change while the chunk loads.
  const current = store.active;
  if (!current || current.id !== tab.id) return;
  previewEl.innerHTML = renderMarkdown(editor.getContent(), { filePath: current.path });
}

function scheduleRenderPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(renderPreview, 150);
}

function setPreviewVisible(on) {
  previewVisible = on;
  previewEl.classList.toggle('hidden', !on);
  if (on) {
    // Preview and split both use horizontal space; prefer preview when both requested.
    if (splitEnabled) setSplitEnabled(false);
    renderPreview();
  }
}

function syncPreviewVisibility(tab) {
  if (previewVisible && (!tab || tab.language !== 'markdown')) {
    setPreviewVisible(false);
  }
}

function togglePreview() {
  const tab = store.active;
  if (!tab || tab.language !== 'markdown') return;
  setPreviewVisible(!previewVisible);
}

// ---- split view ----
function setSplitEnabled(on) {
  splitEnabled = !!on;
  splitPane.classList.toggle('hidden', !splitEnabled);
  if (splitEnabled) {
    if (previewVisible) setPreviewVisible(false);
    ensureSplitEditor();
    applyThemeToEditors();
    if (splitTabId == null || !store.tabs.some((t) => t.id === splitTabId)) {
      // Prefer a different open tab; else same tab.
      const other = store.tabs.find((t) => t.id !== store.activeId);
      splitTabId = other ? other.id : store.activeId;
    }
    refreshSplitSelect();
    syncSplitEditor(true);
  }
}

function toggleSplit() {
  setSplitEnabled(!splitEnabled);
}

function refreshSplitSelect() {
  if (!splitTabSelect) return;
  const prev = splitTabId;
  splitTabSelect.innerHTML = '';
  for (const tab of store.tabs) {
    const opt = document.createElement('option');
    opt.value = String(tab.id);
    opt.textContent = (tab.dirty ? '● ' : '') + tab.name;
    splitTabSelect.appendChild(opt);
  }
  if (prev != null && store.tabs.some((t) => t.id === prev)) {
    splitTabSelect.value = String(prev);
    splitTabId = prev;
  } else if (store.tabs.length) {
    splitTabId = store.tabs[0].id;
    splitTabSelect.value = String(splitTabId);
  }
}

function syncSplitEditor(force) {
  if (!splitEnabled || !splitEditor || splitTabId == null) return;
  const tab = store.tabs.find((t) => t.id === splitTabId);
  if (!tab) return;
  const needDoc =
    force ||
    splitDisplayedTabId !== tab.id ||
    splitDisplayedContent !== tab.content ||
    splitDisplayedLanguage !== tab.language;
  if (needDoc) {
    splitEditor.setDocument(tab.content, tab.language, tab.bookmarks || []);
    splitDisplayedTabId = tab.id;
    splitDisplayedContent = tab.content;
    splitDisplayedLanguage = tab.language;
  }
}

splitTabSelect.addEventListener('change', () => {
  const id = parseInt(splitTabSelect.value, 10);
  if (!Number.isNaN(id)) {
    splitTabId = id;
    syncSplitEditor(true);
  }
});

// ---- file operations ----
function newTab() {
  store.newTab();
}

async function newFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    store.newTab(text || '', 'Clipboard');
  } catch {
    store.newTab('', 'Clipboard');
  }
}

// Ensure the TabStore has the latest content from the live editor (active or split).
function syncEditorToStore(tab) {
  let content = null;
  if (tab.id === displayedTabId) content = editor.getContent();
  else if (splitEnabled && tab.id === splitTabId && splitEditor) content = splitEditor.getContent();
  if (content != null && content !== tab.content) {
    store.updateContent(tab.id, content);
    if (tab.id === displayedTabId) displayedContent = content;
  }
}

function diskContentForTab(tab) {
  syncEditorToStore(tab);
  const normalized = convertLineEndings(tab.content, 'LF');
  return contentForDisk(normalized, { eol: tab.eol || 'LF', trim: !!prefs.trimOnSave });
}

let autosaveTimers = new Map();

function scheduleAutosave(tab) {
  if (!tab) return;
  clearTimeout(autosaveTimers.get(tab.id));
  autosaveTimers.set(
    tab.id,
    setTimeout(() => autosaveTab(tab.id), 800)
  );
}

// In-flight autosaves by tab id, so Delete Note can wait for one to finish
// (an untitled tab's first autosave creates its scratch file).
const autosaveInFlight = new Map();

function autosaveTab(id) {
  const p = writeTabToDisk(id).finally(() => {
    if (autosaveInFlight.get(id) === p) autosaveInFlight.delete(id);
  });
  autosaveInFlight.set(id, p);
  return p;
}

async function writeTabToDisk(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (!tab || !tab.dirty) return;
  const content = diskContentForTab(tab);
  const res = await window.api.autosave({
    path: tab.path,
    content,
    eol: tab.eol || 'LF',
    trim: !!prefs.trimOnSave,
  });
  if (res && res.ok && res.path) {
    changedOnDisk.delete(res.path);
    if (tab.path) {
      store.markSaved(tab.id, res.path);
    } else {
      store.assignScratchPath(tab.id, res.path);
      store.markSaved(tab.id, res.path);
    }
  }
  autosaveTimers.delete(id);
}

async function reloadFromDisk() {
  const tab = store.active;
  if (!tab || !tab.path) return;
  await loadPathIntoTab(tab.path);
}

async function loadPathIntoTab(filePath) {
  let res = await window.api.readFile(filePath);
  if (res.tooLarge) {
    res = await window.api.readFileTruncated(filePath);
  }
  if (res.error) {
    window.alert(`Could not reload:\n${res.error}`);
    return;
  }
  changedOnDisk.delete(filePath);
  store.openFile(filePath, res.content, { truncated: !!res.truncated });
}

async function closeTab(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (!tab) return true;
  clearTimeout(autosaveTimers.get(id));
  autosaveTimers.delete(id);
  if (tab.dirty) {
    await autosaveTab(id);
  }
  store.close(id);
  return true;
}

// Delete Note (⇧⌘⌫). Main decides: scratch notes go to the Trash after a
// confirm; any other file just closes like ⌘W.
let deleteInProgress = false;

async function deleteActiveNote() {
  if (deleteInProgress) return; // key repeat or menu + key: one dialog only
  deleteInProgress = true;
  try {
    await deleteActiveNoteOnce();
  } finally {
    deleteInProgress = false;
  }
}

async function deleteActiveNoteOnce() {
  const tab = store.active;
  if (!tab) return;
  const id = tab.id;
  const stopAutosave = () => {
    clearTimeout(autosaveTimers.get(id));
    autosaveTimers.delete(id);
  };
  stopAutosave();
  await autosaveInFlight.get(id); // its path may change from null to a scratch file
  const current = store.tabs.find((t) => t.id === id);
  if (!current) return;
  const res = await window.api.deleteNote({ path: current.path, name: current.name });
  const action = res && res.action;
  if (action === 'close') {
    await closeTab(id);
    return;
  }
  if (action !== 'deleted') {
    if (current.dirty) scheduleAutosave(current); // cancelled or failed: keep it safe
    return;
  }
  stopAutosave();
  store.discard(id);
  saveSessionNow(); // so startup never recreates the deleted file from the session
}

// Quit / close-window flow: no prompts — everything is autosaved.
let quitInProgress = false;
async function handleBeforeQuit(mode = 'quit') {
  if (quitInProgress) return;
  quitInProgress = true;
  try {
    clearTimeout(sessionTimer);
    clearTimeout(watchTimer);

    // Flush any pending autosaves.
    for (const id of autosaveTimers.keys()) {
      clearTimeout(autosaveTimers.get(id));
      await autosaveTab(id);
    }
    autosaveTimers.clear();

    // Snapshot bookmarks from live editors into store before serialize.
    if (store.active) store.setBookmarks(store.active.id, editor.getBookmarks());
    if (splitEnabled && splitTabId != null && splitEditor) {
      store.setBookmarks(splitTabId, splitEditor.getBookmarks());
    }

    await window.api.saveSessionAwait(store.serialize());
    finishQuitOrClose(mode);
  } catch (err) {
    console.error('quit flow error:', err);
    finishQuitOrClose(mode);
  }
}

function finishQuitOrClose(mode) {
  if (mode === 'close-window') window.api.closeWindow();
  else window.api.quit();
}

// ---- session persistence (debounced) ----
let sessionTimer = null;
function scheduleSessionSave() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(saveSessionNow, 500);
}
function saveSessionNow() {
  if (store.active) store.setBookmarks(store.active.id, editor.getBookmarks());
  window.api.saveSession(store.serialize());
}

// ---- theme + zoom + wrap + indent ----
function applyThemeToEditors() {
  editor.setTheme(isDark);
  if (splitEditor) splitEditor.setTheme(isDark);
  document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
}

function applyThemeMode(mode) {
  prefs.themeMode = mode;
  isDark = resolveDark(mode);
  applyThemeToEditors();
  savePrefs(prefs);
}

function toggleTheme() {
  // Cycle light ↔ dark (explicit); leave system mode on settings.
  applyThemeMode(isDark ? 'light' : 'dark');
}

function zoom(delta) {
  prefs.fontSize = Math.min(FONT_MAX, Math.max(FONT_MIN, prefs.fontSize + delta));
  editor.setFontSize(prefs.fontSize);
  if (splitEditor) splitEditor.setFontSize(prefs.fontSize);
  savePrefs(prefs);
}
function zoomReset() {
  prefs.fontSize = 14;
  editor.setFontSize(prefs.fontSize);
  if (splitEditor) splitEditor.setFontSize(prefs.fontSize);
  savePrefs(prefs);
}

function toggleWordWrap() {
  prefs.wordWrap = editor.toggleWordWrap();
  if (splitEditor) splitEditor.setWordWrap(prefs.wordWrap);
  savePrefs(prefs);
}

function setIndentType(type) {
  prefs.indent = { ...prefs.indent, type };
  editor.setIndent(prefs.indent);
  if (splitEditor) splitEditor.setIndent(prefs.indent);
  savePrefs(prefs);
}
function setIndentWidth(width) {
  prefs.indent = { ...prefs.indent, width: Number(width) };
  editor.setIndent(prefs.indent);
  if (splitEditor) splitEditor.setIndent(prefs.indent);
  savePrefs(prefs);
}

// ---- text actions ----
function insertDateTime() {
  editor.insertText(new Date().toLocaleString());
}

function applyCase(fn) {
  const { from, to, text } = editor.getTransformRange();
  editor.replaceRange(from, to, fn(text));
}

function formatActiveJson() {
  const tab = store.active;
  if (!tab) return;
  const res = formatJson(editor.getContent());
  if (!res.ok) {
    window.alert(`Invalid JSON:\n${res.error}`);
    return;
  }
  const savedSel = editor.getSelectionLineCol();
  editor.setDocument(res.text, tab.language === 'plaintext' ? 'json' : tab.language, tab.bookmarks || []);
  if (tab.language === 'plaintext') store.setLanguage(tab.id, 'json');
  editor.setSelectionLineCol(savedSel);
  store.updateContent(tab.id, res.text);
  displayedContent = res.text;
}

function trimActiveWhitespace() {
  const tab = store.active;
  if (!tab) return;
  const original = editor.getContent();
  const trimmed = trimTrailingWhitespace(original);
  if (trimmed !== original) {
    const savedSel = editor.getSelectionLineCol();
    editor.setDocument(trimmed, tab.language, tab.bookmarks || []);
    editor.setSelectionLineCol(savedSel);
    store.updateContent(tab.id, trimmed);
    displayedContent = trimmed;
  }
}

function convertEol(target) {
  const tab = store.active;
  if (!tab) return;
  const original = editor.getContent();
  const converted = convertLineEndings(original, target);
  if (converted !== original) {
    const savedSel = editor.getSelectionLineCol();
    editor.setDocument(converted, tab.language, tab.bookmarks || []);
    editor.setSelectionLineCol(savedSel);
    store.setEol(tab.id, target, converted);
    displayedContent = converted;
  } else {
    store.setEol(tab.id, target, original);
  }
}

function reopenClosedTab() {
  store.reopenClosed();
}

function moveActiveTab(delta) {
  const tab = store.active;
  if (!tab) return;
  const idx = store.tabs.findIndex((t) => t.id === tab.id);
  store.moveTab(tab.id, idx + delta);
}

async function closeOtherTabs(keepId) {
  const ids = store.tabs.filter((t) => t.id !== keepId).map((t) => t.id);
  for (const id of ids) {
    const ok = await closeTab(id);
    if (!ok) break;
  }
}

async function closeTabsToRight(anchorId) {
  const idx = store.tabs.findIndex((t) => t.id === anchorId);
  if (idx === -1) return;
  const ids = store.tabs.slice(idx + 1).map((t) => t.id);
  for (const id of ids) {
    const ok = await closeTab(id);
    if (!ok) break;
  }
}

function copyTabPath(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (tab && tab.path) navigator.clipboard.writeText(tab.path);
}

function copyTabFilename(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (tab) navigator.clipboard.writeText(tab.name);
}

function revealTabInFinder(id) {
  const tab = store.tabs.find((t) => t.id === id);
  if (tab && tab.path) window.api.revealInFinder(tab.path);
}

function revealInFinder() {
  const tab = store.active;
  if (tab && tab.path) window.api.revealInFinder(tab.path);
}

function copyPath() {
  if (store.active) copyTabPath(store.active.id);
}
function copyFilename() {
  if (store.active) copyTabFilename(store.active.id);
}

async function exportPdf() {
  const tab = store.active;
  await window.api.exportPdf({
    defaultName: tab ? tab.name.replace(/\.[^.]+$/, '') : 'document',
  });
}

// ---- language override menu ----
function showLanguageMenu(anchorEl) {
  const tab = store.active;
  if (!tab) return;
  langMenu.innerHTML = '';
  const keys = Object.keys(LANGUAGES);
  for (const key of keys) {
    const el = document.createElement('div');
    el.className = 'ctx-item' + (tab.language === key ? ' active' : '');
    el.textContent = LANGUAGES[key];
    el.addEventListener('click', () => {
      store.setLanguage(tab.id, key);
      editor.setLanguage(key);
      displayedLanguage = key;
      hideLanguageMenu();
    });
    langMenu.appendChild(el);
  }
  const rect = anchorEl.getBoundingClientRect();
  langMenu.style.left = `${Math.min(rect.left, window.innerWidth - 200)}px`;
  langMenu.style.top = `${Math.max(8, rect.top - 200)}px`;
  langMenu.classList.remove('hidden');
}

function hideLanguageMenu() {
  langMenu.classList.add('hidden');
}

statusLang.addEventListener('click', (e) => {
  e.stopPropagation();
  if (langMenu.classList.contains('hidden')) showLanguageMenu(statusLang);
  else hideLanguageMenu();
});

// ---- tab context menu ----
function showTabContextMenu(event, tabId) {
  event.preventDefault();
  const tab = store.tabs.find((t) => t.id === tabId);
  if (!tab) return;

  const items = [
    { label: 'Close', action: () => closeTab(tabId) },
    { label: 'Close Others', action: () => closeOtherTabs(tabId) },
    { label: 'Close to the Right', action: () => closeTabsToRight(tabId) },
    { type: 'sep' },
    { label: 'Copy Path', action: () => copyTabPath(tabId), disabled: !tab.path },
    { label: 'Copy Filename', action: () => copyTabFilename(tabId) },
    { label: 'Reveal in Finder', action: () => revealTabInFinder(tabId), disabled: !tab.path },
    { type: 'sep' },
    {
      label: 'Open in Split',
      action: () => {
        splitTabId = tabId;
        setSplitEnabled(true);
      },
    },
  ];

  tabContextMenu.innerHTML = '';
  for (const item of items) {
    if (item.type === 'sep') {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      tabContextMenu.appendChild(sep);
      continue;
    }
    const el = document.createElement('div');
    el.className = 'ctx-item' + (item.disabled ? ' ctx-disabled' : '');
    el.textContent = item.label;
    if (!item.disabled) {
      el.addEventListener('click', () => {
        hideTabContextMenu();
        item.action();
      });
    }
    tabContextMenu.appendChild(el);
  }

  const x = Math.min(event.clientX, window.innerWidth - 200);
  const y = Math.min(event.clientY, window.innerHeight - 200);
  tabContextMenu.style.left = `${x}px`;
  tabContextMenu.style.top = `${y}px`;
  tabContextMenu.classList.remove('hidden');
}

function hideTabContextMenu() {
  tabContextMenu.classList.add('hidden');
}

window.addEventListener('click', (e) => {
  if (!tabContextMenu.contains(e.target)) hideTabContextMenu();
  if (!langMenu.contains(e.target) && e.target !== statusLang) hideLanguageMenu();
});
window.addEventListener('blur', () => {
  hideTabContextMenu();
  hideLanguageMenu();
});

// ---- settings panel ----
const settingsOverlay = document.getElementById('settings-overlay');
const setTheme = document.getElementById('set-theme');
const setFont = document.getElementById('set-font');
const setFontVal = document.getElementById('set-font-val');
const setIndentTypeEl = document.getElementById('set-indent-type');
const setIndentWidthEl = document.getElementById('set-indent-width');
const setWrap = document.getElementById('set-wrap');
const setTrim = document.getElementById('set-trim');
const setRestore = document.getElementById('set-restore');
const setLaunchLogin = document.getElementById('set-launch-login');
const setShortcut = document.getElementById('set-shortcut');

async function syncSettingsUI() {
  setTheme.value = prefs.themeMode || 'system';
  setFont.value = String(prefs.fontSize);
  setFontVal.textContent = `${prefs.fontSize}px`;
  setIndentTypeEl.value = prefs.indent.type;
  setIndentWidthEl.value = String(prefs.indent.width);
  setWrap.checked = !!prefs.wordWrap;
  setTrim.checked = !!prefs.trimOnSave;
  setRestore.checked = prefs.restoreSession !== false;
  try {
    setLaunchLogin.checked = !!(await window.api.getOpenAtLogin());
  } catch {
    setLaunchLogin.checked = false;
  }
  try {
    renderShortcut((await window.api.getGlobalShortcut()) || '');
  } catch {
    renderShortcut('');
  }
}

// ---- global-shortcut capture --------------------------------------------
// The field is read-only; the user focuses it and presses a key combination.
// We translate the KeyboardEvent into an Electron accelerator and register it.
const MOD_SYMBOLS = { Command: '⌘', Control: '⌃', Alt: '⌥', Option: '⌥', Shift: '⇧' };

function codeToAccelKey(code) {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  const map = {
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
    Space: 'Space', Tab: 'Tab', Enter: 'Return', Backspace: 'Backspace',
    Delete: 'Delete', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
  };
  return map[code] || null;
}

function eventToAccelerator(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Command');
  const key = codeToAccelKey(e.code);
  if (!key || mods.length === 0) return null; // need a real key + at least one modifier
  return [...mods, key].join('+');
}

function acceleratorToDisplay(accel) {
  if (!accel) return '';
  return accel.split('+').map((p) => {
    if (p === 'CommandOrControl' || p === 'CmdOrCtrl') return '⌘';
    if (p === 'Return') return '↩';
    if (p === 'Space') return '␣';
    return MOD_SYMBOLS[p] || p;
  }).join(' ');
}

function modifierPreview(e) {
  const parts = [];
  if (e.ctrlKey) parts.push('⌃');
  if (e.altKey) parts.push('⌥');
  if (e.shiftKey) parts.push('⇧');
  if (e.metaKey) parts.push('⌘');
  return parts.length ? parts.join(' ') + ' …' : 'Press keys…';
}

function renderShortcut(accel) {
  setShortcut.dataset.accel = accel || '';
  setShortcut.value = acceleratorToDisplay(accel);
}

async function openSettings() {
  await syncSettingsUI();
  settingsOverlay.classList.remove('hidden');
}
function closeSettings() {
  settingsOverlay.classList.add('hidden');
  editor.focus();
}

setTheme.addEventListener('change', () => applyThemeMode(setTheme.value));
setFont.addEventListener('input', () => {
  const px = Math.min(FONT_MAX, Math.max(FONT_MIN, parseInt(setFont.value, 10) || 14));
  prefs.fontSize = px;
  editor.setFontSize(px);
  if (splitEditor) splitEditor.setFontSize(px);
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
setRestore.addEventListener('change', () => {
  prefs.restoreSession = setRestore.checked;
  savePrefs(prefs);
});
setLaunchLogin.addEventListener('change', async () => {
  // Source of truth is the OS setting; reflect what it reports back.
  const enabled = await window.api.setOpenAtLogin(setLaunchLogin.checked);
  setLaunchLogin.checked = !!enabled;
});
let capturingShortcut = false;

setShortcut.addEventListener('focus', () => {
  capturingShortcut = true;
  setShortcut.classList.add('capturing');
  setShortcut.value = 'Press keys…';
});

setShortcut.addEventListener('blur', () => {
  capturingShortcut = false;
  setShortcut.classList.remove('capturing');
  renderShortcut(setShortcut.dataset.accel);
});

setShortcut.addEventListener('keydown', async (e) => {
  if (!capturingShortcut) return;
  e.preventDefault();
  e.stopPropagation(); // keep Esc/keys from reaching the global editor handlers
  if (e.key === 'Escape') {
    setShortcut.blur();
    return;
  }
  const accel = eventToAccelerator(e);
  if (!accel) {
    setShortcut.value = modifierPreview(e); // modifier-only so far
    return;
  }
  const res = await window.api.setGlobalShortcut(accel);
  if (res && res.ok) {
    renderShortcut(res.shortcut || accel);
    setShortcut.blur();
  } else {
    setShortcut.value = (res && res.error) || 'Shortcut unavailable';
    setTimeout(() => {
      if (capturingShortcut) setShortcut.value = modifierPreview({});
    }, 1200);
  }
});
document.getElementById('settings-close').addEventListener('click', closeSettings);
settingsOverlay.addEventListener('click', (e) => {
  if (e.target === settingsOverlay) closeSettings();
});

// Follow OS theme when in system mode.
if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (prefs.themeMode === 'system') {
      isDark = systemPrefersDark();
      applyThemeToEditors();
    }
  });
}

// ---- quick open ----
const quickOpenOverlay = document.getElementById('quick-open-overlay');
const quickOpenInput = document.getElementById('quick-open-input');
const quickOpenList = document.getElementById('quick-open-list');
let quickOpenItems = [];
let quickOpenIndex = 0;

function basename(p) {
  return (p || '').split(/[\\/]/).pop();
}

async function openQuickOpen() {
  const recent = (await window.api.getRecentFiles()) || [];
  const openPaths = new Set(store.tabs.map((t) => t.path).filter(Boolean));
  const items = [];

  for (const tab of store.tabs) {
    items.push({
      kind: 'tab',
      id: tab.id,
      name: tab.name,
      path: tab.path || '',
      label: tab.path || tab.name,
    });
  }
  for (const p of recent) {
    if (openPaths.has(p)) continue;
    items.push({
      kind: 'recent',
      id: null,
      name: basename(p),
      path: p,
      label: p,
    });
  }

  quickOpenItems = items;
  quickOpenIndex = 0;
  quickOpenInput.value = '';
  renderQuickOpenList('');
  quickOpenOverlay.classList.remove('hidden');
  quickOpenInput.focus();
}

function closeQuickOpen() {
  quickOpenOverlay.classList.add('hidden');
  editor.focus();
}

function renderQuickOpenList(query) {
  const q = (query || '').trim().toLowerCase();
  const filtered = !q
    ? quickOpenItems
    : quickOpenItems.filter(
        (it) => it.name.toLowerCase().includes(q) || (it.path && it.path.toLowerCase().includes(q))
      );
  quickOpenList.innerHTML = '';
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'qo-empty';
    empty.textContent = 'No matches';
    quickOpenList.appendChild(empty);
    return;
  }
  quickOpenIndex = Math.min(quickOpenIndex, filtered.length - 1);
  filtered.forEach((it, i) => {
    const el = document.createElement('div');
    el.className = 'qo-item' + (i === quickOpenIndex ? ' selected' : '');
    el.innerHTML = `<div class="qo-name">${escapeHtml(it.name)}${it.kind === 'tab' ? '  (open)' : ''}</div>
      <div class="qo-path">${escapeHtml(it.path || 'Untitled')}</div>`;
    el.addEventListener('mousedown', (e) => {
      e.preventDefault();
      activateQuickOpenItem(it);
    });
    quickOpenList.appendChild(el);
  });
  // stash filtered for keyboard
  quickOpenList._filtered = filtered;
}

function activateQuickOpenItem(it) {
  closeQuickOpen();
  if (!it) return;
  if (it.kind === 'tab') {
    store.activate(it.id);
  } else if (it.path) {
    window.api.openPath(it.path);
  }
}

quickOpenInput.addEventListener('input', () => {
  quickOpenIndex = 0;
  renderQuickOpenList(quickOpenInput.value);
});

quickOpenInput.addEventListener('keydown', (e) => {
  const filtered = quickOpenList._filtered || [];
  if (e.key === 'Escape') {
    e.preventDefault();
    closeQuickOpen();
    return;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    quickOpenIndex = Math.min(filtered.length - 1, quickOpenIndex + 1);
    renderQuickOpenList(quickOpenInput.value);
    return;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    quickOpenIndex = Math.max(0, quickOpenIndex - 1);
    renderQuickOpenList(quickOpenInput.value);
    return;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    activateQuickOpenItem(filtered[quickOpenIndex]);
  }
});

quickOpenOverlay.addEventListener('click', (e) => {
  if (e.target === quickOpenOverlay) closeQuickOpen();
});

// Capture phase so this runs before the editor turns the key into a text edit.
document.addEventListener(
  'keydown',
  (e) => {
    if (!isDeleteNoteShortcut(e)) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return; // plain text field
    e.preventDefault();
    e.stopPropagation();
    if (!lockScreen.classList.contains('hidden')) return;
    deleteActiveNote();
  },
  true
);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!settingsOverlay.classList.contains('hidden')) closeSettings();
    if (!quickOpenOverlay.classList.contains('hidden')) closeQuickOpen();
    hideLanguageMenu();
    hideTabContextMenu();
  }
});

// ---- menu wiring ----
window.api.onMenu((action, payload) => {
  switch (action) {
    case 'new':
      newTab();
      break;
    case 'new-from-clipboard':
      newFromClipboard();
      break;
    case 'reload-from-disk':
      reloadFromDisk();
      break;
    case 'close-tab':
      if (store.active) closeTab(store.active.id);
      break;
    case 'delete-note':
      deleteActiveNote();
      break;
    case 'find':
      editor.openFind();
      break;
    case 'replace':
      editor.openFind();
      break;
    case 'find-next':
      editor.findNext();
      break;
    case 'find-prev':
      editor.findPrevious();
      break;
    case 'goto-line':
      editor.gotoLine();
      break;
    case 'toggle-bookmark':
      editor.toggleBookmark();
      break;
    case 'next-bookmark':
      editor.nextBookmark();
      break;
    case 'prev-bookmark':
      editor.prevBookmark();
      break;
    case 'toggle-comment':
      editor.toggleComment();
      break;
    case 'format-bold':
      applyFormat('bold');
      break;
    case 'format-italic':
      applyFormat('italic');
      break;
    case 'list-bullet':
      applyFormat('bullet');
      break;
    case 'list-number':
      applyFormat('number');
      break;
    case 'toggle-checkbox':
      if (formattable(store.active)) editor.toggleCheckboxLines();
      break;
    case 'toggle-zen':
      toggleZenMode();
      break;
    case 'toggle-auto-hide-tabbar':
      toggleAutoHideTabBar();
      break;
    case 'case-upper':
      applyCase(toUpperCase);
      break;
    case 'case-lower':
      applyCase(toLowerCase);
      break;
    case 'case-title':
      applyCase(toTitleCase);
      break;
    case 'case-invert':
      applyCase(invertCase);
      break;
    case 'format-json':
      formatActiveJson();
      break;
    case 'dup-line':
      editor.duplicateLine();
      break;
    case 'move-line-up':
      editor.moveLine('up');
      break;
    case 'move-line-down':
      editor.moveLine('down');
      break;
    case 'insert-datetime':
      insertDateTime();
      break;
    case 'trim-whitespace':
      trimActiveWhitespace();
      break;
    case 'eol-lf':
      convertEol('LF');
      break;
    case 'eol-crlf':
      convertEol('CRLF');
      break;
    case 'reopen-tab':
      reopenClosedTab();
      break;
    case 'reveal-in-finder':
      revealInFinder();
      break;
    case 'copy-path':
      copyPath();
      break;
    case 'copy-filename':
      copyFilename();
      break;
    case 'print':
      window.api.print();
      break;
    case 'export-pdf':
      exportPdf();
      break;
    case 'toggle-theme':
      toggleTheme();
      break;
    case 'toggle-word-wrap':
      toggleWordWrap();
      break;
    case 'toggle-preview':
      togglePreview();
      break;
    case 'toggle-split':
      toggleSplit();
      break;
    case 'indent-type':
      setIndentType(payload || 'spaces');
      break;
    case 'indent-width':
      setIndentWidth(payload || 2);
      break;
    case 'zoom-in':
      zoom(1);
      break;
    case 'zoom-out':
      zoom(-1);
      break;
    case 'zoom-reset':
      zoomReset();
      break;
    case 'next-tab':
      store.activateRelative(1);
      break;
    case 'prev-tab':
      store.activateRelative(-1);
      break;
    case 'move-tab-left':
      moveActiveTab(-1);
      break;
    case 'move-tab-right':
      moveActiveTab(1);
      break;
    case 'open-settings':
      openSettings();
      break;
    case 'quick-open':
      openQuickOpen();
      break;
    case 'before-quit':
      handleBeforeQuit(payload && payload.mode ? payload.mode : 'quit');
      break;
    default:
      break;
  }
});

window.api.onFileOpened(({ path: filePath, content, truncated }) => {
  store.openFile(filePath, content, { truncated: !!truncated });
});

window.api.onFileChanged(async (filePath) => {
  const tab = store.tabs.find((t) => t.path === filePath);
  if (!tab) return;
  if (tab.dirty) {
    // Local edits are the source of truth until the user reloads explicitly.
    changedOnDisk.add(filePath);
    store._render();
    return;
  }
  // Clean tab — auto-reload.
  const res = await window.api.readFile(filePath);
  if (res.tooLarge) {
    const trunc = await window.api.readFileTruncated(filePath);
    if (!trunc.error) {
      changedOnDisk.delete(filePath);
      store.openFile(filePath, trunc.content, { truncated: true });
    }
    return;
  }
  if (!res.error) {
    changedOnDisk.delete(filePath);
    store.openFile(filePath, res.content, { truncated: false });
  }
});

window.api.onNativeThemeUpdated?.((info) => {
  if (prefs.themeMode === 'system') {
    isDark = !!info.shouldUseDarkColors;
    applyThemeToEditors();
  }
});

let started = false;
window.api.onRestoreSession((session) => {
  if (started) return;
  started = true;
  if (prefs.restoreSession === false) {
    newTab();
    editor.focus();
    return;
  }
  const restored = store.restore(session);
  if (!restored) {
    newTab();
  } else {
    // Flush any tabs that were dirty when the session was last saved.
    for (const tab of store.dirtyTabs()) {
      scheduleAutosave(tab);
    }
  }
  editor.focus();
});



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

// ---- lock screen ----
const lockScreen = document.getElementById('lock-screen');
const lockUnlock = document.getElementById('lock-unlock');
const lockMessage = document.getElementById('lock-message');
let fallbackArmed = false;

lockUnlock.addEventListener('click', async () => {
  lockUnlock.disabled = true;
  try {
    await window.api.requestUnlock();
  } finally {
    lockUnlock.disabled = false;
  }
});

window.api.onLockState(({ locked, message }) => {
  lockScreen.classList.toggle('hidden', !locked);
  lockMessage.textContent = message || '';
  if (locked) {
    // Move keyboard focus off the editor so typing can't edit a hidden note.
    lockUnlock.focus();
    return;
  }
  editor.focus();
  // Main sends the saved session right after the first unlock; if none
  // arrives, start with a blank tab.
  if (!fallbackArmed) {
    fallbackArmed = true;
    setTimeout(() => {
      if (!started) {
        started = true;
        newTab();
        editor.focus();
      }
    }, 600);
  }
});
