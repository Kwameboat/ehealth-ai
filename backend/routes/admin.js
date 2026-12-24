const express = require('express');
const { db } = require('../db');
const bcrypt = require('bcryptjs');
const { uuid, now } = require('../db/init');
const { signAdminToken, requireAdminAuth } = require('../middleware/adminAuth');
const { creditPoints, adminAdjustPoints, getAllRules, updateRule } = require('../services/points');
const {
  getAllSettings,
  setSetting,
  getSetting,
  getGeminiApiKey,
  getOpenRouterApiKey,
  getKhayaApiKey,
  getOpenRouterModel,
  getOpenRouterVisionModel,
  getAiProvider,
  getAiApiKey,
  getActiveAiModel,
  getGeminiModel,
  getPaystackSecretKey,
  getPaystackPublicKey,
  getPaymentCurrency,
} = require('../services/settings');
const {
  listAllPackages,
  createPackage,
  updatePackage,
  deletePackage,
  formatPackage,
} = require('../services/packages');
const { getDashboardData, getFreshCache, getStaleCache } = require('../services/dashboardCache');
const { isDbReady } = require('../db/ensureDb');
const { ensureAdminDatabase } = require('../middleware/adminDb');
const { changeAdminPassword, mainAdminUsername } = require('../services/adminUser');
const { enforceAdminAccess, adminProfile, MODULES } = require('../services/adminAccess');
const { recordActivity, activityLogger, listActivity, exportActivity, activityStats } = require('../services/adminActivity');
const { adminRouter: whatsappAdminRouter } = require('./whatsapp-bridge');

const router = express.Router();

router.use(ensureAdminDatabase);

// Simple brute-force guard: too many wrong passwords for one IP + username
// locks that pair out for a while.
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILS = 10;
const loginFails = new Map();

function loginKey(req, name) {
  return `${req.ip || 'unknown'}|${String(name).toLowerCase()}`;
}
function loginLocked(key) {
  const entry = loginFails.get(key);
  if (!entry) return false;
  if (Date.now() - entry.first > LOGIN_WINDOW_MS) {
    loginFails.delete(key);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILS;
}
function noteLoginFail(key) {
  const entry = loginFails.get(key);
  if (!entry || Date.now() - entry.first > LOGIN_WINDOW_MS) {
    loginFails.set(key, { first: Date.now(), count: 1 });
  } else {
    entry.count += 1;
  }
  if (loginFails.size > 5000) {
    const cutoff = Date.now() - LOGIN_WINDOW_MS;
    for (const [k, v] of loginFails) if (v.first < cutoff) loginFails.delete(k);
  }
}

router.post('/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const name = (username || '').trim();
    if (!name || !password) {
      return res.status(400).json({ error: { message: 'Username and password required' } });
    }
    const key = loginKey(req, name);
    if (loginLocked(key)) {
      await recordActivity({ kind: 'auth', action: 'account.signin', outcome: 'denied', status: 429, username: name, summary: `Sign-in blocked for @${name}: too many wrong passwords` }, req);
      return res.status(429).json({
        error: { message: 'Too many wrong attempts. Please wait 15 minutes and try again.' },
      });
    }
    const admin = await db.get('SELECT * FROM admins WHERE lower(username) = lower(?)', name);
    if (!admin?.password_hash || !(await bcrypt.compare(password, admin.password_hash))) {
      noteLoginFail(key);
      await recordActivity(
        {
          kind: 'auth',
          action: 'account.signin',
          outcome: 'failed',
          status: 401,
          admin: admin ? adminProfile(admin) : null,
          username: admin ? admin.username : name,
          summary: admin ? 'Failed sign-in: wrong password' : `Failed sign-in: unknown username @${name.slice(0, 40)}`,
        },
        req
      );
      return res.status(401).json({ error: { message: 'Invalid credentials' } });
    }
    if (admin.is_active === 0) {
      await recordActivity({ kind: 'auth', action: 'account.signin', outcome: 'denied', status: 403, admin: adminProfile(admin), summary: 'Sign-in blocked: account is turned off' }, req);
      return res.status(403).json({
        error: { message: 'This account has been turned off. Ask the owner to turn it back on.' },
      });
    }
    loginFails.delete(key);
    const ts = now();
    await db.run('UPDATE admins SET last_login_at = ? WHERE id = ?', ts, admin.id);
    admin.last_login_at = ts;
    const token = signAdminToken(admin);
    const profile = adminProfile(admin);
    await recordActivity({ kind: 'auth', action: 'account.signin', admin: profile, status: 200, summary: profile.mustChangePassword ? 'Signed in with a temporary password' : 'Signed in' }, req);
    res.json({ token, admin: profile });
  } catch (err) {
    console.error('Admin login error:', err);
    res.status(500).json({
      error: {
        message: 'Login failed on server',
        detail: process.env.NODE_ENV === 'production' ? undefined : err.message,
      },
    });
  }
});

