/**
 * Revenue received through Paystack, for Admin → Dashboard.
 *
 * paystack_receipts holds one row per payment Paystack itself confirmed: the amount paid, the fee
 * Paystack kept and when it was paid, all from Paystack's reply. The reference is the key, so a
 * payment can never count twice, and rows are never pruned. Cash visits, payments only marked paid
 * by hand, and Paystack test payments are not revenue.
 *
 * Payments from before this table are filled in from the reply saved with them, or by asking
 * Paystack (a few at a time).
 */
const { db } = require('../db');
const { now } = require('../db/init');

const VERIFY_PER_RUN = 10;
const FILL_WAIT_MS = 8000;
const RETRY_MS = 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const CHART_DAYS = 30;

async function ensureReceiptsTable() {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS paystack_receipts (
      reference TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      amount_minor INTEGER NOT NULL,
      fee_minor INTEGER,
      currency TEXT NOT NULL,
      is_test INTEGER NOT NULL DEFAULT 0,
      paid_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_receipts_paid ON paystack_receipts(paid_at);
  `);
}

const int = (v) => Math.round(Number(v) || 0);
const isSuccess = (d) => ['success', 'successful'].includes(String(d?.status || '').toLowerCase());

function isoOr(value, fallback) {
  const d = new Date(value || '');
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

/** Save Paystack's confirmation of a payment. False when the reply is not a successful payment. */
async function saveReceipt(type, reference, data, fallbackPaidAt) {
  if (!reference || !isSuccess(data) || !(Number(data.amount) > 0)) return false;
  await db.run(
    `INSERT INTO paystack_receipts (reference, type, amount_minor, fee_minor, currency, is_test, paid_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (reference) DO NOTHING`,
    reference,
    type,
    int(data.amount),
    data.fees == null ? null : int(data.fees),
    String(data.currency || 'GHS').toUpperCase(),
    String(data.domain || '').toLowerCase() === 'test' ? 1 : 0,
    isoOr(data.paid_at || data.paidAt, fallbackPaidAt || now()),
    now()
  );
  return true;
}

/** For the payment flows: a problem here must never fail a payment (the backfill retries it). */
async function recordReceipt(type, reference, data) {
  try {
    await saveReceipt(type, reference, data);
  } catch (err) {
    console.warn('[revenue] receipt not saved:', err.message);
  }
}

// ---------------------------------------------------------------- payments without a receipt yet

const tried = new Map(); // reference -> when Paystack was last asked
let filling = null;

async function missingReceipts() {
  const points = await db.all(
    `SELECT p.paystack_reference AS reference, p.paystack_response AS response, p.completed_at AS paid_at
       FROM payments p LEFT JOIN paystack_receipts r ON r.reference = p.paystack_reference
      WHERE p.status = 'success' AND r.reference IS NULL`
  );
  const visits = await db.all(
    `SELECT v.paystack_reference AS reference FROM home_visits v
       LEFT JOIN paystack_receipts r ON r.reference = v.paystack_reference
      WHERE v.payment_method = 'paystack' AND v.payment_status IN ('paid', 'refund_due', 'refunded')
        AND v.paystack_reference IS NOT NULL AND r.reference IS NULL`
  );
  const medicine = await db.all(
    `SELECT o.paystack_reference AS reference FROM wa_delivery_orders o
       LEFT JOIN paystack_receipts r ON r.reference = o.paystack_reference
      WHERE LOWER(o.status) IN ('paid', 'success', 'dispatched', 'delivered', 'completed', 'refunded')
        AND o.paystack_reference IS NOT NULL AND r.reference IS NULL`
  );
  return [
    ...points.map((r) => ({ ...r, type: 'points' })),
    ...visits.map((r) => ({ ...r, type: 'home_visit' })),
    ...medicine.map((r) => ({ ...r, type: 'medicine' })),
  ].filter((r) => r.reference);
}

async function fillMissing() {
  const { verifyTransaction, isConfigured } = require('./paystack');
  let asked = 0;
  for (const m of await missingReceipts()) {
    let saved = null;
    try {
      saved = m.response ? JSON.parse(m.response) : null;
    } catch {
      /* ask Paystack instead */
    }
    if (saved && (await saveReceipt(m.type, m.reference, saved, m.paid_at))) continue;
    if (!isConfigured() || asked >= VERIFY_PER_RUN || Date.now() - (tried.get(m.reference) || 0) < RETRY_MS) continue;
    asked += 1;
    tried.set(m.reference, Date.now());
    try {
      await saveReceipt(m.type, m.reference, await verifyTransaction(m.reference), m.paid_at);
    } catch (err) {
      console.warn('[revenue] Paystack could not confirm', m.reference, err.message);
    }
  }
}

function fillMissingOnce() {
  if (!filling) {
    filling = fillMissing()
      .catch((err) => console.warn('[revenue] backfill failed:', err.message))
      .finally(() => {
        filling = null;
      });
  }
  // A slow Paystack must not hold up the dashboard: the rest shows on the next refresh.
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(resolve, FILL_WAIT_MS);
  });
  return Promise.race([filling, limit]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------- totals

const bucket = () => ({ gross: 0, fees: 0, net: 0, payments: 0 });

function add(b, r) {
  b.gross += r.amount;
  b.fees += r.fee;
  b.net += r.amount - r.fee;
  b.payments += 1;
}

/** Amounts are in the smallest unit (pesewas). Days are UTC, which is Ghana time. */
async function revenueSummary() {
  await fillMissingOnce();
  const rows = await db.all(
    `SELECT r.reference, r.type, r.amount_minor, r.fee_minor, r.currency, r.is_test, r.paid_at,
            v.payment_status AS visit_status, o.status AS order_status
       FROM paystack_receipts r
       LEFT JOIN home_visits v ON r.type = 'home_visit' AND v.paystack_reference = r.reference
       LEFT JOIN wa_delivery_orders o ON r.type = 'medicine' AND o.paystack_reference = r.reference`
  );
  const d = new Date();
  const todayMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const iso = (ms) => new Date(ms).toISOString();
  const today = iso(todayMs);
  const week = iso(todayMs - 6 * DAY_MS);
  const month = iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const lastMonth = iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1));
  const days = Array.from({ length: CHART_DAYS }, (_, i) => iso(todayMs - (CHART_DAYS - 1 - i) * DAY_MS).slice(0, 10));

  const currencies = {};
  const seen = new Set();
  let testPayments = 0;
  let feesUnknown = 0;
  for (const row of rows) {
    if (seen.has(row.reference)) continue;
    seen.add(row.reference);
    if (Number(row.is_test)) {
      testPayments += 1;
      continue;
    }
    const c = (currencies[row.currency] = currencies[row.currency] || {
      currency: row.currency,
      today: bucket(),
      week: bucket(),
      month: bucket(),
      lastMonth: bucket(),
      all: bucket(),
      byType: {},
      refunds: { due: 0, dueCount: 0, done: 0, doneCount: 0 },
      daily: Object.fromEntries(days.map((day) => [day, 0])),
    });
    const r = { amount: Number(row.amount_minor), fee: Number(row.fee_minor || 0) };
    const status = row.visit_status || row.order_status;
    if (status === 'refund_due') {
      c.refunds.due += r.amount;
      c.refunds.dueCount += 1;
      continue;
    }
    if (status === 'refunded') {
      c.refunds.done += r.amount;
      c.refunds.doneCount += 1;
      continue;
    }
    if (row.fee_minor == null) feesUnknown += 1;
    const at = row.paid_at;
    add(c.all, r);
    if (at >= month) add(c.month, r);
    else if (at >= lastMonth) add(c.lastMonth, r);
    if (at >= week) add(c.week, r);
    if (at >= today) add(c.today, r);
    add((c.byType[row.type] = c.byType[row.type] || bucket()), r);
    const day = at.slice(0, 10);
    if (c.daily[day] !== undefined) c.daily[day] += r.amount;
  }
  return {
    configured: require('./paystack').isConfigured(),
    currencies: Object.values(currencies)
      .sort((a, b) => b.all.gross - a.all.gross)
      .map((c) => ({ ...c, daily: days.map((day) => ({ day, gross: c.daily[day] })) })),
    testPayments,
    feesUnknown,
    unconfirmed: (await missingReceipts()).length,
    generatedAt: now(),
  };
}

module.exports = { ensureReceiptsTable, recordReceipt, revenueSummary };
