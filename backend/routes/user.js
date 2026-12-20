const express = require('express');
const { db } = require('../db');
const bcrypt = require('bcryptjs');
const { now, flushDb } = require('../db/init');
const { requireUserAuth, forgetUserAuth, signUserToken } = require('../middleware/userAuth');
const { ensureRouteDatabase } = require('../middleware/requestDb');
const { getAllRules } = require('../services/points');
const { isPointsEnabled } = require('../services/settings');
const privacy = require('../services/privacy');

const router = express.Router();
router.use((req, res, next) => ensureRouteDatabase(req, res, next, 15_000));

async function sanitizeUser(row) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone || null,
    pointsBalance: row.points_balance,
    isActive: !!row.is_active,
    createdAt: row.created_at,
    consentRequired: privacy.needsConsent(row),
    consentAcceptedBefore: Boolean(row.consent_version),
    ...await require('../services/homeVisits').roleInfoForUser(row.id),
  };
}

router.get('/me', requireUserAuth, async (req, res) => {
  const user = await db.get('SELECT * FROM users WHERE id = ?', req.userId);
  if (!user) return res.status(404).json({ error: { message: 'User not found' } });
  res.json({
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      phone: user.phone || null,
      pointsBalance: user.points_balance,
      isActive: !!user.is_active,
      consentRequired: privacy.needsConsent(user),
      consentAcceptedBefore: Boolean(user.consent_version),
      ...await require('../services/homeVisits').roleInfoForUser(user.id),
    },
    pointsEnabled: isPointsEnabled(),
  });
});

router.get('/points/rules', requireUserAuth, async (req, res) => {
  const rules = (await getAllRules())
    .filter((r) => r.is_active)
    .map((r) => ({
      featureKey: r.feature_key,
      featureName: r.feature_name,
      pointsCost: r.points_cost,
      description: r.description,
    }));
  res.json({ rules, pointsEnabled: isPointsEnabled() });
});

