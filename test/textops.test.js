'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { convertLineEndings, trimTrailingWhitespace, textStats } = require('../renderer/textops.js');

test('convert LF to CRLF', () => {
  assert.equal(convertLineEndings('a\nb\nc', 'CRLF'), 'a\r\nb\r\nc');
});

test('convert CRLF to LF', () => {
  assert.equal(convertLineEndings('a\r\nb\r\nc', 'LF'), 'a\nb\nc');
});

test('convert normalizes mixed and lone CR', () => {
  assert.equal(convertLineEndings('a\r\nb\nc\rd', 'LF'), 'a\nb\nc\nd');
  assert.equal(convertLineEndings('a\r\nb\nc\rd', 'CRLF'), 'a\r\nb\r\nc\r\nd');
});

test('convert is idempotent', () => {
  assert.equal(convertLineEndings(convertLineEndings('x\ny', 'CRLF'), 'CRLF'), 'x\r\ny');
  assert.equal(convertLineEndings('', 'CRLF'), '');
});

test('trim removes trailing spaces and tabs, keeps LF', () => {
  assert.equal(trimTrailingWhitespace('a   \nb\t\nc'), 'a\nb\nc');
});

test('trim preserves CRLF line endings', () => {
  assert.equal(trimTrailingWhitespace('a  \r\nb\t\r\n'), 'a\r\nb\r\n');
});

test('trim handles last line without newline', () => {
  assert.equal(trimTrailingWhitespace('line   '), 'line');
});

test('trim leaves clean content untouched', () => {
  assert.equal(trimTrailingWhitespace('a\nb\nc'), 'a\nb\nc');
  assert.equal(trimTrailingWhitespace(''), '');
});

test('trim does NOT touch leading/interior whitespace', () => {
  assert.equal(trimTrailingWhitespace('  indented\n\ttabbed'), '  indented\n\ttabbed');
});

test('textStats counts chars, words, lines', () => {
  assert.deepEqual(textStats('hello world'), { chars: 11, words: 2, lines: 1 });
  assert.deepEqual(textStats('a\nb\nc'), { chars: 5, words: 3, lines: 3 });
});

test('textStats on empty is 0 chars, 0 words, 1 line', () => {
  assert.deepEqual(textStats(''), { chars: 0, words: 0, lines: 1 });
  assert.deepEqual(textStats(null), { chars: 0, words: 0, lines: 1 });
});

test('textStats counts words separated by any whitespace', () => {
  assert.deepEqual(textStats('  spaced   out\twords  '), { chars: 22, words: 3, lines: 1 });
});
