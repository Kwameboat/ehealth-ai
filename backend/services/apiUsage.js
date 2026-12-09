/**
 * Calls to outside services other than OpenRouter (that one is services/aiCost.js), for the
 * per-service cards on Admin → Dashboard.
 *
 * Every real HTTP call is recorded as it happens (api_calls). A charge is stored only when the
 * provider itself reports one: Paystack's fee on each payment, Hubtel's rate on each SMS.
 * Nothing is estimated from price lists. Where a provider has a live account figure
 * (Paystack balance, Arkesel SMS balance) the card asks the provider directly.
 */
const { db } = require('../db');

const RETENTION_DAYS = 400;
const LIVE_CACHE_MS = 30_000;

/** The cards, in the order they appear. */
const SERVICES = {
  gemini: { name: 'Google Gemini (direct)', unit: 'tokens', pricing: 'none' },
  khaya: { name: 'Khaya — Ghanaian voice', unit: 'characters / audio', pricing: 'none' },
  sms: { name: 'SMS (Arkesel / Hubtel)', unit: 'messages', pricing: 'provider' },
  paystack: { name: 'Paystack payments', unit: 'payments', pricing: 'provider' },
  push: { name: 'Push notifications', unit: 'notifications', pricing: 'free' },
  maps: { name: 'OpenStreetMap — nearby places', unit: 'lookups', pricing: 'free' },
};

let tableReady = false;

async function ensureApiUsageTable() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS api_calls (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      service TEXT NOT NULL,
      kind TEXT,
      ok INTEGER NOT NULL DEFAULT 1,
      status INTEGER,
      units REAL NOT NULL DEFAULT 0,
      cost REAL,
      currency TEXT,
      latency_ms INTEGER,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_api_calls_service_created ON api_calls(service, created_at);
  `);
  tableReady = true;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const money = (v) => Math.round(num(v) * 1e8) / 1e8;

/**
 * Save one call. Never throws and never waits on the caller: tracking must not slow or break
 * a payment, an SMS or a reply.
 * @param {string} service key of SERVICES
 * @param {{kind?:string, ok?:boolean, status?:number, units?:number, cost?:number|null,
 *          currency?:string|null, latencyMs?:number, detail?:string}} e
 */
function recordApiCall(service, e = {}) {
  (async () => {
    try {
      const init = require('../db/init');
      if (!init.isDbReady()) return;
      if (!tableReady) await ensureApiUsageTable();
      await db.run(
        `INSERT INTO api_calls (id, created_at, service, kind, ok, status, units, cost, currency, latency_ms, detail)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        init.uuid(),
        init.now(),
        service,
        e.kind || null,
        e.ok === false ? 0 : 1,
        e.status == null ? null : Math.round(num(e.status)),
        num(e.units),
        e.cost == null || !Number.isFinite(Number(e.cost)) ? null : Number(e.cost),
        e.currency || null,
        e.latencyMs == null ? null : Math.round(num(e.latencyMs)),
        e.detail ? String(e.detail).slice(0, 200) : null
      );
    } catch (err) {
      console.warn(`[api-usage] ${service} call not recorded:`, err.message);
    }
  })();
}

// ---------------------------------------------------------------- totals

