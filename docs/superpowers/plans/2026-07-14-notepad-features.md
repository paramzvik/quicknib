# Notepad Feature Expansion — Implementation Plan

> **For agentic workers:** Additive features on the existing Electron + CodeMirror 6 notepad.
> Architecture unchanged (main/preload/renderer split). Steps use checkbox syntax.

**Goal:** Add 11 notepad-appropriate features without turning it into an IDE.

**Architecture:** Features are CodeMirror compartments/extensions (editor.js), menu items
(main.js), IPC for session persistence to disk (main.js + preload.js), and glue (app.js).
Tab state gains cursor/scroll + a session save/restore path.

**Tech Stack:** Electron 33, CodeMirror 6, esbuild bundle. No new runtime deps except
`@codemirror/lang-markdown` preview rendering — reuse existing markdown language pkg + a
tiny markdown→HTML render; if that proves heavy, use `marked` (single dep).

## Global Constraints

- macOS arm64 target, unsigned DMG (`Notepad-1.0.0-arm64.dmg`).
- Renderer stays sandboxed: `contextIsolation: true`, `nodeIntegration: false`. All disk
  access via preload IPC.
- Bundle renderer with `npm run build:renderer` (esbuild) before packaging.
- Persist UI prefs in `localStorage` under `notepad.prefs`; persist session (open tabs)
  to a JSON file in `app.getPath('userData')` via main.
- Keep it a notepad: NO file tree, find-in-files, split view, minimap, diff, command palette.

---

## Batch A — CodeMirror editor features (editor.js)

Features: word wrap toggle, go-to-line, multi-cursor (enable), auto-close brackets/tags.
All are CM extensions/compartments. Multi-cursor + rectangular selection are built into CM
defaults already (`EditorState.allowMultipleSelections` + `rectangularSelection`,
`crosshairCursor`). Auto-close = `closeBrackets()` from `@codemirror/autocomplete`.
Word wrap = `EditorView.lineWrapping` in a compartment. Go-to-line = `gotoLine` command
from `@codemirror/search`.

### Task A1: Word wrap + editor extras + go-to-line

**Files:**
- Modify: `renderer/editor.js`
- Modify: `renderer/app.js` (menu wiring)
- Modify: `main.js` (menu items: View → Word Wrap, Edit → Go to Line)

**Interfaces:**
- Produces: `Editor.setWordWrap(bool)`, `Editor.toggleWordWrap()`, `Editor.gotoLine()`,
  `Editor.wordWrap` (current bool).

- [ ] Add `@codemirror/autocomplete` (closeBrackets, closeBracketsKeymap) + rectangularSelection/crosshairCursor imports.
- [ ] Add `wrapConf = new Compartment()`; include `wrapConf.of(wordWrap ? EditorView.lineWrapping : [])` in state.
- [ ] Add `closeBrackets()`, `rectangularSelection()`, `crosshairCursor()`, `EditorState.allowMultipleSelections.of(true)` to baseExtensions.
- [ ] Add `closeBracketsKeymap` + `gotoLineKeymap` (from search) to the keymap.
- [ ] Add methods: `setWordWrap`, `toggleWordWrap`, `gotoLine` (calls `gotoLine(this.view)`).
- [ ] Wire menu actions `toggle-word-wrap`, `goto-line` in app.js; persist wordWrap in prefs.
- [ ] Add menu items in main.js (View → Toggle Word Wrap ⌥⌘W; Edit → Go to Line… ⌃G).
- [ ] Build renderer, smoke test: word wrap toggles, ⌃G opens goto panel, `((` auto-closes.
- [ ] Commit.

---

## Batch B — Indent settings + status bar line-ending/encoding

Features: tab vs spaces + tab width; LF/CRLF + encoding indicator in status bar.
Indent = CM `indentUnit` + a keymap that inserts spaces. Line ending detected from content
(`\r\n` present → CRLF else LF). Encoding is UTF-8 (we read/write utf8) — display "UTF-8".

### Task B1: Indent config

