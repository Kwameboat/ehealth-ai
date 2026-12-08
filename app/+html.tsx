import { ScrollViewStyleReset } from 'expo-router/html';
import type { PropsWithChildren } from 'react';
import {
  getCanonicalUrl,
  getOgImageUrl,
  getStructuredData,
  GOOGLE_SITE_VERIFICATION,
  SEO,
  SITE_URL,
} from '../SRC/constants/seo';

/** Matches @expo/vector-icons font family names — served from /fonts/ (see scripts/copy-icon-fonts.mjs) */
const iconFontFaces = `
@font-face {
  font-family: 'material-community';
  src: url('/fonts/MaterialCommunityIcons.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
  font-display: block;
}
@font-face {
  font-family: 'ionicons';
  src: url('/fonts/Ionicons.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
  font-display: block;
}
@font-face {
  font-family: 'feather';
  src: url('/fonts/Feather.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
  font-display: block;
}
@font-face {
  font-family: 'material';
  src: url('/fonts/MaterialIcons.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
  font-display: block;
}
@font-face {
  font-family: 'FontAwesome5Free-Solid';
  src: url('/fonts/FontAwesome5_Solid.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
  font-display: block;
}
@font-face {
  font-family: 'FontAwesome5Free-Regular';
  src: url('/fonts/FontAwesome5_Regular.ttf') format('truetype');
  font-weight: normal;
  font-style: normal;
  font-display: block;
}
`;

const bootLoaderCss = `
#eh-boot{position:fixed;inset:0;z-index:2147483000;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#F8FAFC;transition:opacity .35s ease}
#eh-boot.eh-done{opacity:0;pointer-events:none}
#eh-boot .eh-ring{position:relative;width:96px;height:96px;display:flex;align-items:center;justify-content:center}
#eh-boot .eh-ring:before,#eh-boot .eh-ring:after{content:'';position:absolute;inset:0;border-radius:50%;border:4px solid rgba(0,82,212,.10)}
#eh-boot .eh-ring:after{border-color:transparent;border-top-color:#14B8A6;border-right-color:#0052D4;animation:eh-spin 1.1s linear infinite}
#eh-boot .eh-wave,#eh-boot .eh-glow{position:absolute;left:50%;top:50%;width:64px;height:64px;margin:-32px 0 0 -32px;border-radius:50%}
#eh-boot .eh-wave{border:2.5px solid #14B8A6;opacity:0;animation:eh-wave 1.1s cubic-bezier(.2,.7,.3,1) infinite}
#eh-boot .eh-wave.eh-w2{border-color:#0052D4;animation-delay:.24s}
#eh-boot .eh-glow{width:58px;height:58px;margin:-29px 0 0 -29px;background:rgba(20,184,166,.2);animation:eh-glow 1.1s ease-in-out infinite}
#eh-boot img{position:relative;width:64px;height:64px;object-fit:contain;animation:eh-beat 1.1s ease-in-out infinite}
#eh-boot .eh-txt{margin-top:18px;font:600 14px/1 system-ui,-apple-system,'Segoe UI',sans-serif;color:#64748B;letter-spacing:.2px}
#eh-boot .eh-txt i{font-style:normal;animation:eh-dot 1.5s infinite}
#eh-boot .eh-txt i:nth-child(2){animation-delay:.25s}#eh-boot .eh-txt i:nth-child(3){animation-delay:.5s}
@keyframes eh-spin{to{transform:rotate(360deg)}}
@keyframes eh-beat{0%{transform:scale(1)}12%{transform:scale(1.18)}22%{transform:scale(1.05)}33%{transform:scale(1.15)}62%,100%{transform:scale(1)}}
@keyframes eh-glow{0%,62%,100%{transform:scale(1);opacity:.35}12%,33%{transform:scale(1.25);opacity:.9}}
@keyframes eh-wave{0%{transform:scale(.7);opacity:0}10%{opacity:.6}90%,100%{transform:scale(1.45);opacity:0}}
@keyframes eh-dot{0%,20%{opacity:.15}50%,100%{opacity:1}}
@media (prefers-color-scheme: dark){#eh-boot{background:#0B1220}#eh-boot .eh-txt{color:#94A3B8}}
@media (prefers-reduced-motion: reduce){#eh-boot *{animation-duration:3s!important}}
`;

const bootLoaderJs = `
/* Logo loader until the app has drawn its first screen. */
(function () {
  var start = Date.now();
  function done() {
    var el = document.getElementById('eh-boot');
    if (!el) return;
    el.className = 'eh-done';
    setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 400);
  }
  function check() {
    var root = document.getElementById('root');
    var drawn = root && root.firstElementChild && root.offsetHeight > 0 && root.innerText && root.innerText.trim().length > 0;
    if (drawn && Date.now() - start > 250) return done();
    if (Date.now() - start > 20000) return done(); /* never leave it up if something failed */
    setTimeout(check, 120);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', check); else check();
})();
`;

