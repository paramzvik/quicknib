'use strict';

// Tab state manager. Owns the list of open documents and which is active.
// UI-agnostic: renders through a callback so the DOM code lives in app.js.

const { languageForPath } = require('./languages.js');

// Detect line-ending style from content. CRLF if any \r\n present, else LF.
function detectEol(content) {
  return /\r\n/.test(content || '') ? 'CRLF' : 'LF';
}

class TabStore {
  constructor(onRender) {
    this.tabs = []; // { id, path|null, name, content, language, dirty, eol, langOverride, bookmarks, truncated }
    this.activeId = null;
    this.onRender = onRender;
    this.closedStack = [];
    this.nextId = 1;
  }

  get active() {
    return this.tabs.find((t) => t.id === this.activeId) || null;
  }

  _render() {
    if (this.onRender) this.onRender(this.tabs, this.activeId);
  }

  newTab(content = '', name = 'Untitled') {
    const tab = {
      id: this.nextId++,
      path: null,
      name,
      content: content || '',
      language: 'plaintext',
      dirty: !!(content && content.length),
      eol: detectEol(content),
      langOverride: false,
      bookmarks: [],
      truncated: false,
    };
    this.tabs.push(tab);
    this.activeId = tab.id;
    this._render();
    return tab;
  }

  // Open a file. If already open, focus it instead of duplicating.
  // opts: { truncated?: boolean }
  openFile(filePath, content, opts = {}) {
    const existing = this.tabs.find((t) => t.path === filePath);
    if (existing) {
      existing.content = content;
      existing.eol = detectEol(content);
      existing.dirty = false;
      existing.truncated = !!opts.truncated;
      if (!existing.langOverride) {
        existing.language = languageForPath(filePath);
      }
      this.activeId = existing.id;
      this._render();
      return existing;
    }
    const tab = {
      id: this.nextId++,
      path: filePath,
      name: basename(filePath),
      content,
      language: languageForPath(filePath),
      dirty: false,
      eol: detectEol(content),
      langOverride: false,
      bookmarks: [],
      truncated: !!opts.truncated,
    };
    this.tabs.push(tab);
    this.activeId = tab.id;
    this._render();
    return tab;
  }

  activate(id) {
    if (this.tabs.some((t) => t.id === id)) {
      this.activeId = id;
      this._render();
    }
  }

  activateRelative(delta) {
    if (this.tabs.length === 0) return;
    const cur = this.tabs.findIndex((t) => t.id === this.activeId);
    const from = cur === -1 ? 0 : cur;
    const next = (from + delta + this.tabs.length) % this.tabs.length;
    this.activeId = this.tabs[next].id;
    this._render();
  }

  moveTab(id, toIndex) {
    const from = this.tabs.findIndex((t) => t.id === id);
    if (from === -1) return;
    let to = Math.max(0, Math.min(toIndex, this.tabs.length - 1));
    if (from === to) return;
    const [moved] = this.tabs.splice(from, 1);
    this.tabs.splice(to, 0, moved);
    this._render();
  }