function startOfUtcDay(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}
function startOfUtcMonth(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

async function totalsSince(service, since) {
  const r = await db.get(
    `SELECT COUNT(*) AS n, COALESCE(SUM(ok), 0) AS ok, COALESCE(SUM(units), 0) AS units
       FROM api_calls WHERE service = ? AND created_at >= ?`,
    service,
    since
  );
  const costs = await db.all(
    `SELECT currency, COALESCE(SUM(cost), 0) AS cost, COUNT(cost) AS priced
       FROM api_calls WHERE service = ? AND created_at >= ? AND cost IS NOT NULL GROUP BY currency`,
    service,
    since
  );
  const calls = num(r?.n);
  return {
    calls,
    ok: num(r?.ok),
    failed: calls - num(r?.ok),
    units: num(r?.units),
    costs: (costs || []).map((c) => ({ currency: c.currency || '', amount: money(c.cost), priced: num(c.priced) })),
  };
}

async function byKindToday(service) {
  const rows = await db.all(
    `SELECT kind, COUNT(*) AS n, COALESCE(SUM(ok), 0) AS ok, COALESCE(SUM(units), 0) AS units
       FROM api_calls WHERE service = ? AND created_at >= ? GROUP BY kind ORDER BY n DESC`,
    service,
    startOfUtcDay()
  );
  return (rows || []).map((k) => ({ kind: k.kind || '', calls: num(k.n), ok: num(k.ok), units: num(k.units) }));
}

async function recentCalls(service, limit = 6) {
  const rows = await db.all(
    `SELECT created_at, kind, ok, status, units, cost, currency, latency_ms, detail
       FROM api_calls WHERE service = ? ORDER BY created_at DESC LIMIT ?`,
    service,
    limit
  );
  return (rows || []).map((r) => ({
    at: r.created_at,
    kind: r.kind,
    ok: !!num(r.ok),
    status: r.status == null ? null : num(r.status),
    units: num(r.units),
    cost: r.cost == null ? null : money(r.cost),
    currency: r.currency || '',
    latencyMs: r.latency_ms == null ? null : num(r.latency_ms),
    detail: r.detail || '',
  }));
}

// ---------------------------------------------------------------- live figures from providers

const liveCache = new Map(); // service -> { at, value }

async function cachedLive(service, fn) {
  const hit = liveCache.get(service);
  if (hit && Date.now() - hit.at < LIVE_CACHE_MS) return hit.value;
  let value;
  try {
    value = await fn();
  } catch (err) {
    value = { error: err.name === 'AbortError' ? 'The provider did not answer in time' : err.message };
  }
  liveCache.set(service, { at: Date.now(), value });
  return value;
}

async function fetchJson(url, headers) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json', ...headers }, signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } finally {
    clearTimeout(t);
  }
}

/** Paystack: account balance (GET /balance) and the fee Paystack took on each successful payment. */
async function paystackLive() {
  const { getPaystackSecretKey } = require('./settings');
  const out = { configured: !!getPaystackSecretKey() };
  if (!out.configured) return out;

  // Fees: Paystack's verify reply (saved with every points payment) carries `fees`,
  // in the currency's smallest unit (pesewas), like `amount`.
  const rows = await db.all(
    `SELECT paystack_response, completed_at FROM payments WHERE status = 'success' AND paystack_response IS NOT NULL`
  );
  const day = startOfUtcDay();
  const month = startOfUtcMonth();
  const fees = {}; // currency -> { today, month, all, payments, amount }
  for (const r of rows || []) {
    let p;
    try {
      p = JSON.parse(r.paystack_response);
    } catch {
      continue;
    }
    if (p?.fees == null) continue;
    const cur = String(p.currency || 'GHS').toUpperCase();
    const f = (fees[cur] = fees[cur] || { today: 0, month: 0, all: 0, payments: 0, paid: 0 });
    const fee = num(p.fees) / 100;
    const at = p.paid_at || p.paidAt || r.completed_at || '';
    f.all += fee;
    f.payments += 1;
    f.paid += num(p.amount) / 100;
    if (at >= month) f.month += fee;
    if (at >= day) f.today += fee;
  }
  // Home-visit payments are not in the payments table: their fees are recorded in api_calls.
  const hv = await db.all(
    `SELECT currency, cost, units, created_at FROM api_calls WHERE service = 'paystack_fee' AND cost IS NOT NULL`
  );
  for (const r of hv || []) {
    const cur = String(r.currency || 'GHS').toUpperCase();
    const f = (fees[cur] = fees[cur] || { today: 0, month: 0, all: 0, payments: 0, paid: 0 });
    f.all += num(r.cost);
    f.payments += 1;
    f.paid += num(r.units);
    if (r.created_at >= month) f.month += num(r.cost);
    if (r.created_at >= day) f.today += num(r.cost);
  }
  out.fees = Object.entries(fees).map(([currency, f]) => ({
    currency,
    today: money(f.today),
    month: money(f.month),
    all: money(f.all),
    payments: f.payments,
    paid: money(f.paid),
  }));

  out.balance = await cachedLive('paystack', async () => {
    const { status, data } = await fetchJson('https://api.paystack.co/balance', { Authorization: `Bearer ${getPaystackSecretKey()}` });
    if (status !== 200 || !data?.status) throw new Error(data?.message || `Paystack returned ${status}`);
    return {
      balances: (Array.isArray(data.data) ? data.data : []).map((b) => ({
        currency: b.currency,
        amount: num(b.balance) / 100,
      })),
      fetchedAt: new Date().toISOString(),
    };
  });
  return out;
}

