'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { LOCK_AFTER_MS, toggleAction, shouldLock } = require('../windowstate.js');

// ---- toggleAction ----

test('no window yet: show', () => {
  assert.equal(toggleAction({ exists: false }), 'show');
});

test('visible and focused: hide', () => {
  assert.equal(toggleAction({ exists: true, visible: true, minimized: false, focused: true }), 'hide');
});

test('visible but behind another app / other Space / full-screen app: show (regression)', () => {
  assert.equal(toggleAction({ exists: true, visible: true, minimized: false, focused: false }), 'show');
});

test('hidden: show', () => {
  assert.equal(toggleAction({ exists: true, visible: false, minimized: false, focused: false }), 'show');
});

test('minimized: show even if Electron still reports focus', () => {
  assert.equal(toggleAction({ exists: true, visible: true, minimized: true, focused: true }), 'show');
});

// ---- shouldLock ----

test('never unlocked: lock', () => {
  assert.equal(shouldLock({ unlocked: false, inactiveSince: null, now: 0 }), true);
});

test('unlocked and in front: stay unlocked', () => {
  assert.equal(shouldLock({ unlocked: true, inactiveSince: null, now: 10 * LOCK_AFTER_MS }), false);
});

test('inactive for less than 5 minutes: stay unlocked', () => {
  assert.equal(shouldLock({ unlocked: true, inactiveSince: 1000, now: 1000 + LOCK_AFTER_MS - 1 }), false);
});

test('inactive for exactly 5 minutes: lock', () => {
  assert.equal(shouldLock({ unlocked: true, inactiveSince: 1000, now: 1000 + LOCK_AFTER_MS }), true);
});

test('inactive for hours: lock', () => {
  assert.equal(shouldLock({ unlocked: true, inactiveSince: 0, now: 3 * 3600 * 1000 }), true);
});

test('clock moved backwards: stay unlocked', () => {
  assert.equal(shouldLock({ unlocked: true, inactiveSince: 5000, now: 1000 }), false);
});

test('custom timeout is honoured', () => {
  assert.equal(shouldLock({ unlocked: true, inactiveSince: 0, now: 50, timeoutMs: 50 }), true);
});

test('lock timeout is 5 minutes', () => {
  assert.equal(LOCK_AFTER_MS, 300000);
});
