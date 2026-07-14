'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { renderMarkdown, escapeHtml } = require('../renderer/markdown.js');

test('renders headings', () => {
  assert.match(renderMarkdown('# Title'), /<h1>Title<\/h1>/);
  assert.match(renderMarkdown('### Sub'), /<h3>Sub<\/h3>/);
});

test('renders bold and italic', () => {
  assert.match(renderMarkdown('**bold**'), /<strong>bold<\/strong>/);
  assert.match(renderMarkdown('*italic*'), /<em>italic<\/em>/);
});

test('renders inline code and code blocks', () => {
  assert.match(renderMarkdown('`x`'), /<code>x<\/code>/);
  assert.match(renderMarkdown('```\nline1\nline2\n```'), /<pre><code>line1\nline2<\/code><\/pre>/);
});

test('renders unordered and ordered lists', () => {
  const ul = renderMarkdown('- a\n- b');
  assert.match(ul, /<ul>/);
  assert.match(ul, /<li>a<\/li>/);
  const ol = renderMarkdown('1. first\n2. second');
  assert.match(ol, /<ol>/);
  assert.match(ol, /<li>first<\/li>/);
});

test('renders safe links, rejects javascript: urls', () => {
  assert.match(renderMarkdown('[site](https://example.com)'), /<a href="https:\/\/example\.com"/);
  // javascript: URL must NOT become an anchor
  const evil = renderMarkdown('[x](javascript:alert(1))');
  assert.doesNotMatch(evil, /<a /);
});

test('renders blockquote and hr', () => {
  assert.match(renderMarkdown('> quoted'), /<blockquote>quoted<\/blockquote>/);
  assert.match(renderMarkdown('---'), /<hr \/>/);
});

test('SECURITY: raw HTML is escaped, script never passes through', () => {
  const html = renderMarkdown('<script>alert(1)</script>');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

test('SECURITY: html inside a heading is escaped', () => {
  const html = renderMarkdown('# <img src=x onerror=alert(1)>');
  assert.doesNotMatch(html, /<img src=x onerror/);
  assert.match(html, /&lt;img/);
});

test('escapeHtml handles the five entities', () => {
  assert.equal(escapeHtml(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
});

test('paragraphs wrap plain text', () => {
  assert.match(renderMarkdown('just words'), /<p>just words<\/p>/);
});
