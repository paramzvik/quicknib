'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { isDeleteNoteShortcut } = require('../renderer/keys.js');

const ev = (over) => ({ key: 'Backspace', metaKey: true, shiftKey: true, altKey: false, ctrlKey: false, ...over });

test('Shift+Cmd+Delete (Backspace key) matches', () => {
  assert.equal(isDeleteNoteShortcut(ev()), true);
});

test('Shift+Cmd+Forward-Delete matches too', () => {
  assert.equal(isDeleteNoteShortcut(ev({ key: 'Delete' })), true);
});

test('plain Cmd+Delete stays the editor line-delete', () => {
  assert.equal(isDeleteNoteShortcut(ev({ shiftKey: false })), false);
});

test('Shift+Delete without Cmd does not match', () => {
  assert.equal(isDeleteNoteShortcut(ev({ metaKey: false })), false);
});

test('extra Option or Control modifier does not match', () => {
  assert.equal(isDeleteNoteShortcut(ev({ altKey: true })), false);
  assert.equal(isDeleteNoteShortcut(ev({ ctrlKey: true })), false);
});

test('other keys with Shift+Cmd do not match', () => {
  assert.equal(isDeleteNoteShortcut(ev({ key: 'k' })), false);
});

test('null/undefined event does not throw', () => {
  assert.equal(isDeleteNoteShortcut(null), false);
  assert.equal(isDeleteNoteShortcut(undefined), false);
});
