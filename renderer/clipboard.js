'use strict';

// Pure clipboard-item helpers. No DOM, no CM — trivially unit-testable.

// Find the first pasted file item that's an image, or null if none.
function pickImageItem(items) {
  if (!items) return null;
  for (const item of items) {
    if (item && item.kind === 'file' && typeof item.type === 'string' && item.type.startsWith('image/')) {
      return item;
    }
  }
  return null;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { pickImageItem };
}
