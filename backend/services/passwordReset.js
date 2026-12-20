/**
 * "Forgot password?" for patients and health workers.
 *
 *  1. The person enters their email or phone number. If an account matches, a 6-digit code
 *     goes to the account's email address (when email is set up, see services/email.js) and
 *     to its phone by SMS or WhatsApp (when set up), valid 15 minutes.
 *     The answer is the same whether or not an account exists.
 *  2. They enter the code and a new password. Five wrong codes and that code stops working.
 *     Success signs them in, and signs the account out on every other phone.
 *
 * When neither email nor SMS/WhatsApp is set up, support
 * can make a one-time code in the admin dashboard (8 letters/numbers, valid 24 hours) and
 * give it to them after checking who they are.
 *
 * Codes are stored only as keyed hashes (HMAC-SHA256), never as the code itself.
 */
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { uuid, now } = require('../db/init');
const { normalizePhone } = require('./phone');
const { getJwtSecret } = require('./runtimeSecrets');

const SMS_CODE_MINUTES = 15;
const ADMIN_CODE_HOURS = 24;
const MAX_ATTEMPTS = 5;
const MAX_CODES_PER_HOUR = 3;
const MIN_PASSWORD = 6;
// No 0/O, 1/I/L: easy to read out over the phone.
const ADMIN_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

class ResetError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function hashCode(resetId, code) {
  return crypto.createHmac('sha256', getJwtSecret()).update(`${resetId}:${code}`).digest('hex');
}

function cleanCode(code) {
  return String(code || '').toUpperCase().replace(/[\s-]/g, '');
}

function maskPhone(digits) {
  const d = String(digits || '');
  return d.length > 4 ? `+${d.slice(0, 3)} ••• ••${d.slice(-3)}` : '';
}

async function findAccount(identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) return null;
  if (raw.includes('@')) return db.get('SELECT * FROM users WHERE email = ?', raw.toLowerCase());
  const phone = normalizePhone(raw);
  return phone ? db.get('SELECT * FROM users WHERE phone = ?', phone) : null;
}

async function createReset(userId, code, channel, createdBy, expiresMs) {
  const id = uuid();
  const ts = now();
  // A new code replaces the old ones.
  await db.run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', ts, userId);
  await db.run(
    `INSERT INTO password_resets (id, user_id, code_hash, channel, attempts, expires_at, used_at, created_by, created_at)
     VALUES (?, ?, ?, ?, 0, ?, NULL, ?, ?)`,
    id,
    userId,
    hashCode(id, cleanCode(code)),
    channel,
    new Date(Date.now() + expiresMs).toISOString(),
    createdBy,
    ts
  );
  return id;
}

/** Where codes can go right now: 'email' and/or 'phone'. */
function codeChannels() {
  const out = [];
  if (require('./email').emailProvider()) out.push('email');
  if (require('./sms').textChannels().length > 0) out.push('phone');
  return out;
}

async function deliverCode(identifier) {
  const channels = codeChannels();
  const user = await findAccount(identifier);
  if (!user || !Number(user.is_active) || !channels.length) return;
  const toEmail = channels.includes('email') && String(user.email || '').includes('@');
  const toPhone = channels.includes('phone') && !!user.phone;
  if (!toEmail && !toPhone) return;

  const hourAgo = new Date(Date.now() - 3600 * 1000).toISOString();
  const recent = await db.get(
    "SELECT COUNT(*) AS c FROM password_resets WHERE user_id = ? AND created_by = 'self' AND created_at >= ?",
    user.id,
    hourAgo
  );
  if (recent.c >= MAX_CODES_PER_HOUR) return;

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const resetId = await createReset(user.id, code, toEmail ? 'email' : 'sms', 'self', SMS_CODE_MINUTES * 60 * 1000);
  const sends = [];
  if (toEmail) {
    const { sendEmail, resetCodeEmail } = require('./email');
    const firstName = String(user.full_name || '').trim().split(/\s+/)[0] || '';
    sends.push(sendEmail(user.email, resetCodeEmail({ name: firstName, code, minutes: SMS_CODE_MINUTES })));
  }
  if (toPhone) {
    sends.push(
      require('./sms').sendText(
        user.phone,
        `Your eHealth AI password reset code is ${code}. It expires in ${SMS_CODE_MINUTES} minutes. Do not share it with anyone.`
      )
    );
  }
  const results = await Promise.all(sends);
  const sent = results.filter((r) => r.ok).map((r) => r.channel);
  for (const r of results) if (!r.ok) console.warn('[password-reset] code not delivered:', r.error);
  if (sent.length) {
    await db.run('UPDATE password_resets SET channel = ? WHERE id = ?', sent.join('+'), resetId);
  } else {
    await db.run('UPDATE password_resets SET used_at = ? WHERE id = ?', now(), resetId);
  }
}

/** Step 1. Never says whether an account exists. */
async function requestCode(identifier) {
  const channels = codeChannels();
  const canSend = channels.length > 0;
  const where =
    channels.length === 2 ? 'its email address and phone number' : channels[0] === 'email' ? 'its email address' : 'its phone number';
  const answer = {
    ok: true,
    canSend,
    channels,
    message: canSend
      ? `If an account matches, a 6-digit code has been sent to ${where}. It works for 15 minutes.${
          channels.includes('email') ? ' If you cannot find the email, look in your spam or junk folder.' : ''
        }`
      : 'Reset codes cannot be sent right now. Contact eHealth AI support: they can give you a reset code after checking it is you.',
  };
  // Looked up and sent in the background: the reply takes the same time either way.
  deliverCode(identifier).catch((err) => console.warn('[password-reset] could not send a code:', err.message));
  return answer;
}

