const jwt = require('jsonwebtoken');

const { getJwtSecret } = require('../services/runtimeSecrets');
const { db } = require('../db');

const JWT_SECRET = getJwtSecret();
const JWT_EXPIRES = process.env.JWT_EXPIRES || '30d';

/**
 * A token carries the account's token_version (tv). Resetting or changing the password
 * bumps it, which signs the account out everywhere else. Suspended and deleted accounts
 * are refused too. The check is cached for a short while per account.
 */
function signUserToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, type: 'user', tv: Number(user.token_version) || 0 },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES }
  );
}

const CACHE_MS = Number(process.env.AUTH_CACHE_MS) || 30_000;
const cache = new Map();

async function accountState(userId) {
  const hit = cache.get(userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit;
  const row = await db.get('SELECT is_active, token_version FROM users WHERE id = ?', userId);
  const state = { at: Date.now(), exists: !!row, active: !!(row && Number(row.is_active)), tv: Number(row?.token_version) || 0 };
  if (cache.size > 20_000) cache.clear();
  cache.set(userId, state);
  return state;
}

/** Call after changing a user's password, token_version or is_active. */
function forgetUserAuth(userId) {
  if (userId) cache.delete(userId);
  else cache.clear();
}

async function requireUserAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    res.status(401).json({ error: { message: 'Login required', code: 'AUTH_REQUIRED' } });
    return;
  }
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
    if (payload.type !== 'user') throw new Error('Invalid token type');
  } catch {
    res.status(401).json({ error: { message: 'Invalid or expired session', code: 'INVALID_TOKEN' } });
    return;
  }
  let state;
  try {
    state = await accountState(payload.sub);
  } catch (err) {
    // Database briefly unavailable: let the route answer (it needs the database anyway).
    console.warn('[auth] account check skipped:', err.message);
    state = null;
  }
  if (state && (!state.exists || state.tv !== (Number(payload.tv) || 0))) {
    res.status(401).json({ error: { message: 'Your session has ended. Please sign in again.', code: 'INVALID_TOKEN' } });
    return;
  }
  if (state && !state.active) {
    res.status(403).json({ error: { message: 'This account is disabled. Contact support.', code: 'ACCOUNT_DISABLED' } });
    return;
  }
  req.userId = payload.sub;
  req.userEmail = payload.email;
  next();
}

module.exports = { signUserToken, requireUserAuth, forgetUserAuth, JWT_SECRET };
