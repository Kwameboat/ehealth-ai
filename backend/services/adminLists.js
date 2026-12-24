/**
 * Filtered lists for the admin dashboard. Filters run in the database, so a search covers every
 * record and not only the newest ones shown on the page.
 *
 * Each list returns { rows, total }: `total` is how many records match, `rows` the first `limit`.
 */
const { db } = require('../db');

const MAX_ROWS = 1000;
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

/** Collects WHERE conditions; an empty or unknown filter adds nothing. */
function where() {
  const parts = [];
  const params = [];
  const add = (sql, ...values) => {
    parts.push(sql);
    params.push(...values);
    return api;
  };
  const api = {
    params,
    add,
    /** Words anywhere in one of the columns, capitals ignored; % and _ are ordinary characters. */
    search(q, columns) {
      const text = String(q || '').trim().toLowerCase().slice(0, 100);
      if (!text) return api;
      const like = `%${text.replace(/[!%_]/g, '!$&')}%`;
      return add(`(${columns.map((c) => `LOWER(${c}) LIKE ? ESCAPE '!'`).join(' OR ')})`, ...columns.map(() => like));
    },
    equals(column, value) {
      return value && value !== 'all' ? add(`${column} = ?`, String(value)) : api;
    },
    /** Days from and to, both included (YYYY-MM-DD, UTC = Ghana time). */
    days(column, from, to) {
      if (isDay(from)) add(`${column} >= ?`, from);
      if (isDay(to)) {
        const next = new Date(`${to}T00:00:00.000Z`);
        if (!Number.isNaN(next.getTime())) {
          next.setUTCDate(next.getUTCDate() + 1);
          add(`${column} < ?`, next.toISOString().slice(0, 10));
        }
      }
      return api;
    },
    sql: () => (parts.length ? `WHERE ${parts.join(' AND ')}` : ''),
  };
  return api;
}

function rowLimit(value, fallback) {
  return Math.min(Math.max(parseInt(value, 10) || fallback, 1), MAX_ROWS);
}

async function list({ columns, from, w, order, limit }) {
  const [rows, count] = await Promise.all([
    db.all(`SELECT ${columns} FROM ${from} ${w.sql()} ORDER BY ${order} LIMIT ?`, ...w.params, limit),
    db.get(`SELECT COUNT(*) AS n FROM ${from} ${w.sql()}`, ...w.params),
  ]);
  return { rows, total: Number(count?.n) || 0 };
}

/** The different values in a column, for a drop-down. Table and column names are fixed in code. */
async function choices(table, column) {
  const rows = await db.all(`SELECT DISTINCT ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL ORDER BY ${column}`);
  return rows.map((r) => r.v).filter(Boolean);
}

const USER_ORDER = {
  newest: 'created_at DESC',
  oldest: 'created_at ASC',
  active: 'updated_at DESC',
  name: `LOWER(COALESCE(NULLIF(full_name, ''), email)) ASC`,
  points_high: 'points_balance DESC, created_at DESC',
  points_low: 'points_balance ASC, created_at DESC',
};

async function users({ q, search, status, risk, from, to, sort, limit }) {
  const w = where()
    .search(q || search, ['email', 'full_name', 'phone', 'id'])
    .days('created_at', from, to);
  if (status === 'active') w.add('is_active = 1');
  if (status === 'disabled') w.add('is_active = 0');
  // Same levels as the Risk column (riskFromBalance in public/admin/app.js).
  if (risk === 'critical') w.add('is_active = 1 AND points_balance < 10');
  if (risk === 'moderate') w.add('is_active = 1 AND points_balance >= 10 AND points_balance < 50');
  if (risk === 'low') w.add('is_active = 1 AND points_balance >= 50');
  const [found, stats] = await Promise.all([
    list({
      columns: 'id, email, full_name, points_balance, is_active, created_at, updated_at',
      from: 'users',
      w,
      order: Object.hasOwn(USER_ORDER, sort) ? USER_ORDER[sort] : USER_ORDER.newest,
      limit: rowLimit(limit, 200),
    }),
    db.get(`SELECT COUNT(*) AS registered,
         SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS active,
         SUM(CASE WHEN is_active = 0 OR points_balance < 10 THEN 1 ELSE 0 END) AS high_risk,
         SUM(CASE WHEN is_active = 1 AND points_balance < 50 THEN 1 ELSE 0 END) AS low_balance
       FROM users`),
  ]);
  return {
    ...found,
    stats: {
      registered: Number(stats?.registered) || 0,
      active: Number(stats?.active) || 0,
      highRisk: Number(stats?.high_risk) || 0,
      lowBalance: Number(stats?.low_balance) || 0,
    },
  };
}