const swRegister = `
/* Keep the browser's install offer (Android/desktop Chrome, Edge, Samsung Internet) even if it
   arrives before the app has loaded; the install screen picks it up from here. */
window.addEventListener('beforeinstallprompt', function (e) {
  e.preventDefault();
  window.__ehInstallPrompt = e;
  try { window.dispatchEvent(new Event('eh-install-ready')); } catch (err) {}
});
window.addEventListener('appinstalled', function () {
  window.__ehInstallPrompt = null;
  try { localStorage.setItem('@pwa_user_installed', 'true'); } catch (err) {}
});
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(function (err) {
      console.warn('SW registration failed:', err);
    });
  });
}

/* Auto-update: open or installed copies of the app check for a new deploy and reload. */
(function () {
  if (!window.fetch || !document.querySelectorAll) return;
  // Runs in <head>: the bundle <script> tags are read when checking, once the page has loaded.
  function loadedScripts() {
    return Array.prototype.map.call(document.querySelectorAll('script[src*="/_expo/"]'), function (s) {
      return s.getAttribute('src');
    });
  }
  var KEY = '@app_update_reload';
  var pending = null, checking = false, lastCheck = 0, banner = null;

  function busy() {
    var a = document.activeElement;
    return !!(a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && a.value && String(a.value).trim());
  }
  function reload() {
    try { sessionStorage.setItem(KEY, JSON.stringify({ v: pending, t: Date.now() })); } catch (e) {}
    window.location.reload();
  }
  function showBanner(auto) {
    if (!document.body) return;
    if (!banner) {
      banner = document.createElement('div');
      banner.setAttribute('role', 'status');
      banner.style.cssText = 'position:fixed;left:50%;top:calc(12px + env(safe-area-inset-top,0px));transform:translateX(-50%);z-index:99999;' +
        'background:#0B1220;color:#fff;border-radius:999px;padding:10px 12px 10px 18px;display:flex;align-items:center;gap:12px;' +
        'font:600 14px/1.2 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.25);max-width:92vw;white-space:nowrap';
      document.body.appendChild(banner);
    }
    banner.innerHTML = auto
      ? '<span>Updating eHealth AI…</span>'
      : '<span>A new version is ready</span><button type="button" style="background:#0052D4;color:#fff;border:0;border-radius:999px;padding:8px 14px;font:inherit;cursor:pointer">Update</button>';
    var btn = banner.querySelector('button');
    if (btn) btn.onclick = reload;
  }
  function apply() {
    var last = null;
    try { last = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) {}
    // Already reloaded for this version but still old (a cache in between): let the person choose.
    if (last && last.v === pending && Date.now() - last.t < 5 * 60 * 1000) { showBanner(false); return; }
    if (document.visibilityState === 'hidden') { reload(); return; }
    if (busy()) { showBanner(false); return; }
    showBanner(true);
    setTimeout(reload, 1200);
  }
  function check(force) {
    var now = Date.now();
    if (checking || (!force && now - lastCheck < 30000)) return;
    lastCheck = now;
    checking = true;
    fetch('/app-version.json', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        var mine = loadedScripts();
        if (!mine.length || !d || !d.scripts || !d.scripts.length) return;
        var changed = d.scripts.some(function (s) { return mine.indexOf(s) < 0; });
        if (changed) { pending = d.version || d.scripts.join('|'); apply(); }
      })
      .catch(function () {})
      .then(function () { checking = false; });
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then(function (r) { if (r) r.update().catch(function () {}); }).catch(function () {});
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      if (pending) reload();
    } else {
      check(false);
    }
  });
  window.addEventListener('focus', function () { check(false); });
  window.addEventListener('online', function () { check(true); });
  window.addEventListener('pageshow', function (e) { if (e.persisted) check(true); });
  setTimeout(function () { check(true); }, 8000);
  setInterval(function () { if (document.visibilityState !== 'hidden') check(true); }, 5 * 60 * 1000);
})();
`;

const bingVerification = process.env.EXPO_PUBLIC_BING_SITE_VERIFICATION;