router.get('/session', requireAdminAuth, (req, res) => {
  res.json({ ok: true, admin: req.admin });
});

router.use(requireAdminAuth);
router.use(activityLogger);
router.use(enforceAdminAccess);

router.post('/logout', (req, res) => res.json({ ok: true }));

const ACTIVITY_MODULES = [...MODULES.map((m) => ({ key: m.key, label: m.label })), { key: 'team', label: 'Team & access' }];

router.get('/activity', async (req, res) => {
  try {
    const result = await listActivity(req.query);
    const admins = (await db.all('SELECT id, username, full_name FROM admins ORDER BY lower(coalesce(full_name, username))'))
      .map((a) => ({ id: a.id, username: a.username, fullName: a.full_name }));
    res.json({ ...result, admins, modules: ACTIVITY_MODULES, stats: req.query.before ? undefined : await activityStats() });
  } catch (err) {
    console.error('Activity log error:', err);
    res.status(500).json({ error: { message: 'Could not load the activity log.' } });
  }
});

router.get('/activity/export.csv', async (req, res) => {
  const rows = await exportActivity(req.query);
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formulas
    return `"${s.replace(/"/g, '""')}"`;
  };
  const head = ['Time (UTC)', 'Name', 'Username', 'What happened', 'Result', 'Module', 'Type', 'Target', 'IP address', 'Device'];
  const lines = rows.map((r) =>
    [r.at, r.name, r.username, r.summary, r.outcome, r.module, r.kind, r.target?.name, r.ip, r.userAgent].map(cell).join(',')
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="ehealth-admin-activity-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`\ufeff${[head.map(cell).join(','), ...lines].join('\r\n')}`);
});

router.post('/password', async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    const result = await changeAdminPassword(req.adminId, currentPassword, newPassword);
    if (!result.ok) {
      return res.status(result.status).json({ error: { message: result.message, field: result.field } });
    }
    // Other devices are signed out; this one gets a fresh session.
    const fresh = await db.get('SELECT * FROM admins WHERE id = ?', result.admin.id);
    const token = signAdminToken(fresh);
    res.json({
      ok: true,
      token,
      admin: adminProfile(fresh),
      envPasswordSet: Boolean(process.env.ADMIN_PASSWORD) && fresh.username.toLowerCase() === mainAdminUsername().toLowerCase(),
    });
  } catch (err) {
    console.error('Admin password change error:', err);
    res.status(500).json({ error: { message: 'Could not change the password. Please try again.' } });
  }
});

router.use('/admins', require('./adminTeam'));
router.use('/whatsapp', whatsappAdminRouter);
router.use('/home-visits', require('./adminHomeVisits'));

/** What OpenRouter is charging for the AI: its own key totals plus each request's exact cost. */
router.get('/dashboard/ai-spend', async (req, res) => {
  try {
    const { spendSummary } = require('../services/aiCost');
    const summary = await spendSummary(getOpenRouterApiKey(), { fresh: req.query.fresh === '1' });
    res.json({ ...summary, provider: getAiProvider() });
  } catch (err) {
    console.error('AI spend error:', err.message);
    res.status(503).json({ error: { message: 'AI spend is unavailable right now', detail: err.message } });
  }
});

/** The other outside services, one card each: GET /dashboard/api-usage/:service. */
router.get('/dashboard/api-usage', (req, res) => {
  const { SERVICES } = require('../services/apiUsage');
  res.json({ services: Object.entries(SERVICES).map(([key, s]) => ({ key, name: s.name })) });
});

router.get('/dashboard/api-usage/:service', async (req, res) => {
  try {
    res.json(await require('../services/apiUsage').serviceSummary(req.params.service));
  } catch (err) {
    res.status(err.status || 503).json({ error: { message: err.status === 404 ? 'Unknown service' : 'Usage is unavailable right now', detail: err.message } });
  }
});

router.get('/dashboard', async (req, res) => {
  try {
    const fresh = getFreshCache();
    if (fresh) return res.json(fresh);
    if (!isDbReady()) return res.json(getStaleCache());
    res.json(await getDashboardData(db));
  } catch (err) {
    console.error('Dashboard error:', err.message);
    const stale = getStaleCache();
    if (stale) return res.json(stale);
    res.status(503).json({
      error: {
        message: 'Dashboard temporarily unavailable',
        detail: err.message,
        hint: 'Retry in a few seconds',
      },
    });
  }
});

