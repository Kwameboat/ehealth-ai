/** App logins for doctors: a doctor row is linked to a users row through doctors.user_id. */
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { uuid, now } = require('../db/init');

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function getDoctorForUser(userId) {
  if (!userId) return null;
  return (await db.get(`SELECT * FROM doctors WHERE user_id = ?`, userId)) || null;
}

/** Admin creates or resets a doctor's app login. */
async function setDoctorLogin(doctorId, { email, password } = {}) {
  const doctor = await db.get(`SELECT * FROM doctors WHERE id = ?`, doctorId);
  if (!doctor) throw httpError(404, 'Doctor not found');
  const normalized = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) throw httpError(400, 'Enter a valid email address');
  if (password && String(password).length < 8) throw httpError(400, 'Password must be at least 8 characters');

  const ts = now();
  const owner = await db.get(`SELECT id FROM users WHERE email = ?`, normalized);

  if (doctor.user_id) {
    if (owner && owner.id !== doctor.user_id) throw httpError(409, 'That email is already used by another account');
    await db.run(`UPDATE users SET email = ?, full_name = ?, is_active = ?, updated_at = ? WHERE id = ?`,
      normalized, doctor.full_name, doctor.is_active ? 1 : 0, ts, doctor.user_id);
    if (password) {
      // Bump token_version so old sessions on other devices sign out.
      await db.run(`UPDATE users SET password_hash = ?, token_version = COALESCE(token_version, 0) + 1, updated_at = ? WHERE id = ?`,
        await bcrypt.hash(String(password), 10), ts, doctor.user_id);
      require('../middleware/userAuth').forgetUserAuth(doctor.user_id);
    }
    return { userId: doctor.user_id, created: false };
  }

  if (owner) {
    throw httpError(409, 'That email already has a patient account. Use a different email for the doctor login.');
  }
  if (!password) throw httpError(400, 'Set a password for the new login');
  const userId = uuid();
  await db.run(`INSERT INTO users (id, email, password_hash, full_name, points_balance, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, ?, ?)`,
    userId, normalized, await bcrypt.hash(String(password), 10), doctor.full_name, doctor.is_active ? 1 : 0, ts, ts);
  await db.run(`UPDATE doctors SET user_id = ?, updated_at = ? WHERE id = ?`, userId, ts, doctorId);
  return { userId, created: true };
}

/** Keep the linked login in step when admin (de)activates a doctor. */
async function syncDoctorLoginActive(doctorId) {
  const d = await db.get(`SELECT user_id, is_active FROM doctors WHERE id = ?`, doctorId);
  if (d?.user_id) {
    await db.run(`UPDATE users SET is_active = ?, updated_at = ? WHERE id = ?`, d.is_active ? 1 : 0, now(), d.user_id);
    require('../middleware/userAuth').forgetUserAuth(d.user_id);
  }
}

module.exports = { getDoctorForUser, setDoctorLogin, syncDoctorLoginActive, httpError };
