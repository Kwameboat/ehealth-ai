/* One filter bar for every list in the admin dashboard.
 *
 *   AdminFilters.server({ slot, foot, key, fields, path, pageSize, paint, count })
 *     The server does the filtering. `paint(data)` draws the rows, `count(data)` returns
 *     [shown, total]. Resolves after the first load, to a function that loads again.
 *   AdminFilters.local({ slot, foot, key, fields, items, paint, noun })
 *     The page already has every item. Each field tests an item with `match(item, value)`.
 *
 * Fields: { key, type: 'search' | 'select' | 'dates' | 'number', label, options, default }
 * Choices are remembered per list until the page is reloaded. Only the rows are redrawn while
 * filtering, so typing is never interrupted.
 */
(function () {
  const store = {}; // list key -> chosen values
  const esc = (s) => escapeHtml(s == null ? '' : String(s));

  // Days are UTC, which is Ghana time, the same as the server.
  function day(offset = 0) {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + offset)).toISOString().slice(0, 10);
  }
  function monthDay(monthOffset, dayOfMonth) {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + monthOffset, dayOfMonth)).toISOString().slice(0, 10);
  }
  const PERIODS = {
    today: ['Today', () => [day(), day()]],
    yesterday: ['Yesterday', () => [day(-1), day(-1)]],
    tomorrow: ['Tomorrow', () => [day(1), day(1)]],
    week: ['Last 7 days', () => [day(-6), day()]],
    next7: ['Next 7 days', () => [day(), day(6)]],
    last30: ['Last 30 days', () => [day(-29), day()]],
    month: ['This month', () => [monthDay(0, 1), monthDay(1, 0)]],
    lastMonth: ['Last month', () => [monthDay(-1, 1), monthDay(0, 0)]],
  };
  const PAST = ['today', 'yesterday', 'week', 'last30', 'month', 'lastMonth'];
  const UPCOMING = ['today', 'tomorrow', 'next7', 'yesterday', 'month', 'lastMonth'];

  function chosen(key) {
    return (store[key] = store[key] || {});
  }

  /** What the filters mean now, e.g. { q, status, from, to }. Empty ones are left out. */
  function values(key, fields) {
    const v = chosen(key);
    const out = {};
    fields.forEach((f) => {
      if (f.type === 'dates') {
        const [from, to] = PERIODS[v.period] ? PERIODS[v.period][1]() : v.period === 'custom' ? [v.from, v.to] : [];
        if (from) out.from = from;
        if (to) out.to = to;
        return;
      }
      const val = v[f.key] === undefined ? f.default : v[f.key];
      if (val !== undefined && val !== '') out[f.key] = val;
    });
    return out;
  }

  function isChanged(key, fields) {
    const v = chosen(key);
    return fields.some((f) =>
      f.type === 'dates' ? Boolean(v.period) && (v.period !== 'custom' || v.from || v.to) : v[f.key] !== undefined && v[f.key] !== (f.default || '')
    );
  }

  function optionHtml(options, current) {
    return options.map(([value, label]) => `<option value="${esc(value)}" ${String(value) === String(current) ? 'selected' : ''}>${esc(label)}</option>`).join('');
  }

  function fieldHtml(f, v) {
    const cur = v[f.key] === undefined ? f.default || '' : v[f.key];
    if (f.type === 'search') {
      return `<input type="search" data-f="${f.key}" placeholder="${esc(f.label)}" aria-label="${esc(f.label)}" value="${esc(cur)}">`;
    }
    if (f.type === 'number') {
      return `<input type="number" class="flt-num" min="0" step="any" inputmode="decimal" data-f="${f.key}" placeholder="${esc(f.label)}" aria-label="${esc(f.label)}" value="${esc(cur)}">`;
    }
    if (f.type === 'dates') {
      const list = (f.upcoming ? UPCOMING : PAST).map((p) => [p, PERIODS[p][0]]);
      return `<select data-f="period" aria-label="${esc(f.label)}">${optionHtml([['', f.label], ...list, ['custom', 'Choose dates…']], v.period || '')}</select>
        <span class="flt-custom ${v.period === 'custom' ? '' : 'hidden'}">
          <label class="act-date">From <input type="date" data-f="from" value="${esc(v.from || '')}"></label>
          <label class="act-date">To <input type="date" data-f="to" value="${esc(v.to || '')}"></label>
        </span>`;
    }
    return `<select data-f="${f.key}" aria-label="${esc(f.label)}">${optionHtml(f.options || [], cur)}</select>`;
  }

  function mount(slot, key, fields, onChange) {
    const v = chosen(key);
    slot.classList.add('act-filters');
    const clearShown = () => slot.querySelector('.flt-clear')?.classList.toggle('hidden', !isChanged(key, fields));
    const draw = () => {
      slot.innerHTML = `${fields.map((f) => fieldHtml(f, v)).join('')}<button type="button" class="btn btn-ghost btn-sm flt-clear">Clear filters</button>`;
      slot.querySelector('.flt-clear').onclick = () => {
        Object.keys(v).forEach((k) => delete v[k]);
        draw();
        onChange();
      };
      clearShown();
    };
    draw();
    let timer;
    const changed = (wait) => {
      clearShown();
      clearTimeout(timer);
      timer = setTimeout(onChange, wait);
    };
    slot.oninput = (e) => {
      const k = e.target.dataset.f;
      if (!k || e.target.tagName === 'SELECT' || e.target.type === 'date') return;
      v[k] = e.target.value.trim();
      changed(350);
    };
    slot.onchange = (e) => {
      const k = e.target.dataset.f;
      if (!k || (e.target.tagName !== 'SELECT' && e.target.type !== 'date')) return;
      v[k] = e.target.value;
      if (k === 'period') {
        const custom = e.target.value === 'custom';
        slot.querySelector('.flt-custom').classList.toggle('hidden', !custom);
        // Nothing to look for until a date is picked.
        if (custom && !v.from && !v.to) return clearShown();
      }
      changed(0);
    };
  }

  /** Fill a drop-down with choices that came with the data. */
  function setOptions(slot, fieldKey, options) {
    const select = slot.querySelector(`select[data-f="${fieldKey}"]`);
    if (!select || document.activeElement === select) return;
    const cur = select.value;
    const html = optionHtml(options, cur);
    if (cur && !options.some(([value]) => String(value) === cur)) return;
    if (select.dataset.opts !== html) {
      select.dataset.opts = html;
      select.innerHTML = html;
    }
  }

  function query(key, fields, extra = {}) {
    const p = new URLSearchParams();
    Object.entries({ ...values(key, fields), ...extra }).forEach(([k, val]) => {
      if (val !== undefined && val !== '') p.set(k, val);
    });
    const s = p.toString();
    return s ? `?${s}` : '';
  }

  async function server({ slot, foot, key, fields, path, pageSize = 100, paint, count, apiOptions }) {
    let limit = pageSize;
    let latest = 0;
    let first = true;
    const load = async (quiet) => {
      const mine = (latest += 1);
      foot.classList.add('flt-foot');
      if (!quiet) foot.textContent = first ? 'Loading…' : 'Searching…';
      let data;
      try {
        data = await api(`${path}${query(key, fields, { limit })}`, {}, 0, apiOptions);
      } catch (err) {
        if (first) throw err;
        if (mine === latest && foot.isConnected) foot.textContent = `Could not load: ${err.message || err}`;
        return;
      }
      // A slower, older answer must not replace a newer one, or draw on a page that has gone.
      if (mine !== latest || !foot.isConnected) return;
      first = false;
      paint(data);
      const [shown, total] = count(data);
      foot.innerHTML = `<span>Showing ${shown.toLocaleString()} of ${total.toLocaleString()}</span>`;
      if (shown < total && limit < 1000) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'btn btn-ghost btn-sm';
        more.textContent = 'Show more';
        more.onclick = () => {
          limit = Math.min(limit * 2, 1000);
          load();
        };
        foot.append(more);
      } else if (shown < total) {
        foot.append(' · narrow the filters to see the rest');
      }
    };
    mount(slot, key, fields, () => {
      limit = pageSize;
      load();
    });
    await load();
    return () => load(true);
  }

  function local({ slot, foot, key, fields, items, paint }) {
    const draw = () => {
      const v = values(key, fields);
      const shown = items.filter((item) =>
        fields.every((f) => {
          if (f.type === 'dates') {
            const at = String(f.at(item) || '').slice(0, 10);
            return (!v.from || at >= v.from) && (!v.to || (at && at <= v.to));
          }
          if (v[f.key] === undefined) return true;
          if (f.type === 'search') {
            const needle = v[f.key].toLowerCase();
            return f.in(item).some((t) => String(t || '').toLowerCase().includes(needle));
          }
          return f.match(item, v[f.key]);
        })
      );
      paint(shown);
      foot.classList.add('flt-foot');
      foot.textContent = items.length ? `Showing ${shown.length} of ${items.length}` : '';
    };
    mount(slot, key, fields, draw);
    draw();
  }

  /** The different values of something in a list, as drop-down choices. */
  function choices(items, get, allLabel, label = (v) => v) {
    const seen = [...new Set(items.map(get).filter(Boolean))].sort((a, b) => String(a).localeCompare(String(b)));
    return [['', allLabel], ...seen.map((v) => [v, label(v)])];
  }

  /** "home_visit" -> "Home visit" */
  function words(v) {
    const s = String(v || '').replace(/_/g, ' ');
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  /** Choose filters from elsewhere, e.g. the search box at the top. */
  function preset(key, chosenValues) {
    store[key] = { ...chosenValues };
  }

  window.AdminFilters = { server, local, setOptions, query, preset, choices, words };
})();
