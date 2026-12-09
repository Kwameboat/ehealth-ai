const { uuid, now } = require('../db/init');
const { db } = require('../db');
const { isPointsEnabled } = require('./settings');

class PointsError extends Error {
  constructor(message, code = 'INSUFFICIENT_POINTS', status = 402) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

async function getRule(featureKey) {
  return await db.get('SELECT * FROM point_rules WHERE feature_key = ? AND is_active = 1', featureKey);
}

async function getAllRules() {
  return await db.all('SELECT * FROM point_rules ORDER BY feature_name');
}

async function getUserBalance(userId) {
  const user = await db.get('SELECT points_balance, is_active FROM users WHERE id = ?', userId);
  if (!user) throw new PointsError('User not found', 'USER_NOT_FOUND', 404);
  if (!user.is_active) throw new PointsError('Account is disabled', 'ACCOUNT_DISABLED', 403);
  return user.points_balance;
}

async function logUsage(userId, featureKey, pointsCharged, status, metadata = null) {
  await db.run(`INSERT INTO usage_logs (id, user_id, feature_key, points_charged, status, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, uuid(), userId, featureKey, pointsCharged, status, metadata ? JSON.stringify(metadata) : null, now());
}

async function deductPoints(userId, featureKey, note = null) {
  if (!isPointsEnabled()) {
    return { charged: 0, balance: await getUserBalance(userId), skipped: true };
  }

  const rule = await getRule(featureKey);
  if (!rule) {
    throw new PointsError(`Unknown feature: ${featureKey}`, 'INVALID_FEATURE', 400);
  }

  const cost = rule.points_cost;

  const result = await db.tx(async (t) => {
    const user = await t.get(`SELECT points_balance, is_active FROM users WHERE id = ?${db.forUpdate}`, userId);
    if (!user) throw new PointsError('User not found', 'USER_NOT_FOUND', 404);
    if (!user.is_active) throw new PointsError('Account is disabled', 'ACCOUNT_DISABLED', 403);
    if (user.points_balance < cost) {
      throw new PointsError(
        `Insufficient points. Need ${cost}, you have ${user.points_balance}.`,
        'INSUFFICIENT_POINTS',
        402
      );
    }

    const newBalance = user.points_balance - cost;
    await t.run('UPDATE users SET points_balance = ?, updated_at = ? WHERE id = ?', newBalance, now(), userId);

    await t.run(`INSERT INTO point_transactions (id, user_id, amount, balance_after, type, feature_key, note, created_at)
         VALUES (?, ?, ?, ?, 'debit', ?, ?, ?)`, uuid(), userId, -cost, newBalance, featureKey, note, now());

    return { charged: cost, balance: newBalance, rule };
  });

  await logUsage(userId, featureKey, result.charged, 'success');
  return result;
}

async function creditPoints(userId, amount, type, note, adminId = null) {
  if (amount <= 0) throw new Error('Credit amount must be positive');

  return db.tx(async (t) => {
    const user = await t.get(`SELECT points_balance FROM users WHERE id = ?${db.forUpdate}`, userId);
    if (!user) throw new PointsError('User not found', 'USER_NOT_FOUND', 404);

    const newBalance = user.points_balance + amount;
    await t.run('UPDATE users SET points_balance = ?, updated_at = ? WHERE id = ?', newBalance, now(), userId);

    await t.run(`INSERT INTO point_transactions (id, user_id, amount, balance_after, type, feature_key, note, admin_id, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`, uuid(), userId, amount, newBalance, type, note, adminId, now());

    return { balance: newBalance };
  });
}

async function adminAdjustPoints(userId, delta, note, adminId) {
  if (delta === 0) throw new Error('Amount cannot be zero');
  if (delta > 0) return creditPoints(userId, delta, 'admin_adjustment', note, adminId);

  const abs = Math.abs(delta);
  return db.tx(async (t) => {
    const user = await t.get(`SELECT points_balance FROM users WHERE id = ?${db.forUpdate}`, userId);
    if (!user) throw new PointsError('User not found', 'USER_NOT_FOUND', 404);
    if (user.points_balance < abs) {
      throw new PointsError('Cannot deduct more than user balance', 'INSUFFICIENT_BALANCE', 400);
    }
    const newBalance = user.points_balance - abs;
    await t.run('UPDATE users SET points_balance = ?, updated_at = ? WHERE id = ?', newBalance, now(), userId);
    await t.run(`INSERT INTO point_transactions (id, user_id, amount, balance_after, type, feature_key, note, admin_id, created_at)
         VALUES (?, ?, ?, ?, 'admin_adjustment', NULL, ?, ?, ?)`, uuid(), userId, -abs, newBalance, note || 'Admin deduction', adminId, now());
    return { balance: newBalance };
  });
}

async function updateRule(id, updates) {
  const allowed = ['feature_name', 'points_cost', 'description', 'is_active'];
  const fields = [];
  const values = [];
  for (const key of allowed) {
    if (updates[key] !== undefined) {
      fields.push(`${key} = ?`);
      values.push(key === 'is_active' ? (updates[key] ? 1 : 0) : updates[key]);
    }
  }
  if (fields.length === 0) return await db.get('SELECT * FROM point_rules WHERE id = ?', id);
  fields.push('updated_at = ?');
  values.push(now(), id);
  await db.run(`UPDATE point_rules SET ${fields.join(', ')} WHERE id = ?`, ...values);
  return await db.get('SELECT * FROM point_rules WHERE id = ?', id);
}

module.exports = {
  PointsError,
  getRule,
  getAllRules,
  getUserBalance,
  deductPoints,
  creditPoints,
  adminAdjustPoints,
  updateRule,
  logUsage,
};
