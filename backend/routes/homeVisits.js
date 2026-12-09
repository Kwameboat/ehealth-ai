/** Patient-facing home visit booking API — mounted at /api/home-visits */
const express = require('express');
const { requireUserAuth } = require('../middleware/userAuth');
const { isConfigured: paystackConfigured } = require('../services/paystack');
const { buildPaymentCallbackUrl } = require('../services/paymentCallback');
const hv = require('../services/homeVisits');

const router = express.Router();
router.use(requireUserAuth);

function fail(res, e) {
  if (!e.status || e.status >= 500) console.error('[home-visits]', e);
  res.status(e.status || 500).json({ error: { message: e.message || 'Request failed' } });
}

router.get('/services', async (req, res) => {
  try {
    res.json({
      services: await hv.listActiveServices(),
      timeWindows: Object.entries(hv.TIME_WINDOWS).map(([id, label]) => ({ id, label })),
      onlinePayment: paystackConfigured(),
      today: hv.todayIso(),
    });
  } catch (e) {
    fail(res, e);
  }
});

router.get('/mine', async (req, res) => {
  try {
    res.json({ visits: (await hv.listUserVisits(req.userId)).map(hv.mapVisitForUser) });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/', async (req, res) => {
  try {
    const wantsOnline = req.body?.paymentMethod === 'paystack' && paystackConfigured();
    const visit = await hv.createVisit(req.userId, { ...req.body, paymentMethod: wantsOnline ? 'paystack' : 'pay_on_visit' });
    let payment = null;
    if (wantsOnline && visit.amount_kobo > 0) {
      try {
        payment = await hv.startHomeVisitPayment(req.userId, visit.id, buildPaymentCallbackUrl(req));
      } catch (payErr) {
        // Booking stands; the patient can retry payment from "My visits" or pay at the visit.
        payment = { error: payErr.message };
      }
    }
    res.status(201).json({ visit: hv.mapVisitForUser(await hv.getVisit(visit.id)), payment });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/:id/cancel', async (req, res) => {
  try {
    const visit = await hv.cancelVisitByUser(req.userId, req.params.id, req.body?.reason);
    res.json({ visit: hv.mapVisitForUser(visit) });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/:id/pay', async (req, res) => {
  try {
    const payment = await hv.startHomeVisitPayment(req.userId, req.params.id, buildPaymentCallbackUrl(req));
    res.json({ payment });
  } catch (e) {
    fail(res, e);
  }
});

router.post('/:id/check-payment', async (req, res) => {
  try {
    const { visit, alreadyCompleted } = await hv.checkVisitPayment(req.userId, req.params.id);
    res.json({ success: true, alreadyCompleted, visit: hv.mapVisitForUser(visit) });
  } catch (e) {
    fail(res, e);
  }
});

router.get('/verify/:reference', async (req, res) => {
  try {
    const { visit, alreadyCompleted } = await hv.verifyHomeVisitPayment(req.userId, req.params.reference);
    res.json({ success: true, alreadyCompleted, visit: hv.mapVisitForUser(visit) });
  } catch (e) {
    fail(res, e);
  }
});

module.exports = router;
