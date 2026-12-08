/**
 * Phone numbers are stored as digits with the country code, no "+" (e.g. 233241234567),
 * the same form WhatsApp uses. Ghanaian local numbers (024 123 4567) get 233 added.
 */
const GH = '233';

function normalizePhone(input) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  const international = raw.startsWith('+') || raw.startsWith('00');
  if (!international) {
    if (digits.length === 10 && digits.startsWith('0')) digits = GH + digits.slice(1);
    else if (digits.length === 9 && !digits.startsWith('0')) digits = GH + digits;
  }
  if (digits.startsWith(GH)) {
    // Ghana: 233 + 9 digits, mobiles start 2 or 5, landlines 3.
    if (digits.startsWith(`${GH}0`)) digits = GH + digits.slice(4);
    return /^233[235]\d{8}$/.test(digits) ? digits : null;
  }
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

/** Short device description sent by the app, e.g. "Samsung SM-A155F · Android 14 · Chrome". */
function cleanDevice(v) {
  const s = String(v || '').replace(/[\u0000-\u001f<>]/g, '').trim();
  return s ? s.slice(0, 120) : null;
}

module.exports = { normalizePhone, cleanDevice };
