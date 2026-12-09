/**
 * Admin activity log: who did what in the admin dashboard, and when.
 *
 * Every change made through /admin/api is recorded automatically by
 * activityLogger (plus sign-ins and opening a patient's record), with a
 * plain-language summary. Secret values (passwords, API keys, tokens) are never stored.
 */
const { uuid, now } = require('../db/init');
const { db } = require('../db');

const RETENTION_DAYS = Math.max(30, parseInt(process.env.ADMIN_ACTIVITY_RETENTION_DAYS || '365', 10) || 365);
const SECRET_KEY_RE = /pass|secret|token|api_?key|apikey|^key$|authorization|credential/i;

async function ensureActivityTable() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS admin_activity (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      admin_id TEXT,
      admin_username TEXT,
      admin_name TEXT,
      kind TEXT NOT NULL,
      action TEXT NOT NULL,
      module TEXT,
      outcome TEXT NOT NULL DEFAULT 'ok',
      summary TEXT NOT NULL,
      target_type TEXT,
      target_id TEXT,
      target_name TEXT,
      method TEXT,
      path TEXT,
      status INTEGER,
      details TEXT,
      ip TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_admin_activity_created ON admin_activity (created_at);
    CREATE INDEX IF NOT EXISTS idx_admin_activity_admin ON admin_activity (admin_id, created_at);
  `);
}

/** Copy of a request body that is safe to keep: no secrets, short strings. */
function safeDetails(value, depth = 0) {
  if (value == null) return value;
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (typeof value !== 'object') return value;
  if (depth > 3) return '…';
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => safeDetails(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value).slice(0, 40)) {
    if (SECRET_KEY_RE.test(k)) {
      out[k] = v ? '[hidden]' : v;
    } else {
      out[k] = safeDetails(v, depth + 1);
    }
  }
  return out;
}

function clientIp(req) {
  return String(req?.ip || req?.socket?.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 64) || null;
}

/** Write one entry. Never throws: logging must not break the action itself. */
async function recordActivity(entry, req) {
  try {
    const admin = entry.admin || req?.admin || null;
    let details = entry.details === undefined ? null : safeDetails(entry.details);
    let detailsJson = details == null ? null : JSON.stringify(details);
    if (detailsJson && detailsJson.length > 4000) detailsJson = JSON.stringify({ note: 'details too long to keep' });
    await db.run(`INSERT INTO admin_activity (id, created_at, admin_id, admin_username, admin_name, kind, action, module, outcome,
           summary, target_type, target_id, target_name, method, path, status, details, ip, user_agent)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, uuid(),
        now(),
        admin?.id || null,
        entry.username || admin?.username || null,
        admin?.fullName || admin?.full_name || null,
        entry.kind || 'change',
        entry.action || 'other',
        entry.module || null,
        entry.outcome || 'ok',
        String(entry.summary || '').slice(0, 500),
        entry.target?.type || null,
        entry.target?.id || null,
        entry.target?.name ? String(entry.target.name).slice(0, 160) : null,
        req?.method || null,
        req ? String(req.baseUrl + req.path).slice(0, 200) : null,
        entry.status || null,
        detailsJson,
        clientIp(req),
        req ? String(req.get?.('user-agent') || '').slice(0, 200) || null : null);
  } catch (err) {
    console.warn('[activity] could not record:', err.message);
  }
}

// ---------- Turning requests into plain sentences ----------

async function lookup(sql, id) {
  try {
    return await db.get(sql, id) || null;
  } catch {
    return null;
  }
}

