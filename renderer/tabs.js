'use strict';

// Tab state manager. Owns the list of open documents and which is active.
// UI-agnostic: renders through a callback so the DOM code lives in app.js.

const { languageForPath } = require('./languages.js');

let nextId = 1;

// Detect line-ending style from content. CRLF if any \r\n present, else LF.
function detectEol(content) {
  return /\r\n/.test(content || '') ? 'CRLF' : 'LF';
}

class TabStore {
  constructor(onRender) {
    this.tabs = [];      // { id, path|null, name, content, language, dirty, eol }
    this.activeId = null;
    this.onRender = onRender; // called whenever tab list/active changes
    this.closedStack = []; // recently closed tabs, for reopen (most-recent last)
  }

  get active() {
    return this.tabs.find((t) => t.id === this.activeId) || null;
  }

  _render() {
    if (this.onRender) this.onRender(this.tabs, this.activeId);
  }

  // Create a blank untitled tab.
  newTab() {
    const tab = {
      id: nextId++,
      path: null,
      name: 'Untitled',
      content: '',
      language: 'plaintext',
      dirty: false,
      eol: 'LF',
    };
    this.tabs.push(tab);
    this.activeId = tab.id;
    this._render();
    return tab;
  }

  // Open a file. If already open, focus it instead of duplicating.
  openFile(filePath, content) {
    const existing = this.tabs.find((t) => t.path === filePath);
    if (existing) {
      existing.content = content; // refresh from disk
      existing.dirty = false;
      this.activeId = existing.id;
      this._render();
      return existing;
    }
    const tab = {
      id: nextId++,
      path: filePath,
      name: basename(filePath),
      content,
      language: languageForPath(filePath),
      dirty: false,
      eol: detectEol(content),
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

  // Rotate the active tab by delta (+1 next, -1 previous), wrapping around.
  activateRelative(delta) {
    if (this.tabs.length === 0) return;
    const cur = this.tabs.findIndex((t) => t.id === this.activeId);
    const from = cur === -1 ? 0 : cur;
    const next = (from + delta + this.tabs.length) % this.tabs.length;
    this.activeId = this.tabs[next].id;
    this._render();
  }

  // Move a tab to a new index (drag-to-reorder). Clamps toIndex into range.
  moveTab(id, toIndex) {
    const from = this.tabs.findIndex((t) => t.id === id);
    if (from === -1) return;
    let to = Math.max(0, Math.min(toIndex, this.tabs.length - 1));
    if (from === to) return;
    const [moved] = this.tabs.splice(from, 1);
    this.tabs.splice(to, 0, moved);
    this._render();
  }

  // Remove a tab; pick a sensible neighbor as the new active tab.
  close(id) {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    const [removed] = this.tabs.splice(idx, 1);
    // Remember it for reopen, unless it was a truly empty untitled tab (nothing to restore).
    if (removed && (removed.path || removed.content)) {
      this.closedStack.push({ ...removed, index: idx });
      if (this.closedStack.length > 20) this.closedStack.shift();
    }
    if (this.activeId === id) {
      const next = this.tabs[idx] || this.tabs[idx - 1] || null;
      this.activeId = next ? next.id : null;
    }
    this._render();
  }

  // Reopen the most recently closed tab. Returns the reopened tab, or null if none.
  reopenClosed() {
    const last = this.closedStack.pop();
    if (!last) return null;
    const tab = {
      id: nextId++,
      path: last.path,
      name: last.name,
      content: last.content,
      language: last.language,
      dirty: last.dirty,
      eol: last.eol,
    };
    // Reinsert at its original position when still valid, else append.
    const at = typeof last.index === 'number' && last.index <= this.tabs.length ? last.index : this.tabs.length;
    this.tabs.splice(at, 0, tab);
    this.activeId = tab.id;
    this._render();
    return tab;
  }

  // Change the active tab's line-ending style. Content is transformed by the caller.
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

  updateContent(id, content) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.content !== content) {
      tab.content = content;
      tab.dirty = true;
      this._render();
    }
  }

  // After a successful save: record path, clear dirty, refresh name + language.
  markSaved(id, filePath) {
    const tab = this.tabs.find((t) => t.id === id);
    if (!tab) return;
    tab.path = filePath;
    tab.name = basename(filePath);
    tab.language = languageForPath(filePath);
    tab.eol = detectEol(tab.content);
    tab.dirty = false;
    this._render();
  }

  dirtyTabs() {
    return this.tabs.filter((t) => t.dirty);
  }

  // Serialize open tabs to plain data for session persistence.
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
      })),
    };
  }

  // Rebuild tabs from a serialized session. Returns true if any tab was restored.
  restore(session) {
    if (!session || !Array.isArray(session.tabs) || session.tabs.length === 0) return false;
    this.tabs = session.tabs.map((t) => ({
      id: nextId++,
      path: t.path || null,
      name: t.name || (t.path ? basename(t.path) : 'Untitled'),
      content: t.content || '',
      language: t.language || 'plaintext',
      eol: t.eol || detectEol(t.content || ''),
      dirty: !!t.dirty,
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
  return p.split(/[\\/]/).pop();
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { TabStore, basename, detectEol };
}
