/** Health professional dashboard API — mounted at /api/provider. Only accounts linked to an active provider. */
const express = require('express');
const { requireUserAuth } = require('../middleware/userAuth');
const { getDb } = require('../db/init');
const hv = require('../services/homeVisits');

const router = express.Router();
router.use(requireUserAuth);
router.use((req, res, next) => {
  const provider = hv.getProviderForUser(req.userId);
  if (!provider) {
    return res.status(403).json({ error: { message: 'This account is not a health professional account', code: 'NOT_PROVIDER' } });
  }
  if (!provider.is_active) {
    return res.status(403).json({ error: { message: 'Your professional account is inactive. Contact eHealth AI admin.', code: 'PROVIDER_INACTIVE' } });
  }
  req.provider = provider;
  next();
});

function fail(res, e) {
  if (!e.status || e.status >= 500) console.error('[provider]', e);
  res.status(e.status || 500).json({ error: { message: e.message || 'Request failed' } });
}

router.get('/me', (req, res) => {
  const p = req.provider;
  const today = hv.todayIso();
  const stats = getDb()
    .prepare(
      `SELECT
         SUM(CASE WHEN status IN ('confirmed','on_the_way','in_progress') THEN 1 ELSE 0 END) AS upcoming,
         SUM(CASE WHEN status IN ('confirmed','on_the_way','in_progress') AND scheduled_date = ? THEN 1 ELSE 0 END) AS today,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
       FROM home_visits WHERE provider_id = ?`
    )
    .get(today, p.id);
  res.json({
    provider: { id: p.id, fullName: p.full_name, profession: p.profession, phone: p.phone, serviceAreas: p.service_areas },
    stats: { upcoming: stats.upcoming || 0, today: stats.today || 0, completed: stats.completed || 0 },
  });
});

router.get('/visits', (req, res) => {
  try {
    const scope = req.query.scope === 'completed' ? 'completed' : 'upcoming';
    // Opening the dashboard counts as having seen newly assigned visits (shown to admin).
    getDb()
      .prepare(`UPDATE home_visits SET provider_seen_at = ? WHERE provider_id = ? AND provider_seen_at IS NULL`)
      .run(require('../db/init').now(), req.provider.id);
    res.json({ visits: hv.listProviderVisits(req.provider.id, scope) });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/visits/:id/status', (req, res) => {
  try {
    const visit = hv.providerUpdateVisit(req.provider.id, req.params.id, req.body || {});
    res.json({ visit: hv.mapVisitForProvider(visit) });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/visits/:id/decline', (req, res) => {
  try {
    hv.providerDeclineVisit(req.provider.id, req.params.id, req.body?.reason);
    res.json({ success: true });
  } catch (e) {
    fail(res, e);
  }
});

module.exports = router;
