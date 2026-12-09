/**
 * Text messages (SMS) to Ghanaian phones, for password reset codes.
 *
 * Providers (set in Coolify → Environment Variables, never in the code):
 *   Arkesel   SMS_PROVIDER=arkesel  ARKESEL_API_KEY=…
 *   Hubtel    SMS_PROVIDER=hubtel   HUBTEL_CLIENT_ID=…  HUBTEL_CLIENT_SECRET=…
 *   SMS_SENDER_ID   the name shown as sender (max 11 letters, registered with the provider),
 *                   default "eHealthAI".
 * SMS_PROVIDER can be left out: it is picked from whichever keys are set.
 *
 * sendText() falls back to WhatsApp (when connected in Admin → WhatsApp) if no SMS
 * provider is set up or the SMS fails.
 */

const TIMEOUT_MS = 15_000;

function env(name) {
  return String(process.env[name] || '').trim();
}

function smsProvider() {
  const chosen = env('SMS_PROVIDER').toLowerCase();
  if (chosen === 'arkesel' && env('ARKESEL_API_KEY')) return 'arkesel';
  if (chosen === 'hubtel' && env('HUBTEL_CLIENT_ID') && env('HUBTEL_CLIENT_SECRET')) return 'hubtel';
  if (chosen && chosen !== 'arkesel' && chosen !== 'hubtel') return null;
  if (env('ARKESEL_API_KEY')) return 'arkesel';
  if (env('HUBTEL_CLIENT_ID') && env('HUBTEL_CLIENT_SECRET')) return 'hubtel';
  return null;
}

function senderId() {
  return (env('SMS_SENDER_ID') || 'eHealthAI').replace(/[^A-Za-z0-9 ]/g, '').slice(0, 11) || 'eHealthAI';
}

async function withTimeout(url, opts) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

/** phone: digits with country code (233241234567). Every attempt is counted on Admin → Dashboard. */
async function sendSms(phone, message) {
  const startedAt = Date.now();
  const r = await sendSmsRaw(phone, message);
  if (r.provider) {
    require('./apiUsage').recordApiCall('sms', {
      kind: r.provider,
      ok: r.ok,
      status: r.httpStatus,
      units: 1,
      // Hubtel reports a rate for each message it accepts; Arkesel's send reply has no price.
      cost: r.rate,
      currency: r.rate != null ? 'Hubtel rate' : null,
      latencyMs: Date.now() - startedAt,
      detail: r.ok ? `${message.length} characters` : r.error,
    });
  }
  const { httpStatus, rate, ...result } = r;
  return result;
}

async function sendSmsRaw(phone, message) {
  const provider = smsProvider();
  if (!provider) return { ok: false, error: 'No SMS provider set up' };
  try {
    if (provider === 'arkesel') {
      const base = env('ARKESEL_API_URL') || 'https://sms.arkesel.com/api/v2/sms/send';
      const r = await withTimeout(base, {
        method: 'POST',
        headers: { 'api-key': env('ARKESEL_API_KEY'), 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ sender: senderId(), message, recipients: [phone] }),
      });
      const body = await r.json().catch(() => ({}));
      if (r.ok && String(body.status || '').toLowerCase() === 'success') return { ok: true, provider, httpStatus: r.status };
      return { ok: false, provider, httpStatus: r.status, error: body.message || `Arkesel HTTP ${r.status}` };
    }
    const base = env('HUBTEL_API_URL') || 'https://smsc.hubtel.com/v1/messages/send';
    const q = new URLSearchParams({
      clientid: env('HUBTEL_CLIENT_ID'),
      clientsecret: env('HUBTEL_CLIENT_SECRET'),
      from: senderId(),
      to: phone,
      content: message,
    });
    const r = await withTimeout(`${base}?${q}`, { method: 'GET', headers: { Accept: 'application/json' } });
    const body = await r.json().catch(() => ({}));
    // Hubtel answers 200/201 with status 0 when the message is accepted.
    if (r.ok && (body.status === 0 || body.Status === 0 || body.messageId || body.MessageId)) {
      const rate = Number(body.rate ?? body.Rate);
      return { ok: true, provider, httpStatus: r.status, rate: Number.isFinite(rate) ? rate : null };
    }
    return { ok: false, provider, httpStatus: r.status, error: body.message || body.Message || `Hubtel HTTP ${r.status}` };
  } catch (err) {
    return { ok: false, provider, error: err.name === 'AbortError' ? 'SMS provider did not answer' : err.message };
  }
}

function whatsappConfig() {
  try {
    const bridge = require('../routes/whatsapp-bridge');
    const mod = bridge.loadWhatsAppModule();
    if (!mod?.sendTextMessage || !mod.getWhatsAppConfig) return null;
    const config = mod.getWhatsAppConfig(bridge.buildDeps());
    if (!config.enabled || !config.baseUrl || !config.apiKey || !config.instanceName) return null;
    return { mod, config };
  } catch {
    return null;
  }
}

async function sendWhatsAppText(phone, message) {
  const wa = whatsappConfig();
  if (!wa) return { ok: false, error: 'WhatsApp not connected' };
  try {
    const r = await wa.mod.sendTextMessage(wa.config, wa.mod.normalizePhone(phone), message);
    return r?.ok ? { ok: true, provider: 'whatsapp' } : { ok: false, error: r?.error || 'WhatsApp send failed' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Which ways a code can reach a phone right now. */
function textChannels() {
  const list = [];
  if (smsProvider()) list.push('sms');
  if (whatsappConfig()) list.push('whatsapp');
  return list;
}

/** SMS first, then WhatsApp. Resolves { ok, channel, error }. */
async function sendText(phone, message) {
  const errors = [];
  if (smsProvider()) {
    const r = await sendSms(phone, message);
    if (r.ok) return { ok: true, channel: 'sms' };
    errors.push(r.error);
    console.warn('[sms] send failed:', r.error);
  }
  const w = await sendWhatsAppText(phone, message);
  if (w.ok) return { ok: true, channel: 'whatsapp' };
  if (whatsappConfig()) errors.push(w.error);
  return { ok: false, channel: null, error: errors.join('; ') || 'No SMS or WhatsApp set up' };
}

module.exports = { sendSms, sendText, smsProvider, textChannels };
