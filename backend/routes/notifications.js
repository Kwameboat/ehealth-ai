/** Notifications for the signed-in person — mounted at /api/notifications. See services/notifications.js. */
const express = require('express');
const { requireUserAuth } = require('../middleware/userAuth');
const { ensureRouteDatabase } = require('../middleware/requestDb');
const notifications = require('../services/notifications');

const router = express.Router();
router.use((req, res, next) => ensureRouteDatabase(req, res, next, 15_000));
router.use(requireUserAuth);

function fail(res, e) {
  if (!e.status || e.status >= 500) console.error('[notifications]', e);
  res.status(e.status || 500).json({ error: { message: e.message || 'Request failed' } });
}

router.get('/', (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    res.setHeader('Cache-Control', 'no-store');
    res.json(notifications.listForUser(req.userId, { limit }));
  } catch (e) {
    fail(res, e);
  }
});

/** Keys this device needs to sign up for push alerts. */
router.get('/config', (req, res) => {
  try {
    res.json(notifications.clientConfig());
  } catch (e) {
    fail(res, e);
  }
});

router.post('/devices', (req, res) => {
  try {
    const { kind, token, label } = req.body || {};
    notifications.registerDevice(req.userId, { kind, token, label });
    res.status(201).json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});

router.delete('/devices', (req, res) => {
  try {
    notifications.removeDevice(req.userId, (req.body || {}).token);
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/read-all', (req, res) => {
  try {
    notifications.markAllRead(req.userId);
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/:id/read', (req, res) => {
  try {
    notifications.markRead(req.userId, req.params.id);
    res.json({ ok: true });
  } catch (e) {
    fail(res, e);
  }
});

/** Opened: stops the ringing on every device of this person. */
router.post('/:id/ack', (req, res) => {
  try {
    res.json({ ok: true, notification: notifications.acknowledge(req.userId, req.params.id) });
  } catch (e) {
    fail(res, e);
  }
});

module.exports = router;