**Files:**
- Modify: `renderer/editor.js` (indentUnit compartment, insertTab behavior)
- Modify: `renderer/app.js` (prefs: `indentType` 'spaces'|'tabs', `tabWidth`), menu wiring
- Modify: `main.js` (View → Indentation submenu: Tabs / Spaces, widths 2/4/8)

**Interfaces:**
- Produces: `Editor.setIndent({type, width})`.

- [ ] Add `indentConf = new Compartment()`; use `indentUnit.of(type==='spaces' ? ' '.repeat(width) : '\t')`.
- [ ] When spaces: replace `indentWithTab` behavior so Tab inserts spaces (use `indentMore`/custom).
- [ ] `setIndent({type,width})` reconfigures; persist in prefs.
- [ ] Menu: Indentation submenu with radio-style items (Use Tabs / Use Spaces, Width 2/4/8).
- [ ] Build + smoke: spaces mode inserts N spaces on Tab; tabs mode inserts \t.
- [ ] Commit.

### Task B2: Line-ending + encoding status

**Files:**
- Modify: `renderer/index.html` (add `#status-eol` span)
- Modify: `renderer/styles.css` (space it)
- Modify: `renderer/tabs.js` (detect+store `eol` on open/save: 'LF'|'CRLF')
- Modify: `renderer/app.js` (show eol + "UTF-8" in status bar)

**Interfaces:**
- Produces: tab gains `eol` field. `detectEol(content) → 'LF'|'CRLF'` in tabs.js.

- [ ] Add `detectEol(content)`: returns 'CRLF' if any `\r\n`, else 'LF'. Unit test it.
- [ ] Set `tab.eol` in `openFile` (from content) and `newTab` (default 'LF').
- [ ] Add `#status-eol` span; app.js sets it to e.g. `UTF-8  LF` for active tab.
- [ ] Build + run tests + smoke: open a CRLF file → shows CRLF.
- [ ] Commit.

---

## Batch C — Window state + recent files

Features: remember window size/position; recent files menu.

### Task C1: Window state persistence

**Files:**
- Modify: `main.js` (save/restore bounds to userData/window-state.json)

**Interfaces:**
- Produces: window opens at last bounds; saved on resize/move/close (debounced).

- [ ] On `ready`, read `window-state.json` from `app.getPath('userData')`; use bounds if valid + on-screen.
- [ ] Save bounds on `resize`/`move` (debounced 400ms) and on close.
- [ ] Guard: if saved bounds are off all displays, fall back to defaults.
- [ ] Build + smoke: resize, quit, relaunch → same size. (Manual: verified via bounds file written.)
- [ ] Commit.

### Task C2: Recent files menu

**Files:**
- Modify: `main.js` (maintain recent list, rebuild menu, add to File → Open Recent)
- Modify: `preload.js` + `main.js` (renderer notifies main of opened/saved paths OR main tracks in readAndSend)

**Interfaces:**
- Produces: File → Open Recent submenu (last 10 paths + Clear).
- main tracks recents in `recent-files.json` (userData); adds on every open/save.

- [ ] main: `addRecent(path)` — dedupe, unshift, cap 10, persist, rebuild menu.
- [ ] Call `addRecent` in `readAndSend` (open) and after successful save (renderer → IPC `note-saved-path`).
- [ ] Build `Open Recent` submenu dynamically in buildMenu(); clicking opens via readAndSend.
- [ ] Add "Clear Menu" item.
- [ ] Build + smoke: open two files → both appear under Open Recent.
- [ ] Commit.

---

## Batch D — Session restore + auto-save

Features: reopen tabs on launch; auto-save on blur (for tabs with a path).

### Task D1: Session persistence

**Files:**
- Modify: `main.js` (IPC `save-session` writes session.json; load + send on startup)
- Modify: `preload.js` (`saveSession`, `onRestoreSession`)
- Modify: `renderer/app.js` (serialize tabs on change/quit; restore on startup)
- Modify: `renderer/tabs.js` (serialize/deserialize helpers)

