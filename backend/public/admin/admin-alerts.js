/* Admin alerts: plays the eHealth chime and shows a note when a home visit needs assigning
 * (a new booking, or one a health professional handed back). Checks every 30 seconds. */
(function () {
  const POLL_MS = 30000;
  let known = null; // ids of visits waiting to be assigned
  const chime = new Audio('/admin/eh-chime.mp3');
  chime.preload = 'auto';

  // Browsers only play sound after the page has been clicked once.
  document.addEventListener(
    'click',
    () => {
      chime.muted = true;
      chime.play().then(() => { chime.pause(); chime.currentTime = 0; chime.muted = false; }).catch(() => { chime.muted = false; });
    },
    { once: true, capture: true }
  );

  function note(text) {
    const old = document.querySelector('.eh-alert-note');
    if (old) old.remove();
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'eh-alert-note';
    el.setAttribute('role', 'alert');
    el.style.cssText =
      'position:fixed;right:20px;bottom:20px;z-index:9999;max-width:360px;text-align:left;padding:14px 16px;border-radius:12px;border:1px solid #2563eb;background:#0f1b33;color:#f8fafc;font:14px/1.4 system-ui,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.4);cursor:pointer';
    el.innerHTML = '<strong style="display:block;margin-bottom:4px">🔔 Home visits</strong>';
    el.appendChild(document.createTextNode(text));
    el.onclick = () => {
      el.remove();
      if (typeof window.showPage === 'function') window.showPage('homevisits');
    };
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 20000);
  }

  async function check() {
    try {
      if (typeof getToken !== 'function' || !getToken()) { known = null; return; }
      if (typeof canAccess === 'function' && !canAccess('homevisits')) return;
      const { visits } = await api('/home-visits?status=requested');
      const ids = new Set((visits || []).map((v) => v.id));
      if (known) {
        const fresh = (visits || []).filter((v) => !known.has(v.id));
        if (fresh.length) {
          chime.currentTime = 0;
          chime.play().catch(() => {});
          const v = fresh[0];
          note(
            fresh.length === 1
              ? `${v.referenceCode} · ${v.service?.name || 'Home visit'} for ${v.patientName}${v.area ? ` (${v.area})` : ''} needs a health professional.`
              : `${fresh.length} home visits need a health professional.`
          );
        }
      }
      known = ids;
    } catch {
      /* offline or signed out: try again later */
    }
  }

  setTimeout(check, 3000);
  setInterval(check, POLL_MS);
})();
