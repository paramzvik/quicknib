'use strict';

// File-system side of tab rename. Never overwrites another file and never
// moves a file out of its folder (resolveRename rejects separators).

const fs = require('fs').promises;
const path = require('path');
const { resolveRename } = require('./renderer/filename.js');

// True when `target` exists and is a different file from `self`. On the
// case-insensitive Mac disk, "notes.txt" -> "Notes.txt" finds the same file:
// that is a case-only rename, not a clash.
async function isTakenByAnotherFile(target, self) {
  let t;
  try {
    t = await fs.lstat(target);
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
  if (!self) return true;
  try {
    const s = await fs.lstat(self);
    return !(s.ino === t.ino && s.dev === t.dev);
  } catch {
    return true;
  }
}

function clashError(name) {
  return { ok: false, error: `A file named "${name}" already exists.` };
}

// Renames an existing file within its folder.
// Returns { ok, path, unchanged? } or { ok: false, error }.
async function renameInPlace(oldPath, typedName) {
  const r = resolveRename(path.basename(oldPath), typedName);
  if (!r.ok) return r;
  const target = path.join(path.dirname(oldPath), r.name);
  if (target === oldPath) return { ok: true, path: oldPath, unchanged: true };
  if (await isTakenByAnotherFile(target, oldPath)) return clashError(r.name);
  try {
    await fs.rename(oldPath, target);
  } catch (err) {
    if (err.code === 'ENOENT') return { ok: false, error: 'The file no longer exists on disk.' };
    return { ok: false, error: err.message };
  }
  return { ok: true, path: target };
}

// Picks the path for a never-saved tab given a typed name, inside `dir`.
// The caller writes the file. Returns { ok, path } or { ok: false, error }.
async function planNewFile(dir, typedName) {
  const r = resolveRename(null, typedName);
  if (!r.ok) return r;
  const target = path.join(dir, r.name);
  if (await isTakenByAnotherFile(target, null)) return clashError(r.name);
  return { ok: true, path: target };
}

module.exports = { renameInPlace, planNewFile };
