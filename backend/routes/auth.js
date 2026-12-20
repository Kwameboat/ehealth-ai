const express = require('express');
const { db } = require('../db');
const bcrypt = require('bcryptjs');
const { uuid, now, flushDb } = require('../db/init');
const { signUserToken, requireUserAuth } = require('../middleware/userAuth');
const { issueDeviceKey } = require('../services/deviceKeys');
const { ensureRouteDatabase } = require('../middleware/requestDb');
const { creditPoints } = require('../services/points');
const { getSignupBonus } = require('../services/settings');
const { normalizePhone, cleanDevice } = require('../services/phone');

const router = express.Router();

router.use((req, res, next) => ensureRouteDatabase(req, res, next, 20_000));

async function sanitizeUser(row) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone || null,
    pointsBalance: row.points_balance,
    isActive: !!row.is_active,
    createdAt: row.created_at,
    consentRequired: require('../services/privacy').needsConsent(row),
    consentAcceptedBefore: Boolean(row.consent_version),
    ...await require('../services/homeVisits').roleInfoForUser(row.id),
  };
}

/** A "remembered phone" key for this account (see services/deviceKeys.js). Never fails the request. */
async function deviceKeyFor(req, user) {
  try {
    return await issueDeviceKey(user, req.body?.deviceKeys, cleanDevice(req.body?.device));
  } catch (e) {
    console.warn('[device-key]', e.message);
    return null;
  }
}

router.post('/register', async (req, res) => {
  try {
    const { email, password, fullName, consent, phone, device } = req.body || {};
    const normalizedEmail = (email || '').trim().toLowerCase();
    if (!normalizedEmail || !password || password.length < 6) {
      return res.status(400).json({ error: { message: 'Email and password (min 6 chars) required' } });
    }
    const phoneDigits = normalizePhone(phone);
    if (!phoneDigits) {
      return res.status(400).json({
        error: { message: 'Enter your phone number, e.g. 024 123 4567', field: 'phone' },
      });
    }

    const existing = await db.get('SELECT id FROM users WHERE email = ?', normalizedEmail);
    if (existing) {
      return res.status(409).json({ error: { message: 'Email already registered' } });
    }
    const phoneTaken = await db.get('SELECT id FROM users WHERE phone = ?', phoneDigits);
    if (phoneTaken) {
      return res.status(409).json({
        error: { message: 'This phone number is already linked to an account. Sign in instead.', field: 'phone' },
      });
    }

    const id = uuid();
    const hash = await bcrypt.hash(password, 10);
    const bonus = getSignupBonus();
    const ts = now();

    await db.run(`INSERT INTO users (id, email, password_hash, full_name, phone, signup_device, last_device, points_balance, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`, id, normalizedEmail, hash, fullName || null, phoneDigits, cleanDevice(device), cleanDevice(device), 0, ts, ts);

    if (bonus > 0) {
      await creditPoints(id, bonus, 'signup_bonus', `Welcome bonus: ${bonus} points`);
    }
    // New app versions send the patient's consent with sign-up; older ones ask right after.
    if (consent && consent.accepted) {
      await require('../services/privacy').recordConsent(id, consent, req, 'signup');
    }

    const user = await db.get('SELECT * FROM users WHERE id = ?', id);
    const token = signUserToken(user);
    flushDb();
    res.status(201).json({ token, user: await sanitizeUser(user), deviceKey: await deviceKeyFor(req, user) });
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { email, password, device } = req.body || {};
    const normalizedEmail = (email || '').trim().toLowerCase();
    const user = await db.get('SELECT * FROM users WHERE email = ?', normalizedEmail);

    if (!user || !(await bcrypt.compare(password || '', user.password_hash))) {
      return res.status(401).json({ error: { message: 'Invalid email or password' } });
    }
    if (!user.is_active) {
      return res.status(403).json({ error: { message: 'Account is disabled. Contact support.' } });
    }

    if (cleanDevice(device)) {
      await db.run('UPDATE users SET last_device = ? WHERE id = ?', cleanDevice(device), user.id);
    }
    const token = signUserToken(user);
    res.json({ token, user: await sanitizeUser(user), deviceKey: await deviceKeyFor(req, user) });
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

// ---- Forgot password (see services/passwordReset.js) ----
function resetFailed(res, e) {
  if (e && e.code && e.status) return res.status(e.status).json({ error: { message: e.message, code: e.code } });
  console.error('[password-reset]', e);
  return res.status(500).json({ error: { message: 'Could not reset the password. Try again.' } });
}

router.post('/password/forgot', async (req, res) => {
  try {
    const identifier = String(req.body?.identifier || req.body?.email || req.body?.phone || '').trim();
    if (!identifier) return res.status(400).json({ error: { message: 'Enter your email or phone number.' } });
    res.json(await require('../services/passwordReset').requestCode(identifier));
  } catch (e) {
    resetFailed(res, e);
  }
});

router.post('/password/verify', async (req, res) => {
  try {
    await require('../services/passwordReset').checkCode(req.body?.identifier, req.body?.code);
    res.json({ ok: true });
  } catch (e) {
    resetFailed(res, e);
  }
});

router.post('/password/reset', async (req, res) => {
  try {
    const { identifier, code, newPassword } = req.body || {};
    const user = await require('../services/passwordReset').resetPassword(identifier, code, newPassword);
    res.json({ ok: true, token: signUserToken(user), user: await sanitizeUser(user), deviceKey: await deviceKeyFor(req, user) });
  } catch (e) {
    resetFailed(res, e);
  }
});

// Remembered phone: a new password with no code, on a phone that signed in to the account before.
router.post('/password/device-check', async (req, res) => {
  try {
    const { identifier, deviceKeys } = req.body || {};
    res.json({ ok: true, remembered: await require('../services/passwordReset').deviceCanReset(identifier, deviceKeys) });
  } catch (e) {
    resetFailed(res, e);
  }
});

router.post('/password/device-reset', async (req, res) => {
  try {
    const { identifier, deviceKeys, newPassword } = req.body || {};
    const user = await require('../services/passwordReset').deviceResetPassword(identifier, deviceKeys, newPassword);
    res.json({ ok: true, token: signUserToken(user), user: await sanitizeUser(user), deviceKey: await deviceKeyFor(req, user) });
  } catch (e) {
    resetFailed(res, e);
  }
});

// The app calls this when it opens signed in: keeps this phone remembered (or remembers it now).
router.post('/device-key', requireUserAuth, async (req, res) => {
  try {
    const user = await db.get('SELECT * FROM users WHERE id = ?', req.userId);
    if (!user) return res.status(404).json({ error: { message: 'Account not found' } });
    res.json({ ok: true, deviceKey: await deviceKeyFor(req, user) });
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

module.exports = router;
