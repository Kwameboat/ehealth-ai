/**
 * Notifications: one place that saves an alert for a person and sends it to all of their devices.
 *
 *  - In the app/website: GET /api/notifications lists them; the open app checks every few seconds and
 *    plays the eHealth sound (a chime, or a 60-second ring for new home-visit assignments).
 *  - Android app: Firebase Cloud Messaging (FCM). Needs FIREBASE_SERVICE_ACCOUNT and
 *    FIREBASE_GOOGLE_SERVICES_JSON (see COOLIFY.md). The app plays the custom sound itself.
 *  - Installed web app / browsers: Web Push. Works with no setup (keys are made on first start).
 *
 * A "ring" notification (new home visit for a health professional) keeps ringing for up to 60 seconds,
 * until the professional opens it (POST /api/notifications/:id/ack), which also silences their
 * other devices.
 */
const crypto = require('crypto');
const { db } = require('../db');
const webpush = require('web-push');
const { uuid, now } = require('../db/init');
const { getSetting, setSetting } = require('./settings');

const RING_SECONDS = 60;
const WEB_RING_REPEAT_MS = 15000; // browsers can't loop a sound, so re-alert every 15 s
const APP_PACKAGE = 'gh.ehealthai.app';

// ---------------------------------------------------------------- schema

async function ensureNotificationTables() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      screen TEXT,
      ref_id TEXT,
      ring INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      read_at TEXT,
      acked_at TEXT
    )
  `);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at)`);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS push_devices (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      token TEXT NOT NULL UNIQUE,
      keys TEXT,
      label TEXT,
      created_at TEXT NOT NULL,
      last_seen_at TEXT
    )
  `);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices(user_id)`);
  try {
    await db.exec(`ALTER TABLE home_visits ADD COLUMN provider_seen_at TEXT`);
  } catch {
    /* already there */
  }
}

// ---------------------------------------------------------------- configuration