**Interfaces:**
- Produces: `TabStore.serialize()` → `[{path, content, language, eol, dirty, cursor}]`;
  `TabStore.restore(array)`. main persists to `session.json` in userData.

- [ ] tabs.js: `serialize()` returns array of plain tab data; `restore(arr)` rebuilds tabs + activeId.
- [ ] app.js: after any store change (debounced 500ms), `window.api.saveSession(store.serialize())`.
- [ ] main.js: on startup, read `session.json`; if non-empty, send `restore-session` after load.
- [ ] app.js: `onRestoreSession(arr)` → if arr non-empty, `store.restore(arr)` INSTEAD of initial blank tab.
- [ ] Edge: unsaved (no path) tabs are restored with their content too (kept dirty).
- [ ] Build + smoke: open files, quit via app.quit, relaunch → tabs return.
- [ ] Commit.

### Task D2: Auto-save on blur

**Files:**
- Modify: `renderer/app.js` (on window blur, save dirty tabs that have a path)

**Interfaces:**
- Consumes: `saveActive`-like logic per tab. Produces: silent save of pathed dirty tabs on blur.

- [ ] Add `saveTab(id)` helper (save a specific tab that has a path; skip untitled).
- [ ] `window.addEventListener('blur', ...)` → for each dirty tab WITH a path, saveTab.
- [ ] Untitled (no path) tabs are NOT auto-saved (no silent Save-As).
- [ ] Build + smoke: edit a saved file, blur window → file on disk updates, dirty clears.
- [ ] Commit.

---

## Batch E — Markdown live preview

Feature: split pane; `.md` renders live. Toggle ⇧⌘M. Non-md files: toggle disabled/no-op.

### Task E1: Markdown preview pane

**Files:**
- Modify: `renderer/index.html` (add `#preview` pane beside `#editor`)
- Modify: `renderer/styles.css` (split layout, preview typography)
- Create: `renderer/markdown.js` (render md string → safe HTML)
- Modify: `renderer/app.js` (toggle preview, update on change when md + visible)
- Modify: `main.js` (View → Toggle Markdown Preview ⇧⌘M)

**Interfaces:**
- Produces: `renderMarkdown(src) → htmlString` (escaped, minimal: headings, bold, italic,
  code, lists, links, hr, blockquote). `togglePreview()` in app.js.

- [ ] markdown.js: implement a small, SAFE renderer (escape HTML first, then apply md rules).
      Unit test: headings, bold, code, list, link, and that `<script>` is escaped.
- [ ] index.html: wrap editor + preview in a flex row; preview hidden by default.
- [ ] app.js: `togglePreview()` — only meaningful for markdown tabs; show/hide `#preview`,
      render current content, and re-render on editor change while visible.
- [ ] Switching tabs: hide preview if new tab isn't markdown (or re-render if it is).
- [ ] main.js menu item ⇧⌘M.
- [ ] Build + run tests + smoke: open .md, ⇧⌘M → rendered HTML appears; `<script>` not executed.
- [ ] Commit.

---

## Batch F — Package + verify

### Task F1: Rebuild DMG + full verification

- [ ] `npm test` — all unit tests pass (languages + detectEol + markdown).
- [ ] Run the live smoke test (extend it to cover word-wrap, goto, preview, session).
- [ ] `npm run dist` — build arm64 DMG.
- [ ] Mount DMG, launch packaged app, confirm no crash.
- [ ] Copy DMG to project root. Update README feature table.
- [ ] Commit.

---

## Self-Review Notes

- **Coverage:** all 11 features mapped (A: wrap/goto/multicursor/autoclose; B: indent + eol;
  C: window state + recent; D: session + autosave; E: md preview). VS-Code features
  deliberately excluded per constraint.
- **Security:** markdown renderer MUST escape first (XSS guard) — called out in E1. CSP
  already blocks external loads.
- **New pure logic gets tests:** `detectEol`, `renderMarkdown`. UI wiring verified by the
  live smoke harness.
- **No new deps** unless markdown render forces `marked` — try hand-rolled safe renderer first.
