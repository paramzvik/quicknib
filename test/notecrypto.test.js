'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const nc = require('../notecrypto.js');

const KEY = crypto.randomBytes(32);

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'qn-crypto-'));
}

// Fake safeStorage: reversible, tagged so we can tell it was used.
function fakeWrapper({ available = true } = {}) {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (s) => Buffer.from('WRAP:' + s, 'utf8'),
    decryptString: (b) => {
      const s = b.toString('utf8');
      if (!s.startsWith('WRAP:')) throw new Error('bad wrap');
      return s.slice(5);
    },
  };
}

// ---- encrypt / decrypt ----

test('round-trips text', () => {
  const text = 'ACH routing 123\nline two';
  assert.equal(nc.decryptToText(nc.encryptText(text, KEY), KEY), text);
});

test('round-trips empty string', () => {
  assert.equal(nc.decryptToText(nc.encryptText('', KEY), KEY), '');
});

test('round-trips unicode and emoji', () => {
  const text = 'å ü 日本語 🔐 \u0000 nul';
  assert.equal(nc.decryptToText(nc.encryptText(text, KEY), KEY), text);
});

test('null/undefined text encrypts as empty', () => {
  assert.equal(nc.decryptToText(nc.encryptText(null, KEY), KEY), '');
  assert.equal(nc.decryptToText(nc.encryptText(undefined, KEY), KEY), '');
});

test('ciphertext does not contain the plaintext', () => {
  const buf = nc.encryptText('super secret phrase', KEY);
  assert.ok(!buf.toString('latin1').includes('super secret phrase'));
});

test('same text encrypts differently each time (random IV)', () => {
  assert.notDeepEqual(nc.encryptText('x', KEY), nc.encryptText('x', KEY));
});

test('isEncrypted detects header, rejects plaintext and short buffers', () => {
  assert.equal(nc.isEncrypted(nc.encryptText('a', KEY)), true);
  assert.equal(nc.isEncrypted(Buffer.from('hello')), false);
  assert.equal(nc.isEncrypted(nc.MAGIC), false); // header only, truncated
  assert.equal(nc.isEncrypted('not a buffer'), false);
});

test('legacy plaintext passes through decrypt', () => {
  assert.equal(nc.decryptToText(Buffer.from('plain note'), KEY), 'plain note');
});

test('tampered ciphertext throws, never returns garbage', () => {
  const buf = nc.encryptText('secret', KEY);
  buf[buf.length - 1] ^= 0xff;
  assert.throws(() => nc.decryptToText(buf, KEY));
});

test('tampered auth tag throws', () => {
  const buf = nc.encryptText('secret', KEY);
  buf[nc.MAGIC.length + 12] ^= 0x01;
  assert.throws(() => nc.decryptToText(buf, KEY));
});

test('wrong key throws', () => {
  const buf = nc.encryptText('secret', KEY);
  assert.throws(() => nc.decryptToText(buf, crypto.randomBytes(32)));
});

test('rejects a malformed key', () => {
  assert.throws(() => nc.encryptText('x', Buffer.alloc(16)), /32-byte/);
  assert.throws(() => nc.encryptText('x', 'not-a-buffer'), /32-byte/);
});

// ---- key management ----

test('loadOrCreateKey creates a wrapped key, then reloads the same key', () => {
  const dir = tmpDir();
  const keyFile = path.join(dir, 'notes.key');
  const wrapper = fakeWrapper();
  const k1 = nc.loadOrCreateKey({ keyFile, wrapper });
  assert.equal(k1.length, 32);
  const raw = fs.readFileSync(keyFile, 'utf8');
  assert.ok(raw.startsWith('WRAP:'), 'key must be stored wrapped');
  assert.equal(fs.statSync(keyFile).mode & 0o777, 0o600);
  const k2 = nc.loadOrCreateKey({ keyFile, wrapper });
  assert.deepEqual(k1, k2);
});

test('loadOrCreateKey throws when Keychain encryption is unavailable', () => {
  const dir = tmpDir();
  assert.throws(
    () => nc.loadOrCreateKey({ keyFile: path.join(dir, 'k'), wrapper: fakeWrapper({ available: false }) }),
    /not available/
  );
  assert.equal(fs.existsSync(path.join(dir, 'k')), false);
});

test('loadOrCreateKey refuses a new key when encrypted notes exist without one', () => {
  const dir = tmpDir();
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(scratch);
  fs.writeFileSync(path.join(scratch, 'a.txt'), nc.encryptText('old', KEY));
  const keyFile = path.join(dir, 'notes.key');
  assert.throws(
    () => nc.loadOrCreateKey({ keyFile, wrapper: fakeWrapper(), encryptedDataDirs: [scratch] }),
    /missing but encrypted notes exist/
  );
  assert.equal(fs.existsSync(keyFile), false);
});

test('loadOrCreateKey refuses a new key when an encrypted session file exists', () => {
  const dir = tmpDir();
  const sessionFile = path.join(dir, 'session.json');
  fs.writeFileSync(sessionFile, nc.encryptText('{}', KEY));
  assert.throws(() =>
    nc.loadOrCreateKey({ keyFile: path.join(dir, 'k'), wrapper: fakeWrapper(), encryptedDataFiles: [sessionFile] })
  );
});

