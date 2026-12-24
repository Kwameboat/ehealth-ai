/* Admin → Activity Log: who did what in this dashboard, and when. */
(function () {
  const KINDS = [
    ['', 'Everything'],
    ['change', 'Changes'],
    ['auth', 'Sign-ins & password'],
    ['view', 'Opened patient records'],
    ['problems', 'Blocked or failed'],
  ];
  let filters = {};
  let items = [];
  let meta = { admins: [], modules: [], stats: null };
  let hasMore = false;

  const esc = (s) => escapeHtml(s == null ? '' : String(s));

  /** Another page can open the log already filtered, e.g. Team → "Activity". */
  window.showActivityFor = function (adminId) {
    filters = { adminId };
    showPage('activity');
  };

  function qs(extra = {}) {
    const p = new URLSearchParams();
    Object.entries({ ...filters, ...extra }).forEach(([k, v]) => {
      if (v) p.set(k, v);
    });
    const s = p.toString();
    return s ? `?${s}` : '';
  }

  function dayLabel(iso) {
    const d = new Date(iso);
    const today = new Date();
    const y = new Date();
    y.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }

  function timeLabel(iso) {
    return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  function moduleLabel(key) {
    return meta.modules.find((m) => m.key === key)?.label || key;
  }

  function device(ua) {
    if (!ua) return '';
    const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac OS/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : '';
    const br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
    return [br, os].filter(Boolean).join(' on ') || 'Unknown device';
  }

  function outcomeIcon(it) {
    if (it.outcome === 'denied') return { cls: 'act-dot-denied', title: 'Blocked' };
    if (it.outcome === 'failed') return { cls: 'act-dot-failed', title: 'Failed' };
    if (it.kind === 'auth') return { cls: 'act-dot-auth', title: 'Sign-in' };
    if (it.kind === 'view') return { cls: 'act-dot-view', title: 'Viewed' };
    return { cls: 'act-dot-change', title: 'Change' };
  }

  function detailsHtml(it) {
    const rows = [];
    if (it.details && typeof it.details === 'object') {
      Object.entries(it.details).forEach(([k, v]) => {
        const val = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
        rows.push(`<div><span>${esc(k)}</span><code>${esc(val)}</code></div>`);
      });
    }
    return `
      <div class="act-details hidden">
        ${rows.length ? `<div class="act-kv">${rows.join('')}</div>` : ''}
        <div class="act-meta">
          <span>${esc(new Date(it.at).toLocaleString())}</span>
          ${it.ip ? `<span>IP ${esc(it.ip)}</span>` : ''}
          ${it.userAgent ? `<span title="${esc(it.userAgent)}">${esc(device(it.userAgent))}</span>` : ''}
          ${it.method ? `<span class="mono">${esc(it.method)} ${esc(it.path || '')} → ${esc(it.status || '')}</span>` : ''}
        </div>
      </div>`;
  }

  function rowHtml(it, idx) {
    const dot = outcomeIcon(it);
    const who = it.name || it.username || 'Unknown';
    return `
      <li class="act-row" data-idx="${idx}">
        <span class="act-time">${esc(timeLabel(it.at))}</span>
        <span class="act-dot ${dot.cls}" title="${dot.title}"></span>
        <div class="act-body">
          <div class="act-line">
            <button type="button" class="act-who" data-admin="${esc(it.adminId || '')}" title="Show only ${esc(who)}">${esc(who)}</button>
            ${it.username && it.name ? `<span class="muted">@${esc(it.username)}</span>` : ''}
            <span class="act-summary">${esc(it.summary)}</span>
          </div>
          <div class="act-tags">
            ${it.module ? `<span class="team-chip">${esc(moduleLabel(it.module))}</span>` : ''}
            ${it.outcome === 'denied' ? '<span class="pill pill-critical">Blocked</span>' : ''}
            ${it.outcome === 'failed' ? '<span class="pill pill-warn">Failed</span>' : ''}
            ${it.ip ? `<span class="muted act-ip">${esc(it.ip)}</span>` : ''}
            <button type="button" class="act-more">Details</button>
          </div>
          ${detailsHtml(it)}
        </div>
      </li>`;
  }

  function listHtml() {
    if (!items.length) {
      return `<div class="act-empty">No activity matches these filters yet.</div>`;
    }
    let out = '';
    let day = '';
    items.forEach((it, idx) => {
      const d = dayLabel(it.at);
      if (d !== day) {
        if (day) out += '</ul>';
        out += `<h4 class="act-day">${esc(d)}</h4><ul class="act-list">`;
        day = d;
      }
      out += rowHtml(it, idx);
    });
    return `${out}</ul>`;
  }

  function statCard(label, value, cls = '') {
    return `<div class="metric-card act-stat ${cls}"><div class="metric-header"><span>${esc(label)}</span></div><div class="metric-value">${esc(value)}</div><div class="metric-sub">last 24 hours</div></div>`;
  }

  function render(el) {
    const s = meta.stats || {};
    el.innerHTML = `
      <div class="page-intro">
        <div>
          <h2>Activity Log</h2>
          <p>Everything done in this dashboard: who signed in, what they changed, which patient records they opened, and anything they were blocked from. Passwords and API keys are never recorded.</p>
        </div>
        <button type="button" class="btn btn-ghost" id="act-csv">Download CSV</button>
      </div>
      ${meta.stats ? `<div class="metrics-row act-stats">
        ${statCard('Actions', s.last24h ?? 0)}
        ${statCard('Changes', s.changes24h ?? 0)}
        ${statCard('Sign-ins', s.signins24h ?? 0)}
        ${statCard('Blocked or failed', s.problems24h ?? 0, s.problems24h ? 'act-stat-warn' : '')}
      </div>` : ''}
      <div class="panel">
        <div class="act-filters">
          <select id="act-admin" aria-label="Person">
            <option value="">Everyone</option>
            ${meta.admins.map((a) => `<option value="${esc(a.id)}" ${filters.adminId === a.id ? 'selected' : ''}>${esc(a.fullName || a.username)} (@${esc(a.username)})</option>`).join('')}
          </select>
          <select id="act-kind" aria-label="Type">
            ${KINDS.map(([k, l]) => `<option value="${k}" ${(filters.kind || '') === k ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
          <select id="act-module" aria-label="Area">
            <option value="">All areas</option>
            ${meta.modules.map((m) => `<option value="${esc(m.key)}" ${filters.module === m.key ? 'selected' : ''}>${esc(m.label)}</option>`).join('')}
          </select>
          <label class="act-date">From <input type="date" id="act-from" value="${esc(filters.from || '')}" /></label>
          <label class="act-date">To <input type="date" id="act-to" value="${esc(filters.to || '')}" /></label>
          <input type="search" id="act-q" placeholder="Search name, patient, IP…" value="${esc(filters.q || '')}" />
          ${Object.values(filters).some(Boolean) ? '<button type="button" class="panel-link" id="act-clear">Clear filters</button>' : ''}
        </div>
        <div id="act-list">${listHtml()}</div>
        ${hasMore ? '<div style="text-align:center;margin-top:14px"><button type="button" class="btn btn-ghost btn-sm" id="act-more-btn">Load more</button></div>' : ''}
      </div>`;
    bind(el);
  }

  function bind(el) {
    const set = (k, v) => {
      filters = { ...filters, [k]: v || undefined };
      load(el);
    };
    el.querySelector('#act-admin').onchange = (e) => set('adminId', e.target.value);
    el.querySelector('#act-kind').onchange = (e) => set('kind', e.target.value);
    el.querySelector('#act-module').onchange = (e) => set('module', e.target.value);
    el.querySelector('#act-from').onchange = (e) => set('from', e.target.value);
    el.querySelector('#act-to').onchange = (e) => set('to', e.target.value);
    let t;
    el.querySelector('#act-q').oninput = (e) => {
      clearTimeout(t);
      t = setTimeout(() => set('q', e.target.value.trim()), 400);
    };
    el.querySelector('#act-clear')?.addEventListener('click', () => {
      filters = {};
      load(el);
    });
    el.querySelectorAll('.act-who').forEach((b) => {
      b.onclick = () => b.dataset.admin && set('adminId', b.dataset.admin);
    });
    el.querySelectorAll('.act-more').forEach((b) => {
      b.onclick = () => {
        const d = b.closest('.act-body').querySelector('.act-details');
        d.classList.toggle('hidden');
        b.textContent = d.classList.contains('hidden') ? 'Details' : 'Hide details';
      };
    });
    el.querySelector('#act-more-btn')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      e.target.textContent = 'Loading…';
      try {
        const data = await api(`/activity${qs({ before: items[items.length - 1]?.at })}`);
        items = items.concat(data.items);
        hasMore = data.hasMore;
        render(el);
      } catch (err) {
        alert(err.message);
        e.target.disabled = false;
      }
    });
    el.querySelector('#act-csv').onclick = async (e) => {
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = 'Preparing…';
      try {
        const res = await fetchWithTimeout(apiUrl(`/activity/export.csv${qs()}`), { headers: { Authorization: `Bearer ${getToken()}` } }, 30000);
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ehealth-admin-activity-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          URL.revokeObjectURL(a.href);
          a.remove();
        }, 1000);
      } catch (err) {
        alert(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Download CSV';
      }
    };
  }

  async function load(el) {
    const data = await api(`/activity${qs()}`);
    items = data.items;
    hasMore = data.hasMore;
    meta = { admins: data.admins || [], modules: data.modules || [], stats: data.stats || null };
    // Drawing the page again must not interrupt someone typing in the search box.
    const box = el.querySelector('#act-q');
    const typing = box && document.activeElement === box ? { text: box.value, at: box.selectionStart } : null;
    render(el);
    if (typing) {
      const next = el.querySelector('#act-q');
      next.value = typing.text;
      next.focus();
      next.setSelectionRange(typing.at, typing.at);
    }
  }

  window.loadActivityPage = function loadActivityPage() {
    const el = document.getElementById('page-activity');
    if (!el) return;
    runPage(el, 'Loading activity…', () => load(el), window.loadActivityPage);
  };
})();
