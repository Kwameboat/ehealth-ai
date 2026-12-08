/** Extends admin settings with Paystack + AI provider (OpenRouter / Gemini) key management */
loadSettings = async function () {
  const el = document.getElementById('page-settings');
  if (!el) return;
  el.innerHTML = '<p class="muted">Loading…</p>';
  try {
  const settingsRes = await api('/settings');
  const settings = settingsRes.settings || settingsRes;
  let integrations;
  try {
    integrations = await api('/integrations');
  } catch {
    integrations = { paystackConfigured: false, geminiConfigured: false, geminiModel: 'gemini-2.5-flash', paymentCurrency: 'GHS' };
  }
  const pointsOn = settings.points_enabled?.value === 'true';
  const bonus = settings.signup_bonus_points?.value || '100';
  const appName = settings.app_name?.value || 'eHealth AI';

  el.innerHTML = `
    <div class="page-intro"><div><h2>Settings & API Keys</h2>
    <p>Paystack: ${integrations.paystackConfigured ? '<span class="pill pill-stable">CONNECTED</span>' : '<span class="pill pill-critical">NOT CONFIGURED</span>'}
    · AI: ${integrations.aiConfigured || integrations.geminiConfigured ? `<span class="pill pill-stable">${escapeHtml((integrations.aiProvider || 'gemini').toUpperCase())}</span> <code>${escapeHtml(integrations.activeModel || integrations.geminiModel || '')}</code>` : '<span class="pill pill-critical">NOT CONFIGURED</span>'}</p></div></div>
    <div class="dashboard-mid">
      <div class="panel"><h3>Paystack</h3>
        <p class="muted" style="font-size:0.8rem;margin-bottom:10px">From dashboard.paystack.com → Settings → API Keys</p>
        <div class="form-row"><label>Secret key</label><input type="password" id="paystack-secret" placeholder="sk_test_… or sk_live_…" autocomplete="new-password" /></div>
        <div class="form-row"><label>Public key</label><input type="text" id="paystack-public" placeholder="pk_test_…" /></div>
      </div>
      <div class="panel"><h3>OpenRouter (recommended)</h3>
        <p class="muted" style="font-size:0.8rem;margin-bottom:10px">One key for hundreds of models (Gemini, Claude, GPT, Llama…). Get it from openrouter.ai/keys. ${integrations.openrouterConfigured ? `Current: <code>${escapeHtml(integrations.openrouterKeyPreview || 'set')}</code>` : ''}</p>
        <div class="form-row"><label>API key</label><input type="password" id="openrouter-key" placeholder="sk-or-v1-…" autocomplete="new-password" /></div>
        <div class="form-row"><label>Model(s)</label><input type="text" id="openrouter-model" value="${escapeHtml(integrations.openrouterModel || 'google/gemini-3.1-flash-lite,anthropic/claude-haiku-5.5')}" /></div>
        <p class="muted" style="font-size:0.75rem;margin:-4px 0 8px">Comma-separate for automatic fallbacks, e.g. <code>google/gemini-3.1-flash-lite, anthropic/claude-haiku-5.5</code>. Browse models at openrouter.ai/models</p>
        <div class="form-row"><label>Vision / PDF / audio model</label><input type="text" id="openrouter-vision-model" placeholder="(same as above)" value="${escapeHtml(integrations.openrouterVisionModel && integrations.openrouterVisionModel !== integrations.openrouterModel ? integrations.openrouterVisionModel : '')}" /></div>
        <div class="form-row"><label>Use provider</label>
          <select id="ai-provider" style="width:100%;padding:8px;background:var(--bg-card);color:var(--text);border:1px solid var(--border)">
            <option value="auto" ${!integrations.aiProviderSetting || integrations.aiProviderSetting === 'auto' ? 'selected' : ''}>Auto (OpenRouter if key set)</option>
            <option value="openrouter" ${integrations.aiProviderSetting === 'openrouter' ? 'selected' : ''}>OpenRouter</option>
            <option value="gemini" ${integrations.aiProviderSetting === 'gemini' ? 'selected' : ''}>Google Gemini</option>
          </select>
        </div>
      </div>
      <div class="panel"><h3>Ghanaian voices (GhanaNLP Khaya)</h3>
        <p class="muted" style="font-size:0.8rem;margin-bottom:10px">Lets Agyenim speak replies aloud in Twi, Fante, Ewe, Ga and Dagbani. Get a key at translation.ghananlp.org (Profile → subscription key). ${integrations.khayaConfigured ? `Current: <code>${escapeHtml(integrations.khayaKeyPreview || 'set')}</code>` : 'Not set — Ghanaian speech is off.'}</p>
        <div class="form-row"><label>Subscription key</label><input type="password" id="khaya-key" placeholder="Khaya subscription key" autocomplete="new-password" /></div>
      </div>
      <div class="panel"><h3>Google Gemini (direct)</h3>
        <p class="muted" style="font-size:0.8rem;margin-bottom:10px">From aistudio.google.com/apikey</p>
        <div class="form-row"><label>API key</label><input type="password" id="gemini-key" placeholder="AIza…" autocomplete="new-password" /></div>
        <div class="form-row"><label>Model</label><input type="text" id="gemini-model" value="${escapeHtml(integrations.geminiModel || 'gemini-2.5-flash')}" /></div>
      </div>
    </div>
    <div class="panel" style="margin-top:16px">
      <h3>Points economy</h3>
      <div class="form-row toggle"><input type="checkbox" id="set-points-enabled" ${pointsOn ? 'checked' : ''} /><label>Enable point deductions</label></div>
      <div class="form-row"><label>Signup bonus points</label><input type="number" id="set-signup-bonus" value="${bonus}" /></div>
      <div class="form-row"><label>Default currency</label>
        <select id="payment-currency" style="width:100%;padding:8px;background:var(--bg-card);color:var(--text);border:1px solid var(--border)">
          <option value="GHS" ${(settings.payment_currency?.value || 'GHS') === 'GHS' ? 'selected' : ''}>GHS (Ghana Cedis)</option>
          <option value="NGN" ${settings.payment_currency?.value === 'NGN' ? 'selected' : ''}>NGN</option>
        </select>
      </div>
      <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap">
        <button type="button" class="btn btn-primary" id="save-integrations">Save API keys</button>
        <button type="button" class="btn btn-ghost" id="save-settings">Save economy</button>
        <button type="button" class="btn btn-ghost" id="goto-packages">Manage point prices →</button>
      </div>
    </div>`;

  document.getElementById('save-integrations').onclick = async () => {
    const body = {
      geminiModel: document.getElementById('gemini-model').value.trim(),
      paymentCurrency: document.getElementById('payment-currency').value,
    };
    body.openrouterModel = document.getElementById('openrouter-model').value.trim();
    body.openrouterVisionModel = document.getElementById('openrouter-vision-model').value.trim();
    body.aiProvider = document.getElementById('ai-provider').value;
    const ork = document.getElementById('openrouter-key').value.trim();
    if (ork) body.openrouterApiKey = ork;
    const kk = document.getElementById('khaya-key').value.trim();
    if (kk) body.khayaApiKey = kk;
    const gk = document.getElementById('gemini-key').value.trim();
    const sk = document.getElementById('paystack-secret').value.trim();
    const pk = document.getElementById('paystack-public').value.trim();
    if (gk) body.geminiApiKey = gk;
    if (sk) body.paystackSecretKey = sk;
    if (pk) body.paystackPublicKey = pk;
    const r = await api('/integrations', { method: 'PUT', body: JSON.stringify(body) });
    alert(`Saved.\nAI: ${r.aiConfigured ? `${(r.aiProvider || '').toUpperCase()} — ${r.activeModel}` : 'Not configured'}\nPaystack: ${r.paystackConfigured ? 'Connected' : 'Not configured'}\nGhanaian voices: ${r.khayaConfigured ? 'On' : 'Off'}`);
    loadSettings();
  };

  document.getElementById('save-settings').onclick = async () => {
    await api('/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          points_enabled: document.getElementById('set-points-enabled').checked ? 'true' : 'false',
          signup_bonus_points: document.getElementById('set-signup-bonus').value,
          app_name: appName,
          payment_currency: document.getElementById('payment-currency').value,
        },
      }),
    });
    alert('Economy settings saved');
    loadSettings();
  };

  document.getElementById('goto-packages').onclick = () => showPage('packages');
  } catch (err) {
    el.innerHTML = `<div class="panel"><p class="error-msg">${escapeHtml(err.message)}</p><button type="button" class="btn btn-primary btn-sm" id="retry-settings">Retry</button></div>`;
    document.getElementById('retry-settings').onclick = () => loadSettings();
  }
};
