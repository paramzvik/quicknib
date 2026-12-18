'use strict';

// CodeMirror 6 editor wrapper. One EditorView, reconfigured per active tab via
// compartments (language, theme, font size). Keeps all CM wiring in one place.

const {
  EditorState,
  Compartment,
  StateField,
  StateEffect,
  RangeSet,
} = require('@codemirror/state');
const { pickImageItem } = require('./clipboard.js');
const {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
  crosshairCursor,
  gutter,
  GutterMarker,
} = require('@codemirror/view');
const {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  toggleComment,
  copyLineDown,
  copyLineUp,
  moveLineDown,
  moveLineUp,
} = require('@codemirror/commands');
const {
  syntaxHighlighting,
  defaultHighlightStyle,
  indentOnInput,
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentUnit,
  StreamLanguage,
} = require('@codemirror/language');
const {
  searchKeymap,
  highlightSelectionMatches,
  openSearchPanel,
  search,
  gotoLine,
  findNext,
  findPrevious,
} = require('@codemirror/search');
const { closeBrackets, closeBracketsKeymap } = require('@codemirror/autocomplete');
const { oneDark } = require('@codemirror/theme-one-dark');
const {
  toggleWrap,
  toggleListPrefix,
  listContinuation,
  toggleCheckbox,
  toggleNthCheckbox,
} = require('./textops.js');

// Enter handler: continue a markdown list item, or clear an empty one. Returns
// false (falls through to the default newline) when the cursor isn't at the end
// of a list line.
function continueListOnEnter(view) {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;
  const line = view.state.doc.lineAt(sel.head);
  if (sel.head !== line.to) return false;
  const cont = listContinuation(line.text);
  if (!cont) return false;
  if (cont.clear !== undefined) {
    view.dispatch({
      changes: { from: line.from, to: line.to, insert: '' },
      selection: { anchor: line.from },
      scrollIntoView: true,
      userEvent: 'input',
    });
    return true;
  }
  view.dispatch({
    changes: { from: sel.head, insert: cont.insert },
    selection: { anchor: sel.head + cont.insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  });
  return true;
}

// Language package loaders, keyed to match languages.js keys.
// Dynamic import() puts each grammar in its own chunk, so only the languages you
// actually open are ever fetched, parsed, or held in memory.
const langLoaders = {
  javascript: () => import('@codemirror/lang-javascript').then((m) => m.javascript()),
  typescript: () =>
    import('@codemirror/lang-javascript').then((m) => m.javascript({ typescript: true })),
  jsx: () => import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true })),
  tsx: () =>
    import('@codemirror/lang-javascript').then((m) => m.javascript({ jsx: true, typescript: true })),
  python: () => import('@codemirror/lang-python').then((m) => m.python()),
  json: () => import('@codemirror/lang-json').then((m) => m.json()),
  html: () => import('@codemirror/lang-html').then((m) => m.html()),
  css: () => import('@codemirror/lang-css').then((m) => m.css()),
  markdown: () => import('@codemirror/lang-markdown').then((m) => m.markdown()),
  xml: () => import('@codemirror/lang-xml').then((m) => m.xml()),
  yaml: () => import('@codemirror/lang-yaml').then((m) => m.yaml()),
  sql: () => import('@codemirror/lang-sql').then((m) => m.sql()),
  java: () => import('@codemirror/lang-java').then((m) => m.java()),
  cpp: () => import('@codemirror/lang-cpp').then((m) => m.cpp()),
  rust: () => import('@codemirror/lang-rust').then((m) => m.rust()),
  php: () => import('@codemirror/lang-php').then((m) => m.php()),
  go: () => import('@codemirror/legacy-modes/mode/go').then((m) => StreamLanguage.define(m.go)),
  shell: () =>
    import('@codemirror/legacy-modes/mode/shell').then((m) => StreamLanguage.define(m.shell)),
};

// Resolved grammars, so reopening a language costs nothing after the first load.
const langCache = new Map();

// Resolves to a CodeMirror extension, or null for plaintext/unknown keys.
async function languageExtension(langKey) {
  if (!langLoaders[langKey]) return null;
  if (langCache.has(langKey)) return langCache.get(langKey);
  try {
    const ext = await langLoaders[langKey]();
    langCache.set(langKey, ext);
    return ext;
  } catch (e) {
    console.error('language load failed:', langKey, e);
    return null;
  }
}

const languageConf = new Compartment();
const themeConf = new Compartment();
const fontConf = new Compartment();
const wrapConf = new Compartment();
const indentConf = new Compartment();

// ---- bookmarks (line numbers, 1-based) ----
const setBookmarksEffect = StateEffect.define();
const toggleBookmarkEffect = StateEffect.define();

class BookmarkMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement('div');
    el.className = 'cm-bookmark';
    el.title = 'Bookmark';
    el.textContent = '●';
    return el;
  }
}
const bookmarkMarker = new BookmarkMarker();

const bookmarksField = StateField.define({
  create() {
    return new Set();
  },
  update(value, tr) {
    let next = value;
    for (const e of tr.effects) {
      if (e.is(setBookmarksEffect)) {
        next = new Set(e.value || []);
      } else if (e.is(toggleBookmarkEffect)) {
        next = new Set(value);
        const line = e.value;
        if (next.has(line)) next.delete(line);
        else next.add(line);
      }
    }
    // Map bookmarks through document changes (line inserts/deletes).
    if (tr.docChanged && next.size) {
      const mapped = new Set();
      const doc = tr.state.doc;
      for (const lineNo of next) {
        try {
          // Approximate: map the start of that line through changes.
          const oldDoc = tr.startState.doc;
          const clamped = Math.min(Math.max(1, lineNo), oldDoc.lines);
          const oldPos = oldDoc.line(clamped).from;
          const newPos = tr.changes.mapPos(oldPos, 1);
          const newLine = doc.lineAt(Math.min(newPos, doc.length)).number;
          mapped.add(newLine);
        } catch {
          /* drop invalid */
        }
      }
      next = mapped;
    }
    return next;
  },
});

const bookmarkGutter = gutter({
  class: 'cm-bookmark-gutter',
  markers: (view) => {
    const set = view.state.field(bookmarksField);
    const builder = [];
    for (const lineNo of set) {
      if (lineNo < 1 || lineNo > view.state.doc.lines) continue;
      const line = view.state.doc.line(lineNo);
      builder.push(bookmarkMarker.range(line.from));
    }
    return RangeSet.of(builder, true);
  },
});

function indentExtension({ type, width }) {
  const unit = type === 'spaces' ? ' '.repeat(width) : '\t';
  return indentUnit.of(unit);
}

function fontTheme(px) {
  return EditorView.theme({
    '&': { fontSize: `${px}px` },
    '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace' },
    '.cm-gutters': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace' },
    '.cm-bookmark-gutter': { width: '12px', minWidth: '12px' },
    '.cm-bookmark': {
      color: '#f5a623',
      fontSize: '9px',
      lineHeight: '1',
      textAlign: 'center',
      marginTop: '2px',
    },
  });
}

function baseExtensions(onChange, onCursor, onBookmarksChange, onImagePaste) {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    foldGutter(),
    bookmarksField,
    bookmarkGutter,
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    search({ top: true }),
    keymap.of([
      { key: 'Enter', run: continueListOnEnter },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      ...foldKeymap,
      indentWithTab,
      { key: 'Mod-/', run: toggleComment },
      { key: 'Shift-Alt-ArrowDown', run: copyLineDown },
      { key: 'Shift-Alt-ArrowUp', run: copyLineUp },
      { key: 'Alt-ArrowDown', run: moveLineDown },
      { key: 'Alt-ArrowUp', run: moveLineUp },
      { key: 'F2', run: (view) => {
        const line = view.state.doc.lineAt(view.state.selection.main.head).number;
        view.dispatch({ effects: toggleBookmarkEffect.of(line) });
        return true;
      } },
      { key: 'Shift-F2', run: (view) => jumpBookmark(view, -1) },
      { key: 'Mod-F2', run: (view) => jumpBookmark(view, 1) },
    ]),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && onChange) onChange(update.state.doc.toString());
      if ((update.selectionSet || update.docChanged) && onCursor) {
        const head = update.state.selection.main.head;
        const line = update.state.doc.lineAt(head);
        onCursor({
          line: line.number,
          col: head - line.from + 1,
          chars: update.state.doc.length,
        });
      }
      if (onBookmarksChange && update.transactions.some((tr) => tr.effects.some((e) => e.is(toggleBookmarkEffect) || e.is(setBookmarksEffect)))) {
        onBookmarksChange([...update.state.field(bookmarksField)].sort((a, b) => a - b));
      } else if (onBookmarksChange && update.docChanged) {
        onBookmarksChange([...update.state.field(bookmarksField)].sort((a, b) => a - b));
      }
    }),
    EditorView.domEventHandlers({
      paste(event) {
        if (!onImagePaste) return false;
        const item = pickImageItem(event.clipboardData && event.clipboardData.items);
        if (!item) return false;
        event.preventDefault();
        const file = item.getAsFile();
        if (file) onImagePaste(file);
        return true;
      },
    }),
  ];
}

