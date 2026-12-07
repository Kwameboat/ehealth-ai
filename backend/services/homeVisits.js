/**
 * Home visits — patients book health personnel (nurse, doctor, lab technician,
 * physiotherapist, caregiver…) to come to their home. Admin dispatches.
 */
const crypto = require('crypto');
const { getDb, uuid, now } = require('../db/init');

const STATUSES = ['requested', 'confirmed', 'on_the_way', 'in_progress', 'completed', 'cancelled', 'no_show'];
const ACTIVE_STATUSES = ['requested', 'confirmed', 'on_the_way', 'in_progress'];
const USER_CANCELLABLE = ['requested', 'confirmed'];
const PAYMENT_STATUSES = ['unpaid', 'pending', 'paid', 'refund_due', 'refunded', 'waived'];

const STATUS_LABELS = {
  requested: 'Requested — awaiting confirmation',
  confirmed: 'Confirmed',
  on_the_way: 'Health professional on the way',
  in_progress: 'Visit in progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
  no_show: 'Missed visit',
};

const TIME_WINDOWS = {
  morning: 'Morning (8am – 12pm)',
  afternoon: 'Afternoon (12pm – 4pm)',
  evening: 'Evening (4pm – 7pm)',
};

const MAX_ACTIVE_PER_USER = 5;
const MAX_DAYS_AHEAD = 60;

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function makeReferenceCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let code = '';
  for (const b of bytes) code += alphabet[b % alphabet.length];
  return `HV-${code}`;
}

function formatMoney(kobo, currency = 'GHS') {
  return `${currency} ${(Number(kobo || 0) / 100).toFixed(2)}`;
}

/** Today in Ghana (UTC+0, no DST) as YYYY-MM-DD. */
function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(iso, days) {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function formatVisitDate(iso) {
  try {
    return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GH', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    });
  } catch {
    return iso;
  }
}

function mapService(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    category: row.category,
    icon: row.icon,
    feeKobo: row.base_fee_kobo,
    currency: row.currency,
    feeDisplay: formatMoney(row.base_fee_kobo, row.currency),
    durationMin: row.duration_min,
    isActive: !!row.is_active,
    sortOrder: row.sort_order,
  };
}

function mapProvider(row) {
  return {
    id: row.id,
    fullName: row.full_name,
    profession: row.profession,
    phone: row.phone,
    email: row.email,
    licenseNumber: row.license_number,
    serviceAreas: row.service_areas,
    bio: row.bio,
    photoUrl: row.photo_url,
    isActive: !!row.is_active,
  };
}

const VISIT_SELECT = `
  SELECT v.*,
         s.name AS service_name, s.category AS service_category, s.icon AS service_icon,
         p.full_name AS provider_name, p.profession AS provider_profession, p.phone AS provider_phone,
         u.email AS user_email, u.full_name AS user_name
  FROM home_visits v
  JOIN home_care_services s ON s.id = v.service_id
  LEFT JOIN home_care_providers p ON p.id = v.provider_id
  LEFT JOIN users u ON u.id = v.user_id`;

function getVisit(id) {
  return getDb().prepare(`${VISIT_SELECT} WHERE v.id = ?`).get(id);
}

function getVisitByPaystackReference(reference) {
  return getDb().prepare(`${VISIT_SELECT} WHERE v.paystack_reference = ?`).get(reference);
}

/** Patient-facing view. Provider phone is shared only once the visit is confirmed. */
function mapVisitForUser(v) {
  const showProvider = v.provider_id && ['confirmed', 'on_the_way', 'in_progress', 'completed'].includes(v.status);
  return {
    id: v.id,
    referenceCode: v.reference_code,
    service: { id: v.service_id, name: v.service_name, category: v.service_category, icon: v.service_icon },
    patientName: v.patient_name,
    patientPhone: v.patient_phone,
    familyProfileId: v.family_profile_id,
    address: v.address,
    landmark: v.landmark,
    area: v.area,
    gpsAddress: v.gps_address,
    latitude: v.latitude,
    longitude: v.longitude,
    scheduledDate: v.scheduled_date,
    scheduledDateLabel: formatVisitDate(v.scheduled_date),
    timeWindow: v.time_window,
    timeWindowLabel: TIME_WINDOWS[v.time_window] || v.time_window,
    reason: v.reason,
    status: v.status,
    statusLabel: STATUS_LABELS[v.status] || v.status,
    canCancel: USER_CANCELLABLE.includes(v.status),
    paymentMethod: v.payment_method,
    paymentStatus: v.payment_status,
    canPayOnline: ['unpaid', 'pending'].includes(v.payment_status) && ACTIVE_STATUSES.includes(v.status),
    amountKobo: v.amount_kobo,
    currency: v.currency,
    amountDisplay: formatMoney(v.amount_kobo, v.currency),
    provider: showProvider
      ? { name: v.provider_name, profession: v.provider_profession, phone: v.provider_phone }
      : null,
    visitSummary: v.status === 'completed' ? v.visit_summary : null,
    createdAt: v.created_at,
    updatedAt: v.updated_at,
  };
}

