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

// ---- markdown formatting (selection-aware toggles) ------------------------
// All return { from, to, insert, selFrom, selTo }: replace text[from..to] with
// `insert`; the resulting selection spans [selFrom, selTo] in the new document.

// Toggle an inline wrap (bold '**' or italic '*') around a selection.
// Idempotent: applying twice on the same span returns the original text.
function toggleWrap(text, from, to, marker) {
  const mlen = marker.length;
  const isStar = marker === '*'; // single-star italic must not match a '**' fence
  const selected = text.slice(from, to);

  // Markers sit immediately OUTSIDE the selection -> strip them.
  let outside = text.slice(from - mlen, from) === marker && text.slice(to, to + mlen) === marker;
  if (outside && isStar && (text[from - mlen - 1] === '*' || text[to + mlen] === '*')) {
    outside = false; // the surrounding stars are actually bold, not italic
  }
  if (outside) {
    return { from: from - mlen, to: to + mlen, insert: selected, selFrom: from - mlen, selTo: from - mlen + selected.length };
  }

  // Markers sit INSIDE the selection -> strip them.
  let inside = selected.length >= 2 * mlen && selected.startsWith(marker) && selected.endsWith(marker);
  if (inside && isStar && (selected[1] === '*' || selected[selected.length - 2] === '*')) {
    inside = false; // '**x**' selected whole: bold, not italic
  }
  if (inside) {
    const inner = selected.slice(mlen, selected.length - mlen);
    return { from, to, insert: inner, selFrom: from, selTo: from + inner.length };
  }

  // Otherwise wrap. Empty selection -> park the cursor between the markers.
  const insert = marker + selected + marker;
  if (from === to) return { from, to, insert, selFrom: from + mlen, selTo: from + mlen };
  return { from, to, insert, selFrom: from + mlen, selTo: to + mlen };
}

function lineStartAt(text, pos) {
  if (pos <= 0) return 0;
  return text.lastIndexOf('\n', pos - 1) + 1;
}
function lineEndAt(text, pos) {
  const nl = text.indexOf('\n', pos);
  return nl === -1 ? text.length : nl;
}

const BULLET_RE = /^(\s*)- /;
const NUMBER_RE = /^(\s*)\d+\. /;
const isBlank = (l) => /^\s*$/.test(l);

// Toggle a list prefix ('bullet' -> '- ', 'number' -> '1. ') across the lines
// touched by [from, to]. If every non-blank line already has the prefix, remove
// it; otherwise add it (normalizing a mixed block), leaving blank lines alone.
function toggleListPrefix(text, from, to, kind) {
  const blockStart = lineStartAt(text, from);
  const endRef = to > from ? to - 1 : to; // don't pull in the next line at a boundary
  const blockEnd = lineEndAt(text, endRef);
  const lines = text.slice(blockStart, blockEnd).split('\n');
  const re = kind === 'number' ? NUMBER_RE : BULLET_RE;

  const nonBlank = lines.filter((l) => !isBlank(l));
  const allPrefixed = nonBlank.length > 0 && nonBlank.every((l) => re.test(l));

  let out;
  if (allPrefixed) {
    out = lines.map((l) => l.replace(re, '$1'));
  } else if (kind === 'number') {
    let n = 1;
    out = lines.map((l) => (isBlank(l) ? l : l.replace(NUMBER_RE, '$1').replace(/^(\s*)/, `$1${n++}. `)));
  } else {
    out = lines.map((l) => (isBlank(l) || BULLET_RE.test(l) ? l : l.replace(/^(\s*)/, '$1- ')));
  }

  const insert = out.join('\n');
  return { from: blockStart, to: blockEnd, insert, selFrom: blockStart, selTo: blockStart + insert.length };
}

// Given the text of the line the cursor is on, decide what pressing Enter should
// do for list auto-continuation. Returns:
//   { insert: '\n<prefix>' } to start the next item,
//   { clear: n }             to delete the empty item's n-char prefix, or
//   null                     when it isn't a list line.
const LIST_LINE_RE = /^(\s*)([-*+]|\d+[.)])\s(\[[ xX]\]\s)?(.*)$/;

function listContinuation(line) {
  const m = line.match(LIST_LINE_RE);
  if (!m) return null;
  const [, indent, marker, checkbox = '', content] = m;
  if (content.trim() === '') return { clear: line.length }; // empty item -> stop the list
  let nextMarker = marker;
  const num = marker.match(/^(\d+)([.)])$/);
  if (num) nextMarker = `${parseInt(num[1], 10) + 1}${num[2]}`;
  const nextCheckbox = checkbox ? '[ ] ' : '';
  return { insert: `\n${indent}${nextMarker} ${nextCheckbox}` };
}

// Toggle a task checkbox on a single line. Checked <-> unchecked; a plain line or
// a plain bullet gains an unchecked box. Indentation preserved.
function toggleCheckbox(line) {
  const checked = line.match(/^(\s*)([-*+]) \[([ xX])\] (.*)$/);
  if (checked) {
    const box = checked[3] === ' ' ? 'x' : ' ';
    return `${checked[1]}${checked[2]} [${box}] ${checked[4]}`;
  }
  const bullet = line.match(/^(\s*)([-*+]) (.*)$/);
  if (bullet) return `${bullet[1]}${bullet[2]} [ ] ${bullet[3]}`;
  const plain = line.match(/^(\s*)(.*)$/);
  return `${plain[1]}- [ ] ${plain[2]}`;
}

// Toggle the Nth (0-based) task checkbox found in `text`. Used when a checkbox is
// clicked in the preview. Returns { from, to, insert } for the single state char,
// or null if there is no Nth checkbox.
function toggleNthCheckbox(text, n) {
  const re = /(?:^|\n)(?:\s*[-*+] )\[([ xX])\]/g;
  let m;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (i === n) {
      const boxCharPos = m.index + m[0].length - 2; // the char between [ and ]
      return { from: boxCharPos, to: boxCharPos + 1, insert: m[1] === ' ' ? 'x' : ' ' };
    }
    i++;
  }
  return null;
}

// Prepare content for writing to disk: optional trim + EOL conversion.
function contentForDisk(content, { eol = 'LF', trim = false } = {}) {
  let out = content == null ? '' : String(content);
  if (trim) out = trimTrailingWhitespace(out);
  out = convertLineEndings(out, eol === 'CRLF' ? 'CRLF' : 'LF');
  return out;
}

// HTML entity escape. Shared so Quick Open does not pull in the markdown chunk.
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => HTML_ESCAPES[c]);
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
    toggleWrap,
    toggleListPrefix,
    listContinuation,
    toggleCheckbox,
    toggleNthCheckbox,
    escapeHtml,
  };
}
