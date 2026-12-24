const TOKEN_KEY = 'medassistant_admin_token';
const ADMIN_KEY = 'medassistant_admin_user';

function siteOrigin() {
  return window.location.origin;
}

function apiBaseOrigin() {
  const cfg = window.__EHEALTH_CONFIG__ || {};
  const fromCfg = cfg.apiUrl && String(cfg.apiUrl).replace(/\/$/, '');
  if (fromCfg) return fromCfg;
  return window.location.origin.replace(/\/$/, '');
}

function apiUrl(path) {
  return `${apiBaseOrigin()}/admin/api${path}`;
}

function healthUrl(recover = false) {
  return `${apiBaseOrigin()}${recover ? '/api/health?recover=1' : '/api/health'}`;
}

window.ehealthApiOrigin = apiBaseOrigin;

async function fetchWithTimeout(url, options = {}, ms = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, cache: 'no-store' });
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('Request timed out — check Railway API is running');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

let modalCallback = null;
let selectedUserId = null;

const PAGE_TITLES = {
  dashboard: 'eHealth AI — Clinical Intelligence',
  analytics: 'Analytics',
  users: 'Patient Records',
  points: 'AI Logic Control',
  system: 'System Status',
  packages: 'Points Shop — Pricing',
  whatsapp: 'WhatsApp Management',
  doctors: 'Doctor Management',
  homevisits: 'Home Visits',
  broadcasts: 'Health Broadcasts',
  payments: 'Payments',
  delivery: 'Medicine Delivery',
  settings: 'Settings & API Keys',
  password: 'Change Password',
  team: 'Team & Access',
  activity: 'Activity Log',
  privacy: 'Privacy & Consent',
  backups: 'Backups',
};

function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}

function setSession(token, admin) {
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(ADMIN_KEY, JSON.stringify(admin));
}

function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(ADMIN_KEY);
}


// ---- Access control (what this admin may see and change) ----
// Page → module key on the server (services/adminAccess.js). null = everyone.
const PAGE_MODULE = {
  dashboard: 'dashboard',
  analytics: 'analytics',
  users: 'users',
  points: 'points',
  system: 'system',
  packages: 'packages',
  doctors: 'doctors',
  homevisits: 'homevisits',
  broadcasts: 'broadcasts',
  payments: 'payments',
  delivery: 'delivery',
  whatsapp: 'whatsapp',
  settings: 'settings',
  password: null,
  team: 'owner',
  activity: 'activity',
  privacy: 'settings',
  backups: 'owner',
};
const PAGE_ORDER = Object.keys(PAGE_MODULE);
const ACCESS_RANK = { none: 0, view: 1, manage: 2 };

function currentAdmin() {
  try {
    return JSON.parse(localStorage.getItem(ADMIN_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

function isOwner(admin = currentAdmin()) {
  // Sessions saved before roles existed have no role: they were the owner.
  return !admin.role || admin.role === 'owner';
}

function accessLevel(module, admin = currentAdmin()) {
  if (!module) return 'manage';
  if (isOwner(admin)) return 'manage';
  if (module === 'owner') return 'none';
  return (admin.permissions && admin.permissions[module]) || 'none';
}

function canAccess(module, level = 'view') {
  return ACCESS_RANK[accessLevel(module)] >= ACCESS_RANK[level];
}

function pageAllowed(name) {
  return canAccess(PAGE_MODULE[name] === undefined ? 'owner' : PAGE_MODULE[name], 'view');
}

function firstAllowedPage() {
  return PAGE_ORDER.find((p) => p !== 'password' && pageAllowed(p)) || 'password';
}

function roleLabel(admin = currentAdmin()) {
  if (isOwner(admin)) return 'Owner · full access';
  const n = Object.values(admin.permissions || {}).filter((v) => v !== 'none').length;
  return `Staff · ${n} module${n === 1 ? '' : 's'}`;
}

/** Show only the menu items and buttons this admin is allowed to use. */
function applyAdminAccess() {
  const admin = currentAdmin();
  const locked = Boolean(admin.mustChangePassword);
  document.querySelectorAll('.nav-item[data-page]').forEach((btn) => {
    const page = btn.dataset.page;
    btn.classList.toggle('hidden', locked ? page !== 'password' : !pageAllowed(page));
  });
  const emergency = document.getElementById('emergency-btn');
  if (emergency) emergency.classList.toggle('hidden', locked || !(canAccess('points', 'manage') || canAccess('settings', 'manage')));
  const fab = document.getElementById('fab-btn');
  if (fab) fab.classList.toggle('hidden', locked || !canAccess('users'));
  const gear = document.querySelector('.icon-btn[data-page="settings"]');
  if (gear) gear.classList.toggle('hidden', locked || !canAccess('settings'));
  const search = document.querySelector('.search-wrap');
  if (search) search.classList.toggle('hidden', locked || !canAccess('users'));
  const name = admin.fullName || admin.username || 'Admin';
  const nameEl = document.getElementById('admin-name');
  if (nameEl) nameEl.textContent = name;
  const roleEl = document.getElementById('admin-role');
  if (roleEl) roleEl.textContent = roleLabel(admin);
  const av = document.getElementById('admin-avatar');
  if (av) av.textContent = initials(name);
}
window.applyAdminAccess = applyAdminAccess;

// Pages that only show information: no view-only banner or hidden buttons.
const READ_ONLY_PAGES = new Set(['dashboard', 'analytics', 'activity']);
const READONLY_KEEP = /retry|refresh|revert|reload|search|filter|view|details|close|cancel|load more|show|copy/i;

/** On a view-only page, hide the buttons that change things (the server refuses them anyway). */
function applyReadonly(section) {
  if (!section || !section.classList.contains('readonly')) return;
  section.querySelectorAll('button, .btn').forEach((b) => {
    if (b.closest('.readonly-banner')) return;
    if (b.classList.contains('page-retry') || READONLY_KEEP.test(b.textContent || '')) return;
    if (/(^|[\s-])tabs?($|\s)/.test(b.className) || b.closest('[role="tablist"]')) return;
    b.classList.add('ro-hidden');
  });
}

const readonlyObserver = new MutationObserver(() => {
  document.querySelectorAll('.page.readonly:not(.hidden)').forEach(applyReadonly);
});

async function waitForDbReady(maxMs = 8000) {
  const started = Date.now();
  while (Date.now() - started < maxMs) {
    try {
      const res = await fetchWithTimeout(healthUrl(false), {}, 5000);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.db === true) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  return false;
}

async function tryRecoverDb(maxAttempts = 3) {
  for (let i = 0; i < maxAttempts; i += 1) {
    try {
      const res = await fetchWithTimeout(healthUrl(true), {}, 12000);
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.db === true) return true;
    } catch {
      /* retry */
    }
    if (i < maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  return false;
}

async function api(path, options = {}, attempt = 0, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetchWithTimeout(apiUrl(path), { ...options, headers }, opts.timeoutMs || 12000);
  } catch (err) {
    if (attempt < 1 && path !== '/login') {
      await new Promise((r) => setTimeout(r, 600));
      return api(path, options, attempt + 1, opts);
    }
    throw err.message ? err : new Error('Failed to fetch');
  }
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json().catch(() => ({})) : {};
  if (res.status === 401 && path !== '/login' && !opts.silentAuth) {
    throw new Error('Session expired — please sign in again');
  }
  if (!res.ok) {
    if (res.status === 503 && attempt < 2) {
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      return api(path, options, attempt + 1, opts);
    }
    if (res.status === 404) {
      throw new Error(
        'API not found (404). Check Railway API URL in app-config.js and /api/health on the API host.'
      );
    }
    const detail = data?.error?.detail || data?.error?.wasm || data?.error;
    const hint = data?.error?.hint || data?.hint;
    const fix = data?.error?.fix;
    const base = data?.error?.message || `Request failed (${res.status})`;
    throw new Error([base, typeof detail === 'string' ? detail : null, hint, fix].filter(Boolean).join(' — '));
  }
  return data;
}

function showLogin() {
  document.getElementById('login-view').classList.remove('hidden');
  document.getElementById('app-view').classList.add('hidden');
}

function showApp() {
  document.getElementById('login-view').classList.add('hidden');
  document.getElementById('app-view').classList.remove('hidden');
  applyAdminAccess();
  const content = document.querySelector('.page-content');
  if (content) readonlyObserver.observe(content, { childList: true, subtree: true });
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  e.stopPropagation();
  const errEl = document.getElementById('login-error');
  const btn = e.target.querySelector('button[type="submit"]');
  errEl.classList.add('hidden');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Signing in…';
  }
  try {
    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;
    const res = await fetchWithTimeout(
      apiUrl('/login'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      },
      25000
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || data?.error?.detail || `Login failed (${res.status})`;
      throw new Error(msg);
    }
    if (!data?.token) throw new Error('Login response missing token — RESTART Node.js in cPanel');
    setSession(data.token, data.admin);
    showApp();
    showPage(data.admin?.mustChangePassword ? 'password' : firstAllowedPage());
  } catch (err) {
    clearSession();
    const msg = err.message || 'Login failed';
    errEl.textContent =
      msg.includes('timed out') || msg === 'Failed to fetch'
        ? 'Server not responding. Use https://www.ehealthaigh.com/admin then RESTART Node.js'
        : msg.includes('Invalid credentials')
          ? 'Invalid username or password.'
          : msg;
    errEl.classList.remove('hidden');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Sign in to dashboard';
    }
  }
}

document.getElementById('login-form')?.addEventListener('submit', handleLoginSubmit);

let lastAccessRefresh = Date.now();
/** Pick up permission changes an owner made while this tab was open. */
function refreshAccessSoon() {
  if (Date.now() - lastAccessRefresh < 30000 || !getToken()) return;
  lastAccessRefresh = Date.now();
  api('/session', {}, 0, { silentAuth: true })
    .then((data) => {
      if (!data?.admin) return;
      const before = JSON.stringify(currentAdmin());
      setSession(getToken(), data.admin);
      if (JSON.stringify(data.admin) !== before) {
        applyAdminAccess();
        const active = document.querySelector('.nav-item.active')?.dataset.page;
        if (active && !pageAllowed(active)) showPage(firstAllowedPage());
      }
    })
    .catch((err) => {
      if (/turned off|no longer exists|password was changed|expired admin session/i.test(err.message || '')) {
        clearSession();
        showLogin();
      }
    });
}

function showPage(name) {
  refreshAccessSoon();
  const me = currentAdmin();
  if (me.mustChangePassword) name = 'password';
  else if (!document.getElementById(`page-${name}`) || !pageAllowed(name)) name = firstAllowedPage();
  const section = document.getElementById(`page-${name}`);
  const level = accessLevel(PAGE_MODULE[name]);
  section.classList.toggle('readonly', level === 'view' && !READ_ONLY_PAGES.has(name));
  let banner = document.getElementById('readonly-banner');
  if (level === 'view' && !READ_ONLY_PAGES.has(name)) {
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'readonly-banner';
      banner.className = 'readonly-banner';
      banner.textContent = 'View only — you can look but not make changes here. Ask an owner if you need more access.';
    }
    section.parentNode.insertBefore(banner, section);
    banner.classList.remove('hidden');
  } else if (banner) {
    banner.classList.add('hidden');
  }
  document.querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.page === name));
  document.querySelector(`.sidebar-nav .nav-item[data-page="${name}"]`)?.scrollIntoView({ block: 'nearest' });
  document.querySelectorAll('.page').forEach((p) => p.classList.add('hidden'));
  document.getElementById(`page-${name}`).classList.remove('hidden');
  document.getElementById('page-title').textContent = PAGE_TITLES[name] || name;
  const loaders = {
    dashboard: () => window.loadDashboard?.(),
    analytics: loadAnalytics,
    users: loadUsers,
    points: loadPointRules,
    system: loadSystem,
    packages: loadPackages,
    whatsapp: () => (typeof loadWhatsApp === 'function' ? loadWhatsApp() : undefined),
    doctors: loadDoctors,
    homevisits: () => (typeof window.loadHomeVisits === 'function' ? window.loadHomeVisits() : undefined),
    broadcasts: loadBroadcasts,
    payments: () => window.loadPaymentsPage?.(),
    delivery: loadDelivery,
    settings: loadSettings,
    password: () => (typeof window.loadPasswordPage === 'function' ? window.loadPasswordPage() : undefined),
    team: () => (typeof window.loadTeamPage === 'function' ? window.loadTeamPage() : undefined),
    activity: () => (typeof window.loadActivityPage === 'function' ? window.loadActivityPage() : undefined),
    privacy: () => window.loadPrivacyPage?.(),
    backups: () => window.loadBackupsPage?.(),
  };
  if (loaders[name]) loaders[name]();
  setTimeout(() => applyReadonly(section), 0);
}

