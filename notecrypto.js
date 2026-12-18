'use strict';

// At-rest encryption for QuickNib's own notes (scratch files + session.json).
// Pure Node: the Keychain-backed key wrapping (Electron safeStorage) is injected,
// so everything here is unit-testable without Electron.
//
// File format: MAGIC (8 bytes) | IV (12) | AUTH TAG (16) | AES-256-GCM ciphertext.
// Anything without MAGIC is legacy plaintext and is read as UTF-8.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAGIC = Buffer.from('QNENC01\n', 'utf8');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const HEADER_BYTES = MAGIC.length + IV_BYTES + TAG_BYTES;
const TMP_RE = /\.qntmp-[0-9a-f-]{36}$/;

function tmpPathFor(filePath) {
  return `${filePath}.qntmp-${crypto.randomUUID()}`;
}

function isEncrypted(buf) {
  return Buffer.isBuffer(buf) && buf.length >= HEADER_BYTES && buf.subarray(0, MAGIC.length).equals(MAGIC);
}

function assertKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new Error('notecrypto: key must be a 32-byte Buffer');
  }
}

function encryptText(text, key) {
  assertKey(key);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(String(text ?? ''), 'utf8'), cipher.final()]);
  return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

// Returns the UTF-8 text. Legacy plaintext passes through unchanged.
// Throws if an encrypted buffer was tampered with or the key is wrong:
// callers must never fall back to treating such a file as plaintext.
function decryptToText(buf, key) {
  if (!isEncrypted(buf)) return Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf ?? '');
  assertKey(key);
  const iv = buf.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
  const tag = buf.subarray(MAGIC.length + IV_BYTES, HEADER_BYTES);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buf.subarray(HEADER_BYTES)), decipher.final()]).toString('utf8');
}

// ---- key management -----------------------------------------------------

function dirHasEncryptedFiles(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return false;
  }
  return names.some((name) => {
    try {
      const fd = fs.openSync(path.join(dir, name), 'r');
      try {
        const head = Buffer.alloc(MAGIC.length);
        fs.readSync(fd, head, 0, MAGIC.length, 0);
        return head.equals(MAGIC);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return false;
    }
  });
}

// Loads the note key, wrapped by `wrapper` ({ isEncryptionAvailable, encryptString,
// decryptString } — Electron's safeStorage). Creates one on first run.
// Refuses to mint a new key while encrypted notes exist: a fresh key would make
// them unreadable and later autosaves would overwrite them.
function loadOrCreateKey({ keyFile, wrapper, encryptedDataDirs = [], encryptedDataFiles = [] }) {
  if (!wrapper || !wrapper.isEncryptionAvailable()) {
    throw new Error('Keychain encryption is not available on this Mac.');
  }
  if (fs.existsSync(keyFile)) {
    const hex = wrapper.decryptString(fs.readFileSync(keyFile));
    const key = Buffer.from(hex, 'hex');
    assertKey(key);
    return key;
  }
  const orphaned =
    encryptedDataDirs.some(dirHasEncryptedFiles) ||
    encryptedDataFiles.some((f) => {
      try {
        return isEncrypted(fs.readFileSync(f));
      } catch {
        return false;
      }
    });
  if (orphaned) {
    throw new Error(
      `The note key (${keyFile}) is missing but encrypted notes exist. ` +
        'Not creating a new key, so those notes are left untouched.'
    );
  }
  const key = crypto.randomBytes(KEY_BYTES);
  fs.mkdirSync(path.dirname(keyFile), { recursive: true });
  fs.writeFileSync(keyFile, wrapper.encryptString(key.toString('hex')), { mode: 0o600 });
  return key;
}

// ---- file IO --------------------------------------------------------------

// Write via temp file + rename so a crash never leaves a half-written note.
function writeEncryptedFileSync(filePath, text, key) {
  const tmp = tmpPathFor(filePath);
  try {
    fs.writeFileSync(tmp, encryptText(text, key), { mode: 0o600 });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* already gone */
    }
    throw err;
  }
}

async function writeEncryptedFile(filePath, text, key) {
  const fsp = fs.promises;
  const tmp = tmpPathFor(filePath);
  try {
    await fsp.writeFile(tmp, encryptText(text, key), { mode: 0o600 });
    await fsp.rename(tmp, filePath);
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    throw err;
  }
}

async function readEncryptedFile(filePath, key) {
  return decryptToText(await fs.promises.readFile(filePath), key);
}

// Encrypt every legacy plaintext file in `dir` in place. Each file is verified
// (decrypts back to the original) before it replaces the plaintext, and the
// rename is atomic, so a crash leaves each file either old-plaintext or
// new-encrypted, both of which read correctly. Returns counts.
function migrateDirSync(dir, key) {
  const result = { encrypted: 0, alreadyEncrypted: 0, failed: [] };
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return result;
  }
  for (const name of names) {
    const filePath = path.join(dir, name);
    if (name.startsWith('.')) continue; // .DS_Store and friends
    if (TMP_RE.test(name)) {
      // Leftover from a crashed write: it was never renamed into place.
      try {
        fs.unlinkSync(filePath);
      } catch {
        /* ignore */
      }
      continue;
    }
    try {
      if (!fs.statSync(filePath).isFile()) continue;
      const buf = fs.readFileSync(filePath);
      if (isEncrypted(buf)) {
        result.alreadyEncrypted++;
        continue;
      }
      const text = buf.toString('utf8');
      if (decryptToText(encryptText(text, key), key) !== text) throw new Error('verify failed');
      writeEncryptedFileSync(filePath, text, key);
      result.encrypted++;
    } catch (err) {
      result.failed.push({ file: filePath, error: err.message });
    }
  }
  return result;
}

module.exports = {
  MAGIC,
  isEncrypted,
  encryptText,
  decryptToText,
  loadOrCreateKey,
  writeEncryptedFile,
  writeEncryptedFileSync,
  readEncryptedFile,
  migrateDirSync,
};
