const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb, uuid, now, flushDb } = require('../db/init');
const { signUserToken } = require('../middleware/userAuth');
const { ensureRouteDatabase } = require('../middleware/requestDb');
const { creditPoints } = require('../services/points');
const { getSignupBonus } = require('../services/settings');
const { normalizePhone, cleanDevice } = require('../services/phone');

const router = express.Router();

router.use((req, res, next) => ensureRouteDatabase(req, res, next, 20_000));

function sanitizeUser(row) {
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
    ...require('../services/homeVisits').roleInfoForUser(row.id),
  };
}

router.post('/register', (req, res) => {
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

    const existing = getDb().prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (existing) {
      return res.status(409).json({ error: { message: 'Email already registered' } });
    }
    const phoneTaken = getDb().prepare('SELECT id FROM users WHERE phone = ?').get(phoneDigits);
    if (phoneTaken) {
      return res.status(409).json({
        error: { message: 'This phone number is already linked to an account. Sign in instead.', field: 'phone' },
      });
    }

    const id = uuid();
    const hash = bcrypt.hashSync(password, 10);
    const bonus = getSignupBonus();
    const ts = now();

    getDb()
      .prepare(
        `INSERT INTO users (id, email, password_hash, full_name, phone, signup_device, last_device, points_balance, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, normalizedEmail, hash, fullName || null, phoneDigits, cleanDevice(device), cleanDevice(device), 0, ts, ts);

    if (bonus > 0) {
      creditPoints(id, bonus, 'signup_bonus', `Welcome bonus: ${bonus} points`);
    }
    // New app versions send the patient's consent with sign-up; older ones ask right after.
    if (consent && consent.accepted) {
      require('../services/privacy').recordConsent(id, consent, req, 'signup');
    }

    const user = getDb().prepare('SELECT * FROM users WHERE id = ?').get(id);
    const token = signUserToken(user);
    flushDb();
    res.status(201).json({ token, user: sanitizeUser(user) });
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

router.post('/login', (req, res) => {
  try {
    const { email, password, device } = req.body || {};
    const normalizedEmail = (email || '').trim().toLowerCase();
    const user = getDb().prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);

    if (!user || !bcrypt.compareSync(password || '', user.password_hash)) {
      return res.status(401).json({ error: { message: 'Invalid email or password' } });
    }
    if (!user.is_active) {
      return res.status(403).json({ error: { message: 'Account is disabled. Contact support.' } });
    }

    if (cleanDevice(device)) {
      getDb().prepare('UPDATE users SET last_device = ? WHERE id = ?').run(cleanDevice(device), user.id);
    }
    const token = signUserToken(user);
    res.json({ token, user: sanitizeUser(user) });
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

module.exports = router;