function openModal(title, bodyHtml, onConfirm, confirmLabel = 'Save') {
  document.getElementById('modal-title').textContent = title;
  document.getElementById('modal-body').innerHTML = bodyHtml;
  document.getElementById('modal-confirm').textContent = confirmLabel;
  document.getElementById('modal').classList.remove('hidden');
  modalCallback = onConfirm;
}

function closeModal() {
  document.getElementById('modal').classList.add('hidden');
  modalCallback = null;
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
}

function showPageError(el, err, retry) {
  const msg = escapeHtml(err.message || 'Request failed');
  const isDb = msg.includes('Database not ready') || msg.includes('503') || msg.includes('Cannot write database');
  const hint = isDb
    ? '<p class="muted">The server is attempting automatic database recovery. Click <strong>Retry</strong> or wait a moment.<br>If this persists: <code>bash ~/ehealth-ai/cpanel/repair-production.sh</code> then cPanel → Node.js → RESTART.</p>'
    : '<p class="muted">cPanel → Node.js → RESTART, then check <a href="/api/health?recover=1" target="_blank">/api/health?recover=1</a>.</p>';
  el.innerHTML = `<motion class="panel"><p class="error-msg">${msg}</p>${hint}<button type="button" class="btn btn-primary btn-sm page-retry">Retry</button></div>`.replace(
    '<motion class',
    '<div class'
  );
  el.querySelector('.page-retry')?.addEventListener('click', retry);
}

async function runPage(el, loadingText, fn, retry) {
  el.innerHTML = `<p class="muted page-loading">${loadingText}</p>`;
  const slowTimer = setTimeout(() => {
    // The page may already be drawn and only waiting for its rows.
    if (!el.querySelector('.page-loading')) return;
    el.innerHTML = `<p class="muted">${loadingText}<br><small>Taking longer than usual…</small></p>
      <button type="button" class="btn btn-primary btn-sm page-retry" style="margin-top:12px">Retry now</button>`;
    el.querySelector('.page-retry')?.addEventListener('click', () => {
      clearTimeout(slowTimer);
      (retry || (() => runPage(el, loadingText, fn, retry)))();
    });
  }, 6000);
  try {
    await fn();
    clearTimeout(slowTimer);
  } catch (err) {
    clearTimeout(slowTimer);
    const msg = String(err.message || err);
    if (/session expired/i.test(msg)) {
      clearSession();
      showLogin();
      return;
    }
    const is503 = /503|Database not ready|timed out|recover|unavailable/i.test(msg);
    if (is503 && !el.dataset.recovering) {
      el.dataset.recovering = '1';
      el.innerHTML = `<p class="muted">Recovering database… retrying.</p>`;
      await new Promise((r) => setTimeout(r, 700));
      delete el.dataset.recovering;
      return runPage(el, loadingText, fn, retry);
    }
    showPageError(el, err, retry || (() => runPage(el, loadingText, fn, retry)));
  }
}

function formatDate(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString();
}

function formatTimeShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function initials(name, email) {
  const src = name || email || '?';
  const parts = src.trim().split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

function riskFromBalance(balance, isActive) {
  if (!isActive) return { cls: 'risk-critical', label: 'Disabled' };
  if (balance < 10) return { cls: 'risk-critical', label: 'Critical' };
  if (balance < 50) return { cls: 'risk-moderate', label: 'Moderate' };
  return { cls: 'risk-low', label: 'Low' };
}

// The Dashboard page (3D) lives in dashboard3d.js and sets window.loadDashboard.

function renderEvents(recentUsage, stats) {
  const items = [];
  const lowBalance = recentUsage.find((r) => r.status === 'insufficient_points');
  if (lowBalance) {
    items.push(`
      <div class="event-row">
        <div class="event-icon danger">⚠</div>
        <div class="event-body">
          <strong>Insufficient Points — Access Blocked</strong>
          <span>${escapeHtml(lowBalance.email || 'User')} · Feature: ${escapeHtml(lowBalance.feature_key)}</span>
        </div>
        <span class="event-time">${formatTimeShort(lowBalance.created_at)}</span>
        <button type="button" class="btn-review red" data-goto-users>Review</button>
      </div>`);
  }
  if (stats.usageToday > 0) {
    items.push(`
      <div class="event-row">
        <div class="event-icon info">ℹ</div>
        <div class="event-body">
          <strong>System Activity — ${stats.usageToday} operations today</strong>
          <span>${stats.transactionsToday} point transactions · ${stats.pointsDebitedToday} pts debited</span>
        </div>
        <span class="event-time">Live</span>
        <button type="button" class="btn-review blue" data-goto-analytics>Logs</button>
      </div>`);
  }
  recentUsage.slice(0, 3).forEach((r) => {
    if (r.status === 'insufficient_points') return;
    items.push(`
      <div class="event-row">
        <div class="event-icon info">✓</div>
        <div class="event-body">
          <strong>${escapeHtml(r.feature_key)} completed</strong>
          <span>${escapeHtml(r.email || 'Anonymous')} · ${r.points_charged} points charged</span>
        </div>
        <span class="event-time">${formatTimeShort(r.created_at)}</span>
        <button type="button" class="btn-review blue" data-goto-analytics>Logs</button>
      </div>`);
  });
  if (!items.length) {
    return '<p class="muted" style="padding:20px">No critical events. System operating normally.</p>';
  }
  return items.join('');
}

async function loadAnalytics() {
  const el = document.getElementById('page-analytics');
  await runPage(el, 'Loading analytics…', async () => {
  const { stats: s } = await api('/dashboard');

  el.innerHTML = `
    <div class="mini-stats" style="margin-bottom:24px">
      <div class="mini-stat"><div class="label">Transactions today</div><div class="val">${s.transactionsToday}</div></div>
      <div class="mini-stat"><div class="label">Usage today</div><div class="val">${s.usageToday}</div></div>
      <div class="mini-stat"><div class="label">Points debited</div><div class="val orange">${s.pointsDebitedToday}</div></div>
      <div class="mini-stat"><div class="label">Total users</div><div class="val">${s.users}</div></div>
    </div>
    <div class="dashboard-mid">
      <div class="panel">
        <div class="panel-head"><h3>Point Transactions</h3></div>
        <div id="tx-filters"></div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Time</th><th>User</th><th>Amount</th><th>Balance</th><th>Type</th></tr></thead>
          <tbody id="tx-rows"></tbody>
        </table></div>
        <p id="tx-foot"></p>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Usage Logs</h3></div>
        <div id="usage-filters"></div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Time</th><th>User</th><th>Feature</th><th>Points</th><th>Status</th></tr></thead>
          <tbody id="usage-rows"></tbody>
        </table></div>
        <p id="usage-foot"></p>
      </div>
    </div>`;

  const F = AdminFilters;
  const txSlot = el.querySelector('#tx-filters');
  const usageSlot = el.querySelector('#usage-filters');
  await Promise.all([
    F.server({
      slot: txSlot,
      foot: el.querySelector('#tx-foot'),
      key: 'transactions',
      path: '/transactions',
      pageSize: 25,
      fields: [
        { key: 'q', type: 'search', label: 'Search name, email or note' },
        { key: 'type', type: 'select', label: 'Type', options: [['', 'All types']] },
        { key: 'direction', type: 'select', label: 'Added or used', options: [['', 'Added and used'], ['in', 'Points added'], ['out', 'Points used']] },
        { key: 'dates', type: 'dates', label: 'Any date' },
      ],
      count: (d) => [d.transactions.length, d.total],
      paint: (d) => {
        F.setOptions(txSlot, 'type', [['', 'All types'], ...d.types.map((t) => [t, F.words(t)])]);
        el.querySelector('#tx-rows').innerHTML = d.transactions.map((t) => `
            <tr>
              <td>${formatDate(t.created_at)}</td>
              <td>${escapeHtml(t.email || t.user_id?.slice(0, 8) || '—')}</td>
              <td style="color:${t.amount >= 0 ? 'var(--success)' : 'var(--danger)'}">${t.amount > 0 ? '+' : ''}${t.amount}</td>
              <td>${t.balance_after}</td>
              <td>${escapeHtml(t.type)}</td>
            </tr>`).join('') || '<tr><td colspan="5">No transactions match</td></tr>';
      },
    }),
    F.server({
      slot: usageSlot,
      foot: el.querySelector('#usage-foot'),
      key: 'usage',
      path: '/usage',
      pageSize: 25,
      fields: [
        { key: 'q', type: 'search', label: 'Search name or email' },
        { key: 'feature', type: 'select', label: 'Feature', options: [['', 'All features']] },
        { key: 'status', type: 'select', label: 'Status', options: [['', 'Any status']] },
        { key: 'dates', type: 'dates', label: 'Any date' },
      ],
      count: (d) => [d.usage.length, d.total],
      paint: (d) => {
        F.setOptions(usageSlot, 'feature', [['', 'All features'], ...d.features.map((f) => [f, F.words(f)])]);
        F.setOptions(usageSlot, 'status', [['', 'Any status'], ...d.statuses.map((f) => [f, F.words(f)])]);
        el.querySelector('#usage-rows').innerHTML = d.usage.map((u) => `
            <tr>
              <td>${formatDate(u.created_at)}</td>
              <td>${escapeHtml(u.email || '—')}</td>
              <td><code>${escapeHtml(u.feature_key)}</code></td>
              <td>${u.points_charged}</td>
              <td><span class="pill ${u.status === 'success' ? 'pill-stable' : 'pill-warn'}">${escapeHtml(u.status)}</span></td>
            </tr>`).join('') || '<tr><td colspan="5">No usage matches</td></tr>';
      },
    }),
  ]);
  }, loadAnalytics);
}

async function loadUsers() {
  const el = document.getElementById('page-users');
  await runPage(el, 'Loading patient records…', async () => {
  el.innerHTML = `
    <div class="page-intro">
      <div>
        <h2>Patient Records</h2>
        <p>Active caseload monitoring with real-time AI triage updates</p>
      </div>
      <button type="button" class="btn btn-primary btn-sm" id="refresh-users">↻ Refresh</button>
    </div>
    <div class="mini-stats" id="users-stats"></div>
    <div id="users-filters"></div>
    <div class="patients-layout">
      <div>
        <div class="patients-main panel" style="padding:0;overflow:hidden">
          <table class="data-table">
            <thead>
              <tr>
                <th>Patient Name</th>
                <th>Last Activity</th>
                <th>Points Balance</th>
                <th>Risk Level</th>
              </tr>
            </thead>
            <tbody id="users-tbody"></tbody>
          </table>
        </div>
        <p id="users-foot"></p>
      </div>
      <div id="user-detail" class="detail-panel empty">
        Select a patient to view profile
      </div>
    </div>`;

  document.getElementById('refresh-users').onclick = () => loadUsers();
  await AdminFilters.server({
    slot: el.querySelector('#users-filters'),
    foot: el.querySelector('#users-foot'),
    key: 'users',
    path: '/users',
    pageSize: 100,
    fields: [
      { key: 'q', type: 'search', label: 'Search name, email, phone or ID' },
      { key: 'status', type: 'select', label: 'Account', options: [['', 'All accounts'], ['active', 'Active'], ['disabled', 'Disabled']] },
      { key: 'risk', type: 'select', label: 'Risk level', options: [['', 'Any risk level'], ['critical', 'Critical (under 10 pts)'], ['moderate', 'Moderate (10–49 pts)'], ['low', 'Low (50 pts or more)']] },
      { key: 'dates', type: 'dates', label: 'Joined any time' },
      { key: 'sort', type: 'select', label: 'Sort', default: 'newest', options: [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['active', 'Latest activity'], ['name', 'Name A–Z'], ['points_high', 'Most points'], ['points_low', 'Fewest points']] },
    ],
    count: (d) => [d.users.length, d.total],
    paint: (d) => {
      el.querySelector('#users-stats').innerHTML = `
        <div class="mini-stat"><div class="label">Total Active</div><div class="val">${d.stats.active}</div></div>
        <div class="mini-stat"><div class="label">High Risk</div><div class="val red">${d.stats.highRisk}</div></div>
        <div class="mini-stat"><div class="label">Low Balance</div><div class="val orange">${d.stats.lowBalance}</div></div>
        <div class="mini-stat"><div class="label">Registered</div><div class="val">${d.stats.registered}</div></div>`;
      el.querySelector('#users-tbody').innerHTML =
        d.users.map((u) => renderUserRow(u)).join('') || '<tr><td colspan="4">No patients match</td></tr>';
      el.querySelectorAll('#users-tbody tr[data-user-id]').forEach((row) => {
        row.onclick = () => selectUser(row.dataset.userId);
      });
    },
  });

  if (selectedUserId && el.querySelector(`#users-tbody tr[data-user-id="${selectedUserId}"]`)) {
    selectUser(selectedUserId);
  }
  }, loadUsers);
}

function renderUserRow(u) {
  const risk = riskFromBalance(u.pointsBalance, u.isActive);
  return `
    <tr data-user-id="${u.id}" class="${selectedUserId === u.id ? 'selected' : ''}">
      <td>
        <div class="patient-cell">
          <div class="patient-avatar">${initials(u.fullName, u.email)}</div>
          <div>
            <div class="patient-name">${escapeHtml(u.fullName || u.email.split('@')[0])}</div>
            <div class="patient-id">ID: ${u.id.slice(0, 8).toUpperCase()}</div>
          </div>
        </div>
      </td>
      <td>${formatDate(u.updatedAt || u.createdAt)}</td>
      <td><strong>${u.pointsBalance}</strong> pts</td>
      <td><span class="risk-dot ${risk.cls}">${risk.label}</span></td>
    </tr>`;
}

async function selectUser(userId) {
  selectedUserId = userId;
  document.querySelectorAll('#users-tbody tr').forEach((r) => {
    r.classList.toggle('selected', r.dataset.userId === userId);
  });

  const panel = document.getElementById('user-detail');
  panel.classList.remove('empty');
  panel.innerHTML = '<p class="muted">Loading…</p>';

  const { user, transactions } = await api(`/users/${userId}`);
  const risk = riskFromBalance(user.pointsBalance, user.isActive);
  const lastTx = transactions[0];

  panel.innerHTML = `
    <div class="detail-header">
      <button type="button" class="icon-btn" id="close-detail" title="Close">×</button>
    </div>
    <div class="detail-profile">
      <div class="big-avatar">${initials(user.fullName, user.email)}</div>
      <h3>${escapeHtml(user.fullName || user.email.split('@')[0])}</h3>
      <p class="muted" style="font-size:0.8rem">ID: ${user.id.slice(0, 12)}…</p>
      <p class="muted" style="font-size:0.8rem">${escapeHtml(user.email)}</p>
      ${user.phone ? `<p class="muted" style="font-size:0.8rem"><a href="tel:+${escapeHtml(user.phone)}" style="color:inherit">+${escapeHtml(user.phone)}</a></p>` : ''}
      ${user.lastDevice ? `<p class="muted" style="font-size:0.75rem" title="Phone and browser used at last sign-in">📱 ${escapeHtml(user.lastDevice)}</p>` : ''}
      <div class="detail-tags">
        <span class="tag">${user.pointsBalance} Points</span>
        <span class="tag">${user.isActive ? 'Active' : 'Disabled'}</span>
        <span class="tag">${risk.label} Risk</span>
      </div>
    </div>
    ${user.pointsBalance < 20 ? `
    <div class="alert-card">
      <p><strong>Low point balance.</strong> User may be blocked from AI features.${isOwner() ? ' Consider adding credit.' : ' An owner can add credit.'}</p>
      ${isOwner() ? `<div class="alert-actions">
        <button type="button" class="btn-review red" id="quick-credit">Add credit</button>
      </div>` : ''}
    </div>` : ''}
    <p class="muted" style="font-size:0.78rem;margin-bottom:8px">Recent activity</p>
    <p style="font-size:0.85rem">${lastTx ? `${lastTx.type}: ${lastTx.amount > 0 ? '+' : ''}${lastTx.amount} pts` : 'No transactions yet'}</p>
    <div class="detail-actions">
      ${isOwner() || canAccess('users', 'manage') ? `<button type="button" class="btn-action-primary" id="manage-user-btn">${isOwner() ? 'Add credit &amp; manage account' : 'Manage account'}</button>` : ''}
      <button type="button" class="btn-action-outline" id="view-tx-btn">View Transactions</button>
    </div>
    ${privacyDetailHtml(user)}`;

  document.getElementById('close-detail').onclick = () => {
    selectedUserId = null;
    panel.classList.add('empty');
    panel.innerHTML = 'Select a patient to view profile';
    document.querySelectorAll('#users-tbody tr').forEach((r) => r.classList.remove('selected'));
  };
  const manageBtn = document.getElementById('manage-user-btn');
  if (manageBtn) manageBtn.onclick = () => openUserModal(userId);
  document.getElementById('quick-credit')?.addEventListener('click', () => openUserModal(userId));
  document.getElementById('view-tx-btn').onclick = () => showPage('analytics');
  bindPrivacyDetail(user);
}

// ---- Patient privacy: consent status, data copy, delete on request (Data Protection Act, 2012) ----
function privacyDetailHtml(user) {
  const c = user.consent || {};
  const when = c.acceptedAt ? new Date(c.acceptedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  let status;
  if (c.accepted) status = `<span class="pill pill-stable">Agreed ${escapeHtml(when)}</span>`;
  else if (c.acceptedVersion) status = '<span class="pill pill-warn">Must agree to the updated notice</span>';
  else status = '<span class="pill pill-warn">Has not agreed yet</span>';
  const optional = Object.entries(c.optional || {})
    .filter(([, v]) => v)
    .map(([k]) => (k === 'health_tips' ? 'health tips' : k === 'improve_service' ? 'service improvement' : k));
  const canManage = canAccess('users', 'manage');
  return `
    <div class="pv-detail">
      <p class="muted" style="font-size:0.78rem;margin-bottom:6px">Privacy &amp; consent</p>
      <div>${status}</div>
      <p class="muted" style="font-size:0.78rem;margin-top:6px">Optional: ${optional.length ? escapeHtml(optional.join(', ')) : 'none'}</p>
      ${canManage ? `<div class="pv-detail-actions">
        <button type="button" class="btn btn-ghost btn-sm" id="pv-reset-code-btn">Password reset code</button>
        <button type="button" class="btn btn-ghost btn-sm" id="pv-export-btn">Download their data</button>
        <button type="button" class="btn btn-ghost btn-sm pv-danger" id="pv-delete-btn">Delete account &amp; data</button>
      </div>` : ''}
    </div>`;
}

function bindPrivacyDetail(user) {
  document.getElementById('pv-reset-code-btn')?.addEventListener('click', () => {
    openModal(
      'Give a password reset code?',
      `<p>For a patient who forgot their password and cannot get the code by email or text message.</p>
       <p><strong>First check it is really ${escapeHtml(user.fullName || user.email)}</strong>: call the phone number on
        the account, or ask for details only they know. Never give a code to someone who only says who they are.</p>
       <p class="muted" style="font-size:0.82rem">The code works once, for 24 hours. In the app they tap
        <em>Forgot password?</em> → <em>I already have a code</em>.</p>
       <div id="pv-code-out"></div>
       <p class="error-msg hidden" id="pv-code-err"></p>`,
      async () => {
        const out = document.getElementById('pv-code-out');
        const err = document.getElementById('pv-code-err');
        if (out.dataset.done) return closeModal();
        try {
          const r = await api(`/users/${user.id}/password-reset-code`, { method: 'POST' });
          out.dataset.done = '1';
          out.innerHTML = `<div class="reset-code-box"><div class="reset-code">${escapeHtml(r.code)}</div>
            <p class="muted" style="font-size:0.82rem">Sign in with: <strong>${escapeHtml(r.signInWith || '')}</strong> · valid ${r.expiresInHours} hours, one use.
            Read it out; do not send it to a number that is not on the account.</p></div>`;
          err.classList.add('hidden');
          document.getElementById('modal-confirm').textContent = 'Done';
        } catch (e2) {
          err.textContent = e2.message || 'Could not make a code';
          err.classList.remove('hidden');
        }
      },
      'Make code'
    );
  });
  document.getElementById('pv-export-btn')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Preparing…';
    try {
      const data = await api(`/users/${user.id}/export`, { method: 'POST' });
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `patient-data-${user.id.slice(0, 8)}-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      btn.textContent = 'Downloaded';
    } catch (err) {
      alert(err.message || 'Could not export');
      btn.textContent = 'Download their data';
    } finally {
      btn.disabled = false;
    }
  });
  document.getElementById('pv-delete-btn')?.addEventListener('click', () => {
    openModal(
      'Delete this patient\'s account and data?',
      `<p>This permanently deletes <strong>${escapeHtml(user.fullName || user.email)}</strong>'s account, health readings,
        reminders, family profiles, chats and points. Home visit, consultation, delivery and payment records are kept
        without their name or contact details, for accounting and clinical safety.</p>
       <p class="muted" style="font-size:0.82rem">Only do this when the patient asks. Download their data first if they want a copy.
        Encrypted backups keep a copy until they expire.</p>
       <div class="form-row"><label for="pv-confirm">Type DELETE to confirm</label><input id="pv-confirm" autocomplete="off" /></div>
       <p class="error-msg hidden" id="pv-delete-err"></p>`,
      async () => {
        const typed = document.getElementById('pv-confirm').value.trim();
        const err = document.getElementById('pv-delete-err');
        if (typed !== 'DELETE') {
          err.textContent = 'Type DELETE in capital letters to confirm.';
          err.classList.remove('hidden');
          return;
        }
        try {
          const r = await api(`/users/${user.id}`, { method: 'DELETE', body: JSON.stringify({ confirm: 'DELETE' }) });
          closeModal();
          const panel = document.getElementById('user-detail');
          panel.innerHTML = `<p><strong>Account deleted.</strong></p><p class="muted" style="font-size:0.82rem">Receipt ${escapeHtml(r.ref || '')} is in Privacy → Requests.</p>`;
          selectedUserId = null;
          loadUsers();
        } catch (e2) {
          err.textContent = e2.message || 'Could not delete';
          err.classList.remove('hidden');
        }
      },
      'Delete permanently'
    );
  });
}

async function openUserModal(userId) {
  const { user } = await api(`/users/${userId}`);
  const owner = isOwner();
  const canManage = canAccess('users', 'manage');
  const pointsHtml = owner
    ? `
    <div class="credit-box">
      <p>Balance: <strong id="adj-bal">${user.pointsBalance}</strong> points</p>
      <div class="form-row">
        <label for="adj-amount">Add credit (points)</label>
        <div class="credit-quick">
          ${[10, 20, 50, 100, 200].map((n) => `<button type="button" class="btn btn-ghost btn-sm" data-credit="${n}">+${n}</button>`).join('')}
        </div>
        <input type="number" id="adj-amount" placeholder="e.g. 50 to add, or -20 to remove" step="1" />
      </div>
      <div class="form-row"><label for="adj-note">Reason <span class="muted">(required, saved in their history)</span></label><input type="text" id="adj-note" maxlength="200" placeholder="e.g. Refund for a failed MoMo payment" /></div>
      <p class="muted" id="adj-preview" style="font-size:0.82rem;min-height:1.2em"></p>
      <p class="muted" style="font-size:0.78rem">The patient gets a notification when you add points. Only owners can add or remove points.</p>
    </div>`
    : `<p>Balance: <strong>${user.pointsBalance}</strong> points</p>
       <p class="muted" style="font-size:0.82rem">🔒 Only an owner can add or remove points. Ask an owner if this patient needs credit.</p>`;
  openModal(
    owner ? `Add credit: ${user.fullName || user.email}` : `Manage: ${user.fullName || user.email}`,
    `${pointsHtml}
    ${canManage ? `<div class="form-row toggle">
      <input type="checkbox" id="adj-active" ${user.isActive ? 'checked' : ''} />
      <label for="adj-active">Account active</label>
    </div>` : ''}
    <p class="error-msg hidden" id="adj-err"></p>`,
    async () => {
      const err = document.getElementById('adj-err');
      const showErr = (m) => {
        err.textContent = m;
        err.classList.remove('hidden');
      };
      err.classList.add('hidden');
      const btn = document.getElementById('modal-confirm');
      try {
        btn.disabled = true;
        if (owner) {
          const raw = document.getElementById('adj-amount').value.trim();
          const amount = Number(raw);
          const note = document.getElementById('adj-note').value.trim();
          if (raw !== '' && amount !== 0) {
            if (!Number.isInteger(amount)) return showErr('Enter a whole number of points.');
            if (note.length < 3) return showErr('Give a short reason for this change.');
            await api(`/users/${userId}/points`, { method: 'POST', body: JSON.stringify({ amount, note }) });
          }
        }
        const active = document.getElementById('adj-active');
        if (active && active.checked !== !!user.isActive) {
          await api(`/users/${userId}`, { method: 'PATCH', body: JSON.stringify({ isActive: active.checked }) });
        }
        closeModal();
        await loadUsers();
        if (selectedUserId === userId) selectUser(userId);
      } catch (e) {
        showErr(e.message || 'Could not save');
      } finally {
        btn.disabled = false;
      }
    },
    'Save'
  );
  if (owner) {
    const amountEl = document.getElementById('adj-amount');
    const preview = () => {
      const n = Number(amountEl.value);
      const el = document.getElementById('adj-preview');
      if (!amountEl.value.trim() || !n || !Number.isInteger(n)) {
        el.textContent = '';
        return;
      }
      const after = user.pointsBalance + n;
      el.textContent = n > 0 ? `New balance: ${after} points (+${n})` : after < 0 ? `They only have ${user.pointsBalance} points.` : `New balance: ${after} points (${n})`;
    };
    amountEl.addEventListener('input', preview);
    document.querySelectorAll('[data-credit]').forEach((b) =>
      b.addEventListener('click', () => {
        amountEl.value = String((Number(amountEl.value) > 0 ? Number(amountEl.value) : 0) + Number(b.dataset.credit));
        preview();
        document.getElementById('adj-note').focus();
      })
    );
    amountEl.focus();
  }
}

const CATEGORY_ICONS = {
  chat_text: '💬', chat_image: '📷', chat_pdf: '📄',
  symptom_text: '🩺', symptom_image: '🔬',
  voice_consultation: '🎙', emergency_lookup: '🚨', medicine_scan: '💊',
};

const PRIORITY_MAP = {
  chat_pdf: 'HIGH', chat_image: 'HIGH', emergency_lookup: 'CRITICAL',
  symptom_image: 'HIGH', voice_consultation: 'NORMAL',
};

async function loadPointRules() {
  const el = document.getElementById('page-points');
  await runPage(el, 'Loading AI modules…', async () => {
  const { rules } = await api('/point-rules');
  const systemPrompt = `You are MedAssistant Clinical AI.
Provide supportive, non-alarmist medical guidance.
Do not provide a final diagnosis — recommend professional care when appropriate.
Points are deducted per feature as configured by the administrator.`;

  el.innerHTML = `
    <div class="ai-header">
      <div>
        <h2>AI Logic Control</h2>
        <p class="muted">Refine diagnostic logic and tune point deduction per health category</p>
      </div>
      <div style="display:flex;gap:10px">
        <button type="button" class="btn btn-ghost btn-sm" onclick="loadPointRules()">Revert</button>
        <button type="button" class="btn btn-primary btn-sm" data-goto-settings>Deploy Settings</button>
      </div>
    </div>
    <div class="ai-tabs">
      <button type="button" class="ai-tab">Overview</button>
      <button type="button" class="ai-tab active">AI Logic</button>
      <button type="button" class="ai-tab" data-goto-settings>Clinical Data</button>
    </div>
    <div class="ai-grid">
      <div>
        <h3 style="font-size:0.85rem;color:var(--text-muted);margin-bottom:14px;text-transform:uppercase;letter-spacing:0.06em">Health Categories — Point Costs</h3>
        <div id="rules-filters"></div>
        <p id="rules-foot"></p>
        <div id="rules-list"></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Prompt Playground</h3></div>
        <div class="prompt-box">${escapeHtml(systemPrompt)}</div>
        <p class="muted" style="margin-top:12px;font-size:0.78rem">Edit point costs per category on the left. System prompt is read-only in this release.</p>
      </div>
    </div>`;

  AdminFilters.local({
    slot: el.querySelector('#rules-filters'),
    foot: el.querySelector('#rules-foot'),
    key: 'rules',
    items: rules,
    fields: [
      { key: 'q', type: 'search', label: 'Search features', in: (r) => [r.featureName, r.featureKey, r.description] },
      { key: 'status', type: 'select', label: 'Status', options: [['', 'On and off'], ['on', 'Active'], ['off', 'Off']], match: (r, v) => Boolean(r.isActive) === (v === 'on') },
      { key: 'cost', type: 'select', label: 'Cost', options: [['', 'Any cost'], ['free', 'Free'], ['paid', 'Costs points']], match: (r, v) => (Number(r.pointsCost) > 0) === (v === 'paid') },
    ],
    paint: (rows) => {
      const list = el.querySelector('#rules-list');
      list.innerHTML = rows.map((r) => renderCategoryCard(r)).join('') || '<p class="muted">No features match</p>';
      list.querySelectorAll('[data-edit-rule]').forEach((btn) => {
        btn.onclick = () => editRule(btn.dataset.editRule, rules.find((r) => r.id === btn.dataset.editRule));
      });
    },
  });
  el.querySelector('[data-goto-settings]')?.addEventListener('click', () => showPage('settings'));
  }, loadPointRules);
}

function renderCategoryCard(r) {
  const priority = PRIORITY_MAP[r.featureKey] || (r.pointsCost >= 10 ? 'HIGH' : 'NORMAL');
  const pillClass = priority === 'CRITICAL' ? 'pill-critical' : priority === 'HIGH' ? 'pill-warn' : 'pill-normal';
  return `
    <div class="category-card">
      <div class="category-top">
        <h4>${CATEGORY_ICONS[r.featureKey] || '⚕'} ${escapeHtml(r.featureName)}</h4>
        <div style="display:flex;gap:8px;align-items:center">
          <span class="pill ${pillClass}">${priority}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-edit-rule="${r.id}">Edit</button>
        </div>
      </div>
      <div class="category-meta">
        <div><dt>Feature Key</dt><dd><code>${escapeHtml(r.featureKey)}</code></dd></div>
        <div><dt>Point Cost</dt><dd><strong>${r.pointsCost} pts</strong></dd></div>
        <div><dt>Status</dt><dd>${r.isActive ? '✓ Active' : '✗ Off'}</dd></div>
      </div>
      <p class="muted" style="margin-top:12px;font-size:0.78rem">${escapeHtml(r.description || '')}</p>
    </div>`;
}

function editRule(id, rule) {
  openModal(
    `Edit: ${rule.featureName}`,
    `
    <div class="form-row"><label>Display name</label><input id="rule-name" value="${escapeHtml(rule.featureName)}" /></div>
    <div class="form-row"><label>Points cost (deduction)</label><input type="number" id="rule-cost" min="0" value="${rule.pointsCost}" /></div>
    <div class="form-row"><label>Description</label><input id="rule-desc" value="${escapeHtml(rule.description || '')}" /></div>
    <div class="form-row toggle"><input type="checkbox" id="rule-active" ${rule.isActive ? 'checked' : ''} /><label for="rule-active">Module active</label></div>`,
    async () => {
      await api(`/point-rules/${id}`, {
        method: 'PUT',
        body: JSON.stringify({
          featureName: document.getElementById('rule-name').value,
          pointsCost: parseInt(document.getElementById('rule-cost').value, 10),
          description: document.getElementById('rule-desc').value,
          isActive: document.getElementById('rule-active').checked,
        }),
      });
      closeModal();
      loadPointRules();
    },
    'Deploy'
  );
}

async function loadSystem() {
  const el = document.getElementById('page-system');
  await runPage(el, 'Loading system status…', async () => {
  const s = await api('/system-status');
  el.innerHTML = `
    <div class="page-intro"><div><h2>System Status</h2><p>Infrastructure and integration health</p></div></div>
    <div class="metrics-row">
      <div class="metric-card">
        <div class="metric-header"><span>AI (${escapeHtml(s.aiProvider === 'openrouter' ? 'OpenRouter' : 'Gemini')})</span><span class="pill ${(s.aiConfigured ?? s.geminiConfigured) ? 'pill-stable' : 'pill-critical'}">${(s.aiConfigured ?? s.geminiConfigured) ? 'ONLINE' : 'OFFLINE'}</span></div>
        <div class="metric-value" style="font-size:1.25rem">${(s.aiConfigured ?? s.geminiConfigured) ? 'Connected' : 'Not configured'}</div>
        <p class="metric-sub">Model: <code>${escapeHtml(s.model)}</code></p>
        ${s.aiLastError && (!s.aiLastSuccessAt || s.aiLastErrorAt > s.aiLastSuccessAt)
          ? `<p class="metric-sub" style="color:#ef4444">Last error (${escapeHtml(new Date(s.aiLastErrorAt).toLocaleString())}): ${escapeHtml(s.aiLastError)}</p>`
          : ''}
        <button type="button" class="btn btn-ghost btn-sm" id="ai-test-btn" style="margin-top:8px">Test AI now</button>
        <p class="metric-sub" id="ai-test-result"></p>
      </div>
      <div class="metric-card">
        <div class="metric-header"><span>App Security</span><span class="pill ${s.appSecretConfigured ? 'pill-stable' : 'pill-critical'}">${s.appSecretConfigured ? 'SECURED' : 'OPEN'}</span></div>
        <div class="metric-value" style="font-size:1.25rem">${s.appSecretConfigured ? 'Protected' : 'Missing secret'}</div>
        <p class="metric-sub">Mobile app API key authentication</p>
      </div>
      <div class="metric-card">
        <div class="metric-header"><span>Points Economy</span><span class="pill ${s.pointsEnabled ? 'pill-optimal' : 'pill-warn'}">${s.pointsEnabled ? 'ACTIVE' : 'PAUSED'}</span></div>
        <div class="metric-value" style="font-size:1.25rem">${s.pointsEnabled ? 'Enabled' : 'Disabled'}</div>
        <p class="metric-sub">JWT: ${s.jwtConfigured ? 'configured' : 'using fallback'}</p>
      </div>
    </div>
    <div class="panel">
      <p class="muted">Configure environment — OPENROUTER_API_KEY (or GEMINI_API_KEY), APP_API_SECRET, PAYSTACK_SECRET_KEY, JWT_SECRET</p>
      <p class="muted" style="margin-top:8px">Paystack: ${s.paystackConfigured ? 'Connected' : 'Not configured'}</p>
    </div>`;
  const testBtn = document.getElementById('ai-test-btn');
  const testOut = document.getElementById('ai-test-result');
  testBtn?.addEventListener('click', async () => {
    testBtn.disabled = true;
    testOut.style.color = '';
    testOut.textContent = 'Asking the AI…';
    try {
      const r = await api('/ai-test', { method: 'POST' }, 0, { timeoutMs: 40000 });
      testOut.style.color = r.ok ? '#22c55e' : '#ef4444';
      testOut.textContent = r.ok
        ? `✓ Working (${r.servedBy || r.model}, ${(r.ms / 1000).toFixed(1)}s): "${r.reply.slice(0, 80)}"`
        : r.keyConfigured
          ? `✗ ${r.provider === 'openrouter' ? 'OpenRouter' : 'Gemini'} failed: ${r.error}`
          : `✗ Not configured: ${r.error}`;
    } catch (e) {
      testOut.style.color = '#ef4444';
      testOut.textContent = `✗ ${e.message}`;
    } finally {
      testBtn.disabled = false;
    }
  });
  }, loadSystem);
}

async function loadPackages() {
  const el = document.getElementById('page-packages');
  if (!el) return;
  el.innerHTML = '<p class="muted">Loading…</p>';
  try {
  const data = await api('/point-packages');
  const packages = data.packages || [];
  el.innerHTML = `<div class="page-intro"><div><h2>Points Shop</h2><p>e.g. 100 points = GHC 20</p></div><button type="button" class="btn btn-primary btn-sm" id="add-package-btn">+ Add package</button></div>
    <div class="panel"><div id="pkg-filters"></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Name</th><th>Points</th><th>Price</th><th>Currency</th><th>Status</th><th></th></tr></thead><tbody id="pkg-rows"></tbody></table></div><p id="pkg-foot"></p></div>`;
  document.getElementById('add-package-btn').onclick = () => openPackageModal(null);
  AdminFilters.local({
    slot: el.querySelector('#pkg-filters'),
    foot: el.querySelector('#pkg-foot'),
    key: 'packages',
    items: packages,
    fields: [
      { key: 'q', type: 'search', label: 'Search packages', in: (p) => [p.name, p.points, p.priceDisplay] },
      { key: 'status', type: 'select', label: 'Status', options: [['', 'On and off'], ['on', 'Active'], ['off', 'Off']], match: (p, v) => Boolean(p.isActive) === (v === 'on') },
      { key: 'currency', type: 'select', label: 'Currency', options: AdminFilters.choices(packages, (p) => p.currency, 'Any currency'), match: (p, v) => p.currency === v },
    ],
    paint: (rows) => {
      el.querySelector('#pkg-rows').innerHTML = rows.length ? rows.map((p) => `<tr><td><strong>${escapeHtml(p.name)}</strong></td><td>${p.points}</td><td>${escapeHtml(p.priceDisplay || '')}</td><td>${escapeHtml(p.currency)}</td><td>${p.isActive ? 'Active' : 'Off'}</td><td><button type="button" class="btn btn-ghost btn-sm" data-edit-pkg="${p.id}">Edit</button> <button type="button" class="btn btn-ghost btn-sm" data-del-pkg="${p.id}">Delete</button></td></tr>`).join('') : `<tr><td colspan="6">${packages.length ? 'No packages match' : 'No packages yet. Click + Add package.'}</td></tr>`;
      rows.forEach((p) => {
        el.querySelector(`[data-edit-pkg="${p.id}"]`)?.addEventListener('click', () => openPackageModal(p));
        el.querySelector(`[data-del-pkg="${p.id}"]`)?.addEventListener('click', async () => {
          if (!confirm(`Delete "${p.name}"?`)) return;
          await api(`/point-packages/${p.id}`, { method: 'DELETE' });
          loadPackages();
        });
      });
    },
  });
  } catch (err) {
    el.innerHTML = `<div class="panel"><p class="error-msg">${escapeHtml(err.message)}</p><p class="muted">Restart the backend (<code>npm start</code> in backend), then click Retry.</p><button type="button" class="btn btn-primary btn-sm" id="retry-packages">Retry</button></div>`;
    document.getElementById('retry-packages').onclick = () => loadPackages();
  }
}

function openPackageModal(pkg) {
  const isEdit = !!pkg;
  openModal(isEdit ? 'Edit package' : 'New package', `
    <div class="form-row"><label>Name</label><input id="pkg-name" value="${escapeHtml(pkg?.name || '')}" /></div>
    <div class="form-row"><label>Points</label><input type="number" id="pkg-points" value="${pkg?.points ?? 100}" /></div>
    <div class="form-row"><label>Price (GHC)</label><input type="number" id="pkg-price" step="0.01" value="${pkg?.priceMajor ?? 20}" /></div>
    <div class="form-row"><label>Currency</label><select id="pkg-currency" style="width:100%;padding:8px"><option value="GHS">GHS</option><option value="NGN">NGN</option></select></div>
    <div class="form-row toggle"><input type="checkbox" id="pkg-active" checked /><label>Active</label></div>`,
  async () => {
    const body = { name: document.getElementById('pkg-name').value, points: +document.getElementById('pkg-points').value, priceMajor: +document.getElementById('pkg-price').value, currency: document.getElementById('pkg-currency').value, isActive: document.getElementById('pkg-active').checked };
    if (isEdit) await api(`/point-packages/${pkg.id}`, { method: 'PUT', body: JSON.stringify(body) });
    else await api('/point-packages', { method: 'POST', body: JSON.stringify(body) });
    closeModal(); loadPackages();
  });
}

async function fetchIntegrationsSafe() {
  try {
    return await api('/integrations');
  } catch {
    return {
      paystackConfigured: false,
      geminiConfigured: false,
      geminiModel: 'gemini-2.0-flash',
      paymentCurrency: 'GHS',
    };
  }
}

async function loadSettings() {
  const el = document.getElementById('page-settings');
  if (!el) return;
  await runPage(el, 'Loading settings…', async () => {
  const settingsRes = await api('/settings');
  const settings = settingsRes.settings || settingsRes;
  const integrations = await fetchIntegrationsSafe();
  const pointsOn = settings.points_enabled?.value === 'true';
  const bonus = settings.signup_bonus_points?.value || '100';
  const appName = settings.app_name?.value || 'eHealth AI';

  el.innerHTML = `
    <div class="page-intro">
      <div><h2>Archive & Settings</h2><p>Global system configuration and points economy</p></div>
    </div>
    <div class="panel" style="max-width:560px">
      <h3 style="margin-bottom:18px">Points Economy</h3>
      <div class="form-row toggle">
        <input type="checkbox" id="set-points-enabled" ${pointsOn ? 'checked' : ''} />
        <label for="set-points-enabled">Enable point deductions (disable for free access)</label>
      </div>
      <div class="form-row">
        <label>Signup bonus points</label>
        <input type="number" id="set-signup-bonus" min="0" value="${bonus}" />
      </div>
      <div class="form-row">
        <label>App display name</label>
        <input type="text" id="set-app-name" value="${escapeHtml(appName)}" />
      </div>
      <button type="button" class="btn btn-primary" id="save-settings">Save & Deploy</button>
    </div>`;

  document.getElementById('save-settings').onclick = async () => {
    await api('/settings', {
      method: 'PUT',
      body: JSON.stringify({
        settings: {
          points_enabled: document.getElementById('set-points-enabled').checked ? 'true' : 'false',
          signup_bonus_points: document.getElementById('set-signup-bonus').value,
          app_name: document.getElementById('set-app-name').value,
        },
      }),
    });
    alert('Settings deployed successfully');
    loadSettings();
  };
  }, loadSettings);
}

// Event wiring
document.getElementById('logout-btn').onclick = () => {
  // Recorded in the activity log; sign out locally whatever the server says.
  if (getToken()) api('/logout', { method: 'POST' }, 0, { silentAuth: true, timeoutMs: 4000 }).catch(() => {});
  clearSession();
  showLogin();
};

document.querySelectorAll('.nav-item').forEach((btn) => {
  btn.onclick = () => showPage(btn.dataset.page);
});

document.querySelector('.icon-btn[data-page="settings"]')?.addEventListener('click', () => showPage('settings'));

document.getElementById('global-search')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    AdminFilters.preset('users', { q: e.target.value.trim() });
    showPage('users');
  }
});

document.getElementById('emergency-btn').onclick = async () => {
  if (!(canAccess('points', 'manage') || canAccess('settings', 'manage'))) return;
  if (!confirm('Emergency Override will DISABLE point deductions system-wide. Continue?')) return;
  await api('/settings', {
    method: 'PUT',
    body: JSON.stringify({ settings: { points_enabled: 'false' } }),
  });
  alert('Points disabled. AI access is now free for all users.');
  showPage('settings');
};

document.getElementById('fab-btn').onclick = () => showPage('users');

async function loadDoctors() {
  const el = document.getElementById('page-doctors');
  try {
    const doctors = (await api('/doctors')).doctors || [];
    el.innerHTML = `
      <div class="page-header-row">
        <div>
          <h2 class="page-heading">Doctor Management</h2>
          <p class="muted">Patients book doctors here and meet them by video inside the app. Give each doctor an app login so they can start the call.</p>
        </div>
        <button type="button" class="btn btn-primary" id="doc-add-btn">Add doctor</button>
      </div>
      <div id="doc-filters"></div>
      <div class="table-wrap" style="margin-bottom:24px">
        <table class="data-table">
          <thead><tr><th>Name</th><th>Specialty</th><th>Hospital</th><th>Points</th><th>App login</th><th>Active</th><th></th></tr></thead>
          <tbody id="doc-rows"></tbody>
        </table>
        <p id="doc-foot"></p>
      </div>
      <h3 style="margin-bottom:12px">Consultations</h3>
      <div id="consult-filters"></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>When</th><th>Patient</th><th>Doctor</th><th>Status</th><th>Video call</th><th>Actions</th></tr></thead>
          <tbody id="consult-rows"></tbody>
        </table>
        <p id="consult-foot"></p>
      </div>
    `;

    document.getElementById('doc-add-btn')?.addEventListener('click', () => {
      openModal('Add doctor', `
        <label class="field-label">Full name<input id="doc-name" /></label>
        <label class="field-label">Specialty<input id="doc-spec" placeholder="General Practice" /></label>
        <label class="field-label">Hospital<input id="doc-hospital" /></label>
        <label class="field-label">Bio<textarea id="doc-bio" rows="3"></textarea></label>
        <label class="field-label">Points cost<input id="doc-points" type="number" value="15" /></label>
        <label class="field-label">Fee (pesewas/kobo)<input id="doc-fee" type="number" value="5000" /></label>
      `, async () => {
        await api('/doctors', {
          method: 'POST',
          body: JSON.stringify({
            fullName: document.getElementById('doc-name').value.trim(),
            specialty: document.getElementById('doc-spec').value.trim(),
            hospitalAffiliation: document.getElementById('doc-hospital').value.trim() || undefined,
            bio: document.getElementById('doc-bio').value.trim() || undefined,
            pointsCost: Number(document.getElementById('doc-points').value) || 15,
            consultationFeeKobo: Number(document.getElementById('doc-fee').value) || 5000,
          }),
        });
        closeModal();
        loadDoctors();
      }, 'Create');
    });

    // Buttons are connected again each time the filters redraw the rows.
    const bindDoctors = () => {
      el.querySelectorAll('.doc-edit').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.dataset.id;
          const d = doctors.find((x) => x.id === id);
          if (!d) return;
          openModal('Edit doctor', `
            <label class="field-label">Full name<input id="doc-name" value="${escapeHtml(d.fullName)}" /></label>
            <label class="field-label">Specialty<input id="doc-spec" value="${escapeHtml(d.specialty)}" /></label>
            <label class="field-label">Hospital<input id="doc-hospital" value="${escapeHtml(d.hospitalAffiliation || '')}" /></label>
            <label class="field-label">Bio<textarea id="doc-bio" rows="3">${escapeHtml(d.bio || '')}</textarea></label>
            <label class="field-label">Points cost<input id="doc-points" type="number" value="${d.pointsCost}" /></label>
          `, async () => {
            await api(`/doctors/${id}`, {
              method: 'PATCH',
              body: JSON.stringify({
                fullName: document.getElementById('doc-name').value.trim(),
                specialty: document.getElementById('doc-spec').value.trim(),
                hospitalAffiliation: document.getElementById('doc-hospital').value.trim() || undefined,
                bio: document.getElementById('doc-bio').value.trim() || undefined,
                pointsCost: Number(document.getElementById('doc-points').value) || 15,
              }),
            });
            closeModal();
            loadDoctors();
          });
        });
      });

      el.querySelectorAll('.doc-login').forEach((btn) => {
        btn.addEventListener('click', () => {
          const d = doctors.find((x) => x.id === btn.dataset.id);
          if (!d) return;
          openModal(`${d.hasLogin ? 'Reset' : 'Create'} app login — ${d.fullName}`, `
            <p class="muted" style="font-size:0.85rem;margin-bottom:12px">The doctor signs in on the normal eHealth AI login screen (app or website) with these details and goes straight to their dashboard: booked patients, and a Start video call button for each appointment.</p>
            <label class="field-label">Login email<input id="doc-login-email" type="email" value="${escapeHtml(d.loginEmail || '')}" /></label>
            <label class="field-label">${d.hasLogin ? 'New password (leave empty to keep current)' : 'Password (min 8 characters)'}<input id="doc-login-pass" type="text" autocomplete="off" /></label>
            <button type="button" class="btn btn-ghost btn-sm" id="doc-gen">Generate password</button>
            <p class="muted" style="font-size:0.75rem;margin-top:10px">Share the password privately (e.g. by phone). Resetting it signs the doctor out on other devices.</p>
          `, async () => {
            try {
              const email = document.getElementById('doc-login-email').value.trim();
              const password = document.getElementById('doc-login-pass').value;
              await api(`/doctors/${d.id}/login`, { method: 'POST', body: JSON.stringify({ email, password: password || undefined }) });
              closeModal();
              alert(password ? `Login saved.

Email: ${email}
Password: ${password}

Share these with ${d.fullName}.` : 'Login email updated.');
              loadDoctors();
            } catch (err) {
              alert(err.message);
            }
          }, 'Save login');
          document.getElementById('doc-gen')?.addEventListener('click', () => {
            const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
            const arr = new Uint32Array(10);
            crypto.getRandomValues(arr);
            document.getElementById('doc-login-pass').value = Array.from(arr, (n) => chars[n % chars.length]).join('');
          });
        });
      });

      el.querySelectorAll('.doc-del').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Deactivate this doctor?')) return;
          await api(`/doctors/${btn.dataset.id}`, { method: 'DELETE' });
          loadDoctors();
        });
      });
    };
    const bindConsultations = () => {
      el.querySelectorAll('.consult-done').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await api(`/consultations/${btn.dataset.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'completed' }),
          });
          loadDoctors();
        });
      });
      el.querySelectorAll('.consult-cancel').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Cancel this consultation?')) return;
          await api(`/consultations/${btn.dataset.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'cancelled' }),
          });
          loadDoctors();
        });
      });
    };

    AdminFilters.local({
      slot: el.querySelector('#doc-filters'),
      foot: el.querySelector('#doc-foot'),
      key: 'doctors',
      items: doctors,
      fields: [
        { key: 'q', type: 'search', label: 'Search name, specialty or hospital', in: (d) => [d.fullName, d.specialty, d.hospitalAffiliation, d.loginEmail, d.licenseNumber] },
        { key: 'specialty', type: 'select', label: 'Specialty', options: AdminFilters.choices(doctors, (d) => d.specialty, 'All specialties'), match: (d, v) => d.specialty === v },
        { key: 'status', type: 'select', label: 'Status', options: [['', 'Active and inactive'], ['on', 'Active'], ['off', 'Inactive']], match: (d, v) => d.isActive === (v === 'on') },
        { key: 'login', type: 'select', label: 'App login', options: [['', 'With or without login'], ['yes', 'Has app login'], ['no', 'No app login']], match: (d, v) => d.hasLogin === (v === 'yes') },
      ],
      paint: (rows) => {
        el.querySelector('#doc-rows').innerHTML = rows.map((d) => `
              <tr>
                <td><strong>${escapeHtml(d.fullName)}</strong></td>
                <td>${escapeHtml(d.specialty)}</td>
                <td>${escapeHtml(d.hospitalAffiliation || '—')}</td>
                <td>${d.pointsCost}</td>
                <td>${d.hasLogin ? `<span class="pill pill-stable">Yes</span><br><span class="muted">${escapeHtml(d.loginEmail || '')}</span>` : '<span class="pill pill-warn">No login</span>'}</td>
                <td>${d.isActive ? '✓' : '—'}</td>
                <td>
                  <button type="button" class="panel-link doc-edit" data-id="${d.id}">Edit</button>
                  <button type="button" class="panel-link doc-login" data-id="${d.id}">${d.hasLogin ? 'Reset login' : 'Set app login'}</button>
                  ${d.isActive ? `<button type="button" class="panel-link doc-del" data-id="${d.id}">Deactivate</button>` : ''}
                </td>
              </tr>
            `).join('') || `<tr><td colspan="7">${doctors.length ? 'No doctors match' : 'No doctors — click Add doctor'}</td></tr>`;
        bindDoctors();
      },
    });
    await AdminFilters.server({
      slot: el.querySelector('#consult-filters'),
      foot: el.querySelector('#consult-foot'),
      key: 'consultations',
      path: '/consultations',
      pageSize: 25,
      fields: [
        { key: 'q', type: 'search', label: 'Search patient or doctor' },
        { key: 'doctor', type: 'select', label: 'Doctor', options: [['', 'All doctors'], ...doctors.map((d) => [d.id, d.fullName])] },
        { key: 'status', type: 'select', label: 'Status', options: [['', 'Any status'], ...['pending', 'confirmed', 'scheduled', 'completed', 'cancelled', 'no_show'].map((v) => [v, AdminFilters.words(v)])] },
        { key: 'dates', type: 'dates', label: 'Any date', upcoming: true },
      ],
      count: (d) => [d.consultations.length, d.total],
      paint: (d) => {
        el.querySelector('#consult-rows').innerHTML = d.consultations.map((c) => `
              <tr>
                <td>${escapeHtml(String(c.scheduled_at || '').slice(0, 16).replace('T', ' '))}</td>
                <td>${escapeHtml(c.patient_name || c.email || '—')}</td>
                <td>${escapeHtml(c.doctor_name || '—')}</td>
                <td>${escapeHtml(c.status || '—')}</td>
                <td>${c.call_started_at ? `Started ${escapeHtml(String(c.call_started_at).slice(11, 16))}` : '—'}</td>
                <td>
                  ${['pending', 'confirmed', 'scheduled'].includes(c.status) ? `
                    <button type="button" class="panel-link consult-done" data-id="${c.id}">Complete</button>
                    <button type="button" class="panel-link consult-cancel" data-id="${c.id}">Cancel</button>
                  ` : '—'}
                </td>
              </tr>
            `).join('') || '<tr><td colspan="6">No bookings found</td></tr>';
        bindConsultations();
      },
    });
  } catch (err) {
    el.innerHTML = `<div class="wa-alert"><strong>Error</strong><br>${escapeHtml(err.message)}</div>`;
  }
}

async function loadBroadcasts() {
  const el = document.getElementById('page-broadcasts');
  await runPage(el, 'Loading broadcasts…', async () => {
    el.innerHTML = `
      <div class="page-header-row">
        <div>
          <h2 class="page-heading">Health Broadcasts</h2>
          <p class="muted">Send in-app alerts (PWA Health Alerts) and optionally WhatsApp</p>
        </div>
      </div>
      <div class="panel" style="max-width:640px;margin-bottom:24px">
        <h3 style="margin-bottom:12px">New broadcast</h3>
        <label class="field-label">Title<input id="bc-title" placeholder="Health alert" /></label>
        <label class="field-label">Message<textarea id="bc-message" rows="4" placeholder="Your health tip or clinic notice…"></textarea></label>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:12px">
          <button type="button" class="btn btn-primary" id="bc-pwa">Send to PWA (in-app)</button>
          <button type="button" class="btn btn-ghost" id="bc-wa">Also send WhatsApp</button>
        </div>
        <p class="muted" style="margin-top:10px;font-size:12px">PWA users see alerts under Health Services → Health Alerts. WhatsApp uses registered phones.</p>
      </div>
      <div id="bc-filters"></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>When</th><th>Title</th><th>Message</th><th>Recipients</th></tr></thead>
          <tbody id="bc-rows"></tbody>
        </table>
      </div>
      <p id="bc-foot"></p>`;

    document.getElementById('bc-pwa').onclick = async () => {
      const message = document.getElementById('bc-message').value.trim();
      const title = document.getElementById('bc-title').value.trim() || 'Health alert';
      if (!message) return alert('Enter a message');
      await api('/broadcasts', { method: 'POST', body: JSON.stringify({ title, message }) });
      alert('Broadcast saved — visible in PWA Health Alerts');
      loadBroadcasts();
    };

    document.getElementById('bc-wa').onclick = async () => {
      const message = document.getElementById('bc-message').value.trim();
      const title = document.getElementById('bc-title').value.trim() || 'Health alert';
      if (!message) return alert('Enter a message');
      await api('/broadcasts', { method: 'POST', body: JSON.stringify({ title, message }) });
      try {
        const wa = await fetch('/admin/api/whatsapp/broadcast', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${getToken()}`,
          },
          body: JSON.stringify({ message: `${title}\n\n${message}` }),
        });
        const data = await wa.json();
        if (!wa.ok) throw new Error(data?.error?.message || 'WhatsApp send failed');
        alert(`Sent — PWA alert saved, WhatsApp: ${data.sent || 0} delivered`);
      } catch (e) {
        alert(`PWA alert saved. WhatsApp failed: ${e.message}`);
      }
      loadBroadcasts();
    };

    await AdminFilters.server({
      slot: el.querySelector('#bc-filters'),
      foot: el.querySelector('#bc-foot'),
      key: 'broadcasts',
      path: '/broadcasts',
      pageSize: 50,
      fields: [
        { key: 'q', type: 'search', label: 'Search title or message' },
        { key: 'dates', type: 'dates', label: 'Any date' },
      ],
      count: (d) => [d.broadcasts.length, d.total],
      paint: (d) => {
        el.querySelector('#bc-rows').innerHTML = d.broadcasts.map((b) => `
              <tr>
                <td>${escapeHtml(formatDate(b.created_at))}</td>
                <td>${escapeHtml(b.title || '—')}</td>
                <td>${escapeHtml(String(b.message || '').slice(0, 120))}${String(b.message || '').length > 120 ? '…' : ''}</td>
                <td>${b.recipient_count ?? 0}</td>
              </tr>
            `).join('') || '<tr><td colspan="4">No broadcasts found</td></tr>';
      },
    });
  }, loadBroadcasts);
}

