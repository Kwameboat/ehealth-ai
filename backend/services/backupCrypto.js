/**
 * Backup file format (encrypted):
 *   "EHBK1" (5 bytes) | salt (16) | iv (12) | auth tag (16) | AES-256-GCM ciphertext of gzip(sqlite db)
 * Key = scrypt(passphrase, salt). Without the passphrase the file cannot be read.
 * Unencrypted local copies are plain gzip(sqlite db).
 */
const crypto = require('crypto');
const zlib = require('zlib');

const MAGIC = Buffer.from('EHBK1');
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function deriveKey(passphrase, salt) {
  return crypto.scryptSync(String(passphrase), salt, 32, SCRYPT);
}

function isEncrypted(buf) {
  return Buffer.isBuffer(buf) && buf.length > 49 && buf.subarray(0, 5).equals(MAGIC);
}

function encryptBackup(plain, passphrase) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const enc = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), enc]);
}

function decryptBackup(buf, passphrase) {
  if (!isEncrypted(buf)) throw new Error('Not an encrypted eHealth backup file');
  if (!passphrase) throw new Error('This backup is encrypted. Set BACKUP_ENCRYPTION_KEY to the passphrase used when it was made.');
  const salt = buf.subarray(5, 21);
  const iv = buf.subarray(21, 33);
  const tag = buf.subarray(33, 49);
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(buf.subarray(49)), decipher.final()]);
  } catch {
    throw new Error('Could not decrypt the backup: wrong passphrase, or the file is damaged.');
  }
}

/** Database bytes → backup file bytes. */
function packBackup(dbBytes, passphrase) {
  const gz = zlib.gzipSync(dbBytes, { level: 9 });
  return passphrase ? encryptBackup(gz, passphrase) : gz;
}

/** Backup file bytes → database bytes. */
function unpackBackup(fileBytes, passphrase) {
  const gz = isEncrypted(fileBytes) ? decryptBackup(fileBytes, passphrase) : fileBytes;
  const db = zlib.gunzipSync(gz);
  if (db.subarray(0, 15).toString('latin1') !== 'SQLite format 3') {
    throw new Error('The backup did not contain a SQLite database');
  }
  return db;
}

module.exports = { packBackup, unpackBackup, isEncrypted, encryptBackup, decryptBackup };
