'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { splitExt, editableBase, resolveRename } = require('../renderer/filename.js');

// ---- splitExt / editableBase ----

test('splitExt splits the last extension', () => {
  assert.deepEqual(splitExt('Untitled 19.txt'), { base: 'Untitled 19', ext: '.txt' });
  assert.deepEqual(splitExt('archive.tar.gz'), { base: 'archive.tar', ext: '.gz' });
});

test('splitExt: no extension, dotfile, trailing dot, empty', () => {
  assert.deepEqual(splitExt('enablix commands'), { base: 'enablix commands', ext: '' });
  assert.deepEqual(splitExt('.env'), { base: '.env', ext: '' });
  assert.deepEqual(splitExt('notes.'), { base: 'notes.', ext: '' });
  assert.deepEqual(splitExt(''), { base: '', ext: '' });
  assert.deepEqual(splitExt(null), { base: '', ext: '' });
});

test('editableBase hides the extension', () => {
  assert.equal(editableBase('Untitled 19.txt'), 'Untitled 19');
  assert.equal(editableBase('vim commands'), 'vim commands');
});

// ---- resolveRename ----

test('keeps the old extension when none is typed', () => {
  assert.deepEqual(resolveRename('Untitled 19.txt', 'ACH Details'), { ok: true, name: 'ACH Details.txt' });
});

test('uses a typed extension (switches language)', () => {
  assert.deepEqual(resolveRename('Untitled 19.txt', 'notes.md'), { ok: true, name: 'notes.md' });
});

test('file with no extension stays without one', () => {
  assert.deepEqual(resolveRename('enablix commands', 'enablix cmds'), { ok: true, name: 'enablix cmds' });
});

test('never-saved tab defaults to .txt', () => {
  assert.deepEqual(resolveRename(null, 'todo'), { ok: true, name: 'todo.txt' });
  assert.deepEqual(resolveRename('', 'todo'), { ok: true, name: 'todo.txt' });
});

test('trims spaces and trailing dots', () => {
  assert.deepEqual(resolveRename('a.txt', '  plan  '), { ok: true, name: 'plan.txt' });
  assert.deepEqual(resolveRename('a.txt', 'plan...'), { ok: true, name: 'plan.txt' });
});

test('keeps inner dots and unicode', () => {
  assert.deepEqual(resolveRename('a.txt', 'v1.2 release'), { ok: true, name: 'v1.2 release.txt' });
  assert.equal(editableBase('v1.2 release.txt'), 'v1.2 release');
  assert.deepEqual(resolveRename('a.txt', 'Café 日本'), { ok: true, name: 'Café 日本.txt' });
});

test('rejects empty and whitespace-only names', () => {
  assert.equal(resolveRename('a.txt', '').ok, false);
  assert.equal(resolveRename('a.txt', '   ').ok, false);
  assert.equal(resolveRename('a.txt', '...').ok, false);
  assert.equal(resolveRename('a.txt', undefined).ok, false);
});

test('rejects path separators and colon (no moving files)', () => {
  for (const bad of ['a/b', '../evil', 'x:y', '/abs']) {
    const r = resolveRename('a.txt', bad);
    assert.equal(r.ok, false, bad);
    assert.match(r.error, /\/ or :/);
  }
});

test('rejects control characters and NUL', () => {
  assert.equal(resolveRename('a.txt', 'a\u0000b').ok, false);
  assert.equal(resolveRename('a.txt', 'a\nb').ok, false);
});

test('rejects hidden (leading dot) names', () => {
  assert.equal(resolveRename('a.txt', '.secret').ok, false);
});

test('rejects names over 255 bytes, counting multi-byte characters', () => {
  assert.equal(resolveRename('a.txt', 'x'.repeat(251)).ok, true); // 251 + ".txt" = 255
  assert.equal(resolveRename('a.txt', 'x'.repeat(252)).ok, false);
  assert.equal(resolveRename('a.txt', '日'.repeat(90)).ok, false); // 270 bytes
});