async function transactions({ q, type, direction, from, to, limit }) {
  const w = where()
    .search(q, ['u.email', 'u.full_name', 't.note'])
    .equals('t.type', type)
    .days('t.created_at', from, to);
  if (direction === 'in') w.add('t.amount > 0');
  if (direction === 'out') w.add('t.amount < 0');
  const [found, types] = await Promise.all([
    list({
      columns: 't.*, u.email',
      from: 'point_transactions t LEFT JOIN users u ON u.id = t.user_id',
      w,
      order: 't.created_at DESC',
      limit: rowLimit(limit, 100),
    }),
    choices('point_transactions', 'type'),
  ]);
  return { ...found, types };
}

async function usage({ q, feature, status, from, to, limit }) {
  const w = where()
    .search(q, ['u.email', 'u.full_name', 'l.feature_key'])
    .equals('l.feature_key', feature)
    .equals('l.status', status)
    .days('l.created_at', from, to);
  const [found, features, statuses] = await Promise.all([
    list({
      columns: 'l.*, u.email',
      from: 'usage_logs l LEFT JOIN users u ON u.id = l.user_id',
      w,
      order: 'l.created_at DESC',
      limit: rowLimit(limit, 100),
    }),
    choices('usage_logs', 'feature_key'),
    choices('usage_logs', 'status'),
  ]);
  return { ...found, features, statuses };
}

async function consultations({ q, doctor, status, from, to, limit }) {
  const w = where()
    .search(q, ['u.email', 'u.full_name', 'd.full_name'])
    .equals('c.doctor_id', doctor)
    .equals('c.status', status)
    .days('c.scheduled_at', from, to);
  return list({
    columns: 'c.*, u.email, u.full_name AS patient_name, d.full_name AS doctor_name, d.specialty',
    from: 'consultations c JOIN users u ON u.id = c.user_id JOIN doctors d ON d.id = c.doctor_id',
    w,
    order: 'c.scheduled_at DESC',
    limit: rowLimit(limit, 100),
  });
}

async function broadcasts({ q, from, to, limit }) {
  return list({
    columns: 'id, title, message, recipient_count, created_at',
    from: 'health_broadcasts',
    w: where().search(q, ['title', 'message']).days('created_at', from, to),
    order: 'created_at DESC',
    limit: rowLimit(limit, 100),
  });
}

async function deliveryOrders({ q, status, from, to, limit }) {
  const [found, statuses] = await Promise.all([
    list({
      columns: 'o.*, u.email, u.full_name AS patient_name',
      from: 'wa_delivery_orders o LEFT JOIN users u ON u.id = o.user_id',
      w: where()
        .search(q, ['u.email', 'u.full_name', 'u.phone', 'o.medication_name', 'o.paystack_reference', 'o.delivery_address'])
        .equals('o.status', status)
        .days('o.created_at', from, to),
      order: 'o.created_at DESC',
      limit: rowLimit(limit, 100),
    }),
    choices('wa_delivery_orders', 'status'),
  ]);
  return { ...found, statuses };
}

module.exports = { where, rowLimit, list, users, transactions, usage, consultations, broadcasts, deliveryOrders };
