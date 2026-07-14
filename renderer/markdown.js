'use strict';

// Markdown → HTML for the live preview pane, backed by markdown-it (full CommonMark
// + GFM: tables, nested lists, task checkboxes) with highlight.js for fenced code.
//
// Security: markdown-it is configured with `html: false`, so any raw HTML in the
// source (e.g. <script>) is escaped and rendered inert — no separate sanitizer needed.
// linkify is on for bare URLs; link targets are constrained by a custom renderer rule.

const MarkdownIt = require('markdown-it');
const taskLists = require('markdown-it-task-lists');
const hljs = require('highlight.js');

// Highlight a fenced code block. Returns the inner HTML for a <pre><code>… wrapper.
function highlight(code, lang) {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      /* fall through to auto/escape */
    }
  }
  try {
    return hljs.highlightAuto(code).value;
  } catch {
    return md.utils.escapeHtml(code);
  }
}

const md = new MarkdownIt({
  html: false, // do NOT allow raw HTML — this is the XSS guard
  linkify: true, // turn bare URLs into links
  breaks: false,
  highlight: (code, lang) => `<pre class="hljs"><code>${highlight(code, lang)}</code></pre>`,
}).use(taskLists, { enabled: true, label: true });

// Constrain link hrefs to safe schemes; drop javascript:/data: links to inert spans.
// (markdown-it already validates links, but we harden the scheme allowlist explicitly.)
const SAFE_LINK = /^(https?:|mailto:|#|\/|\.)/i;
const defaultLinkOpen =
  md.renderer.rules.link_open ||
  function (tokens, idx, options, _env, self) {
    return self.renderToken(tokens, idx, options);
  };
md.renderer.rules.link_open = function (tokens, idx, options, env, self) {
  const token = tokens[idx];
  const hrefIdx = token.attrIndex('href');
  if (hrefIdx >= 0) {
    const href = token.attrs[hrefIdx][1] || '';
    if (!SAFE_LINK.test(href.trim())) {
      token.attrs[hrefIdx][1] = ''; // neutralize unsafe scheme
    }
  }
  // Open external links in a new tab, no referrer.
  token.attrSet('target', '_blank');
  token.attrSet('rel', 'noreferrer noopener');
  return defaultLinkOpen(tokens, idx, options, env, self);
};

function renderMarkdown(src) {
  return md.render(src || '');
}

// Kept for backward compatibility with existing callers/tests.
function escapeHtml(s) {
  return md.utils.escapeHtml(s == null ? '' : String(s));
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { renderMarkdown, escapeHtml };
}
