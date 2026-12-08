/**
 * Admin team access control.
 *
 * Roles: "owner" can do everything, including managing the team. "staff" has a
 * level per module: none, view (read only) or manage (read and change).
 * Every /admin/api request is mapped to a module here and checked on the server;
 * the dashboard only hides what a person cannot use.
 */

const MODULES = [
  { key: 'dashboard', label: 'Dashboard', description: 'Overview numbers and activity' },
  { key: 'analytics', label: 'Analytics', description: 'Usage and points transactions' },
  { key: 'users', label: 'Patients', description: 'Patient accounts, points balances, account status' },
  { key: 'points', label: 'AI & points rules', description: 'What each AI feature costs, free mode' },
  { key: 'system', label: 'System status', description: 'Server health and AI connection test' },
  { key: 'packages', label: 'Points shop', description: 'Point bundles and prices' },
  { key: 'doctors', label: 'Doctors', description: 'Doctors, availability and video consultations' },
  { key: 'homevisits', label: 'Home visits', description: 'Bookings, health workers and service prices' },
  { key: 'broadcasts', label: 'Health broadcasts', description: 'Messages sent to all app users' },
  { key: 'payments', label: 'Payments', description: 'Paystack payments and receipts' },
  { key: 'delivery', label: 'Medicine delivery', description: 'Delivery orders' },
  { key: 'whatsapp', label: 'WhatsApp', description: 'WhatsApp bot connection and messages' },
  { key: 'settings', label: 'Settings & API keys', description: 'AI, Paystack and voice keys, app settings' },
  { key: 'activity', label: 'Activity log', description: 'See what every team member did, and when' },
];
const MODULE_KEYS = MODULES.map((m) => m.key);
const LEVELS = ['none', 'view', 'manage'];
const RANK = { none: 0, view: 1, manage: 2 };

/** Starting points for common jobs; the owner can adjust each module after. */
const PRESETS = [
  { key: 'readonly', label: 'Read-only (everything)', permissions: Object.fromEntries(MODULE_KEYS.filter((k) => k !== 'settings').map((k) => [k, 'view'])) },
  {
    key: 'operations',
    label: 'Operations / support',
    permissions: { dashboard: 'view', users: 'manage', homevisits: 'manage', doctors: 'manage', delivery: 'manage', broadcasts: 'view', payments: 'view' },
  },
  {
    key: 'clinical',
    label: 'Clinical lead',
    permissions: { dashboard: 'view', doctors: 'manage', homevisits: 'manage', broadcasts: 'manage', users: 'view' },
  },
  {
    key: 'finance',
    label: 'Finance',
    permissions: { dashboard: 'view', analytics: 'view', payments: 'manage', packages: 'manage', points: 'view', users: 'view' },
  },
  {
    key: 'tech',
    label: 'Technical admin',
    permissions: { dashboard: 'view', system: 'manage', settings: 'manage', whatsapp: 'manage', points: 'manage', analytics: 'view' },
  },
];

function normalizePermissions(input) {
  let obj = input;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      obj = {};
    }
  }
  const out = {};
  for (const key of MODULE_KEYS) {
    const level = obj && typeof obj === 'object' ? obj[key] : null;
    out[key] = LEVELS.includes(level) ? level : 'none';
  }
  return out;
}

function levelFor(admin, module) {
  if (!admin) return 'none';
  if (admin.role === 'owner') return 'manage';
  return (admin.permissions && admin.permissions[module]) || 'none';
}

function can(admin, module, level = 'view') {
  return RANK[levelFor(admin, module)] >= RANK[level];
}

/** Public profile of an admin row (never the password hash). */
function adminProfile(row) {
  if (!row) return null;
  const role = row.role === 'staff' ? 'staff' : 'owner';
  return {
    id: row.id,
    username: row.username,
    fullName: row.full_name || '',
    email: row.email || '',
    role,
    permissions: role === 'owner' ? Object.fromEntries(MODULE_KEYS.map((k) => [k, 'manage'])) : normalizePermissions(row.permissions),
    isActive: row.is_active === undefined || row.is_active === null ? true : !!Number(row.is_active),
    mustChangePassword: !!Number(row.must_change_password || 0),
    lastLoginAt: row.last_login_at || null,
    createdAt: row.created_at || null,
    createdBy: row.created_by || null,
  };
}

/**
 * Changes only an owner may make, whatever module access a team member has.
 * [method, path pattern, message]
 */
const OWNER_ONLY = [
  ['POST', /^\/users\/[^/]+\/points$/, 'Only an owner can add or remove a patient\'s points.'],
];

