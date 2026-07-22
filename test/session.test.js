'use strict';

// Round-trip tests for the session serialize → persist → restore contract.
// These exist because a shape mismatch (serialize() returns {activeIndex,tabs},
// but the reader forced it through Array.isArray → []) silently killed session
// restore. A test that serializes, JSON round-trips (as the file does), and
// restores catches exactly that class of bug.

const { test } = require('node:test');
const assert = require('node:assert');
const { TabStore, basename } = require('../renderer/tabs.js');

// JSON round-trip mirrors what persistSession + readJson do to the payload on disk.
function roundTrip(value) {
  return JSON.parse(JSON.stringify(value));
}

test('serialize() produces an object with activeIndex and tabs array', () => {
  const s = new TabStore(() => {});
  s.openFile('/a/one.js', 'const a=1;\n');
  s.openFile('/a/two.py', 'b=2\n');
  const ser = s.serialize();
  assert.equal(typeof ser, 'object');
  assert.ok(!Array.isArray(ser), 'serialize() is an object, not an array');
  assert.ok(Array.isArray(ser.tabs), 'ser.tabs is an array');
  assert.equal(ser.tabs.length, 2);
  assert.equal(typeof ser.activeIndex, 'number');
});

test('serialize → JSON round-trip → restore reopens the same tabs', () => {
  const a = new TabStore(() => {});
  a.openFile('/x/one.js', 'const a=1;\n');
  a.openFile('/x/two.py', 'b=2\n');
  const persisted = roundTrip(a.serialize()); // exactly what lands in session.json

  const b = new TabStore(() => {});
  const restored = b.restore(persisted);
  assert.equal(restored, true, 'restore returns true when tabs were reopened');
  assert.equal(b.tabs.length, 2);
  assert.deepEqual(b.tabs.map((t) => t.path), ['/x/one.js', '/x/two.py']);
  // active tab preserved by index
  assert.equal(b.active.path, '/x/two.py');
});

test('restore preserves content, language, eol, and dirty flag', () => {
  const a = new TabStore(() => {});
  a.newTab(); // an untitled, unsaved tab with typed content
  a.updateContent(a.active.id, 'draft text');
  a.openFile('/x/win.txt', 'a\r\nb\r\n'); // CRLF file

  const b = new TabStore(() => {});
  b.restore(roundTrip(a.serialize()));

  const draft = b.tabs.find((t) => t.path === null);
  assert.ok(draft, 'untitled tab restored');
  assert.equal(draft.content, 'draft text');
  assert.equal(draft.dirty, true);

  const win = b.tabs.find((t) => t.path === '/x/win.txt');
  assert.equal(win.eol, 'CRLF');
  assert.equal(win.language, 'plaintext');
});

test('restore of an empty session returns false (caller opens a blank tab)', () => {
  const b = new TabStore(() => {});
  assert.equal(b.restore({}), false);
  assert.equal(b.restore({ activeIndex: -1, tabs: [] }), false);
  assert.equal(b.restore(null), false);
  assert.equal(b.restore(undefined), false);
});

test('REGRESSION: an array (old wrong shape) is NOT a valid session', () => {
  // The reader bug forced sessions through Array.isArray → []. This asserts that
  // the restore contract keys off `.tabs`, so a bare array restores nothing —
  // documenting that the persisted shape must be the {activeIndex,tabs} object.
  const b = new TabStore(() => {});
  assert.equal(b.restore([]), false);
  assert.equal(b.restore([{ path: '/x.js', content: '' }]), false);
});

test('markSaved updates language based on new file extension', () => {
  const s = new TabStore(() => {});
  s.newTab();
  s.updateContent(s.active.id, 'print("hi")');
  s.markSaved(s.active.id, '/x/script.py');
  assert.equal(s.active.language, 'python');
  assert.equal(s.active.name, 'script.py');
  assert.equal(s.active.dirty, false);
});

test('openFile refreshes EOL when re-opening an existing file', () => {
  const s = new TabStore(() => {});
  s.openFile('/x/file.txt', 'a\nb\n');
  assert.equal(s.active.eol, 'LF');
  s.openFile('/x/file.txt', 'a\r\nb\r\n');
  assert.equal(s.active.eol, 'CRLF');
  assert.equal(s.active.content, 'a\r\nb\r\n');
});

test('activeIndex out of range falls back to first tab', () => {
  const a = new TabStore(() => {});
  a.openFile('/x/one.js', '1\n');
  const ser = a.serialize();
  ser.activeIndex = 99; // corrupt / stale index
  const b = new TabStore(() => {});
  b.restore(roundTrip(ser));
  assert.equal(b.active.path, '/x/one.js');
});

test('language override is preserved across serialize/restore', () => {
  const a = new TabStore(() => {});
  a.openFile('/x/data.txt', '{"a":1}');
  a.setLanguage(a.active.id, 'json');
  assert.equal(a.active.langOverride, true);
  const b = new TabStore(() => {});
  b.restore(roundTrip(a.serialize()));
  assert.equal(b.active.language, 'json');
  assert.equal(b.active.langOverride, true);
});

test('discardDirty clears dirty without changing content', () => {
  const s = new TabStore(() => {});
  s.newTab();
  s.updateContent(s.active.id, 'x');
  assert.equal(s.active.dirty, true);
  s.discardDirty(s.active.id);
  assert.equal(s.active.dirty, false);
  assert.equal(s.active.content, 'x');
});

test('bookmarks round-trip through session', () => {
  const a = new TabStore(() => {});
  a.openFile('/x/a.js', '1\n2\n3\n');
  a.setBookmarks(a.active.id, [1, 3]);
  const b = new TabStore(() => {});
  b.restore(roundTrip(a.serialize()));
  assert.deepEqual(b.active.bookmarks, [1, 3]);
});

test('untitled tab content survives serialize → restore', () => {
  const a = new TabStore(() => {});
  a.newTab();
  a.updateContent(a.active.id, 'scratch content');
  const b = new TabStore(() => {});
  b.restore(roundTrip(a.serialize()));
  assert.equal(b.tabs.length, 1);
  assert.equal(b.active.path, null);
  assert.equal(b.active.name, 'Untitled');
  assert.equal(b.active.content, 'scratch content');
  assert.equal(b.active.dirty, true);
});

test('basename is defensive with null or missing paths', () => {
  assert.equal(basename(null), '');
  assert.equal(basename(undefined), '');
  assert.equal(basename('/x/y/z.js'), 'z.js');
});
