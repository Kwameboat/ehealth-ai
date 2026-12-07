/**
 * Paystack return URL. PAYSTACK_CALLBACK_URL may be set either to the site root
 * (https://example.com) or to the full page (https://example.com/payment/callback.html);
 * both produce the same result.
 */
function buildPaymentCallbackUrl(req) {
  const fallback = req ? `${req.protocol}://${req.get('host')}` : 'https://www.ehealthaigh.com';
  const base = String(process.env.PAYSTACK_CALLBACK_URL || process.env.PUBLIC_APP_URL || fallback)
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/payment\/callback\.html$/i, '');
  return `${base}/payment/callback.html`;
}

module.exports = { buildPaymentCallbackUrl };