  // Delete Note: close without remembering, and drop any earlier closed copies of
  // the same file so Reopen Closed Tab cannot bring a deleted note back.
  discard(id) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.path) this.closedStack = this.closedStack.filter((c) => c.path !== tab.path);
    this.close(id, { remember: false });
  }

  close(id, { remember = true } = {}) {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const [removed] = this.tabs.splice(idx, 1);
    if (remember && removed && (removed.path || removed.content)) {
      this.closedStack.push({ ...removed, index: idx, bookmarks: [...(removed.bookmarks || [])] });
      if (this.closedStack.length > 20) this.closedStack.shift();
    }
    if (this.activeId === id) {
      const next = this.tabs[idx] || this.tabs[idx - 1] || null;
      this.activeId = next ? next.id : null;
    }
    this._render();
  }

  reopenClosed() {
    const last = this.closedStack.pop();
    if (!last) return null;
    const tab = {
      id: this.nextId++,
      path: last.path,
      name: last.name,
      content: last.content,
      language: last.language,
      dirty: last.dirty,
      eol: last.eol,
      langOverride: !!last.langOverride,
      bookmarks: Array.isArray(last.bookmarks) ? [...last.bookmarks] : [],
      truncated: !!last.truncated,
    };
    const at = typeof last.index === 'number' && last.index <= this.tabs.length ? last.index : this.tabs.length;
    this.tabs.splice(at, 0, tab);
    this.activeId = tab.id;
    this._render();
    return tab;
  }

  setEol(id, eol, newContent) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.eol = eol;
    if (typeof newContent === 'string') {
      tab.content = newContent;
      tab.dirty = true;
    }
    this._render();
  }

  // Manual language override (status bar / menu). langOverride prevents path remap on reload.
  setLanguage(id, language) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.language = language || 'plaintext';
    tab.langOverride = true;
    this._render();
  }

  setBookmarks(id, lines) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.bookmarks = Array.isArray(lines) ? [...new Set(lines.filter((n) => n >= 1))].sort((a, b) => a - b) : [];
    // Bookmarks are view state — do not mark dirty or re-render the whole tab bar every keystroke.
  }

  updateContent(id, content) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.content !== content) {
      tab.content = content;
      tab.dirty = true;
      this._render();
    }
  }

  // Discard dirty flag without writing (bulk quit Don't Save, reload discard).
  discardDirty(id) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.dirty = false;
  }

  markSaved(id, filePath) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.path = filePath;
    tab.name = basename(filePath);
    if (!tab.langOverride) {
      tab.language = languageForPath(filePath);
    }
    // Keep tab.eol as the user's preferred write style. In-memory content is
    // typically LF (CodeMirror); EOL conversion happens only on disk write.
    tab.dirty = false;
    tab.truncated = false;
    this._render();
  }

  assignScratchPath(id, scratchPath) {
    this._setPath(id, scratchPath);
  }

  // Tab rename: the file moved on disk. Closed copies of the old path follow
  // it, so Reopen Closed Tab opens the renamed file instead of a missing one.
  renamePath(id, newPath) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    const oldPath = tab.path;
    if (oldPath) {
      for (const c of this.closedStack) {
        if (c.path === oldPath) {
          c.path = newPath;
          c.name = basename(newPath);
        }
      }
    }
    this._setPath(id, newPath);
  }

  _setPath(id, filePath) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.path = filePath;
    tab.name = basename(filePath);
    if (!tab.langOverride) {
      tab.language = languageForPath(filePath);
    }
    this._render();
  }

  dirtyTabs() {
    return this.tabs.filter((t) => t.dirty);
  }

  serialize() {
    return {
      activeIndex: this.tabs.findIndex((t) => t.id === this.activeId),
      tabs: this.tabs.map((t) => ({
        path: t.path,
        name: t.name,
        content: t.content,
        language: t.language,
        eol: t.eol,
        dirty: t.dirty,
        langOverride: !!t.langOverride,
        bookmarks: Array.isArray(t.bookmarks) ? t.bookmarks : [],
        truncated: !!t.truncated,
      })),
    };
  }

  restore(session) {
    if (!session || !Array.isArray(session.tabs) || session.tabs.length === 0) return false;
    this.tabs = session.tabs.map((t) => ({
      id: this.nextId++,
      path: t.path || null,
      name: t.name || (t.path ? basename(t.path) : 'Untitled'),
      content: t.content || '',
      language: t.language || 'plaintext',
      eol: t.eol || detectEol(t.content || ''),
      dirty: !!t.dirty,
      langOverride: !!t.langOverride,
      bookmarks: Array.isArray(t.bookmarks) ? t.bookmarks.filter((n) => n >= 1) : [],
      truncated: !!t.truncated,
    }));
    const idx =
      typeof session.activeIndex === 'number' && session.activeIndex >= 0 && session.activeIndex < this.tabs.length
        ? session.activeIndex
        : 0;
    this.activeId = this.tabs[idx].id;
    this._render();
    return true;
  }
}

function basename(p) {
  return (p || '').split(/[\\/]/).pop();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { TabStore, basename, detectEol };
}