router.get('/users', async (req, res) => {
  const search = (req.query.search || '').trim().toLowerCase();
  let rows;
  if (search) {
    rows = await db.all(`SELECT id, email, full_name, points_balance, is_active, created_at, updated_at
         FROM users WHERE lower(email) LIKE ? OR lower(full_name) LIKE ?
         ORDER BY created_at DESC LIMIT 100`, `%${search}%`, `%${search}%`);
  } else {
    rows = await db.all(`SELECT id, email, full_name, points_balance, is_active, created_at, updated_at
         FROM users ORDER BY created_at DESC LIMIT 200`);
  }
  res.json({
    users: rows.map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.full_name,
      pointsBalance: u.points_balance,
      isActive: !!u.is_active,
      createdAt: u.created_at,
      updatedAt: u.updated_at,
    })),
  });
});

router.get('/users/:id', async (req, res) => {
  const user = await db.get('SELECT * FROM users WHERE id = ?', req.params.id);
  if (!user) return res.status(404).json({ error: { message: 'User not found' } });
  const transactions = await db.all(`SELECT * FROM point_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50`, req.params.id);
  const usage = await db.all(`SELECT * FROM usage_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT 30`, req.params.id);
  res.json({
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
      pointsBalance: user.points_balance,
      isActive: !!user.is_active,
      createdAt: user.created_at,
      phone: user.phone || null,
      signupDevice: user.signup_device || null,
      lastDevice: user.last_device || null,
      consent: await require('../services/privacy').consentStatus(user.id),
    },
    transactions,
    usage,
  });
});

// ---- Privacy requests made to the clinic (by phone, email or in person) ----

router.post('/users/:id/export', async (req, res) => {
  const data = await require('../services/privacy').exportUserData(req.params.id, `admin:${req.adminUsername}`);
  if (!data) return res.status(404).json({ error: { message: 'Patient not found' } });
  res.json(data);
});

router.delete('/users/:id', async (req, res) => {
  if ((req.body || {}).confirm !== 'DELETE') {
    return res.status(400).json({ error: { message: 'Type DELETE to confirm.' } });
  }
  const result = await require('../services/privacy').deleteUserData(req.params.id, `admin:${req.adminUsername}`);
  if (!result) return res.status(404).json({ error: { message: 'Patient not found' } });
  require('../db/init').flushDb();
  res.json({ ok: true, ref: result.ref, counts: result.counts });
});

// Support: a one-time password reset code for a patient who has proved who they are.
router.post('/users/:id/password-reset-code', async (req, res) => {
  try {
    res.json(await require('../services/passwordReset').adminCreateCode(req.params.id, req.adminUsername));
  } catch (e) {
    res.status(e.status || 500).json({ error: { message: e.message } });
  }
});

router.get('/privacy', async (req, res) => {
  const privacy = require('../services/privacy');
  res.json({
    ...privacy.noticeContent(),
    stats: await privacy.consentStats(),
    requests: await privacy.listReceipts(100),
  });
});

// ---- Backups (owner only: see adminAccess PREFIX_MODULES) ----
function backupError(res, err) {
  res.status(err.status || 500).json({ error: { message: String(err.message || err) } });
}

router.get('/backups', async (req, res) => {
  try {
    res.json(await require('../services/backup').status());
  } catch (err) {
    backupError(res, err);
  }
});

router.post('/backups/run', async (req, res) => {
  try {
    const backup = await require('../services/backup').runBackup({ reason: 'manual' });
    res.json({ ok: true, backup });
  } catch (err) {
    backupError(res, err);
  }
});

router.post('/backups/test-restore', async (req, res) => {
  try {
    const result = await require('../services/backup').testRestore();
    res.status(result.ok ? 200 : 422).json({ ok: result.ok, result });
  } catch (err) {
    backupError(res, err);
  }
});

router.put('/backups/settings', (req, res) => {
  try {
    const backup = require('../services/backup');
    const changed = backup.saveSettings(req.body || {});
    require('../db/init').flushDb();
    res.json({ ok: true, changed, config: backup.publicConfig() });
  } catch (err) {
    backupError(res, err);
  }
});

router.get('/backups/download', async (req, res) => {
  try {
    const source = req.query.source === 'remote' ? 'remote' : 'local';
    const name = String(req.query.name || '');
    const bytes = await require('../services/backup').readBackupFile(source, name);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(bytes);
  } catch (err) {
    backupError(res, err);
  }
});

