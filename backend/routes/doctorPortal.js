/** Doctor dashboard API, mounted at /api/doctor. Only accounts linked to an active doctor. */
const express = require('express');
const { db } = require('../db');
const { now } = require('../db/init');
const { requireUserAuth } = require('../middleware/userAuth');
const { getDoctorForUser } = require('../services/doctorAccounts');
const { createCallLink, callWindow } = require('../services/videoCall');

const router = express.Router();
router.use(requireUserAuth);
router.use(async (req, res, next) => {
  try {
    const doctor = await getDoctorForUser(req.userId);
    if (!doctor) {
      return res.status(403).json({ error: { message: 'This account is not a doctor account', code: 'NOT_DOCTOR' } });
    }
    if (!doctor.is_active) {
      return res.status(403).json({ error: { message: 'Your doctor account is inactive. Contact eHealth AI admin.', code: 'DOCTOR_INACTIVE' } });
    }
    req.doctor = doctor;
    next();
  } catch (e) {
    next(e);
  }
});

function fail(res, e) {
  if (!e.status || e.status >= 500) console.error('[doctor]', e);
  res.status(e.status || 500).json({ error: { message: e.message || 'Request failed', code: e.code } });
}

function mapForDoctor(c) {
  const w = callWindow(c);
  return {
    id: c.id,
    patientName: c.patient_name || 'Patient',
    patientPhone: c.patient_phone || null,
    scheduledAt: c.scheduled_at,
    durationMin: c.duration_min,
    status: c.status,
    chiefComplaint: c.chief_complaint,
    notes: c.notes,
    callOpensAt: new Date(w.opensAt).toISOString(),
    callClosesAt: new Date(w.closesAt).toISOString(),
    callStartedAt: c.call_started_at || null,
    callEndedAt: c.call_ended_at || null,
  };
}

router.get('/me', async (req, res) => {
  try {
    const d = req.doctor;
    const today = new Date().toISOString().slice(0, 10);
    const stats = await db.get(
      `SELECT
         SUM(CASE WHEN status IN ('pending','confirmed','scheduled') THEN 1 ELSE 0 END) AS upcoming,
         SUM(CASE WHEN status IN ('pending','confirmed','scheduled') AND substr(scheduled_at, 1, 10) = ? THEN 1 ELSE 0 END) AS today,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
       FROM consultations WHERE doctor_id = ?`,
      today, d.id
    );
    res.json({
      doctor: { id: d.id, fullName: d.full_name, specialty: d.specialty, hospitalAffiliation: d.hospital_affiliation },
      stats: { upcoming: Number(stats?.upcoming) || 0, today: Number(stats?.today) || 0, completed: Number(stats?.completed) || 0 },
    });
  } catch (e) {
    fail(res, e);
  }
});

router.get('/consultations', async (req, res) => {
  try {
    const past = req.query.scope === 'past';
    // Upcoming also keeps calls from the last few hours, so a running call stays on screen.
    const cutoff = new Date(Date.now() - 6 * 3600 * 1000).toISOString();
    const rows = past
      ? await db.all(
          `SELECT c.*, u.full_name AS patient_name, u.phone AS patient_phone
             FROM consultations c JOIN users u ON u.id = c.user_id
            WHERE c.doctor_id = ? AND (c.status NOT IN ('pending','confirmed','scheduled') OR c.scheduled_at < ?)
            ORDER BY c.scheduled_at DESC LIMIT 100`,
          req.doctor.id, cutoff
        )
      : await db.all(
          `SELECT c.*, u.full_name AS patient_name, u.phone AS patient_phone
             FROM consultations c JOIN users u ON u.id = c.user_id
            WHERE c.doctor_id = ? AND c.status IN ('pending','confirmed','scheduled') AND c.scheduled_at >= ?
            ORDER BY c.scheduled_at ASC LIMIT 100`,
          req.doctor.id, cutoff
        );
    res.json({ consultations: rows.map(mapForDoctor) });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/consultations/:id/call', async (req, res) => {
  try {
    const { callPath } = await createCallLink(req.params.id, { userId: req.userId, role: 'doctor' });
    res.json({ callPath });
  } catch (e) {
    fail(res, e);
  }
});

/** Doctor marks the consultation completed or no-show, with optional private notes. */
router.post('/consultations/:id/status', async (req, res) => {
  try {
    const { status, notes } = req.body || {};
    if (!['completed', 'no_show'].includes(status)) {
      return res.status(400).json({ error: { message: 'Status must be completed or no_show' } });
    }
    const row = await db.get(`SELECT * FROM consultations WHERE id = ? AND doctor_id = ?`, req.params.id, req.doctor.id);
    if (!row) return res.status(404).json({ error: { message: 'Consultation not found' } });
    if (row.status === 'cancelled') return res.status(400).json({ error: { message: 'This consultation was cancelled' } });
    const ts = now();
    await db.run(
      `UPDATE consultations SET status = ?, notes = COALESCE(?, notes), call_ended_at = COALESCE(call_ended_at, ?), updated_at = ? WHERE id = ?`,
      status, notes != null ? String(notes).slice(0, 4000) : null, row.call_started_at ? ts : null, ts, row.id
    );
    res.json({ success: true });
  } catch (e) {
    fail(res, e);
  }
});

module.exports = router;
