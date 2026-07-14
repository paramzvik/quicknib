'use strict';

// Pure text transforms + stats. No DOM, no CM — trivially unit-testable.

// Convert all line endings in `content` to the target style ('LF' | 'CRLF').
function convertLineEndings(content, target) {
  // Normalize everything to LF first (handles CRLF and lone CR), then expand if needed.
  const lf = (content || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  return target === 'CRLF' ? lf.replace(/\n/g, '\r\n') : lf;
}

// Remove trailing spaces/tabs from every line. Preserves the line-ending style.
function trimTrailingWhitespace(content) {
  if (!content) return content;
  // Split on newline but keep CRLF intact by trimming only [ \t]+ before the break.
  return content.replace(/[ \t]+(\r?\n|$)/g, '$1');
}

// Full document stats: characters (incl. newlines), words, lines.
function textStats(content) {
  const s = content || '';
  const chars = s.length;
  const words = (s.match(/\S+/g) || []).length;
  // A document always has at least 1 line; count newlines + 1.
  const lines = s === '' ? 1 : s.split('\n').length;
  return { chars, words, lines };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { convertLineEndings, trimTrailingWhitespace, textStats };
}
