const bcrypt = require('bcryptjs');
const { getDb, uuid, now } = require('../db/init');

const LEGACY_DEFAULT = 'admin123';

/**
 * Make sure the admin account exists and has a safe password.
 *
 * - ADMIN_PASSWORD set: it is always the password (synced on every start).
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
  const generated = !envPassword && isProd ? require('./runtimeSecrets').getGeneratedAdminPassword() : '';
  const password = envPassword || generated || LEGACY_DEFAULT;
  const row = database.prepare('SELECT id, password_hash FROM admins WHERE username = ?').get(username);

  const announce = () =>
    console.log(
      `[admin] No ADMIN_PASSWORD is set. Sign in at /admin with username "${username}" and password: ${generated}\n` +
        '[admin] To choose your own password, add ADMIN_PASSWORD in your hosting environment variables and redeploy.'
    );

  if (row) {
    if (envPassword) {
      database.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(password, 10), row.id);
      console.log(`[admin] Password synced from ADMIN_PASSWORD for "${username}"`);
    } else if (generated) {
      // Replace the public default; keep any password that is neither the default nor ours.
      if (bcrypt.compareSync(LEGACY_DEFAULT, row.password_hash)) {
        database.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(bcrypt.hashSync(generated, 10), row.id);
        console.log('[admin] Replaced the default admin password "admin123" with a generated one.');
        announce();
      } else if (bcrypt.compareSync(generated, row.password_hash)) {
        announce();
      }
    }
    return { username, created: false };
  }

  database
    .prepare('INSERT INTO admins (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(uuid(), username, bcrypt.hashSync(password, 10), now());
  console.log(`[admin] Created admin "${username}"`);
  if (generated) announce();
  return { username, created: true };
}

module.exports = { ensureAdminUser };