/** SMS: which provider is set up, and Arkesel's live balance when Arkesel is used. */
async function smsLive() {
  const { smsProvider } = require('./sms');
  const provider = smsProvider();
  const out = { provider };
  if (provider === 'arkesel') {
    out.balance = await cachedLive('sms', async () => {
      const key = String(process.env.ARKESEL_API_KEY || '').trim();
      const { status, data } = await fetchJson('https://sms.arkesel.com/api/v2/clients/balance-details', { 'api-key': key });
      const d = data?.data || {};
      if (status !== 200 || (d.sms_balance == null && d.main_balance == null)) {
        throw new Error(data?.message || `Arkesel returned ${status}`);
      }
      return {
        smsBalance: d.sms_balance == null ? null : num(d.sms_balance),
        mainBalance: d.main_balance == null ? null : num(d.main_balance),
        fetchedAt: new Date().toISOString(),
      };
    });
  }
  return out;
}

async function configuredFor(service) {
  const settings = require('./settings');
  switch (service) {
    case 'gemini':
      return { configured: !!settings.getGeminiApiKey(), inUse: settings.getAiProvider() === 'gemini' };
    case 'khaya':
      return { configured: !!settings.getKhayaApiKey() };
    case 'push': {
      const s = require('./notifications').status();
      return { configured: true, detail: s };
    }
    default:
      return { configured: true };
  }
}

/** Everything one card shows. */
async function serviceSummary(service) {
  const meta = SERVICES[service];
  if (!meta) {
    const err = new Error('Unknown service');
    err.status = 404;
    throw err;
  }
  if (!tableReady) await ensureApiUsageTable();
  const nowMs = Date.now();
  const [lastHour, today, last24h, month, kinds, recent, setup] = await Promise.all([
    totalsSince(service, new Date(nowMs - 3600_000).toISOString()),
    totalsSince(service, startOfUtcDay()),
    totalsSince(service, new Date(nowMs - 86_400_000).toISOString()),
    totalsSince(service, startOfUtcMonth()),
    byKindToday(service),
    recentCalls(service),
    configuredFor(service).catch(() => ({})),
  ]);
  let live = null;
  if (service === 'paystack') live = await paystackLive().catch((err) => ({ error: err.message }));
  if (service === 'sms') live = await smsLive().catch((err) => ({ error: err.message }));
  return {
    service,
    name: meta.name,
    unit: meta.unit,
    pricing: meta.pricing,
    setup,
    serverTime: new Date().toISOString(),
    lastHour,
    today,
    last24h,
    month,
    kindsToday: kinds,
    recent,
    live,
  };
}

async function pruneApiCalls() {
  try {
    if (!tableReady) await ensureApiUsageTable();
    await db.run('DELETE FROM api_calls WHERE created_at < ?', new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString());
  } catch (err) {
    console.warn('API usage prune failed:', err.message);
  }
}

module.exports = { SERVICES, ensureApiUsageTable, recordApiCall, serviceSummary, pruneApiCalls };
