/* Admin → Team & Access: owners add admin users and choose what each can see or change. */
(function () {
  const LEVEL_LABEL = { none: 'No access', view: 'View', manage: 'Manage' };
  let state = { admins: [], modules: [], presets: [] };
  let editing = null; // null | { mode: 'add' } | { mode: 'edit', admin }

  const esc = (s) => escapeHtml(s == null ? '' : String(s));

  function when(iso) {
    if (!iso) return 'Never';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const mins = Math.round((Date.now() - d.getTime()) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    if (mins < 60 * 24) return `${Math.round(mins / 60)} h ago`;
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function accessSummary(a) {
    if (a.role === 'owner') return '<span class="pill pill-optimal">Everything + team</span>';
    const chips = state.modules
      .filter((m) => a.permissions?.[m.key] && a.permissions[m.key] !== 'none')
      .map((m) => {
        const lvl = a.permissions[m.key];
        return `<span class="team-chip ${lvl === 'manage' ? 'team-chip-manage' : ''}" title="${esc(LEVEL_LABEL[lvl])}">${esc(m.label)}${lvl === 'view' ? ' · view' : ''}</span>`;
      });
    return chips.join(' ') || '<span class="muted">No modules</span>';
  }

  function statusPill(a) {
    if (!a.isActive) return '<span class="pill pill-critical">Turned off</span>';
    if (a.mustChangePassword) return '<span class="pill pill-warn">Needs to set password</span>';
    return '<span class="pill pill-stable">Active</span>';
  }

  function rowHtml(a) {
    const actions = [];
    actions.push(`<button type="button" class="panel-link tm-edit" data-id="${a.id}">Edit access</button>`);
    actions.push(`<button type="button" class="panel-link tm-activity" data-id="${a.id}">Activity</button>`);
    if (!a.isYou) {
      actions.push(`<button type="button" class="panel-link tm-reset" data-id="${a.id}">Reset password</button>`);
      if (!a.isMain) {
        actions.push(
          `<button type="button" class="panel-link tm-toggle" data-id="${a.id}">${a.isActive ? 'Turn off' : 'Turn on'}</button>`,
          `<button type="button" class="panel-link tm-delete" data-id="${a.id}" style="color:var(--danger)">Remove</button>`
        );
      }
    }
    return `
      <tr class="${a.isActive ? '' : 'tm-off'}">
        <td>
          <div class="patient-cell">
            <div class="patient-avatar">${esc(initials(a.fullName || a.username))}</div>
            <div>
              <strong>${esc(a.fullName || a.username)}</strong>${a.isYou ? ' <span class="muted">(you)</span>' : ''}
              <div class="muted" style="font-size:0.8rem">@${esc(a.username)}${a.email ? ` · ${esc(a.email)}` : ''}</div>
            </div>
          </div>
        </td>
        <td>${a.role === 'owner' ? `<span class="pill pill-optimal">Owner</span>${a.isMain ? '<div class="muted" style="font-size:0.75rem;margin-top:4px">Main account</div>' : ''}` : '<span class="pill pill-normal">Staff</span>'}</td>
        <td class="tm-access">${accessSummary(a)}</td>
        <td>${statusPill(a)}</td>
        <td class="muted">${esc(when(a.lastLoginAt))}</td>
        <td class="tm-actions">${actions.join('')}</td>
      </tr>`;
  }

  function permissionGrid(perms, disabled) {
    return `
      <table class="data-table tm-grid ${disabled ? 'tm-grid-disabled' : ''}">
        <thead><tr><th>Module</th><th style="width:270px">Access</th></tr></thead>
        <tbody>
          ${state.modules
            .map((m) => {
              const cur = disabled ? 'manage' : perms[m.key] || 'none';
              return `
                <tr>
                  <td><strong>${esc(m.label)}</strong><div class="muted" style="font-size:0.78rem">${esc(m.description || '')}</div></td>
                  <td>
                    <div class="tm-seg" role="radiogroup" aria-label="${esc(m.label)} access">
                      ${['none', 'view', 'manage']
                        .map(
                          (lvl) => `
                        <label class="tm-seg-opt ${cur === lvl ? 'on' : ''} tm-lvl-${lvl}">
                          <input type="radio" name="perm-${m.key}" value="${lvl}" ${cur === lvl ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
                          ${LEVEL_LABEL[lvl]}
                        </label>`
                        )
                        .join('')}
                    </div>
                  </td>
                </tr>`;
            })
            .join('')}
        </tbody>
      </table>`;
  }

  function editorHtml() {
    const isAdd = editing.mode === 'add';
    const a = isAdd ? { role: 'staff', permissions: {} } : editing.admin;
    const lockRole = !isAdd && (a.isMain || a.isYou);
    return `
      <div class="panel tm-editor" id="tm-editor">
        <div class="panel-head" style="margin-bottom:14px">
          <h3>${isAdd ? 'Add team member' : `Edit ${esc(a.fullName || a.username)}`}</h3>
          <button type="button" class="panel-link" id="tm-cancel-x">Close</button>
        </div>
        <div class="tm-fields">
          <div class="form-row"><label for="tm-name">Full name</label><input id="tm-name" maxlength="80" value="${esc(a.fullName || '')}" placeholder="e.g. Ama Mensah" /></div>
          <div class="form-row"><label for="tm-username">Username (for signing in)</label><input id="tm-username" maxlength="32" value="${esc(a.username || '')}" ${isAdd ? '' : 'disabled'} placeholder="e.g. ama" autocomplete="off" autocapitalize="none" spellcheck="false" /></div>
          <div class="form-row"><label for="tm-email">Email (optional)</label><input id="tm-email" type="email" maxlength="120" value="${esc(a.email || '')}" placeholder="ama@example.com" /></div>
          ${
            isAdd
              ? `<div class="form-row"><label for="tm-password">Password (optional)</label><input id="tm-password" type="text" autocomplete="new-password" placeholder="Leave empty to create a temporary one" /></div>`
              : ''
          }
        </div>
        <div class="form-row">
          <label>Role</label>
          <div class="tm-roles">
            <label class="tm-role ${a.role !== 'owner' ? 'on' : ''}">
              <input type="radio" name="tm-role" value="staff" ${a.role !== 'owner' ? 'checked' : ''} ${lockRole ? 'disabled' : ''} />
              <span><strong>Staff</strong><br><span class="muted">Only the modules you choose below</span></span>
            </label>
            <label class="tm-role ${a.role === 'owner' ? 'on' : ''}">
              <input type="radio" name="tm-role" value="owner" ${a.role === 'owner' ? 'checked' : ''} ${lockRole ? 'disabled' : ''} />
              <span><strong>Owner</strong><br><span class="muted">Everything, including adding and removing team members</span></span>
            </label>
          </div>
          ${lockRole ? `<p class="muted" style="font-size:0.8rem;margin-top:6px">${a.isMain ? 'The main account is always an owner.' : "You can't change your own role."}</p>` : ''}
        </div>
        <div id="tm-perm-wrap">
          <div class="tm-presets" id="tm-presets" ${a.role === 'owner' ? 'hidden' : ''}>
            <span class="muted" style="font-size:0.8rem">Quick start:</span>
            ${state.presets.map((p) => `<button type="button" class="tm-preset" data-preset="${esc(p.key)}">${esc(p.label)}</button>`).join('')}
            <button type="button" class="tm-preset" data-preset="__clear">Clear all</button>
          </div>
          <div id="tm-grid">${permissionGrid(a.permissions || {}, a.role === 'owner')}</div>
        </div>
        <p class="error-msg hidden" id="tm-err"></p>
        <div class="modal-actions" style="justify-content:flex-start">
          <button type="button" class="btn btn-primary" id="tm-save">${isAdd ? 'Add team member' : 'Save changes'}</button>
          <button type="button" class="btn btn-ghost" id="tm-cancel">Cancel</button>
        </div>
      </div>`;
  }

  function readPerms(root) {
    const perms = {};
    state.modules.forEach((m) => {
      const checked = root.querySelector(`input[name="perm-${m.key}"]:checked`);
      perms[m.key] = checked ? checked.value : 'none';
    });
    return perms;
  }

  function showSecret(title, username, password, note) {
    const box = document.getElementById('tm-secret');
    box.innerHTML = `
      <div class="tm-secret">
        <div>
          <strong>${esc(title)}</strong>
          <p class="muted" style="margin:4px 0 10px;font-size:0.85rem">${note}</p>
          <div class="tm-cred">
            <div><span class="muted">Username</span><code>${esc(username)}</code></div>
            <div><span class="muted">Temporary password</span><code id="tm-secret-pw">${esc(password)}</code></div>
            <button type="button" class="btn btn-ghost btn-sm" id="tm-copy">Copy</button>
          </div>
        </div>
        <button type="button" class="panel-link" id="tm-secret-close">Done</button>
      </div>`;
    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    document.getElementById('tm-copy').onclick = async (e) => {
      const text = `Admin dashboard: ${location.origin}/admin\nUsername: ${username}\nTemporary password: ${password}\nYou'll be asked to choose your own password when you sign in.`;
      try {
        await navigator.clipboard.writeText(text);
        e.target.textContent = 'Copied';
      } catch {
        e.target.textContent = 'Select and copy';
      }
    };
    document.getElementById('tm-secret-close').onclick = () => {
      box.innerHTML = '';
      box.classList.add('hidden');
    };
  }

  function render(el) {
    const owners = state.admins.filter((a) => a.role === 'owner').length;
    el.innerHTML = `
      <div class="page-intro">
        <div>
          <h2>Team & Access</h2>
          <p>Add the people who help run eHealth AI and choose what each one can see or change.</p>
        </div>
        <button type="button" class="btn btn-primary" id="tm-add">+ Add team member</button>
      </div>
      <div id="tm-secret" class="hidden"></div>
      <div id="tm-editor-slot">${editing ? editorHtml() : ''}</div>
      <div class="panel">
        <div class="panel-head" style="margin-bottom:10px">
          <h3>${state.admins.length} team member${state.admins.length === 1 ? '' : 's'}</h3>
          <span class="muted" style="font-size:0.8rem">${owners} owner${owners === 1 ? '' : 's'} · <strong>View</strong> = can look · <strong>Manage</strong> = can change</span>
        </div>
        <div id="tm-filters"></div>
        <div class="table-wrap">
          <table class="data-table tm-table">
            <thead><tr><th>Name</th><th>Role</th><th>Access</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead>
            <tbody id="tm-rows"></tbody>
          </table>
        </div>
        <p id="tm-foot"></p>
      </div>`;
    bind(el);
  }

  function bindEditor(el) {
    const ed = el.querySelector('#tm-editor');
    if (!ed) return;
    const close = () => {
      editing = null;
      el.querySelector('#tm-editor-slot').innerHTML = '';
    };
    ed.querySelector('#tm-cancel').onclick = close;
    ed.querySelector('#tm-cancel-x').onclick = close;

    const regrid = (perms, owner) => {
      ed.querySelector('#tm-grid').innerHTML = permissionGrid(perms, owner);
      ed.querySelector('#tm-presets').hidden = owner;
    };
    let staffPerms = editing.mode === 'edit' ? { ...(editing.admin.permissions || {}) } : {};
    if (editing.mode === 'edit' && editing.admin.role === 'owner') staffPerms = {};

    ed.querySelectorAll('input[name="tm-role"]').forEach((r) => {
      r.onchange = () => {
        ed.querySelectorAll('.tm-role').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
        const owner = r.value === 'owner' && r.checked;
        if (!owner) regrid(staffPerms, false);
        else {
          staffPerms = readPerms(ed);
          regrid({}, true);
        }
      };
    });
    ed.querySelector('#tm-grid').addEventListener('change', (e) => {
      if (e.target.matches('input[type="radio"]')) {
        e.target.closest('.tm-seg').querySelectorAll('.tm-seg-opt').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked));
      }
    });
    ed.querySelectorAll('[data-preset]').forEach((b) => {
      b.onclick = () => {
        const p = state.presets.find((x) => x.key === b.dataset.preset);
        staffPerms = p ? { ...p.permissions } : {};
        regrid(staffPerms, false);
      };
    });
    const nameInput = ed.querySelector('#tm-name');
    const userInput = ed.querySelector('#tm-username');
    if (editing.mode === 'add') {
      let userTouched = false;
      userInput.addEventListener('input', () => { userTouched = true; });
      nameInput.addEventListener('input', () => {
        if (userTouched) return;
        userInput.value = nameInput.value.trim().toLowerCase().split(/\s+/)[0]?.replace(/[^a-z0-9._-]/g, '') || '';
      });
      nameInput.focus();
    }

    ed.querySelector('#tm-save').onclick = async (e) => {
      const err = ed.querySelector('#tm-err');
      err.classList.add('hidden');
      const role = ed.querySelector('input[name="tm-role"]:checked')?.value || 'staff';
      const body = {
        fullName: nameInput.value.trim(),
        email: ed.querySelector('#tm-email').value.trim(),
        role,
        permissions: role === 'owner' ? {} : readPerms(ed),
      };
      if (!body.fullName) {
        err.textContent = 'Enter their name.';
        err.classList.remove('hidden');
        return;
      }
      if (role === 'staff' && !Object.values(body.permissions).some((v) => v !== 'none')) {
        err.textContent = 'Choose at least one module they can view or manage.';
        err.classList.remove('hidden');
        return;
      }
      const btn = e.target;
      btn.disabled = true;
      try {
        if (editing.mode === 'add') {
          body.username = userInput.value.trim().toLowerCase();
          const pw = ed.querySelector('#tm-password').value;
          if (pw) body.password = pw;
          const data = await api('/admins', { method: 'POST', body: JSON.stringify(body) });
          editing = null;
          await reload(el);
          showSecret(
            `${data.admin.fullName} can now sign in`,
            data.admin.username,
            data.temporaryPassword,
            'Share these privately (in person, or a message only they can read). This password is shown only once. They will choose their own password the first time they sign in.'
          );
        } else {
          const a = editing.admin;
          if (a.isMain || a.isYou) delete body.role;
          if (body.role === 'owner' || (a.role === 'owner' && !body.role)) delete body.permissions;
          await api(`/admins/${a.id}`, { method: 'PATCH', body: JSON.stringify(body) });
          editing = null;
          await reload(el);
        }
      } catch (ex) {
        err.textContent = ex.message || 'Could not save. Try again.';
        err.classList.remove('hidden');
        btn.disabled = false;
      }
    };
  }

  function bind(el) {
    el.querySelector('#tm-add').onclick = () => {
      editing = { mode: 'add' };
      el.querySelector('#tm-editor-slot').innerHTML = editorHtml();
      bindEditor(el);
      el.querySelector('#tm-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    AdminFilters.local({
      slot: el.querySelector('#tm-filters'),
      foot: el.querySelector('#tm-foot'),
      key: 'team',
      items: state.admins,
      fields: [
        { key: 'q', type: 'search', label: 'Search name, username or email', in: (a) => [a.fullName, a.username, a.email] },
        { key: 'role', type: 'select', label: 'Role', options: [['', 'All roles'], ['owner', 'Owner'], ['staff', 'Staff']], match: (a, v) => (a.role === 'owner') === (v === 'owner') },
        {
          key: 'module',
          type: 'select',
          label: 'Can open',
          options: [['', 'Access to anything'], ...state.modules.map((m) => [m.key, `Can open ${m.label}`])],
          match: (a, v) => a.role === 'owner' || ['view', 'manage'].includes(a.permissions?.[v]),
        },
        {
          key: 'status',
          type: 'select',
          label: 'Status',
          options: [['', 'Any status'], ['on', 'Active'], ['password', 'Needs to set password'], ['off', 'Turned off']],
          match: (a, v) => (!a.isActive ? 'off' : a.mustChangePassword ? 'password' : 'on') === v,
        },
      ],
      paint: (rows) => {
        el.querySelector('#tm-rows').innerHTML = rows.map(rowHtml).join('') || '<tr><td colspan="6">No team members match</td></tr>';
        bindRows(el);
      },
    });
    bindEditor(el);
  }

  function bindRows(el) {
    const find = (id) => state.admins.find((a) => a.id === id);
    el.querySelectorAll('.tm-edit').forEach((b) => {
      b.onclick = () => {
        editing = { mode: 'edit', admin: find(b.dataset.id) };
        el.querySelector('#tm-editor-slot').innerHTML = editorHtml();
        bindEditor(el);
        el.querySelector('#tm-editor').scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });
    el.querySelectorAll('.tm-activity').forEach((b) => {
      b.onclick = () => window.showActivityFor && window.showActivityFor(b.dataset.id);
    });
    el.querySelectorAll('.tm-reset').forEach((b) => {
      b.onclick = async () => {
        const a = find(b.dataset.id);
        if (!confirm(`Give ${a.fullName || a.username} a new temporary password? They will be signed out on every device.`)) return;
        try {
          const data = await api(`/admins/${a.id}/reset-password`, { method: 'POST' });
          await reload(el);
          showSecret(
            `New password for ${a.fullName || a.username}`,
            a.username,
            data.temporaryPassword,
            'Share it privately. It is shown only once, and they will choose their own password when they sign in.'
          );
        } catch (ex) {
          alert(ex.message);
        }
      };
    });
    el.querySelectorAll('.tm-toggle').forEach((b) => {
      b.onclick = async () => {
        const a = find(b.dataset.id);
        if (a.isActive && !confirm(`Turn off ${a.fullName || a.username}? They are signed out at once and can't sign in until you turn them back on.`)) return;
        try {
          await api(`/admins/${a.id}`, { method: 'PATCH', body: JSON.stringify({ isActive: !a.isActive }) });
          await reload(el);
        } catch (ex) {
          alert(ex.message);
        }
      };
    });
    el.querySelectorAll('.tm-delete').forEach((b) => {
      b.onclick = async () => {
        const a = find(b.dataset.id);
        if (!confirm(`Remove ${a.fullName || a.username} from the team? This can't be undone. (To pause access instead, use Turn off.)`)) return;
        try {
          await api(`/admins/${a.id}`, { method: 'DELETE' });
          await reload(el);
        } catch (ex) {
          alert(ex.message);
        }
      };
    });
  }

  async function reload(el) {
    state = await api('/admins');
    render(el);
  }

  window.loadTeamPage = function loadTeamPage() {
    const el = document.getElementById('page-team');
    if (!el) return;
    editing = null;
    runPage(el, 'Loading team…', () => reload(el), window.loadTeamPage);
  };
})();