async function loadDelivery() {
  const el = document.getElementById('page-delivery');
  await runPage(el, 'Loading delivery orders…', async () => {
    el.innerHTML = `
      <div class="page-header-row">
        <div>
          <h2 class="page-heading">Medicine Delivery</h2>
          <p class="muted">MoMo orders from PWA and WhatsApp</p>
        </div>
      </div>
      <div id="del-filters"></div>
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr><th>When</th><th>Patient</th><th>Medicine</th><th>Amount</th><th>Status</th><th>Pay link</th></tr></thead>
          <tbody id="del-rows"></tbody>
        </table>
      </div>
      <p id="del-foot"></p>`;
    const slot = el.querySelector('#del-filters');
    await AdminFilters.server({
      slot,
      foot: el.querySelector('#del-foot'),
      key: 'delivery',
      path: '/delivery-orders',
      pageSize: 50,
      fields: [
        { key: 'q', type: 'search', label: 'Search patient, phone, medicine or reference' },
        { key: 'status', type: 'select', label: 'Status', options: [['', 'Any status']] },
        { key: 'dates', type: 'dates', label: 'Any date' },
      ],
      count: (d) => [d.orders.length, d.total],
      paint: (d) => {
        AdminFilters.setOptions(slot, 'status', [['', 'Any status'], ...d.statuses.map((v) => [v, AdminFilters.words(v)])]);
        el.querySelector('#del-rows').innerHTML = d.orders.map((o) => `
              <tr>
                <td>${escapeHtml(formatDate(o.created_at))}</td>
                <td>${escapeHtml(o.patient_name || o.email || '—')}</td>
                <td>${escapeHtml(o.medication_name || '—')}</td>
                <td>${escapeHtml(o.currency || 'GHS')} ${((o.amount_kobo || 0) / 100).toFixed(2)}</td>
                <td>${escapeHtml(o.status || '—')}</td>
                <td>${o.paystack_url ? `<a href="${escapeHtml(o.paystack_url)}" target="_blank" rel="noopener">Pay</a>` : '—'}</td>
              </tr>
            `).join('') || '<tr><td colspan="6">No delivery orders found</td></tr>';
      },
    });
  }, loadDelivery);
}