function jumpBookmark(view, dir) {
  const marks = [...view.state.field(bookmarksField)].sort((a, b) => a - b);
  if (marks.length === 0) return false;
  const cur = view.state.doc.lineAt(view.state.selection.main.head).number;
  let target;
  if (dir > 0) {
    target = marks.find((l) => l > cur) ?? marks[0];
  } else {
    const before = marks.filter((l) => l < cur);
    target = before.length ? before[before.length - 1] : marks[marks.length - 1];
  }
  const line = view.state.doc.line(Math.min(target, view.state.doc.lines));
  view.dispatch({
    selection: { anchor: line.from },
    scrollIntoView: true,
  });
  return true;
}

class Editor {
  constructor(parent, { onChange, onCursor, onBookmarksChange, onImagePaste, dark, fontSize, wordWrap, indent }) {
    this.onChange = onChange;
    this.onCursor = onCursor;
    this.onBookmarksChange = onBookmarksChange;
    this.dark = dark;
    this.fontSize = fontSize;
    this.wordWrap = !!wordWrap;
    this.indent = indent || { type: 'spaces', width: 2 };
    this.langToken = 0;
    this.destroyed = false;

    const state = EditorState.create({
      doc: '',
      extensions: [
        ...baseExtensions(onChange, onCursor, onBookmarksChange, onImagePaste),
        languageConf.of([]),
        themeConf.of(dark ? oneDark : []),
        fontConf.of(fontTheme(fontSize)),
        wrapConf.of(this.wordWrap ? EditorView.lineWrapping : []),
        indentConf.of(indentExtension(this.indent)),
      ],
    });
    this.view = new EditorView({ state, parent });
  }

  // Swap the grammar in the languageConf compartment. Grammars load on demand, so
  // an uncached one clears highlighting first and applies when its chunk arrives.
  // langToken discards a resolve that a newer switch has already superseded.
  applyLanguage(langKey) {
    const token = ++this.langToken;
    if (!langLoaders[langKey] || langCache.has(langKey)) {
      const ext = langCache.get(langKey) || [];
      this.view.dispatch({ effects: languageConf.reconfigure(ext) });
      return;
    }
    this.view.dispatch({ effects: languageConf.reconfigure([]) });
    languageExtension(langKey).then((ext) => {
      if (this.destroyed || token !== this.langToken) return;
      this.view.dispatch({ effects: languageConf.reconfigure(ext || []) });
    });
  }

