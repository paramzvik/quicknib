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
    this.tabs = [];      // { id, path|null, name, content, language, dirty }
    this.activeId = null;
    this.onRender = onRender; // called whenever tab list/active changes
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

  // Remove a tab; pick a sensible neighbor as the new active tab.
  close(id) {
    const idx = this.tabs.findIndex((t) => t.id === id);
    if (idx === -1) return;
    this.tabs.splice(idx, 1);
    if (this.activeId === id) {
      const next = this.tabs[idx] || this.tabs[idx - 1] || null;
      this.activeId = next ? next.id : null;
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
