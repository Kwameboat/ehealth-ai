const bcrypt = require('bcryptjs');
const { getDb, uuid, now } = require('../db/init');
const secrets = require('./runtimeSecrets');

const LEGACY_DEFAULT = 'admin123';
const MIN_PASSWORD_LENGTH = 10;

/** Sign out every session of this admin made before now (bumps the session version). */
function markPasswordChanged(adminId) {
  getDb()
    .prepare('UPDATE admins SET pw_changed_at = ?, updated_at = ? WHERE id = ?')
    .run(Date.now(), now(), adminId);
}

/**
 * ADMIN_PASSWORD is applied when it is new or was changed in the hosting panel.
 * If it is the same value as last time, a password changed from the dashboard
 * is kept instead of being overwritten on every restart.
 */
function envPasswordIsNew(envPassword) {
  const last = secrets.getStoredValue('adminEnvPasswordHash');
  return !last || !bcrypt.compareSync(envPassword, last);
}

function rememberEnvPassword(envPassword) {
  secrets.setStoredValue('adminEnvPasswordHash', bcrypt.hashSync(envPassword, 10));
}

/**
 * Make sure the admin account exists and has a safe password.
 *
 * - ADMIN_PASSWORD set: applied on first start and whenever its value changes.
 *   Between changes, the password can be changed from the admin dashboard.
 * - Not set, production: never the public default "admin123". A strong password
 *   is generated once, stored with the runtime secrets in the data volume, and
 *   printed in the server logs so the owner can sign in at /admin.
 * - Not set, development: "admin123" for local testing.
 */
function ensureAdminUser() {
  const database = getDb();
  const username = (process.env.ADMIN_USERNAME || 'admin').trim();
  const envPassword = process.env.ADMIN_PASSWORD ? String(process.env.ADMIN_PASSWORD) : '';
  const isProd = process.env.NODE_ENV === 'production';
  const generated = !envPassword && isProd ? secrets.getGeneratedAdminPassword() : '';
  const password = envPassword || generated || LEGACY_DEFAULT;
  const row = database.prepare('SELECT id, password_hash FROM admins WHERE username = ?').get(username);

  const announce = () =>
    console.log(
      `[admin] No ADMIN_PASSWORD is set. Sign in at /admin with username "${username}" and password: ${generated}\n` +
        '[admin] Change it after signing in: Admin → Change password.'
    );

  if (row) {
    if (envPassword) {
      if (envPasswordIsNew(envPassword)) {
        database
          .prepare('UPDATE admins SET password_hash = ?, must_change_password = 0 WHERE id = ?')
          .run(bcrypt.hashSync(password, 10), row.id);
        rememberEnvPassword(envPassword);
        markPasswordChanged(row.id);
        console.log(`[admin] Password set from ADMIN_PASSWORD for "${username}"`);
      } else {
        console.log(`[admin] ADMIN_PASSWORD unchanged; keeping the current password for "${username}"`);
      }
    } else if (generated) {
      // Replace the public default; keep any password that is neither the default nor ours.
      if (bcrypt.compareSync(LEGACY_DEFAULT, row.password_hash)) {
        database.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(generated, 10), row.id);
        markPasswordChanged(row.id);
        console.log('[admin] Replaced the default admin password "admin123" with a generated one.');
        announce();
      } else if (bcrypt.compareSync(generated, row.password_hash)) {
        announce();
      }
    }
    // The main account (ADMIN_USERNAME) is always an active owner: the way back in.
    database.prepare("UPDATE admins SET role = 'owner', is_active = 1 WHERE id = ?").run(row.id);
    return { username, created: false };
  }

  database
    .prepare("INSERT INTO admins (id, username, password_hash, created_at, role, is_active) VALUES (?, ?, ?, ?, 'owner', 1)")
    .run(uuid(), username, bcrypt.hashSync(password, 10), now());
  if (envPassword) rememberEnvPassword(envPassword);
  console.log(`[admin] Created admin "${username}"`);
  if (generated) announce();
  return { username, created: true };
}

/** Returns an error message, or null when the new password is acceptable. */
function checkNewPassword(newPassword, username) {
  const pw = String(newPassword || '');
  if (pw.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (pw.length > 200) return 'That password is too long.';
  const lower = pw.toLowerCase();
  if (lower === LEGACY_DEFAULT || lower.includes('password') || lower === String(username || '').toLowerCase()) {
    return 'That password is too easy to guess.';
  }
  if (/^(.)\1+$/.test(pw)) return 'That password is too easy to guess.';
  return null;
}

/** Change the admin's password after checking the current one. */
function changeAdminPassword(adminId, currentPassword, newPassword) {
  const database = getDb();
  const admin = database.prepare('SELECT id, username, password_hash FROM admins WHERE id = ?').get(adminId);
  if (!admin) return { ok: false, status: 404, message: 'Admin account not found.' };
  if (!currentPassword || !bcrypt.compareSync(String(currentPassword), admin.password_hash)) {
    return { ok: false, status: 400, field: 'current', message: 'Your current password is not correct.' };
  }
  if (bcrypt.compareSync(String(newPassword || ''), admin.password_hash)) {
    return { ok: false, status: 400, field: 'new', message: 'The new password must be different from the current one.' };
  }
  const problem = checkNewPassword(newPassword, admin.username);
  if (problem) return { ok: false, status: 400, field: 'new', message: problem };

  database
    .prepare('UPDATE admins SET password_hash = ?, must_change_password = 0 WHERE id = ?')
    .run(bcrypt.hashSync(String(newPassword), 10), admin.id);
  markPasswordChanged(admin.id);
  console.log(`[admin] Password changed from the dashboard for "${admin.username}"`);
  return { ok: true, admin };
}

function mainAdminUsername() {
  return (process.env.ADMIN_USERNAME || 'admin').trim();
}

module.exports = { ensureAdminUser, changeAdminPassword, checkNewPassword, markPasswordChanged, mainAdminUsername, MIN_PASSWORD_LENGTH };
