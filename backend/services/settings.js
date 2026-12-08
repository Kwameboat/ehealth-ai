const { getDb, now } = require('../db/init');
const { DEFAULT_GEMINI_MODEL, normalizeGeminiModel } = require('./geminiModels');

const SECRET_KEYS = [
  'gemini_api_key',
  'openrouter_api_key',
  'paystack_secret_key',
  'paystack_public_key',
  'khaya_api_key',
  'backup_s3_secret_access_key',
  'backup_encryption_key',
  'vapid_private_key',
  'fcm_service_account',
];
const DEFAULT_OPENROUTER_MODEL = 'google/gemini-3.1-flash-lite,anthropic/claude-haiku-5.5';

function getSetting(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM system_settings WHERE key = ?').get(key);
  if (row?.value) return row.value;
  return fallback;
}

function setSetting(key, value) {
  getDb()
    .prepare(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, String(value), now());
}

function getAllSettings(includeSecrets = false) {
  const rows = getDb().prepare('SELECT key, value, updated_at FROM system_settings ORDER BY key').all();
  const out = {};
  for (const r of rows) {
    if (SECRET_KEYS.includes(r.key) && !includeSecrets) {
      out[r.key] = {
        value: r.value ? maskSecret(r.value) : '',
        configured: !!r.value,
        updatedAt: r.updated_at,
      };
    } else {
      out[r.key] = { value: r.value, updatedAt: r.updated_at };
    }
  }
  return out;
}

function maskSecret(value) {
  if (!value || value.length < 8) return '••••••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}

/** Keys pasted into Coolify/Admin often carry spaces, quotes or a "Bearer " prefix. */
function cleanKey(value) {
  if (!value) return null;
  const v = String(value)
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/^Bearer\s+/i, '')
    .trim();
  return v || null;
}

function getGeminiApiKey() {
  return cleanKey(getSetting('gemini_api_key')) || cleanKey(process.env.GEMINI_API_KEY);
}

/** GhanaNLP Khaya key: speech in Twi, Fante, Ewe, Ga and Dagbani. */
function getKhayaApiKey() {
  return cleanKey(getSetting('khaya_api_key')) || cleanKey(process.env.KHAYA_API_KEY) || cleanKey(process.env.KHAYA_API);
}

function getGeminiModel() {
  const raw = getSetting('gemini_model') || process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  return normalizeGeminiModel(raw);
}

function getOpenRouterApiKey() {
  return (
    cleanKey(getSetting('openrouter_api_key')) ||
    cleanKey(process.env.OPENROUTER_API_KEY) ||
    cleanKey(process.env.OPENROUTER_KEY) ||
    cleanKey(process.env.OPEN_ROUTER_API_KEY)
  );
}

/** Comma-separated: first is primary, the rest are automatic fallbacks. */
function getOpenRouterModel() {
  return (getSetting('openrouter_model') || process.env.OPENROUTER_MODEL || '').trim() || DEFAULT_OPENROUTER_MODEL;
}

/** Used when a request has images, PDFs or audio. Defaults to the main model. */
function getOpenRouterVisionModel() {
  return (getSetting('openrouter_vision_model') || process.env.OPENROUTER_VISION_MODEL || '').trim() || getOpenRouterModel();
}

/**
 * 'openrouter' or 'gemini'. Explicit choice (Admin or AI_PROVIDER) wins when its key
 * is set; otherwise OpenRouter is used whenever an OpenRouter key exists.
 */
function getAiProvider() {
  const choice = String(getSetting('ai_provider') || process.env.AI_PROVIDER || '').trim().toLowerCase();
  if (choice === 'gemini' && getGeminiApiKey()) return 'gemini';
  if (choice === 'openrouter' && getOpenRouterApiKey()) return 'openrouter';
  return getOpenRouterApiKey() ? 'openrouter' : 'gemini';
}

/** Key of the active provider — use this for "is AI configured?" checks. */
function getAiApiKey() {
  return getAiProvider() === 'openrouter' ? getOpenRouterApiKey() : getGeminiApiKey();
}

function getActiveAiModel() {
  return getAiProvider() === 'openrouter' ? getOpenRouterModel() : getGeminiModel();
}

function getPaystackSecretKey() {
  return getSetting('paystack_secret_key') || process.env.PAYSTACK_SECRET_KEY || null;
}

function getPaystackPublicKey() {
  return getSetting('paystack_public_key') || process.env.PAYSTACK_PUBLIC_KEY || null;
}

function getPaymentCurrency() {
  return getSetting('payment_currency', 'GHS') || 'GHS';
}

function isPointsEnabled() {
  return getSetting('points_enabled', 'true') === 'true';
}

function getSignupBonus() {
  return parseInt(getSetting('signup_bonus_points', '100'), 10) || 0;
}

function migrateLegacyGeminiModel() {
  const row = getDb().prepare('SELECT value FROM system_settings WHERE key = ?').get('gemini_model');
  if (!row?.value) return;
  const current = row.value.trim().replace(/^models\//, '');
  const next = normalizeGeminiModel(current);
  if (next !== current) {
    setSetting('gemini_model', next);
    console.log(`Upgraded gemini_model: ${current} -> ${next}`);
  }
}

function syncEnvToDatabase() {
  const pairs = [
    ['gemini_api_key', process.env.GEMINI_API_KEY],
    ['paystack_secret_key', process.env.PAYSTACK_SECRET_KEY],
    ['paystack_public_key', process.env.PAYSTACK_PUBLIC_KEY],
    ['gemini_model', process.env.GEMINI_MODEL],
    ['whatsapp_evolution_base_url', process.env.EVOLUTION_API_URL],
    ['whatsapp_evolution_api_key', process.env.EVOLUTION_API_KEY],
    ['whatsapp_instance_name', process.env.EVOLUTION_INSTANCE_NAME],
    ['whatsapp_webhook_secret', process.env.WHATSAPP_WEBHOOK_SECRET],
  ];
  for (const [key, val] of pairs) {
    if (val && !getSetting(key)) setSetting(key, val);
  }
  if (!getSetting('payment_currency')) setSetting('payment_currency', 'GHS');
}

module.exports = {
  getSetting,
  setSetting,
  getAllSettings,
  getGeminiApiKey,
  getGeminiModel,
  getOpenRouterApiKey,
  getKhayaApiKey,
  getOpenRouterModel,
  getOpenRouterVisionModel,
  getAiProvider,
  getAiApiKey,
  getActiveAiModel,
  DEFAULT_OPENROUTER_MODEL,
  getPaystackSecretKey,
  getPaystackPublicKey,
  getPaymentCurrency,
  isPointsEnabled,
  getSignupBonus,
  syncEnvToDatabase,
  migrateLegacyGeminiModel,
  SECRET_KEYS,
};