/** Requests every signed-in admin may make (their own account). */
const SELF_PATHS = new Set(['/session', '/password', '/logout']);

const PREFIX_MODULES = [
  ['/admins', 'owner'],
  ['/dashboard', ['dashboard', 'analytics']],
  ['/usage', 'analytics'],
  ['/transactions', 'analytics'],
  ['/users', 'users'],
  ['/point-rules', 'points'],
  ['/system-status', 'system'],
  ['/ai-test', 'system'],
  ['/point-packages', 'packages'],
  ['/payments', 'payments'],
  ['/doctors', 'doctors'],
  ['/consultations', 'doctors'],
  ['/broadcasts', 'broadcasts'],
  ['/delivery-orders', 'delivery'],
  ['/home-visits', 'homevisits'],
  ['/whatsapp', 'whatsapp'],
  ['/integrations', 'settings'],
  ['/activity', 'activity'],
  ['/privacy', 'settings'],
  ['/backups', 'owner'],
];

/** Which settings keys each module may change through PUT /settings. */
function settingsModuleForKey(key) {
  if (/^whatsapp_/.test(key)) return 'whatsapp';
  if (key === 'points_enabled' || key === 'signup_bonus_points') return ['points', 'settings'];
  return 'settings';
}

function anyCan(admin, modules, level) {
  const list = Array.isArray(modules) ? modules : [modules];
  return list.some((m) => can(admin, m, level));
}

function deny(res, message) {
  res.status(403).json({ error: { message, code: 'ADMIN_FORBIDDEN' } });
}

function moduleLabel(modules) {
  const key = Array.isArray(modules) ? modules[0] : modules;
  return MODULES.find((m) => m.key === key)?.label || key;
}

/**
 * Express middleware for the /admin/api router (after requireAdminAuth).
 * GET/HEAD need "view", anything else needs "manage".
 */
function enforceAdminAccess(req, res, next) {
  const admin = req.admin;
  if (!admin) return deny(res, 'Admin login required');
  const path = req.path.replace(/\/+$/, '') || '/';
  if (SELF_PATHS.has(path)) return next();
  if (admin.mustChangePassword) {
    return res.status(403).json({ error: { message: 'Please change your temporary password first.', code: 'ADMIN_MUST_CHANGE_PASSWORD' } });
  }
  if (admin.role === 'owner') return next();

  const ownerOnly = OWNER_ONLY.find(([method, re]) => method === req.method && re.test(path));
  if (ownerOnly) return deny(res, ownerOnly[2]);

  const level = req.method === 'GET' || req.method === 'HEAD' ? 'view' : 'manage';

  if (path === '/settings') {
    if (level === 'view') {
      return anyCan(admin, ['settings', 'whatsapp', 'points'], 'view') ? next() : deny(res, "You don't have access to settings.");
    }
    const keys = Object.keys((req.body && req.body.settings) || {});
    if (!keys.length) return deny(res, "You don't have permission to change settings.");
    const blocked = keys.find((k) => !anyCan(admin, settingsModuleForKey(k), 'manage'));
    return blocked ? deny(res, "You don't have permission to change that setting.") : next();
  }

  const hit = PREFIX_MODULES.find(([prefix]) => path === prefix || path.startsWith(`${prefix}/`));
  if (!hit) return deny(res, 'Only an owner can do that.');
  const [, modules] = hit;
  if (modules === 'owner') return deny(res, 'Only an owner can manage the admin team.');
  if (anyCan(admin, modules, level)) return next();
  return deny(
    res,
    level === 'view'
      ? `You don't have access to ${moduleLabel(modules)}.`
      : `You have view-only access to ${moduleLabel(modules)}. Ask an owner if you need to make changes.`
  );
}

/** Fixed-module guard, e.g. for /api/admin/whatsapp. */
function requireModule(module) {
  return (req, res, next) => {
    const level = req.method === 'GET' || req.method === 'HEAD' ? 'view' : 'manage';
    if (req.admin?.mustChangePassword) return deny(res, 'Please change your temporary password first.');
    return can(req.admin, module, level) ? next() : deny(res, `You don't have ${level === 'view' ? 'access' : 'permission to make changes'} here.`);
  };
}

module.exports = {
  OWNER_ONLY,
  MODULES,
  MODULE_KEYS,
  LEVELS,
  PRESETS,
  normalizePermissions,
  adminProfile,
  can,
  enforceAdminAccess,
  requireModule,
};