export default function Root({ children }: PropsWithChildren) {
  const canonical = getCanonicalUrl('/');
  const ogImage = getOgImageUrl();
  const structuredData = getStructuredData();

  return (
    <html lang="en-GH">
      <head>
        <meta charSet="utf-8" />
        <meta httpEquiv="X-UA-Compatible" content="IE=edge" />
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover"
        />
        <title>{SEO.title}</title>
        <meta name="description" content={SEO.description} />
        <meta name="keywords" content={SEO.keywords} />
        <meta name="author" content={SEO.author} />
        <meta name="robots" content={SEO.robots} />
        <meta name="googlebot" content={SEO.robots} />
        <link rel="canonical" href={canonical} />
        <meta name="theme-color" content="#0052D4" />
        <meta name="application-name" content={SEO.siteName} />
        <meta name="geo.region" content={SEO.region} />
        <meta name="language" content="English" />

        {/* Open Graph */}
        <meta property="og:type" content="website" />
        <meta property="og:site_name" content={SEO.siteName} />
        <meta property="og:url" content={canonical} />
        <meta property="og:title" content={SEO.title} />
        <meta property="og:description" content={SEO.description} />
        <meta property="og:image" content={ogImage} />
        <meta property="og:image:width" content="512" />
        <meta property="og:image:height" content="512" />
        <meta property="og:locale" content={SEO.locale} />

        {/* Twitter */}
        <meta name="twitter:card" content={SEO.twitterCard} />
        <meta name="twitter:title" content={SEO.title} />
        <meta name="twitter:description" content={SEO.description} />
        <meta name="twitter:image" content={ogImage} />

        {/* Search Console verification (set at build time) */}
        {GOOGLE_SITE_VERIFICATION ? (
          <meta name="google-site-verification" content={GOOGLE_SITE_VERIFICATION} />
        ) : null}
        {bingVerification ? (
          <meta name="msvalidate.01" content={bingVerification} />
        ) : null}

        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
        <meta name="apple-mobile-web-app-title" content={SEO.shortTitle} />
        <meta name="mobile-web-app-capable" content="yes" />
        {/* upgrade-insecure-requests is sent as an HTTP header (HTTPS only) by backend/server.js */}

        {/* Runtime config (API secret + URL) served by backend/server.js */}
        <script src="/app-config.js" />
        <link rel="manifest" href="/manifest.json" />
        <link rel="icon" type="image/png" href="/favicon.png?v=2" />
        <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />
        <link rel="stylesheet" href="/icon-fonts.css" />
        <link rel="preload" href="/fonts/MaterialCommunityIcons.ttf" as="font" type="font/ttf" crossOrigin="anonymous" />
        <link rel="preload" href="/fonts/Ionicons.ttf" as="font" type="font/ttf" crossOrigin="anonymous" />

        {structuredData.map((graph, i) => (
          <script
            // eslint-disable-next-line react/no-danger
            key={`ld-${i}`}
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: JSON.stringify(graph) }}
          />
        ))}

        <style dangerouslySetInnerHTML={{ __html: iconFontFaces }} />
        <style dangerouslySetInnerHTML={{ __html: bootLoaderCss }} />
        <ScrollViewStyleReset />
        <script dangerouslySetInnerHTML={{ __html: swRegister }} />
      </head>
      <body style={{ backgroundColor: '#0B1220' }}>
        <noscript>
          <div
            style={{
              maxWidth: 720,
              margin: '0 auto',
              padding: 24,
              fontFamily: 'system-ui, sans-serif',
              color: '#f1f5f9',
              backgroundColor: '#0B1220',
            }}
          >
            <h1>{SEO.siteName} — AI Health Assistance</h1>
            <p>{SEO.description}</p>
            <h2>Features</h2>
            <ul>
              <li>AI health chat with Agyenim</li>
              <li>Predefined symptom checks (fever, chest pain, allergies, and more)</li>
              <li>Lab results photo and PDF analysis</li>
              <li>Medicine recognition and emergency guidance</li>
            </ul>
            <p>
              <strong>Medical disclaimer:</strong> eHealth AI does not replace a licensed doctor. For emergencies,
              call your local emergency number.
            </p>
            <p>
              <a href={SITE_URL} style={{ color: '#00C9A7' }}>
                Open eHealth AI
              </a>{' '}
              (JavaScript required for the full app).
            </p>
          </div>
        </noscript>
        <div id="eh-boot" aria-label="Loading eHealth AI" role="progressbar">
          <div className="eh-ring">
            <span className="eh-glow" />
            <span className="eh-wave" />
            <span className="eh-wave eh-w2" />
            <img src="/ehealth-mark.png" alt="" />
          </div>
          <div className="eh-txt">
            eHealth AI<i>.</i>
            <i>.</i>
            <i>.</i>
          </div>
        </div>
        <script dangerouslySetInnerHTML={{ __html: bootLoaderJs }} />
        {children}
      </body>
    </html>
  );
}
