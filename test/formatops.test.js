'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const {
  toggleWrap,
  toggleListPrefix,
  listContinuation,
  toggleCheckbox,
  toggleNthCheckbox,
} = require('../renderer/textops.js');

// Apply a {from,to,insert,selFrom,selTo} result to `text`, returning the new
// document and the substring the new selection covers (or cursor pos if empty).
function apply(text, r) {
  const out = text.slice(0, r.from) + r.insert + text.slice(r.to);
  return {
    out,
    selected: out.slice(r.selFrom, r.selTo),
    collapsed: r.selFrom === r.selTo,
    cursor: r.selFrom,
  };
}

// ---- toggleWrap: bold (**) ----

test('bold wraps a plain selection', () => {
  const r = apply('hello world', toggleWrap('hello world', 6, 11, '**'));
  assert.strictEqual(r.out, 'hello **world**');
  assert.strictEqual(r.selected, 'world');
});

test('bold on empty selection inserts markers with cursor between', () => {
  const r = apply('', toggleWrap('', 0, 0, '**'));
  assert.strictEqual(r.out, '****');
  assert.ok(r.collapsed);
  assert.strictEqual(r.cursor, 2);
});

test('bold unwraps when markers are just outside the selection', () => {
  const r = apply('hello **world**', toggleWrap('hello **world**', 8, 13, '**'));
  assert.strictEqual(r.out, 'hello world');
  assert.strictEqual(r.selected, 'world');
});

test('bold unwraps when markers are inside the selection', () => {
  const r = apply('**world**', toggleWrap('**world**', 0, 9, '**'));
  assert.strictEqual(r.out, 'world');
  assert.strictEqual(r.selected, 'world');
});

test('bold toggle is idempotent (wrap then unwrap returns original)', () => {
  const w = apply('word', toggleWrap('word', 0, 4, '**'));
  assert.strictEqual(w.out, '**word**');
  // Re-select the inner word [2,6] in the wrapped text and unwrap.
  const un = apply(w.out, toggleWrap(w.out, 2, 6, '**'));
  assert.strictEqual(un.out, 'word');
});

// ---- toggleWrap: italic (*) with **-guard ----

test('italic wraps a plain selection', () => {
  const r = apply('a', toggleWrap('a', 0, 1, '*'));
  assert.strictEqual(r.out, '*a*');
  assert.strictEqual(r.selected, 'a');
});

test('italic unwraps single-star markers outside selection', () => {
  const r = apply('*a*', toggleWrap('*a*', 1, 2, '*'));
  assert.strictEqual(r.out, 'a');
  assert.strictEqual(r.selected, 'a');
});

test('italic does NOT unwrap when the surrounding stars are bold (**)', () => {
  // 'a' inside **a**: single-star guard must treat this as NOT italic-wrapped,
  // so it wraps instead -> ***a***
  const r = apply('**a**', toggleWrap('**a**', 2, 3, '*'));
  assert.strictEqual(r.out, '***a***');
  assert.strictEqual(r.selected, 'a');
});

test('italic does NOT strip bold markers inside the selection', () => {
  const r = apply('**a**', toggleWrap('**a**', 0, 5, '*'));
  assert.strictEqual(r.out, '***a***');
});

// ---- toggleListPrefix: bullets ----

test('bullet adds "- " to a single line', () => {
  const r = apply('foo', toggleListPrefix('foo', 0, 3, 'bullet'));
  assert.strictEqual(r.out, '- foo');
});

test('bullet adds "- " to every selected line', () => {
  const t = 'a\nb\nc';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'bullet'));
  assert.strictEqual(r.out, '- a\n- b\n- c');
});

test('bullet removes prefix when every line already has it', () => {
  const t = '- a\n- b';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'bullet'));
  assert.strictEqual(r.out, 'a\nb');
});

test('bullet normalizes a mixed block (adds only where missing)', () => {
  const t = '- a\nb';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'bullet'));
  assert.strictEqual(r.out, '- a\n- b');
});

test('bullet preserves leading indentation', () => {
  const t = '  a';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'bullet'));
  assert.strictEqual(r.out, '  - a');
});

test('bullet leaves blank lines untouched', () => {
  const t = 'a\n\nb';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'bullet'));
  assert.strictEqual(r.out, '- a\n\n- b');
});

test('bullet on a selection ending at a line start does not touch the next line', () => {
  const t = 'a\nb';
  const r = apply(t, toggleListPrefix(t, 0, 2, 'bullet')); // 'a\n' selected
  assert.strictEqual(r.out, '- a\nb');
});

