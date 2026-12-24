const { uuid, now } = require('../db/init');
const { db } = require('../db');
const { creditPoints } = require('./points');
const { verifyTransaction } = require('./paystack');

async function getActivePackages() {
  return await db.all(`SELECT id, name, points, amount_kobo, currency, description
       FROM point_packages WHERE is_active = 1 ORDER BY sort_order ASC, amount_kobo ASC`);
}

async function getPackageById(id) {
  return await db.get('SELECT * FROM point_packages WHERE id = ? AND is_active = 1', id);
}

async function createPendingPayment(userId, pkg, reference) {
  const id = uuid();
  await db.run(`INSERT INTO payments (id, user_id, package_id, paystack_reference, amount_kobo, currency, points_to_credit, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`, id, userId, pkg.id, reference, pkg.amount_kobo, pkg.currency || 'NGN', pkg.points, now());
  return id;
}

async function getPaymentByReference(reference) {
  return await db.get('SELECT * FROM payments WHERE paystack_reference = ?', reference);
}

function isPaystackSuccess(paystackData) {
  const status = String(paystackData?.status || '').toLowerCase();
  return status === 'success' || status === 'successful';
}

function paystackPaidAmount(paystackData) {
  const amount = Number(paystackData?.amount);
  return Number.isFinite(amount) ? amount : 0;
}

async function completePayment(reference, paystackData) {
  const payment = await getPaymentByReference(reference);
  if (!payment) {
    const err = new Error('Payment record not found');
    err.status = 404;
    throw err;
  }

  if (payment.status === 'success') {
    const user = await db.get('SELECT points_balance FROM users WHERE id = ?', payment.user_id);
    return { alreadyCompleted: true, balance: user?.points_balance ?? 0, points: payment.points_to_credit };
  }

  if (!isPaystackSuccess(paystackData)) {
    // The app checks every few seconds while the person is still paying (Paystack says
    // "ongoing", "pending", "abandoned"...): only a real failure is saved as failed.
    const status = String(paystackData?.status || '').toLowerCase();
    if (status === 'failed' || status === 'reversed') {
      await db.run(`UPDATE payments SET status = 'failed', paystack_response = ?, completed_at = ? WHERE paystack_reference = ? AND status = 'pending'`, JSON.stringify(paystackData), now(), reference);
      const err = new Error('Payment was not successful');
      err.status = 400;
      err.code = 'PAYMENT_FAILED';
      throw err;
    }
    const err = new Error('Payment not completed yet');
    err.status = 409;
    err.code = 'PAYMENT_PENDING';
    throw err;
  }

  const paidAmount = paystackPaidAmount(paystackData);
  if (paidAmount > 0 && paidAmount < payment.amount_kobo) {
    const err = new Error('Paid amount does not match package');
    err.status = 400;
    throw err;
  }

  // Claim the payment first, in one statement: when Paystack's webhook and the app's
  // verify call arrive together, only one of them credits the points.
  const claim = await db.run(`UPDATE payments SET status = 'success', paystack_response = ?, completed_at = ? WHERE paystack_reference = ? AND status <> 'success'`, JSON.stringify(paystackData), now(), reference);
  if (!claim.changes) {
    const user = await db.get('SELECT points_balance FROM users WHERE id = ?', payment.user_id);
    return { alreadyCompleted: true, balance: user?.points_balance ?? 0, points: payment.points_to_credit };
  }
  await require('./revenue').recordReceipt('points', reference, paystackData);
  let result;
  try {
    result = await creditPoints(
      payment.user_id,
      payment.points_to_credit,
      'purchase',
      `Paystack purchase: ${reference}`
    );
  } catch (err) {
    await db.run(`UPDATE payments SET status = 'pending', completed_at = NULL WHERE paystack_reference = ?`, reference);
    throw err;
  }

  return {
    alreadyCompleted: false,
    balance: result.balance,
    points: payment.points_to_credit,
  };
}

async function verifyAndComplete(reference) {
  const paystackData = await verifyTransaction(reference);
  return await completePayment(reference, paystackData);
}

module.exports = {
  getActivePackages,
  getPackageById,
  createPendingPayment,
  getPaymentByReference,
  completePayment,
  verifyAndComplete,
};
