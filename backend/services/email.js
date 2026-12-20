/**
 * Email, for password reset codes.
 *
 * Set up in Coolify → Environment Variables (never in the code). Either:
 *   SMTP (Gmail, Zoho, Brevo, Mailgun, your own mail server…)
 *     SMTP_HOST=smtp.gmail.com  SMTP_PORT=587  SMTP_USER=…  SMTP_PASS=…
 *     SMTP_SECURE=true for port 465 (picked automatically when SMTP_PORT=465)
 *   or Resend (https://resend.com, sends over HTTPS)
 *     RESEND_API_KEY=…
 * and in both cases
 *   EMAIL_FROM   who the email is from, e.g. "eHealth AI <no-reply@yourdomain.com>".
 *                Defaults to SMTP_USER. With Resend it must be on a domain verified there.
 */

const TIMEOUT_MS = 20_000;

function env(name) {
  return String(process.env[name] || '').trim();
}

function emailProvider() {
  if (env('SMTP_HOST')) return 'smtp';
  if (env('RESEND_API_KEY')) return 'resend';
  return null;
}

function fromAddress() {
  return env('EMAIL_FROM') || env('SMTP_FROM') || (env('SMTP_USER').includes('@') ? `eHealth AI <${env('SMTP_USER')}>` : '');
}

let transport = null;
let transportKey = '';

function smtpTransport() {
  const port = Number(env('SMTP_PORT')) || 587;
  const secureEnv = env('SMTP_SECURE').toLowerCase();
  const secure = secureEnv ? ['1', 'true', 'yes', 'ssl', 'tls'].includes(secureEnv) : port === 465;
  const key = [env('SMTP_HOST'), port, secure, env('SMTP_USER'), env('SMTP_PASS')].join('|');
  if (!transport || key !== transportKey) {
    const nodemailer = require('nodemailer');
    transport = nodemailer.createTransport({
      host: env('SMTP_HOST'),
      port,
      secure,
      auth: env('SMTP_USER') ? { user: env('SMTP_USER'), pass: env('SMTP_PASS') } : undefined,
      connectionTimeout: TIMEOUT_MS,
      greetingTimeout: TIMEOUT_MS,
      socketTimeout: TIMEOUT_MS,
    });
    transportKey = key;
  }
  return transport;
}

async function sendViaResend(msg) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(env('RESEND_API_URL') || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: msg.from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, error: `Resend ${res.status} ${body.slice(0, 200)}` };
    }
    return { ok: true, channel: 'email' };
  } finally {
    clearTimeout(t);
  }
}

/** Sends one email. Returns { ok, channel: 'email' } or { ok: false, error }. Never throws. */
async function sendEmail(to, { subject, text, html }) {
  const provider = emailProvider();
  const from = fromAddress();
  if (!provider) return { ok: false, error: 'email not set up' };
  if (!from) return { ok: false, error: 'EMAIL_FROM is not set' };
  if (!to || !String(to).includes('@')) return { ok: false, error: 'no email address' };
  const msg = { from, to: String(to), subject, text, html };
  try {
    if (provider === 'resend') return await sendViaResend(msg);
    await smtpTransport().sendMail(msg);
    return { ok: true, channel: 'email' };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** The password reset email: a big code, how long it works, and a warning not to share it. */
function resetCodeEmail({ name, code, minutes }) {
  const hello = name ? `Hello ${name},` : 'Hello,';
  const text = [
    hello,
    '',
    `Your eHealth AI password reset code is: ${code}`,
    '',
    `Enter it in the app to choose a new password. It works for ${minutes} minutes.`,
    'Do not share this code with anyone. eHealth AI staff will never ask you for it.',
    '',
    'If you did not ask to reset your password, you can ignore this email: your password stays the same.',
    '',
    'eHealth AI',
  ].join('\n');
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#f4f7f6;font-family:Arial,Helvetica,sans-serif;color:#1f2d2a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f7f6;padding:24px 0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px;padding:28px">
<tr><td style="font-size:20px;font-weight:bold;color:#0f7a5c;padding-bottom:16px">eHealth AI</td></tr>
<tr><td style="font-size:16px;line-height:1.5;padding-bottom:12px">${escapeHtml(hello)}</td></tr>
<tr><td style="font-size:16px;line-height:1.5;padding-bottom:16px">Your password reset code is:</td></tr>
<tr><td align="center" style="padding-bottom:16px"><div style="display:inline-block;font-size:34px;letter-spacing:8px;font-weight:bold;background:#e8f5f0;color:#0f7a5c;border-radius:10px;padding:14px 22px;font-family:'Courier New',monospace">${escapeHtml(code)}</div></td></tr>
<tr><td style="font-size:15px;line-height:1.5;padding-bottom:12px">Enter it in the app to choose a new password. It works for <b>${minutes} minutes</b>.</td></tr>
<tr><td style="font-size:15px;line-height:1.5;padding-bottom:12px"><b>Do not share this code with anyone.</b> eHealth AI staff will never ask you for it.</td></tr>
<tr><td style="font-size:13px;line-height:1.5;color:#5c6b67;padding-top:8px;border-top:1px solid #e3e9e7">If you did not ask to reset your password, you can ignore this email: your password stays the same.</td></tr>
</table></td></tr></table></body></html>`;
  return { subject: `${code} is your eHealth AI password reset code`, text, html };
}

module.exports = { sendEmail, emailProvider, resetCodeEmail };