router.patch('/users/:id', async (req, res) => {
  const { isActive, fullName, phone } = req.body || {};
  const user = await db.get('SELECT id FROM users WHERE id = ?', req.params.id);
  if (!user) return res.status(404).json({ error: { message: 'User not found' } });

  if (isActive !== undefined) {
    await db.run('UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?', isActive ? 1 : 0, now(), req.params.id);
    require('../middleware/userAuth').forgetUserAuth(req.params.id);
  }
  if (fullName !== undefined) {
    await db.run('UPDATE users SET full_name = ?, updated_at = ? WHERE id = ?', fullName, now(), req.params.id);
  }
  if (phone !== undefined) {
    const digits = String(phone || '').replace(/\D/g, '') || null;
    if (digits) {
      const taken = await db.get('SELECT id FROM users WHERE phone = ? AND id != ?', digits, req.params.id);
      if (taken) return res.status(409).json({ error: { message: 'Phone already linked to another user' } });
    }
    await db.run('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?', digits, now(), req.params.id);
  }
  const updated = await db.get('SELECT * FROM users WHERE id = ?', req.params.id);
  res.json({
    user: {
      id: updated.id,
      email: updated.email,
      fullName: updated.full_name,
      pointsBalance: updated.points_balance,
      isActive: !!updated.is_active,
    },
  });
});

/** Largest single credit or deduction an owner can make (keeps a typo like 50000 from slipping through). */
const MAX_POINTS_ADJUSTMENT = Number(process.env.ADMIN_MAX_POINTS_ADJUSTMENT) || 10000;

/**
 * Add credit (points) to one patient, or take some away. Owners only: see
 * OWNER_ONLY in services/adminAccess.js. Recorded in the patient's points
 * history and in the activity log, and the patient gets a notification.
 */
router.post('/users/:id/points', async (req, res) => {
  try {
    const { amount, note } = req.body || {};
    const delta = Number(amount);
    if (!Number.isInteger(delta) || delta === 0) {
      return res.status(400).json({ error: { message: 'Enter a whole number of points, e.g. 50 to add or -20 to remove.' } });
    }
    if (Math.abs(delta) > MAX_POINTS_ADJUSTMENT) {
      return res.status(400).json({ error: { message: `You can add or remove at most ${MAX_POINTS_ADJUSTMENT} points at a time.` } });
    }
    const reason = String(note || '').trim().slice(0, 200);
    if (reason.length < 3) {
      return res.status(400).json({ error: { message: 'Give a short reason (e.g. "Refund for failed payment"). It is saved with the points history.' } });
    }
    const user = await db.get('SELECT id, is_active FROM users WHERE id = ?', req.params.id);
    if (!user) return res.status(404).json({ error: { message: 'Patient not found' } });

    const result = await adminAdjustPoints(req.params.id, delta, reason, req.adminId);
    if (delta > 0) {
      try {
        await require('../services/notifications').notifyUser(req.params.id, {
          kind: 'points',
          title: `${delta} points added to your account`,
          body: `From the eHealth AI team: ${reason}. Your balance is now ${result.balance} points.`,
          screen: 'PointsHistory',
        });
      } catch (err) {
        console.warn('[admin] points notification failed:', err.message);
      }
    }
    res.json({
      balance: result.balance,
      message: delta > 0 ? `Added ${delta} points` : `Removed ${Math.abs(delta)} points`,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: { message: e.message } });
  }
});

router.get('/point-rules', async (req, res) => {
  const rules = (await getAllRules()).map((r) => ({
    id: r.id,
    featureKey: r.feature_key,
    featureName: r.feature_name,
    pointsCost: r.points_cost,
    description: r.description,
    isActive: !!r.is_active,
    updatedAt: r.updated_at,
  }));
  res.json({ rules });
});

router.put('/point-rules/:id', async (req, res) => {
  const { featureName, pointsCost, description, isActive } = req.body || {};
  const updates = {};
  if (featureName !== undefined) updates.feature_name = featureName;
  if (pointsCost !== undefined) updates.points_cost = parseInt(pointsCost, 10);
  if (description !== undefined) updates.description = description;
  if (isActive !== undefined) updates.is_active = isActive;
  const rule = await updateRule(req.params.id, updates);
  if (!rule) return res.status(404).json({ error: { message: 'Rule not found' } });
  res.json({
    rule: {
      id: rule.id,
      featureKey: rule.feature_key,
      featureName: rule.feature_name,
      pointsCost: rule.points_cost,
      description: rule.description,
      isActive: !!rule.is_active,
    },
  });
});

router.get('/transactions', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  const rows = await db.all(`SELECT t.*, u.email FROM point_transactions t
       LEFT JOIN users u ON u.id = t.user_id
       ORDER BY t.created_at DESC LIMIT ?`, limit);
  res.json({ transactions: rows });
});

router.get('/usage', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
  const rows = await db.all(`SELECT l.*, u.email FROM usage_logs l
       LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.created_at DESC LIMIT ?`, limit);
  res.json({ usage: rows });
});

