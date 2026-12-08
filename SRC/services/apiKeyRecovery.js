/**
 * Keeps the app's API key fresh.
 *
 * The key comes from /app-config.js when the page loads. On a phone that file can fail to
 * load (weak signal, the app was woken from the background, the server was redeployed with a
 * new key), and every request then fails with "Unauthorized". This wraps fetch so that:
 *  - a request to our API without a key first reloads /app-config.js, and
 *  - a 401 "UNAUTHORIZED" (wrong or old key) reloads it and retries the request once.
 */
import { getAppApiSecret, getApiUrl } from './appConfig';

const KEY_HEADER = 'X-MedAssistant-Key';
let refreshing = null;
let installed = false;

function pageOrigin() {
  try {
    return window.location.origin;
  } catch {
    return '';
  }
}

/** Reload /app-config.js and update window.__EHEALTH_CONFIG__. Resolves true when a key was found. */
export function refreshAppConfig(baseFetch) {
  if (typeof window === 'undefined') return Promise.resolve(false);
  const doFetch = baseFetch || window.__ehOriginalFetch || window.fetch;
  if (!refreshing) {
    refreshing = (async () => {
      for (let i = 0; i < 2; i += 1) {
        try {
          const res = await doFetch.call(window, `${pageOrigin()}/app-config.js?t=${Date.now()}`, {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          if (res.ok) {
            const txt = await res.text();
            const m = txt.match(/__EHEALTH_CONFIG__\s*=\s*(\{[\s\S]*\})\s*;?\s*$/);
            if (m) {
              const cfg = JSON.parse(m[1]);
              if (cfg && cfg.appApiSecret) {
                window.__EHEALTH_CONFIG__ = { ...(window.__EHEALTH_CONFIG__ || {}), ...cfg };
                return true;
              }
            }
          }
        } catch {
          /* try again */
        }
        await new Promise((r) => setTimeout(r, 800));
      }
      return false;
    })().finally(() => {
      setTimeout(() => {
        refreshing = null;
      }, 0);
    });
  }
  return refreshing;
}

function urlOf(input) {
  if (typeof input === 'string') return input;
  if (input && typeof input.url === 'string') return input.url;
  return String(input || '');
}

function isOurApi(url) {
  if (!/\/api\//.test(url)) return false;
  if (/\/api\/admin(\/|$)/.test(url)) return false;
  try {
    const u = new URL(url, pageOrigin());
    const apiBase = getApiUrl();
    const origins = [pageOrigin()];
    if (apiBase) origins.push(new URL(apiBase).origin);
    return origins.includes(u.origin);
  } catch {
    return false;
  }
}

function readKey(headers) {
  if (!headers) return undefined;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) return headers.get(KEY_HEADER) ?? undefined;
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === KEY_HEADER.toLowerCase()) return headers[k];
  }
  return undefined;
}

function withKey(headers, key) {
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    const h = new Headers(headers);
    h.set(KEY_HEADER, key);
    return h;
  }
  const h = {};
  for (const k of Object.keys(headers || {})) {
    if (k.toLowerCase() !== KEY_HEADER.toLowerCase()) h[k] = headers[k];
  }
  h[KEY_HEADER] = key;
  return h;
}

async function isBadKey(res) {
  if (res.status !== 401) return false;
  try {
    const data = await res.clone().json();
    return data?.error?.code === 'UNAUTHORIZED';
  } catch {
    return false;
  }
}

export function installApiKeyRecovery() {
  if (installed || typeof window === 'undefined' || typeof window.fetch !== 'function') return;
  installed = true;
  const original = window.fetch;
  window.__ehOriginalFetch = original;

  window.fetch = async function ehFetch(input, init) {
    const url = urlOf(input);
    // Only plain fetch(url, init) calls from the app; leave Request objects alone.
    if (typeof input !== 'string' || !isOurApi(url)) return original.call(window, input, init);

    let opts = init || {};
    const sentKey = readKey(opts.headers);
    if (!sentKey && !getAppApiSecret()) {
      await refreshAppConfig(original);
      if (getAppApiSecret()) opts = { ...opts, headers: withKey(opts.headers || {}, getAppApiSecret()) };
    }

    const res = await original.call(window, input, opts);
    if (!(await isBadKey(res))) return res;

    // Wrong or old key: fetch the current one and try once more.
    const before = readKey(opts.headers) || '';
    await refreshAppConfig(original);
    const fresh = getAppApiSecret();
    if (!fresh || fresh === before) return res;
    if (opts.signal?.aborted) return res;
    return original.call(window, input, { ...opts, headers: withKey(opts.headers || {}, fresh) });
  };

  // No key at start-up (app-config.js did not load): get it now.
  if (!getAppApiSecret()) refreshAppConfig(original);
}