  setDocument(content, langKey, bookmarks = []) {
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: content },
      effects: [setBookmarksEffect.of(bookmarks || [])],
      selection: { anchor: 0 },
      scrollIntoView: true,
    });
    this.applyLanguage(langKey);
  }

  setLanguage(langKey) {
    this.applyLanguage(langKey);
  }

  getContent() {
    return this.view.state.doc.toString();
  }

  getSelection() {
    const main = this.view.state.selection.main;
    return { anchor: main.anchor, head: main.head };
  }

  setSelection(sel) {
    if (!sel) return;
    const len = this.view.state.doc.length;
    this.view.dispatch({
      selection: {
        anchor: Math.max(0, Math.min(sel.anchor, len)),
        head: Math.max(0, Math.min(sel.head, len)),
      },
    });
  }

  getSelectionLineCol() {
    const { anchor, head } = this.view.state.selection.main;
    const anchorLine = this.view.state.doc.lineAt(anchor);
    const headLine = this.view.state.doc.lineAt(head);
    return {
      anchor: { line: anchorLine.number, col: anchor - anchorLine.from + 1 },
      head: { line: headLine.number, col: head - headLine.from + 1 },
    };
  }

  setSelectionLineCol(sel) {
    if (!sel) return;
    const doc = this.view.state.doc;
    const clampLine = (n) => Math.max(1, Math.min(n, doc.lines));
    const anchorLine = doc.line(clampLine(sel.anchor.line));
    const headLine = doc.line(clampLine(sel.head.line));
    const anchor = Math.min(anchorLine.from + sel.anchor.col - 1, anchorLine.to);
    const head = Math.min(headLine.from + sel.head.col - 1, headLine.to);
    this.view.dispatch({ selection: { anchor, head } });
  }

  // Selected text, or whole document if selection is empty (for case tools).
  getTransformRange() {
    const main = this.view.state.selection.main;
    if (main.from !== main.to) {
      return { from: main.from, to: main.to, text: this.view.state.doc.sliceString(main.from, main.to) };
    }
    return { from: 0, to: this.view.state.doc.length, text: this.view.state.doc.toString() };
  }

  replaceRange(from, to, text) {
    this.view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from, head: from + text.length },
    });
    this.view.focus();
  }

  // Apply a pure textops toggle result (bold/italic/list) to the current selection.
  // ponytail: reads the whole doc per invocation (fine — user-triggered, not per-keystroke).
  _applyToggle(transform) {
    const { from, to } = this.view.state.selection.main;
    const r = transform(this.view.state.doc.toString(), from, to);
    this.view.dispatch({
      changes: { from: r.from, to: r.to, insert: r.insert },
      selection: { anchor: r.selFrom, head: r.selTo },
      scrollIntoView: true,
    });
    this.view.focus();
  }

  applyWrap(marker) {
    this._applyToggle((doc, from, to) => toggleWrap(doc, from, to, marker));
  }

  applyList(kind) {
    this._applyToggle((doc, from, to) => toggleListPrefix(doc, from, to, kind));
  }

  // Toggle a task checkbox on each line touched by the selection.
  toggleCheckboxLines() {
    const { state } = this.view;
    const sel = state.selection.main;
    const first = state.doc.lineAt(sel.from).number;
    const last = state.doc.lineAt(sel.to > sel.from ? sel.to - 1 : sel.to).number;
    const changes = [];
    for (let n = first; n <= last; n++) {
      const line = state.doc.line(n);
      const next = toggleCheckbox(line.text);
      if (next !== line.text) changes.push({ from: line.from, to: line.to, insert: next });
    }
    if (changes.length) this.view.dispatch({ changes, scrollIntoView: true, userEvent: 'input' });
    this.view.focus();
  }

  // Toggle the Nth checkbox in the document (used when a preview checkbox is clicked).
  toggleCheckboxN(n) {
    const r = toggleNthCheckbox(this.view.state.doc.toString(), n);
    if (!r) return;
    this.view.dispatch({
      changes: { from: r.from, to: r.to, insert: r.insert },
      userEvent: 'input',
    });
  }

  getScroll() {
    return { left: this.view.scrollDOM.scrollLeft, top: this.view.scrollDOM.scrollTop };
  }

  // Can the editor still scroll horizontally in `dir` (1 = right, -1 = left)?
  // Used to distinguish a content scroll from an overscroll tab-switch swipe.
  canScrollX(dir) {
    const s = this.view.scrollDOM;
    if (dir > 0) return s.scrollLeft + s.clientWidth < s.scrollWidth - 1;
    return s.scrollLeft > 1;
  }

  setScroll(pos) {
    if (!pos) return;
    this.view.scrollDOM.scrollTo(pos.left, pos.top);
  }

  setTheme(dark) {
    this.dark = dark;
    this.view.dispatch({ effects: themeConf.reconfigure(dark ? oneDark : []) });
  }

  setFontSize(px) {
    this.fontSize = px;
    this.view.dispatch({ effects: fontConf.reconfigure(fontTheme(px)) });
  }

  setWordWrap(on) {
    this.wordWrap = !!on;
    this.view.dispatch({ effects: wrapConf.reconfigure(this.wordWrap ? EditorView.lineWrapping : []) });
  }

  toggleWordWrap() {
    this.setWordWrap(!this.wordWrap);
    return this.wordWrap;
  }

  setIndent(indent) {
    this.indent = indent;
    this.view.dispatch({ effects: indentConf.reconfigure(indentExtension(this.indent)) });
  }

  gotoLine() {
    gotoLine(this.view);
  }

  findNext() {
    findNext(this.view);
    this.view.focus();
  }

  findPrevious() {
    findPrevious(this.view);
    this.view.focus();
  }

  toggleComment() {
    toggleComment(this.view);
    this.view.focus();
  }

  duplicateLine() {
    copyLineDown(this.view);
    this.view.focus();
  }

  moveLine(dir) {
    (dir === 'up' ? moveLineUp : moveLineDown)(this.view);
    this.view.focus();
  }

  toggleBookmark() {
    const line = this.view.state.doc.lineAt(this.view.state.selection.main.head).number;
    this.view.dispatch({ effects: toggleBookmarkEffect.of(line) });
    this.view.focus();
  }

  nextBookmark() {
    jumpBookmark(this.view, 1);
    this.view.focus();
  }

  prevBookmark() {
    jumpBookmark(this.view, -1);
    this.view.focus();
  }

  getBookmarks() {
    return [...this.view.state.field(bookmarksField)].sort((a, b) => a - b);
  }

  setBookmarks(lines) {
    this.view.dispatch({ effects: setBookmarksEffect.of(lines || []) });
  }

  insertText(text) {
    const { from, to } = this.view.state.selection.main;
    this.view.dispatch({
      changes: { from, to, insert: text },
      selection: { anchor: from + text.length },
    });
    this.view.focus();
  }

  openFind() {
    openSearchPanel(this.view);
  }

  focus() {
    this.view.focus();
  }

  destroy() {
    this.destroyed = true;
    this.view.destroy();
  }
}

module.exports = { Editor, languageExtension };
