/**
 * Admin → Team & access (owners only; enforced by enforceAdminAccess).
 * Add admin users, choose their modules, reset passwords, turn accounts off.
 */
const express = require('express');
const { db } = require('../db');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { uuid, now } = require('../db/init');
const { MODULES, PRESETS, normalizePermissions, adminProfile } = require('../services/adminAccess');
const { checkNewPassword, markPasswordChanged, mainAdminUsername } = require('../services/adminUser');

const router = express.Router();

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;

/** Easy-to-read temporary password, e.g. "k7qm-3fzt-x9pw". */
function tempPassword() {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const chars = Array.from(crypto.randomBytes(12), (b) => alphabet[b % alphabet.length]).join('');
  return chars.match(/.{4}/g).join('-');
}

function isMain(row) {
  return row && row.username.toLowerCase() === mainAdminUsername().toLowerCase();
}

async function activeOwnerCount(db, exceptId = null) {
  return (await db.get("SELECT COUNT(*) AS c FROM admins WHERE role = 'owner' AND is_active = 1 AND id != ?", exceptId || '')).c;
}

function listProfile(row, me) {
  return { ...adminProfile(row), isMain: isMain(row), isYou: row.id === me };
}

function bad(res, message, field) {
  return res.status(400).json({ error: { message, field } });
}

router.get('/', async (req, res) => {
  const rows = await db.all('SELECT * FROM admins ORDER BY (role = \'owner\') DESC, lower(COALESCE(full_name, username))');
  res.json({ admins: rows.map((r) => listProfile(r, req.adminId)), modules: MODULES, presets: PRESETS });
});

router.post('/', async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim().toLowerCase();
  const fullName = String(b.fullName || '').trim().slice(0, 80);
  const email = String(b.email || '').trim().slice(0, 120);
  const role = b.role === 'owner' ? 'owner' : 'staff';
  if (!fullName) return bad(res, 'Enter their name.', 'fullName');
  if (!USERNAME_RE.test(username)) {
    return bad(res, 'Username: 3–32 characters, lowercase letters, numbers, dot, dash or underscore.', 'username');
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 'That email does not look right.', 'email');
  if (await db.get('SELECT 1 FROM admins WHERE lower(username) = ?', username)) {
    return bad(res, 'That username is already taken.', 'username');
  }
  const permissions = normalizePermissions(b.permissions);
  if (role === 'staff' && !Object.values(permissions).some((v) => v !== 'none')) {
    return bad(res, 'Give them access to at least one module.', 'permissions');
  }
  let password = String(b.password || '');
  const generated = !password;
  if (generated) password = tempPassword();
  else {
    const problem = checkNewPassword(password, username);
    if (problem) return bad(res, problem, 'password');
  }

  const id = uuid();
  const ts = now();
  await db.run(`INSERT INTO admins (id, username, password_hash, created_at, full_name, email, role, permissions,
       is_active, must_change_password, pw_changed_at, created_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 0, ?, ?)`, id, username, await bcrypt.hash(password, 10), ts, fullName, email || null, role, JSON.stringify(permissions), req.admin.username, ts);
  console.log(`[admin] ${req.admin.username} added admin "${username}" (${role})`);
  const row = await db.get('SELECT * FROM admins WHERE id = ?', id);
  res.status(201).json({ admin: listProfile(row, req.adminId), temporaryPassword: password, generated });
});

router.patch('/:id', async (req, res) => {
  const row = await db.get('SELECT * FROM admins WHERE id = ?', req.params.id);
  if (!row) return res.status(404).json({ error: { message: 'Admin not found.' } });
  const b = req.body || {};
  const self = row.id === req.adminId;
  const updates = {};

  if (b.fullName !== undefined) {
    const fullName = String(b.fullName).trim().slice(0, 80);
    if (!fullName) return bad(res, 'Enter their name.', 'fullName');
    updates.full_name = fullName;
  }
  if (b.email !== undefined) {
    const email = String(b.email || '').trim().slice(0, 120);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad(res, 'That email does not look right.', 'email');
    updates.email = email || null;
  }
  const newRole = b.role === undefined ? row.role : b.role === 'owner' ? 'owner' : 'staff';
  if (newRole !== row.role) {
    if (isMain(row)) return bad(res, 'The main account is always an owner.');
    if (self) return bad(res, "You can't change your own role.");
    if (row.role === 'owner' && await activeOwnerCount(db, row.id) < 1) return bad(res, 'There must always be at least one owner.');
    updates.role = newRole;
  }
  if (b.permissions !== undefined) {
    const permissions = normalizePermissions(b.permissions);
    if (newRole === 'staff' && !Object.values(permissions).some((v) => v !== 'none')) {
      return bad(res, 'Give them access to at least one module.', 'permissions');
    }
    updates.permissions = JSON.stringify(permissions);
  }
  if (b.isActive !== undefined) {
    const active = !!b.isActive;
    if (!active) {
      if (self) return bad(res, "You can't turn off your own account.");
      if (isMain(row)) return bad(res, "The main account can't be turned off.");
      if (row.role === 'owner' && await activeOwnerCount(db, row.id) < 1) return bad(res, 'There must always be at least one active owner.');
    }
    updates.is_active = active ? 1 : 0;
  }
  if (!Object.keys(updates).length) return res.json({ admin: listProfile(row, req.adminId) });

  updates.updated_at = now();
  const cols = Object.keys(updates);
  await db.run(`UPDATE admins SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => updates[c]), row.id);
  console.log(`[admin] ${req.admin.username} updated admin "${row.username}": ${cols.filter((c) => c !== 'updated_at').join(', ')}`);
  res.json({ admin: listProfile(await db.get('SELECT * FROM admins WHERE id = ?', row.id), req.adminId) });
});

router.post('/:id/reset-password', async (req, res) => {
  const row = await db.get('SELECT * FROM admins WHERE id = ?', req.params.id);
  if (!row) return res.status(404).json({ error: { message: 'Admin not found.' } });
  if (row.id === req.adminId) return bad(res, 'Use Change Password to change your own password.');
  const password = tempPassword();
  await db.run('UPDATE admins SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?', await bcrypt.hash(password, 10),
    now(),
    row.id);
  await markPasswordChanged(row.id); // signs them out everywhere
  console.log(`[admin] ${req.admin.username} reset the password of "${row.username}"`);
  res.json({ temporaryPassword: password });
});

router.delete('/:id', async (req, res) => {
  const row = await db.get('SELECT * FROM admins WHERE id = ?', req.params.id);
  if (!row) return res.status(404).json({ error: { message: 'Admin not found.' } });
  if (row.id === req.adminId) return bad(res, "You can't delete your own account.");
  if (isMain(row)) return bad(res, "The main account can't be deleted.");
  if (row.role === 'owner' && Number(row.is_active) && await activeOwnerCount(db, row.id) < 1) {
    return bad(res, 'There must always be at least one active owner.');
  }
  await db.run('DELETE FROM admins WHERE id = ?', row.id);
  console.log(`[admin] ${req.admin.username} deleted admin "${row.username}"`);
  res.json({ ok: true });
});

module.exports = router;
