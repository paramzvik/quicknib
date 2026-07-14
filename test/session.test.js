'use strict';

// Round-trip tests for the session serialize → persist → restore contract.
// These exist because a shape mismatch (serialize() returns {activeIndex,tabs},
// but the reader forced it through Array.isArray → []) silently killed session
// restore. A test that serializes, JSON round-trips (as the file does), and
// restores catches exactly that class of bug.

const { test } = require('node:test');
const assert = require('node:assert');
const { TabStore } = require('../renderer/tabs.js');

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

test('activeIndex out of range falls back to first tab', () => {
  const a = new TabStore(() => {});
  a.openFile('/x/one.js', '1\n');
  const ser = a.serialize();
  ser.activeIndex = 99; // corrupt / stale index
  const b = new TabStore(() => {});
  b.restore(roundTrip(ser));
  assert.equal(b.active.path, '/x/one.js');
});
