/**
 * "Remembered phone" password reset.
 *
 * Each time someone signs in (or opens the app while signed in), the phone gets a secret
 * device key. Later, on that same phone, "Forgot password?" lets them choose a new password
 * with no code: the key proves it is a phone they signed in on before.
 *
 * - A key only works for the account it was made for, and only on the phone that holds it.
 * - Keys are stored only as keyed hashes (HMAC-SHA256).
 * - Any password change (here, by code, in Account, by support) signs the account out
 *   everywhere and stops every older key: a lost phone cannot be used to take the account back.
 * - A key stops working 180 days after the phone last opened the app signed in, and when the
 *   account is suspended or deleted.
 */
const crypto = require('crypto');
const { db } = require('../db');
const { uuid, now } = require('../db/init');
const { getJwtSecret } = require('./runtimeSecrets');

const KEY_DAYS = 180;
const MAX_KEYS_PER_USER = 10;
const MAX_KEYS_FROM_PHONE = 5;

async function ensureDeviceKeyTable() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS device_reset_keys (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      tv INTEGER NOT NULL DEFAULT 0,
      device TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_used_at TEXT
    )
  `);
  await db.exec('CREATE INDEX IF NOT EXISTS idx_device_reset_keys_user ON device_reset_keys(user_id)');
}

function hashSecret(id, secret) {
  return crypto.createHmac('sha256', getJwtSecret()).update(`device:${id}:${secret}`).digest('hex');
}

function parseKeys(keys) {
  const list = Array.isArray(keys) ? keys : keys ? [keys] : [];
  const out = [];
  for (const k of list.slice(0, MAX_KEYS_FROM_PHONE)) {
    const m = /^([0-9a-f-]{36})\.([A-Za-z0-9_-]{40,60})$/.exec(String(k || ''));
    if (m) out.push({ id: m[1], secret: m[2], key: m[0] });
  }
  return out;
}

function sameHash(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** The phone's key row for this account, if one of its keys matches (expiry and version not checked). */
async function matchingRow(userId, keys) {
  for (const k of parseKeys(keys)) {
    const row = await db.get('SELECT * FROM device_reset_keys WHERE id = ? AND user_id = ?', k.id, userId);
    if (row && sameHash(row.key_hash, hashSecret(k.id, k.secret))) return { row, key: k.key };
  }
  return null;
}

function expiry() {
  return new Date(Date.now() + KEY_DAYS * 86400 * 1000).toISOString();
}

/**
 * Called after the person proved who they are (password, reset code, or a valid session).
 * Keeps this phone's key for the account fresh, or makes a new one. Returns the key to store.
 */
async function issueDeviceKey(user, keysFromPhone, device) {
  if (!user || !user.id) return null;
  const tv = Number(user.token_version) || 0;
  const ts = now();
  const found = await matchingRow(user.id, keysFromPhone);
  // A key spent on a reset (tv -1) is never brought back: the phone gets a new one.
  if (found && Number(found.row.tv) !== -1) {
    await db.run(
      'UPDATE device_reset_keys SET tv = ?, expires_at = ?, last_used_at = ?, device = COALESCE(?, device) WHERE id = ?',
      tv,
      expiry(),
      ts,
      device || null,
      found.row.id
    );
    return found.key;
  }
  const id = uuid();
  const secret = crypto.randomBytes(32).toString('base64url');
  await db.run(
    `INSERT INTO device_reset_keys (id, user_id, key_hash, tv, device, expires_at, created_at, last_used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    user.id,
    hashSecret(id, secret),
    tv,
    device || null,
    expiry(),
    ts,
    ts
  );
  // Tidy up: drop expired or stopped keys, keep the newest few.
  await db.run('DELETE FROM device_reset_keys WHERE user_id = ? AND (expires_at <= ? OR tv <> ?)', user.id, ts, tv);
  const rows = await db.all('SELECT id FROM device_reset_keys WHERE user_id = ? ORDER BY last_used_at DESC', user.id);
  for (const r of rows.slice(MAX_KEYS_PER_USER)) await db.run('DELETE FROM device_reset_keys WHERE id = ?', r.id);
  return `${id}.${secret}`;
}

/** The key row that lets this phone reset this account's password now, or null. */
async function usableKey(user, keysFromPhone) {
  if (!user || !Number(user.is_active)) return null;
  const found = await matchingRow(user.id, keysFromPhone);
  if (!found) return null;
  const { row } = found;
  if (Number(row.tv) !== (Number(user.token_version) || 0)) return null;
  if (String(row.expires_at) <= now()) return null;
  return row;
}

async function deleteDeviceKeysForUser(userId) {
  await db.run('DELETE FROM device_reset_keys WHERE user_id = ?', userId);
}

module.exports = { ensureDeviceKeyTable, issueDeviceKey, usableKey, deleteDeviceKeysForUser, KEY_DAYS };
