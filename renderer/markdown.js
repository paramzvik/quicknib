'use strict';

// Minimal, SAFE markdown → HTML renderer for the live preview pane.
// Security: escape ALL HTML first, then apply markdown rules to the escaped text.
// This guarantees any raw HTML (e.g. <script>) in the source is inert.
//
// Supported: headings (#..######), bold, italic, inline code, fenced/indented code
// blocks, unordered + ordered lists, links, images, blockquotes, horizontal rules,
// paragraphs. Deliberately small — this is a notepad preview, not a CommonMark engine.
// ponytail: hand-rolled beats pulling in `marked`; escape-first keeps it safe. If full
// CommonMark fidelity is ever needed, swap this module for `marked` behind renderMarkdown().

function escapeHtml(s) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Inline formatting on an already-escaped line.
function inline(text) {
  // images: ![alt](url)  — only http(s) or data: URLs allowed
  text = text.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (m, alt, url) => {
    if (!/^(https?:|data:image\/)/i.test(url.trim())) return escapeHtml(m);
    return `<img src="${url.trim()}" alt="${alt}" />`;
  });
  // links: [text](url) — only http(s)/mailto allowed, else render literally
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (m, label, url) => {
    if (!/^(https?:|mailto:)/i.test(url.trim())) return m;
    return `<a href="${url.trim()}" target="_blank" rel="noreferrer noopener">${label}</a>`;
  });
  // inline code
  text = text.replace(/`([^`]+)`/g, (m, code) => `<code>${code}</code>`);
  // bold then italic (order matters)
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  text = text.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  text = text.replace(/_([^_]+)_/g, '<em>$1</em>');
  return text;
}

function renderMarkdown(src) {
  const escaped = escapeHtml(src || '');
  const lines = escaped.split('\n');
  const out = [];
  let i = 0;

  // list buffering
  let listType = null; // 'ul' | 'ol'
  const closeList = () => {
    if (listType) {
      out.push(`</${listType}>`);
      listType = null;
    }
  };

  while (i < lines.length) {
    let line = lines[i];

    // fenced code block ``` ... ```
    if (/^```/.test(line.trim())) {
      closeList();
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      out.push(`<pre><code>${buf.join('\n')}</code></pre>`);
      continue;
    }

    // horizontal rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      closeList();
      out.push('<hr />');
      i++;
      continue;
    }

    // heading
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      closeList();
      const level = h[1].length;
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      i++;
      continue;
    }

    // blockquote
    if (/^\s*&gt;\s?/.test(line)) {
      closeList();
      const buf = [];
      while (i < lines.length && /^\s*&gt;\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^\s*&gt;\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${inline(buf.join(' '))}</blockquote>`);
      continue;
    }

    // unordered list item
    if (/^\s*[-*+]\s+/.test(line)) {
      if (listType !== 'ul') {
        closeList();
        out.push('<ul>');
        listType = 'ul';
      }
      out.push(`<li>${inline(line.replace(/^\s*[-*+]\s+/, ''))}</li>`);
      i++;
      continue;
    }

    // ordered list item
    if (/^\s*\d+\.\s+/.test(line)) {
      if (listType !== 'ol') {
        closeList();
        out.push('<ol>');
        listType = 'ol';
      }
      out.push(`<li>${inline(line.replace(/^\s*\d+\.\s+/, ''))}</li>`);
      i++;
      continue;
    }

    // blank line
    if (line.trim() === '') {
      closeList();
      i++;
      continue;
    }

    // paragraph: gather consecutive non-blank, non-special lines
    closeList();
    const para = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^```/.test(lines[i].trim()) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*&gt;\s?/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  closeList();
  return out.join('\n');
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { renderMarkdown, escapeHtml };
}
