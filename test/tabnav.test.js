'use strict';

// Tests for tab rotation (Ctrl+Tab) and drag-to-reorder logic.

const { test } = require('node:test');
const assert = require('node:assert');
const { TabStore } = require('../renderer/tabs.js');

function threeTabs() {
  const s = new TabStore(() => {});
  s.openFile('/a.js', '1');
  s.openFile('/b.js', '2');
  s.openFile('/c.js', '3');
  return s;
}

test('activateRelative(+1) moves to next tab', () => {
  const s = threeTabs();
  s.activate(s.tabs[0].id); // a active
  s.activateRelative(1);
  assert.equal(s.active.path, '/b.js');
});

test('activateRelative(-1) moves to previous tab', () => {
  const s = threeTabs();
  s.activate(s.tabs[1].id); // b active
  s.activateRelative(-1);
  assert.equal(s.active.path, '/a.js');
});

test('activateRelative wraps forward past the end', () => {
  const s = threeTabs();
  s.activate(s.tabs[2].id); // c (last) active
  s.activateRelative(1);
  assert.equal(s.active.path, '/a.js'); // wrapped to first
});

test('activateRelative wraps backward past the start', () => {
  const s = threeTabs();
  s.activate(s.tabs[0].id); // a (first) active
  s.activateRelative(-1);
  assert.equal(s.active.path, '/c.js'); // wrapped to last
});

test('activateRelative is a no-op with zero tabs', () => {
  const s = new TabStore(() => {});
  s.activateRelative(1); // must not throw
  assert.equal(s.active, null);
});

test('moveTab reorders a tab to a new index', () => {
  const s = threeTabs(); // [a, b, c]
  s.moveTab(s.tabs[0].id, 2); // move a to end
  assert.deepEqual(s.tabs.map((t) => t.path), ['/b.js', '/c.js', '/a.js']);
});

test('moveTab moves a later tab earlier', () => {
  const s = threeTabs(); // [a, b, c]
  s.moveTab(s.tabs[2].id, 0); // move c to front
  assert.deepEqual(s.tabs.map((t) => t.path), ['/c.js', '/a.js', '/b.js']);
});

test('moveTab clamps an out-of-range index', () => {
  const s = threeTabs();
  s.moveTab(s.tabs[0].id, 99); // clamp to last
  assert.deepEqual(s.tabs.map((t) => t.path), ['/b.js', '/c.js', '/a.js']);
});

test('moveTab to same index is a no-op', () => {
  const s = threeTabs();
  s.moveTab(s.tabs[1].id, 1);
  assert.deepEqual(s.tabs.map((t) => t.path), ['/a.js', '/b.js', '/c.js']);
});

test('moveTab keeps the active tab active after reorder', () => {
  const s = threeTabs();
  s.activate(s.tabs[0].id); // a active
  s.moveTab(s.tabs[0].id, 2); // move a to end
  assert.equal(s.active.path, '/a.js'); // still active, now last
});
