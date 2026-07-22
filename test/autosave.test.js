'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { TabStore } = require('../renderer/tabs.js');

test('assignScratchPath sets path and name on an untitled tab', () => {
  const s = new TabStore(() => {});
  s.newTab('hello', 'Untitled');
  assert.equal(s.active.path, null);
  s.assignScratchPath(s.active.id, '/data/scratch/Untitled 1.txt');
  assert.equal(s.active.path, '/data/scratch/Untitled 1.txt');
  assert.equal(s.active.name, 'Untitled 1.txt');
});

test('assignScratchPath infers language from scratch path', () => {
  const s = new TabStore(() => {});
  s.newTab('{"a":1}', 'Untitled');
  s.assignScratchPath(s.active.id, '/data/scratch/note.json');
  assert.equal(s.active.language, 'json');
});

test('assignScratchPath respects an existing language override', () => {
  const s = new TabStore(() => {});
  s.newTab('content', 'Untitled');
  s.setLanguage(s.active.id, 'python');
  s.assignScratchPath(s.active.id, '/data/scratch/note.txt');
  assert.equal(s.active.language, 'python');
  assert.equal(s.active.langOverride, true);
});

test('scratch path round-trips through session restore', () => {
  const a = new TabStore(() => {});
  a.newTab('draft', 'Untitled');
  a.assignScratchPath(a.active.id, '/data/scratch/Untitled 1.txt');
  const b = new TabStore(() => {});
  b.restore(JSON.parse(JSON.stringify(a.serialize())));
  assert.equal(b.tabs.length, 1);
  assert.equal(b.active.path, '/data/scratch/Untitled 1.txt');
  assert.equal(b.active.content, 'draft');
});
