const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('./userAuth');

const ADMIN_JWT_EXPIRES = process.env.ADMIN_JWT_EXPIRES || '8h';

function signAdminToken(admin) {
  return jwt.sign({ sub: admin.id, username: admin.username, type: 'admin', pv: Number(admin.pw_changed_at) || 0 }, JWT_SECRET, {
    expiresIn: ADMIN_JWT_EXPIRES,
  });
}

/**
 * Checks the admin session and loads the account fresh on every request, so a
 * disabled account, a password change or new permissions take effect at once.
 * Sets req.admin (profile with role and permissions), req.adminId, req.adminUsername.
 */
function requireAdminAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    res.status(401).json({ error: { message: 'Admin login required' } });
    return;
  }
  let payload;
  try {
    payload = jwt.verify(token, JWT_SECRET);
    if (payload.type !== 'admin') throw new Error('Invalid token type');
  } catch {
    res.status(401).json({ error: { message: 'Invalid or expired admin session' } });
    return;
  }

  let row;
  try {
    const { getDb } = require('../db/init');
    row = getDb().prepare('SELECT * FROM admins WHERE id = ?').get(payload.sub);
  } catch (err) {
    res.status(503).json({ error: { message: 'Database not ready — retry in a moment', detail: err.message } });
    return;
  }
  const { adminProfile } = require('../services/adminAccess');
  const admin = adminProfile(row);
  if (!admin) {
    res.status(401).json({ error: { message: 'This admin account no longer exists.', code: 'ADMIN_GONE' } });
    return;
  }
  if (!admin.isActive) {
    res.status(401).json({ error: { message: 'This admin account has been turned off. Ask an owner.', code: 'ADMIN_DISABLED' } });
    return;
  }
  // Sessions from before this account's last password change are signed out.
  if ((Number(payload.pv) || 0) !== (Number(row.pw_changed_at) || 0)) {
    res.status(401).json({ error: { message: 'Your password was changed. Please sign in again.', code: 'ADMIN_SESSION_REVOKED' } });
    return;
  }
  req.admin = admin;
  req.adminId = admin.id;
  req.adminUsername = admin.username;
  next();
}

module.exports = { signAdminToken, requireAdminAuth };
