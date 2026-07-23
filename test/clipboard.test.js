'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { pickImageItem } = require('../renderer/clipboard.js');

test('finds an image file item among mixed items', () => {
  const items = [
    { kind: 'string', type: 'text/plain' },
    { kind: 'file', type: 'image/png' },
  ];
  assert.equal(pickImageItem(items), items[1]);
});

test('returns null when no file item is an image', () => {
  const items = [
    { kind: 'string', type: 'text/plain' },
    { kind: 'file', type: 'text/csv' },
  ];
  assert.equal(pickImageItem(items), null);
});

test('returns null for empty or missing items', () => {
  assert.equal(pickImageItem([]), null);
  assert.equal(pickImageItem(null), null);
});

test('picks the first image item when multiple are present', () => {
  const items = [
    { kind: 'file', type: 'image/png' },
    { kind: 'file', type: 'image/jpeg' },
  ];
  assert.equal(pickImageItem(items), items[0]);
});
