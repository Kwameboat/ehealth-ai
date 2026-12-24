/* Admin → Privacy & Consent: who is responsible for the data, consent numbers, and a record of
   every data copy and deletion request (Ghana Data Protection Act, 2012 — Act 843). */
(function () {
  const esc = (s) => escapeHtml(s == null ? '' : String(s));
  const FIELDS = [
    ['privacy_controller_name', 'name', 'Organisation name (data controller)', 'e.g. eHealth AI Ltd'],
    ['privacy_contact_email', 'email', 'Privacy contact email', 'privacy@yourdomain.com'],
    ['privacy_contact_phone', 'phone', 'Privacy contact phone', '+233 …'],
    ['privacy_address', 'address', 'Office address', 'Street, town, region'],
    ['privacy_dpc_registration', 'dpcRegistration', 'Data Protection Commission registration number', 'From your DPC certificate'],
  ];

  function fmt(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function who(by) {
    if (!by) return '—';
    if (by === 'patient') return 'The patient (in the app)';
    if (by.startsWith('admin:')) return `Admin ${by.slice(6)}`;
    return by;
  }

  function stat(label, value, sub, cls = '') {
    return `<div class="metric-card act-stat ${cls}"><div class="metric-header"><span>${esc(label)}</span></div><div class="metric-value">${esc(value)}</div><div class="metric-sub">${esc(sub)}</div></div>`;
  }

  function render(el, data) {
    const c = data.controller || {};
    const s = data.stats || {};
    const missing = FIELDS.filter(([, k]) => !c[k] && k !== 'name').map(([, , label]) => label);
    const canEdit = canAccess('settings', 'manage');
    const pct = s.totalPatients ? Math.round((s.acceptedCurrent / s.totalPatients) * 100) : 0;

    el.innerHTML = `
      ${missing.length ? `<div class="pv-banner"><strong>Finish your privacy details.</strong> Patients see these in the privacy notice. Missing: ${esc(missing.join(', '))}.</div>` : ''}
      <div class="metrics-row act-stats">
        ${stat('Patients', s.totalPatients ?? 0, 'with an account')}
        ${stat('Agreed to current notice', `${s.acceptedCurrent ?? 0}`, `${pct}% · version ${data.policyVersion}`)}
        ${stat('Still to agree', s.pending ?? 0, 'asked next time they open the app', s.pending ? 'act-stat-warn' : '')}
        ${stat('Data requests', (data.requests || []).length, 'copies and deletions on record')}
      </div>

      <div class="pv-grid">
        <div class="panel">
          <div class="panel-head"><div><h3>Who is responsible for the data</h3>
            <p>Shown in the <a href="/privacy" target="_blank" rel="noopener">privacy notice</a> and <a href="/terms" target="_blank" rel="noopener">Terms of Use</a>, and in the app.</p></div></div>
          <form id="pv-form">
            ${FIELDS.map(([key, k, label, ph]) => `<div class="form-row"><label for="pv-${key}">${esc(label)}</label>
              <input id="pv-${key}" name="${key}" value="${esc(c[k] || '')}" placeholder="${esc(ph)}" ${canEdit ? '' : 'disabled'} /></div>`).join('')}
            ${canEdit ? '<button type="submit" class="btn btn-primary">Save privacy details</button> <span class="muted" id="pv-saved" style="font-size:0.82rem"></span>' : ''}
          </form>
        </div>

        <div class="panel">
          <div class="panel-head"><div><h3>What patients agree to</h3><p>Version ${esc(data.policyVersion)}. Required before using AI health features. Emergency help never needs it.</p></div></div>
          <ul class="pv-points">${(data.requiredPoints || []).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
          <p class="muted" style="font-size:0.78rem;margin:12px 0 6px">Optional choices (patients can change these any time)</p>
          ${(data.optional || []).map((o) => `<div class="pv-opt"><span>${esc(o.label)}</span><strong>${esc(s.optional?.[o.key] ?? 0)} yes</strong></div>`).join('')}
          <p class="muted" style="font-size:0.78rem;margin-top:14px">Patients can download a copy of their data or delete their account in the app under
            Account → Privacy &amp; data. You can do the same for them from Patient Records.</p>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><div><h3>Data requests</h3>
          <p>A permanent record of every copy and deletion. It holds a reference code, not the patient's name, so it stays after deletion.</p></div></div>
        ${(data.requests || []).length ? `<div id="pv-filters"></div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>When</th><th>Request</th><th>Who asked</th><th>Reference</th><th>Details</th></tr></thead>
          <tbody id="pv-rows"></tbody></table></div>
        <p id="pv-foot"></p>`
          : '<p class="muted">No requests yet.</p>'}
      </div>

      <div class="panel pv-checklist">
        <div class="panel-head"><div><h3>Your Data Protection Act checklist</h3><p>What the app does for you, and what only you can do.</p></div></div>
        <ul>
          <li class="done">Patients agree to a plain-language notice before AI features, and agree again when it changes</li>
          <li class="done">Optional uses are off unless the patient turns them on</li>
          <li class="done">Patients can get a copy of their data and delete their account themselves</li>
          <li class="done">Every admin action is in the Activity Log; patient names are removed from it on deletion</li>
          <li class="done">Encrypted backups, kept for a limited time (see Backups)</li>
          <li class="${c.dpcRegistration ? 'done' : 'todo'}">Register with the Data Protection Commission and enter the number above</li>
          <li class="${c.email || c.phone ? 'done' : 'todo'}">Give patients a privacy contact (email or phone) above</li>
          <li class="todo">Have a lawyer review the privacy notice and Terms of Use for your organisation — this checklist is not legal advice</li>
        </ul>
      </div>`;

    if ((data.requests || []).length) {
      AdminFilters.local({
        slot: el.querySelector('#pv-filters'),
        foot: el.querySelector('#pv-foot'),
        key: 'privacy',
        items: data.requests,
        fields: [
          { key: 'q', type: 'search', label: 'Search reference or details', in: (r) => [r.user_ref, r.summary, who(r.requested_by)] },
          { key: 'type', type: 'select', label: 'Request', options: [['', 'Copies and deletions'], ['copy', 'Copy of data'], ['delete', 'Deleted']], match: (r, v) => (r.type === 'delete') === (v === 'delete') },
          { key: 'by', type: 'select', label: 'Who asked', options: [['', 'Asked by anyone'], ['patient', 'The patient'], ['admin', 'An admin']], match: (r, v) => String(r.requested_by || '').startsWith(v) },
          { key: 'dates', type: 'dates', label: 'Any date', at: (r) => r.created_at },
        ],
        paint: (rows) => {
          el.querySelector('#pv-rows').innerHTML = rows.map((r) => `<tr>
            <td style="white-space:nowrap">${esc(fmt(r.created_at))}</td>
            <td>${r.type === 'delete' ? '<span class="pill pill-critical">Deleted</span>' : '<span class="pill pill-stable">Copy of data</span>'}</td>
            <td>${esc(who(r.requested_by))}</td>
            <td><code>${esc(r.user_ref)}</code></td>
            <td class="muted" style="font-size:0.8rem">${esc(r.summary || '')}</td></tr>`).join('') || '<tr><td colspan="5">No requests match</td></tr>';
        },
      });
    }

    el.querySelector('#pv-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const settings = {};
      FIELDS.forEach(([key]) => {
        settings[key] = el.querySelector(`#pv-${key}`).value.trim();
      });
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        await api('/settings', { method: 'PUT', body: JSON.stringify({ settings }) });
        el.querySelector('#pv-saved').textContent = 'Saved';
        setTimeout(() => window.loadPrivacyPage(), 600);
      } catch (err) {
        el.querySelector('#pv-saved').textContent = err.message || 'Could not save';
      } finally {
        btn.disabled = false;
      }
    });
  }

  window.loadPrivacyPage = function loadPrivacyPage() {
    const el = document.getElementById('page-privacy');
    if (!el) return;
    runPage(el, 'Loading privacy…', async () => render(el, await api('/privacy')), window.loadPrivacyPage);
  };
})();
