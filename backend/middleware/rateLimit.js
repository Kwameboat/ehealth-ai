/**
 * Request limits: stop one person or script from guessing passwords, flooding sign-ups or
 * running up AI costs.
 *
 * Counts live in this server's memory (fixed windows). With several copies of the server each
 * keeps its own counts, which is fine for these limits. Many Ghanaian mobile users share one
 * public IP address (carrier NAT), so per-IP limits are generous and anything tied to a person
 * is counted per account instead.
 */
const jwt = require('jsonwebtoken');
const { getJwtSecret } = require('../services/runtimeSecrets');

const buckets = new Map(); // key -> { count, resetAt }
const MAX_KEYS = 200_000;

setInterval(() => {
  const t = Date.now();
  for (const [k, b] of buckets) if (b.resetAt <= t) buckets.delete(k);
}, 60_000).unref();

/** Count one hit; returns { ok, retryAfterSec, remaining }. */
function hit(key, max, windowMs) {
  const t = Date.now();
  let b = buckets.get(key);
  if (!b || b.resetAt <= t) {
    if (buckets.size >= MAX_KEYS) buckets.clear(); // memory guard under attack
    b = { count: 0, resetAt: t + windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  return { ok: b.count <= max, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - t) / 1000)), remaining: Math.max(0, max - b.count) };
}

/** Forget a key (e.g. after a successful sign-in). */
function reset(key) {
  buckets.delete(key);
}

function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/** The signed-in patient's id, if the request carries a valid token. */
function userIdOf(req) {
  const h = req.get('authorization') || '';
  if (!h.startsWith('Bearer ')) return null;
  try {
    const p = jwt.verify(h.slice(7), getJwtSecret());
    return p && p.sub ? String(p.sub) : null;
  } catch {
    return null;
  }
}

function minutes(sec) {
  const m = Math.ceil(sec / 60);
  return m <= 1 ? 'a minute' : `${m} minutes`;
}

function tooMany(res, r, message) {
  res.setHeader('Retry-After', String(r.retryAfterSec));
  res.status(429).json({
    error: {
      message: message || `Too many requests. Please wait ${minutes(r.retryAfterSec)} and try again.`,
      code: 'RATE_LIMITED',
      retryAfter: r.retryAfterSec,
    },
  });
}

/**
 * @param {{ name: string, max: number, windowMs: number, key?: (req) => string|null, message?: (r) => string }} rule
 *   key returns null to skip counting this request.
 */
function limit(rule) {
  const { name, max, windowMs } = rule;
  return (req, res, next) => {
    if (process.env.RATE_LIMITS === 'off') return next();
    const k = rule.key ? rule.key(req) : clientIp(req);
    if (k == null) return next();
    const r = hit(`${name}:${k}`, max, windowMs);
    if (!r.ok) return tooMany(res, r, rule.message ? rule.message(r) : undefined);
    next();
  };
}

const MIN = 60_000;
const lower = (v) => String(v || '').trim().toLowerCase();

/** Email in lower case; a phone number in one form however it was typed (024…, +233 24…). */
function accountKey(v) {
  const raw = String(v || '').trim();
  if (!raw) return '';
  if (raw.includes('@')) return raw.toLowerCase();
  return require('../services/phone').normalizePhone(raw) || raw.toLowerCase();
}

const rules = {
  // Whole API, per IP address (carrier NAT: keep it high).
  api: limit({ name: 'api', max: 600, windowMs: MIN }),
  // Sign-in: per account and per IP.
  loginAccount: limit({
    name: 'login-acct',
    max: 10,
    windowMs: 15 * MIN,
    key: (req) => lower(req.body?.email) || null,
    message: (r) => `Too many sign-in attempts for this account. Please wait ${minutes(r.retryAfterSec)}, or reset your password.`,
  }),
  loginIp: limit({ name: 'login-ip', max: 60, windowMs: 15 * MIN }),
  register: limit({
    name: 'register',
    max: 20,
    windowMs: 60 * MIN,
    message: () => 'Too many new accounts from this network. Please try again later.',
  }),
  // Password reset: codes sent per account and per IP; code checks per account.
  resetRequestAccount: limit({
    name: 'reset-acct',
    max: 3,
    windowMs: 60 * MIN,
    key: (req) => accountKey(req.body?.identifier || req.body?.email || req.body?.phone) || null,
    message: (r) => `A code was already sent several times. Please wait ${minutes(r.retryAfterSec)} before asking for another.`,
  }),
  resetRequestIp: limit({ name: 'reset-ip', max: 30, windowMs: 60 * MIN }),
  resetVerify: limit({
    name: 'reset-verify',
    max: 10,
    windowMs: 15 * MIN,
    key: (req) => accountKey(req.body?.identifier || req.body?.email || req.body?.phone) || clientIp(req),
    message: (r) => `Too many wrong codes. Please wait ${minutes(r.retryAfterSec)} and ask for a new code.`,
  }),
  // AI (chat, photos, NHIS, diet, voice): per signed-in person, plus a per-IP ceiling.
  aiUser: limit({
    name: 'ai-user',
    max: 20,
    windowMs: MIN,
    key: (req) => userIdOf(req),
    message: () => "You're sending messages very fast. Please wait a moment and try again.",
  }),
  aiIp: limit({ name: 'ai-ip', max: 240, windowMs: MIN }),
  adminLogin: limit({
    name: 'admin-login',
    max: 10,
    windowMs: 15 * MIN,
    message: (r) => `Too many sign-in attempts. Please wait ${minutes(r.retryAfterSec)}.`,
  }),
};

/** Paths that call the AI or voice services (cost money per request). */
const AI_PATHS = /^\/api\/(chat|gemini\/|health\/(nhis|diet|medicine\/scan|prescription\/analyze)|tts$|stt(\/|$))/;

module.exports = { limit, rules, hit, reset, clientIp, userIdOf, AI_PATHS };