const name = {
  patient: async (id) => {
    const r = await lookup('SELECT full_name, email FROM users WHERE id = ?', id);
    return r ? r.full_name || r.email : null;
  },
  rule: async (id) => (await lookup('SELECT feature_name FROM point_rules WHERE id = ?', id))?.feature_name,
  pkg: async (id) => (await lookup('SELECT name FROM point_packages WHERE id = ?', id))?.name,
  doctor: async (id) => (await lookup('SELECT full_name FROM doctors WHERE id = ?', id))?.full_name,
  provider: async (id) => (await lookup('SELECT full_name FROM home_care_providers WHERE id = ?', id))?.full_name,
  service: async (id) => (await lookup('SELECT name FROM home_care_services WHERE id = ?', id))?.name,
  visit: async (id) => {
    const r = await lookup('SELECT patient_name FROM home_visits WHERE id = ?', id);
    return r ? `${r.patient_name}'s visit` : null;
  },
  consultation: async (id) => {
    const r = await lookup(
      `SELECT u.full_name AS p, u.email AS e, d.full_name AS d FROM consultations c
       LEFT JOIN users u ON u.id = c.user_id LEFT JOIN doctors d ON d.id = c.doctor_id WHERE c.id = ?`,
      id
    );
    return r ? `${r.p || r.e || 'patient'} with ${r.d || 'doctor'}` : null;
  },
  admin: async (id) => {
    const r = await lookup('SELECT full_name, username FROM admins WHERE id = ?', id);
    return r ? r.full_name || r.username : null;
  },
};

