# macOS Notepad — Design Spec

**Date:** 2026-07-14
**Status:** Approved (user delegated full autonomy)

## Goal

A native-feeling macOS notepad app, delivered as an installable `.dmg`. Behaves like a
notepad but auto-applies **syntax highlighting** based on file extension. Supports
multiple documents via tabs, standard file operations, find/replace, line numbers, a
status bar, and light/dark theming with adjustable font size.

## Stack

- **Electron** — wraps HTML/JS as a real `.app` + `.dmg`.
- **CodeMirror 6** — the editor: lightweight, per-language syntax highlighting, line
  numbers, find/replace primitives, theming.
- **electron-builder** — packages a **universal** (Intel + Apple Silicon) unsigned `.dmg`.
- No network, no telemetry, no cloud. All local.

## Architecture

Electron's two-process model:

```
main.js  (Node / main process)
 ├─ BrowserWindow creation
 ├─ native macOS menu bar (App / File / Edit / View)
 ├─ native open/save dialogs (dialog.showOpenDialog / showSaveDialog)
 └─ file I/O (fs.promises.readFile / writeFile)
        ⇅  IPC  (preload.js bridges via contextBridge — no nodeIntegration in renderer)
renderer/ (browser process — the UI)
 ├─ tab model (id, filePath, content, language, dirty)
 ├─ CodeMirror editor instance (reconfigured per active tab)
 ├─ extension → CodeMirror language map
 ├─ find/replace panel
 ├─ status bar (line:col, language, char count)
 └─ theme toggle + font zoom
```

**Security posture:** `contextIsolation: true`, `nodeIntegration: false`. Renderer never
touches `fs` directly; it calls a small typed API exposed by `preload.js` over IPC. This
is the Electron-recommended safe default and keeps the interface between UI and disk
explicit and minimal.

## Modules

| File | Responsibility |
|------|----------------|
| `main.js` | App lifecycle, window, menu, dialogs, file read/write over IPC. |
| `preload.js` | `contextBridge` exposing `api.openFile()`, `api.saveFile()`, `api.onMenu()`, etc. The single, well-defined boundary. |
| `renderer/index.html` | App shell: tab bar, editor host, find panel, status bar. |
| `renderer/languages.js` | Pure function: extension string → CodeMirror language extension + display name. Independently testable. |
| `renderer/tabs.js` | Tab state management: create/close/switch/dirty-tracking. Pure-ish state, testable. |
| `renderer/editor.js` | CodeMirror setup, theme, zoom, find/replace wiring. |
| `renderer/app.js` | Glue: menu events → tab/editor actions; editor changes → dirty flag + status bar. |
| `test/languages.test.js` | Unit tests for extension→language mapping (the one piece of non-trivial pure logic). |

## Data Flow

**Open** (⌘O or File > Open): main shows native picker → reads file →
`{path, content}` sent to renderer → `languages.js` maps extension → new tab created with
highlighted content. If the file is already open, focus its existing tab instead.

**New** (⌘N): renderer creates empty untitled tab (plain text until saved with an extension).

**Save** (⌘S): renderer sends active tab's `{path, content}` to main → main writes.
If tab has no path yet → triggers Save-As flow first. On success, dirty flag cleared.

**Save As** (⇧⌘S): main shows save picker → writes → tab's path + language updated from
the new extension.

**Close tab** (⌘W) / **Quit**: if any target tab is dirty, show a native confirm dialog
(Save / Don't Save / Cancel) before discarding.

## Feature List (all in scope)

1. **Core + tabs:** New, Open (as new tab), multiple tabs, Save, Save As, Close Tab, edit.
2. **Syntax highlighting** by extension: js/ts/jsx/tsx, py, json, html, css, md, xml, yaml,
   sql, java, c/cpp, rust, go, php, sh, and plain-text fallback for unknown.
3. **Find & Replace:** ⌘F find, ⌘⌥F replace, next/prev/replace-all (CodeMirror search).
4. **Line numbers + status bar:** gutter line numbers; status bar shows Ln/Col, language,
   char count.
5. **Themes + font size:** light/dark toggle (⇧⌘T), zoom in/out (⌘+ / ⌘-), persisted to
   `localStorage`.

## Edge Cases

- Unknown/no extension → plain text, no crash.
- Unsaved-changes prompt before closing a dirty tab or quitting with dirty tabs.
- Re-opening an already-open file focuses the existing tab (no duplicate).
- Empty file opens fine. Very large files: read guarded; if read fails, show error dialog
  rather than crashing.
- Binary/undecodable file: opened as UTF-8 text (best effort); no highlighting assumptions.
- Quit with multiple dirty tabs: prompt per dirty tab (or one aggregate prompt).
- Window close = same as quit on macOS single-window model.

## Testing

- `test/languages.test.js` — asserts extension→language mapping (`.js`→JavaScript,
  `.PY`→Python case-insensitive, unknown→plaintext, no-dot→plaintext).
- Manual smoke: launch app, open a `.js` and a `.py`, verify colors differ; new/save/save-as
  round-trip; find/replace; theme toggle; dirty prompt. Verified before building the DMG.

## Delivery

- `npm run dist` → `dist/Notepad-<ver>-universal.dmg`.
- Unsigned: first launch needs right-click > Open (or `xattr -cr`). Documented in README.
- README includes install steps and the Gatekeeper note.

## Non-Goals (YAGNI)

- No markdown *rendered preview* (highlighting only).
- No signing/notarization (no Developer ID).
- No auto-update, no plugins, no settings window beyond theme/zoom, no cloud/sync.