function mapVisitForAdmin(v) {
  return {
    ...mapVisitForUser(v),
    provider: v.provider_id
      ? { id: v.provider_id, name: v.provider_name, profession: v.provider_profession, phone: v.provider_phone }
      : null,
    visitSummary: v.visit_summary,
    userId: v.user_id,
    userEmail: v.user_email,
    userName: v.user_name,
    adminNotes: v.admin_notes,
    cancelReason: v.cancel_reason,
    paystackReference: v.paystack_reference,
    completedAt: v.completed_at,
  };
}

function cleanText(value, max = 500) {
  const s = String(value ?? '').trim();
  return s ? s.slice(0, max) : null;
}

function cleanPhone(value) {
  const s = String(value ?? '').replace(/[^\d+]/g, '');
  return s.length >= 9 && s.length <= 15 ? s : null;
}

function mapsLink(v) {
  if (v.latitude != null && v.longitude != null) {
    return `https://maps.google.com/?q=${v.latitude},${v.longitude}`;
  }
  return null;
}

// ---------- WhatsApp notifications (best-effort; silently skipped if not configured) ----------

async function sendWhatsApp(phone, text) {
  if (!phone) return;
  try {
    const bridge = require('../routes/whatsapp-bridge');
    const mod = bridge.loadWhatsAppModule();
    if (!mod?.sendTextMessage || !mod.getWhatsAppConfig) return;
    const config = mod.getWhatsAppConfig(bridge.buildDeps());
    if (!config.enabled || !config.baseUrl || !config.apiKey || !config.instanceName) return;
    const res = await mod.sendTextMessage(config, mod.normalizePhone(phone), text);
    if (!res?.ok) console.warn('[home-visits] WhatsApp send failed:', res?.error);
  } catch (err) {
    console.warn('[home-visits] WhatsApp notify error:', err.message);
  }
}

function paymentLine(v) {
  if (v.payment_status === 'paid') return `Payment: PAID online (${formatMoney(v.amount_kobo, v.currency)})`;
  if (v.payment_status === 'waived') return 'Payment: waived';
  return `Payment: collect ${formatMoney(v.amount_kobo, v.currency)} at the visit (cash or MoMo)`;
}

