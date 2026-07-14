# Notepad

A lightweight macOS notepad that auto-applies **syntax highlighting** based on a file's
extension. Multiple documents in tabs, standard file operations, find & replace, line
numbers, a status bar, and light/dark themes with adjustable font size.

Built with Electron + CodeMirror 6.

---

## Installing the app (from the DMG)

1. Open `Notepad-1.0.0-arm64.dmg`.
2. Drag **Notepad** into your **Applications** folder.
3. **First launch only** — the app is not code-signed, so macOS Gatekeeper will warn you.
   Do one of these:
   - **Right-click** the app → **Open** → **Open** in the dialog. (Only needed once.)
   - _Or_ run in Terminal:
     ```bash
     xattr -cr /Applications/Notepad.app
     ```
   After that it launches normally forever.

> This machine's build is **Apple Silicon (arm64)** only. For an Intel build, see
> "Building" below and use `--x64` (or `--universal`).

---

## Features

| Feature | How |
|---------|-----|
| New tab | **⌘N** or File → New Tab |
| Open file (new tab) | **⌘O** or File → Open… (multi-select supported) |
| Open Recent | File → Open Recent (last 10) |
| Save / Save As | **⌘S** / **⇧⌘S** |
| Close tab | **⌘W** (prompts if unsaved) |
| Find / Replace | **⌘F** / **⌘⌥F** |
| Go to Line | **⌃G** |
| Toggle light/dark | **⇧⌘T** |
| Word wrap | **⌥⌘W** |
| Markdown preview (split) | **⇧⌘M** (markdown files only) |
| Indentation | View → Indentation (Tabs/Spaces, width 2/4/8) |
| Zoom text | **⌘+** / **⌘−** / **⌘0** to reset |
| Multi-cursor | **⌥-click** to add cursors; **⌥-drag** for column selection |
| Auto-close brackets | automatic when typing `(`, `[`, `{`, quotes |
| Toggle comment | **⌘/** |
| Duplicate line | **⇧⌥↓** / **⇧⌥↑** |
| Move line up/down | **⌥↑** / **⌥↓** |
| Insert date & time | **F5** |
| Reopen closed tab | **⌘⇧N** |
| Trim trailing whitespace | Edit → Trim Trailing Whitespace |
| Convert line endings | Edit → Line Endings → LF / CRLF |
| Print | **⌘P** (prints the document only, not app chrome) |
| Export to PDF | File → Export to PDF… |
| Reveal in Finder | File → Reveal in Finder |
| Open by drag-and-drop | drop a file onto the window |
| Full document stats | status bar shows lines · words · chars |

**Syntax highlighting** is automatic by extension: `.js .ts .jsx .tsx .py .json .html .css
.md .xml .yaml/.yml .sql .java .c/.cpp .rs .go .php .sh` and more. Unknown extensions open
as plain text.

**It remembers your work:**
- **Session restore** — reopens the tabs you had open when you last quit.
- **Window position/size** — reopens where you left it.
- **Auto-save on blur** — saved files (with a path) are written automatically when the
  window loses focus. Untitled tabs are never silently saved.

The status bar shows line/column, language, character count, and encoding + line ending
(**UTF-8 · LF/CRLF**).

Double-clicking a file in Finder with Notepad set as the opener also works.

---

## Developing

```bash
npm install        # install dependencies
npm start          # run the app from source
npm test           # run the language-detection unit tests
npm run dist       # build the .dmg into dist/
```

### Building

`npm run dist` produces `dist/Notepad-<version>-arm64.dmg`.

- Intel: change the `dist` script and `mac.target.arch` in `package.json` to `x64`.
- Universal (Intel + Apple Silicon): use `universal`.

### Project layout

```
main.js              Electron main process: window, native menu, file dialogs, IPC, disk I/O
preload.js           Secure IPC bridge (contextBridge) — the only renderer↔main boundary
renderer/
  index.html         App shell (tab bar, editor host, status bar)
  styles.css         Theming + layout
  languages.js       extension → language mapping (pure, unit-tested)
  tabs.js            Tab state model (create/close/switch/dirty-tracking)
  editor.js          CodeMirror 6 setup (highlighting, theme, zoom, find/replace)
  app.js             Glue: menu events ↔ tabs ↔ editor; bundled by esbuild → bundle.js
test/
  languages.test.js  Unit tests for extension→language mapping
```

## License

MIT