router.get('/settings', (req, res) => {
  res.json({ settings: getAllSettings() });
});

router.put('/settings', async (req, res) => {
  const { settings } = req.body || {};
  if (!settings || typeof settings !== 'object') {
    return res.status(400).json({ error: { message: 'settings object required' } });
  }
  const allowed = [
    'points_enabled',
    'signup_bonus_points',
    'app_name',
    'payment_currency',
    'privacy_controller_name',
    'privacy_contact_email',
    'privacy_contact_phone',
    'privacy_address',
    'privacy_dpc_registration',
  ];
  for (const key of allowed) {
    if (settings[key] !== undefined) await setSetting(key, settings[key]);
  }
  res.json({ settings: getAllSettings() });
});

function isMaskedSecret(value) {
  return !value || String(value).includes('••••');
}

router.get('/integrations', (req, res) => {
  const { isConfigured: paystackOk } = require('../services/paystack');
  res.json({
    aiProvider: getAiProvider(),
    aiProviderSetting: getSetting('ai_provider') || process.env.AI_PROVIDER || 'auto',
    aiConfigured: !!getAiApiKey(),
    activeModel: getActiveAiModel(),
    geminiConfigured: !!getGeminiApiKey(),
    khayaConfigured: !!getKhayaApiKey(),
    khayaKeyPreview: getKhayaApiKey() ? `${getKhayaApiKey().slice(0, 4)}••••` : '',
    openrouterConfigured: !!getOpenRouterApiKey(),
    openrouterModel: getOpenRouterModel(),
    openrouterVisionModel: getOpenRouterVisionModel(),
    openrouterKeyPreview: getOpenRouterApiKey() ? `${getOpenRouterApiKey().slice(0, 8)}••••` : '',
    paystackConfigured: paystackOk(),
    paystackPublicConfigured: !!getPaystackPublicKey(),
    geminiModel: getGeminiModel(),
    paymentCurrency: getPaymentCurrency(),
    geminiKeyPreview: getGeminiApiKey() ? `${getGeminiApiKey().slice(0, 6)}••••` : '',
    paystackSecretPreview: getPaystackSecretKey() ? `${getPaystackSecretKey().slice(0, 7)}••••` : '',
    paystackPublicPreview: getPaystackPublicKey() ? `${getPaystackPublicKey().slice(0, 7)}••••` : '',
  });
});

router.put('/integrations', async (req, res) => {
  const {
    geminiApiKey,
    paystackSecretKey,
    paystackPublicKey,
    geminiModel,
    paymentCurrency,
    openrouterApiKey,
    openrouterModel,
    openrouterVisionModel,
    aiProvider,
    khayaApiKey,
  } = req.body || {};

  if (openrouterApiKey !== undefined && !isMaskedSecret(openrouterApiKey)) {
    await setSetting('openrouter_api_key', openrouterApiKey.trim());
  }
  if (openrouterModel !== undefined && openrouterModel.trim()) {
    await setSetting('openrouter_model', openrouterModel.trim());
  }
  if (openrouterVisionModel !== undefined) {
    // Empty = use the main model for images/PDFs/audio too.
    await setSetting('openrouter_vision_model', openrouterVisionModel.trim());
  }
  if (aiProvider !== undefined && ['auto', 'openrouter', 'gemini'].includes(aiProvider)) {
    await setSetting('ai_provider', aiProvider === 'auto' ? '' : aiProvider);
  }

  if (khayaApiKey !== undefined && !isMaskedSecret(khayaApiKey)) {
    await setSetting('khaya_api_key', khayaApiKey.trim());
  }
  if (geminiApiKey !== undefined && !isMaskedSecret(geminiApiKey)) {
    await setSetting('gemini_api_key', geminiApiKey.trim());
  }
  if (paystackSecretKey !== undefined && !isMaskedSecret(paystackSecretKey)) {
    await setSetting('paystack_secret_key', paystackSecretKey.trim());
  }
  if (paystackPublicKey !== undefined && !isMaskedSecret(paystackPublicKey)) {
    await setSetting('paystack_public_key', paystackPublicKey.trim());
  }
  if (geminiModel !== undefined) await setSetting('gemini_model', geminiModel.trim());
  if (paymentCurrency !== undefined) await setSetting('payment_currency', paymentCurrency.trim());

  const { isConfigured: paystackOk } = require('../services/paystack');
  res.json({
    success: true,
    aiProvider: getAiProvider(),
    aiConfigured: !!getAiApiKey(),
    activeModel: getActiveAiModel(),
    khayaConfigured: !!getKhayaApiKey(),
    khayaKeyPreview: getKhayaApiKey() ? `${getKhayaApiKey().slice(0, 4)}••••` : '',
    openrouterConfigured: !!getOpenRouterApiKey(),
    geminiConfigured: !!getGeminiApiKey(),
    paystackConfigured: paystackOk(),
  });
});

