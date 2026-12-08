/** Admin → Change password. */
(function () {
  const MIN = 10;

  function strength(pw) {
    if (!pw) return { score: 0, label: '' };
    let score = 0;
    if (pw.length >= MIN) score += 1;
    if (pw.length >= 14) score += 1;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
    if (/\d/.test(pw)) score += 1;
    if (/[^A-Za-z0-9]/.test(pw)) score += 1;
    if (pw.length < MIN) return { score: 1, label: `Too short — at least ${MIN} characters`, color: 'var(--danger)' };
    if (score <= 2) return { score: 2, label: 'Okay', color: '#f59e0b' };
    if (score <= 3) return { score: 3, label: 'Good', color: 'var(--success)' };
    return { score: 4, label: 'Strong', color: 'var(--success)' };
  }

  function field(id, label, autocomplete) {
    return `
      <div class="form-row">
        <label for="${id}">${label}</label>
        <div style="position:relative">
          <input type="password" id="${id}" autocomplete="${autocomplete}" style="padding-right:64px" />
          <button type="button" class="btn btn-ghost btn-sm" data-toggle="${id}"
            style="position:absolute;right:4px;top:50%;transform:translateY(-50%);padding:4px 10px">Show</button>
        </div>
        <p class="error-msg hidden" id="${id}-err" style="margin:6px 0 0"></p>
      </div>`;
  }

  window.loadPasswordPage = function loadPasswordPage() {
    const el = document.getElementById('page-password');
    if (!el) return;
    const admin = JSON.parse(localStorage.getItem('medassistant_admin_user') || '{}');
    const forced = Boolean(admin.mustChangePassword);
    el.innerHTML = `
      <div class="page-intro">
        <div><h2>${forced ? 'Choose your password' : 'Change password'}</h2><p>Signed in as <strong>${escapeHtml(admin.username || 'admin')}</strong></p></div>
      </div>
      ${forced ? `<div class="tm-forced" style="max-width:520px"><strong>Welcome${admin.fullName ? `, ${escapeHtml(admin.fullName.split(' ')[0])}` : ''}!</strong> You signed in with a temporary password. Choose your own password to continue — only you will know it.</div>` : ''}
      <div class="panel" style="max-width:520px">
        <form id="pw-form" autocomplete="on">
          <input type="text" name="username" autocomplete="username" value="${escapeHtml(admin.username || 'admin')}" hidden />
          ${field('pw-current', forced ? 'Temporary password' : 'Current password', 'current-password')}
          ${field('pw-new', 'New password', 'new-password')}
          <div style="height:6px;border-radius:4px;background:var(--border);overflow:hidden;margin:-6px 0 6px">
            <div id="pw-meter" style="height:100%;width:0;transition:width .2s"></div>
          </div>
          <p class="muted" id="pw-meter-label" style="font-size:0.8rem;margin:0 0 14px">Use at least ${MIN} characters. A short sentence is easy to remember and hard to guess.</p>
          ${field('pw-confirm', 'Confirm new password', 'new-password')}
          <p class="error-msg hidden" id="pw-form-err"></p>
          <div id="pw-ok" class="hidden" style="background:rgba(34,197,94,0.12);color:var(--success);border-radius:10px;padding:12px 14px;margin-bottom:14px;font-size:0.9rem"></div>
          <button type="submit" class="btn btn-primary" id="pw-submit">Change password</button>
        </form>
        <p class="muted" style="font-size:0.8rem;margin-top:18px;line-height:1.5">
          Changing your password signs out the admin dashboard on every other device.
        </p>
      </div>`;

    el.querySelectorAll('[data-toggle]').forEach((btn) => {
      btn.onclick = () => {
        const input = document.getElementById(btn.dataset.toggle);
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.textContent = show ? 'Hide' : 'Show';
      };
    });

    const setErr = (id, msg) => {
      const e = document.getElementById(id);
      e.textContent = msg || '';
      e.classList.toggle('hidden', !msg);
    };

    const newInput = document.getElementById('pw-new');
    newInput.oninput = () => {
      const s = strength(newInput.value);
      const bar = document.getElementById('pw-meter');
      bar.style.width = `${s.score * 25}%`;
      bar.style.background = s.color || 'transparent';
      document.getElementById('pw-meter-label').textContent = s.label
        ? s.label
        : `Use at least ${MIN} characters. A short sentence is easy to remember and hard to guess.`;
      setErr('pw-new-err', '');
    };
    document.getElementById('pw-confirm').oninput = () => setErr('pw-confirm-err', '');
    document.getElementById('pw-current').oninput = () => setErr('pw-current-err', '');

    document.getElementById('pw-form').onsubmit = async (e) => {
      e.preventDefault();
      ['pw-current-err', 'pw-new-err', 'pw-confirm-err', 'pw-form-err'].forEach((id) => setErr(id, ''));
      document.getElementById('pw-ok').classList.add('hidden');
      const currentPassword = document.getElementById('pw-current').value;
      const newPassword = newInput.value;
      const confirm = document.getElementById('pw-confirm').value;
      let bad = false;
      if (!currentPassword) { setErr('pw-current-err', 'Enter your current password.'); bad = true; }
      if (newPassword.length < MIN) { setErr('pw-new-err', `Use at least ${MIN} characters.`); bad = true; }
      else if (newPassword !== confirm) { setErr('pw-confirm-err', 'The two new passwords do not match.'); bad = true; }
      if (bad) return;

      const btn = document.getElementById('pw-submit');
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try {
        const res = await fetchWithTimeout(
          apiUrl('/password'),
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
            body: JSON.stringify({ currentPassword, newPassword }),
          },
          20000
        );
        const data = await res.json().catch(() => ({}));
        if (res.status === 401) throw Object.assign(new Error('Your session has expired. Sign in again, then change the password.'), { relogin: true });
        if (!res.ok) {
          const msg = data?.error?.message || `Could not change the password (${res.status}).`;
          const fieldId = data?.error?.field === 'current' ? 'pw-current-err' : data?.error?.field === 'new' ? 'pw-new-err' : 'pw-form-err';
          setErr(fieldId, msg);
          return;
        }
        setSession(data.token, data.admin);
        if (forced) {
          if (typeof window.applyAdminAccess === 'function') window.applyAdminAccess();
          showPage(firstAllowedPage());
          return;
        }
        ['pw-current', 'pw-new', 'pw-confirm'].forEach((id) => { document.getElementById(id).value = ''; });
        newInput.oninput();
        const ok = document.getElementById('pw-ok');
        ok.innerHTML =
          '<strong>Password changed.</strong> Use the new password next time you sign in.' +
          (data.envPasswordSet
            ? '<br><span style="color:var(--text-muted);font-size:0.82rem">Note: ADMIN_PASSWORD is set in your hosting panel. Restarts keep this new password, but if you edit ADMIN_PASSWORD there later, that value will replace it.</span>'
            : '');
        ok.classList.remove('hidden');
      } catch (err) {
        setErr('pw-form-err', err.message || 'Could not reach the server. Try again.');
        if (err.relogin) setTimeout(() => { clearSession(); showLogin(); }, 2500);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Change password';
      }
    };
  };

  document.getElementById('admin-profile')?.addEventListener('click', () => showPage('password'));
})();