function notify(visitId, event) {
  const v = getVisit(visitId);
  if (!v) return;
  const when = `${formatVisitDate(v.scheduled_date)}, ${TIME_WINDOWS[v.time_window] || v.time_window}`;
  const jobs = [];

  if (event === 'booked') {
    jobs.push(
      sendWhatsApp(
        v.patient_phone,
        `✅ *eHealth AI home visit request received*\nRef: ${v.reference_code}\n${v.service_name} for ${v.patient_name}\n${when}\n\nWe'll confirm and assign a health professional shortly. For emergencies call 112.`
      )
    );
    const opsPhone = process.env.HOME_VISIT_ALERT_PHONE;
    if (opsPhone) {
      jobs.push(
        sendWhatsApp(
          opsPhone,
          `🆕 New home visit ${v.reference_code}\n${v.service_name} · ${v.patient_name} (${v.patient_phone})\n${when}\n${v.area || v.address}\nAssign it in Admin → Home Visits.`
        )
      );
    }
  }

  if (event === 'confirmed' && v.provider_id) {
    jobs.push(
      sendWhatsApp(
        v.patient_phone,
        `👩🏾‍⚕️ *Home visit confirmed* (${v.reference_code})\n${v.provider_name} (${v.provider_profession}) will visit ${v.patient_name}\n${when}\nContact: ${v.provider_phone || 'via eHealth AI'}\n${paymentLine(v)}`
      )
    );
    const map = mapsLink(v);
    jobs.push(
      sendWhatsApp(
        v.provider_phone,
        [
          `📋 *New eHealth AI home visit* ${v.reference_code}`,
          `Service: ${v.service_name}`,
          `Patient: ${v.patient_name} — ${v.patient_phone}`,
          `When: ${when}`,
          `Address: ${v.address}${v.area ? `, ${v.area}` : ''}`,
          v.landmark ? `Landmark: ${v.landmark}` : null,
          v.gps_address ? `GhanaPost GPS: ${v.gps_address}` : null,
          map ? `Map: ${map}` : null,
          v.reason ? `Reason: ${v.reason}` : null,
          paymentLine(v),
        ]
          .filter(Boolean)
          .join('\n')
      )
    );
  }

  if (event === 'on_the_way') {
    jobs.push(
      sendWhatsApp(
        v.patient_phone,
        `🚗 ${v.provider_name || 'Your health professional'} is on the way for visit ${v.reference_code}.${v.provider_phone ? ` Contact: ${v.provider_phone}` : ''}`
      )
    );
  }

  if (event === 'completed') {
    jobs.push(
      sendWhatsApp(
        v.patient_phone,
        `💙 Thank you for using eHealth AI home care (${v.reference_code}).${v.visit_summary ? `\n\nVisit notes: ${v.visit_summary}` : ''}\n\nGet well soon!`
      )
    );
  }

  if (event === 'cancelled') {
    jobs.push(
      sendWhatsApp(
        v.patient_phone,
        `Your home visit ${v.reference_code} (${when}) has been cancelled.${v.cancel_reason ? ` Reason: ${v.cancel_reason}` : ''}${v.payment_status === 'refund_due' ? ' Your online payment will be refunded.' : ''}`
      )
    );
    if (v.provider_phone) {
      jobs.push(sendWhatsApp(v.provider_phone, `❌ Home visit ${v.reference_code} (${v.patient_name}, ${when}) has been cancelled.`));
    }
  }

  Promise.allSettled(jobs).catch(() => {});
}

// ---------- Booking ----------

function listActiveServices() {
  return getDb()
    .prepare(`SELECT * FROM home_care_services WHERE is_active = 1 ORDER BY sort_order, name`)
    .all()
    .map(mapService);
}

