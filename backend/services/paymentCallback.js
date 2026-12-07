/**
 * Paystack return URL. PAYSTACK_CALLBACK_URL may be set either to the site root
 * (https://example.com) or to the full page (https://example.com/payment/callback.html);
 * both produce the same result.
 */
function buildPaymentCallbackUrl(req) {
  // Send the payer back to the address they are actually using (e.g. the Coolify
  // address), unless PAYSTACK_CALLBACK_URL is set on purpose.
  const fromRequest = req && req.get('host') ? `${req.protocol}://${req.get('host')}` : '';
  const base = String(
    process.env.PAYSTACK_CALLBACK_URL || fromRequest || process.env.PUBLIC_APP_URL || 'https://www.ehealthaigh.com'
  )
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/payment\/callback\.html$/i, '');
  return `${base}/payment/callback.html`;
}

module.exports = { buildPaymentCallbackUrl };
