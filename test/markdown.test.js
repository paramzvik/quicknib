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

test('renders inline code and fenced code blocks', () => {
  assert.match(renderMarkdown('`x`'), /<code>x<\/code>/);
  const block = renderMarkdown('```\nline1\nline2\n```');
  assert.match(block, /<pre[^>]*><code>/);
  assert.match(block, /line1/);
  assert.match(block, /line2/);
});

test('highlights fenced code with a language', () => {
  const html = renderMarkdown('```js\nconst a = 1;\n```');
  // highlight.js wraps tokens in hljs-* spans
  assert.match(html, /hljs/);
  assert.match(html, /<span class="hljs-keyword">const<\/span>|const/);
});

test('renders unordered and ordered lists', () => {
  const ul = renderMarkdown('- a\n- b');
  assert.match(ul, /<ul>/);
  assert.match(ul, /<li>a<\/li>/);
  const ol = renderMarkdown('1. first\n2. second');
  assert.match(ol, /<ol>/);
  assert.match(ol, /<li>first<\/li>/);
});

test('renders NESTED lists', () => {
  const html = renderMarkdown('- parent\n    - child\n    - child2');
  // a <ul> containing another <ul>
  assert.match(html, /<ul>[\s\S]*<ul>[\s\S]*<li>child<\/li>/);
});

test('renders GFM TABLES', () => {
  const html = renderMarkdown('| A | B |\n|---|---|\n| 1 | 2 |');
  assert.match(html, /<table>/);
  assert.match(html, /<th>A<\/th>/);
  assert.match(html, /<td>1<\/td>/);
});

test('renders TASK LIST checkboxes', () => {
  const html = renderMarkdown('- [ ] todo\n- [x] done');
  assert.match(html, /<input[^>]*type="checkbox"/);
  assert.match(html, /checked/); // the [x] item is checked
});

test('renders safe links, neutralizes javascript: urls', () => {
  assert.match(renderMarkdown('[site](https://example.com)'), /href="https:\/\/example\.com"/);
  const evil = renderMarkdown('[x](javascript:alert(1))');
  assert.doesNotMatch(evil, /href="javascript:/);
});

test('SECURITY: protocol-relative links are neutralized', () => {
  const html = renderMarkdown('[x](//evil.com)');
  assert.doesNotMatch(html, /href="\/\/evil\.com"/);
});

test('external links open in a new tab with safe rel', () => {
  const html = renderMarkdown('[site](https://example.com)');
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noreferrer noopener"/);
});

test('relative links stay in the preview window', () => {
  const html = renderMarkdown('[doc](./doc.md)');
  assert.match(html, /href="\.\/doc\.md"/);
  assert.doesNotMatch(html, /target="_blank"/);
});

test('renders blockquote and hr', () => {
  assert.match(renderMarkdown('> quoted'), /<blockquote>[\s\S]*quoted[\s\S]*<\/blockquote>/);
  assert.match(renderMarkdown('---'), /<hr\s*\/?>/);
});

test('SECURITY: raw HTML is escaped, <script> never passes through', () => {
  const html = renderMarkdown('<script>alert(1)</script>');
  assert.doesNotMatch(html, /<script>/);
});

test('SECURITY: inline html in a heading is not emitted as a tag', () => {
  const html = renderMarkdown('# <img src=x onerror=alert(1)>');
  assert.doesNotMatch(html, /<img src=x onerror/);
});

test('escapeHtml escapes the dangerous entities', () => {
  const out = escapeHtml(`<>&"`);
  assert.doesNotMatch(out, /[<>]/);
  assert.match(out, /&lt;/);
  assert.match(out, /&gt;/);
  assert.match(out, /&amp;/);
  assert.match(out, /&quot;/);
});

test('paragraphs wrap plain text', () => {
  assert.match(renderMarkdown('just words'), /<p>just words<\/p>/);
});

test('linkify turns a bare URL into a link', () => {
  assert.match(renderMarkdown('see https://example.com now'), /<a[^>]*href="https:\/\/example\.com"/);
});

test('rewrites local image srcs to notepad:// protocol when filePath is given', () => {
  const html = renderMarkdown('![alt](./image.png)', { filePath: '/Users/me/notes/doc.md' });
  assert.match(html, /src="notepad:\/\/local\?path=/);
  assert.match(html, /%2FUsers%2Fme%2Fnotes%2Fimage\.png/);
});

test('leaves remote image srcs unchanged', () => {
  const html = renderMarkdown('![alt](https://example.com/image.png)', { filePath: '/Users/me/notes/doc.md' });
  assert.match(html, /src="https:\/\/example\.com\/image\.png"/);
});

test('SECURITY: blocks local images that escape the markdown directory', () => {
  const { resolveSafeLocalImage } = require('../renderer/markdown.js');
  assert.equal(resolveSafeLocalImage('/Users/me/notes/doc.md', '/etc/passwd'), null);
  assert.equal(resolveSafeLocalImage('/Users/me/notes/doc.md', '../../etc/passwd'), null);
  assert.equal(resolveSafeLocalImage('/Users/me/notes/doc.md', './ok.png'), '/Users/me/notes/ok.png');
  // Escaped absolute path under the same tree is allowed.
  assert.equal(resolveSafeLocalImage('/Users/me/notes/doc.md', '/Users/me/notes/img/a.png'), '/Users/me/notes/img/a.png');
});

test('SECURITY: escaped image src is emptied in rendered HTML', () => {
  const html = renderMarkdown('![x](/etc/passwd)', { filePath: '/Users/me/notes/doc.md' });
  assert.doesNotMatch(html, /etc\/passwd/);
  assert.match(html, /src=""/);
});
