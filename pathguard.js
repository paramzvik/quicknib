'use strict';

// Path containment for the app:// protocol handler. Pure, so it is unit-testable
// without pulling Electron into the test process.

const path = require('path');

// Resolve a URL pathname against `root`. Returns an absolute path inside `root`,
// or null if the request is malformed or escapes the root.
function resolveUnderRoot(root, urlPathname) {
  if (typeof root !== 'string' || !root || typeof urlPathname !== 'string') return null;

  let rel;
  try {
    rel = decodeURIComponent(urlPathname);
  } catch {
    return null; // malformed percent-encoding, e.g. "%"
  }
  if (rel.includes('\0')) return null;

  rel = rel.replace(/^[/\\]+/, '');
  if (!rel) return null;

  const normalizedRoot = path.resolve(root);
  const resolved = path.resolve(normalizedRoot, rel);
  if (!resolved.startsWith(normalizedRoot + path.sep)) return null;
  return resolved;
}

module.exports = { resolveUnderRoot };
