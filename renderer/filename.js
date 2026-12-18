'use strict';

// Rename rules for the tab double-click rename. Shared by the renderer (what
// the edit box shows) and main (the name actually written), so both agree.
// No Node 'path' here: this file is also bundled for the browser.

const MAX_NAME_BYTES = 255; // APFS file name limit
const DEFAULT_SCRATCH_NAME = 'Untitled.txt'; // stand-in for never-saved tabs

// "notes.md" -> { base: "notes", ext: ".md" }. Leading-dot names (".env"),
// trailing dots and dots followed by spaces ("v1.2 release") are not extensions.
const EXT_RE = /^\.[^\s.]{1,15}$/;

function splitExt(name) {
  const s = String(name ?? '');
  const i = s.lastIndexOf('.');
  if (i <= 0 || !EXT_RE.test(s.slice(i))) return { base: s, ext: '' };
  return { base: s.slice(0, i), ext: s.slice(i) };
}

// The editable part shown in the rename box: the name without its extension.
function editableBase(name) {
  return splitExt(name).base;
}

// Turns what the user typed into the final file name.
// Keeps the old extension unless the user typed one.
// Returns { ok: true, name } or { ok: false, error }.
function resolveRename(oldName, input) {
  const typed = String(input ?? '').trim().replace(/\.+$/, '');
  if (!typed) return { ok: false, error: 'Name cannot be empty.' };
  if (/[/:\u0000-\u001f\u007f]/.test(typed)) {
    return { ok: false, error: 'Name cannot contain / or : characters.' };
  }
  if (typed.startsWith('.')) return { ok: false, error: 'Name cannot start with a dot.' };

  const name = splitExt(typed).ext ? typed : typed + splitExt(oldName || DEFAULT_SCRATCH_NAME).ext;
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) {
    return { ok: false, error: 'Name is too long.' };
  }
  return { ok: true, name };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { DEFAULT_SCRATCH_NAME, splitExt, editableBase, resolveRename };
}