function parseJsonSetting(value) {
  if (!value) return null;
  const text = String(value).trim();
  try {
    return JSON.parse(text.startsWith('{') ? text : Buffer.from(text, 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/** Web Push keys: made once and kept in settings. */
function vapidKeys() {
  let publicKey = getSetting('vapid_public_key');
  let privateKey = getSetting('vapid_private_key');
  if (!publicKey || !privateKey) {
    const k = webpush.generateVAPIDKeys();
    publicKey = k.publicKey;
    privateKey = k.privateKey;
    Promise.all([setSetting('vapid_public_key', publicKey), setSetting('vapid_private_key', privateKey)]).catch((err) =>
      console.warn('[push] could not save VAPID keys:', err.message)
    );
  }
  return { publicKey, privateKey };
}

function vapidSubject() {
  const site = process.env.PUBLIC_SITE_URL || process.env.EXPO_PUBLIC_SITE_URL || 'https://www.ehealthaigh.com';
  return /^https:\/\//.test(site) ? site.replace(/\/+$/, '') : 'https://www.ehealthaigh.com';
}

function serviceAccount() {
  const sa = parseJsonSetting(getSetting('fcm_service_account') || process.env.FIREBASE_SERVICE_ACCOUNT);
  return sa && sa.client_email && sa.private_key && sa.project_id ? sa : null;
}

/** Firebase settings the Android app needs (all public), from google-services.json. */
function firebaseClientConfig() {
  const gs = parseJsonSetting(getSetting('fcm_google_services') || process.env.FIREBASE_GOOGLE_SERVICES_JSON);
  if (!gs?.project_info) return null;
  const clients = Array.isArray(gs.client) ? gs.client : [];
  const client =
    clients.find((c) => c?.client_info?.android_client_info?.package_name === APP_PACKAGE) || clients[0];
  const appId = client?.client_info?.mobilesdk_app_id;
  const apiKey = client?.api_key?.[0]?.current_key;
  if (!appId || !apiKey) return null;
  return {
    apiKey,
    appId,
    projectId: gs.project_info.project_id,
    senderId: String(gs.project_info.project_number || ''),
    storageBucket: gs.project_info.storage_bucket || '',
  };
}

function status() {
  const fcm = firebaseClientConfig();
  return {
    webPush: true,
    androidApp: !!(fcm && serviceAccount()),
    androidAppProblem: !fcm
      ? 'FIREBASE_GOOGLE_SERVICES_JSON is not set'
      : !serviceAccount()
        ? 'FIREBASE_SERVICE_ACCOUNT is not set'
        : null,
  };
}

/** What the app needs to sign up for push on this device. */
function clientConfig() {
  const fcm = serviceAccount() ? firebaseClientConfig() : null;
  return { vapidPublicKey: vapidKeys().publicKey, fcm, ringSeconds: RING_SECONDS };
}

// ---------------------------------------------------------------- devices

async function registerDevice(userId, { kind, token, keys, label } = {}) {
  if (kind === 'webpush') {
    const sub = token && typeof token === 'object' ? token : null;
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) {
      const e = new Error('Invalid push subscription');
      e.status = 400;
      throw e;
    }
    token = sub.endpoint;
    keys = JSON.stringify(sub.keys);
  } else if (kind === 'fcm') {
    if (!token || typeof token !== 'string' || token.length > 4096) {
      const e = new Error('Invalid device token');
      e.status = 400;
      throw e;
    }
    keys = null;
  } else {
    const e = new Error('Unknown device type');
    e.status = 400;
    throw e;
  }
  const t = now();
  const existing = await db.get(`SELECT id FROM push_devices WHERE token = ?`, token);
  if (existing) {
    await db.run(`UPDATE push_devices SET user_id = ?, kind = ?, keys = ?, label = ?, last_seen_at = ? WHERE id = ?`, userId,
      kind,
      keys,
      String(label || '').slice(0, 120),
      t,
      existing.id);
    return existing.id;
  }
  const id = uuid();
  await db.run(`INSERT INTO push_devices (id, user_id, kind, token, keys, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, userId, kind, token, keys, String(label || '').slice(0, 120), t, t);
  return id;
}

async function removeDevice(userId, token) {
  const t = token && typeof token === 'object' ? token.endpoint : token;
  if (!t) return;
  await db.run(`DELETE FROM push_devices WHERE user_id = ? AND token = ?`, userId, String(t));
}

async function devicesFor(userId) {
  return await db.all(`SELECT * FROM push_devices WHERE user_id = ?`, userId);
}

async function dropDevice(id) {
  await db.run(`DELETE FROM push_devices WHERE id = ?`, id);
}

// ---------------------------------------------------------------- sending

let fcmToken = null; // { token, exp }

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function fcmAccessToken(sa) {
  const t = Math.floor(Date.now() / 1000);
  if (fcmToken && fcmToken.exp - 60 > t && fcmToken.email === sa.client_email) return fcmToken.token;
  const tokenUri = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: tokenUri,
      iat: t,
      exp: t + 3600,
    })
  );
  const signature = b64url(crypto.createSign('RSA-SHA256').update(`${header}.${claims}`).sign(sa.private_key));
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${header}.${claims}.${signature}`,
    }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`Firebase sign-in failed (${res.status})`);
  fcmToken = { token: data.access_token, exp: t + (Number(data.expires_in) || 3600), email: sa.client_email };
  return fcmToken.token;
}

async function sendFcm(device, payload) {
  const sa = serviceAccount();
  if (!sa) return;
  const data = {};
  for (const [k, v] of Object.entries(payload)) data[k] = v == null ? '' : String(v);
  const message = {
    token: device.token,
    data,
    android: { priority: 'HIGH', ttl: payload.ring === '1' || payload.ring === true ? `${RING_SECONDS}s` : '86400s' },
  };
  const base = process.env.FCM_API_BASE || 'https://fcm.googleapis.com'; // overridable for tests
  const startedAt = Date.now();
  const track = (ok, status, detail) =>
    require('./apiUsage').recordApiCall('push', { kind: 'Android (Firebase)', ok, status, units: 1, latencyMs: Date.now() - startedAt, detail });
  let res;
  try {
    res = await fetch(`${base}/v1/projects/${sa.project_id}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await fcmAccessToken(sa)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
  } catch (err) {
    track(false, 0, err.message);
    throw err;
  }
  track(res.ok, res.status, res.ok ? '' : `HTTP ${res.status}`);
  if (res.ok) return;
  const body = await res.json().catch(() => ({}));
  const code = JSON.stringify(body?.error?.details || '') + (body?.error?.status || '');
  if (res.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/.test(code)) {
    await dropDevice(device.id);
    return;
  }
  throw new Error(`FCM ${res.status} ${body?.error?.message || ''}`.trim());
}

async function sendWebPush(device, payload) {
  const { publicKey, privateKey } = vapidKeys();
  let keys;
  try {
    keys = JSON.parse(device.keys || '{}');
  } catch {
    keys = {};
  }
  const ring = payload.ring === true;
  const startedAt = Date.now();
  const track = (ok, status, detail) =>
    require('./apiUsage').recordApiCall('push', { kind: 'Browser (Web Push)', ok, status, units: 1, latencyMs: Date.now() - startedAt, detail });
  try {
    const r = await webpush.sendNotification({ endpoint: device.token, keys }, JSON.stringify(payload), {
      TTL: ring ? RING_SECONDS : 86400,
      urgency: 'high',
      topic: payload.id ? String(payload.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 32) : undefined,
      vapidDetails: { subject: vapidSubject(), publicKey, privateKey },
    });
    track(true, r?.statusCode || 201);
  } catch (err) {
    track(false, err?.statusCode || 0, err?.message);
    if (err?.statusCode === 404 || err?.statusCode === 410) {
      await dropDevice(device.id);
      return;
    }
    throw err;
  }
}

/** Sends to every device of the person; problems are logged, never thrown. */
async function pushToUser(userId, payload, { only } = {}) {
  const devices = (await devicesFor(userId)).filter((d) => !only || d.kind === only);
  await Promise.allSettled(
    devices.map((d) =>
      (d.kind === 'fcm' ? sendFcm(d, payload) : sendWebPush(d, payload)).catch((err) =>
        console.warn(`[notifications] ${d.kind} send failed:`, err.message)
      )
    )
  );
}

function payloadFor(n) {
  return {
    type: 'notify',
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body || '',
    screen: n.screen || '',
    ring: !!n.ring,
    ringSeconds: RING_SECONDS,
    createdAt: n.created_at,
  };
}

function mapRow(n) {
  return {
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body || '',
    screen: n.screen || null,
    refId: n.ref_id || null,
    ring: !!n.ring,
    createdAt: n.created_at,
    readAt: n.read_at || null,
    ackedAt: n.acked_at || null,
  };
}

/**
 * Save a notification for a person and send it to their devices.
 * kind: 'assignment' | 'visit' | 'reminder' | 'broadcast' | 'general'
 * ring: keep ringing (up to 60 s) until opened — for new home-visit assignments.
 */
async function notifyUser(userId, { kind = 'general', title, body = '', screen = null, refId = null, ring = false } = {}) {
  if (!userId || !title) return null;
  const n = {
    id: uuid(),
    user_id: userId,
    kind,
    title: String(title).slice(0, 140),
    body: String(body || '').slice(0, 600),
    screen: screen ? String(screen).slice(0, 60) : null,
    ref_id: refId ? String(refId) : null,
    ring: ring ? 1 : 0,
    created_at: now(),
  };
  await db.run(`INSERT INTO notifications (id, user_id, kind, title, body, screen, ref_id, ring, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, n.id, n.user_id, n.kind, n.title, n.body, n.screen, n.ref_id, n.ring, n.created_at);

  const payload = payloadFor(n);
  pushToUser(userId, payload).catch(() => {});
  if (ring) {
    // Browsers can't loop a sound: alert them again every 15 s until opened or 60 s have passed.
    const started = Date.now();
    const again = async () => {
      if (Date.now() - started >= RING_SECONDS * 1000 - 1000) return;
      const row = await db.get(`SELECT acked_at FROM notifications WHERE id = ?`, n.id);
      if (!row || row.acked_at) return;
      pushToUser(userId, { ...payload, repeat: true }, { only: 'webpush' }).catch(() => {});
      schedule();
    };
    const schedule = () => {
      const t = setTimeout(again, WEB_RING_REPEAT_MS);
      if (t.unref) t.unref();
    };
    schedule();
  }
  return mapRow(n);
}

/** Admin health alerts: sent to every device (the alerts themselves are listed from health_broadcasts). */
async function pushBroadcast({ id, title, message }) {
  const devices = await db.all(`SELECT DISTINCT user_id FROM push_devices`);
  const payload = {
    type: 'notify',
    id: `b:${id}`,
    kind: 'broadcast',
    title: String(title || 'Health alert').slice(0, 140),
    body: String(message || '').slice(0, 600),
    screen: 'HealthAlerts',
    ring: false,
    createdAt: now(),
  };
  return Promise.allSettled(devices.map((d) => pushToUser(d.user_id, payload)));
}

// ---------------------------------------------------------------- reading

async function listForUser(userId, { limit = 50 } = {}) {
  const own = (await db.all(`SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`, userId, limit))
    .map(mapRow);
  const broadcasts = (await db.all(`SELECT b.id, b.title, b.message, b.created_at, r.read_at
         FROM health_broadcasts b
         LEFT JOIN health_broadcast_reads r ON r.broadcast_id = b.id AND r.user_id = ?
        ORDER BY b.created_at DESC LIMIT 20`, userId))
    .map((b) => ({
      id: `b:${b.id}`,
      kind: 'broadcast',
      title: b.title || 'Health alert',
      body: b.message || '',
      screen: 'HealthAlerts',
      refId: b.id,
      ring: false,
      createdAt: b.created_at,
      readAt: b.read_at || null,
      ackedAt: b.read_at || null,
    }));
  const items = [...own, ...broadcasts].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit);
  return { items, unread: items.filter((i) => !i.readAt).length, serverTime: now() };
}

async function markRead(userId, id) {
  const t = now();
  if (String(id).startsWith('b:')) {
    const bid = String(id).slice(2);
    const exists = await db.get(`SELECT id FROM health_broadcasts WHERE id = ?`, bid);
    if (exists) {
      await db.run(`INSERT INTO health_broadcast_reads (id, broadcast_id, user_id, read_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`, uuid(), bid, userId, t);
    }
    return;
  }
  await db.run(`UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ?`, t, id, userId);
}

async function markAllRead(userId) {
  const t = now();
  await db.run(`UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL`, t, userId);
  const unread = await db.all(`SELECT b.id FROM health_broadcasts b
        LEFT JOIN health_broadcast_reads r ON r.broadcast_id = b.id AND r.user_id = ?
       WHERE r.id IS NULL`, userId);
  for (const b of unread) await markRead(userId, `b:${b.id}`);
}

/** The person opened the alert: stop ringing everywhere and record that they saw it. */
async function acknowledge(userId, id) {
  const n = await db.get(`SELECT * FROM notifications WHERE id = ? AND user_id = ?`, id, userId);
  if (!n) {
    await markRead(userId, id);
    return null;
  }
  const t = now();
  await db.run(`UPDATE notifications SET acked_at = COALESCE(acked_at, ?), read_at = COALESCE(read_at, ?) WHERE id = ?`, t, t, id);
  if (n.kind === 'assignment' && n.ref_id) {
    await db.run(`UPDATE home_visits SET provider_seen_at = COALESCE(provider_seen_at, ?) WHERE id = ?`, t, n.ref_id);
  }
  if (n.ring && !n.acked_at) pushToUser(userId, { type: 'cancel', id }).catch(() => {});
  return mapRow({ ...n, acked_at: n.acked_at || t, read_at: n.read_at || t });
}

// ---------------------------------------------------------------- medication reminders

let reminderTimer = null;

async function runDueReminders(at = new Date()) {
  const { computeNextFire } = require('../routes/health');
  const nowIso = at.toISOString();
  const due = await db.all(`SELECT * FROM medication_reminders
        WHERE is_active = 1 AND next_fire_at IS NOT NULL AND next_fire_at <= ?
          AND (ends_at IS NULL OR ends_at = '' OR ends_at > ?)`, nowIso, nowIso);
  let sent = 0;
  for (const r of due) {
    let times = [];
    try {
      times = JSON.parse(r.schedule_times || '[]');
    } catch {
      times = [];
    }
    const next = computeNextFire(times, new Date(at.getTime() + 1000));
    await db.run(`UPDATE medication_reminders SET next_fire_at = ?, updated_at = ? WHERE id = ?`, next, now(), r.id);
    // Missed while the server was down for a long time? Move on without an old alert.
    if (at.getTime() - new Date(r.next_fire_at).getTime() > 30 * 60 * 1000) continue;
    await notifyUser(r.user_id, {
      kind: 'reminder',
      title: `Time for your medicine: ${r.medication_name}`,
      body: [r.dosage_text, 'Tap to mark it as taken.'].filter(Boolean).join(' · '),
      screen: 'MedicationReminders',
      refId: r.id,
    });
    sent += 1;
  }
  return sent;
}

function startReminderScheduler() {
  if (reminderTimer || process.env.REMINDER_SCHEDULER === 'off') return;
  const tick = async () => {
    try {
      await runDueReminders();
    } catch (err) {
      console.warn('[notifications] reminder check failed:', err.message);
    }
  };
  reminderTimer = setInterval(tick, 30 * 1000);
  if (reminderTimer.unref) reminderTimer.unref();
  setTimeout(tick, 5000).unref?.();
}

module.exports = {
  RING_SECONDS,
  ensureNotificationTables,
  clientConfig,
  status,
  registerDevice,
  removeDevice,
  notifyUser,
  pushBroadcast,
  pushToUser,
  listForUser,
  markRead,
  markAllRead,
  acknowledge,
  runDueReminders,
  startReminderScheduler,
  firebaseClientConfig,
};
