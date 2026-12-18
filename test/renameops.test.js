'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { renameInPlace, planNewFile } = require('../renameops.js');

function dirWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qn-rename-'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  return dir;
}

const caseInsensitive = (() => {
  const d = dirWith({ 'a.txt': 'x' });
  return fs.existsSync(path.join(d, 'A.TXT'));
})();

test('renames and keeps the extension and content', async () => {
  const dir = dirWith({ 'Untitled 19.txt': 'secret bytes' });
  const r = await renameInPlace(path.join(dir, 'Untitled 19.txt'), 'ACH Details');
  assert.deepEqual(r, { ok: true, path: path.join(dir, 'ACH Details.txt') });
  assert.deepEqual(fs.readdirSync(dir), ['ACH Details.txt']);
  assert.equal(fs.readFileSync(r.path, 'utf8'), 'secret bytes');
});

test('typed extension replaces the old one', async () => {
  const dir = dirWith({ 'a.txt': 'x' });
  const r = await renameInPlace(path.join(dir, 'a.txt'), 'notes.md');
  assert.equal(path.basename(r.path), 'notes.md');
});

test('refuses to overwrite an existing file and leaves both untouched', async () => {
  const dir = dirWith({ 'a.txt': 'A', 'b.txt': 'B' });
  const r = await renameInPlace(path.join(dir, 'a.txt'), 'b');
  assert.equal(r.ok, false);
  assert.match(r.error, /"b.txt" already exists/);
  assert.equal(fs.readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'A');
  assert.equal(fs.readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'B');
});

test('refuses when the name is taken by a folder', async () => {
  const dir = dirWith({ 'a.txt': 'A' });
  fs.mkdirSync(path.join(dir, 'b.txt'));
  const r = await renameInPlace(path.join(dir, 'a.txt'), 'b');
  assert.equal(r.ok, false);
});

test('same name is a no-op', async () => {
  const dir = dirWith({ 'a.txt': 'A' });
  const r = await renameInPlace(path.join(dir, 'a.txt'), 'a');
  assert.deepEqual(r, { ok: true, path: path.join(dir, 'a.txt'), unchanged: true });
});

test('case-only rename works on a case-insensitive disk', { skip: !caseInsensitive }, async () => {
  const dir = dirWith({ 'notes.txt': 'N' });
  const r = await renameInPlace(path.join(dir, 'notes.txt'), 'Notes');
  assert.equal(r.ok, true);
  assert.deepEqual(fs.readdirSync(dir), ['Notes.txt']);
});

test('invalid names are rejected before touching the disk', async () => {
  const dir = dirWith({ 'a.txt': 'A' });
  for (const bad of ['', '../escape', 'x/y', '.hidden']) {
    const r = await renameInPlace(path.join(dir, 'a.txt'), bad);
    assert.equal(r.ok, false, bad);
  }
  assert.deepEqual(fs.readdirSync(dir), ['a.txt']);
  assert.deepEqual(fs.readdirSync(path.dirname(dir)).includes('escape.txt'), false);
});

test('file deleted from disk meanwhile gives a clear error', async () => {
  const dir = dirWith({});
  const r = await renameInPlace(path.join(dir, 'gone.txt'), 'new');
  assert.deepEqual(r, { ok: false, error: 'The file no longer exists on disk.' });
});

test('files without an extension stay without one', async () => {
  const dir = dirWith({ 'enablix commands': 'E' });
  const r = await renameInPlace(path.join(dir, 'enablix commands'), 'enablix cmds');
  assert.equal(path.basename(r.path), 'enablix cmds');
});

// ---- planNewFile ----

test('planNewFile defaults to .txt and does not create the file', async () => {
  const dir = dirWith({});
  const r = await planNewFile(dir, 'todo');
  assert.deepEqual(r, { ok: true, path: path.join(dir, 'todo.txt') });
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('planNewFile refuses an existing name', async () => {
  const dir = dirWith({ 'todo.txt': 'x' });
  const r = await planNewFile(dir, 'todo');
  assert.equal(r.ok, false);
});

test('planNewFile rejects invalid names', async () => {
  const r = await planNewFile(dirWith({}), 'a/b');
  assert.equal(r.ok, false);
});
