'use strict';

// Shift+Cmd+Delete = Delete Note. The page must catch this itself: Chromium
// runs Cmd+Delete as a text edit ("delete to line start") in the editor and
// then treats the key as used, so the menu accelerator never fires.
function isDeleteNoteShortcut(e) {
  return (
    !!e &&
    (e.key === 'Backspace' || e.key === 'Delete') &&
    !!e.metaKey &&
    !!e.shiftKey &&
    !e.altKey &&
    !e.ctrlKey
  );
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { isDeleteNoteShortcut };
}
