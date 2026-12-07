/** Admin: home visit dispatch, health personnel and service price list — mounted at /admin/api/home-visits */
const express = require('express');
const { getDb, uuid, now } = require('../db/init');
const hv = require('../services/homeVisits');

const router = express.Router();

function fail(res, e) {
  if (!e.status || e.status >= 500) console.error('[admin home-visits]', e);
  res.status(e.status || 500).json({ error: { message: e.message || 'Request failed' } });
}

function toKobo(major) {
  const n = Number(major);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

// ----- Health personnel -----

router.get('/providers', (req, res) => {
  const rows = getDb()
    .prepare(
      `SELECT p.*, u.email AS login_email FROM home_care_providers p
       LEFT JOIN users u ON u.id = p.user_id ORDER BY p.is_active DESC, p.full_name`
    )
    .all();
  const load = {};
  for (const r of getDb()
    .prepare(
      `SELECT provider_id, COUNT(*) AS c FROM home_visits
       WHERE provider_id IS NOT NULL AND status IN ('confirmed','on_the_way','in_progress') GROUP BY provider_id`
    )
    .all()) {
    load[r.provider_id] = r.c;
  }
  res.json({ providers: rows.map((r) => ({ ...hv.mapProvider(r), activeVisits: load[r.id] || 0 })) });
});

router.post('/providers', (req, res) => {
  try {
    const b = req.body || {};
    const fullName = hv.cleanText(b.fullName, 120);
    const profession = hv.cleanText(b.profession, 80);
    if (!fullName || !profession) return res.status(400).json({ error: { message: 'Name and profession are required' } });
    const phone = b.phone ? hv.cleanPhone(b.phone) : null;
    if (b.phone && !phone) return res.status(400).json({ error: { message: 'Invalid phone number' } });
    const id = uuid();
    const ts = now();
    getDb()
      .prepare(
        `INSERT INTO home_care_providers (id, full_name, profession, phone, email, license_number, service_areas, bio, photo_url, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(id, fullName, profession, phone, hv.cleanText(b.email, 120), hv.cleanText(b.licenseNumber, 60),
        hv.cleanText(b.serviceAreas, 300), hv.cleanText(b.bio, 1000), hv.cleanText(b.photoUrl, 500), ts, ts);
    res.status(201).json({ provider: hv.mapProvider(getDb().prepare(`SELECT * FROM home_care_providers WHERE id = ?`).get(id)) });
  } catch (e) {
    fail(res, e);
  }
});

router.patch('/providers/:id', (req, res) => {
  try {
    const row = getDb().prepare(`SELECT * FROM home_care_providers WHERE id = ?`).get(req.params.id);
    if (!row) return res.status(404).json({ error: { message: 'Not found' } });
    const b = req.body || {};
    const map = {
      fullName: ['full_name', (v) => hv.cleanText(v, 120)],
      profession: ['profession', (v) => hv.cleanText(v, 80)],
      phone: ['phone', (v) => (v ? hv.cleanPhone(v) : null)],
      email: ['email', (v) => hv.cleanText(v, 120)],
      licenseNumber: ['license_number', (v) => hv.cleanText(v, 60)],
      serviceAreas: ['service_areas', (v) => hv.cleanText(v, 300)],
      bio: ['bio', (v) => hv.cleanText(v, 1000)],
      photoUrl: ['photo_url', (v) => hv.cleanText(v, 500)],
      isActive: ['is_active', (v) => (v ? 1 : 0)],
    };
    const sets = [];
    const params = [];
    for (const [key, [col, fn]] of Object.entries(map)) {
      if (b[key] === undefined) continue;
      const val = fn(b[key]);
      if ((key === 'fullName' || key === 'profession') && !val) {
        return res.status(400).json({ error: { message: `${key} cannot be empty` } });
      }
      if (key === 'phone' && b.phone && !val) return res.status(400).json({ error: { message: 'Invalid phone number' } });
      sets.push(`${col} = ?`);
      params.push(val);
    }
    if (sets.length) {
      sets.push('updated_at = ?');
      params.push(now(), req.params.id);
      getDb().prepare(`UPDATE home_care_providers SET ${sets.join(', ')} WHERE id = ?`).run(...params);
      if (b.isActive !== undefined) hv.syncProviderLoginActive(req.params.id);
      if (b.fullName !== undefined && row.user_id) {
        getDb().prepare(`UPDATE users SET full_name = ? WHERE id = ?`).run(hv.cleanText(b.fullName, 120), row.user_id);
      }
    }
    res.json({ provider: hv.mapProvider(getDb().prepare(`SELECT * FROM home_care_providers WHERE id = ?`).get(req.params.id)) });
  } catch (e) {
    fail(res, e);
  }
});

/** Create or reset a professional's app login (email + password). */
router.post('/providers/:id/login', (req, res) => {
  try {
    const result = hv.setProviderLogin(req.params.id, req.body || {});
    res.json({ success: true, ...result });
  } catch (e) {
    fail(res, e);
  }
});

// ----- Services / price list -----

router.get('/services', (req, res) => {
  const rows = getDb().prepare(`SELECT * FROM home_care_services ORDER BY sort_order, name`).all();
  res.json({ services: rows.map(hv.mapService) });
});

router.post('/services', (req, res) => {
  try {
    const b = req.body || {};
    const name = hv.cleanText(b.name, 120);
    const fee = toKobo(b.feeMajor);
    if (!name || fee === null) return res.status(400).json({ error: { message: 'Name and a valid fee are required' } });
    const id = uuid();
    const ts = now();
    const order = getDb().prepare(`SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM home_care_services`).get().n;
    getDb()
      .prepare(
        `INSERT INTO home_care_services (id, name, description, category, icon, base_fee_kobo, currency, duration_min, is_active, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'GHS', ?, 1, ?, ?, ?)`
      )
      .run(id, name, hv.cleanText(b.description, 500), hv.cleanText(b.category, 40) || 'nursing',
        hv.cleanText(b.icon, 60) || 'medical-bag', fee, Number(b.durationMin) || 60, order, ts, ts);
    res.status(201).json({ service: hv.mapService(getDb().prepare(`SELECT * FROM home_care_services WHERE id = ?`).get(id)) });
  } catch (e) {
    fail(res, e);
  }
});

router.patch('/services/:id', (req, res) => {
  try {
    const row = getDb().prepare(`SELECT * FROM home_care_services WHERE id = ?`).get(req.params.id);
    if (!row) return res.status(404).json({ error: { message: 'Not found' } });
    const b = req.body || {};
    const sets = [];
    const params = [];
    const set = (col, val) => {
      sets.push(`${col} = ?`);
      params.push(val);
    };
    if (b.name !== undefined) {
      const name = hv.cleanText(b.name, 120);
      if (!name) return res.status(400).json({ error: { message: 'Name cannot be empty' } });
      set('name', name);
    }
    if (b.description !== undefined) set('description', hv.cleanText(b.description, 500));
    if (b.category !== undefined) set('category', hv.cleanText(b.category, 40) || 'nursing');
    if (b.icon !== undefined) set('icon', hv.cleanText(b.icon, 60) || 'medical-bag');
    if (b.feeMajor !== undefined) {
      const fee = toKobo(b.feeMajor);
      if (fee === null) return res.status(400).json({ error: { message: 'Invalid fee' } });
      set('base_fee_kobo', fee);
    }
    if (b.durationMin !== undefined) set('duration_min', Number(b.durationMin) || 60);
    if (b.isActive !== undefined) set('is_active', b.isActive ? 1 : 0);
    if (b.sortOrder !== undefined) set('sort_order', Number(b.sortOrder) || 0);
    if (sets.length) {
      set('updated_at', now());
      params.push(req.params.id);
      getDb().prepare(`UPDATE home_care_services SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    }
    res.json({ service: hv.mapService(getDb().prepare(`SELECT * FROM home_care_services WHERE id = ?`).get(req.params.id)) });
  } catch (e) {
    fail(res, e);
  }
});

// ----- Bookings -----

router.get('/', (req, res) => {
  try {
    res.json(hv.listVisitsForAdmin({ status: req.query.status, q: req.query.q }));
  } catch (e) {
    fail(res, e);
  }
});

router.patch('/:id', (req, res) => {
  try {
    const b = { ...(req.body || {}) };
    if (b.amountMajor !== undefined) {
      const k = toKobo(b.amountMajor);
      if (k === null) return res.status(400).json({ error: { message: 'Invalid amount' } });
      b.amountKobo = k;
      delete b.amountMajor;
    }
    const visit = hv.updateVisitByAdmin(req.params.id, b);
    res.json({ visit: hv.mapVisitForAdmin(visit) });
  } catch (e) {
    fail(res, e);
  }
});

module.exports = router;
