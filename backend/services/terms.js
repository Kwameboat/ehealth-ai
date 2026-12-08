/**
 * Terms of Use, served at /terms. Patients agree to them together with the privacy notice
 * (PrivacyConsentScreen). Organisation details come from Admin → Privacy & Consent.
 * Have a lawyer review this text for your organisation before relying on it.
 */
const { controllerInfo, TERMS_VERSION } = require('./privacy');

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function termsHtml() {
  const c = controllerInfo();
  const name = esc(c.name);
  const contact = [c.email && `email <a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`, c.phone && `call ${esc(c.phone)}`]
    .filter(Boolean)
    .join(' or ');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Terms of Use — ${name}</title>
<style>
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;line-height:1.6;color:#1f2937;max-width:760px;margin:0 auto;padding:28px 20px 60px;background:#f8fafc}
h1{font-size:1.7rem;margin-bottom:4px}h2{font-size:1.15rem;margin-top:28px}
.muted{color:#64748b;font-size:.9rem}.box{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px 18px;margin:16px 0}
.warn{background:#fef2f2;border-color:#fecaca}li{margin:4px 0}a{color:#2563eb}
</style></head><body>
<h1>Terms of Use</h1>
<p class="muted">${name} · version ${TERMS_VERSION} · see also our <a href="/privacy">privacy notice</a></p>

<div class="box warn"><strong>Emergencies:</strong> eHealth AI is not an emergency service. If you or someone else is seriously ill or
injured, call <strong>112</strong> or go to the nearest hospital straight away.</div>

<div class="box"><strong>In short:</strong> eHealth AI gives general health information and helps you book care. It does not replace
a doctor. Use it honestly, keep your password safe, and pay for the services you book.</div>

<h2>1. Who we are</h2>
<p>These terms are an agreement between you and ${name}${c.address ? `, ${esc(c.address)}` : ''}, which runs the eHealth AI app,
website and WhatsApp service (together, “the service”). By creating an account or using the service you accept these terms.
${contact ? `Questions: ${contact}.` : ''}</p>

<h2>2. Health information, not a diagnosis</h2>
<ul>
<li>Answers from the AI assistant (Agyenim), symptom checks, medicine scans, lab-result explanations and health tips are general
information. They are not a diagnosis, prescription or treatment plan.</li>
<li>AI can be wrong or incomplete. Always check important decisions — starting, stopping or changing a medicine, or how serious a symptom is —
with a qualified doctor, nurse or pharmacist.</li>
<li>Do not delay getting care because of something the service said.</li>
</ul>

<h2>3. Who can use it</h2>
<ul>
<li>You must be 18 or older to create an account. A parent or guardian may add children and other family members as family profiles
and is responsible for using the service on their behalf.</li>
<li>Give true and up-to-date information, especially phone numbers and addresses for visits and deliveries.</li>
<li>Keep your password private. You are responsible for what happens in your account. Tell us at once if you think someone else has used it.</li>
</ul>

<h2>4. Booked care</h2>
<ul>
<li>Doctor consultations and home visits are given by the health professionals named in your booking. They are responsible for the
clinical care they give you.</li>
<li>Be at the address you gave at the booked time, and make sure it is safe for the professional to visit. Professionals may refuse or end a visit
if they feel unsafe.</li>
<li>Medicines are supplied by licensed pharmacies. Prescription-only medicines need a valid prescription.</li>
</ul>

<h2>5. Points and payments</h2>
<ul>
<li>Some features use points. Points have no cash value, cannot be transferred, and are not refunded once used.</li>
<li>Payments are processed by Paystack (mobile money or card). Prices are shown in Ghana cedis before you pay.</li>
<li>If a paid home visit or consultation is cancelled by us or by the professional, we refund your online payment. If you cancel, contact us — we
refund where the visit has not started, less any charge shown at booking.</li>
<li>If a payment fails or you are charged twice, contact us with the payment reference and we will put it right.</li>
</ul>

<h2>6. Using the service fairly</h2>
<p>Do not: give false information to get care or medicines; harass or abuse health workers or our staff; try to get into other people's
accounts or our systems; copy, resell or overload the service; or use it for anything illegal. We may suspend or close accounts that do.</p>

<h2>7. Your information</h2>
<p>How we collect, use and protect your information is explained in the <a href="/privacy">privacy notice</a>, under Ghana's Data
Protection Act, 2012 (Act 843). You can download or delete your data at any time in the app under <em>Account → Privacy &amp; data</em>.</p>

<h2>8. Availability</h2>
<p>We work to keep the service running, but it may sometimes be slow or unavailable — for example during maintenance or when internet,
AI or payment providers fail. Features may change over time.</p>

<h2>9. Responsibility</h2>
<p>We provide the service with reasonable care and skill. To the extent the law allows, we are not responsible for loss caused by relying on
general information from the service instead of seeking professional care, or by events outside our reasonable control. Nothing in these
terms removes rights you have under Ghanaian consumer law, or limits responsibility that cannot be limited by law.</p>

<h2>10. Ending your account</h2>
<p>You can delete your account at any time in the app. Unused points are lost when you do. We may close an account that breaks these
terms, and we will tell you why unless the law prevents us.</p>

<h2>11. Changes and law</h2>
<p>If we change these terms in an important way, the app will tell you and ask you to agree again. These terms are governed by the laws of
the Republic of Ghana, and the courts of Ghana deal with any dispute. ${contact ? `Before going to court, please ${contact} so we can try to solve the problem.` : ''}</p>
</body></html>`;
}

module.exports = { termsHtml, TERMS_VERSION };