document.getElementById('modal-cancel').onclick = closeModal;
document.querySelector('.modal-backdrop').onclick = closeModal;
document.getElementById('modal-confirm').onclick = async () => {
  if (modalCallback) await modalCallback();
};

// Fix dashboard event delegation after load
document.getElementById('page-dashboard')?.addEventListener('click', (e) => {
  if (e.target.closest('[data-goto-users]')) showPage('users');
  if (e.target.closest('[data-goto-analytics]')) showPage('analytics');
});

async function bootApp() {
  if (!getToken()) {
    showLogin();
    return;
  }
  // Refresh role and permissions: an owner may have changed them since the last visit.
  try {
    const data = await api('/session', {}, 0, { silentAuth: true, timeoutMs: 15000 });
    if (data?.admin) setSession(getToken(), data.admin);
    else throw Object.assign(new Error('signed out'), { auth: true });
  } catch (err) {
    if (err.auth || /401|session|turned off|no longer exists|password was changed/i.test(err.message || '')) {
      clearSession();
      showLogin();
      const errEl = document.getElementById('login-error');
      if (errEl && err.message && !err.auth) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      }
      return;
    }
    // Server unreachable: carry on with the saved profile; pages show their own errors.
  }
  showApp();
  showPage(currentAdmin().mustChangePassword ? 'password' : firstAllowedPage());
}

bootApp();
