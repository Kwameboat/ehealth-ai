/**
 * Admin → Payments: every payment coming in, in one list.
 *
 *  - points     point packages bought in the app or on WhatsApp (table payments)
 *  - home_visit home visits paid online, or marked paid after a cash visit (table home_visits)
 *  - medicine   medicine delivery orders paid online (table wa_delivery_orders)
 *
 * Each row is reduced to the same shape, with one status: paid, pending, failed,
 * refund_due or refunded. Totals only count paid money.
 */
const { db } = require('../db');
const { now } = require('../db/init');

const TYPES = {
  points: 'Points',
  home_visit: 'Home visit',
  medicine: 'Medicine delivery',
};
const STATUSES = ['paid', 'pending', 'failed', 'refund_due', 'refunded'];
const PER_SOURCE_LIMIT = 2000;

function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/** How they paid, from Paystack's answer: "Mobile money (MTN)", "Card (visa ••4081)". */
function channelLabel(data) {
  if (!data) return '';
  const ch = String(data.channel || '').toLowerCase();
  const auth = data.authorization || {};
  if (ch === 'mobile_money') {
    const bank = String(auth.bank || auth.brand || '').toUpperCase();
    return bank ? `Mobile money (${bank})` : 'Mobile money';
  }
  if (ch === 'card') {
    const brand = String(auth.card_type || auth.brand || '').trim();
    return `Card${brand ? ` (${brand}${auth.last4 ? ` ••${auth.last4}` : ''})` : ''}`;
  }
  if (ch === 'bank' || ch === 'bank_transfer') return 'Bank';
  if (ch === 'ussd') return 'USSD';
  return ch ? ch.replace(/_/g, ' ') : '';
}

function pointsStatus(s) {
  if (s === 'success') return 'paid';
  if (s === 'failed') return 'failed';
  return 'pending';
}

function medicineStatus(s) {
  const v = String(s || '').toLowerCase();
  if (['paid', 'success', 'dispatched', 'delivered', 'completed'].includes(v)) return 'paid';
  if (v === 'failed') return 'failed';
  if (v === 'refunded') return 'refunded';
  return 'pending';
}

function sinceClause(col, from, to, params) {
  let sql = '';
  if (from) {
    sql += ` AND ${col} >= ?`;
    params.push(from);
  }
  if (to) {
    sql += ` AND ${col} < ?`;
    params.push(to);
  }
  return sql;
}

async function pointRows(from, to) {
  const params = [];
  const where = sinceClause('p.created_at', from, to, params);
  const rows = await db.all(
    `SELECT p.id, p.paystack_reference, p.amount_kobo, p.currency, p.points_to_credit, p.status,
            p.paystack_response, p.created_at, p.completed_at,
            u.email, u.full_name, u.phone, pk.name AS package_name
       FROM payments p
       LEFT JOIN users u ON u.id = p.user_id
       LEFT JOIN point_packages pk ON pk.id = p.package_id
      WHERE 1 = 1${where}
      ORDER BY p.created_at DESC LIMIT ${PER_SOURCE_LIMIT}`,
    ...params
  );
  return rows.map((r) => {
    const data = parseJson(r.paystack_response);
    return {
      id: `points:${r.id}`,
      type: 'points',
      reference: r.paystack_reference,
      amountMinor: Number(r.amount_kobo) || 0,
      currency: r.currency || 'GHS',
      status: pointsStatus(r.status),
      method: 'Paystack',
      channel: channelLabel(data),
      name: r.full_name || '',
      email: r.email || '',
      phone: r.phone || '',
      description: `${r.points_to_credit} points${r.package_name ? ` (${r.package_name})` : ''}`,
      createdAt: r.created_at,
      paidAt: r.status === 'success' ? r.completed_at || data?.paid_at || null : null,
      canRecheck: r.status !== 'success',
    };
  });
}