/** Send a tiny real request to the active AI provider and report exactly what happened. */
router.post('/ai-test', async (req, res) => {
  const { callGemini } = require('../services/gemini');
  const provider = getAiProvider();
  const base = { provider, model: getActiveAiModel(), keyConfigured: !!getAiApiKey() };
  if (!base.keyConfigured) {
    return res.json({
      ...base,
      ok: false,
      error:
        provider === 'openrouter'
          ? 'No OpenRouter key found. Set OPENROUTER_API_KEY in Coolify → Environment Variables and redeploy, or paste it in Admin → Settings & Keys.'
          : 'No AI key found. Set OPENROUTER_API_KEY in Coolify (or a Gemini key) and redeploy.',
    });
  }
  const started = Date.now();
  try {
    const data = await callGemini([{ role: 'user', parts: [{ text: 'Reply with exactly: AI is working' }] }], undefined, {
      timeoutMs: 25_000,
    });
    const reply = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    res.json({ ...base, ok: !!reply, reply, servedBy: data?.modelVersion || null, ms: Date.now() - started });
  } catch (e) {
    res.json({ ...base, ok: false, error: e.message, status: e.status || null, ms: Date.now() - started });
  }
});

router.get('/system-status', (req, res) => {
  const { isConfigured: paystackOk } = require('../services/paystack');
  res.json({
    aiProvider: getAiProvider(),
    aiConfigured: !!getAiApiKey(),
    geminiConfigured: !!getGeminiApiKey(),
    khayaConfigured: !!getKhayaApiKey(),
    khayaKeyPreview: getKhayaApiKey() ? `${getKhayaApiKey().slice(0, 4)}••••` : '',
    openrouterConfigured: !!getOpenRouterApiKey(),
    appSecretConfigured: !!require('../services/runtimeSecrets').getAppApiSecret(),
    jwtConfigured: !!process.env.JWT_SECRET,
    paystackConfigured: paystackOk(),
    pointsEnabled: getSetting('points_enabled', 'true') === 'true',
    model: getActiveAiModel(),
    paymentCurrency: getPaymentCurrency(),
    aiLastError: require('../services/gemini').aiStatus.lastError,
    aiLastErrorAt: require('../services/gemini').aiStatus.lastErrorAt,
    aiLastSuccessAt: require('../services/gemini').aiStatus.lastSuccessAt,
  });
});

router.get('/point-packages', async (req, res) => {
  res.json({ packages: (await listAllPackages()).map(formatPackage) });
});

router.post('/point-packages', async (req, res) => {
  try {
    const { name, points, priceMajor, currency, description, sortOrder, isActive } = req.body || {};
    if (!name || !points || priceMajor === undefined) {
      return res.status(400).json({ error: { message: 'name, points, and priceMajor required' } });
    }
    const pkg = await createPackage({
      name,
      points,
      priceMajor,
      currency: currency || getPaymentCurrency(),
      description,
      sortOrder,
      isActive,
    });
    res.status(201).json({ package: formatPackage(pkg) });
  } catch (e) {
    res.status(400).json({ error: { message: e.message } });
  }
});

router.put('/point-packages/:id', async (req, res) => {
  try {
    const { name, points, priceMajor, currency, description, sortOrder, isActive } = req.body || {};
    const pkg = await updatePackage(req.params.id, {
      name,
      points,
      priceMajor,
      currency,
      description,
      sortOrder,
      isActive,
    });
    if (!pkg) return res.status(404).json({ error: { message: 'Package not found' } });
    res.json({ package: formatPackage(pkg) });
  } catch (e) {
    res.status(400).json({ error: { message: e.message } });
  }
});

router.delete('/point-packages/:id', async (req, res) => {
  const ok = await deletePackage(req.params.id);
  if (!ok) return res.status(404).json({ error: { message: 'Package not found' } });
  res.json({ success: true });
});

// All money coming in: points, home visits, medicine delivery (see services/adminPayments.js).
router.get('/payments', async (req, res) => {
  const { type, status, from, to, q, limit, offset } = req.query;
  res.json(await require('../services/adminPayments').listPayments({ type, status, from, to, q, limit, offset }));
});

// What Paystack brought in: gross, Paystack's fees and net (see services/revenue.js).
router.get('/payments/revenue', async (req, res) => {
  try {
    res.json(await require('../services/revenue').revenueSummary());
  } catch (err) {
    console.error('Revenue error:', err.message);
    res.status(503).json({ error: { message: 'Revenue is unavailable right now', detail: err.message } });
  }
});

