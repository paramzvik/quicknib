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

// ---- case transforms (selection-aware callers pass the selected slice) ----

function toUpperCase(s) {
  return (s || '').toUpperCase();
}

function toLowerCase(s) {
  return (s || '').toLowerCase();
}

// Title Case: capitalize the first letter of each whitespace-separated word.
function toTitleCase(s) {
  return (s || '').replace(/\S+/g, (word) => {
    // Keep all-caps acronyms short (2–5 chars) as-is; otherwise title-case.
    if (word.length <= 5 && word === word.toUpperCase() && /[A-Z]/.test(word)) {
      return word;
    }
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });
}

// Invert case of each letter; non-letters unchanged.
function invertCase(s) {
  return (s || '')
    .split('')
    .map((ch) => {
      const up = ch.toUpperCase();
      const lo = ch.toLowerCase();
      if (ch === up && ch !== lo) return lo;
      if (ch === lo && ch !== up) return up;
      return ch;
    })
    .join('');
}

// Pretty-print JSON. Returns { ok, text, error }.
// On success, `text` is formatted with 2-space indent. On failure, original is not modified.
function formatJson(content) {
  const raw = content == null ? '' : String(content);
  try {
    const parsed = JSON.parse(raw);
    return { ok: true, text: JSON.stringify(parsed, null, 2) + '\n', error: null };
  } catch (err) {
    return { ok: false, text: raw, error: err.message || String(err) };
  }
}

// Prepare content for writing to disk: optional trim + EOL conversion.
function contentForDisk(content, { eol = 'LF', trim = false } = {}) {
  let out = content == null ? '' : String(content);
  if (trim) out = trimTrailingWhitespace(out);
  out = convertLineEndings(out, eol === 'CRLF' ? 'CRLF' : 'LF');
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    convertLineEndings,
    trimTrailingWhitespace,
    textStats,
    toUpperCase,
    toLowerCase,
    toTitleCase,
    invertCase,
    formatJson,
    contentForDisk,
  };
}
