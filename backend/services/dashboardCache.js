let cache = null;
let cachedAt = 0;
const TTL_MS = Number(process.env.DASHBOARD_CACHE_MS) || 90_000;

function emptyDashboard() {
  return {
    stats: {
      users: 0,
      activeUsers: 0,
      totalPoints: 0,
      transactionsToday: 0,
      usageToday: 0,
      pointsDebitedToday: 0,
    },
    recentUsage: [],
    topFeatures: [],
    series: { hours: [], days: [] },
    quality: { successRate: null, total30d: 0, byFeature: [] },
    growth: { newUsers7d: 0, newUsersPrev7d: 0 },
    cached: true,
    stale: true,
    fallback: true,
  };
}

function buildFromDb(db) {
  const stats = {
    users: db.prepare('SELECT COUNT(*) AS c FROM users').get().c,
    activeUsers: db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_active = 1').get().c,
    totalPoints: db.prepare('SELECT COALESCE(SUM(points_balance), 0) AS s FROM users').get().s,
    transactionsToday: db
      .prepare(`SELECT COUNT(*) AS c FROM point_transactions WHERE date(created_at) = date('now')`)
      .get().c,
    usageToday: db.prepare(`SELECT COUNT(*) AS c FROM usage_logs WHERE date(created_at) = date('now')`).get()
      .c,
    pointsDebitedToday: db
      .prepare(
        `SELECT COALESCE(SUM(ABS(amount)), 0) AS s FROM point_transactions
         WHERE amount < 0 AND date(created_at) = date('now')`
      )
      .get().s,
  };

  const recentUsage = db
    .prepare(
      `SELECT u.email, l.feature_key, l.points_charged, l.status, l.created_at
       FROM usage_logs l LEFT JOIN users u ON u.id = l.user_id
       ORDER BY l.created_at DESC LIMIT 15`
    )
    .all();

  const topFeatures = db
    .prepare(
      `SELECT feature_key, COUNT(*) AS count, SUM(points_charged) AS total_points
       FROM usage_logs WHERE status = 'success' GROUP BY feature_key ORDER BY count DESC LIMIT 8`
    )
    .all();

  // Real activity: AI requests per hour for the last 24 hours, and per day for 14 days.
  const nowMs = Date.now();
  const hourStart = new Date(nowMs - 23 * 3600 * 1000);
  hourStart.setUTCMinutes(0, 0, 0);
  const byHour = new Map(
    db
      .prepare(
        `SELECT substr(created_at, 1, 13) AS h, COUNT(*) AS c FROM usage_logs WHERE created_at >= ? GROUP BY h`
      )
      .all(hourStart.toISOString())
      .map((r) => [r.h, r.c])
  );
  const hours = [];
  for (let i = 0; i < 24; i++) {
    const t = new Date(hourStart.getTime() + i * 3600 * 1000);
    const key = t.toISOString().slice(0, 13);
    hours.push({ at: t.toISOString(), count: byHour.get(key) || 0 });
  }
  const dayStart = new Date(nowMs - 13 * 24 * 3600 * 1000);
  dayStart.setUTCHours(0, 0, 0, 0);
  const byDay = new Map(
    db
      .prepare(`SELECT substr(created_at, 1, 10) AS d, COUNT(*) AS c FROM usage_logs WHERE created_at >= ? GROUP BY d`)
      .all(dayStart.toISOString())
      .map((r) => [r.d, r.c])
  );
  const days = [];
  for (let i = 0; i < 14; i++) {
    const t = new Date(dayStart.getTime() + i * 24 * 3600 * 1000);
    const key = t.toISOString().slice(0, 10);
    days.push({ at: t.toISOString(), count: byDay.get(key) || 0 });
  }

  // How often AI requests finish successfully (30 days). Requests refused for lack of
  // points are not AI failures, so they are left out.
  const since30 = new Date(nowMs - 30 * 24 * 3600 * 1000).toISOString();
  const featureRows = db
    .prepare(
      `SELECT feature_key, COUNT(*) AS total, SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS ok
       FROM usage_logs WHERE created_at >= ? AND status != 'insufficient_points'
       GROUP BY feature_key ORDER BY total DESC LIMIT 6`
    )
    .all(since30);
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS ok
       FROM usage_logs WHERE created_at >= ? AND status != 'insufficient_points'`
    )
    .get(since30);
  const names = new Map();
  try {
    db.prepare('SELECT feature_key, feature_name FROM point_rules').all().forEach((r) => names.set(r.feature_key, r.feature_name));
  } catch {
    /* no rules table yet */
  }
  const label = (k) => names.get(k) || String(k || '').replace(/_/g, ' ');
  topFeatures.forEach((f) => {
    f.name = label(f.feature_key);
  });
  const quality = {
    successRate: totals.total ? Math.round((1000 * (totals.ok || 0)) / totals.total) / 10 : null,
    total30d: totals.total || 0,
    byFeature: featureRows.map((r) => ({
      feature: r.feature_key,
      name: label(r.feature_key),
      total: r.total,
      successRate: r.total ? Math.round((1000 * (r.ok || 0)) / r.total) / 10 : null,
    })),
  };

  const d7 = new Date(nowMs - 7 * 24 * 3600 * 1000).toISOString();
  const d14 = new Date(nowMs - 14 * 24 * 3600 * 1000).toISOString();
  const growth = {
    newUsers7d: db.prepare('SELECT COUNT(*) AS c FROM users WHERE created_at >= ?').get(d7).c,
    newUsersPrev7d: db.prepare('SELECT COUNT(*) AS c FROM users WHERE created_at >= ? AND created_at < ?').get(d14, d7).c,
  };

  return { stats, recentUsage, topFeatures, series: { hours, days }, quality, growth };
}

function getDashboardData(db) {
  const payload = buildFromDb(db);
  cache = payload;
  cachedAt = Date.now();
  return { ...payload, cached: false };
}

function getFreshCache() {
  if (!cache || Date.now() - cachedAt > TTL_MS) return null;
  return { ...cache, cached: true };
}

function getStaleCache() {
  if (!cache) return emptyDashboard();
  return { ...cache, cached: true, stale: true };
}

function clearDashboardCache() {
  cache = null;
  cachedAt = 0;
}

module.exports = { getDashboardData, getFreshCache, getStaleCache, clearDashboardCache, emptyDashboard };
