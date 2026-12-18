'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { TabStore } = require('../renderer/tabs.js');

function storeWith(...paths) {
  const s = new TabStore(() => {});
  for (const p of paths) s.openFile(p, `content of ${p}`);
  return s;
}

test('close still remembers the tab for Reopen Closed Tab', () => {
  const s = storeWith('/scratch/a.txt');
  s.close(s.active.id);
  assert.equal(s.tabs.length, 0);
  assert.equal(s.closedStack.length, 1);
  assert.equal(s.reopenClosed().path, '/scratch/a.txt');
});

test('discard removes the tab without remembering it', () => {
  const s = storeWith('/scratch/a.txt');
  s.discard(s.active.id);
  assert.equal(s.tabs.length, 0);
  assert.equal(s.closedStack.length, 0);
  assert.equal(s.reopenClosed(), null);
});

test('discard drops older closed copies of the same note', () => {
  const s = storeWith('/scratch/a.txt', '/scratch/b.txt');
  const a = s.tabs.find((t) => t.path === '/scratch/a.txt');
  s.close(a.id); // closed once
  s.reopenClosed(); // reopened
  const again = s.tabs.find((t) => t.path === '/scratch/a.txt');
  s.close(s.tabs.find((t) => t.path === '/scratch/b.txt').id);
  s.discard(again.id);
  assert.deepEqual(s.closedStack.map((c) => c.path), ['/scratch/b.txt']);
});

test('discard of an untitled (pathless) tab leaves other closed tabs alone', () => {
  const s = storeWith('/scratch/b.txt');
  s.close(s.active.id);
  s.newTab('draft');
  s.discard(s.active.id);
  assert.deepEqual(s.closedStack.map((c) => c.path), ['/scratch/b.txt']);
});

test('discard activates a neighbouring tab', () => {
  const s = storeWith('/scratch/a.txt', '/scratch/b.txt', '/scratch/c.txt');
  const b = s.tabs.find((t) => t.path === '/scratch/b.txt');
  s.activeId = b.id;
  s.discard(b.id);
  assert.equal(s.active.path, '/scratch/c.txt');
});

test('discard of an unknown id is a no-op', () => {
  const s = storeWith('/scratch/a.txt');
  s.discard(9999);
  assert.equal(s.tabs.length, 1);
});

test('discarded note is not in the serialized session', () => {
  const s = storeWith('/scratch/a.txt', '/scratch/b.txt');
  s.discard(s.tabs[0].id);
  assert.deepEqual(s.serialize().tabs.map((t) => t.path), ['/scratch/b.txt']);
});

// ---- renamePath ----

test('renamePath updates path, name and language, keeps content and dirty', () => {
  const s = storeWith('/scratch/Untitled 19.txt');
  const t = s.active;
  s.updateContent(t.id, 'changed');
  s.renamePath(t.id, '/scratch/notes.md');
  assert.equal(t.path, '/scratch/notes.md');
  assert.equal(t.name, 'notes.md');
  assert.equal(t.language, 'markdown');
  assert.equal(t.content, 'changed');
  assert.equal(t.dirty, true);
});

test('renamePath keeps a manual language override', () => {
  const s = storeWith('/scratch/a.txt');
  const t = s.active;
  t.langOverride = true;
  t.language = 'python';
  s.renamePath(t.id, '/scratch/b.md');
  assert.equal(t.language, 'python');
});

test('renamePath moves closed copies of the old path to the new one', () => {
  const s = storeWith('/scratch/a.txt', '/scratch/b.txt');
  s.close(s.tabs.find((t) => t.path === '/scratch/a.txt').id); // closed copy of a
  s.close(s.tabs.find((t) => t.path === '/scratch/b.txt').id);
  s.openFile('/scratch/a.txt', 'a again'); // a open again, old copy still in closedStack
  s.renamePath(s.active.id, '/scratch/ACH Details.txt');
  assert.deepEqual(s.closedStack.map((c) => c.path), ['/scratch/ACH Details.txt', '/scratch/b.txt']);
  assert.equal(s.closedStack[0].name, 'ACH Details.txt');
});

test('renamePath on an unsaved tab sets its first path', () => {
  const s = new TabStore(() => {});
  s.newTab('draft');
  s.renamePath(s.active.id, '/scratch/todo.txt');
  assert.equal(s.active.name, 'todo.txt');
});

test('renamePath of unknown id is a no-op', () => {
  const s = storeWith('/scratch/a.txt');
  s.renamePath(999, '/scratch/z.txt');
  assert.equal(s.active.path, '/scratch/a.txt');
});