const q = (s, fallback = 'an item') => (s ? `“${s}”` : fallback);
const fieldList = (body, skip = []) =>
  Object.keys(body || {})
    .filter((k) => !skip.includes(k))
    .map((k) => k.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').toLowerCase())
    .join(', ');
const onOff = (v) => (v ? 'on' : 'off');

/**
 * [method, path pattern, module, action, target(type, lookup), describe(ctx)]
 * ctx: { body, m (regex match), t (target name), res (JSON sent back), status }
 */
const ROUTES = [
  ['POST', /^\/password$/, null, 'account.password', null, () => 'Changed their own password', 'auth'],
  ['POST', /^\/logout$/, null, 'account.signout', null, () => 'Signed out', 'auth'],

  ['GET', /^\/users\/([^/]+)$/, 'users', 'patient.view', ['patient', name.patient], ({ t }) => `Opened the patient record of ${q(t, 'a patient')}`, 'view'],
  ['POST', /^\/users\/([^/]+)\/export$/, 'users', 'privacy.export', ['patient', name.patient], ({ t }) => `Downloaded all data of patient ${q(t, 'a patient')} (privacy request)`],
  ['DELETE', /^\/users\/([^/]+)$/, 'users', 'privacy.delete', ['patient', name.patient], ({ res }) => `Deleted a patient's account and health data (privacy request${res?.ref ? `, ref ${res.ref}` : ''})`],
  ['PATCH', /^\/users\/([^/]+)$/, 'users', 'patient.update', ['patient', name.patient], ({ body, t }) => {
    if (body.isActive === false) return `Suspended patient ${q(t)}`;
    if (body.isActive === true && Object.keys(body).length === 1) return `Reactivated patient ${q(t)}`;
    return `Edited patient ${q(t)} (${fieldList(body)})`;
  }],
  ['POST', /^\/users\/([^/]+)\/password-reset-code$/, 'users', 'patient.reset_code', ['patient', name.patient], ({ t }) => `Made a one-time password reset code for ${q(t, 'a patient')}`],
  ['POST', /^\/users\/([^/]+)\/points$/, 'users', 'patient.points', ['patient', name.patient], ({ body, t, res }) => {
    const n = parseInt(body.amount, 10) || 0;
    const s = n >= 0 ? `Added ${n} points to ${q(t, 'a patient')}` : `Removed ${Math.abs(n)} points from ${q(t, 'a patient')}`;
    return `${s}${res?.balance !== undefined ? ` (new balance ${res.balance})` : ''}${body.note ? ` — note: ${String(body.note).slice(0, 80)}` : ''}`;
  }],

  ['PUT', /^\/point-rules\/([^/]+)$/, 'points', 'points.rule', ['rule', name.rule], ({ body, t }) => {
    const bits = [];
    if (body.pointsCost !== undefined) bits.push(`cost → ${body.pointsCost} points`);
    if (body.isActive !== undefined) bits.push(`turned ${onOff(body.isActive)}`);
    const rest = fieldList(body, ['pointsCost', 'isActive']);
    if (rest) bits.push(`edited ${rest}`);
    return `Changed AI cost rule ${q(t)}${bits.length ? `: ${bits.join(', ')}` : ''}`;
  }],
  ['PUT', /^\/settings$/, 'settings', 'settings.update', null, ({ body }) => {
    const s = body.settings || {};
    if (s.points_enabled === 'false' || s.points_enabled === false) {
      if (Object.keys(s).length === 1) return 'Used Emergency Override: turned point charges OFF (AI free for everyone)';
    }
    const parts = Object.entries(s).map(([k, v]) => (SECRET_KEY_RE.test(k) ? `${k} (hidden)` : `${k} → ${String(v).slice(0, 40)}`));
    return `Changed settings: ${parts.join(', ') || 'nothing'}`;
  }],
  ['PUT', /^\/integrations$/, 'settings', 'settings.keys', null, ({ body }) => {
    const changed = Object.entries(body || {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '' && !String(v).includes('••••'))
      .map(([k]) => k.replace(/([A-Z])/g, ' $1').toLowerCase());
    return `Updated API keys & integrations: ${changed.join(', ') || 'no changes'}`;
  }],
  ['POST', /^\/backups\/run$/, 'backups', 'backups.run', null, ({ res }) => `Ran a backup now${res?.backup?.name ? ` (${res.backup.name}${res.backup.remote ? ', sent off the server' : ', kept on the server only'})` : ''}`],
  ['POST', /^\/backups\/test-restore$/, 'backups', 'backups.test', null, ({ res }) => `Tested restoring a backup${res?.result ? `: ${res.result.ok ? 'OK' : 'FAILED'}` : ''}`],
  ['PUT', /^\/backups\/settings$/, 'backups', 'backups.settings', null, ({ body }) => {
    const changed = Object.entries(body || {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '' && !String(v).includes('••••'))
      .map(([k]) => k.replace(/([A-Z])/g, ' $1').toLowerCase());
    return `Changed backup settings: ${changed.join(', ') || 'no changes'}`;
  }],
  ['GET', /^\/backups\/download$/, 'backups', 'backups.download', null, ({ req }) => `Downloaded backup file ${String(req?.query?.name || '').slice(0, 80)}`, 'view'],
  ['POST', /^\/ai-test$/, 'system', 'system.ai_test', null, () => 'Ran the AI connection test'],

  ['POST', /^\/point-packages$/, 'packages', 'packages.create', null, ({ body }) => `Added points package ${q(body.name)} (${body.points} points for ${body.priceMajor})`],
  ['PUT', /^\/point-packages\/([^/]+)$/, 'packages', 'packages.update', ['package', name.pkg], ({ body, t }) => `Edited points package ${q(t)} (${fieldList(body)})`],
  ['DELETE', /^\/point-packages\/([^/]+)$/, 'packages', 'packages.delete', ['package', name.pkg], ({ t }) => `Deleted points package ${q(t)}`],

  ['POST', /^\/doctors$/, 'doctors', 'doctors.create', null, ({ body }) => `Added doctor ${q(body.fullName)}${body.specialty ? ` (${body.specialty})` : ''}`],
  ['PATCH', /^\/doctors\/([^/]+)$/, 'doctors', 'doctors.update', ['doctor', name.doctor], ({ body, t }) =>
    body.isActive !== undefined && Object.keys(body).length === 1
      ? `${body.isActive ? 'Activated' : 'Deactivated'} doctor ${q(t)}`
      : `Edited doctor ${q(t)} (${fieldList(body)})`],
  ['DELETE', /^\/doctors\/([^/]+)$/, 'doctors', 'doctors.delete', ['doctor', name.doctor], ({ t }) => `Removed doctor ${q(t)}`],
  ['POST', /^\/doctors\/([^/]+)\/availability$/, 'doctors', 'doctors.availability', ['doctor', name.doctor], ({ t }) => `Added available hours for doctor ${q(t)}`],
  ['DELETE', /^\/doctors\/([^/]+)\/availability\/[^/]+$/, 'doctors', 'doctors.availability', ['doctor', name.doctor], ({ t }) => `Removed available hours for doctor ${q(t)}`],
  ['PATCH', /^\/consultations\/([^/]+)$/, 'doctors', 'consultations.update', ['consultation', name.consultation], ({ body, t }) => `Marked consultation (${t || 'unknown'}) as ${String(body.status || '').replace(/_/g, ' ')}`],

  ['POST', /^\/broadcasts$/, 'broadcasts', 'broadcasts.send', null, ({ body }) => `Sent health broadcast ${q(body.title || String(body.message || '').slice(0, 60))}`],

  ['POST', /^\/home-visits\/providers$/, 'homevisits', 'homevisits.provider.create', null, ({ body }) => `Added health worker ${q(body.fullName)}${body.profession ? ` (${body.profession})` : ''}`],
  ['PATCH', /^\/home-visits\/providers\/([^/]+)$/, 'homevisits', 'homevisits.provider.update', ['provider', name.provider], ({ body, t }) =>
    body.isActive !== undefined && Object.keys(body).length === 1
      ? `${body.isActive ? 'Activated' : 'Deactivated'} health worker ${q(t)}`
      : `Edited health worker ${q(t)} (${fieldList(body)})`],
  ['POST', /^\/home-visits\/providers\/([^/]+)\/login$/, 'homevisits', 'homevisits.provider.login', ['provider', name.provider], ({ t }) => `Set the app login for health worker ${q(t)}`],
  ['POST', /^\/home-visits\/services$/, 'homevisits', 'homevisits.service.create', null, ({ body }) => `Added home-visit service ${q(body.name)}`],
  ['PATCH', /^\/home-visits\/services\/([^/]+)$/, 'homevisits', 'homevisits.service.update', ['service', name.service], ({ body, t }) => `Edited home-visit service ${q(t)} (${fieldList(body)})`],
  ['PATCH', /^\/home-visits\/([^/]+)$/, 'homevisits', 'homevisits.visit.update', ['visit', name.visit], async ({ body, t }) => {
    const bits = [];
    if (body.status) bits.push(`status → ${String(body.status).replace(/_/g, ' ')}`);
    if (body.providerId !== undefined) bits.push(body.providerId ? `assigned to ${q(await name.provider(body.providerId))}` : 'unassigned the health worker');
    const rest = fieldList(body, ['status', 'providerId']);
    if (rest) bits.push(`edited ${rest}`);
    return `Updated ${t || 'a home visit'}: ${bits.join(', ') || 'no changes'}`;
  }],

  ['POST', /^\/admins$/, 'team', 'team.create', null, ({ body }) => `Added team member ${q(body.fullName)} (@${String(body.username || '').toLowerCase()}, ${body.role === 'owner' ? 'Owner' : 'Staff'})`],
  ['PATCH', /^\/admins\/([^/]+)$/, 'team', 'team.update', ['admin', name.admin], ({ body, t }) => {
    const bits = [];
    if (body.isActive === false) bits.push('turned off their account');
    if (body.isActive === true) bits.push('turned their account back on');
    if (body.role) bits.push(`role → ${body.role === 'owner' ? 'Owner' : 'Staff'}`);
    if (body.permissions && body.role !== 'owner') {
      const p = Object.entries(body.permissions).filter(([, v]) => v && v !== 'none').map(([k, v]) => `${k}:${v}`);
      bits.push(`access → ${p.join(', ') || 'none'}`);
    }
    if (body.fullName !== undefined || body.email !== undefined) bits.push('edited name/email');
    return `Changed team member ${q(t)}: ${bits.join('; ') || 'no changes'}`;
  }],
  ['POST', /^\/admins\/([^/]+)\/reset-password$/, 'team', 'team.reset_password', ['admin', name.admin], ({ t }) => `Reset the password of ${q(t)}`],
  ['DELETE', /^\/admins\/([^/]+)$/, 'team', 'team.delete', ['admin', name.admin], ({ t }) => `Removed team member ${q(t)}`],

  ['GET', /^\/activity\/export\.csv$/, 'activity', 'activity.export', null, () => 'Downloaded the activity log (CSV)', 'view'],
];

const AREA_NAMES = {
  dashboard: 'the Dashboard', usage: 'Analytics', transactions: 'Analytics', users: 'Patient records',
  'point-rules': 'AI & points rules', 'system-status': 'System status', 'point-packages': 'the Points shop',
  payments: 'Payments', doctors: 'Doctors', consultations: 'Consultations', broadcasts: 'Health broadcasts',
  'delivery-orders': 'Medicine delivery', 'home-visits': 'Home visits', whatsapp: 'WhatsApp',
  settings: 'Settings', integrations: 'Settings & API keys', admins: 'Team & Access', activity: 'the Activity log', privacy: 'Privacy', backups: 'Backups',
};

const WA_WORDS = { connect: 'connected', logout: 'logged out', create: 'created', pair: 'paired', broadcast: 'sent a broadcast', config: 'changed settings', 'register-webhook': 'registered the webhook' };

function matchRoute(method, path) {
  for (const r of ROUTES) {
    if (r[0] !== method) continue;
    const m = path.match(r[1]);
    if (m) return { def: r, m };
  }
  if (method !== 'GET' && /^\/whatsapp(\/|$)/.test(path)) {
    const last = path.split('/').filter(Boolean).pop();
    return {
      def: [method, null, 'whatsapp', `whatsapp.${last}`, null, () => `WhatsApp: ${WA_WORDS[last] || last.replace(/-/g, ' ')}`],
      m: [],
    };
  }
  return null;
}

/**
 * Express middleware for the admin API (after requireAdminAuth). Records every
 * change, every blocked attempt and opening a patient record, once the response is sent.
 */
async function activityLogger(req, res, next) {
  const method = req.method;
  const path = req.path;
  const hit = matchRoute(method, path);
  // Reads are not logged except the ones listed above; blocked reads are.
  if (method === 'GET' && !hit) {
    res.on('finish', async () => {
      if (res.statusCode === 403 && req.admin) {
        await recordActivity(
          { kind: 'denied', action: 'denied', outcome: 'denied', status: 403, summary: `Was blocked from opening ${AREA_NAMES[path.split('/')[1]] || path.split('/')[1] || 'a page'}` },
          req
        );
      }
    });
    return next();
  }
  if (method === 'OPTIONS' || method === 'HEAD') return next();

  const def = hit?.def;
  let target = null;
  if (def?.[4] && hit.m[1]) {
    const [type, fn] = def[4];
    let name = null;
    try {
      name = (await fn(hit.m[1])) || null;
    } catch {
      /* name stays empty */
    }
    target = { type, id: hit.m[1], name };
  }
  const body = req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? { ...req.body } : {};

  let sent;
  const origJson = res.json.bind(res);
  res.json = (data) => {
    sent = data;
    return origJson(data);
  };

  res.on('finish', async () => {
    if (!req.admin) return;
    const status = res.statusCode;
    // An erased patient's name must not stay in the log.
    if (def?.[3] === 'privacy.delete' && target && status < 400) target.name = null;
    if (method === 'GET' && status >= 400 && status !== 403) return;
    const outcome = status === 403 ? 'denied' : status >= 400 ? 'failed' : 'ok';
    // A team member added here: name them from the reply.
    if (!target && def && sent?.admin?.id && /^team\./.test(def[3])) {
      target = { type: 'admin', id: sent.admin.id, name: sent.admin.fullName || sent.admin.username };
    }
    let summary;
    try {
      summary = def ? await def[5]({ body, m: hit.m, t: target?.name, res: sent, status, req }) : `${method} ${path}`;
    } catch {
      summary = `${method} ${path}`;
    }
    if (outcome === 'denied') summary = `Blocked (no access): ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`;
    if (outcome === 'failed') {
      const why = sent?.error?.message ? ` — ${String(sent.error.message).slice(0, 120)}` : '';
      summary = `Failed: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}${why}`;
    }
    await recordActivity(
      {
        kind: outcome === 'denied' ? 'denied' : def?.[6] || 'change',
        action: def?.[3] || 'other',
        module: def?.[2] || null,
        outcome,
        status,
        summary,
        target,
        details: method === 'GET' ? undefined : Object.keys(body).length ? body : undefined,
      },
      req
    );
  });
  next();
}

// ---------- Reading the log ----------

function buildFilter(query = {}) {
  const where = [];
  const params = [];
  if (query.adminId) {
    where.push('admin_id = ?');
    params.push(String(query.adminId));
  }
  if (query.module) {
    where.push('module = ?');
    params.push(String(query.module));
  }
  if (query.kind) {
    if (query.kind === 'problems') where.push("outcome != 'ok'");
    else {
      where.push('kind = ?');
      params.push(String(query.kind));
    }
  }
  if (query.from) {
    where.push('created_at >= ?');
    params.push(new Date(`${query.from}T00:00:00`).toISOString());
  }
  if (query.to) {
    where.push('created_at <= ?');
    params.push(new Date(`${query.to}T23:59:59.999`).toISOString());
  }
  if (query.q) {
    const like = `%${String(query.q).trim().slice(0, 80).toLowerCase()}%`;
    where.push('(lower(summary) LIKE ? OR lower(coalesce(admin_username, \'\')) LIKE ? OR lower(coalesce(admin_name, \'\')) LIKE ? OR lower(coalesce(target_name, \'\')) LIKE ? OR coalesce(ip, \'\') LIKE ?)');
    params.push(like, like, like, like, like);
  }
  return { where, params };
}

function rowOut(r) {
  let details = null;
  try {
    details = r.details ? JSON.parse(r.details) : null;
  } catch {
    details = null;
  }
  return {
    id: r.id,
    at: r.created_at,
    adminId: r.admin_id,
    username: r.admin_username,
    name: r.admin_name,
    kind: r.kind,
    action: r.action,
    module: r.module,
    outcome: r.outcome,
    summary: r.summary,
    target: r.target_type ? { type: r.target_type, id: r.target_id, name: r.target_name } : null,
    method: r.method,
    path: r.path,
    status: r.status,
    details,
    ip: r.ip,
    userAgent: r.user_agent,
  };
}

async function listActivity(query = {}) {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 50, 1), 200);
  const { where, params } = buildFilter(query);
  if (query.before) {
    where.push('created_at < ?');
    params.push(String(query.before));
  }
  const sql = `SELECT * FROM admin_activity ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ?`;
  const rows = await db.all(sql, ...params, limit + 1);
  return { items: rows.slice(0, limit).map(rowOut), hasMore: rows.length > limit };
}

async function exportActivity(query = {}) {
  const { where, params } = buildFilter(query);
  const sql = `SELECT * FROM admin_activity ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT 20000`;
  return (await db.all(sql, ...params)).map(rowOut);
}

async function activityStats() {
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  return {
    last24h: (await db.get('SELECT COUNT(*) AS c FROM admin_activity WHERE created_at >= ?', since)).c,
    changes24h: (await db.get("SELECT COUNT(*) AS c FROM admin_activity WHERE created_at >= ? AND kind = 'change' AND outcome = 'ok'", since)).c,
    problems24h: (await db.get("SELECT COUNT(*) AS c FROM admin_activity WHERE created_at >= ? AND outcome != 'ok'", since)).c,
    signins24h: (await db.get("SELECT COUNT(*) AS c FROM admin_activity WHERE created_at >= ? AND action = 'account.signin' AND outcome = 'ok'", since)).c,
  };
}

async function pruneActivity() {
  try {
    const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 3600 * 1000).toISOString();
    await db.run('DELETE FROM admin_activity WHERE created_at < ?', cutoff);
  } catch (err) {
    console.warn('[activity] prune failed:', err.message);
  }
}

module.exports = {
  ensureActivityTable,
  recordActivity,
  activityLogger,
  listActivity,
  exportActivity,
  activityStats,
  pruneActivity,
  RETENTION_DAYS,
};
