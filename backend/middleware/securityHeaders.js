/** Standard protective headers for every response (what the "helmet" package sets, kept small). */
module.exports = function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  // Camera (photos), microphone (voice) and location (nearby care) are used by the app itself.
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=(self), payment=(self)');
  const proto = (req.get('x-forwarded-proto') || '').split(',')[0].trim();
  if (proto === 'https' || req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
  next();
};