/** The person's live reset, if the code matches. Wrong codes count against it. */
async function checkCode(identifier, code) {
  const fail = new ResetError('That code is wrong or has expired. Ask for a new code.', 'BAD_CODE');
  const user = await findAccount(identifier);
  const clean = cleanCode(code);
  if (!user || !clean) throw fail;
  const rows = await db.all(
    'SELECT * FROM password_resets WHERE user_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 3',
    user.id,
    now()
  );
  const live = rows.filter((r) => Number(r.attempts) < MAX_ATTEMPTS);
  if (!live.length) {
    if (rows.length) throw new ResetError('Too many wrong codes. Ask for a new code.', 'TOO_MANY_ATTEMPTS', 429);
    throw fail;
  }
  for (const r of live) {
    const want = Buffer.from(r.code_hash, 'hex');
    const got = Buffer.from(hashCode(r.id, clean), 'hex');
    if (want.length === got.length && crypto.timingSafeEqual(want, got)) return { user, reset: r };
  }
  for (const r of live) await db.run('UPDATE password_resets SET attempts = attempts + 1 WHERE id = ?', r.id);
  throw fail;
}

/** Step 2. Returns the updated user row; the caller signs them in. */
async function resetPassword(identifier, code, newPassword) {
  const pw = String(newPassword || '');
  if (pw.length < MIN_PASSWORD) {
    throw new ResetError(`The new password must be at least ${MIN_PASSWORD} characters.`, 'WEAK_PASSWORD');
  }
  const { user, reset } = await checkCode(identifier, code);
  return setNewPassword(user, pw, reset.id);
}

/**
 * Saves the new password, signs the account out everywhere (which also stops every
 * remembered-phone key), and tells the person. With resetId, that code is used up exactly once.
 */
async function setNewPassword(user, pw, resetId) {
  const hash = await bcrypt.hash(pw, 10);
  const ts = now();
  const used = await db.tx(async (t) => {
    if (resetId) {
      // Only one use, even if two requests arrive together.
      const claim = await t.run('UPDATE password_resets SET used_at = ? WHERE id = ? AND used_at IS NULL', ts, resetId);
      if (!claim.changes) return false;
    }
    await t.run(
      'UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 0) + 1, updated_at = ? WHERE id = ?',
      hash,
      ts,
      user.id
    );
    await t.run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', ts, user.id);
    return true;
  });
  if (!used) throw new ResetError('That code has already been used. Ask for a new code.', 'BAD_CODE');
  require('../middleware/userAuth').forgetUserAuth(user.id);
  try {
    await require('./notifications').notifyUser(user.id, {
      kind: 'security',
      title: 'Your password was changed',
      body: 'You reset your eHealth AI password and were signed out on other phones. If this was not you, contact support at once.',
    });
  } catch {
    /* the reset still worked */
  }
  return db.get('SELECT * FROM users WHERE id = ?', user.id);
}

const NOT_REMEMBERED = () =>
  new ResetError(
    'This phone is not remembered for that account. Ask for a code instead.',
    'DEVICE_NOT_REMEMBERED'
  );

/** Can this phone reset this account's password without a code? */
async function deviceCanReset(identifier, deviceKeys) {
  const user = await findAccount(identifier);
  return !!(user && (await require('./deviceKeys').usableKey(user, deviceKeys)));
}

/** Remembered phone: a new password with no code. Returns the updated user row. */
async function deviceResetPassword(identifier, deviceKeys, newPassword) {
  const pw = String(newPassword || '');
  if (pw.length < MIN_PASSWORD) {
    throw new ResetError(`The new password must be at least ${MIN_PASSWORD} characters.`, 'WEAK_PASSWORD');
  }
  const user = await findAccount(identifier);
  const row = user && (await require('./deviceKeys').usableKey(user, deviceKeys));
  if (!row) throw NOT_REMEMBERED();
  // The key is spent with this change: setNewPassword bumps the account's version, which stops it.
  const claim = await db.run(
    'UPDATE device_reset_keys SET last_used_at = ?, tv = -1 WHERE id = ? AND tv = ?',
    now(),
    row.id,
    row.tv
  );
  if (!claim.changes) throw NOT_REMEMBERED();
  return setNewPassword(user, pw, null);
}

/** Support: a one-time code to read out to a patient who has proved who they are. */
async function adminCreateCode(userId, adminUsername) {
  const user = await db.get('SELECT id, email, phone, full_name, is_active FROM users WHERE id = ?', userId);
  if (!user) throw new ResetError('Patient not found', 'NOT_FOUND', 404);
  let code = '';
  for (let i = 0; i < 8; i += 1) code += ADMIN_ALPHABET[crypto.randomInt(0, ADMIN_ALPHABET.length)];
  await createReset(user.id, code, 'admin', `admin:${adminUsername || 'admin'}`, ADMIN_CODE_HOURS * 3600 * 1000);
  return {
    code: `${code.slice(0, 4)}-${code.slice(4)}`,
    expiresInHours: ADMIN_CODE_HOURS,
    signInWith: user.email || (user.phone ? `+${user.phone}` : ''),
    phoneMasked: maskPhone(user.phone),
    isActive: !!Number(user.is_active),
  };
}

module.exports = {
  requestCode,
  checkCode,
  resetPassword,
  deviceCanReset,
  deviceResetPassword,
  adminCreateCode,
  ResetError,
  cleanCode,
};
