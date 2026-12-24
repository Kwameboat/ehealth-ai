/* Admin → Dashboard with interactive 3D charts (three.js r128, served from /admin/vendor).
 * Every number and bar comes from /admin/api/dashboard. Without WebGL the same
 * numbers are shown as flat charts. */
(function () {
  const C = { cyan: 0x4cd7f6, blue: 0x4d8eff, violet: 0xa078ff, green: 0x34d399, amber: 0xfbbf24, grid: 0x2d3449, gridDim: 0x171f33 };
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const TILT_KEY = 'ehealth_admin_tilt';
  let scenes = []; // { renderer, alive } of the current render
  let webglOk = null;

  const esc = (s) => escapeHtml(s == null ? '' : String(s));
  const fmt = (n) => Number(n || 0).toLocaleString();

  function hasWebGL() {
    if (webglOk !== null) return webglOk;
    try {
      const c = document.createElement('canvas');
      webglOk = Boolean(window.THREE && (c.getContext('webgl2') || c.getContext('webgl')));
    } catch {
      webglOk = false;
    }
    return webglOk;
  }

  function disposeScenes() {
    scenes.forEach((s) => {
      s.alive = false;
      try {
        s.renderer.dispose();
        s.renderer.forceContextLoss?.();
      } catch {
        /* ignore */
      }
    });
    scenes = [];
  }

  /** Shared setup: renderer sized to its box, drag-to-orbit, render loop that sleeps when hidden. */
  function makeScene(canvas, { fov = 42, cam = [0, 1, 5], look = [0, 0, 0], autoSpin = 0, dragX = 0.01, dragY = 0.008, limitX = 0.8 } = {}) {
    const box = canvas.parentElement;
    const w = Math.max(box.clientWidth, 10);
    const h = Math.max(box.clientHeight, 10);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(fov, w / h, 0.1, 100);
    camera.position.set(...cam);
    camera.lookAt(...look);
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    scene.add(new THREE.AmbientLight(0xd8e2ff, 0.7));
    const key = new THREE.DirectionalLight(C.cyan, 1.2);
    key.position.set(4, 7, 5);
    scene.add(key);
    const rim = new THREE.PointLight(C.violet, 1.1, 18);
    rim.position.set(-4, 3, -3);
    scene.add(rim);
    const root = new THREE.Group();
    scene.add(root);

    const state = { renderer, alive: true, rotY: 0, rotX: 0.12, dragging: false, onFrame: null, camera, scene, root, spinBoost: 0 };
    let lx = 0;
    let ly = 0;
    canvas.addEventListener('pointerdown', (e) => {
      state.dragging = true;
      lx = e.clientX;
      ly = e.clientY;
      canvas.setPointerCapture?.(e.pointerId);
    });
    canvas.addEventListener('pointerup', () => {
      state.dragging = false;
    });
    canvas.addEventListener('pointercancel', () => {
      state.dragging = false;
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!state.dragging) return;
      state.rotY += (e.clientX - lx) * dragX;
      state.rotX = Math.max(-limitX, Math.min(limitX, state.rotX + (e.clientY - ly) * dragY));
      lx = e.clientX;
      ly = e.clientY;
    });

    const resize = () => {
      const nw = Math.max(box.clientWidth, 10);
      const nh = Math.max(box.clientHeight, 10);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
      renderer.setSize(nw, nh, false);
    };
    const ro = window.ResizeObserver ? new ResizeObserver(resize) : null;
    ro?.observe(box);

    function loop(t) {
      if (!state.alive) {
        ro?.disconnect();
        return;
      }
      requestAnimationFrame(loop);
      if (document.hidden || canvas.offsetParent === null) return; // page not on screen
      if (!state.dragging && !reduceMotion) state.rotY += autoSpin + state.spinBoost;
      state.spinBoost *= 0.94;
      root.rotation.y += (state.rotY - root.rotation.y) * 0.12;
      root.rotation.x += (state.rotX - root.rotation.x) * 0.12;
      state.onFrame?.(reduceMotion ? 0 : t);
      renderer.render(scene, camera);
    }
    requestAnimationFrame(loop);
    scenes.push(state);
    return state;
  }

  function pointer(canvas, e) {
    const r = canvas.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }

  // ---------- KPI mini scenes ----------

  function patientsScene(canvas, data, hud) {
    const s = makeScene(canvas, { cam: [0, 0.9, 4.2], autoSpin: 0.01, dragX: 0.015, dragY: 0.012 });
    const n = Math.max(1, Math.min(6, data.stats.activeUsers || 1));
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.025, 8, 48), new THREE.MeshBasicMaterial({ color: C.green, transparent: true, opacity: 0.5 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = -0.55;
    s.root.add(ring);
    const head = new THREE.SphereGeometry(0.22, 16, 16);
    const body = new THREE.CylinderGeometry(0.16, 0.26, 0.58, 16);
    const figs = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const mat = new THREE.MeshStandardMaterial({ color: i === 0 ? C.cyan : C.blue, emissive: 0x002e6a, emissiveIntensity: 0.45, roughness: 0.25, metalness: 0.2 });
      const g = new THREE.Group();
      const hm = new THREE.Mesh(head, mat);
      hm.position.y = 0.36;
      const bm = new THREE.Mesh(body, mat);
      bm.position.y = -0.12;
      g.add(hm, bm);
      g.position.set(Math.cos(a) * 0.92, 0, Math.sin(a) * 0.92);
      s.root.add(g);
      figs.push(g);
    }
    canvas.addEventListener('click', () => {
      s.spinBoost = 0.25;
      hud.textContent = `${fmt(data.stats.users)} registered · ${fmt(data.growth?.newUsers7d)} new this week`;
    });
    s.onFrame = (t) => figs.forEach((f, i) => (f.position.y = Math.sin(t * 0.003 + i * 2.1) * 0.12));
  }

  function successScene(canvas, rate, hud) {
    const s = makeScene(canvas, { cam: [0, 0.9, 4.2], autoSpin: 0.01, dragX: 0.015, dragY: 0.012 });
    const frac = rate == null ? 0.02 : Math.max(0.02, rate / 100);
    const track = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.05, 8, 64), new THREE.MeshBasicMaterial({ color: C.grid }));
    s.root.add(track);
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(0.95, 0.14, 16, 64, Math.PI * 2 * frac),
      new THREE.MeshStandardMaterial({ color: C.cyan, emissive: 0x03b5d3, emissiveIntensity: 0.5, roughness: 0.2, metalness: 0.35 })
    );
    s.root.add(arc);
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.45, 0), new THREE.MeshStandardMaterial({ color: C.green, emissive: 0x064e3b, emissiveIntensity: 0.6, wireframe: true }));
    s.root.add(core);
    let pulse = 1;
    canvas.addEventListener('click', () => {
      s.spinBoost = 0.25;
      pulse = 1.28;
      hud.textContent = rate == null ? 'No AI requests yet' : `${rate}% of AI requests completed`;
    });
    s.onFrame = () => {
      core.rotation.y -= 0.025;
      core.rotation.x += 0.015;
      pulse += (1 - pulse) * 0.1;
      core.scale.setScalar(pulse);
    };
  }

  function pointsScene(canvas, data, hud) {
    const s = makeScene(canvas, { cam: [0, 0.9, 4.2], autoSpin: 0.01, dragX: 0.015, dragY: 0.012 });
    const geo = new THREE.CylinderGeometry(0.42, 0.42, 0.12, 8);
    const coins = [C.violet, C.cyan, C.blue].map((color, i) => {
      const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color, emissive: 0x23005c, emissiveIntensity: 0.45, roughness: 0.22, metalness: 0.55 }));
      m.position.set((i - 1) * 0.72, (i - 1) * 0.25, i === 1 ? 0.35 : -0.2);
      m.rotation.x = Math.PI / 2.4;
      s.root.add(m);
      return m;
    });
    canvas.addEventListener('click', () => {
      s.spinBoost = 0.28;
      hud.textContent = `${fmt(data.stats.pointsDebitedToday)} pts spent today`;
    });
    s.onFrame = (t) =>
      coins.forEach((c, i) => {
        c.rotation.z = t * 0.002 + i;
        c.position.y = (i - 1) * 0.22 + Math.sin(t * 0.003 + i * 1.6) * 0.12;
      });
  }

  // ---------- Activity bars ----------

  function seriesFor(data, mode) {
    if (mode === 'days') {
      return (data.series?.days || []).map((d) => ({
        count: d.count,
        label: new Date(d.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
        long: new Date(d.at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }),
      }));
    }
    // 24 hours → 12 bars of 2 hours
    const h = data.series?.hours || [];
    const out = [];
    for (let i = 0; i < h.length; i += 2) {
      const start = new Date(h[i].at);
      const t = start.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
      const short = start.toLocaleTimeString(undefined, { hour: 'numeric' });
      out.push({ count: h[i].count + (h[i + 1]?.count || 0), label: short, long: `${t} – ${new Date(start.getTime() + 2 * 3600 * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` });
    }
    return out;
  }

  function peakText(series, mode) {
    if (!series.length) return 'No data yet';
    const max = Math.max(...series.map((s) => s.count));
    if (!max) return mode === 'days' ? 'No AI requests in 14 days' : 'No AI requests in 24 hours';
    const p = series.find((s) => s.count === max);
    return `Peak: ${fmt(max)} request${max === 1 ? '' : 's'} · ${p.long}`;
  }

  function axisHtml(series) {
    const step = series.length > 8 ? 2 : 1;
    return series.map((s, i) => `<span>${i % step === 0 ? esc(s.label) : ''}</span>`).join('');
  }

  function activityScene(canvas, data, hudText, axis) {
    const s = makeScene(canvas, { cam: [0, 3.6, 8.4], look: [0, 0.8, 0], dragX: 0.008, dragY: 0.006, limitX: 0.45 });
    s.rotY = -0.18;
    s.rotX = 0.08;
    const grid = new THREE.GridHelper(13, 14, C.grid, C.gridDim);
    s.root.add(grid);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    let bars = [];
    let mode = 'hours';
    let series = [];

    function build() {
      bars.forEach((b) => s.root.remove(b));
      series = seriesFor(data, mode);
      const n = series.length || 1;
      const width = 11;
      const gap = width / n;
      const max = Math.max(1, ...series.map((x) => x.count));
      bars = series.map((d, i) => {
        const isPeak = d.count === max && d.count > 0;
        const mat = new THREE.MeshPhysicalMaterial({
          color: isPeak ? C.cyan : C.blue,
          emissive: isPeak ? 0x03b5d3 : 0x002e6a,
          emissiveIntensity: 0.35,
          roughness: 0.25,
          metalness: 0.15,
          transparent: true,
          opacity: 0.92,
        });
        const m = new THREE.Mesh(geo, mat);
        m.scale.set(gap * 0.62, 0.02, 0.75);
        m.position.x = (i - (n - 1) / 2) * gap;
        m.userData = { target: d.count ? 0.15 + (d.count / max) * 2.9 : 0.04, d, isPeak };
        s.root.add(m);
        return m;
      });
      hudText.textContent = peakText(series, mode);
      axis.innerHTML = axisHtml(series);
      axis.style.gridTemplateColumns = `repeat(${n}, minmax(0, 1fr))`;
    }
    build();

    const ray = new THREE.Raycaster();
    canvas.addEventListener('pointermove', (e) => {
      ray.setFromCamera(pointer(canvas, e), s.camera);
      const hit = ray.intersectObjects(bars)[0]?.object;
      bars.forEach((b) => (b.material.emissiveIntensity = b === hit ? 0.9 : 0.35));
      hudText.textContent = hit ? `${fmt(hit.userData.d.count)} request${hit.userData.d.count === 1 ? '' : 's'} · ${hit.userData.d.long}` : peakText(series, mode);
    });
    canvas.addEventListener('pointerleave', () => {
      bars.forEach((b) => (b.material.emissiveIntensity = 0.35));
      hudText.textContent = peakText(series, mode);
    });
    s.onFrame = (t) =>
      bars.forEach((b, i) => {
        const target = b.userData.target + (b.userData.d.count ? Math.sin(t * 0.002 + i) * 0.03 : 0);
        b.scale.y += (target - b.scale.y) * 0.12;
        b.position.y = b.scale.y / 2;
      });
    return {
      setMode(m) {
        mode = m;
        build();
      },
      reset() {
        s.rotY = -0.18;
        s.rotX = 0.08;
      },
    };
  }

  // ---------- Feature topology ----------

  function topologyScene(canvas, data, nameEl, hintEl) {
    const s = makeScene(canvas, { fov: 45, cam: [0, 1.4, 5.8], autoSpin: 0.003, limitX: 0.8 });
    s.rotX = 0.15;
    const feats = (data.topFeatures || []).slice(0, 6);
    const quality = new Map((data.quality?.byFeature || []).map((f) => [f.feature, f]));
    const total = feats.reduce((a, f) => a + f.count, 0);
    const core = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.62, 1),
      new THREE.MeshStandardMaterial({ color: C.violet, emissive: 0x3c0091, emissiveIntensity: 0.75, roughness: 0.2, metalness: 0.4, flatShading: true })
    );
    core.userData = { name: 'AI assistant', hint: `${fmt(total)} completed requests` };
    s.root.add(core);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x424754, transparent: true, opacity: 0.6 });
    const r1 = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.015, 8, 64), ringMat);
    r1.rotation.x = Math.PI / 2.2;
    const r2 = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.015, 8, 64), ringMat);
    r2.rotation.x = -Math.PI / 3;
    r2.rotation.y = Math.PI / 5;
    s.root.add(r1, r2);
    const maxC = Math.max(1, ...feats.map((f) => f.count));
    const lineMat = new THREE.LineBasicMaterial({ color: C.blue, transparent: true, opacity: 0.45 });
    const sats = feats.map((f, i) => {
      const a = (i / Math.max(feats.length, 1)) * Math.PI * 2;
      const size = 0.12 + (f.count / maxC) * 0.16;
      const q = quality.get(f.feature_key);
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(size, 16, 16),
        new THREE.MeshStandardMaterial({ color: i === 0 ? C.green : C.cyan, emissive: i === 0 ? 0x064e3b : 0x003640, emissiveIntensity: 0.6, roughness: 0.2 })
      );
      const y = i % 2 ? -0.35 : 0.35;
      m.position.set(Math.cos(a) * 1.9, y, Math.sin(a) * 1.9);
      m.userData = {
        name: f.name || f.feature_key,
        hint: `${fmt(f.count)} requests${q?.successRate != null ? ` · ${q.successRate}% ok` : ''}`,
        a,
        y,
      };
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), m.position.clone()]), lineMat);
      m.userData.line = line;
      s.root.add(m, line);
      return m;
    });
    nameEl.textContent = feats.length ? `AI assistant · ${feats.length} feature${feats.length === 1 ? '' : 's'} in use` : 'No AI requests yet';
    const ray = new THREE.Raycaster();
    canvas.addEventListener('click', (e) => {
      ray.setFromCamera(pointer(canvas, e), s.camera);
      const hit = ray.intersectObjects([core, ...sats])[0]?.object;
      if (hit) {
        nameEl.textContent = hit.userData.name;
        hintEl.textContent = hit.userData.hint;
      }
    });
    s.onFrame = (t) => {
      core.rotation.y -= 0.008;
      core.rotation.x += 0.004;
      sats.forEach((m, i) => {
        const a = m.userData.a + t * 0.00035;
        m.position.set(Math.cos(a) * 1.9, m.userData.y + Math.sin(t * 0.002 + i) * 0.12, Math.sin(a) * 1.9);
        const p = m.userData.line.geometry.attributes.position;
        p.setXYZ(1, m.position.x, m.position.y, m.position.z);
        p.needsUpdate = true;
      });
    };
  }

  // ---------- Success-by-feature model ----------

  function modelScene(canvas, layers, hud, buttons, controls) {
    const s = makeScene(canvas, { fov: 44, cam: [0, 1.8, 7.2], autoSpin: 0.0025, dragX: 0.009, dragY: 0.007, limitX: 0.7 });
    s.rotY = 0.25;
    const colors = [C.cyan, C.blue, C.violet];
    const xs = layers.length === 1 ? [0] : layers.length === 2 ? [-1.4, 1.4] : [-2.4, 0, 2.4];
    const maxT = Math.max(1, ...layers.map((l) => l.total));
    const nodeGeo = new THREE.SphereGeometry(0.16, 16, 16);
    const groups = layers.map(() => []);
    const all = [];
    layers.forEach((l, li) => {
      const frame = new THREE.Mesh(new THREE.RingGeometry(1.55, 1.6, 40), new THREE.MeshBasicMaterial({ color: colors[li], transparent: true, opacity: 0.25, side: THREE.DoubleSide }));
      frame.position.x = xs[li];
      frame.rotation.y = Math.PI / 2;
      s.root.add(frame);
      const count = 4 + Math.round((l.total / maxT) * 6);
      const okCount = Math.round(count * ((l.successRate ?? 0) / 100));
      for (let i = 0; i < count; i++) {
        const a = (i / count) * Math.PI * 2;
        const r = i % 2 ? 0.7 : 1.25;
        const ok = i < okCount;
        const m = new THREE.Mesh(
          nodeGeo,
          new THREE.MeshStandardMaterial({ color: ok ? colors[li] : 0xffb4ab, emissive: ok ? colors[li] : 0x93000a, emissiveIntensity: 0.45, roughness: 0.2, metalness: 0.3 })
        );
        m.position.set(xs[li], Math.sin(a) * r, Math.cos(a) * r);
        m.userData = { layer: li, baseY: m.position.y };
        s.root.add(m);
        groups[li].push(m);
        all.push(m);
      }
    });
    for (let l = 0; l < groups.length - 1; l++) {
      groups[l].forEach((a, i) =>
        groups[l + 1].forEach((b, j) => {
          if ((i + j) % 2) return;
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints([a.position.clone(), b.position.clone()]),
            new THREE.LineBasicMaterial({ color: l === 0 ? C.cyan : C.violet, transparent: true, opacity: 0.3 })
          );
          s.root.add(line);
        })
      );
    }
    let zoom = 7.2;
    const allText = hud.textContent;
    function focus(li) {
      all.forEach((n) => {
        n.material.emissiveIntensity = n.userData.layer === li ? 0.95 : 0.2;
        n.scale.setScalar(n.userData.layer === li ? 1.35 : 0.9);
      });
      const l = layers[li];
      hud.textContent = `${l.name} · ${l.successRate}% completed · ${fmt(l.total)} requests`;
      s.rotY = (li - (layers.length - 1) / 2) * -0.45;
      buttons.forEach((b) => b.classList.toggle('on', Number(b.dataset.layer) === li));
    }
    const ray = new THREE.Raycaster();
    canvas.addEventListener('click', (e) => {
      ray.setFromCamera(pointer(canvas, e), s.camera);
      const hit = ray.intersectObjects(all)[0]?.object;
      if (hit) focus(hit.userData.layer);
    });
    buttons.forEach((b) => (b.onclick = () => focus(Number(b.dataset.layer))));
    controls.zoomIn.onclick = () => (zoom = Math.max(4.5, zoom - 0.9));
    controls.zoomOut.onclick = () => (zoom = Math.min(10.5, zoom + 0.9));
    controls.reset.onclick = () => {
      s.rotY = 0.25;
      s.rotX = 0.12;
      zoom = 7.2;
      all.forEach((n) => {
        n.material.emissiveIntensity = 0.45;
        n.scale.setScalar(1);
      });
      hud.textContent = allText;
      buttons.forEach((b) => b.classList.remove('on'));
    };
    s.onFrame = (t) => {
      s.camera.position.z += (zoom - s.camera.position.z) * 0.12;
      all.forEach((n, i) => (n.position.y = n.userData.baseY + Math.sin(t * 0.0025 + i) * 0.06));
    };
  }

  // ---------- Page ----------

  function badge(text, tone = 'ok') {
    return `<span class="d3-badge d3-badge-${tone}">${esc(text)}</span>`;
  }

  function flatBars(series) {
    const max = Math.max(1, ...series.map((s) => s.count));
    return `<div class="d3-flat">${series
      .map((s) => `<div title="${esc(s.long)}: ${s.count}"><span style="height:${Math.max(2, (s.count / max) * 100)}%"></span></div>`)
      .join('')}</div>`;
  }

  // ---------- Paystack revenue (live) ----------
  // Money patients paid through Paystack, Paystack's fees and what is left (services/revenue.js).

  const REVENUE_REFRESH_MS = 30_000;
  const REVENUE_TYPES = { points: 'Points', home_visit: 'Home visits', medicine: 'Medicine delivery' };
  let revenueTimer = null;

  function revenueShell() {
    if (!canAccess('payments')) return '';
    return `
      <section class="d3-card revenue" id="revenue">
        <header>
          <div>
            <h3>Paystack Revenue <span class="d3-badge d3-badge-ok ai-spend-live"><span class="d3-dot d3-dot-green"></span>LIVE</span></h3>
            <p class="muted">What patients paid through Paystack. Updates every ${REVENUE_REFRESH_MS / 1000} seconds.</p>
          </div>
          <div class="ai-spend-actions">
            <span class="muted" id="revenue-updated"></span>
            <button type="button" class="d3-chip" id="revenue-refresh">Refresh</button>
            <button type="button" class="d3-chip" id="revenue-payments">View payments</button>
          </div>
        </header>
        <div id="revenue-body"><p class="muted">Adding up payments…</p></div>
      </section>`;
  }

  function cash(minor, currency) {
    const n = (Number(minor || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return `${esc(currency === 'GHS' ? 'GHC' : currency)} ${n}`;
  }

  const plural = (n, word) => `${fmt(n)} ${word}${Number(n) === 1 ? '' : 's'}`;

  function revenueCurrency(c) {
    const fig = (label, b) =>
      `<div class="ai-spend-fig"><span class="d3-label">${label}</span><strong>${cash(b.gross, c.currency)}</strong><small>${plural(b.payments, 'payment')} · ${cash(b.net, c.currency)} after fees</small></div>`;
    const dayName = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const best = c.daily.reduce((a, b) => (b.gross > a.gross ? b : a), c.daily[0]);
    const max = Math.max(1, best.gross);
    const types = Object.entries(REVENUE_TYPES)
      .filter(([k]) => c.byType[k])
      .map(([k, label]) => `<span class="api-kind">${label} <strong>${cash(c.byType[k].gross, c.currency)}</strong> · ${plural(c.byType[k].payments, 'payment')}</span>`)
      .join('');
    const refunds = [
      c.refunds.dueCount ? `${cash(c.refunds.due, c.currency)} is due back to patients (${plural(c.refunds.dueCount, 'refund')})` : '',
      c.refunds.doneCount ? `${cash(c.refunds.done, c.currency)} was refunded` : '',
    ].filter(Boolean);
    return `
      <div class="ai-spend-grid">
        ${fig('Today', c.today)}${fig('Last 7 days', c.week)}${fig('This month', c.month)}${fig('Last month', c.lastMonth)}${fig('All time', c.all)}
      </div>
      <p class="revenue-net">All time: ${cash(c.all.gross, c.currency)} paid − ${cash(c.all.fees, c.currency)} Paystack fees = <strong>${cash(c.all.net, c.currency)}</strong> for you</p>
      <div>
        <span class="d3-label">Paid per day, last 30 days</span>
        <div class="d3-stage revenue-chart" role="img" aria-label="${best.gross ? `Best day ${dayName(best.day)}, ${cash(best.gross, c.currency)}` : 'No payments in the last 30 days'}">
          <div class="d3-hud d3-hud-tl"><span class="d3-dot"></span><span>${best.gross ? `Best day: ${dayName(best.day)} · ${cash(best.gross, c.currency)}` : 'No payments in the last 30 days'}</span></div>
          <div class="d3-flat">${c.daily
            .map((d) => `<div title="${dayName(d.day)}: ${cash(d.gross, c.currency)}"><span style="height:${d.gross ? Math.max(3, (d.gross / max) * 100) : 0}%"></span></div>`)
            .join('')}</div>
        </div>
        <div class="revenue-axis"><span>${dayName(c.daily[0].day)}</span><span>Today</span></div>
      </div>
      <div class="api-kinds">${types}</div>
      ${refunds.length ? `<p class="ai-spend-warn">${refunds.join('; ')}. Not counted in the figures above.</p>` : ''}`;
  }

  function revenueBody(r) {
    const notes = ['Paystack payments only: cash paid at a home visit is on the Payments page, not here. Refunds made inside Paystack are not seen by this app.'];
    if (r.feesUnknown) notes.push(`Paystack gave no fee for ${plural(r.feesUnknown, 'payment')}, so the amount after fees is slightly high.`);
    if (r.unconfirmed) notes.push(`${plural(r.unconfirmed, 'payment')} marked paid here but not confirmed by Paystack, so not counted.`);
    if (r.testPayments) notes.push(`${plural(r.testPayments, 'Paystack test payment')} left out.`);
    return `
      ${r.configured ? '' : '<p class="ai-spend-warn">Paystack is not set up. Add the keys in Settings & Keys.</p>'}
      ${r.currencies.length ? r.currencies.map(revenueCurrency).join('') : '<p class="muted">No Paystack payments yet. The first one shows here.</p>'}
      ${notes.map((n) => `<p class="muted ai-spend-note">${n}</p>`).join('')}`;
  }

  function startRevenue(el) {
    clearInterval(revenueTimer);
    const card = el.querySelector('#revenue');
    if (!card) return;
    const updated = card.querySelector('#revenue-updated');
    let busy = false;
    const refresh = async () => {
      if (!card.isConnected) return clearInterval(revenueTimer);
      if (busy || document.hidden || el.offsetParent === null) return;
      busy = true;
      try {
        card.querySelector('#revenue-body').innerHTML = revenueBody(await api('/payments/revenue', {}, 0, { timeoutMs: 30000 }));
        updated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
      } catch (err) {
        updated.textContent = `Update failed: ${err?.message || err}`;
      } finally {
        busy = false;
      }
    };
    card.querySelector('#revenue-refresh').onclick = refresh;
    card.querySelector('#revenue-payments').onclick = () => showPage('payments');
    refresh();
    revenueTimer = setInterval(refresh, REVENUE_REFRESH_MS);
  }

  // ---------- OpenRouter AI spend (live) ----------
  // Exact charges from OpenRouter: its own key totals (/api/v1/key) and each request's usage.cost.

  const SPEND_REFRESH_MS = 10_000;
  let spendTimer = null;

  function usd(v) {
    if (v == null || !Number.isFinite(Number(v))) return '—';
    const n = Number(v);
    if (n === 0) return '$0.00';
    // OpenRouter charges fractions of a cent per request: show them in full (up to 8 decimals).
    const digits = Math.abs(n) >= 1 ? 6 : 8;
    return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: digits })}`;
  }

  function ago(iso) {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return new Date(iso).toLocaleDateString();
  }

  const shortModel = (m) => esc(String(m || 'unknown').replace(/^[^/]+\//, ''));

  function spendShell() {
    return `
      <section class="d3-card ai-spend" id="ai-spend">
        <header>
          <div>
            <h3>OpenRouter AI Spend <span class="d3-badge d3-badge-ok ai-spend-live"><span class="d3-dot d3-dot-green"></span>LIVE</span></h3>
            <p class="muted">What OpenRouter is charging for the AI, in US dollars. Updates every ${SPEND_REFRESH_MS / 1000} seconds.</p>
          </div>
          <div class="ai-spend-actions">
            <span class="muted" id="ai-spend-updated"></span>
            <button type="button" class="d3-chip" id="ai-spend-refresh">Refresh</button>
          </div>
        </header>
        <div id="ai-spend-body"><p class="muted">Asking OpenRouter…</p></div>
      </section>`;
  }

  function spendBody(s) {
    const a = s.account || {};
    const app = s.app || {};
    if (s.provider !== 'openrouter' && a.error) {
      return `<p class="muted">The AI is not running through OpenRouter (provider: ${esc(s.provider || 'none')}), so there is no OpenRouter spend to show.</p>`;
    }
    const fig = (label, value, sub = '') =>
      `<div class="ai-spend-fig"><span class="d3-label">${label}</span><strong>${usd(value)}</strong>${sub ? `<small>${sub}</small>` : ''}</div>`;
    const limit =
      a.limit != null
        ? fig('Key limit left', a.limitRemaining, `of ${usd(a.limit)}${a.limitReset ? ` · resets ${esc(a.limitReset)}` : ''}`)
        : fig('Key limit left', null, 'No limit set on this key');
    const last = (app.recent || [])[0];
    const t = app.today || {};
    const rows = (app.recent || [])
      .map(
        (r) => `<tr>
          <td>${esc(new Date(r.at).toLocaleTimeString())}</td>
          <td title="${esc(r.model)}">${shortModel(r.model)}</td>
          <td>${esc(r.kind || '')}</td>
          <td class="num">${fmt(r.promptTokens)}${r.cachedTokens ? ` <small>(${fmt(r.cachedTokens)} cached)</small>` : ''}</td>
          <td class="num">${fmt(r.completionTokens)}</td>
          <td class="num"><strong>${usd(r.costUsd)}</strong></td>
        </tr>`
      )
      .join('');
    return `
      ${a.error ? `<p class="ai-spend-warn">${a.stale ? 'Showing the last figures OpenRouter sent. ' : ''}Could not reach OpenRouter: ${esc(a.error)}</p>` : ''}
      <div class="ai-spend-grid">
        ${fig('Charged today (UTC)', a.usageDaily, 'OpenRouter\'s figure for this key')}
        ${fig('This week', a.usageWeekly, 'Monday–Sunday, UTC')}
        ${fig('This month', a.usageMonthly, 'UTC calendar month')}
        ${fig('All time', a.usageTotal, a.label ? `Key: ${esc(a.label)}` : '')}
        ${limit}
      </div>
      <div class="ai-spend-row">
        <div>
          <span class="d3-label">Latest AI request</span>
          ${
            last
              ? `<p><strong class="ai-spend-big">${usd(last.costUsd)}</strong> · ${shortModel(last.model)} · ${fmt(last.promptTokens)} in / ${fmt(last.completionTokens)} out tokens · <span data-ago="${esc(last.at)}">${ago(last.at)}</span></p>`
              : '<p class="muted">No AI requests recorded yet. The next one shows here with its exact cost.</p>'
          }
        </div>
        <div>
          <span class="d3-label">Recorded by this app</span>
          <p>Today ${usd(t.costUsd)} over ${fmt(t.requests)} requests${app.avgCostToday != null ? ` · ${usd(app.avgCostToday)} per request` : ''}</p>
          <p class="muted">Last hour ${usd(app.lastHour?.costUsd)} (${fmt(app.lastHour?.requests)}) · last 24h ${usd(app.last24h?.costUsd)} (${fmt(app.last24h?.requests)}) · this month ${usd(app.month?.costUsd)}</p>
        </div>
      </div>
      ${
        rows
          ? `<div class="ai-spend-table-wrap"><table class="ai-spend-table">
              <thead><tr><th>Time</th><th>Model</th><th>Type</th><th class="num">Input tokens</th><th class="num">Output tokens</th><th class="num">Charged</th></tr></thead>
              <tbody>${rows}</tbody></table></div>`
          : ''
      }
      ${
        (app.byModelToday || []).length > 1
          ? `<p class="muted">Today by model: ${app.byModelToday.map((m) => `${shortModel(m.model)} ${usd(m.costUsd)} (${fmt(m.requests)})`).join(' · ')}</p>`
          : ''
      }
      <p class="muted ai-spend-note">Every amount is what OpenRouter actually charged, not an estimate. The top figures are OpenRouter's own totals for this API key, so they also include any other app using the same key. "Recorded by this app" adds up the exact cost OpenRouter returned with each request made here.</p>`;
  }

  function startAiSpend(el) {
    clearInterval(spendTimer);
    const card = el.querySelector('#ai-spend');
    if (!card) return;
    const body = card.querySelector('#ai-spend-body');
    const updated = card.querySelector('#ai-spend-updated');
    let busy = false;
    const refresh = async (fresh = false) => {
      if (busy) return;
      if (!card.isConnected) return clearInterval(spendTimer);
      if (document.hidden || el.offsetParent === null) return;
      busy = true;
      try {
        const s = await api(`/dashboard/ai-spend${fresh ? '?fresh=1' : ''}`, {}, 0, { timeoutMs: 12000 });
        body.innerHTML = spendBody(s);
        updated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
      } catch (err) {
        updated.textContent = `Update failed: ${err?.message || err}`;
      } finally {
        busy = false;
      }
    };
    card.querySelector('#ai-spend-refresh').onclick = () => refresh(true);
    refresh();
    spendTimer = setInterval(() => {
      refresh();
      card.querySelectorAll('[data-ago]').forEach((n) => (n.textContent = ago(n.dataset.ago)));
    }, SPEND_REFRESH_MS);
  }

  // ---------- Other outside services: one card each ----------
  // Calls are counted as they happen; a charge is shown only when the provider reports one.

  const API_REFRESH_MS = 30_000;
  let apiTimer = null;
  const API_SERVICES = ['gemini', 'khaya', 'sms', 'paystack', 'push', 'maps'];

  function apiShell() {
    return `
      <section class="api-cards" id="api-cards">
        <header class="api-cards-head">
          <div><h3>Other API services</h3><p class="muted">Every call to each outside service, counted as it happens. Charges are shown only where the provider itself reports them. Updates every ${API_REFRESH_MS / 1000} seconds.</p></div>
          <button type="button" class="d3-chip" id="api-cards-refresh">Refresh</button>
        </header>
        <div class="api-grid">
          ${API_SERVICES.map((k) => `<article class="d3-card api-card" data-api="${k}"><p class="muted">Loading…</p></article>`).join('')}
        </div>
      </section>`;
  }

  function money2(amount, currency) {
    if (amount == null) return '—';
    const n = Number(amount);
    return `${esc(currency || '')} ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`.trim();
  }

  function kb(bytes) {
    return `${(Number(bytes || 0) / 1024).toLocaleString('en-US', { maximumFractionDigits: 1 })} KB`;
  }

  function apiUnits(s, units, kind = '') {
    if (s.service === 'gemini') return `${fmt(units)} tokens`;
    if (s.service === 'khaya') return /text/.test(kind) ? `${kb(units)} audio` : `${fmt(units)} characters`;
    return '';
  }

  function apiCardBody(s) {
    const pricingBadge =
      s.pricing === 'free'
        ? badge('FREE', 'ok')
        : s.pricing === 'provider'
          ? badge('PROVIDER CHARGES', 'ok')
          : badge('NO PRICE FROM PROVIDER', 'warn');
    const t = s.today || {};
    const fig = (label, v, sub = '') =>
      `<div class="ai-spend-fig"><span class="d3-label">${label}</span><strong>${fmt(v?.calls)}</strong><small>${sub || `${fmt(v?.ok)} ok · ${fmt(v?.failed)} failed`}</small></div>`;
    const notes = [];
    let extra = '';

    if (s.service === 'gemini') {
      notes.push(
        s.setup?.inUse
          ? 'The AI is running on Gemini directly.'
          : 'Not in use: the AI runs through OpenRouter (see the card above). Calls appear here only if Gemini is switched on.'
      );
      notes.push('Google returns token counts only, never a price. Billed spend is in your Google Cloud billing account.');
      extra = `<p>Tokens today <strong>${fmt(t.units)}</strong> · this month <strong>${fmt(s.month?.units)}</strong></p>`;
    }
    if (s.service === 'khaya') {
      if (!s.setup?.configured) notes.push('No Khaya key is set up, so there are no calls.');
      notes.push('Khaya does not report a price or balance through its API: check your plan at khaya.ai. Replays of the same message come from the server cache and are not calls.');
    }
    if (s.service === 'sms') {
      const live = s.live || {};
      if (!live.provider) notes.push('No SMS provider is set up. Codes go by WhatsApp instead (not counted here).');
      else extra += `<p>Provider <strong>${esc(live.provider === 'arkesel' ? 'Arkesel' : 'Hubtel')}</strong></p>`;
      const b = live.balance;
      if (b && !b.error) {
        extra += `<p>Arkesel balance: <strong>${b.smsBalance == null ? '—' : `${fmt(b.smsBalance)} SMS`}</strong>${b.mainBalance == null ? '' : ` · main <strong>${money2(b.mainBalance, '')}</strong>`}</p>`;
      } else if (b?.error) {
        notes.push(`Arkesel balance unavailable: ${esc(b.error)}`);
      }
      const rate = (t.costs || []).find((c) => c.currency === 'Hubtel rate');
      if (rate) extra += `<p>Hubtel rate charged today <strong>${money2(rate.amount, '')}</strong> over ${fmt(rate.priced)} messages (as Hubtel reports it)</p>`;
      if (live.provider === 'arkesel') notes.push('Arkesel\'s send reply has no price; the balance above is Arkesel\'s own figure.');
    }
    if (s.service === 'paystack') {
      const live = s.live || {};
      if (!live.configured) notes.push('Paystack is not set up.');
      for (const f of live.fees || []) {
        extra += `<div class="ai-spend-grid api-mini">
            <div class="ai-spend-fig"><span class="d3-label">Fees today (UTC)</span><strong>${money2(f.today, f.currency)}</strong></div>
            <div class="ai-spend-fig"><span class="d3-label">Fees this month</span><strong>${money2(f.month, f.currency)}</strong></div>
            <div class="ai-spend-fig"><span class="d3-label">Fees all time</span><strong>${money2(f.all, f.currency)}</strong><small>${fmt(f.payments)} payments · ${money2(f.paid, f.currency)} paid</small></div>
          </div>`;
      }
      const bal = live.balance;
      if (bal && !bal.error && (bal.balances || []).length) {
        extra += `<p>Paystack balance: ${bal.balances.map((b) => `<strong>${money2(b.amount, b.currency)}</strong>`).join(' · ')}</p>`;
      } else if (bal?.error) notes.push(`Paystack balance unavailable: ${esc(bal.error)}`);
      notes.push('Fees are the exact amounts Paystack deducted, taken from Paystack\'s own reply for each successful payment.');
    }
    if (s.service === 'push') notes.push('Firebase Cloud Messaging and browser Web Push are free. Failed sends are usually phones that uninstalled the app.');
    if (s.service === 'maps') notes.push('OpenStreetMap lookups are free (community-run servers with fair-use limits).');

    const kinds = (s.kindsToday || [])
      .map((k) => `<span class="api-kind">${esc(k.kind || 'call')} <strong>${fmt(k.calls)}</strong>${apiUnits(s, k.units, k.kind) ? ` · ${apiUnits(s, k.units, k.kind)}` : ''}</span>`)
      .join('');
    const rows = (s.recent || [])
      .map(
        (r) => `<tr>
          <td>${esc(new Date(r.at).toLocaleTimeString())}</td>
          <td>${esc(r.kind || '')}</td>
          <td>${r.ok ? '<span class="api-ok">OK</span>' : `<span class="api-bad">Failed${r.status ? ` ${r.status}` : ''}</span>`}</td>
          <td class="api-detail" title="${esc(r.detail)}">${esc(r.detail || apiUnits(s, r.units, r.kind))}</td>
          <td class="num">${r.cost == null ? '' : money2(r.cost, r.currency === 'Hubtel rate' ? '' : r.currency)}</td>
          <td class="num">${r.latencyMs == null ? '' : `${fmt(r.latencyMs)} ms`}</td>
        </tr>`
      )
      .join('');

    return `
      <header><h3>${esc(s.name)}</h3>${pricingBadge}</header>
      <div class="ai-spend-grid api-figs">
        ${fig('Calls today (UTC)', t)}
        ${fig('Last hour', s.lastHour)}
        ${fig('Last 24 hours', s.last24h)}
        ${fig('This month', s.month)}
      </div>
      ${extra}
      ${kinds ? `<div class="api-kinds">${kinds}</div>` : ''}
      ${
        rows
          ? `<div class="ai-spend-table-wrap"><table class="ai-spend-table"><thead><tr><th>Time</th><th>Type</th><th>Result</th><th>Detail</th><th class="num">Charged</th><th class="num">Took</th></tr></thead><tbody>${rows}</tbody></table></div>`
          : '<p class="muted">No calls yet. The next one shows here as it happens.</p>'
      }
      ${notes.map((n) => `<p class="muted ai-spend-note">${n}</p>`).join('')}`;
  }

  function startApiCards(el) {
    clearInterval(apiTimer);
    const wrap = el.querySelector('#api-cards');
    if (!wrap) return;
    let busy = false;
    // One request per card, one after the other.
    const refreshAll = async () => {
      if (busy) return;
      if (!wrap.isConnected) return clearInterval(apiTimer);
      if (document.hidden || el.offsetParent === null) return;
      busy = true;
      try {
        for (const key of API_SERVICES) {
          const card = wrap.querySelector(`[data-api="${key}"]`);
          if (!card?.isConnected) break;
          try {
            const s = await api(`/dashboard/api-usage/${key}`, {}, 0, { timeoutMs: 12000 });
            card.innerHTML = apiCardBody(s);
          } catch (err) {
            card.innerHTML = `<header><h3>${esc(key)}</h3>${badge('UNAVAILABLE', 'bad')}</header><p class="muted">${esc(err?.message || err)}</p>`;
          }
        }
      } finally {
        busy = false;
      }
    };
    wrap.querySelector('#api-cards-refresh').onclick = refreshAll;
    refreshAll();
    apiTimer = setInterval(refreshAll, API_REFRESH_MS);
  }

  window.loadDashboard = async function loadDashboard() {
    const el = document.getElementById('page-dashboard');
    await runPage(
      el,
      'Loading clinical data…',
      async () => {
        const data = await api('/dashboard', {}, 0, { timeoutMs: 8000 });
        disposeScenes();
        const { stats } = data;
        const q = data.quality || {};
        const rate = q.successRate;
        const g = data.growth || {};
        const gl = hasWebGL();
        const tilt = localStorage.getItem(TILT_KEY) !== 'off' && !reduceMotion;
        const rateTone = rate == null ? 'muted' : rate >= 95 ? 'ok' : rate >= 85 ? 'warn' : 'bad';
        const rateLabel = rate == null ? 'NO DATA' : rate >= 95 ? 'STABLE' : rate >= 85 ? 'WATCH' : 'LOW';
        const layers = (q.byFeature || []).filter((f) => f.total > 0).slice(0, 3);
        const canvas = (id, hud) =>
          gl ? `<canvas id="${id}"></canvas>` : `<div class="d3-nogl">${hud || '3D view needs WebGL'}</div>`;

        el.innerHTML = `
          ${data.stale ? '<p class="muted" style="margin-bottom:12px">Showing cached data — the database is catching up.</p>' : ''}
          <div class="d3-toolbar">
            <span class="muted">Drag any 3D view to turn it. Click shapes for details.</span>
            ${gl && !reduceMotion ? `<button type="button" class="d3-chip" id="d3-tilt">3D tilt: ${tilt ? 'ON' : 'OFF'}</button>` : ''}
          </div>
          <section class="d3-kpis ${tilt ? 'd3-tilt-on' : ''}">
            <article class="d3-card d3-tilt">
              <header><h3>Total Active Patients</h3><span class="d3-ico">👥</span></header>
              <div class="d3-kpi">
                <div>
                  <div class="d3-num">${fmt(stats.activeUsers)} ${g.newUsers7d ? badge(`+${fmt(g.newUsers7d)} this week`) : ''}</div>
                  <span class="d3-hud-text" id="d3-hud-patients">${gl ? 'Drag or click the figures' : ''}</span>
                </div>
                <div class="d3-mini">${canvas('d3-patients')}</div>
              </div>
              <p class="muted">${fmt(stats.users - stats.activeUsers)} inactive · ${fmt(stats.users)} registered</p>
            </article>
            <article class="d3-card d3-tilt">
              <header><h3>AI Success Rate</h3>${badge(rateLabel, rateTone)}</header>
              <div class="d3-kpi">
                <div style="flex:1;min-width:0">
                  <div class="d3-num">${rate == null ? '—' : `${rate}%`}</div>
                  <div class="d3-progress"><span style="width:${rate || 0}%"></span></div>
                  <span class="d3-hud-text" id="d3-hud-success">${gl ? 'Click to check' : ''}</span>
                </div>
                <div class="d3-mini">${canvas('d3-success')}</div>
              </div>
              <p class="muted">Share of ${fmt(q.total30d)} AI requests in 30 days that completed</p>
            </article>
            <article class="d3-card d3-tilt">
              <header><h3>Points in Circulation</h3>${badge(stats.totalPoints > 0 ? 'ACTIVE' : 'EMPTY', stats.totalPoints > 0 ? 'ok' : 'muted')}</header>
              <div class="d3-kpi">
                <div>
                  <div class="d3-num">${fmt(stats.totalPoints)}</div>
                  <span class="d3-hud-text" id="d3-hud-points">${gl ? 'Click to spin the tokens' : ''}</span>
                </div>
                <div class="d3-mini">${canvas('d3-points')}</div>
              </div>
              <p class="muted">${fmt(stats.pointsDebitedToday)} pts spent today · ${fmt(stats.usageToday)} AI requests</p>
            </article>
          </section>

          ${revenueShell()}

          ${spendShell()}

          ${apiShell()}

          <section class="d3-row">
            <article class="d3-card d3-wide">
              <header>
                <div><h3>AI Consultation Activity</h3><p class="muted">AI requests from the app${gl ? ' · drag to turn the bars' : ''}</p></div>
                <div class="d3-tabs" role="tablist" aria-label="Time range">
                  <button type="button" role="tab" aria-selected="true" data-mode="hours" class="on">Last 24 hours</button>
                  <button type="button" role="tab" aria-selected="false" data-mode="days">Last 14 days</button>
                </div>
              </header>
              <div class="d3-stage d3-stage-lg">
                ${gl ? '<canvas id="d3-activity"></canvas>' : `<div id="d3-flat-wrap">${flatBars(seriesFor(data, 'hours'))}</div>`}
                <div class="d3-hud d3-hud-tl"><span class="d3-dot"></span><span id="d3-activity-hud">${esc(peakText(seriesFor(data, 'hours'), 'hours'))}</span></div>
                ${gl ? '<button type="button" class="d3-chip d3-hud-tr" id="d3-activity-reset">Reset 3D</button>' : ''}
              </div>
              <div class="d3-axis" id="d3-axis">${axisHtml(seriesFor(data, 'hours'))}</div>
            </article>
            <article class="d3-card d3-narrow">
              <header><h3>Feature Topology</h3><span class="d3-chip d3-chip-violet">${gl ? 'Interactive 3D' : 'Features'}</span></header>
              <div class="d3-stage">
                ${canvas('d3-topology')}
                <div class="d3-hud d3-hud-bottom"><span id="d3-topo-name">${(data.topFeatures || []).length ? 'AI assistant' : 'No AI requests yet'}</span><span id="d3-topo-hint" class="d3-cyan">${gl ? 'Click a node' : ''}</span></div>
              </div>
              <div class="d3-status">
                <div><span class="d3-dot ${stats.usageToday ? 'd3-dot-green' : ''}"></span> AI requests today <strong>${fmt(stats.usageToday)}</strong></div>
                <div><span class="d3-dot d3-dot-blue"></span> Completed (30 days) <strong>${rate == null ? '—' : `${rate}%`}</strong></div>
              </div>
            </article>
          </section>

          <section class="d3-card">
            <header>
              <div>
                <h3>AI Success by Feature — 3D Model ${rate != null ? badge(`${rate}% ${rateLabel}`, rateTone) : ''}</h3>
                <p class="muted">Each ring is one of your busiest AI features; red nodes are the share of requests that did not complete (last 30 days).</p>
              </div>
              ${gl && layers.length ? `<div class="d3-ctrls"><button type="button" class="d3-chip" id="d3-zin">+ Zoom</button><button type="button" class="d3-chip" id="d3-zout">− Zoom</button><button type="button" class="d3-chip d3-cyan" id="d3-zreset">Reset 3D</button></div>` : ''}
            </header>
            ${
              layers.length
                ? `<div class="d3-model">
                    <div class="d3-stage d3-stage-xl">
                      ${canvas('d3-model')}
                      <div class="d3-hud d3-hud-tl"><span class="d3-dot"></span><span id="d3-model-hud">All features · ${rate}% completed</span></div>
                    </div>
                    <div class="d3-side">
                      <span class="d3-label">Busiest features</span>
                      ${layers
                        .map(
                          (l, i) => `<button type="button" class="d3-layer" data-layer="${i}"><span>${esc(l.name)}<small>${fmt(l.total)} requests</small></span><strong class="d3-tone-${i}">${l.successRate}%</strong></button>`
                        )
                        .join('')}
                      <p class="muted" style="font-size:0.78rem;margin-top:auto">Requests refused because a patient had no points are not counted as failures.</p>
                    </div>
                  </div>`
                : '<p class="muted" style="padding:24px 0">No AI requests in the last 30 days yet. This model fills in as patients use the app.</p>'
            }
          </section>

          <section class="d3-card">
            <header>
              <div><h3>System Critical Events</h3><p class="muted">Recent usage & point alerts</p></div>
              ${canAccess('analytics') ? '<button type="button" class="d3-chip" data-goto="analytics">View All Logs</button>' : ''}
            </header>
            <div class="event-list">${renderEvents(data.recentUsage || [], stats)}</div>
          </section>`;

        startRevenue(el);
        startAiSpend(el);
        startApiCards(el);
        el.querySelector('[data-goto="analytics"]')?.addEventListener('click', () => showPage('analytics'));
        el.querySelectorAll('[data-goto-users]').forEach((b) => b.addEventListener('click', () => showPage('users')));
        el.querySelectorAll('[data-goto-analytics]').forEach((b) => b.addEventListener('click', () => showPage('analytics')));

        // Card tilt
        el.querySelectorAll('.d3-tilt').forEach((card) => {
          card.addEventListener('mousemove', (e) => {
            if (!el.querySelector('.d3-kpis.d3-tilt-on')) return;
            const r = card.getBoundingClientRect();
            const x = (e.clientX - r.left) / r.width - 0.5;
            const y = (e.clientY - r.top) / r.height - 0.5;
            card.style.transform = `rotateX(${(-y * 10).toFixed(2)}deg) rotateY(${(x * 10).toFixed(2)}deg) translateZ(6px)`;
          });
          card.addEventListener('mouseleave', () => (card.style.transform = ''));
        });
        el.querySelector('#d3-tilt')?.addEventListener('click', (e) => {
          const on = !el.querySelector('.d3-kpis').classList.toggle('d3-tilt-on') ? false : true;
          localStorage.setItem(TILT_KEY, on ? 'on' : 'off');
          e.target.textContent = `3D tilt: ${on ? 'ON' : 'OFF'}`;
          if (!on) el.querySelectorAll('.d3-tilt').forEach((c) => (c.style.transform = ''));
        });

        // Tabs (work with or without WebGL)
        let activity = null;
        el.querySelectorAll('.d3-tabs button').forEach((b) => {
          b.onclick = () => {
            el.querySelectorAll('.d3-tabs button').forEach((x) => {
              x.classList.toggle('on', x === b);
              x.setAttribute('aria-selected', String(x === b));
            });
            if (activity) activity.setMode(b.dataset.mode);
            else {
              const ser = seriesFor(data, b.dataset.mode);
              el.querySelector('#d3-flat-wrap').innerHTML = flatBars(ser);
              el.querySelector('#d3-axis').innerHTML = axisHtml(ser);
              el.querySelector('#d3-activity-hud').textContent = peakText(ser, b.dataset.mode);
            }
          };
        });

        if (!gl) return;
        try {
          patientsScene(el.querySelector('#d3-patients'), data, el.querySelector('#d3-hud-patients'));
          successScene(el.querySelector('#d3-success'), rate, el.querySelector('#d3-hud-success'));
          pointsScene(el.querySelector('#d3-points'), data, el.querySelector('#d3-hud-points'));
          activity = activityScene(el.querySelector('#d3-activity'), data, el.querySelector('#d3-activity-hud'), el.querySelector('#d3-axis'));
          el.querySelector('#d3-activity-reset').onclick = () => activity.reset();
          topologyScene(el.querySelector('#d3-topology'), data, el.querySelector('#d3-topo-name'), el.querySelector('#d3-topo-hint'));
          if (layers.length) {
            modelScene(el.querySelector('#d3-model'), layers, el.querySelector('#d3-model-hud'), [...el.querySelectorAll('.d3-layer')], {
              zoomIn: el.querySelector('#d3-zin'),
              zoomOut: el.querySelector('#d3-zout'),
              reset: el.querySelector('#d3-zreset'),
            });
          }
        } catch (err) {
          console.warn('3D dashboard unavailable:', err);
          webglOk = false;
          disposeScenes();
          window.loadDashboard();
        }
      },
      window.loadDashboard
    );
  };
})();
