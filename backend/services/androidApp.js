/**
 * The Android app (android-app/, a Trusted Web Activity that opens this site full screen).
 *  - GET /download/android        → the APK file (fallback when the browser's one-tap install isn't available)
 *  - GET /android-app.json         → version, size and checksum, for the install screen and the in-app
 *                                    update prompt (ANDROID_APP_MIN_VERSION_CODE forces older apps to update)
 *  - GET /.well-known/assetlinks.json → proves this site trusts the app, so Chrome hides the address bar
 * android-app/scripts/build-apk.sh writes downloads/ehealth-ai.apk and downloads/android-app.json.
 * Extra signing-key fingerprints (e.g. Google Play App Signing) can be added with ANDROID_APP_SHA256
 * (comma separated).
 */
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'downloads');
const APK = path.join(DIR, 'ehealth-ai.apk');
const META = path.join(DIR, 'android-app.json');

function meta() {
  try {
    const m = JSON.parse(fs.readFileSync(META, 'utf8'));
    m.available = fs.existsSync(APK);
    return m;
  } catch {
    return { available: false };
  }
}

function fingerprints(m = meta()) {
  const extra = String(process.env.ANDROID_APP_SHA256 || '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(s));
  return [...new Set([...(m.sha256CertFingerprints || []), ...extra])];
}

function mount(app) {
  app.get('/.well-known/assetlinks.json', (req, res) => {
    const m = meta();
    const prints = fingerprints(m);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    if (!m.packageName || !prints.length) return res.json([]);
    res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: { namespace: 'android_app', package_name: m.packageName, sha256_cert_fingerprints: prints },
      },
    ]);
  });

  app.get('/android-app.json', (req, res) => {
    const m = meta();
    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      available: m.available,
      packageName: m.packageName || null,
      versionName: m.versionName || null,
      versionCode: m.versionCode || null,
      // Installed apps older than this must update before continuing (ANDROID_APP_MIN_VERSION_CODE).
      minVersionCode: Math.min(parseInt(process.env.ANDROID_APP_MIN_VERSION_CODE, 10) || 0, m.versionCode || 0) || null,
      size: m.size || null,
      sha256: m.apkSha256 || null,
      builtAt: m.builtAt || null,
      url: m.available ? '/download/android' : null,
    });
  });

  app.get(['/download/android', '/download/ehealth-ai.apk'], (req, res) => {
    if (!fs.existsSync(APK)) return res.status(404).send('The Android app is not available yet.');
    const m = meta();
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', `attachment; filename="eHealth-AI${m.versionName ? `-${m.versionName}` : ''}.apk"`);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    fs.createReadStream(APK).pipe(res);
  });
}

module.exports = { mount, meta, fingerprints };