function createVisit(userId, body = {}) {
  const db = getDb();
  const service = db
    .prepare(`SELECT * FROM home_care_services WHERE id = ? AND is_active = 1`)
    .get(String(body.serviceId || ''));
  if (!service) throw httpError(400, 'Please choose a service');

  const user = db.prepare(`SELECT id, full_name, phone FROM users WHERE id = ?`).get(userId);
  if (!user) throw httpError(401, 'Login required');

  let patientName = cleanText(body.patientName, 120);
  let familyProfileId = null;
  if (body.familyProfileId) {
    const profile = db
      .prepare(`SELECT * FROM family_profiles WHERE id = ? AND owner_user_id = ? AND is_active = 1`)
      .get(String(body.familyProfileId), userId);
    if (!profile) throw httpError(400, 'Family profile not found');
    familyProfileId = profile.id;
    patientName = patientName || profile.display_name;
  }
  patientName = patientName || cleanText(user.full_name, 120);
  if (!patientName) throw httpError(400, 'Patient name is required');

  const patientPhone = cleanPhone(body.patientPhone || user.phone);
  if (!patientPhone) throw httpError(400, 'A valid phone number is required so the health professional can reach you');

  const address = cleanText(body.address, 300);
  if (!address || address.length < 5) throw httpError(400, 'Please enter the address for the visit');

  const scheduledDate = String(body.scheduledDate || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)) throw httpError(400, 'Please choose a date');
  const today = todayIso();
  if (scheduledDate < today) throw httpError(400, 'The visit date cannot be in the past');
  if (scheduledDate > addDaysIso(today, MAX_DAYS_AHEAD)) {
    throw httpError(400, `Visits can be booked up to ${MAX_DAYS_AHEAD} days ahead`);
  }

  const timeWindow = String(body.timeWindow || '');
  if (!TIME_WINDOWS[timeWindow]) throw httpError(400, 'Please choose a time of day');

  const paymentMethod = body.paymentMethod === 'paystack' ? 'paystack' : 'pay_on_visit';

  const lat = Number(body.latitude);
  const lon = Number(body.longitude);
  const hasCoords =
    body.latitude != null && body.longitude != null &&
    Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;

  const active = db
    .prepare(
      `SELECT COUNT(*) AS c FROM home_visits WHERE user_id = ? AND status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`
    )
    .get(userId, ...ACTIVE_STATUSES).c;
  if (active >= MAX_ACTIVE_PER_USER) {
    throw httpError(429, `You already have ${active} upcoming visits. Cancel or complete one before booking another.`);
  }

  const id = uuid();
  const ts = now();
  db.prepare(
    `INSERT INTO home_visits
     (id, reference_code, user_id, service_id, family_profile_id, patient_name, patient_phone, address, landmark, area,
      gps_address, latitude, longitude, scheduled_date, time_window, reason, status, payment_method, payment_status,
      amount_kobo, currency, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, 'unpaid', ?, ?, ?, ?)`
  ).run(
    id,
    makeReferenceCode(),
    userId,
    service.id,
    familyProfileId,
    patientName,
    patientPhone,
    address,
    cleanText(body.landmark, 200),
    cleanText(body.area, 120),
    cleanText(body.gpsAddress, 20)?.toUpperCase() || null,
    hasCoords ? lat : null,
    hasCoords ? lon : null,
    scheduledDate,
    timeWindow,
    cleanText(body.reason, 1000),
    paymentMethod,
    service.base_fee_kobo,
    service.currency || 'GHS',
    ts,
    ts
  );

  // Save the phone on the account if the user had none (helps WhatsApp linking too).
  if (!user.phone && !familyProfileId) {
    try {
      db.prepare(`UPDATE users SET phone = ?, updated_at = ? WHERE id = ? AND (phone IS NULL OR phone = '')`).run(
        patientPhone,
        ts,
        userId
      );
    } catch {
      /* phone already used by another account — ignore */
    }
  }

  notify(id, 'booked');
  return getVisit(id);
}

function listUserVisits(userId) {
  return getDb()
    .prepare(`${VISIT_SELECT} WHERE v.user_id = ? ORDER BY v.scheduled_date DESC, v.created_at DESC LIMIT 50`)
    .all(userId);
}

function cancelVisitByUser(userId, visitId, reason) {
  const v = getVisit(visitId);
  if (!v || v.user_id !== userId) throw httpError(404, 'Visit not found');
  if (!USER_CANCELLABLE.includes(v.status)) {
    throw httpError(400, 'This visit can no longer be cancelled in the app. Please call support.');
  }
  const paymentStatus = v.payment_status === 'paid' ? 'refund_due' : v.payment_status;
  getDb()
    .prepare(
      `UPDATE home_visits SET status = 'cancelled', payment_status = ?, cancel_reason = ?, updated_at = ? WHERE id = ?`
    )
    .run(paymentStatus, cleanText(reason, 300) || 'Cancelled by patient', now(), visitId);
  notify(visitId, 'cancelled');
  return getVisit(visitId);
}

// ---------- Payments (Paystack) ----------

function isPaystackSuccess(data) {
  const status = String(data?.status || '').toLowerCase();
  return status === 'success' || status === 'successful';
}

/** Idempotent — called from the webhook, the callback page and the app's "Confirm payment". */
function completeHomeVisitPayment(reference, paystackData) {
  const v = getVisitByPaystackReference(reference);
  if (!v) throw httpError(404, 'Home visit payment not found');
  if (v.payment_status === 'paid') return { visit: v, alreadyCompleted: true };
  if (!isPaystackSuccess(paystackData)) throw httpError(400, 'Payment was not successful');
  const paid = Number(paystackData?.amount) || 0;
  if (paid > 0 && paid < v.amount_kobo) throw httpError(400, 'Paid amount does not match the visit fee');
  getDb()
    .prepare(`UPDATE home_visits SET payment_status = 'paid', payment_method = 'paystack', updated_at = ? WHERE id = ?`)
    .run(now(), v.id);
  return { visit: getVisit(v.id), alreadyCompleted: false };
}

