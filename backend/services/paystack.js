const crypto = require('crypto');
const { getPaystackSecretKey } = require('./settings');

const PAYSTACK_BASE = 'https://api.paystack.co';

async function paystackRequest(path, options = {}) {
  const secret = getPaystackSecretKey();
  if (!secret) {
    const err = new Error('Paystack is not configured. Add keys in Admin → Settings & Keys.');
    err.status = 503;
    throw err;
  }
  // Every Paystack API call is counted on Admin → Dashboard (e.g. "transaction verify").
  const startedAt = Date.now();
  const kind = path.split('?')[0].split('/').filter(Boolean).slice(0, 2).join(' ') || 'request';
  const track = (ok, status, detail) =>
    require('./apiUsage').recordApiCall('paystack', { kind, ok, status, latencyMs: Date.now() - startedAt, detail });
  let res;
  let data;
  try {
    res = await fetch(`${PAYSTACK_BASE}${path}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${secret}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    data = await res.json();
  } catch (err) {
    track(false, res?.status || 0, err.message);
    throw err;
  }
  track(!!data.status, res.status, data.status ? '' : data.message);
  if (!data.status) {
    const err = new Error(data.message || 'Paystack request failed');
    err.status = 400;
    throw err;
  }
  return data;
}

async function initializeTransaction({ email, amountMinor, currency, reference, callbackUrl, metadata }) {
  const body = {
    email,
    amount: amountMinor,
    reference,
    callback_url: callbackUrl,
    metadata,
  };
  if (currency && currency !== 'NGN') {
    body.currency = currency;
  }
  const data = await paystackRequest('/transaction/initialize', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return data.data;
}

async function verifyTransaction(reference) {
  const data = await paystackRequest(`/transaction/verify/${encodeURIComponent(reference)}`);
  return data.data;
}

function verifyWebhookSignature(rawBody, signature) {
  const secret = getPaystackSecretKey();
  if (!secret || !signature) return false;
  const hash = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  return hash === signature;
}

function isConfigured() {
  return !!getPaystackSecretKey();
}

module.exports = {
  initializeTransaction,
  verifyTransaction,
  verifyWebhookSignature,
  isConfigured,
};
