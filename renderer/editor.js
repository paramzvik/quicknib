'use strict';

// CodeMirror 6 editor wrapper. One EditorView, reconfigured per active tab via
// compartments (language, theme, font size). Keeps all CM wiring in one place.

const { EditorState, Compartment } = require('@codemirror/state');
const { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection, rectangularSelection, crosshairCursor } = require('@codemirror/view');
const { defaultKeymap, history, historyKeymap, indentWithTab, toggleComment, copyLineDown, copyLineUp, moveLineDown, moveLineUp } = require('@codemirror/commands');
const { syntaxHighlighting, defaultHighlightStyle, indentOnInput, bracketMatching, foldGutter, foldKeymap, indentUnit } = require('@codemirror/language');
const { searchKeymap, highlightSelectionMatches, openSearchPanel, search, gotoLine } = require('@codemirror/search');
const { closeBrackets, closeBracketsKeymap } = require('@codemirror/autocomplete');
const { oneDark } = require('@codemirror/theme-one-dark');

// Language package loaders, keyed to match languages.js keys.
const langLoaders = {
  javascript: () => require('@codemirror/lang-javascript').javascript(),
  typescript: () => require('@codemirror/lang-javascript').javascript({ typescript: true }),
  jsx: () => require('@codemirror/lang-javascript').javascript({ jsx: true }),
  tsx: () => require('@codemirror/lang-javascript').javascript({ jsx: true, typescript: true }),
  python: () => require('@codemirror/lang-python').python(),
  json: () => require('@codemirror/lang-json').json(),
  html: () => require('@codemirror/lang-html').html(),
  css: () => require('@codemirror/lang-css').css(),
  markdown: () => require('@codemirror/lang-markdown').markdown(),
  xml: () => require('@codemirror/lang-xml').xml(),
  yaml: () => require('@codemirror/lang-yaml').yaml(),
  sql: () => require('@codemirror/lang-sql').sql(),
  java: () => require('@codemirror/lang-java').java(),
  cpp: () => require('@codemirror/lang-cpp').cpp(),
  rust: () => require('@codemirror/lang-rust').rust(),
  php: () => require('@codemirror/lang-php').php(),
};

// Go and Shell come from legacy-modes (no dedicated CM6 package).
function legacyMode(name) {
  const { StreamLanguage } = require('@codemirror/language');
  if (name === 'go') {
    const { go } = require('@codemirror/legacy-modes/mode/go');
    return StreamLanguage.define(go);
  }
  if (name === 'shell') {
    const { shell } = require('@codemirror/legacy-modes/mode/shell');
    return StreamLanguage.define(shell);
  }
  return null;
}

// Resolve a language key to a CM extension, or null for plaintext / unknown.
function languageExtension(langKey) {
  if (langLoaders[langKey]) {
    try {
      return langLoaders[langKey]();
    } catch (e) {
      console.error('language load failed:', langKey, e);
      return null;
    }
  }
  if (langKey === 'go' || langKey === 'shell') {
    try {
      return legacyMode(langKey);
    } catch (e) {
      console.error('legacy mode load failed:', langKey, e);
      return null;
    }
  }
  return null; // plaintext
}

// Compartments let us swap config without rebuilding the whole state.
const languageConf = new Compartment();
const themeConf = new Compartment();
const fontConf = new Compartment();
const wrapConf = new Compartment();
const indentConf = new Compartment();

// Build the indent extension for a given indent setting.
function indentExtension({ type, width }) {
  const unit = type === 'spaces' ? ' '.repeat(width) : '\t';
  return indentUnit.of(unit);
}

function fontTheme(px) {
  return EditorView.theme({
    '&': { fontSize: `${px}px` },
    '.cm-content': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace' },
    '.cm-gutters': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, monospace' },
  });
}

// Base extensions common to every document.
function baseExtensions(onChange, onCursor) {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    foldGutter(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    // Multi-cursor: Alt/Opt-click adds cursors; Opt-drag makes a column selection.
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    search({ top: true }),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      ...searchKeymap,
      ...foldKeymap,
      indentWithTab,
      // Editor conveniences.
      { key: 'Mod-/', run: toggleComment },
      { key: 'Shift-Alt-ArrowDown', run: copyLineDown },
      { key: 'Shift-Alt-ArrowUp', run: copyLineUp },
      { key: 'Alt-ArrowDown', run: moveLineDown },
      { key: 'Alt-ArrowUp', run: moveLineUp },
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
    }),
  ];
}

class Editor {
  constructor(parent, { onChange, onCursor, dark, fontSize, wordWrap, indent }) {
    this.onChange = onChange;
    this.onCursor = onCursor;
    this.dark = dark;
    this.fontSize = fontSize;
    this.wordWrap = !!wordWrap;
    this.indent = indent || { type: 'spaces', width: 2 };

    const state = EditorState.create({
      doc: '',
      extensions: [
        ...baseExtensions(onChange, onCursor),
        languageConf.of([]),
        themeConf.of(dark ? oneDark : []),
        fontConf.of(fontTheme(fontSize)),
        wrapConf.of(this.wordWrap ? EditorView.lineWrapping : []),
        indentConf.of(indentExtension(this.indent)),
      ],
    });
    this.view = new EditorView({ state, parent });
  }

  // Replace the entire document + language (used when switching tabs).
  setDocument(content, langKey) {
    const langExt = languageExtension(langKey) || [];
    this.view.dispatch({
      changes: { from: 0, to: this.view.state.doc.length, insert: content },
      effects: languageConf.reconfigure(langExt),
      selection: { anchor: 0 },
      scrollIntoView: true,
    });
  }

  // Change just the language (e.g. after Save As to a new extension).
  setLanguage(langKey) {
    const langExt = languageExtension(langKey) || [];
    this.view.dispatch({ effects: languageConf.reconfigure(langExt) });
  }

  getContent() {
    return this.view.state.doc.toString();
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
    this.view.dispatch({ effects: indentConf.reconfigure(indentExtension(indent)) });
  }

  gotoLine() {
    gotoLine(this.view);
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

  // Insert text at the primary cursor (replacing any selection).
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
}

module.exports = { Editor, languageExtension };