async function startHomeVisitPayment(userId, visitId, callbackUrl) {
  const { initializeTransaction, verifyTransaction, isConfigured } = require('./paystack');
  if (!isConfigured()) throw httpError(503, 'Online payment is not available. Choose pay at visit.');
  const v = getVisit(visitId);
  if (!v || v.user_id !== userId) throw httpError(404, 'Visit not found');
  if (v.payment_status === 'paid') throw httpError(400, 'This visit is already paid');
  if (!ACTIVE_STATUSES.includes(v.status)) throw httpError(400, 'This visit is no longer active');
  if (!v.amount_kobo) throw httpError(400, 'No amount due for this visit');

  // If an earlier checkout was already paid, record it instead of charging twice.
  if (v.paystack_reference) {
    try {
      const data = await verifyTransaction(v.paystack_reference);
      if (isPaystackSuccess(data)) {
        completeHomeVisitPayment(v.paystack_reference, data);
        throw httpError(400, 'This visit is already paid');
      }
    } catch (err) {
      if (err.status === 400 && /already paid/.test(err.message)) throw err;
      /* unpaid or unknown reference — start a fresh checkout */
    }
  }

  const reference = `HV_${crypto.randomBytes(12).toString('hex')}`;
  const email = v.user_email || `${userId}@ehealthaigh.com`;
  const init = await initializeTransaction({
    email,
    amountMinor: v.amount_kobo,
    currency: v.currency || 'GHS',
    reference,
    callbackUrl,
    metadata: {
      type: 'home_visit',
      user_id: userId,
      home_visit_id: v.id,
      custom_fields: [
        { display_name: 'Home visit', variable_name: 'home_visit', value: `${v.reference_code} · ${v.service_name}` },
      ],
    },
  });
  getDb()
    .prepare(
      `UPDATE home_visits SET paystack_reference = ?, paystack_url = ?, payment_status = 'pending', payment_method = 'paystack', updated_at = ? WHERE id = ?`
    )
    .run(reference, init.authorization_url || '', now(), v.id);
  return { authorizationUrl: init.authorization_url, reference, amountKobo: v.amount_kobo };
}

async function verifyHomeVisitPayment(userId, reference) {
  const { verifyTransaction } = require('./paystack');
  const v = getVisitByPaystackReference(reference);
  if (!v) throw httpError(404, 'Payment not found');
  if (v.user_id !== userId) throw httpError(403, 'Forbidden');
  if (v.payment_status === 'paid') return { visit: v, alreadyCompleted: true };
  const data = await verifyTransaction(reference);
  return completeHomeVisitPayment(reference, data);
}

/** "I've paid" button in the app: re-check the visit's latest Paystack checkout. */
async function checkVisitPayment(userId, visitId) {
  const v = getVisit(visitId);
  if (!v || v.user_id !== userId) throw httpError(404, 'Visit not found');
  if (v.payment_status === 'paid') return { visit: v, alreadyCompleted: true };
  if (!v.paystack_reference) throw httpError(400, 'No online payment has been started for this visit');
  return verifyHomeVisitPayment(userId, v.paystack_reference);
}

// ---------- Admin ----------

function listVisitsForAdmin({ status, q } = {}) {
  const where = [];
  const params = [];
  if (status === 'active') {
    where.push(`v.status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`);
    params.push(...ACTIVE_STATUSES);
  } else if (status && STATUSES.includes(status)) {
    where.push('v.status = ?');
    params.push(status);
  }
  if (q) {
    where.push(`(v.reference_code LIKE ? OR v.patient_name LIKE ? OR v.patient_phone LIKE ? OR v.area LIKE ? OR v.address LIKE ?)`);
    const like = `%${String(q).trim()}%`;
    params.push(like, like, like, like, like);
  }
  const sql = `${VISIT_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY CASE WHEN v.status IN ('requested') THEN 0 WHEN v.status IN ('confirmed','on_the_way','in_progress') THEN 1 ELSE 2 END,
             v.scheduled_date ASC, v.created_at DESC LIMIT 200`;
  const rows = getDb().prepare(sql).all(...params);
  const counts = {};
  for (const r of getDb().prepare(`SELECT status, COUNT(*) AS c FROM home_visits GROUP BY status`).all()) {
    counts[r.status] = r.c;
  }
  return { visits: rows.map(mapVisitForAdmin), counts };
}