test('loadOrCreateKey is fine with plaintext notes and missing dirs/files', () => {
  const dir = tmpDir();
  const scratch = path.join(dir, 'scratch');
  fs.mkdirSync(scratch);
  fs.writeFileSync(path.join(scratch, 'a.txt'), 'legacy plaintext');
  const key = nc.loadOrCreateKey({
    keyFile: path.join(dir, 'k'),
    wrapper: fakeWrapper(),
    encryptedDataDirs: [scratch, path.join(dir, 'nope')],
    encryptedDataFiles: [path.join(dir, 'missing.json')],
  });
  assert.equal(key.length, 32);
});

test('loadOrCreateKey throws on a corrupt key file', () => {
  const dir = tmpDir();
  const keyFile = path.join(dir, 'k');
  fs.writeFileSync(keyFile, 'WRAP:abcd'); // 2 bytes, not 32
  assert.throws(() => nc.loadOrCreateKey({ keyFile, wrapper: fakeWrapper() }), /32-byte/);
});

// ---- file IO ----

test('writeEncryptedFile then readEncryptedFile round-trips, file is 0600 and not plaintext', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'Untitled 1.txt');
  await nc.writeEncryptedFile(f, 'hello world', KEY);
  assert.ok(!fs.readFileSync(f, 'utf8').includes('hello world'));
  assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  assert.equal(await nc.readEncryptedFile(f, KEY), 'hello world');
  assert.deepEqual(fs.readdirSync(dir), ['Untitled 1.txt'], 'no temp files left behind');
});

test('writeEncryptedFileSync overwrites an existing plaintext file', () => {
  const dir = tmpDir();
  const f = path.join(dir, 'n.txt');
  fs.writeFileSync(f, 'old plain');
  nc.writeEncryptedFileSync(f, 'new', KEY);
  assert.ok(nc.isEncrypted(fs.readFileSync(f)));
  assert.equal(nc.decryptToText(fs.readFileSync(f), KEY), 'new');
});

test('writeEncryptedFile into a missing directory rejects and leaves no temp file', async () => {
  const dir = tmpDir();
  await assert.rejects(nc.writeEncryptedFile(path.join(dir, 'nope', 'x.txt'), 'a', KEY));
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('readEncryptedFile reads legacy plaintext', async () => {
  const dir = tmpDir();
  const f = path.join(dir, 'legacy.txt');
  fs.writeFileSync(f, 'legacy');
  assert.equal(await nc.readEncryptedFile(f, KEY), 'legacy');
});

// ---- migration ----

test('migrateDirSync encrypts plaintext, skips encrypted, keeps content', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'ACH Details.txt'), 'acct 42');
  fs.writeFileSync(path.join(dir, 'Untitled 11.txt'), ''); // empty note
  fs.writeFileSync(path.join(dir, 'done.txt'), nc.encryptText('already', KEY));
  const r = nc.migrateDirSync(dir, KEY);
  assert.equal(r.encrypted, 2);
  assert.equal(r.alreadyEncrypted, 1);
  assert.deepEqual(r.failed, []);
  for (const [name, text] of [['ACH Details.txt', 'acct 42'], ['Untitled 11.txt', ''], ['done.txt', 'already']]) {
    const buf = fs.readFileSync(path.join(dir, name));
    assert.ok(nc.isEncrypted(buf), name);
    assert.equal(nc.decryptToText(buf, KEY), text);
  }
});

test('migrateDirSync is idempotent', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
  nc.migrateDirSync(dir, KEY);
  const r = nc.migrateDirSync(dir, KEY);
  assert.equal(r.encrypted, 0);
  assert.equal(r.alreadyEncrypted, 1);
});

test('migrateDirSync removes crash leftovers but keeps user files that merely end in .tmp', () => {
  const dir = tmpDir();
  const leftover = `a.txt.qntmp-${crypto.randomUUID()}`;
  fs.writeFileSync(path.join(dir, leftover), 'partial');
  fs.writeFileSync(path.join(dir, 'notes.tmp'), 'user note');
  nc.migrateDirSync(dir, KEY);
  assert.equal(fs.existsSync(path.join(dir, leftover)), false);
  assert.equal(nc.decryptToText(fs.readFileSync(path.join(dir, 'notes.tmp')), KEY), 'user note');
});

test('migrateDirSync skips dotfiles and subdirectories', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, '.DS_Store'), 'finder junk');
  fs.mkdirSync(path.join(dir, 'sub'));
  const r = nc.migrateDirSync(dir, KEY);
  assert.equal(r.encrypted, 0);
  assert.equal(fs.readFileSync(path.join(dir, '.DS_Store'), 'utf8'), 'finder junk');
});

test('migrateDirSync on a missing directory is a no-op', () => {
  const r = nc.migrateDirSync(path.join(tmpDir(), 'missing'), KEY);
  assert.deepEqual(r, { encrypted: 0, alreadyEncrypted: 0, failed: [] });
});

test('migrateDirSync reports unreadable files and continues', { skip: process.getuid && process.getuid() === 0 }, () => {
  const dir = tmpDir();
  const locked = path.join(dir, 'locked.txt');
  fs.writeFileSync(locked, 'x');
  fs.chmodSync(locked, 0o000);
  fs.writeFileSync(path.join(dir, 'ok.txt'), 'ok');
  try {
    const r = nc.migrateDirSync(dir, KEY);
    assert.equal(r.encrypted, 1);
    assert.equal(r.failed.length, 1);
    assert.equal(r.failed[0].file, locked);
  } finally {
    fs.chmodSync(locked, 0o600);
  }
});
