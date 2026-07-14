'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { languageForPath, displayName } = require('../renderer/languages.js');

test('maps common code extensions', () => {
  assert.equal(languageForPath('script.js'), 'javascript');
  assert.equal(languageForPath('app.py'), 'python');
  assert.equal(languageForPath('data.json'), 'json');
  assert.equal(languageForPath('page.html'), 'html');
  assert.equal(languageForPath('style.css'), 'css');
  assert.equal(languageForPath('notes.md'), 'markdown');
  assert.equal(languageForPath('Main.java'), 'java');
  assert.equal(languageForPath('lib.rs'), 'rust');
  assert.equal(languageForPath('main.go'), 'go');
  assert.equal(languageForPath('query.sql'), 'sql');
});

test('is case-insensitive on extension', () => {
  assert.equal(languageForPath('APP.PY'), 'python');
  assert.equal(languageForPath('Script.JS'), 'javascript');
  assert.equal(languageForPath('DATA.JSON'), 'json');
});

test('handles full paths, not just names', () => {
  assert.equal(languageForPath('/Users/me/project/src/app.py'), 'python');
  assert.equal(languageForPath('C:\\Users\\me\\file.js'), 'javascript');
});

test('unknown extension falls back to plaintext', () => {
  assert.equal(languageForPath('file.xyz'), 'plaintext');
  assert.equal(languageForPath('archive.tar'), 'plaintext');
});

test('no extension falls back to plaintext', () => {
  assert.equal(languageForPath('README'), 'plaintext');
  assert.equal(languageForPath('Makefile'), 'plaintext');
});

test('common shell dotfiles map to shell', () => {
  assert.equal(languageForPath('.bashrc'), 'shell');
  assert.equal(languageForPath('.zshrc'), 'shell');
});

test('other dotfiles fall back to plaintext', () => {
  assert.equal(languageForPath('.gitignore'), 'plaintext');
  assert.equal(languageForPath('.env'), 'plaintext');
});

test('empty / bad input is plaintext', () => {
  assert.equal(languageForPath(''), 'plaintext');
  assert.equal(languageForPath(null), 'plaintext');
  assert.equal(languageForPath(undefined), 'plaintext');
});

test('multi-dot filenames use the last extension', () => {
  assert.equal(languageForPath('archive.min.js'), 'javascript');
  assert.equal(languageForPath('config.test.json'), 'json');
});

test('displayName returns human labels', () => {
  assert.equal(displayName('javascript'), 'JavaScript');
  assert.equal(displayName('plaintext'), 'Plain Text');
  assert.equal(displayName('nonexistent'), 'Plain Text');
});