router.patch('/me', requireUserAuth, async (req, res) => {
  try {
    const { fullName, email, phone, password, currentPassword } = req.body || {};
    const user = await db.get('SELECT * FROM users WHERE id = ?', req.userId);
    if (!user) return res.status(404).json({ error: { message: 'User not found' } });

    const updates = [];
    const params = [];

    if (fullName !== undefined) {
      updates.push('full_name = ?');
      params.push((fullName || '').trim() || null);
    }

    if (email !== undefined) {
      const normalized = (email || '').trim().toLowerCase();
      if (!normalized || !normalized.includes('@')) {
        return res.status(400).json({ error: { message: 'Valid email is required' } });
      }
      const taken = await db.get('SELECT id FROM users WHERE email = ? AND id != ?', normalized, req.userId);
      if (taken) return res.status(409).json({ error: { message: 'Email is already in use' } });
      updates.push('email = ?');
      params.push(normalized);
    }

    if (phone !== undefined) {
      const digits = String(phone || '').trim() ? require('../services/phone').normalizePhone(phone) : null;
      if (String(phone || '').trim() && !digits) {
        return res.status(400).json({ error: { message: 'Enter a valid phone number, e.g. 024 123 4567' } });
      }
      if (digits) {
        const taken = await db.get('SELECT id FROM users WHERE phone = ? AND id != ?', digits, req.userId);
        if (taken) return res.status(409).json({ error: { message: 'Phone number is already linked' } });
      }
      updates.push('phone = ?');
      params.push(digits || null);
    }

    if (password) {
      if (!currentPassword || !(await bcrypt.compare(currentPassword, user.password_hash))) {
        return res.status(401).json({ error: { message: 'Current password is incorrect' } });
      }
      if (password.length < 6) {
        return res.status(400).json({ error: { message: 'New password must be at least 6 characters' } });
      }
      updates.push('password_hash = ?');
      params.push(await bcrypt.hash(password, 10));
      // Signs the account out on every other phone; this one gets a fresh token below.
      updates.push('token_version = COALESCE(token_version, 0) + 1');
    }

    if (!updates.length) return res.status(400).json({ error: { message: 'No changes provided' } });

    updates.push('updated_at = ?');
    params.push(now(), req.userId);
    await db.run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, ...params);

    const updated = await db.get('SELECT * FROM users WHERE id = ?', req.userId);
    if (password) {
      forgetUserAuth(req.userId);
      let deviceKey = null;
      try {
        deviceKey = await require('../services/deviceKeys').issueDeviceKey(updated, req.body?.deviceKeys);
      } catch {
        /* the password change still worked */
      }
      return res.json({ user: await sanitizeUser(updated), token: signUserToken(updated), deviceKey });
    }
    res.json({ user: await sanitizeUser(updated) });
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

router.get('/family-profiles', requireUserAuth, async (req, res) => {
  const rows = await db.all(`SELECT * FROM family_profiles WHERE owner_user_id = ? AND is_active = 1 ORDER BY display_name`, req.userId);
  res.json({
    profiles: rows.map((r) => ({
      id: r.id,
      displayName: r.display_name,
      relationship: r.relationship,
      phone: r.phone,
      conditions: r.conditions,
      notes: r.notes,
      createdAt: r.created_at,
    })),
  });
});

router.post('/family-profiles', requireUserAuth, async (req, res) => {
  const { displayName, relationship, phone, conditions, notes } = req.body || {};
  if (!displayName || !String(displayName).trim()) {
    return res.status(400).json({ error: { message: 'displayName required' } });
  }
  const id = require('crypto').randomUUID();
  const ts = now();
  const digits = phone ? String(phone).replace(/\D/g, '') : null;
  await db.run(`INSERT INTO family_profiles (id, owner_user_id, display_name, relationship, phone, conditions, notes, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`, id, req.userId, String(displayName).trim(), relationship || null, digits, conditions || null, notes || null, ts, ts);
  res.status(201).json({
    profile: { id, displayName: String(displayName).trim(), relationship, phone: digits, conditions, notes },
  });
});

router.patch('/family-profiles/:id', requireUserAuth, async (req, res) => {
  const row = await db.get(`SELECT * FROM family_profiles WHERE id = ? AND owner_user_id = ?`, req.params.id, req.userId);
  if (!row) return res.status(404).json({ error: { message: 'Profile not found' } });

  const { displayName, relationship, phone, conditions, notes, isActive } = req.body || {};
  const fields = [];
  const params = [];
  if (displayName !== undefined) {
    fields.push('display_name = ?');
    params.push(String(displayName).trim());
  }
  if (relationship !== undefined) {
    fields.push('relationship = ?');
    params.push(relationship || null);
  }
  if (phone !== undefined) {
    fields.push('phone = ?');
    params.push(phone ? String(phone).replace(/\D/g, '') : null);
  }
  if (conditions !== undefined) {
    fields.push('conditions = ?');
    params.push(conditions || null);
  }
  if (notes !== undefined) {
    fields.push('notes = ?');
    params.push(notes || null);
  }
  if (isActive !== undefined) {
    fields.push('is_active = ?');
    params.push(isActive ? 1 : 0);
  }
  if (!fields.length) return res.status(400).json({ error: { message: 'No changes' } });
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  await db.run(`UPDATE family_profiles SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const updated = await db.get(`SELECT * FROM family_profiles WHERE id = ?`, req.params.id);
  res.json({
    profile: {
      id: updated.id,
      displayName: updated.display_name,
      relationship: updated.relationship,
      phone: updated.phone,
      conditions: updated.conditions,
      notes: updated.notes,
      isActive: !!updated.is_active,
    },
  });
});

router.delete('/family-profiles/:id', requireUserAuth, async (req, res) => {
  const row = await db.get(`SELECT id FROM family_profiles WHERE id = ? AND owner_user_id = ?`, req.params.id, req.userId);
  if (!row) return res.status(404).json({ error: { message: 'Profile not found' } });
  await db.run(`UPDATE family_profiles SET is_active = 0, updated_at = ? WHERE id = ?`, now(), req.params.id);
  res.json({ success: true });
});

// ---- Privacy & data (Ghana Data Protection Act, 2012) ----

/** The privacy notice and choices, for the consent screen. No sign-in needed. */
router.get('/privacy/notice', (req, res) => {
  res.json(privacy.noticeContent());
});

router.get('/privacy', requireUserAuth, async (req, res) => {
  res.json({ ...privacy.noticeContent(), consent: await privacy.consentStatus(req.userId) });
});

router.put('/privacy/consent', requireUserAuth, async (req, res) => {
  try {
    const { accepted, optional } = req.body || {};
    const consent = await privacy.recordConsent(req.userId, { accepted, optional }, req, req.body?.source === 'settings' ? 'settings' : 'app');
    flushDb();
    res.json({ consent });
  } catch (e) {
    res.status(e.status || 500).json({ error: { message: e.message } });
  }
});

/** "Download my data": everything stored about the patient, as JSON. */
router.get('/privacy/export', requireUserAuth, async (req, res) => {
  try {
    const data = await privacy.exportUserData(req.userId, 'patient');
    if (!data) return res.status(404).json({ error: { message: 'User not found' } });
    res.setHeader('Content-Disposition', `attachment; filename="ehealth-my-data-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

router.delete('/me', requireUserAuth, async (req, res) => {
  try {
    const { password } = req.body || {};
    const user = await db.get('SELECT * FROM users WHERE id = ?', req.userId);
    if (!user) return res.status(404).json({ error: { message: 'User not found' } });

    if (!password || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: { message: 'Enter your current password to delete your account.' } });
    }

    await privacy.deleteUserData(req.userId, 'patient');
    forgetUserAuth(req.userId);
    flushDb();
    res.json({
      ok: true,
      message:
        'Your account and health information have been deleted. Payment records are kept for accounting without your name.',
    });
  } catch (e) {
    res.status(500).json({ error: { message: e.message } });
  }
});

router.get('/points/transactions', requireUserAuth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 50, 100);
  const rows = await db.all(`SELECT id, amount, balance_after, type, feature_key, note, created_at
       FROM point_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`, req.userId, limit);
  res.json({
    transactions: rows.map((t) => ({
      id: t.id,
      amount: t.amount,
      balanceAfter: t.balance_after,
      type: t.type,
      featureKey: t.feature_key,
      note: t.note,
      createdAt: t.created_at,
    })),
  });
});

module.exports = router;
