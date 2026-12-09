/**
 * What OpenRouter actually charges for the AI, for Admin → Dashboard.
 *
 * Two sources, both straight from OpenRouter (no estimates from price lists):
 *  1. Every chat completion response carries `usage.cost`: the exact USD amount OpenRouter
 *     charged for that request. callOpenRouter() hands it to recordAiCost(), which stores it
 *     in ai_costs, so the dashboard can show each request the moment it happens.
 *  2. GET https://openrouter.ai/api/v1/key: OpenRouter's own running totals for the API key
 *     (today / this week / this month in UTC, all time, and the remaining limit). This also
 *     counts anything else using the same key, so it is the figure that matches the bill.
 */
const { db } = require('../db');
const { getJson } = require('./httpsJson');

const KEY_URL = 'https://openrouter.ai/api/v1/key';
const KEY_CACHE_MS = 10_000;
const RETENTION_DAYS = 400;

let tableReady = false;

async function ensureAiCostTable() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS ai_costs (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      generation_id TEXT,
      model TEXT,
      kind TEXT,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      cached_tokens INTEGER NOT NULL DEFAULT 0,
      reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      latency_ms INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_ai_costs_created ON ai_costs(created_at);
  `);
  tableReady = true;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Sums of many tiny USD amounts: drop floating-point noise below 1e-10 dollars. */
function money(v) {
  return Math.round(num(v) * 1e10) / 1e10;
}

/** Pull the charged cost and token counts out of an OpenRouter chat completion response. */
function costFromResponse(data) {
  const u = data?.usage;
  if (!u) return null;
  return {
    generationId: typeof data.id === 'string' ? data.id : null,
    model: data.model || null,
    promptTokens: num(u.prompt_tokens),
    completionTokens: num(u.completion_tokens),
    cachedTokens: num(u.prompt_tokens_details?.cached_tokens),
    reasoningTokens: num(u.completion_tokens_details?.reasoning_tokens),
    costUsd: num(u.cost),
  };
}

/** Save one request's cost. Never throws: cost tracking must not break an AI reply. */
async function recordAiCost(entry) {
  if (!entry) return;
  try {
    const { isDbReady } = require('../db/init');
    if (!isDbReady()) return;
    if (!tableReady) await ensureAiCostTable();
    const { uuid, now } = require('../db/init');
    await db.run(
      `INSERT INTO ai_costs (id, created_at, generation_id, model, kind, prompt_tokens, completion_tokens,
         cached_tokens, reasoning_tokens, cost_usd, latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uuid(),
      now(),
      entry.generationId,
      entry.model,
      entry.kind || 'chat',
      entry.promptTokens,
      entry.completionTokens,
      entry.cachedTokens,
      entry.reasoningTokens,
      entry.costUsd,
      entry.latencyMs == null ? null : Math.round(entry.latencyMs)
    );
  } catch (err) {
    console.warn('AI cost not recorded:', err.message);
  }
}

// ---------------------------------------------------------------- OpenRouter key totals

let keyCache = null; // { at, value }
let keyInFlight = null;

async function fetchKeyUsage(apiKey) {
  const { status, data } = await getJson(KEY_URL, { Authorization: `Bearer ${apiKey}` }, 8000);
  if (status < 200 || status >= 300 || !data?.data) {
    const msg = data?.error?.message || `OpenRouter returned ${status}`;
    throw new Error(status === 401 ? `API key rejected (${msg})` : msg);
  }
  const d = data.data;
  const n = (v) => (v == null ? null : num(v));
  return {
    label: d.label || null,
    usageTotal: n(d.usage),
    usageDaily: n(d.usage_daily),
    usageWeekly: n(d.usage_weekly),
    usageMonthly: n(d.usage_monthly),
    byokUsageDaily: n(d.byok_usage_daily),
    limit: n(d.limit),
    limitRemaining: n(d.limit_remaining),
    limitReset: d.limit_reset || null,
    isFreeTier: !!d.is_free_tier,
    fetchedAt: new Date().toISOString(),
  };
}

