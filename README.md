# QuickNib

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

A lightweight **macOS** notepad (Notepad++-inspired) that auto-applies **syntax highlighting** by file extension. Multiple tabs, find & replace, bookmarks, split view, session restore, Markdown preview, and light/dark/system themes.

Built with **Electron** + **CodeMirror 6**. Apple Silicon (arm64) DMG out of the box.

---

## Installing the app

Download the latest `QuickNib-<version>-arm64.dmg` from [Releases](../../releases), open it, and drag **QuickNib** into your **Applications** folder.

> The provided build is **Apple Silicon (arm64)** only. For an Intel or universal build, see [Building](#building) below.

**First launch only** — the app is not code-signed, so macOS Gatekeeper will warn you. Do one of the following:

- **Right-click** the app → **Open** → **Open** in the dialog. (Only needed once.)
- _Or_ run in Terminal:
  ```bash
  xattr -cr /Applications/QuickNib.app
  ```

After that it launches normally.

Double-clicking a supported file in Finder with QuickNib set as the default opener also works.

---

## Features

| Feature | Shortcut / Menu |
|---------|-----------------|
| New tab | **⌘N** or File → New Tab |
| New from clipboard | **⇧⌘V** or File → New from Clipboard |
| Open file | **⌘O** or File → Open… (multi-select supported) |
| Quick Open | **⌘P** — fuzzy open tabs + recent files |
| Open Recent | File → Open Recent (last 10) |
| Save / Save As / Save All | **⌘S** / **⇧⌘S** / **⌥⌘S** |
| Reload from Disk | File → Reload from Disk |
| Close tab | **⌘W** (prompts if unsaved); middle-click tab |
| Tab context menu | right-click: Close Others/Right, Copy Path/Name, Reveal, Open in Split |
| Find / Find Next / Prev | **⌘F** / **⌘G** / **⇧⌘G** |
| Find and Replace | **⌥⌘F** |
| Go to Line | **⌃G** |
| Bookmarks | **F2** toggle · **⌘F2** next · **⇧F2** previous |
| Toggle light/dark | **⇧⌘T** (or Settings → System/Dark/Light) |
| Word wrap | **⌥⌘W** |
| Split view | **⌘\\** — second pane with its own tab picker |
| Markdown preview | **⇧⌘M** (Markdown files only) |
| Indentation | View → Indentation, or Settings |
| Language override | click language in the status bar |
| Zoom text | **⌘+** / **⌘−** / **⌘0** |
| Multi-cursor | **⌥-click** to add cursors; **⌥-drag** for column selection |
| Auto-close brackets | automatic when typing `(`, `[`, `{`, quotes |
| Toggle comment | **⌘/** |
| Case tools | Edit → UPPERCASE / lowercase / Title Case / iNVERT |
| Format JSON | Edit → Format JSON |
| Duplicate / move line | **⇧⌥↓↑** / **⌥↑↓** |
| Insert date & time | **F5** |
| Reopen closed tab | **⌘⇧N** |
| Trim trailing whitespace | Edit → Trim Trailing Whitespace |
| Convert line endings | Edit → Line Endings → LF / CRLF (applied on **save**) |
| Print | **⇧⌘P** (document only, not app chrome) |
| Export to PDF | File → Export to PDF… |
| Reveal in Finder | File → Reveal in Finder |
| Copy path / filename | File menu or tab context menu |
| Open by drag-and-drop | drop a file onto the window |
| Full document stats | status bar: lines · words · chars |
| Large files | over 50 MB → offer to open first 1 MB (truncated) |

**Syntax highlighting** is automatic by extension: `.js .ts .jsx .tsx .py .json .html .css .md .xml .yaml/.yml .sql .java .c/.cpp .rs .go .php .sh` and more. Unknown extensions open as plain text — override anytime from the status bar.

**It watches your back:**

- **External file-change detection** — clean tabs auto-reload; dirty tabs prompt *Reload from Disk* / *Keep My Edits* (↻ on the tab).
- **Bulk quit prompt** — **Save All / Don't Save / Cancel** without re-prompting every tab.
- **Local Markdown images** are sandboxed to the file's folder (no arbitrary disk reads).

**It remembers your work:**

- **Session restore** — reopens tabs (toggle off in Settings if you prefer a blank start).
- **Window position/size** — reopens where you left it.
- **Bookmarks** — stored with the session.

The status bar shows line/column, language (clickable), character stats, and **UTF-8 · LF/CRLF**. Truncated large files show a `truncated` badge.

---

## Developing

```bash
npm install        # install dependencies
npm start          # run the app from source
npm test           # unit tests (pure modules)
npm run dist       # build the .dmg into dist/
```

### Building

`npm run dist` produces `dist/QuickNib-<version>-arm64.dmg`.

- **Intel:** change the `dist` script and `mac.target.arch` in `package.json` to `x64`.
- **Universal (Intel + Apple Silicon):** use `universal`.

### Project layout

```
main.js              Electron main: window, native menu, dialogs, IPC, disk I/O
preload.js           Secure IPC bridge (contextBridge)
renderer/
  index.html         App shell (tabs, editor, split, preview, settings, quick open)
  styles.css         Theming + layout
  languages.js       extension → language mapping
  tabs.js            Tab state (create/close/switch/dirty/bookmarks/session)
  editor.js          CodeMirror 6 (highlight, theme, find, bookmarks)
  markdown.js        Markdown preview + safe local-image paths
  textops.js         EOL, trim, stats, case, JSON format, disk prepare
  app.js             Glue → code-split by esbuild into renderer/build/
  build/             Build output: entry chunk + on-demand language/markdown chunks
test/                Unit tests for pure logic
```

### Security notes

- `contextIsolation: true`, `nodeIntegration: false`, and a tight `preload.js` bridge keep renderer code sandboxed.
- A strict Content Security Policy is set in `renderer/index.html`.
- Markdown preview disables raw HTML, neutralizes unsafe link schemes, and restricts local images to the Markdown file's directory via a custom `notepad://` protocol.

---

## License

MIT
