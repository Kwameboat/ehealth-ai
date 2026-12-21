/* Admin → Payments: all money coming in (points, home visits, medicine delivery), with totals,
 * filters, a CSV download, and a chime + note when a new payment arrives (checked every 30 s). */
(function () {
  const POLL_MS = 30000;
  const TYPE_LABELS = { points: 'Points', home_visit: 'Home visit', medicine: 'Medicine delivery' };
  const STATUS_LABELS = { paid: 'Paid', pending: 'Pending', failed: 'Failed', refund_due: 'Refund due', refunded: 'Refunded' };
  let filters = {};
  let data = null;
  let pageTimer = null;

  const esc = (s) => escapeHtml(s == null ? '' : String(s));

  function money(minor, currency) {
    const cur = currency === 'GHS' ? 'GHC' : currency || 'GHC';
    return `${cur} ${(Number(minor || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function moneyMap(map) {
    const parts = Object.entries(map || {}).map(([cur, v]) => money(v, cur));
    return parts.length ? parts.join(' + ') : money(0, 'GHS');
  }

  function qs(extra = {}) {
    const p = new URLSearchParams();
    Object.entries({ ...filters, ...extra }).forEach(([k, v]) => {
      if (v) p.set(k, v);
    });
    const s = p.toString();
    return s ? `?${s}` : '';
  }

  function when(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    const today = new Date();
    const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return `Today ${time}`;
    return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} ${time}`;
  }

  function card(label, value, sub, cls = '') {
    return `<div class="metric-card pay-stat ${cls}"><div class="metric-header"><span>${esc(label)}</span></div><div class="metric-value">${esc(value)}</div><div class="metric-sub">${esc(sub)}</div></div>`;
  }

  function render(el) {
    const s = data.summary;
    const canManage = typeof canAccess === 'function' ? canAccess('payments', 'manage') : true;
    const rows = data.payments || [];
    el.innerHTML = `
      <div class="page-header-row">
        <div>
          <h2 class="page-heading">Payments</h2>
          <p class="muted">All money coming in: points, home visits and medicine delivery. Updates every 30 seconds.</p>
        </div>
        <div class="pay-head-actions">
          <button type="button" class="btn btn-ghost btn-sm" id="pay-refresh">Refresh</button>
          <button type="button" class="btn btn-ghost btn-sm" id="pay-csv">Download CSV</button>
        </div>
      </div>
      <div class="metrics-row pay-stats">
        ${card('Today', moneyMap(s.today), 'paid today')}
        ${card('Last 7 days', moneyMap(s.week), 'paid')}
        ${card('This month', moneyMap(s.month), 'paid')}
        ${card(filters.from || filters.to ? 'Selected dates' : 'All time', moneyMap(s.all), `${s.counts.paid} paid payments`)}
        ${card('Pending', String(s.counts.pending), 'started, not paid yet', s.counts.pending ? 'pay-stat-warn' : '')}
        ${s.counts.refund_due ? card('Refunds due', String(s.counts.refund_due), 'cancelled after paying', 'pay-stat-bad') : ''}
      </div>
      <div class="pay-by-type">
        ${Object.entries(TYPE_LABELS)
          .map(([k, label]) => `<span class="pay-type-pill pay-type-${k}">${esc(label)}: <b>${esc(moneyMap(s.byType[k]))}</b></span>`)
          .join('')}
      </div>
      <div class="act-filters pay-filters">
        <select id="pay-type" aria-label="Type">
          <option value="">All types</option>
          ${Object.entries(TYPE_LABELS).map(([k, l]) => `<option value="${k}" ${filters.type === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        <select id="pay-status" aria-label="Status">
          <option value="">Any status</option>
          ${Object.entries(STATUS_LABELS).map(([k, l]) => `<option value="${k}" ${filters.status === k ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        <label class="act-date">From <input type="date" id="pay-from" value="${esc(filters.from || '')}"></label>
        <label class="act-date">To <input type="date" id="pay-to" value="${esc(filters.to || '')}"></label>
        <input type="search" id="pay-q" placeholder="Search name, email, phone or reference" value="${esc(filters.q || '')}">
        ${Object.keys(filters).length ? '<button type="button" class="btn btn-ghost btn-sm" id="pay-clear">Clear</button>' : ''}
      </div>
      <div class="table-wrap">
        <table class="data-table pay-table">
          <thead><tr><th>When</th><th>Who</th><th>For</th><th>Amount</th><th>Status</th><th>How</th><th>Reference</th>${canManage ? '<th></th>' : ''}</tr></thead>
          <tbody>
            ${
              rows
                .map(
                  (p) => `
              <tr>
                <td class="pay-when">${esc(when(p.paidAt || p.createdAt))}</td>
                <td><div class="pay-name">${esc(p.name || '—')}</div><div class="muted pay-sub">${esc([p.email, p.phone ? '+' + String(p.phone).replace(/^\+/, '') : ''].filter(Boolean).join(' · '))}</div></td>
                <td><span class="pay-type-pill pay-type-${esc(p.type)}">${esc(TYPE_LABELS[p.type] || p.type)}</span><div class="pay-sub">${esc(p.description)}</div></td>
                <td class="pay-amount">${esc(money(p.amountMinor, p.currency))}</td>
                <td><span class="pay-status pay-status-${esc(p.status)}">${esc(STATUS_LABELS[p.status] || p.status)}</span></td>
                <td>${esc(p.method)}${p.channel ? `<div class="muted pay-sub">${esc(p.channel)}</div>` : ''}</td>
                <td><code class="pay-ref">${esc(p.reference || '—')}</code></td>
                ${canManage ? `<td>${p.canRecheck ? `<button type="button" class="btn btn-ghost btn-sm pay-recheck" data-id="${esc(p.id)}" title="Ask Paystack if this was paid">Check with Paystack</button>` : ''}</td>` : ''}
              </tr>`
                )
                .join('') || `<tr><td colspan="${canManage ? 8 : 7}">No payments ${Object.keys(filters).length ? 'match these filters' : 'yet'}</td></tr>`
            }
          </tbody>
        </table>
      </div>
      <p class="muted pay-foot">${rows.length < data.total ? `Showing the latest ${rows.length} of ${data.total}. Narrow the dates to see older ones, or download the CSV.` : `${data.total} payment${data.total === 1 ? '' : 's'}`} · Updated ${esc(new Date(data.generatedAt).toLocaleTimeString())}</p>`;

    const apply = () => {
      filters = {
        type: el.querySelector('#pay-type').value,
        status: el.querySelector('#pay-status').value,
        from: el.querySelector('#pay-from').value,
        to: el.querySelector('#pay-to').value,
        q: el.querySelector('#pay-q').value.trim(),
      };
      Object.keys(filters).forEach((k) => !filters[k] && delete filters[k]);
      load(el);
    };
    ['#pay-type', '#pay-status', '#pay-from', '#pay-to'].forEach((id) => el.querySelector(id).addEventListener('change', apply));
    let t;
    el.querySelector('#pay-q').addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(apply, 400);
    });
    el.querySelector('#pay-clear')?.addEventListener('click', () => {
      filters = {};
      load(el);
    });
    el.querySelector('#pay-refresh').onclick = () => load(el);
    el.querySelectorAll('.pay-recheck').forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        btn.textContent = 'Checking…';
        try {
          const r = await api('/payments/recheck', { method: 'POST', body: JSON.stringify({ id: btn.dataset.id }) });
          alert(r.paid ? 'Paystack confirms this was paid. It is now marked paid (points added where due).' : `Not paid yet. Paystack says: ${r.paystackStatus}.`);
          load(el);
        } catch (err) {
          alert(err.message);
          btn.disabled = false;
          btn.textContent = 'Check with Paystack';
        }
      };
    });
    el.querySelector('#pay-csv').onclick = async (e) => {
      const btn = e.target;
      btn.disabled = true;
      btn.textContent = 'Preparing…';
      try {
        const res = await fetchWithTimeout(apiUrl(`/payments/export.csv${qs()}`), { headers: { Authorization: `Bearer ${getToken()}` } }, 30000);
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ehealth-payments-${new Date().toISOString().slice(0, 10)}.csv`;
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
    data = await api(`/payments${qs()}`);
    render(el);
  }

  function pageVisible() {
    const el = document.getElementById('page-payments');
    return el && !el.classList.contains('hidden') && el.offsetParent !== null;
  }

  window.loadPaymentsPage = function loadPaymentsPage() {
    const el = document.getElementById('page-payments');
    if (!el) return;
    runPage(el, 'Loading payments…', () => load(el), window.loadPaymentsPage);
    clearInterval(pageTimer);
    pageTimer = setInterval(() => {
      if (!pageVisible()) {
        clearInterval(pageTimer);
        return;
      }
      // Quiet refresh; keep the page if the network blips.
      api(`/payments${qs()}`)
        .then((d) => {
          data = d;
          const focused = document.activeElement && document.activeElement.id === 'pay-q';
          if (!focused) render(el);
        })
        .catch(() => {});
    }, POLL_MS);
  };

  // ---- New payment alert (any page) ----
  let seen = null; // ids of paid payments already known
  const chime = new Audio('/admin/eh-chime.mp3');
  chime.preload = 'auto';

  function note(text) {
    const old = document.querySelector('.eh-pay-note');
    if (old) old.remove();
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'eh-pay-note';
    el.setAttribute('role', 'status');
    el.style.cssText =
      'position:fixed;right:20px;bottom:96px;z-index:9999;max-width:360px;text-align:left;padding:14px 16px;border-radius:12px;border:1px solid #16a34a;background:#0f2a1c;color:#f8fafc;font:14px/1.4 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.4);cursor:pointer';
    el.innerHTML = '<strong style="display:block;margin-bottom:4px">💰 Payment received</strong>';
    el.appendChild(document.createTextNode(text));
    el.onclick = () => {
      el.remove();
      if (typeof window.showPage === 'function') window.showPage('payments');
    };
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 30000);
  }

  async function checkNew() {
    try {
      if (typeof getToken !== 'function' || !getToken()) {
        seen = null;
        return;
      }
      if (typeof canAccess === 'function' && !canAccess('payments')) return;
      const d = await api('/payments?status=paid&limit=30', {}, 0, { silentAuth: true });
      const list = d.payments || [];
      if (seen) {
        const fresh = list.filter((p) => !seen.has(p.id));
        if (fresh.length) {
          chime.currentTime = 0;
          chime.play().catch(() => {});
          const p = fresh[0];
          const who = p.name || p.email || 'a patient';
          note(
            fresh.length === 1
              ? `${money(p.amountMinor, p.currency)} from ${who} — ${TYPE_LABELS[p.type] || p.type}: ${p.description}`
              : `${fresh.length} new payments, latest ${money(p.amountMinor, p.currency)} from ${who}.`
          );
          if (pageVisible()) window.loadPaymentsPage();
        }
      }
      seen = new Set(list.map((p) => p.id));
    } catch {
      /* try again next time */
    }
  }

  setTimeout(checkNew, 4000);
  setInterval(checkNew, POLL_MS);
})();
