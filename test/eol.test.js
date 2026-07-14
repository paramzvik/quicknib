'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { detectEol } = require('../renderer/tabs.js');

test('detects LF for unix content', () => {
  assert.equal(detectEol('a\nb\nc'), 'LF');
});

test('detects CRLF when any \\r\\n present', () => {
  assert.equal(detectEol('a\r\nb\r\nc'), 'CRLF');
  assert.equal(detectEol('a\nb\r\nc'), 'CRLF'); // mixed → CRLF
});

test('empty / no-newline content is LF', () => {
  assert.equal(detectEol(''), 'LF');
  assert.equal(detectEol('single line'), 'LF');
  assert.equal(detectEol(null), 'LF');
  assert.equal(detectEol(undefined), 'LF');
});

test('lone \\r (old mac) is not treated as CRLF', () => {
  assert.equal(detectEol('a\rb'), 'LF');
});
