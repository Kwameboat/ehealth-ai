/* Admin → Backups (owners only): automatic encrypted copies of the database, kept off the server. */
(function () {
  const esc = (s) => escapeHtml(s == null ? '' : String(s));
  const PROVIDERS = {
    r2: { label: 'Cloudflare R2', endpoint: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com', region: 'auto' },
    b2: { label: 'Backblaze B2', endpoint: 'https://s3.<REGION>.backblazeb2.com', region: 'us-west-004' },
    s3: { label: 'Amazon S3', endpoint: '', region: 'eu-west-1' },
    wasabi: { label: 'Wasabi', endpoint: 'https://s3.<REGION>.wasabisys.com', region: 'eu-central-1' },
  };
  let state = null;
  let busy = '';

  function ago(iso) {
    if (!iso) return 'Never';
    const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return `${mins} min ago`;
    if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
    return `${Math.round(mins / 1440)} days ago`;
  }
  function fmt(iso) {
    if (!iso) return '—';
    return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }
  function size(n) {
    if (!n) return '—';
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
  }
  function inFuture(iso) {
    if (!iso) return '—';
    const mins = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
    if (mins <= 1) return 'Any minute now';
    if (mins < 60) return `In ${mins} min`;
    return `In ${Math.round(mins / 60)} h`;
  }

  function banner(s) {
    if (s.health === 'not-configured') {
      return `<div class="bk-banner bk-warn"><strong>Backups are only kept on this server.</strong> If the server is lost, so are they.
        Add off-server storage below (Cloudflare R2 or Backblaze B2 have free tiers) and an encryption passphrase.</div>`;
    }
    if (s.health === 'error') {
      return `<div class="bk-banner bk-bad"><strong>The last backup failed.</strong> ${esc(s.last.error || '')}
        <br><span class="muted">It will try again within the hour. Fix the setting below, then press “Back up now”.</span></div>`;
    }
    if (s.health === 'stale') {
      return `<div class="bk-banner bk-warn"><strong>No off-server backup recently.</strong> The last one was ${esc(ago(s.last.remoteAt).toLowerCase())}. Press “Back up now” to check.</div>`;
    }
    return `<div class="bk-banner bk-ok"><strong>Backups are working.</strong> The last encrypted copy left the server ${esc(ago(s.last.remoteAt).toLowerCase())}.</div>`;
  }

  function stat(label, value, sub, cls = '') {
    return `<div class="metric-card act-stat ${cls}"><div class="metric-header"><span>${esc(label)}</span></div><div class="metric-value">${esc(value)}</div><div class="metric-sub">${sub}</div></div>`;
  }

  function fromEnv(field) {
    return state.config.sources?.[field] === 'env' ? '<span class="bk-env" title="Set in the server environment (Coolify). A value saved here overrides it.">server env</span>' : '';
  }

  function listRows(items, source) {
    if (!items || !items.length) return `<p class="muted">${source === 'remote' ? 'No off-server copies yet.' : 'No copies on the server yet.'}</p>`;
    return `<div id="bk-filters-${source}"></div>
      <div class="table-wrap"><table class="data-table">
      <thead><tr><th>Made</th><th>Size</th><th>Encrypted</th><th></th></tr></thead>
      <tbody id="bk-rows-${source}"></tbody></table></div>
      <p id="bk-foot-${source}"></p>`;
  }

  function filterRows(el, items, source) {
    const slot = el.querySelector(`#bk-filters-${source}`);
    if (!slot) return;
    AdminFilters.local({
      slot,
      foot: el.querySelector(`#bk-foot-${source}`),
      key: `backups-${source}`,
      items,
      fields: [
        { key: 'dates', type: 'dates', label: 'Any date', at: (b) => b.createdAt },
        { key: 'encrypted', type: 'select', label: 'Encrypted', options: [['', 'Encrypted or not'], ['yes', 'Encrypted'], ['no', 'Not encrypted']], match: (b, v) => b.name.endsWith('.enc') === (v === 'yes') },
      ],
      paint: (rows) => {
        const body = el.querySelector(`#bk-rows-${source}`);
        body.innerHTML = rows.map((b) => `<tr>
        <td style="white-space:nowrap">${esc(fmt(b.createdAt))} <span class="muted" style="font-size:0.78rem">· ${esc(ago(b.createdAt))}</span></td>
        <td>${esc(size(b.size))}</td>
        <td>${b.name.endsWith('.enc') ? '<span class="pill pill-stable">Yes</span>' : '<span class="pill pill-warn">No</span>'}</td>
        <td style="text-align:right"><button type="button" class="panel-link bk-dl" data-source="${source}" data-name="${esc(b.name)}">Download</button></td>
      </tr>`).join('') || '<tr><td colspan="4">No copies match</td></tr>';
        body.querySelectorAll('.bk-dl').forEach((b) => {
          b.onclick = () => download(b.dataset.source, b.dataset.name, b);
        });
      },
    });
  }

  function render(el) {
    const s = state;
    const c = s.config;
    const t = s.lastTest;
    el.innerHTML = `
      ${banner(s)}
      <div class="metrics-row act-stats">
        ${stat('Last backup', s.last.at ? ago(s.last.at) : 'Never', s.last.at ? `${esc(size(s.last.size))} · ${s.last.status === 'ok' ? 'off-server' : s.last.status === 'local-only' ? 'server only' : 'failed'}` : 'press Back up now', s.health === 'error' ? 'act-stat-warn' : '')}
        ${stat('Off-server copies', c.remoteConfigured ? (s.remote ? s.remote.length : '?') : '0', c.remoteConfigured ? `kept ${c.keepDays} days` : 'storage not set up', c.remoteConfigured ? '' : 'act-stat-warn')}
        ${stat('Next backup', c.enabled ? inFuture(s.nextDue) : 'Paused', c.enabled ? `every ${c.intervalHours} h` : 'automatic backups are off')}
        ${stat('Restore test', t ? (t.ok ? 'Passed' : 'Failed') : 'Not run', t ? esc(ago(t.at)) : 'check a backup opens', t && !t.ok ? 'act-stat-warn' : '')}
      </div>

      <div class="bk-actions">
        <button type="button" class="btn btn-primary" id="bk-run" ${busy ? 'disabled' : ''}>${busy === 'run' ? 'Backing up…' : 'Back up now'}</button>
        <button type="button" class="btn btn-ghost" id="bk-test" ${busy ? 'disabled' : ''}>${busy === 'test' ? 'Testing…' : 'Test restore'}</button>
        <span class="muted" id="bk-msg" style="font-size:0.85rem"></span>
      </div>
      ${t ? `<p class="muted bk-test-line">Last restore test: ${t.ok ? '✓' : '✗'} ${esc(t.name || '')} from ${t.source === 'remote' ? 'off-server storage' : 'this server'}
        ${t.ok && t.counts ? ` — opened fine: ${esc(t.counts.users)} patients, ${esc(t.counts.homeVisits ?? 0)} home visits, ${esc(t.counts.payments ?? 0)} payments.` : ` — ${esc(t.error || '')}`}</p>` : ''}

      <div class="pv-grid">
        <div class="panel">
          <div class="panel-head"><div><h3>Off-server storage</h3><p>Any S3-compatible storage. Use a bucket only for backups, with a key that can only reach that bucket.</p></div></div>
          <div class="bk-providers">${Object.entries(PROVIDERS).map(([k, p]) => `<button type="button" class="tm-preset" data-provider="${k}">${esc(p.label)}</button>`).join('')}</div>
          <form id="bk-form" autocomplete="off">
            <div class="form-row"><label>Endpoint URL ${fromEnv('endpoint')}</label><input name="endpoint" value="${esc(c.endpoint)}" placeholder="https://… (leave empty for Amazon S3)" /></div>
            <div class="tm-fields">
              <div class="form-row"><label>Bucket ${fromEnv('bucket')}</label><input name="bucket" value="${esc(c.bucket)}" placeholder="ehealth-backups" /></div>
              <div class="form-row"><label>Region ${fromEnv('region')}</label><input name="region" value="${esc(c.region)}" placeholder="auto" /></div>
              <div class="form-row"><label>Access key ID ${fromEnv('accessKeyId')}</label><input name="accessKeyId" value="" placeholder="${esc(c.accessKeyId || 'Paste access key ID')}" /></div>
              <div class="form-row"><label>Secret access key ${fromEnv('secretAccessKey')}</label><input name="secretAccessKey" type="password" value="" placeholder="${c.secretAccessKeySet ? 'Saved — leave empty to keep' : 'Paste secret key'}" /></div>
              <div class="form-row"><label>Folder in bucket ${fromEnv('prefix')}</label><input name="prefix" value="${esc(c.prefix)}" placeholder="production/" /></div>
            </div>
            <h4 class="bk-h4">Encryption passphrase ${fromEnv('encryptionKey')}</h4>
            <p class="muted" style="font-size:0.8rem;margin-bottom:8px">Backups are locked with this passphrase before they leave the server.
              <strong>Write it down and keep it somewhere safe outside this server</strong> (a password manager). Without it, nobody — including you — can restore a backup.
              Changing it only affects new backups.</p>
            <div class="form-row"><input name="encryptionKey" type="password" value="" placeholder="${c.encryptionKeySet ? (c.encryptionKeyStrong ? 'Saved — leave empty to keep' : 'Too short — at least 12 characters') : 'At least 12 characters, e.g. four random words'}" /></div>
            <h4 class="bk-h4">Schedule</h4>
            <div class="tm-fields">
              <div class="form-row"><label>Back up every (hours) ${fromEnv('intervalHours')}</label><input name="intervalHours" type="number" min="1" max="168" value="${esc(c.intervalHours)}" /></div>
              <div class="form-row"><label>Keep off-server copies (days) ${fromEnv('keepDays')}</label><input name="keepDays" type="number" min="1" value="${esc(c.keepDays)}" /></div>
              <div class="form-row"><label>Copies kept on this server ${fromEnv('localKeep')}</label><input name="localKeep" type="number" min="1" max="60" value="${esc(c.localKeep)}" /></div>
            </div>
            <label class="bk-check"><input type="checkbox" name="enabled" ${c.enabled ? 'checked' : ''} /> Automatic backups on</label>
            <div style="margin-top:12px"><button type="submit" class="btn btn-primary">Save backup settings</button> <span class="muted" id="bk-saved" style="font-size:0.85rem"></span></div>
          </form>
        </div>

        <div class="panel">
          <div class="panel-head"><div><h3>If the server crashes</h3><p>How to get your data back.</p></div></div>
          <ol class="bk-steps">
            <li>Deploy the app on a new server as usual (see COOLIFY.md), with the same <code>BACKUP_*</code> settings and passphrase in its environment.</li>
            <li>In Coolify, open the app's <strong>Terminal</strong> and run<br><code>node backend/scripts/restore-backup.js --latest --install</code></li>
            <li>Press <strong>Restart</strong>. The app switches to the restored data and keeps the old database file beside it.</li>
            <li>Sign in and check. Patients, visits and payments are back as of that backup.</li>
          </ol>
          <p class="muted" style="font-size:0.8rem">To roll back this server to an earlier copy, use the same command with <code>--name &lt;file name&gt;</code> instead of <code>--latest</code>.
            A downloaded copy can be opened on any computer with Node.js: <code>node backend/scripts/restore-backup.js --file &lt;file&gt; --out restored.db</code></p>
          <p class="muted" style="font-size:0.8rem">Run “Test restore” every month or so. It downloads the newest copy, unlocks it and checks it opens, without touching live data.</p>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><div><h3>Off-server copies</h3><p>${c.remoteConfigured ? `In bucket <code>${esc(c.bucket)}</code>${c.prefix ? ` / <code>${esc(c.prefix)}</code>` : ''}. Older than ${esc(c.keepDays)} days are removed; the newest 3 are always kept.` : 'Set up storage above to keep copies away from this server.'}</p></div></div>
        ${s.remoteError ? `<p class="error-msg">Could not list storage: ${esc(s.remoteError)}</p>` : c.remoteConfigured ? listRows(s.remote, 'remote') : ''}
      </div>
      <div class="panel">
        <div class="panel-head"><div><h3>Copies on this server</h3><p>The newest ${esc(c.localKeep)}, for a quick rollback. They are lost if the server is lost.</p></div></div>
        ${listRows(s.local, 'local')}
      </div>`;
    bind(el);
  }

  async function download(source, name, btn) {
    btn.textContent = 'Downloading…';
    try {
      const res = await fetch(apiUrl(`/backups/download?source=${source}&name=${encodeURIComponent(name)}`), {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error?.message || `Download failed (${res.status})`);
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      btn.textContent = 'Downloaded';
    } catch (err) {
      btn.textContent = 'Download';
      alert(err.message);
    }
  }

  function bind(el) {
    const msg = el.querySelector('#bk-msg');
    el.querySelector('#bk-run').onclick = async () => {
      busy = 'run';
      render(el);
      let note = '';
      try {
        const r = await api('/backups/run', { method: 'POST' }, 0, { timeoutMs: 180000 });
        note = r.backup.remote ? `Saved and sent off the server (${size(r.backup.size)}).` : 'Saved on this server only — set up off-server storage.';
      } catch (err) {
        note = `Backup failed: ${err.message}`;
      }
      busy = '';
      await reload(el);
      el.querySelector('#bk-msg').textContent = note;
    };
    el.querySelector('#bk-test').onclick = async () => {
      busy = 'test';
      render(el);
      let note = '';
      try {
        const r = await api('/backups/test-restore', { method: 'POST' }, 0, { timeoutMs: 180000 });
        note = r.result?.ok ? 'Restore test passed.' : 'Restore test failed.';
      } catch (err) {
        note = `Restore test failed: ${err.message}`;
      }
      busy = '';
      await reload(el);
      el.querySelector('#bk-msg').textContent = note;
    };
    filterRows(el, state.remote || [], 'remote');
    filterRows(el, state.local || [], 'local');
    el.querySelectorAll('[data-provider]').forEach((b) => {
      b.onclick = () => {
        const p = PROVIDERS[b.dataset.provider];
        const f = el.querySelector('#bk-form');
        f.endpoint.value = p.endpoint;
        f.region.value = p.region;
        f.endpoint.focus();
        if (p.endpoint.includes('<')) f.endpoint.setSelectionRange(p.endpoint.indexOf('<'), p.endpoint.indexOf('>') + 1);
      };
    });
    el.querySelector('#bk-form').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const body = {};
      ['endpoint', 'bucket', 'region', 'prefix', 'intervalHours', 'keepDays', 'localKeep'].forEach((k) => {
        body[k] = f[k].value.trim();
      });
      ['accessKeyId', 'secretAccessKey', 'encryptionKey'].forEach((k) => {
        if (f[k].value.trim()) body[k] = f[k].value.trim();
      });
      body.enabled = f.enabled.checked;
      if (body.endpoint.includes('<')) {
        el.querySelector('#bk-saved').textContent = 'Replace the <…> part of the endpoint with your own value.';
        return;
      }
      if (body.encryptionKey && !confirm('Have you written the passphrase down somewhere safe, outside this server? Without it backups cannot be restored.')) return;
      try {
        await api('/backups/settings', { method: 'PUT', body: JSON.stringify(body) });
        await reload(el);
        el.querySelector('#bk-saved').textContent = 'Saved. Press “Back up now” to check it works.';
      } catch (err) {
        el.querySelector('#bk-saved').textContent = err.message;
      }
    };
  }

  async function reload(el) {
    state = await api('/backups', {}, 0, { timeoutMs: 60000 });
    render(el);
  }

  window.loadBackupsPage = function loadBackupsPage() {
    const el = document.getElementById('page-backups');
    if (!el) return;
    runPage(el, 'Loading backups…', () => reload(el), window.loadBackupsPage);
  };
})();
