import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApiAuthHeadersAsync } from './apiAuth';
import { getApiUrl } from './appConfig';

export const PENDING_REF_KEY = 'ehealth_pending_payment_ref';
// An unfinished payment is forgotten after this long (the person closed Paystack, or never paid).
const PENDING_MAX_AGE_MS = 2 * 60 * 60 * 1000;

function getApiBase() {
  return getApiUrl();
}

async function request(path, options = {}) {
  const apiBase = getApiBase();
  if (!apiBase) throw new Error('Backend not configured');

  const response = await fetch(`${apiBase}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(await getApiAuthHeadersAsync()),
      ...(options.headers || {}),
    },
    body: options.body,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data?.error?.message || 'Request failed');
    err.code = data?.error?.code;
    err.status = response.status;
    throw err;
  }
  return data;
}

export async function fetchPointPackages() {
  return request('/api/payments/packages', { method: 'GET' });
}

export async function initializePayment(packageId) {
  const data = await request('/api/payments/initialize', {
    method: 'POST',
    body: JSON.stringify({ packageId }),
  });
  await savePendingPaymentReference(data.reference);
  return data;
}

/** Remembers the payment being made, with when it started (older app pages saved just the reference). */
export async function savePendingPaymentReference(reference) {
  await AsyncStorage.setItem(PENDING_REF_KEY, JSON.stringify({ ref: reference, at: Date.now() }));
}

export async function clearPendingPayment() {
  await AsyncStorage.removeItem(PENDING_REF_KEY);
}

/** A failed check that will never succeed: the payment failed, or Paystack does not know it. */
function isFinalVerifyError(err) {
  return [403, 404, 410].includes(err.status) || err.code === 'PAYMENT_FAILED' || err.code === 'PAYMENT_GONE';
}

export async function verifyPayment(reference) {
  const ref = reference || (await getPendingPaymentReference());
  if (!ref) throw new Error('No payment reference found');
  let data;
  try {
    data = await request(`/api/payments/verify/${encodeURIComponent(ref)}`, { method: 'GET' });
  } catch (err) {
    if (isFinalVerifyError(err)) {
      err.final = true;
      await clearPendingPayment();
    }
    throw err;
  }
  await clearPendingPayment();
  return data;
}

export async function getPendingPaymentReference() {
  const raw = await AsyncStorage.getItem(PENDING_REF_KEY);
  if (!raw) return null;
  let entry = null;
  try {
    entry = raw.trim().startsWith('{') ? JSON.parse(raw) : null;
  } catch {
    entry = null;
  }
  if (!entry || !entry.ref) {
    // Saved by an older page (just the reference): start its clock now.
    await savePendingPaymentReference(raw);
    return raw;
  }
  if (Date.now() - Number(entry.at || 0) > PENDING_MAX_AGE_MS) {
    await clearPendingPayment();
    return null;
  }
  return entry.ref;
}