router.get('/payments/export.csv', async (req, res) => {
  const { type, status, from, to, q } = req.query;
  const csv = await require('../services/adminPayments').paymentsCsv({ type, status, from, to, q });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="ehealth-payments-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(csv);
});

router.post('/payments/recheck', async (req, res) => {
  try {
    res.json(await require('../services/adminPayments').recheckPayment(req.body?.id));
  } catch (e) {
    res.status(e.status || 500).json({ error: { message: e.message } });
  }
});

function mapDoctorRow(r) {
  return {
    id: r.id,
    fullName: r.full_name,
    specialty: r.specialty,
    bio: r.bio,
    photoUrl: r.photo_url,
    licenseNumber: r.license_number,
    hospitalAffiliation: r.hospital_affiliation,
    videoProvider: r.video_provider,
    videoRoomSlug: r.video_room_slug,
    meetUrl: r.meet_url,
    consultationFeeKobo: r.consultation_fee_kobo,
    pointsCost: r.points_cost,
    slotDurationMin: r.slot_duration_min,
    isActive: !!r.is_active,
    sortOrder: r.sort_order,
    hasLogin: !!r.user_id,
    loginEmail: r.login_email || null,
    createdAt: r.created_at,
  };
}

router.get('/doctors', async (req, res) => {
  const rows = await db.all(`SELECT d.*, u.email AS login_email FROM doctors d LEFT JOIN users u ON u.id = d.user_id ORDER BY d.sort_order, d.full_name`);
  res.json({ doctors: rows.map(mapDoctorRow) });
});

