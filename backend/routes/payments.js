const express = require('express');
const { db } = require('../db');
const crypto = require('crypto');
const { requireUserAuth } = require('../middleware/userAuth');
const { initializeTransaction, verifyWebhookSignature, isConfigured } = require('../services/paystack');
const {
  getActivePackages,
  getPackageById,
  createPendingPayment,
  verifyAndComplete,
  getPaymentByReference,
} = require('../services/payments');
const { formatPrice } = require('../services/packages');

const router = express.Router();

const { buildPaymentCallbackUrl: buildCallbackUrl } = require('../services/paymentCallback');

router.get('/packages', requireUserAuth, async (req, res) => {
  const packages = (await getActivePackages()).map((p) => ({
    id: p.id,
    name: p.name,
    points: p.points,
    amountMinor: p.amount_kobo,
    priceMajor: p.amount_kobo / 100,
    amountDisplay: formatPrice(p.amount_kobo, p.currency),
    currency: p.currency,
    description: p.description,
  }));
  res.json({ packages, paystackEnabled: isConfigured() });
});

router.post('/initialize', requireUserAuth, async (req, res) => {
  try {
    if (!isConfigured()) {
      return res.status(503).json({ error: { message: 'Payments are not configured' } });
    }

    const { packageId } = req.body || {};
    const pkg = await getPackageById(packageId);
    if (!pkg) {
      return res.status(400).json({ error: { message: 'Invalid point package' } });
    }

    const user = await db.get('SELECT email FROM users WHERE id = ?', req.userId);
    if (!user?.email) {
      return res.status(400).json({ error: { message: 'User email required for payment' } });
    }

    const reference = `EH_${crypto.randomBytes(12).toString('hex')}`;
    await createPendingPayment(req.userId, pkg, reference);

    const init = await initializeTransaction({
      email: user.email,
      amountMinor: pkg.amount_kobo,
      currency: pkg.currency || 'GHS',
      reference,
      callbackUrl: buildCallbackUrl(req),
      metadata: {
        user_id: req.userId,
        package_id: pkg.id,
        points: pkg.points,
        custom_fields: [
          { display_name: 'Package', variable_name: 'package', value: pkg.name },
          { display_name: 'Points', variable_name: 'points', value: String(pkg.points) },
        ],
      },
    });

    res.json({
      authorizationUrl: init.authorization_url,
      accessCode: init.access_code,
      reference,
      amountKobo: pkg.amount_kobo,
      points: pkg.points,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: { message: e.message } });
  }
});

router.get('/verify/:reference', requireUserAuth, async (req, res) => {
  try {
    const { reference } = req.params;
    const payment = await getPaymentByReference(reference);
    if (!payment) {
      return res.status(404).json({ error: { message: 'Payment not found' } });
    }
    if (payment.user_id !== req.userId) {
      return res.status(403).json({ error: { message: 'Forbidden' } });
    }

    let result;
    try {
      result = await verifyAndComplete(reference);
    } catch (e) {
      // Paystack does not know this payment (e.g. started with test keys, checked with live keys):
      // it can never be paid, so stop the app waiting for it.
      if (/not found/i.test(e.message || '') && payment.status === 'pending') {
        await db.run(`UPDATE payments SET status = 'failed', completed_at = ? WHERE paystack_reference = ? AND status = 'pending'`, new Date().toISOString(), reference);
        return res.status(410).json({ error: { message: 'This payment was not found at Paystack. Please buy again.', code: 'PAYMENT_GONE' } });
      }
      throw e;
    }
    res.json({
      success: true,
      pointsAdded: result.points,
      balance: result.balance,
      alreadyCompleted: result.alreadyCompleted,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: { message: e.message, code: e.code } });
  }
});

/** Webhook handler — mount with express.raw() */
async function paystackWebhookHandler(req, res) {
  try {
    const signature = req.get('x-paystack-signature');
    const rawBody = req.body;
    if (!Buffer.isBuffer(rawBody)) {
      return res.status(400).send('Invalid body');
    }
    if (!verifyWebhookSignature(rawBody, signature)) {
      return res.status(401).send('Invalid signature');
    }

    const event = JSON.parse(rawBody.toString('utf8'));
    if (event.event === 'charge.success') {
      const reference = event.data?.reference;
      if (reference && String(reference).startsWith('HV_')) {
        try {
          const { completeHomeVisitPayment } = require('../services/homeVisits');
          const result = await completeHomeVisitPayment(reference, event.data);
          console.log(`Paystack webhook: home visit ${result.visit?.reference_code} paid (ref ${reference})`);
        } catch (hvErr) {
          console.error(`Paystack webhook home visit failed ref=${reference}:`, hvErr.message);
        }
      } else if (reference && /^(pwa|wa)_del_/.test(String(reference))) {
        try {
          const { completeMedicinePayment } = require('../services/adminPayments');
          const result = await completeMedicinePayment(reference, event.data);
          console.log(`Paystack webhook: medicine order paid (ref ${reference}, alreadyCompleted=${result.alreadyCompleted})`);
        } catch (delErr) {
          console.error(`Paystack webhook medicine order failed ref=${reference}:`, delErr.message);
        }
      } else if (reference) {
        const { completePayment } = require('../services/payments');
        try {
          const result = await completePayment(reference, event.data);
          console.log(
            `Paystack webhook credited ${result.points} pts (ref ${reference}, alreadyCompleted=${result.alreadyCompleted})`
          );
        } catch (creditErr) {
          console.error(`Paystack webhook credit failed ref=${reference}:`, creditErr.message);
        }
      }
    }
    res.status(200).send('OK');
  } catch (e) {
    console.error('Paystack webhook error:', e);
    res.status(500).send('Error');
  }
}

module.exports = router;
module.exports.paystackWebhookHandler = paystackWebhookHandler;