// ---- toggleListPrefix: numbered ----

test('number adds sequential prefixes', () => {
  const t = 'a\nb\nc';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'number'));
  assert.strictEqual(r.out, '1. a\n2. b\n3. c');
});

test('number removes prefixes when every line is numbered', () => {
  const t = '1. a\n2. b';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'number'));
  assert.strictEqual(r.out, 'a\nb');
});

test('number renumbers a mixed block', () => {
  const t = '1. a\nb';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'number'));
  assert.strictEqual(r.out, '1. a\n2. b');
});

test('number skips blank lines when numbering', () => {
  const t = 'a\n\nb';
  const r = apply(t, toggleListPrefix(t, 0, t.length, 'number'));
  assert.strictEqual(r.out, '1. a\n\n2. b');
});

// ---- listContinuation (auto-continue lists on Enter) ----

test('continues an unordered bullet', () => {
  assert.deepStrictEqual(listContinuation('- milk'), { insert: '\n- ' });
});

test('continues a bullet preserving indentation', () => {
  assert.deepStrictEqual(listContinuation('  - milk'), { insert: '\n  - ' });
});

test('continues a * bullet', () => {
  assert.deepStrictEqual(listContinuation('* a'), { insert: '\n* ' });
});

test('increments an ordered item', () => {
  assert.deepStrictEqual(listContinuation('1. a'), { insert: '\n2. ' });
  assert.deepStrictEqual(listContinuation('3. a'), { insert: '\n4. ' });
});

test('increments an ordered item with ) separator', () => {
  assert.deepStrictEqual(listContinuation('1) a'), { insert: '\n2) ' });
});

test('continues a checkbox item as a fresh unchecked box', () => {
  assert.deepStrictEqual(listContinuation('- [ ] task'), { insert: '\n- [ ] ' });
  assert.deepStrictEqual(listContinuation('- [x] task'), { insert: '\n- [ ] ' });
});

test('clears an empty bullet (whole prefix) on Enter', () => {
  assert.deepStrictEqual(listContinuation('- '), { clear: 2 });
  assert.deepStrictEqual(listContinuation('  - '), { clear: 4 });
});

test('clears an empty checkbox item on Enter', () => {
  assert.deepStrictEqual(listContinuation('- [ ] '), { clear: 6 });
});

test('returns null for non-list lines', () => {
  assert.strictEqual(listContinuation('plain text'), null);
  assert.strictEqual(listContinuation(''), null);
  assert.strictEqual(listContinuation('---'), null); // horizontal rule, no space
  assert.strictEqual(listContinuation('  hello'), null);
});

// ---- toggleCheckbox (per-line) ----

test('toggles an unchecked box to checked', () => {
  assert.strictEqual(toggleCheckbox('- [ ] task'), '- [x] task');
});

test('toggles a checked box to unchecked', () => {
  assert.strictEqual(toggleCheckbox('- [x] task'), '- [ ] task');
  assert.strictEqual(toggleCheckbox('- [X] task'), '- [ ] task');
});

test('adds a checkbox to an existing bullet', () => {
  assert.strictEqual(toggleCheckbox('- task'), '- [ ] task');
});

test('turns a plain line into a checkbox item', () => {
  assert.strictEqual(toggleCheckbox('plain'), '- [ ] plain');
});

test('preserves indentation when adding a checkbox', () => {
  assert.strictEqual(toggleCheckbox('  - sub'), '  - [ ] sub');
  assert.strictEqual(toggleCheckbox('  plain'), '  - [ ] plain');
});

test('turns an empty line into an empty checkbox', () => {
  assert.strictEqual(toggleCheckbox(''), '- [ ] ');
});

// ---- toggleNthCheckbox (preview click -> source) ----

test('toggles the first checkbox in the source', () => {
  const text = '- [ ] a\n- [x] b';
  const r = toggleNthCheckbox(text, 0);
  const out = text.slice(0, r.from) + r.insert + text.slice(r.to);
  assert.strictEqual(out, '- [x] a\n- [x] b');
});

test('toggles the second checkbox in the source', () => {
  const text = '- [ ] a\n- [x] b';
  const r = toggleNthCheckbox(text, 1);
  const out = text.slice(0, r.from) + r.insert + text.slice(r.to);
  assert.strictEqual(out, '- [ ] a\n- [ ] b');
});

test('toggleNthCheckbox returns null when index out of range', () => {
  assert.strictEqual(toggleNthCheckbox('- [ ] a', 5), null);
});