router.post('/doctors', async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.fullName || !b.specialty) {
      return res.status(400).json({ error: { message: 'fullName and specialty required' } });
    }
    const id = uuid();
    const ts = now();
    await db.run(`INSERT INTO doctors (id, full_name, specialty, bio, photo_url, license_number, hospital_affiliation,
         video_provider, video_room_slug, meet_url, consultation_fee_kobo, points_cost, slot_duration_min,
         is_active, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id,
        String(b.fullName).trim(),
        String(b.specialty).trim(),
        b.bio || null,
        b.photoUrl || null,
        b.licenseNumber || null,
        b.hospitalAffiliation || null,
        b.videoProvider || 'jitsi',
        b.videoRoomSlug || null,
        b.meetUrl || null,
        Number(b.consultationFeeKobo) || 5000,
        Number(b.pointsCost) || 15,
        Number(b.slotDurationMin) || 30,
        b.isActive !== false ? 1 : 0,
        Number(b.sortOrder) || 0,
        ts,
        ts);
    const row = await db.get(`SELECT * FROM doctors WHERE id = ?`, id);
    res.status(201).json({ doctor: mapDoctorRow(row) });
  } catch (e) {
    res.status(400).json({ error: { message: e.message } });
  }
});

router.patch('/doctors/:id', async (req, res) => {
  const row = await db.get(`SELECT * FROM doctors WHERE id = ?`, req.params.id);
  if (!row) return res.status(404).json({ error: { message: 'Doctor not found' } });
  const b = req.body || {};
  const fields = [];
  const params = [];
  const map = {
    fullName: 'full_name',
    specialty: 'specialty',
    bio: 'bio',
    photoUrl: 'photo_url',
    licenseNumber: 'license_number',
    hospitalAffiliation: 'hospital_affiliation',
    videoProvider: 'video_provider',
    videoRoomSlug: 'video_room_slug',
    meetUrl: 'meet_url',
    consultationFeeKobo: 'consultation_fee_kobo',
    pointsCost: 'points_cost',
    slotDurationMin: 'slot_duration_min',
    sortOrder: 'sort_order',
  };
  for (const [k, col] of Object.entries(map)) {
    if (b[k] !== undefined) {
      fields.push(`${col} = ?`);
      params.push(b[k]);
    }
  }
  if (b.isActive !== undefined) {
    fields.push('is_active = ?');
    params.push(b.isActive ? 1 : 0);
  }
  if (!fields.length) return res.status(400).json({ error: { message: 'No changes' } });
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  await db.run(`UPDATE doctors SET ${fields.join(', ')} WHERE id = ?`, ...params);
  if (b.isActive !== undefined) await require('../services/doctorAccounts').syncDoctorLoginActive(req.params.id);
  const updated = await db.get(`SELECT * FROM doctors WHERE id = ?`, req.params.id);
  res.json({ doctor: mapDoctorRow(updated) });
});

/** Create or reset a doctor's app login (email + password). */
router.post('/doctors/:id/login', async (req, res) => {
  try {
    const result = await require('../services/doctorAccounts').setDoctorLogin(req.params.id, req.body || {});
    res.json({ success: true, ...result });
  } catch (e) {
    if (!e.status) console.error('[admin] doctor login', e);
    res.status(e.status || 500).json({ error: { message: e.message } });
  }
});

router.delete('/doctors/:id', async (req, res) => {
  const row = await db.get(`SELECT id FROM doctors WHERE id = ?`, req.params.id);
  if (!row) return res.status(404).json({ error: { message: 'Doctor not found' } });
  await db.run(`UPDATE doctors SET is_active = 0, updated_at = ? WHERE id = ?`, now(), req.params.id);
  await require('../services/doctorAccounts').syncDoctorLoginActive(req.params.id);
  res.json({ success: true });
});

router.get('/doctors/:id/availability', async (req, res) => {
  const rows = await db.all(`SELECT * FROM doctor_availability WHERE doctor_id = ? ORDER BY day_of_week, start_time`, req.params.id);
  res.json({
    availability: rows.map((a) => ({
      id: a.id,
      dayOfWeek: a.day_of_week,
      startTime: a.start_time,
      endTime: a.end_time,
      isActive: !!a.is_active,
    })),
  });
});

router.post('/doctors/:id/availability', async (req, res) => {
  const { dayOfWeek, startTime, endTime } = req.body || {};
  if (dayOfWeek === undefined || !startTime || !endTime) {
    return res.status(400).json({ error: { message: 'dayOfWeek, startTime, endTime required' } });
  }
  const doctor = await db.get(`SELECT id FROM doctors WHERE id = ?`, req.params.id);
  if (!doctor) return res.status(404).json({ error: { message: 'Doctor not found' } });
  const id = uuid();
  await db.run(`INSERT INTO doctor_availability (id, doctor_id, day_of_week, start_time, end_time, is_active)
       VALUES (?, ?, ?, ?, ?, 1)`, id, req.params.id, Number(dayOfWeek), startTime, endTime);
  res.status(201).json({ id, dayOfWeek: Number(dayOfWeek), startTime, endTime });
});

router.delete('/doctors/:doctorId/availability/:slotId', async (req, res) => {
  await db.run(`UPDATE doctor_availability SET is_active = 0 WHERE id = ? AND doctor_id = ?`, req.params.slotId, req.params.doctorId);
  res.json({ success: true });
});

router.get('/consultations', async (req, res) => {
  const rows = await db.all(`SELECT c.*, u.email, u.full_name AS patient_name, d.full_name AS doctor_name, d.specialty
       FROM consultations c
       JOIN users u ON u.id = c.user_id
       JOIN doctors d ON d.id = c.doctor_id
       ORDER BY c.scheduled_at DESC LIMIT 100`);
  res.json({ consultations: rows });
});

router.post('/broadcasts', async (req, res) => {
  const { title, message } = req.body || {};
  if (!message || !String(message).trim()) {
    return res.status(400).json({ error: { message: 'message required' } });
  }
  const id = uuid();
  const ts = now();
  await db.run(`INSERT INTO health_broadcasts (id, title, message, recipient_count, created_at) VALUES (?, ?, ?, 0, ?)`, id, title || 'Health alert', String(message).trim(), ts);
  // Sent in the background: a broadcast to many phones should not hold up the reply.
  require('../services/notifications')
    .pushBroadcast({ id, title: title || 'Health alert', message: String(message).trim() })
    .catch(() => {});
  res.status(201).json({ success: true, id });
});

router.get('/broadcasts', async (req, res) => {
  const rows = await db.all(`SELECT id, title, message, recipient_count, created_at FROM health_broadcasts ORDER BY created_at DESC LIMIT 100`);
  res.json({ broadcasts: rows });
});

router.get('/delivery-orders', async (req, res) => {
  const rows = await db.all(`SELECT o.*, u.email, u.full_name AS patient_name
       FROM wa_delivery_orders o
       LEFT JOIN users u ON u.id = o.user_id
       ORDER BY o.created_at DESC LIMIT 100`);
  res.json({ orders: rows });
});

router.patch('/consultations/:id', async (req, res) => {
  const { status } = req.body || {};
  const allowed = ['pending', 'scheduled', 'completed', 'cancelled', 'no_show'];
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: { message: 'Invalid status' } });
  }
  const row = await db.get(`SELECT id FROM consultations WHERE id = ?`, req.params.id);
  if (!row) return res.status(404).json({ error: { message: 'Not found' } });
  await db.run(`UPDATE consultations SET status = ?, updated_at = ? WHERE id = ?`, status, now(), req.params.id);
  res.json({ success: true, status });
});

module.exports = router;
