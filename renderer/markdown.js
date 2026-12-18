'use strict';

// Markdown → HTML for the live preview pane, backed by markdown-it (full CommonMark
// + GFM: tables, nested lists, task checkboxes) with highlight.js for fenced code.
//
// Security: markdown-it is configured with `html: false`, so any raw HTML in the
// source (e.g. <script>) is escaped and rendered inert — no separate sanitizer needed.
// linkify is on for bare URLs; link targets are constrained by a custom renderer rule.
// Local images are rewritten to notepad:// only when the resolved path stays under
// the markdown file's directory (no absolute escape, no .. out of root).

const MarkdownIt = require('markdown-it');
const taskLists = require('markdown-it-task-lists');
const { escapeHtml } = require('./textops.js');

// highlight.js core + only the languages QuickNib supports, instead of the full
// build (~190 grammars). Keys mirror languages.js.
const hljs = require('highlight.js/lib/core');
for (const [name, mod] of Object.entries({
  javascript: require('highlight.js/lib/languages/javascript'),
  typescript: require('highlight.js/lib/languages/typescript'),
  python: require('highlight.js/lib/languages/python'),
  json: require('highlight.js/lib/languages/json'),
  xml: require('highlight.js/lib/languages/xml'),
  css: require('highlight.js/lib/languages/css'),
  markdown: require('highlight.js/lib/languages/markdown'),
  yaml: require('highlight.js/lib/languages/yaml'),
  sql: require('highlight.js/lib/languages/sql'),
  java: require('highlight.js/lib/languages/java'),
  cpp: require('highlight.js/lib/languages/cpp'),
  rust: require('highlight.js/lib/languages/rust'),
  go: require('highlight.js/lib/languages/go'),
  php: require('highlight.js/lib/languages/php'),
  bash: require('highlight.js/lib/languages/bash'),
  plaintext: require('highlight.js/lib/languages/plaintext'),
})) {
  hljs.registerLanguage(name, mod.default || mod);
}
hljs.registerAliases(['html', 'htm', 'svg'], { languageName: 'xml' });
hljs.registerAliases(['js', 'jsx'], { languageName: 'javascript' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['sh', 'shell', 'zsh'], { languageName: 'bash' });
hljs.registerAliases(['py'], { languageName: 'python' });
hljs.registerAliases(['md'], { languageName: 'markdown' });
hljs.registerAliases(['c', 'h', 'hpp'], { languageName: 'cpp' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['text', 'txt'], { languageName: 'plaintext' });

// Minimal path helpers so this module stays bundlable for the browser renderer.
function dirname(p) {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i <= 0 ? '' : p.slice(0, i);
}

function resolve(base, rel) {
  if (!base) return rel;
  if (rel.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(rel)) return rel;
  const isAbs = /^[\\/]/.test(base) || /^[a-zA-Z]:[\\/]/.test(base);
  const segs = base.replace(/[\\/]+$/, '').split(/[\\/]/).concat(rel.replace(/^[\\/]+/, '').split(/[\\/]/));
  const out = [];
  for (const seg of segs) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length) out.pop();
      continue;
    }
    out.push(seg);
  }
  // Preserve drive letter on Windows-style bases.
  if (/^[a-zA-Z]:$/.test(base.slice(0, 2)) && !/^[a-zA-Z]:/.test(out[0] || '')) {
    return base.slice(0, 2) + '/' + out.join('/');
  }
  return (isAbs && !/^[a-zA-Z]:/.test(out[0] || '') ? '/' : '') + out.join('/');
}

// True if `candidate` is the same as `root` or a file/dir under it.
function isUnderRoot(root, candidate) {
  if (!root || !candidate) return false;
  const normRoot = root.replace(/[\\/]+$/, '');
  const normCand = candidate.replace(/[\\/]+$/, '');
  if (normCand === normRoot) return true;
  const prefix = normRoot + '/';
  const prefixWin = normRoot + '\\';
  return normCand.startsWith(prefix) || normCand.startsWith(prefixWin);
}

// Resolve a local image path relative to the markdown file. Returns an absolute
// path only when it stays under the markdown file's directory; otherwise null.
function resolveSafeLocalImage(mdFilePath, src) {
  if (!mdFilePath || !src || typeof src !== 'string') return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return null; // remote / scheme — caller leaves alone
  const base = dirname(mdFilePath);
  if (!base) return null;
  // Reject absolute paths that are not under the markdown directory.
  if (src.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(src)) {
    return isUnderRoot(base, src) ? src : null;
  }
  // Reject path segments that climb above base (resolve collapses .. but we re-check).
  const resolved = resolve(base, src);
  if (!isUnderRoot(base, resolved)) return null;
  return resolved;
}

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
    return escapeHtml(code);
  }
}

const md = new MarkdownIt({
  html: false, // do NOT allow raw HTML — this is the XSS guard
  linkify: true, // turn bare URLs into links
  breaks: false,
  highlight: (code, lang) => `<pre class="hljs"><code>${highlight(code, lang)}</code></pre>`,
}).use(taskLists, { enabled: true, label: true });

// Constrain link hrefs to safe schemes; drop javascript:/data: links to inert spans.
// Allows http(s), mailto, anchors, and relative paths, but not protocol-relative // URLs.
const SAFE_LINK = /^(https?:|mailto:|#|\/[^/]|\.)/i;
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
    const trimmed = href.trim();
    if (!SAFE_LINK.test(trimmed)) {
      token.attrs[hrefIdx][1] = ''; // neutralize unsafe scheme
    } else if (/^(https?:|mailto:)/i.test(trimmed)) {
      // Only open external links in a new tab.
      token.attrSet('target', '_blank');
      token.attrSet('rel', 'noreferrer noopener');
    }
  }
  return defaultLinkOpen(tokens, idx, options, env, self);
};

// Rewrite local image srcs to notepad:// only when path is under the md file's dir.
const defaultImageRender =
  md.renderer.rules.image ||
  function (tokens, idx, options, env, self) {
    return self.renderToken(tokens, idx, options);
  };
md.renderer.rules.image = function (tokens, idx, options, env, self) {
  const token = tokens[idx];
  const srcIdx = token.attrIndex('src');
  if (srcIdx >= 0 && env && env.filePath) {
    const src = token.attrs[srcIdx][1] || '';
    if (src && !/^[a-z][a-z0-9+.-]*:/i.test(src)) {
      const safe = resolveSafeLocalImage(env.filePath, src);
      if (safe) {
        token.attrs[srcIdx][1] = 'notepad://local?path=' + encodeURIComponent(safe);
      } else {
        // Block escape attempts: empty src so the image fails closed.
        token.attrs[srcIdx][1] = '';
      }
    }
  }
  return defaultImageRender(tokens, idx, options, env, self);
};

function renderMarkdown(src, env) {
  return md.render(src || '', env || {});
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    renderMarkdown,
    escapeHtml,
    resolveSafeLocalImage,
    isUnderRoot,
    dirname,
    resolve,
  };
}
