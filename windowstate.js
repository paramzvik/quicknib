'use strict';

// Pure window/lock decisions, kept out of main.js so they are unit-testable.

const LOCK_AFTER_MS = 5 * 60 * 1000;

// What the global shortcut / tray click should do.
// Hide only when QuickNib is the window the user is looking at (visible AND
// focused). A window that is open but behind another app, on another Space, or
// behind a full-screen app is "visible" to Electron yet unseen by the user;
// hiding it there made the first press look like it did nothing.
function toggleAction({ exists, visible, minimized, focused }) {
  if (!exists) return 'show';
  if (visible && !minimized && focused) return 'hide';
  return 'show';
}

// Whether the window must be locked before showing content.
// `inactiveSince` is when QuickNib last stopped being in front (hidden or lost
// focus); null while it is in front.
function shouldLock({ unlocked, inactiveSince, now, timeoutMs = LOCK_AFTER_MS }) {
  if (!unlocked) return true;
  if (inactiveSince == null) return false;
  return now - inactiveSince >= timeoutMs;
}

module.exports = { LOCK_AFTER_MS, toggleAction, shouldLock };
