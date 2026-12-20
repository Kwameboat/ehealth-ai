/**
 * Patient privacy: consent records, "download my data" and account deletion.
 *
 * Built around the data subject rights in Ghana's Data Protection Act, 2012 (Act 843):
 * consent before processing health (special personal) data, access to one's data,
 * correction, and erasure. Every export and deletion leaves a receipt in
 * privacy_requests (no health data in it).
 */
const crypto = require('crypto');
const { db } = require('../db');
const { uuid, now } = require('../db/init');
const { getSetting } = require('./settings');

/** Bump when the privacy notice changes in a way patients must agree to again. */
const POLICY_VERSION = '2026-12-08';

/** Optional choices a patient can switch on or off at any time. */
// Terms of Use version (services/terms.js). Accepted together with the privacy notice.
const TERMS_VERSION = '2026-12-08';

const OPTIONAL_CONSENTS = [
  {
    key: 'health_tips',
    label: 'Health tips and reminders by WhatsApp or SMS',
    description: 'Occasional health tips, campaign alerts and service news. Medication reminders you set up are not affected.',
  },
  {
    key: 'improve_service',
    label: 'Help improve eHealth AI',
    description: 'Use my information, with my name and contact details removed, to measure and improve the service.',
  },
];

const REQUIRED_POINTS = [
  'eHealth AI uses the health details I share (symptoms, photos, readings, medicines, family profiles) to give me health guidance and run the services I ask for.',
  'To answer me, my messages are processed by AI and voice services that may run outside Ghana. They are not given my name, email or phone number.',
  'When I book a doctor, home visit or delivery, the people providing it see the details they need.',
  'AI guidance is not a diagnosis. In an emergency I will call 112 or go to the nearest hospital.',
  'I can download my data, change these choices or delete my account at any time in Account → Privacy & data.',
];

const DELETED_USER = 'deleted-user';

