'use strict';

const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const { resolveUnderRoot } = require('../pathguard.js');

const ROOT = path.resolve('/tmp/quicknib-renderer');

test('resolves a plain file under the root', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/index.html'), path.join(ROOT, 'index.html'));
});

test('resolves a nested chunk path', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/dist/app.js'), path.join(ROOT, 'dist', 'app.js'));
});

test('strips repeated leading slashes', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '///styles.css'), path.join(ROOT, 'styles.css'));
});

test('decodes percent-encoded names', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/my%20file.js'), path.join(ROOT, 'my file.js'));
});

test('rejects traversal above the root', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/../../etc/passwd'), null);
});

test('rejects traversal hidden mid-path', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/dist/../../secret.txt'), null);
});

test('rejects encoded traversal', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/%2e%2e/%2e%2e/etc/passwd'), null);
});

test('rejects a sibling directory sharing the root prefix', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/../quicknib-renderer-evil/x.js'), null);
});

test('rejects NUL bytes', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/index.html\0.png'), null);
});

test('rejects malformed percent-encoding', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/%'), null);
});

test('rejects the root itself and empty paths', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, '/'), null);
  assert.strictEqual(resolveUnderRoot(ROOT, ''), null);
});

test('rejects non-string input', () => {
  assert.strictEqual(resolveUnderRoot(ROOT, null), null);
  assert.strictEqual(resolveUnderRoot('', '/index.html'), null);
});
