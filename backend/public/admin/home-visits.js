/** Admin → Home Visits: dispatch bookings, manage health personnel and the service price list. */
(function () {
  const STATUS_META = {
    requested: { label: 'Requested', pill: 'pill-warn' },
    confirmed: { label: 'Confirmed', pill: 'pill-normal' },
    on_the_way: { label: 'On the way', pill: 'pill-normal' },
    in_progress: { label: 'In progress', pill: 'pill-normal' },
    completed: { label: 'Completed', pill: 'pill-stable' },
    cancelled: { label: 'Cancelled', pill: 'pill-critical' },
    no_show: { label: 'No-show', pill: 'pill-critical' },
  };
  const PAYMENT_META = {
    unpaid: { label: 'Pay at visit', pill: 'pill-warn' },
    pending: { label: 'Checkout started', pill: 'pill-warn' },
    paid: { label: 'Paid', pill: 'pill-stable' },
    refund_due: { label: 'Refund due', pill: 'pill-critical' },
    refunded: { label: 'Refunded', pill: 'pill-normal' },
    waived: { label: 'Waived', pill: 'pill-normal' },
  };
  const WINDOWS = { morning: 'Morning (8–12)', afternoon: 'Afternoon (12–4)', evening: 'Evening (4–7)' };
  const state = { tab: 'bookings' };
  const labels = (meta) => Object.entries(meta).map(([id, m]) => [id, m.label || m]);

  const esc = (s) => escapeHtml(s == null ? '' : s);
  const pill = (meta, key) => {
    const m = meta[key] || { label: key, pill: 'pill-normal' };
    return `<span class="pill ${m.pill}">${esc(m.label)}</span>`;
  };
  const selectStyle = 'width:100%;padding:8px;margin-top:6px;background:var(--bg-card);color:var(--text);border:1px solid var(--border);border-radius:8px';
  const areaStyle = 'width:100%;padding:8px;margin-top:6px;background:var(--bg-card);color:var(--text);border:1px solid var(--border);border-radius:8px;font:inherit';

  function tabsHtml() {
    const t = (id, label) =>
      `<button type="button" class="btn ${state.tab === id ? 'btn-primary' : 'btn-ghost'} btn-sm hv-tab" data-tab="${id}">${label}</button>`;
    return `<div style="display:flex;gap:8px;margin:12px 0 16px;flex-wrap:wrap">${t('bookings', 'Bookings')}${t('providers', 'Health personnel')}${t('services', 'Services & prices')}</div>`;
  }

  function header(sub) {
    return `
      <div class="page-header-row">
        <div>
          <h2 class="page-heading">Home Visits</h2>
          <p class="muted">${sub}</p>
        </div>
      </div>${tabsHtml()}`;
  }

  function bindTabs(el) {
    el.querySelectorAll('.hv-tab').forEach((b) =>
      b.addEventListener('click', () => {
        state.tab = b.dataset.tab;
        window.loadHomeVisits();
      })
    );
  }

  // ---------- Bookings ----------

  /** Whether the health professional has opened the alert for this visit. */
  function seenLine(v) {
    if (!['requested', 'confirmed'].includes(v.status)) return '';
    if (v.providerSeenAt) {
      const t = new Date(v.providerSeenAt);
      return `<br><span class="muted" title="Opened the alert or their dashboard">✓ Seen ${esc(t.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }))}</span>`;
    }
    return '<br><span style="color:#f59e0b" title="They haven’t opened the alert or their dashboard yet">⏳ Not seen yet</span>';
  }

  async function renderBookings(el) {
    const [{ providers }, { services }] = await Promise.all([api('/home-visits/providers'), api('/home-visits/services')]);
    const activeProviders = providers.filter((p) => p.isActive);

    el.innerHTML = `${header('Patients request a health professional at home. Assign someone, confirm, and track each visit.')}
      <div class="metrics-row" id="hv-stats" style="margin-bottom:16px"></div>
      <div id="hv-filters"></div>
      ${!activeProviders.length ? '<p class="muted" style="margin-bottom:12px">⚠️ No health personnel yet. Add them in the <strong>Health personnel</strong> tab before confirming visits.</p>' : ''}
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Ref</th><th>When</th><th>Service</th><th>Patient</th><th>Location</th><th>Assigned to</th><th>Status</th><th>Payment</th><th></th></tr></thead>
          <tbody id="hv-rows"></tbody>
        </table>
      </div>
      <p id="hv-foot"></p>`;

    bindTabs(el);
    await AdminFilters.server({
      slot: el.querySelector('#hv-filters'),
      foot: el.querySelector('#hv-foot'),
      key: 'visits',
      path: '/home-visits',
      pageSize: 100,
      fields: [
        { key: 'q', type: 'search', label: 'Search ref, name, phone or area' },
        { key: 'status', type: 'select', label: 'Status', default: 'active', options: [['active', 'Active visits'], ['all', 'All visits'], ...labels(STATUS_META)] },
        { key: 'payment', type: 'select', label: 'Payment', options: [['', 'Any payment'], ...labels(PAYMENT_META)] },
        { key: 'service', type: 'select', label: 'Service', options: [['', 'All services'], ...services.map((x) => [x.id, x.name])] },
        { key: 'provider', type: 'select', label: 'Assigned to', options: [['', 'Assigned to anyone'], ['none', 'Not assigned'], ...providers.map((p) => [p.id, p.fullName])] },
        { key: 'window', type: 'select', label: 'Time of day', options: [['', 'Any time of day'], ...labels(WINDOWS)] },
        { key: 'dates', type: 'dates', label: 'Any visit date', upcoming: true },
      ],
      count: (d) => [d.visits.length, d.total],
      paint: ({ visits, counts }) => {
        const activeCount = ['requested', 'confirmed', 'on_the_way', 'in_progress'].reduce((n, x) => n + (counts[x] || 0), 0);
        el.querySelector('#hv-stats').innerHTML = `
        <div class="metric-card"><div class="metric-header"><span>Needs action</span></div><div class="metric-value">${counts.requested || 0}</div><p class="metric-sub">New requests to assign</p></div>
        <div class="metric-card"><div class="metric-header"><span>Active</span></div><div class="metric-value">${activeCount}</div><p class="metric-sub">Confirmed or in progress</p></div>
        <div class="metric-card"><div class="metric-header"><span>Completed</span></div><div class="metric-value">${counts.completed || 0}</div><p class="metric-sub">All time</p></div>`;
        el.querySelector('#hv-rows').innerHTML = visits.map((v) => `
              <tr>
                <td><strong>${esc(v.referenceCode)}</strong></td>
                <td>${esc(v.scheduledDateLabel)}<br><span class="muted">${esc(WINDOWS[v.timeWindow] || v.timeWindow)}</span></td>
                <td>${esc(v.service.name)}</td>
                <td>${esc(v.patientName)}<br><a href="tel:${esc(v.patientPhone)}" class="panel-link">${esc(v.patientPhone)}</a></td>
                <td>${esc(v.area || '')}${v.area ? '<br>' : ''}<span class="muted">${esc(v.address)}</span>
                  ${v.latitude != null ? `<br><a class="panel-link" target="_blank" rel="noopener" href="https://maps.google.com/?q=${v.latitude},${v.longitude}">Map ↗</a>` : ''}</td>
                <td>${v.provider ? `${esc(v.provider.name)}<br><span class="muted">${esc(v.provider.profession)}</span>${seenLine(v)}` : '<span class="muted">—</span>'}</td>
                <td>${pill(STATUS_META, v.status)}</td>
                <td>${pill(PAYMENT_META, v.paymentStatus)}<br><span class="muted">${esc(v.amountDisplay)}</span></td>
                <td><button type="button" class="btn btn-primary btn-sm hv-manage" data-id="${v.id}">Manage</button></td>
              </tr>`).join('') || '<tr><td colspan="9">No visits match this filter</td></tr>';
        el.querySelectorAll('.hv-manage').forEach((b) =>
          b.addEventListener('click', () => {
            const v = visits.find((x) => x.id === b.dataset.id);
            if (v) openManage(v, activeProviders);
          })
        );
      },
    });
  }

  function openManage(v, providers) {
    const statusOptions = Object.entries(STATUS_META)
      .map(([id, m]) => `<option value="${id}" ${v.status === id ? 'selected' : ''}>${m.label}</option>`)
      .join('');
    const paymentOptions = Object.entries(PAYMENT_META)
      .map(([id, m]) => `<option value="${id}" ${v.paymentStatus === id ? 'selected' : ''}>${m.label}</option>`)
      .join('');
    const providerOptions = ['<option value="">— Not assigned —</option>']
      .concat(
        providers.map(
          (p) =>
            `<option value="${p.id}" ${v.provider?.id === p.id ? 'selected' : ''}>${esc(p.fullName)} · ${esc(p.profession)}${p.serviceAreas ? ` · ${esc(p.serviceAreas)}` : ''} (${p.activeVisits} active)</option>`
        )
      )
      .join('');
    const windowOptions = Object.entries(WINDOWS)
      .map(([id, label]) => `<option value="${id}" ${v.timeWindow === id ? 'selected' : ''}>${label}</option>`)
      .join('');
    const map = v.latitude != null ? `https://maps.google.com/?q=${v.latitude},${v.longitude}` : null;

    openModal(
      `${v.referenceCode} · ${v.service.name}`,
      `
      <style>.hv-info a{color:#60a5fa;font-weight:600}</style>
      <div class="hv-info" style="font-size:0.85rem;line-height:1.6;margin-bottom:14px;padding:10px;border:1px solid var(--border);border-radius:8px">
        <strong>${esc(v.patientName)}</strong> · <a href="tel:${esc(v.patientPhone)}">${esc(v.patientPhone)}</a><br>
        ${esc(v.address)}${v.area ? `, ${esc(v.area)}` : ''}<br>
        ${v.landmark ? `Landmark: ${esc(v.landmark)}<br>` : ''}
        ${v.gpsAddress ? `GhanaPost GPS: ${esc(v.gpsAddress)}<br>` : ''}
        ${map ? `<a href="${map}" target="_blank" rel="noopener">Open in Google Maps ↗</a><br>` : ''}
        ${v.reason ? `<em>Reason: ${esc(v.reason)}</em><br>` : ''}
        <span class="muted">Booked by ${esc(v.userName || v.userEmail || '—')} · ${esc(formatDate(v.createdAt))}</span>
        ${v.cancelReason ? `<br><span class="muted">Cancel reason: ${esc(v.cancelReason)}</span>` : ''}
      </div>
      <label class="field-label">Assign health professional<select id="hv-provider" style="${selectStyle}">${providerOptions}</select></label>
      <label class="field-label">Status<select id="hv-status" style="${selectStyle}">${statusOptions}</select></label>
      <div style="display:flex;gap:8px">
        <label class="field-label" style="flex:1">Date<input id="hv-date" type="date" value="${esc(v.scheduledDate)}" /></label>
        <label class="field-label" style="flex:1">Time<select id="hv-window" style="${selectStyle}">${windowOptions}</select></label>
      </div>
      <div style="display:flex;gap:8px">
        <label class="field-label" style="flex:1">Amount (${esc(v.currency)})<input id="hv-amount" type="number" min="0" step="0.01" value="${(v.amountKobo / 100).toFixed(2)}" ${v.paymentStatus === 'paid' ? 'disabled' : ''} /></label>
        <label class="field-label" style="flex:1">Payment<select id="hv-payment" style="${selectStyle}">${paymentOptions}</select></label>
      </div>
      <label class="field-label">Visit notes (shared with patient when completed)<textarea id="hv-summary" rows="3" style="${areaStyle}">${esc(v.visitSummary || '')}</textarea></label>
      <label class="field-label">Internal admin notes<textarea id="hv-notes" rows="2" style="${areaStyle}">${esc(v.adminNotes || '')}</textarea></label>
      <p class="muted" style="font-size:0.75rem">Setting <strong>Confirmed</strong>, <strong>On the way</strong>, <strong>Completed</strong> or <strong>Cancelled</strong> sends WhatsApp updates to the patient (and the assigned professional), if WhatsApp is connected.</p>
      `,
      async () => {
        const body = {
          providerId: document.getElementById('hv-provider').value || null,
          status: document.getElementById('hv-status').value,
          scheduledDate: document.getElementById('hv-date').value,
          timeWindow: document.getElementById('hv-window').value,
          paymentStatus: document.getElementById('hv-payment').value,
          visitSummary: document.getElementById('hv-summary').value,
          adminNotes: document.getElementById('hv-notes').value,
        };
        if (v.paymentStatus !== 'paid') body.amountMajor = document.getElementById('hv-amount').value;
        if (body.status === 'cancelled' && v.status !== 'cancelled') {
          const reason = prompt('Reason for cancelling (sent to the patient):', '');
          if (reason === null) return;
          body.cancelReason = reason;
        }
        try {
          await api(`/home-visits/${v.id}`, { method: 'PATCH', body: JSON.stringify(body) });
          closeModal();
          window.loadHomeVisits();
        } catch (err) {
          alert(err.message);
        }
      },
      'Save'
    );
  }

  // ---------- Health personnel ----------

  function providerForm(p = {}) {
    return `
      <label class="field-label">Full name<input id="hp-name" value="${esc(p.fullName || '')}" placeholder="Akosua Boateng" /></label>
      <label class="field-label">Profession<input id="hp-prof" list="hp-prof-list" value="${esc(p.profession || '')}" placeholder="Registered Nurse" /></label>
      <datalist id="hp-prof-list">
        <option value="Registered Nurse"><option value="Medical Doctor"><option value="Midwife">
        <option value="Physiotherapist"><option value="Laboratory Technician"><option value="Phlebotomist">
        <option value="Caregiver"><option value="Pharmacist">
      </datalist>
      <label class="field-label">Phone (WhatsApp)<input id="hp-phone" value="${esc(p.phone || '')}" placeholder="024 000 0000" /></label>
      <label class="field-label">Email<input id="hp-email" value="${esc(p.email || '')}" /></label>
      <label class="field-label">License / PIN number<input id="hp-license" value="${esc(p.licenseNumber || '')}" placeholder="N&MC / MDC number" /></label>
      <label class="field-label">Areas covered<input id="hp-areas" value="${esc(p.serviceAreas || '')}" placeholder="Osu, Labone, East Legon" /></label>
      <label class="field-label">Short bio<textarea id="hp-bio" rows="2" style="${areaStyle}">${esc(p.bio || '')}</textarea></label>`;
  }

  function readProviderForm() {
    return {
      fullName: document.getElementById('hp-name').value.trim(),
      profession: document.getElementById('hp-prof').value.trim(),
      phone: document.getElementById('hp-phone').value.trim(),
      email: document.getElementById('hp-email').value.trim(),
      licenseNumber: document.getElementById('hp-license').value.trim(),
      serviceAreas: document.getElementById('hp-areas').value.trim(),
      bio: document.getElementById('hp-bio').value.trim(),
    };
  }

  async function renderProviders(el) {
    const { providers } = await api('/home-visits/providers');
    el.innerHTML = `${header('Nurses, doctors, lab technicians and other professionals who go on home visits.')}
      <div style="margin-bottom:12px"><button type="button" class="btn btn-primary" id="hp-add">Add health professional</button></div>
      <div id="hp-filters"></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Profession</th><th>Phone</th><th>License</th><th>Areas</th><th>App login</th><th>Active visits</th><th>Status</th><th></th></tr></thead>
          <tbody id="hp-rows"></tbody>
        </table>
      </div>
      <p id="hp-foot"></p>`;
    bindTabs(el);

    el.querySelector('#hp-add')?.addEventListener('click', () => {
      openModal('Add health professional', providerForm(), async () => {
        try {
          await api('/home-visits/providers', { method: 'POST', body: JSON.stringify(readProviderForm()) });
          closeModal();
          window.loadHomeVisits();
        } catch (err) {
          alert(err.message);
        }
      }, 'Add');
    });
    const bindRows = () => {
      el.querySelectorAll('.hp-edit').forEach((b) =>
        b.addEventListener('click', () => {
          const p = providers.find((x) => x.id === b.dataset.id);
          openModal('Edit health professional', providerForm(p), async () => {
            try {
              await api(`/home-visits/providers/${p.id}`, { method: 'PATCH', body: JSON.stringify(readProviderForm()) });
              closeModal();
              window.loadHomeVisits();
            } catch (err) {
              alert(err.message);
            }
          });
        })
      );
      el.querySelectorAll('.hp-login').forEach((b) =>
        b.addEventListener('click', () => {
          const p = providers.find((x) => x.id === b.dataset.id);
          openModal(
            `${p.hasLogin ? 'Reset' : 'Create'} app login — ${p.fullName}`,
            `
            <p class="muted" style="font-size:0.85rem;margin-bottom:12px">They sign in on the normal eHealth AI login screen with these details and go straight to their professional dashboard: assigned visits, patient address & map, and visit status updates.</p>
            <label class="field-label">Login email<input id="hp-login-email" type="email" value="${esc(p.loginEmail || p.email || '')}" /></label>
            <label class="field-label">${p.hasLogin ? 'New password (leave empty to keep current)' : 'Password (min 8 characters)'}<input id="hp-login-pass" type="text" autocomplete="off" /></label>
            <button type="button" class="btn btn-ghost btn-sm" id="hp-gen">Generate password</button>
            <p class="muted" style="font-size:0.75rem;margin-top:10px">Share the password privately (e.g. by phone). They can’t change it themselves yet — reset it here if needed.</p>`,
            async () => {
              try {
                const email = document.getElementById('hp-login-email').value.trim();
                const password = document.getElementById('hp-login-pass').value;
                await api(`/home-visits/providers/${p.id}/login`, { method: 'POST', body: JSON.stringify({ email, password: password || undefined }) });
                closeModal();
                alert(password ? `Login saved.\n\nEmail: ${email}\nPassword: ${password}\n\nShare these with ${p.fullName}.` : 'Login email updated.');
                window.loadHomeVisits();
              } catch (err) {
                alert(err.message);
              }
            },
            'Save login'
          );
          document.getElementById('hp-gen')?.addEventListener('click', () => {
            const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
            const arr = new Uint32Array(10);
            crypto.getRandomValues(arr);
            document.getElementById('hp-login-pass').value = Array.from(arr, (n) => chars[n % chars.length]).join('');
          });
        })
      );
      el.querySelectorAll('.hp-toggle').forEach((b) =>
        b.addEventListener('click', async () => {
          await api(`/home-visits/providers/${b.dataset.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ isActive: b.dataset.active !== '1' }),
          });
          window.loadHomeVisits();
        })
      );
    };
    AdminFilters.local({
      slot: el.querySelector('#hp-filters'),
      foot: el.querySelector('#hp-foot'),
      key: 'providers',
      items: providers,
      fields: [
        { key: 'q', type: 'search', label: 'Search name, phone, license or area', in: (p) => [p.fullName, p.profession, p.phone, p.email, p.licenseNumber, p.serviceAreas] },
        { key: 'profession', type: 'select', label: 'Profession', options: AdminFilters.choices(providers, (p) => p.profession, 'All professions'), match: (p, v) => p.profession === v },
        { key: 'status', type: 'select', label: 'Status', options: [['', 'Active and inactive'], ['on', 'Active'], ['off', 'Inactive']], match: (p, v) => p.isActive === (v === 'on') },
        { key: 'login', type: 'select', label: 'App login', options: [['', 'With or without login'], ['yes', 'Has app login'], ['no', 'No app login']], match: (p, v) => p.hasLogin === (v === 'yes') },
        { key: 'busy', type: 'select', label: 'Active visits', options: [['', 'Busy or free'], ['free', 'No active visits'], ['busy', 'Has active visits']], match: (p, v) => (p.activeVisits > 0) === (v === 'busy') },
      ],
      paint: (rows) => {
        el.querySelector('#hp-rows').innerHTML = rows.map((p) => `
              <tr>
                <td><strong>${esc(p.fullName)}</strong></td>
                <td>${esc(p.profession)}</td>
                <td>${p.phone ? `<a class="panel-link" href="tel:${esc(p.phone)}">${esc(p.phone)}</a>` : '—'}</td>
                <td>${esc(p.licenseNumber || '—')}</td>
                <td>${esc(p.serviceAreas || '—')}</td>
                <td>${p.hasLogin ? `<span class="pill pill-stable">Yes</span><br><span class="muted">${esc(p.loginEmail || '')}</span>` : '<span class="pill pill-warn">No login</span>'}</td>
                <td>${p.activeVisits}</td>
                <td>${p.isActive ? '<span class="pill pill-stable">Active</span>' : '<span class="pill pill-critical">Inactive</span>'}</td>
                <td>
                  <button type="button" class="panel-link hp-edit" data-id="${p.id}">Edit</button>
                  <button type="button" class="panel-link hp-login" data-id="${p.id}">${p.hasLogin ? 'Reset login' : 'Set app login'}</button>
                  <button type="button" class="panel-link hp-toggle" data-id="${p.id}" data-active="${p.isActive ? 1 : 0}">${p.isActive ? 'Deactivate' : 'Activate'}</button>
                </td>
              </tr>`).join('') || `<tr><td colspan="9">${providers.length ? 'Nothing matches these filters' : 'No health personnel yet — click “Add health professional”'}</td></tr>`;
        bindRows();
      },
    });
  }

  // ---------- Services & prices ----------

  function serviceForm(s = {}) {
    return `
      <label class="field-label">Service name<input id="hs-name" value="${esc(s.name || '')}" /></label>
      <label class="field-label">Description (shown to patients)<textarea id="hs-desc" rows="3" style="${areaStyle}">${esc(s.description || '')}</textarea></label>
      <div style="display:flex;gap:8px">
        <label class="field-label" style="flex:1">Fee (GHS)<input id="hs-fee" type="number" min="0" step="0.01" value="${s.feeKobo != null ? (s.feeKobo / 100).toFixed(2) : ''}" /></label>
        <label class="field-label" style="flex:1">Duration (min)<input id="hs-dur" type="number" min="15" step="15" value="${s.durationMin || 60}" /></label>
      </div>
      <label class="field-label">Category<select id="hs-cat" style="${selectStyle}">
        ${['nursing', 'doctor', 'lab', 'physio', 'elderly', 'maternal', 'other']
          .map((c) => `<option value="${c}" ${(s.category || 'nursing') === c ? 'selected' : ''}>${c}</option>`)
          .join('')}
      </select></label>
      <label class="field-label">Icon name (Material Community Icons)<input id="hs-icon" value="${esc(s.icon || 'medical-bag')}" /></label>`;
  }

  function readServiceForm() {
    return {
      name: document.getElementById('hs-name').value.trim(),
      description: document.getElementById('hs-desc').value.trim(),
      feeMajor: document.getElementById('hs-fee').value,
      durationMin: Number(document.getElementById('hs-dur').value) || 60,
      category: document.getElementById('hs-cat').value,
      icon: document.getElementById('hs-icon').value.trim(),
    };
  }

  async function renderServices(el) {
    const { services } = await api('/home-visits/services');
    el.innerHTML = `${header('Services patients can book, with the starting price shown in the app. You can adjust the price per booking.')}
      <div style="margin-bottom:12px"><button type="button" class="btn btn-primary" id="hs-add">Add service</button></div>
      <div id="hs-filters"></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>Service</th><th>Category</th><th>Fee</th><th>Duration</th><th>Status</th><th></th></tr></thead>
          <tbody id="hs-rows"></tbody>
        </table>
      </div>
      <p id="hs-foot"></p>`;
    bindTabs(el);

    el.querySelector('#hs-add')?.addEventListener('click', () => {
      openModal('Add service', serviceForm(), async () => {
        try {
          await api('/home-visits/services', { method: 'POST', body: JSON.stringify(readServiceForm()) });
          closeModal();
          window.loadHomeVisits();
        } catch (err) {
          alert(err.message);
        }
      }, 'Add');
    });
    const bindRows = () => {
      el.querySelectorAll('.hs-edit').forEach((b) =>
        b.addEventListener('click', () => {
          const s = services.find((x) => x.id === b.dataset.id);
          openModal('Edit service', serviceForm(s), async () => {
            try {
              await api(`/home-visits/services/${s.id}`, { method: 'PATCH', body: JSON.stringify(readServiceForm()) });
              closeModal();
              window.loadHomeVisits();
            } catch (err) {
              alert(err.message);
            }
          });
        })
      );
      el.querySelectorAll('.hs-toggle').forEach((b) =>
        b.addEventListener('click', async () => {
          await api(`/home-visits/services/${b.dataset.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ isActive: b.dataset.active !== '1' }),
          });
          window.loadHomeVisits();
        })
      );
    };
    AdminFilters.local({
      slot: el.querySelector('#hs-filters'),
      foot: el.querySelector('#hs-foot'),
      key: 'services',
      items: services,
      fields: [
        { key: 'q', type: 'search', label: 'Search services', in: (x) => [x.name, x.description, x.feeDisplay] },
        { key: 'category', type: 'select', label: 'Category', options: AdminFilters.choices(services, (x) => x.category, 'All categories', AdminFilters.words), match: (x, v) => x.category === v },
        { key: 'status', type: 'select', label: 'Status', options: [['', 'Shown and hidden'], ['on', 'Shown'], ['off', 'Hidden']], match: (x, v) => x.isActive === (v === 'on') },
      ],
      paint: (rows) => {
        el.querySelector('#hs-rows').innerHTML = rows.map((s) => `
              <tr>
                <td><strong>${esc(s.name)}</strong><br><span class="muted">${esc(s.description || '')}</span></td>
                <td>${esc(s.category)}</td>
                <td>${esc(s.feeDisplay)}</td>
                <td>${s.durationMin} min</td>
                <td>${s.isActive ? '<span class="pill pill-stable">Shown</span>' : '<span class="pill pill-critical">Hidden</span>'}</td>
                <td>
                  <button type="button" class="panel-link hs-edit" data-id="${s.id}">Edit</button>
                  <button type="button" class="panel-link hs-toggle" data-id="${s.id}" data-active="${s.isActive ? 1 : 0}">${s.isActive ? 'Hide' : 'Show'}</button>
                </td>
              </tr>`).join('') || `<tr><td colspan="6">${services.length ? 'Nothing matches these filters' : 'No services'}</td></tr>`;
        bindRows();
      },
    });
  }

  window.loadHomeVisits = async function loadHomeVisits() {
    const el = document.getElementById('page-homevisits');
    if (!el) return;
    const render = state.tab === 'providers' ? renderProviders : state.tab === 'services' ? renderServices : renderBookings;
    await runPage(el, 'Loading home visits…', () => render(el), window.loadHomeVisits);
  };
})();