async function ensurePrivacyTables() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS user_consents (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      policy_version TEXT NOT NULL,
      required_accepted INTEGER NOT NULL DEFAULT 0,
      optional TEXT,
      source TEXT,
      ip TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_user_consents_user ON user_consents (user_id, created_at);
    CREATE TABLE IF NOT EXISTS privacy_requests (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      user_ref TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      summary TEXT,
      created_at TEXT NOT NULL
    );
  `);
  for (const [col, type] of [
    ['consent_version', 'TEXT'],
    ['consent_at', 'TEXT'],
  ]) {
    try {
      await db.exec(`ALTER TABLE users ADD COLUMN ${col} ${type}`);
    } catch {
      /* exists */
    }
  }
  try {
    await db.exec('ALTER TABLE user_consents ADD COLUMN terms_version TEXT');
  } catch {
    /* exists */
  }
}

/** Who is responsible for the data, as shown in the privacy notice (Admin → Settings). */
function controllerInfo() {
  return {
    name: getSetting('privacy_controller_name') || getSetting('app_name') || 'eHealth AI',
    email: getSetting('privacy_contact_email') || '',
    phone: getSetting('privacy_contact_phone') || '',
    address: getSetting('privacy_address') || '',
    dpcRegistration: getSetting('privacy_dpc_registration') || '',
  };
}

function noticeContent() {
  return {
    policyVersion: POLICY_VERSION,
    termsVersion: TERMS_VERSION,
    controller: controllerInfo(),
    requiredPoints: REQUIRED_POINTS,
    optional: OPTIONAL_CONSENTS,
  };
}

function parseOptional(raw) {
  try {
    const o = typeof raw === 'string' ? JSON.parse(raw) : raw || {};
    return Object.fromEntries(OPTIONAL_CONSENTS.map((c) => [c.key, Boolean(o[c.key])]));
  } catch {
    return Object.fromEntries(OPTIONAL_CONSENTS.map((c) => [c.key, false]));
  }
}

async function latestConsent(userId) {
  return await db.get('SELECT * FROM user_consents WHERE user_id = ? ORDER BY created_at DESC LIMIT 1', userId);
}

async function consentStatus(userId) {
  const row = await latestConsent(userId);
  return {
    policyVersion: POLICY_VERSION,
    accepted: Boolean(row && row.required_accepted && row.policy_version === POLICY_VERSION),
    acceptedVersion: row?.policy_version || null,
    acceptedAt: row?.created_at || null,
    optional: parseOptional(row?.optional),
  };
}

function needsConsent(userRow) {
  return !userRow || userRow.consent_version !== POLICY_VERSION;
}

/** Store a new consent record (history is kept: one row per change). */
async function recordConsent(userId, { accepted, optional }, req, source = 'app') {
  if (!accepted) {
    const err = new Error('Please agree to the privacy notice to use eHealth AI.');
    err.status = 400;
    throw err;
  }
  const ts = now();
  const opt = parseOptional(optional);
  await db.run(`INSERT INTO user_consents (id, user_id, policy_version, terms_version, required_accepted, optional, source, ip, user_agent, created_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`, uuid(),
    userId,
    POLICY_VERSION,
    TERMS_VERSION,
    JSON.stringify(opt),
    source,
    String(req?.ip || '').replace(/^::ffff:/, '').slice(0, 64) || null,
    String(req?.get?.('user-agent') || '').slice(0, 200) || null,
    ts);
  await db.run('UPDATE users SET consent_version = ?, consent_at = ? WHERE id = ?', POLICY_VERSION, ts, userId);
  return await consentStatus(userId);
}

function userRef(userId) {
  // A receipt must not keep the person's identity; a short hash lets support match a request.
  return crypto.createHash('sha256').update(String(userId)).digest('hex').slice(0, 16);
}

async function addReceipt(type, userId, requestedBy, summary) {
  await db.run('INSERT INTO privacy_requests (id, type, user_ref, requested_by, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)', uuid(), type, userRef(userId), requestedBy, summary || null, now());
}

async function all(sql, ...params) {
  try {
    return await db.all(sql, ...params);
  } catch {
    return [];
  }
}

/** Everything stored about a patient, as one JSON document. */
async function exportUserData(userId, requestedBy = 'patient') {
  const user = await db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!user) return null;
  const { password_hash: _pw, ...account } = user;
  const phone = user.phone || null;
  const data = {
    about: {
      exportedAt: now(),
      service: controllerInfo().name,
      policyVersion: POLICY_VERSION,
      note:
        'This file holds everything eHealth AI stores about you on its server. Chat conversations are kept only on your own phone or browser, not on the server.',
    },
    account,
    consents: (await all('SELECT policy_version, terms_version, required_accepted, optional, source, created_at FROM user_consents WHERE user_id = ? ORDER BY created_at', userId)).map(
      (c) => ({ ...c, optional: parseOptional(c.optional) })
    ),
    familyProfiles: await all('SELECT * FROM family_profiles WHERE owner_user_id = ?', userId),
    medicationReminders: await all('SELECT * FROM medication_reminders WHERE user_id = ?', userId),
    reminderEvents: await all('SELECT * FROM reminder_events WHERE user_id = ?', userId),
    healthReadings: await all('SELECT * FROM health_tracker_logs WHERE user_id = ? ORDER BY created_at', userId),
    homeVisits: await all('SELECT * FROM home_visits WHERE user_id = ? ORDER BY created_at', userId),
    doctorConsultations: await all('SELECT * FROM consultations WHERE user_id = ? ORDER BY created_at', userId),
    medicineDeliveries: await all('SELECT * FROM wa_delivery_orders WHERE user_id = ? ORDER BY created_at', userId),
    payments: await all(
      'SELECT id, package_id, paystack_reference, amount_kobo, currency, points_to_credit, status, created_at, completed_at FROM payments WHERE user_id = ? ORDER BY created_at',
      userId
    ),
    pointsHistory: await all('SELECT id, amount, balance_after, type, feature_key, note, created_at FROM point_transactions WHERE user_id = ? ORDER BY created_at', userId),
    featureUsage: await all('SELECT feature_key, points_charged, status, created_at FROM usage_logs WHERE user_id = ? ORDER BY created_at', userId),
    whatsappMessages: await all(
      `SELECT message_type, feature_key, points_charged, status, payload_preview, response_preview, created_at FROM whatsapp_logs
       WHERE user_id = ? ${phone ? 'OR phone = ?' : ''} ORDER BY created_at`,
      ...(phone ? [userId, phone] : [userId])
    ),
    healthAlertsRead: await all('SELECT broadcast_id, read_at FROM health_broadcast_reads WHERE user_id = ?', userId),
  };
  await addReceipt('export', userId, requestedBy, `Exported ${Object.keys(data).length - 1} sections`);
  return data;
}

/**
 * Erase a patient. Health and contact data are deleted. Records the business must
 * keep (payments, completed visits and consultations) stay without anything that
 * identifies the person.
 */
async function deleteUserData(userId, requestedBy = 'patient') {
  const user = await db.get('SELECT * FROM users WHERE id = ?', userId);
  if (!user) return null;
  const phone = user.phone || null;
  const ts = now();
  const counts = {};
  const run = async (label, sql, ...params) => {
    try {
      counts[label] = (counts[label] || 0) + (await db.run(sql, ...params)).changes;
    } catch (err) {
      console.warn(`[privacy] ${label}:`, err.message);
    }
  };

  // Deleted outright
  await run('familyProfiles', 'DELETE FROM family_profiles WHERE owner_user_id = ?', userId);
  await run('reminders', 'DELETE FROM medication_reminders WHERE user_id = ?', userId);
  await run('reminderEvents', 'DELETE FROM reminder_events WHERE user_id = ?', userId);
  await run('healthReadings', 'DELETE FROM health_tracker_logs WHERE user_id = ?', userId);
  await run('whatsappSessions', `DELETE FROM wa_sessions WHERE user_id = ?${phone ? ' OR phone = ?' : ''}`, ...(phone ? [userId, phone] : [userId]));
  await run('whatsappMessages', `DELETE FROM whatsapp_logs WHERE user_id = ?${phone ? ' OR phone = ?' : ''}`, ...(phone ? [userId, phone] : [userId]));
  await run('alertsRead', 'DELETE FROM health_broadcast_reads WHERE user_id = ?', userId);
  await run('featureUsage', 'DELETE FROM usage_logs WHERE user_id = ?', userId);
  await run('pointsHistory', 'DELETE FROM point_transactions WHERE user_id = ?', userId);
  await run('consents', 'DELETE FROM user_consents WHERE user_id = ?', userId);

  // Kept for accounting and service records, with personal details removed
  await run(
    'homeVisits',
    `UPDATE home_visits SET
       status = CASE WHEN status IN ('requested','confirmed','on_the_way','in_progress') THEN 'cancelled' ELSE status END,
       cancel_reason = CASE WHEN status IN ('requested','confirmed','on_the_way','in_progress') THEN 'Patient deleted their account' ELSE NULL END,
       user_id = ?, family_profile_id = NULL, patient_name = 'Deleted patient', patient_phone = '', address = '',
       landmark = NULL, area = NULL, gps_address = NULL, latitude = NULL, longitude = NULL,
       reason = '[deleted]', admin_notes = NULL, visit_summary = NULL, updated_at = ?
     WHERE user_id = ?`,
    DELETED_USER,
    ts,
    userId
  );
  await run(
    'consultations',
    `UPDATE consultations SET
       status = CASE WHEN status IN ('pending','scheduled') THEN 'cancelled' ELSE status END,
       user_id = ?, chief_complaint = NULL, notes = NULL, video_url = NULL, meeting_id = NULL, updated_at = ?
     WHERE user_id = ?`,
    DELETED_USER,
    ts,
    userId
  );
  await run(
    'deliveries',
    `UPDATE wa_delivery_orders SET user_id = ?, medication_name = '[deleted]', delivery_address = NULL WHERE user_id = ?`,
    DELETED_USER,
    userId
  );
  await run('payments', 'UPDATE payments SET user_id = ?, paystack_response = NULL WHERE user_id = ?', DELETED_USER, userId);
  // A health worker's app login goes; their professional record stays with the clinic.
  await run('providerLogin', 'UPDATE home_care_providers SET user_id = NULL WHERE user_id = ?', userId);

  await run('resetCodes', 'DELETE FROM password_resets WHERE user_id = ?', userId);
  await run('rememberedPhones', 'DELETE FROM device_reset_keys WHERE user_id = ?', userId);
  await run('account', 'DELETE FROM users WHERE id = ?', userId);

  // Admin activity log: keep what staff did, but not who the patient was.
  const names = [user.full_name, user.email].filter(Boolean);
  try {
    const rows = await db.all("SELECT id, summary FROM admin_activity WHERE target_id = ?", userId);
    for (const r of rows) {
      let summary = r.summary || '';
      names.forEach((n) => {
        summary = summary
          .split(`patient “${n}”`).join('a deleted patient')
          .split(`“${n}”`).join('a deleted patient')
          .split(n).join('a deleted patient');
      });
      await db.run('UPDATE admin_activity SET target_name = NULL, summary = ? WHERE id = ?', summary, r.id);
    }
    counts.activityScrubbed = rows.length;
  } catch {
    /* activity table may not exist yet */
  }

  const summary = Object.entries(counts)
    .filter(([, n]) => n)
    .map(([k, n]) => `${k}: ${n}`)
    .join(', ');
  await addReceipt('delete', userId, requestedBy, summary);
  console.log(`[privacy] account erased (${requestedBy}) ref=${userRef(userId)} — ${summary}`);
  return { counts, ref: userRef(userId) };
}

/**
 * For app routes that handle health data: the patient must have accepted the
 * current privacy notice. (The app asks first; this is the server-side check.)
 */
async function requireConsent(req, res, next) {
  try {
    const row = await db.get('SELECT consent_version FROM users WHERE id = ?', req.userId);
    if (row && !needsConsent(row)) return next();
    return res.status(403).json({
      error: { code: 'CONSENT_REQUIRED', message: 'Please read and accept the privacy notice to continue.' },
    });
  } catch {
    return next();
  }
}

function listReceipts(limit = 100) {
  return all('SELECT * FROM privacy_requests ORDER BY created_at DESC LIMIT ?', Math.min(limit, 500));
}

async function consentStats() {
  const total = (await db.get('SELECT COUNT(*) AS c FROM users')).c;
  const current = (await db.get('SELECT COUNT(*) AS c FROM users WHERE consent_version = ?', POLICY_VERSION)).c;
  const optional = {};
  for (const c of OPTIONAL_CONSENTS) optional[c.key] = 0;
  const latest = await all(
    `SELECT c.optional FROM user_consents c
     JOIN (SELECT user_id, MAX(created_at) AS m FROM user_consents GROUP BY user_id) x ON x.user_id = c.user_id AND x.m = c.created_at`
  );
  latest.forEach((r) => {
    const o = parseOptional(r.optional);
    for (const k of Object.keys(optional)) if (o[k]) optional[k] += 1;
  });
  return { totalPatients: total, acceptedCurrent: current, pending: total - current, optional };
}

function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Plain-language privacy notice, served at /privacy. */
function noticeHtml() {
  const c = controllerInfo();
  const keepDays = parseInt(process.env.BACKUP_KEEP_DAYS || getSetting('backup_keep_days') || '30', 10) || 30;
  const contact = [c.email && `email <a href="mailto:${escapeHtml(c.email)}">${escapeHtml(c.email)}</a>`, c.phone && `call ${escapeHtml(c.phone)}`]
    .filter(Boolean)
    .join(' or ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy notice — ${escapeHtml(c.name)}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.6;color:#1f2937;max-width:760px;margin:0 auto;padding:28px 20px 60px;background:#f8fafc}
h1{font-size:1.7rem;margin-bottom:4px}h2{font-size:1.15rem;margin-top:28px}
.muted{color:#64748b;font-size:.9rem}.box{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px 18px;margin:16px 0}
li{margin:4px 0}a{color:#2563eb}
</style></head><body>
<h1>Privacy notice</h1>
<p class="muted">${escapeHtml(c.name)} · version ${POLICY_VERSION} · see also our <a href="/terms">Terms of Use</a></p>

<div class="box"><strong>In short:</strong> we use the health information you share only to help you and to run the services you ask for.
We do not sell it. You can download it or delete it at any time in the app under <em>Account → Privacy &amp; data</em>.</div>

<h2>Who is responsible for your data</h2>
<p>${escapeHtml(c.name)}${c.address ? `, ${escapeHtml(c.address)}` : ''} is the data controller under Ghana's Data Protection Act, 2012 (Act 843).
${c.dpcRegistration ? `Data Protection Commission registration number: <strong>${escapeHtml(c.dpcRegistration)}</strong>.` : ''}
${contact ? `For any privacy question or request, ${contact}.` : ''}</p>

<h2>What we collect</h2>
<ul>
<li>Your account: name, email, phone number and password (stored scrambled, never readable).</li>
<li>The type of phone and browser you use (for example “Samsung Galaxy A15 · Android 14 · Chrome”), so we can help you install the app and fix problems.</li>
<li>Health information you give us: symptoms and questions, photos and documents you upload, blood pressure and other readings, medicines and reminders, and family members' profiles you add.</li>
<li>Bookings: home visits (address and location you give), doctor consultations and medicine deliveries.</li>
<li>Payments: amount and Paystack reference. We never see or store your card or mobile money PIN.</li>
<li>Points and which features you used, so we can charge points correctly.</li>
</ul>
<p>Your chat conversations are kept on your own phone or browser, not on our server.</p>

<h2>Why we use it</h2>
<ul>
<li>To give you health guidance and run the services you ask for (with your consent).</li>
<li>To arrange visits, consultations, deliveries and payments you request.</li>
<li>To keep the service safe and working, and to meet our legal duties.</li>
<li>Only if you agree: to send you health tips, and to improve the service using information with your name removed.</li>
</ul>

<h2>Who sees it</h2>
<ul>
<li>Doctors, nurses and other health workers you book see the details they need for your care.</li>
<li>AI and voice services process your messages to answer you. Some run outside Ghana (for example in the United States or Europe). They receive your messages, not your name, email or phone number.</li>
<li>Paystack processes payments. WhatsApp carries messages if you use our WhatsApp service.</li>
<li>Our staff see only the parts of the system their job needs, and every action they take is logged.</li>
</ul>

<h2>How long we keep it</h2>
<ul>
<li>Your account and health information: until you delete your account.</li>
<li>Payment records: kept as long as tax law requires, without your name once you delete your account.</li>
<li>Encrypted backups: deleted information disappears from our backups within ${keepDays} days.</li>
</ul>

<h2>Your rights</h2>
<ul>
<li><strong>See your data:</strong> Account → Privacy &amp; data → Download my data.</li>
<li><strong>Correct it:</strong> edit your profile in the app, or contact us.</li>
<li><strong>Change your choices:</strong> switch optional choices on or off in the app at any time.</li>
<li><strong>Delete it:</strong> Account → Privacy &amp; data → Delete my account. This is permanent.</li>
<li><strong>Complain:</strong> if you are not happy with how we handle your data, you can contact the Data Protection Commission of Ghana (dataprotection.org.gh).</li>
</ul>

<h2>Keeping it safe</h2>
<p>Data is sent over encrypted connections, passwords are scrambled, staff access is limited by role, and backups are encrypted before they leave our server.</p>

<h2>Not a substitute for a doctor</h2>
<p>AI guidance is not a diagnosis. In an emergency call <strong>112</strong> or go to the nearest hospital.</p>
<p class="muted">If this notice changes in an important way, the app will ask you to agree again.</p>
</body></html>`;
}

module.exports = {
  noticeHtml,
  POLICY_VERSION,
  TERMS_VERSION,
  OPTIONAL_CONSENTS,
  REQUIRED_POINTS,
  ensurePrivacyTables,
  controllerInfo,
  noticeContent,
  consentStatus,
  needsConsent,
  requireConsent,
  recordConsent,
  exportUserData,
  deleteUserData,
  listReceipts,
  consentStats,
};