async function homeVisitRows(from, to) {
  const params = [];
  const where = sinceClause('v.created_at', from, to, params);
  const rows = await db.all(
    `SELECT v.id, v.reference_code, v.paystack_reference, v.amount_kobo, v.currency, v.payment_method,
            v.payment_status, v.status, v.patient_name, v.patient_phone, v.created_at, v.updated_at,
            u.email, u.full_name, s.name AS service_name
       FROM home_visits v
       LEFT JOIN users u ON u.id = v.user_id
       LEFT JOIN home_care_services s ON s.id = v.service_id
      WHERE (v.payment_status IN ('paid', 'refund_due', 'refunded')
             OR (v.payment_status = 'pending' AND v.paystack_reference IS NOT NULL))${where}
      ORDER BY v.created_at DESC LIMIT ${PER_SOURCE_LIMIT}`,
    ...params
  );
  return rows.map((r) => {
    const online = r.payment_method === 'paystack';
    return {
      id: `home_visit:${r.id}`,
      type: 'home_visit',
      reference: r.paystack_reference || r.reference_code,
      amountMinor: Number(r.amount_kobo) || 0,
      currency: r.currency || 'GHS',
      status: r.payment_status === 'paid' ? 'paid' : r.payment_status,
      method: online ? 'Paystack' : 'Paid at visit',
      channel: '',
      name: r.patient_name || r.full_name || '',
      email: r.email || '',
      phone: r.patient_phone || '',
      description: `${r.service_name || 'Home visit'} · ${r.reference_code}`,
      createdAt: r.created_at,
      paidAt: r.payment_status === 'paid' ? r.updated_at : null,
      canRecheck: online && r.payment_status === 'pending' && !!r.paystack_reference,
    };
  });
}

async function medicineRows(from, to) {
  const params = [];
  const where = sinceClause('o.created_at', from, to, params);
  const rows = await db.all(
    `SELECT o.id, o.paystack_reference, o.amount_kobo, o.currency, o.status, o.medication_name,
            o.created_at, o.completed_at, u.email, u.full_name, u.phone
       FROM wa_delivery_orders o
       LEFT JOIN users u ON u.id = o.user_id
      WHERE 1 = 1${where}
      ORDER BY o.created_at DESC LIMIT ${PER_SOURCE_LIMIT}`,
    ...params
  );
  return rows.map((r) => {
    const status = medicineStatus(r.status);
    return {
      id: `medicine:${r.id}`,
      type: 'medicine',
      reference: r.paystack_reference || '',
      amountMinor: Number(r.amount_kobo) || 0,
      currency: r.currency || 'GHS',
      status,
      method: 'Paystack',
      channel: '',
      name: r.full_name || '',
      email: r.email || '',
      phone: r.phone || '',
      description: r.medication_name || 'Medicine',
      createdAt: r.created_at,
      paidAt: status === 'paid' ? r.completed_at || null : null,
      canRecheck: status === 'pending' && !!r.paystack_reference,
    };
  });
}

function startOfDayUtc(d) {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
}

/** Totals of paid money, per currency: today, the last 7 days, this month, all time. */
function totals(all) {
  const nowD = new Date();
  const today = startOfDayUtc(nowD);
  const week = startOfDayUtc(new Date(nowD.getTime() - 6 * 86400000));
  const month = new Date(Date.UTC(nowD.getUTCFullYear(), nowD.getUTCMonth(), 1)).toISOString();
  const out = { today: {}, week: {}, month: {}, all: {}, byType: {}, counts: { paid: 0, pending: 0, failed: 0, refund_due: 0 } };
  const add = (bucket, cur, amt) => {
    bucket[cur] = (bucket[cur] || 0) + amt;
  };
  for (const p of all) {
    if (out.counts[p.status] !== undefined) out.counts[p.status] += 1;
    if (p.status !== 'paid') continue;
    const at = p.paidAt || p.createdAt || '';
    add(out.all, p.currency, p.amountMinor);
    if (at >= month) add(out.month, p.currency, p.amountMinor);
    if (at >= week) add(out.week, p.currency, p.amountMinor);
    if (at >= today) add(out.today, p.currency, p.amountMinor);
    out.byType[p.type] = out.byType[p.type] || {};
    add(out.byType[p.type], p.currency, p.amountMinor);
  }
  return out;
}

/**
 * The list for Admin → Payments.
 * Filters: type (points | home_visit | medicine), status, from / to (YYYY-MM-DD), q (name,
 * email, phone or reference). Totals cover the date range, before the other filters.
 */
async function listPayments({ type, status, from, to, q, limit = 200, offset = 0 } = {}) {
  const fromIso = /^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) ? `${from}T00:00:00.000Z` : null;
  let toIso = null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(to || ''))) {
    const d = new Date(`${to}T00:00:00.000Z`);
    d.setUTCDate(d.getUTCDate() + 1);
    toIso = d.toISOString();
  }
  const sources = [];
  if (!type || type === 'points') sources.push(pointRows(fromIso, toIso));
  if (!type || type === 'home_visit') sources.push(homeVisitRows(fromIso, toIso));
  if (!type || type === 'medicine') sources.push(medicineRows(fromIso, toIso));
  const all = (await Promise.all(sources)).flat();
  all.sort((a, b) => String(b.paidAt || b.createdAt).localeCompare(String(a.paidAt || a.createdAt)));

  const summary = totals(all);
  let rows = all;
  if (status && STATUSES.includes(status)) rows = rows.filter((p) => p.status === status);
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    rows = rows.filter((p) =>
      [p.name, p.email, p.phone, p.reference, p.description].some((v) => String(v || '').toLowerCase().includes(needle))
    );
  }
  const lim = Math.min(Math.max(parseInt(limit, 10) || 200, 1), 1000);
  const off = Math.max(parseInt(offset, 10) || 0, 0);
  return {
    payments: rows.slice(off, off + lim),
    total: rows.length,
    summary,
    types: TYPES,
    generatedAt: now(),
  };
}

