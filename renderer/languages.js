'use strict';

// Extension → CodeMirror language. Pure logic, unit-tested in test/languages.test.js.
// Lazy imports of the language packages happen in editor.js; here we only map an
// extension to a { name, loader } descriptor so this module stays pure and testable
// (loaders are referenced by key, resolved to real CM extensions at editor build time).

// Map of language key → human display name. Keys match loader keys in editor.js.
const LANGUAGES = {
  javascript: 'JavaScript',
  typescript: 'TypeScript',
  jsx: 'JavaScript (JSX)',
  tsx: 'TypeScript (TSX)',
  python: 'Python',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  markdown: 'Markdown',
  xml: 'XML',
  yaml: 'YAML',
  sql: 'SQL',
  java: 'Java',
  cpp: 'C/C++',
  rust: 'Rust',
  go: 'Go',
  php: 'PHP',
  shell: 'Shell',
  plaintext: 'Plain Text',
};

// Extension (lowercase, no dot) → language key.
const EXT_TO_LANG = {
  js: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  ts: 'typescript',
  jsx: 'jsx',
  tsx: 'tsx',
  py: 'python',
  pyw: 'python',
  json: 'json',
  jsonc: 'json',
  html: 'html',
  htm: 'html',
  xhtml: 'html',
  css: 'css',
  md: 'markdown',
  markdown: 'markdown',
  xml: 'xml',
  svg: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  sql: 'sql',
  java: 'java',
  c: 'cpp',
  h: 'cpp',
  cpp: 'cpp',
  cc: 'cpp',
  cxx: 'cpp',
  hpp: 'cpp',
  hh: 'cpp',
  rs: 'rust',
  go: 'go',
  php: 'php',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
};

// Return the language key for a file path/name. Case-insensitive.
// No extension, unknown extension, dotfile with no ext → 'plaintext'.
function languageForPath(filePathOrName) {
  if (!filePathOrName || typeof filePathOrName !== 'string') return 'plaintext';
  const base = filePathOrName.split(/[\\/]/).pop();
  const dot = base.lastIndexOf('.');
  // No dot, or leading-dot dotfile with nothing after (e.g. ".bashrc" -> "bashrc")
  if (dot <= 0) {
    // Special-case a few common dotfiles that are really shell.
    const lower = base.toLowerCase();
    if (lower === '.bashrc' || lower === '.zshrc' || lower === '.profile') return 'shell';
    return 'plaintext';
  }
  const ext = base.slice(dot + 1).toLowerCase();
  return EXT_TO_LANG[ext] || 'plaintext';
}

// Human-readable name for a language key.
function displayName(langKey) {
  return LANGUAGES[langKey] || 'Plain Text';
}

// CommonJS export for Node tests; also attached to window for the bundled renderer.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { languageForPath, displayName, LANGUAGES, EXT_TO_LANG };
}