/** OpenRouter's totals for the key, cached for a few seconds so busy dashboards don't hammer it. */
async function getKeyUsage(apiKey, { fresh = false } = {}) {
  if (!apiKey) return { error: 'OpenRouter API key is not configured' };
  if (!fresh && keyCache && keyCache.key === apiKey && Date.now() - keyCache.at < KEY_CACHE_MS) return keyCache.value;
  if (!keyInFlight) {
    keyInFlight = fetchKeyUsage(apiKey)
      .then((value) => {
        keyCache = { at: Date.now(), key: apiKey, value };
        return value;
      })
      .catch((err) => {
        const last = keyCache?.key === apiKey ? keyCache.value : null;
        return { ...(last || {}), error: err.message, stale: !!last };
      })
      .finally(() => {
        keyInFlight = null;
      });
  }
  return keyInFlight;
}

// ---------------------------------------------------------------- totals from recorded requests

function startOfUtcDay(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

function startOfUtcMonth(d = new Date()) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
}

async function sumSince(sinceIso) {
  const r = await db.get(
    `SELECT COUNT(*) AS n, COALESCE(SUM(cost_usd), 0) AS cost,
            COALESCE(SUM(prompt_tokens), 0) AS prompt, COALESCE(SUM(completion_tokens), 0) AS completion
       FROM ai_costs WHERE created_at >= ?`,
    sinceIso
  );
  return {
    requests: num(r?.n),
    costUsd: money(r?.cost),
    promptTokens: num(r?.prompt),
    completionTokens: num(r?.completion),
  };
}

async function appTotals() {
  if (!tableReady) await ensureAiCostTable();
  const nowMs = Date.now();
  const [lastHour, today, last24h, month, recentRows, byModelRows] = await Promise.all([
    sumSince(new Date(nowMs - 3600_000).toISOString()),
    sumSince(startOfUtcDay()),
    sumSince(new Date(nowMs - 86_400_000).toISOString()),
    sumSince(startOfUtcMonth()),
    db.all(
      `SELECT created_at, model, kind, prompt_tokens, completion_tokens, cached_tokens, cost_usd, latency_ms
         FROM ai_costs ORDER BY created_at DESC LIMIT 8`
    ),
    db.all(
      `SELECT model, COUNT(*) AS n, COALESCE(SUM(cost_usd), 0) AS cost
         FROM ai_costs WHERE created_at >= ? GROUP BY model ORDER BY cost DESC LIMIT 5`,
      startOfUtcDay()
    ),
  ]);
  const recent = (recentRows || []).map((r) => ({
    at: r.created_at,
    model: r.model,
    kind: r.kind,
    promptTokens: num(r.prompt_tokens),
    completionTokens: num(r.completion_tokens),
    cachedTokens: num(r.cached_tokens),
    costUsd: num(r.cost_usd),
    latencyMs: r.latency_ms == null ? null : num(r.latency_ms),
  }));
  return {
    lastHour,
    today,
    last24h,
    month,
    avgCostToday: today.requests ? money(today.costUsd / today.requests) : null,
    recent,
    byModelToday: (byModelRows || []).map((r) => ({ model: r.model, requests: num(r.n), costUsd: money(r.cost) })),
  };
}

/** Everything the dashboard card shows. */
async function spendSummary(apiKey, opts = {}) {
  const [account, app] = await Promise.all([
    getKeyUsage(apiKey, opts),
    appTotals().catch((err) => ({ error: err.message })),
  ]);
  return { currency: 'USD', serverTime: new Date().toISOString(), account, app };
}

async function pruneAiCosts() {
  try {
    if (!tableReady) await ensureAiCostTable();
    await db.run('DELETE FROM ai_costs WHERE created_at < ?', new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString());
  } catch (err) {
    console.warn('AI cost prune failed:', err.message);
  }
}

module.exports = { ensureAiCostTable, costFromResponse, recordAiCost, getKeyUsage, spendSummary, pruneAiCosts };