/** Medicine delivery paid online (Paystack webhook or a re-check). */
async function completeMedicinePayment(reference, paystackData) {
  const order = await db.get('SELECT * FROM wa_delivery_orders WHERE paystack_reference = ?', reference);
  if (!order) {
    const err = new Error('Medicine order not found');
    err.status = 404;
    throw err;
  }
  if (medicineStatus(order.status) === 'paid') return { order, alreadyCompleted: true };
  const ok = ['success', 'successful'].includes(String(paystackData?.status || '').toLowerCase());
  if (!ok) {
    const err = new Error('Payment not completed yet');
    err.status = 409;
    throw err;
  }
  const paid = Number(paystackData?.amount) || 0;
  if (paid > 0 && paid < Number(order.amount_kobo)) {
    const err = new Error('Paid amount does not match the order');
    err.status = 400;
    throw err;
  }
  const claim = await db.run(
    "UPDATE wa_delivery_orders SET status = 'paid', completed_at = ? WHERE id = ? AND status = 'pending'",
    now(),
    order.id
  );
  await require('./revenue').recordReceipt('medicine', reference, paystackData);
  return { order: await db.get('SELECT * FROM wa_delivery_orders WHERE id = ?', order.id), alreadyCompleted: !claim.changes };
}

/** "Check with Paystack" for a payment still pending (e.g. Paystack's notice never arrived). */
async function recheckPayment(id) {
  const [type, rowId] = String(id || '').split(':');
  const { verifyTransaction } = require('./paystack');
  let reference = null;
  if (type === 'points') {
    reference = (await db.get('SELECT paystack_reference FROM payments WHERE id = ?', rowId))?.paystack_reference;
  } else if (type === 'home_visit') {
    reference = (await db.get('SELECT paystack_reference FROM home_visits WHERE id = ?', rowId))?.paystack_reference;
  } else if (type === 'medicine') {
    reference = (await db.get('SELECT paystack_reference FROM wa_delivery_orders WHERE id = ?', rowId))?.paystack_reference;
  }
  if (!reference) {
    const err = new Error('Payment not found');
    err.status = 404;
    throw err;
  }
  const data = await verifyTransaction(reference);
  const paystackStatus = String(data?.status || '').toLowerCase();
  if (!['success', 'successful'].includes(paystackStatus)) {
    if (type === 'points' && ['failed', 'reversed'].includes(paystackStatus)) {
      await db.run("UPDATE payments SET status = 'failed', paystack_response = ?, completed_at = ? WHERE id = ? AND status = 'pending'", JSON.stringify(data), now(), rowId);
    }
    return { paid: false, paystackStatus: paystackStatus || 'unknown', reference };
  }
  if (type === 'points') await require('./payments').completePayment(reference, data);
  else if (type === 'home_visit') await require('./homeVisits').completeHomeVisitPayment(reference, data);
  else await completeMedicinePayment(reference, data);
  return { paid: true, paystackStatus, reference };
}

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The filtered list as a spreadsheet (CSV), for accounts. */
async function paymentsCsv(filters) {
  const { payments } = await listPayments({ ...filters, limit: 1000 });
  const head = ['Date', 'Paid at', 'Type', 'Description', 'Name', 'Email', 'Phone', 'Amount', 'Currency', 'Status', 'Method', 'Channel', 'Reference'];
  const lines = payments.map((p) =>
    [
      p.createdAt,
      p.paidAt || '',
      TYPES[p.type] || p.type,
      p.description,
      p.name,
      p.email,
      p.phone,
      (p.amountMinor / 100).toFixed(2),
      p.currency,
      p.status,
      p.method,
      p.channel,
      p.reference,
    ].map(csvCell).join(',')
  );
  return [head.join(','), ...lines].join('\n');
}

module.exports = { listPayments, recheckPayment, completeMedicinePayment, paymentsCsv, TYPES, STATUSES };
