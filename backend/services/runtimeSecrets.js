const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { getDefaultDataPath } = require('../db/resolveDbPath');

/**
 * APP_API_SECRET and JWT_SECRET come from the environment when set. When they
 * are missing (e.g. only OPENROUTER_API_KEY was added in Coolify), generate
 * strong ones once and keep them in the data volume, so the app works and
 * sign-ins survive restarts and redeploys.
 */
const FILE = path.join(path.dirname(getDefaultDataPath()), '.runtime-secrets.json');
let cache = null;

function load() {
  if (cache) return cache;
  let stored = {};
  try {
    stored = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {};
  } catch {
    /* first run */
  }
  let changed = false;
  for (const key of ['appApiSecret', 'jwtSecret']) {
    if (!stored[key]) {
      stored[key] = crypto.randomBytes(32).toString('hex');
      changed = true;
    }
  }
  if (changed) {
    try {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(stored), { mode: 0o600 });
    } catch (err) {
      console.warn('[secrets] Could not save generated secrets (they will change on restart):', err.message);
    }
  }
  cache = stored;
  return cache;
}

const clean = (v) => (v != null ? String(v).trim() : '');

function getAppApiSecret() {
  return clean(process.env.APP_API_SECRET) || load().appApiSecret;
}

function getJwtSecret() {
  return clean(process.env.JWT_SECRET) || clean(process.env.APP_API_SECRET) || load().jwtSecret;
}

function secretSources() {
  return {
    appApiSecret: clean(process.env.APP_API_SECRET) ? 'env' : 'generated',
    jwtSecret: clean(process.env.JWT_SECRET) || clean(process.env.APP_API_SECRET) ? 'env' : 'generated',
  };
}

module.exports = { getAppApiSecret, getJwtSecret, secretSources };