function updateVisitByAdmin(visitId, body = {}) {
  const v = getVisit(visitId);
  if (!v) throw httpError(404, 'Visit not found');
  const sets = [];
  const params = [];
  const set = (col, val) => {
    sets.push(`${col} = ?`);
    params.push(val);
  };

  if (body.providerId !== undefined) {
    if (body.providerId) {
      const p = getDb()
        .prepare(`SELECT id FROM home_care_providers WHERE id = ? AND is_active = 1`)
        .get(String(body.providerId));
      if (!p) throw httpError(400, 'Health professional not found');
      set('provider_id', p.id);
    } else {
      set('provider_id', null);
    }
  }

  let nextStatus = v.status;
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) throw httpError(400, 'Invalid status');
    nextStatus = body.status;
  }
  const providerAfter = body.providerId !== undefined ? body.providerId || null : v.provider_id;
  if (['confirmed', 'on_the_way', 'in_progress', 'completed'].includes(nextStatus) && !providerAfter) {
    throw httpError(400, 'Assign a health professional before confirming the visit');
  }
  if (nextStatus !== v.status) {
    set('status', nextStatus);
    if (nextStatus === 'completed') set('completed_at', now());
    if (nextStatus === 'cancelled' && v.payment_status === 'paid' && body.paymentStatus === undefined) {
      set('payment_status', 'refund_due');
    }
  }

  if (body.scheduledDate !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.scheduledDate))) throw httpError(400, 'Invalid date');
    set('scheduled_date', body.scheduledDate);
  }
  if (body.timeWindow !== undefined) {
    if (!TIME_WINDOWS[body.timeWindow]) throw httpError(400, 'Invalid time window');
    set('time_window', body.timeWindow);
  }
  if (body.amountKobo !== undefined) {
    const amount = Math.round(Number(body.amountKobo));
    if (!Number.isFinite(amount) || amount < 0) throw httpError(400, 'Invalid amount');
    if (v.payment_status === 'paid' && amount !== v.amount_kobo) {
      throw httpError(400, 'This visit is already paid; the amount cannot change');
    }
    set('amount_kobo', amount);
  }
  if (body.paymentStatus !== undefined) {
    if (!PAYMENT_STATUSES.includes(body.paymentStatus)) throw httpError(400, 'Invalid payment status');
    set('payment_status', body.paymentStatus);
  }
  if (body.adminNotes !== undefined) set('admin_notes', cleanText(body.adminNotes, 2000));
  if (body.visitSummary !== undefined) set('visit_summary', cleanText(body.visitSummary, 2000));
  if (body.cancelReason !== undefined) set('cancel_reason', cleanText(body.cancelReason, 300));

  if (!sets.length) return getVisit(visitId);
  set('updated_at', now());
  params.push(visitId);
  getDb().prepare(`UPDATE home_visits SET ${sets.join(', ')} WHERE id = ?`).run(...params);

  const providerChanged = body.providerId !== undefined && (body.providerId || null) !== v.provider_id;
  if (nextStatus !== v.status) {
    if (['confirmed', 'on_the_way', 'completed', 'cancelled'].includes(nextStatus)) notify(visitId, nextStatus);
  } else if (providerChanged && nextStatus === 'confirmed') {
    notify(visitId, 'confirmed');
  }
  return getVisit(visitId);
}

module.exports = {
  STATUSES,
  ACTIVE_STATUSES,
  TIME_WINDOWS,
  STATUS_LABELS,
  PAYMENT_STATUSES,
  mapService,
  mapProvider,
  mapVisitForUser,
  mapVisitForAdmin,
  listActiveServices,
  createVisit,
  listUserVisits,
  cancelVisitByUser,
  getVisit,
  startHomeVisitPayment,
  verifyHomeVisitPayment,
  checkVisitPayment,
  completeHomeVisitPayment,
  listVisitsForAdmin,
  updateVisitByAdmin,
  cleanText,
  cleanPhone,
  todayIso,
};
