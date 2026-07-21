'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const {
  convertLineEndings,
  trimTrailingWhitespace,
  textStats,
  toUpperCase,
  toLowerCase,
  toTitleCase,
  invertCase,
  formatJson,
  contentForDisk,
} = require('../renderer/textops.js');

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

test('toUpperCase / toLowerCase', () => {
  assert.equal(toUpperCase('Hello World'), 'HELLO WORLD');
  assert.equal(toLowerCase('Hello World'), 'hello world');
  assert.equal(toUpperCase(''), '');
});

test('toTitleCase capitalizes words', () => {
  assert.equal(toTitleCase('hello world'), 'Hello World');
  assert.equal(toTitleCase('hello-world next'), 'Hello-world Next');
});

test('toTitleCase keeps short ALL-CAPS acronyms', () => {
  assert.equal(toTitleCase('use JSON and HTML'), 'Use JSON And HTML');
});

test('invertCase flips letter case', () => {
  assert.equal(invertCase('Hello'), 'hELLO');
  assert.equal(invertCase('aBc 123'), 'AbC 123');
});

test('formatJson pretty-prints valid JSON', () => {
  const res = formatJson('{"a":1,"b":[2,3]}');
  assert.equal(res.ok, true);
  assert.equal(res.text, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}\n');
  assert.equal(res.error, null);
});

test('formatJson fails on invalid JSON', () => {
  const res = formatJson('{nope');
  assert.equal(res.ok, false);
  assert.equal(res.text, '{nope');
  assert.ok(res.error);
});

test('contentForDisk trims and converts EOL', () => {
  assert.equal(contentForDisk('a  \nb\t\n', { eol: 'CRLF', trim: true }), 'a\r\nb\r\n');
  assert.equal(contentForDisk('a\r\nb\r\n', { eol: 'LF', trim: false }), 'a\nb\n');
});
