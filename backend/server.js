const path = require('path');
const Module = require('module');

// cPanel sets NODE_PATH to nodevenv/lib/node_modules (prebuilt for newer glibc → GLIBC_2.29 errors)
delete process.env.NODE_PATH;

// cPanel may install node_modules in ehealth-ai/ instead of ehealth-ai/backend/
for (const dir of [path.join(__dirname, 'node_modules'), path.join(__dirname, '..', 'node_modules')]) {
  if (!Module.globalPaths.includes(dir)) Module.globalPaths.unshift(dir);
}

require('dotenv').config({ path: path.join(__dirname, '.env') });
const { db } = require('./db');

const cors = require('cors');
const express = require('express');
require('./middleware/asyncErrors');
const fs = require('fs');

const {
  ensureDbReadyWithRecovery,
  startupDatabase,
  recoverDatabase,
  getDbStatus,
  clearDbArtifacts,
  startDbMaintenance,
} = require('./db/ensureDb');
const { gateDatabase } = require('./middleware/dbGate');

// Clear stale lock files before any worker tries to open the DB (Passenger multi-worker fix)
clearDbArtifacts({ aggressive: true });

/** Shared startup — middleware waits on this so early requests never hit a cold DB. */
const dbStartupPromise = startupDatabase(30_000).catch((err) => {
  console.error('[db] startupDatabase failed (middleware will keep retrying):', err.message);
  return { ok: false, error: err.message };
});

function waitForStartup(maxMs = 15_000) {
  return Promise.race([
    dbStartupPromise,
    new Promise((resolve) => setTimeout(() => resolve({ ok: false, timedOut: true }), maxMs)),
  ]);
}

const { requireAppAuth } = require('./middleware/appSecret');

const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/user');
const aiRoutes = require('./routes/ai');
const adminRoutes = require('./routes/admin');
const paymentRoutes = require('./routes/payments');
const healthRoutes = require('./routes/health');
const consultationRoutes = require('./routes/consultations');
const emergencyRoutes = require('./routes/emergency');
const { paystackWebhookHandler } = require('./routes/payments');
const { adminRouter: whatsappAdminRouter, webhookRouter: whatsappWebhookRouter } = require('./routes/whatsapp-bridge');
const { requireAdminAuth } = require('./middleware/adminAuth');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
// Smaller responses on mobile data (gzip), and standard protective headers.
app.use(require('compression')());
app.use(require('./middleware/securityHeaders'));
const isProd = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT) || 3001;
const HOST = process.env.HOST || (isProd ? '0.0.0.0' : '127.0.0.1');

const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:8081,http://127.0.0.1:8081')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

function isSameOrigin(req, origin) {
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const hosts = [req.get('x-forwarded-host'), req.get('host')]
      .filter(Boolean)
      .map((h) => h.split(',')[0].trim().toLowerCase());
    return hosts.includes(originHost);
  } catch {
    return false;
  }
}

app.use((req, res, next) =>
  cors({
    origin(origin, callback) {
      // PWA served by this same server (e.g. Coolify domain) — always allowed.
      if (origin && isSameOrigin(req, origin)) {
        callback(null, true);
        return;
      }
      if (!origin) {
        callback(null, true);
        return;
      }
      if (allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }
      if (!isProd && (origin.includes('localhost') || origin.includes('127.0.0.1'))) {
        callback(null, true);
        return;
      }
      if (isProd) {
        try {
          if (/(^|\.)ehealthaigh\.com$/i.test(new URL(origin).hostname)) {
            callback(null, true);
            return;
          }
        } catch {
          /* ignore bad origin */
        }
      }
      callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-MedAssistant-Key', 'x-medassistant-key'],
  })(req, res, next)
);

// Upgrade mixed content only when the page itself is on HTTPS. As a <meta> tag it
// broke plain-HTTP URLs (e.g. Coolify's sslip.io preview): every asset went to https.
app.use((req, res, next) => {
  const proto = (req.get('x-forwarded-proto') || '').split(',')[0].trim();
  if (proto === 'https' || req.secure) {
    res.setHeader('Content-Security-Policy', 'upgrade-insecure-requests');
  }
  next();
});

/** PWA reads APP_API_SECRET at runtime (no rebuild when cPanel secret changes). */
app.get('/app-config.js', (req, res) => {
  const secret = require('./services/runtimeSecrets').getAppApiSecret();
  const host = req.get('host') || '';
  const forwardedProto = (req.get('x-forwarded-proto') || '').split(',')[0].trim();
  const proto =
    forwardedProto === 'https' || req.secure
      ? 'https'
      : isProd
        ? 'https'
        : forwardedProto || 'http';
  // This file is only served when this server also serves the web app, so the
  // address the visitor opened is always right (and keeps working if the
  // PUBLIC_APP_URL domain changes or expires).
  const apiUrl = host ? `${proto}://${host}` : process.env.PUBLIC_APP_URL?.replace(/\/$/, '') || '';
  let canonicalApiUrl = apiUrl.replace(/\/$/, '');
  if (isProd && canonicalApiUrl) {
    try {
      const u = new URL(canonicalApiUrl);
      if (/^ehealthaigh\.com$/i.test(u.hostname)) {
        u.hostname = 'www.ehealthaigh.com';
        u.protocol = 'https:';
        canonicalApiUrl = u.origin;
      }
    } catch {
      /* ignore */
    }
  }
  res.type('application/javascript');
  res.setHeader('Cache-Control', 'no-store');
  res.send(
    `window.__EHEALTH_CONFIG__=${JSON.stringify({
      appApiSecret: secret,
      apiUrl: canonicalApiUrl,
    })};`
  );
});

app.get('/api/health', async (req, res) => {
  const forceRecover = req.query.recover === '1' || req.query.recover === 'true';
  const timeoutMs = forceRecover ? 25_000 : 18_000;

  try {
    if (forceRecover) {
      await recoverDatabase('health-check');
    }

    await waitForStartup(timeoutMs);

    const result = await Promise.race([
      ensureDbReadyWithRecovery(forceRecover ? 4 : 3),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Database init timeout')), timeoutMs)
      ),
    ]);
    if (!result.ok) throw new Error(result.error || 'Database not ready');
    await probeOk();
    const diag = getDbStatus();
    return res.json({
      status: 'ok',
      service: 'eHealth AI API',
      db: true,
      recovered: !!result.recovered || forceRecover,
      dbPath: diag.dbPath,
      time: new Date().toISOString(),
    });
  } catch (err) {
    const diag = getDbStatus();
    res.status(503).json({
      status: 'error',
      service: 'eHealth AI API',
      db: false,
      error: err.message,
      wasm: diag.wasmPath,
      dbPath: diag.dbPath,
      dbExists: diag.dbExists,
      dbWritable: diag.dbWritable,
      hint: 'Run: bash ~/ehealth-ai/cpanel/fix-db-permanent.sh then RESTART Node.js',
      recoverUrl: '/api/health?recover=1',
      time: new Date().toISOString(),
    });
  }
});

async function probeOk() {
  await db.get('SELECT 1 AS ok');
}
app.post(
  '/api/payments/webhook',
  express.raw({ type: 'application/json' }),
  paystackWebhookHandler
);

app.use(express.json({ limit: '20mb' }));

// Request limits (see middleware/rateLimit.js). After the body parser: some limits key on the email.
{
  const { rules, AI_PATHS } = require('./middleware/rateLimit');
  app.use('/api', rules.api);
  app.post('/api/auth/login', rules.loginIp, rules.loginAccount);
  app.post('/api/auth/register', rules.register);
  app.post('/api/auth/password/forgot', rules.resetRequestIp, rules.resetRequestAccount);
  app.post(
    ['/api/auth/password/verify', '/api/auth/password/reset', '/api/auth/password/device-check', '/api/auth/password/device-reset'],
    rules.resetVerify
  );
  app.post('/admin/api/login', rules.adminLogin);
  app.use((req, res, next) => (req.method !== 'GET' && AI_PATHS.test(req.path) ? rules.aiIp(req, res, () => rules.aiUser(req, res, next)) : next()));
}

app.use(async (req, res, next) => {
  if (
    !req.path.startsWith('/api') &&
    !req.path.startsWith('/admin/api') &&
    req.path !== '/whatsapp-webhook'
  ) {
    return next();
  }
  if (req.path === '/api/health') return next();
  // Admin console has its own DB middleware (longer recovery window).
  if (req.path.startsWith('/admin/api')) return next();
  // Chat/auth/health routes handle DB in their routers — avoid double-gating + proxy timeouts.
  if (
    req.path === '/api/chat' ||
    req.path === '/api/auth/login' ||
    req.path === '/api/auth/register' ||
    req.path === '/api/me' ||
    req.path.startsWith('/api/health/')
  ) {
    return next();
  }
  const gate = await gateDatabase(12_000);
  if (!gate.ok) {
    const diag = gate.status || getDbStatus();
    return res.status(503).json({
      error: {
        message: 'Database not ready',
        detail: gate.error,
        wasm: diag.wasmPath,
        dbPath: diag.dbPath,
        hint: 'Retry in a few seconds — auto-recovery is running',
        recoverUrl: '/api/health?recover=1',
      },
    });
  }
  next();
});

app.use('/whatsapp-webhook', whatsappWebhookRouter);

app.use('/admin', express.static(path.join(__dirname, 'public', 'admin'), {
  setHeaders(res, filePath) {
    if (/\.(js|css|html)$/.test(filePath)) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    }
  },
}));
app.use('/payment', express.static(path.join(__dirname, 'public', 'payment')));
// In-app video consultation room (WebRTC). Camera and microphone are allowed on this page only.
app.use('/call', express.static(path.join(__dirname, 'public', 'call'), {
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), autoplay=(self)');
    res.setHeader('Referrer-Policy', 'no-referrer');
  },
}));
app.use('/assets', express.static(path.join(__dirname, '..', 'assets')));

/**
 * Caching for the web app: the page, service worker and manifest are always
 * re-checked so a new deploy is picked up; hashed bundles never change, so
 * they are cached for a year.
 */
function setWebCacheHeaders(res, filePath) {
  const f = filePath.replace(/\\/g, '/');
  if (f.includes('/_expo/static/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (/\.html$|\/sw\.js$|\/manifest\.json$/.test(f)) {
    res.setHeader('Cache-Control', 'no-cache');
  }
}

const publicDir = path.join(__dirname, '..', 'public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir, { setHeaders: setWebCacheHeaders }));
}

const webDistPath = process.env.WEB_DIST_PATH
  ? path.resolve(process.env.WEB_DIST_PATH)
  : isProd
    ? path.join(__dirname, '..', 'dist')
    : null;

/**
 * Which build is live: the app bundle(s) the current index.html loads. Open
 * and installed copies of the app poll this and reload when it changes.
 */
let appVersionCache = { mtime: 0, body: null };
function readAppVersion() {
  const indexFile = webDistPath && path.join(webDistPath, 'index.html');
  if (!indexFile || !fs.existsSync(indexFile)) return { version: null, scripts: [] };
  const mtime = fs.statSync(indexFile).mtimeMs;
  if (appVersionCache.body && appVersionCache.mtime === mtime) return appVersionCache.body;
  const html = fs.readFileSync(indexFile, 'utf8');
  const scripts = [...html.matchAll(/<script[^>]*\ssrc="(\/_expo\/[^"]+)"/g)].map((m) => m[1]);
  const version = require('crypto').createHash('sha1').update(scripts.join('|') || html).digest('hex').slice(0, 12);
  appVersionCache = { mtime, body: { version, scripts } };
  return appVersionCache.body;
}

// Android app download + Digital Asset Links (services/androidApp.js).
require('./services/androidApp').mount(app);

app.get('/terms', (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(require('./services/terms').termsHtml());
  } catch (err) {
    res.status(503).send('Terms of Use are loading — please refresh in a moment.');
  }
});

app.get('/privacy', (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(require('./services/privacy').noticeHtml());
  } catch (err) {
    res.status(503).send('Privacy notice is loading — please refresh in a moment.');
  }
});

app.get('/app-version.json', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    res.json(readAppVersion());
  } catch (err) {
    res.status(500).json({ version: null, scripts: [], error: err.message });
  }
});

if (webDistPath && fs.existsSync(webDistPath)) {
  app.use(express.static(webDistPath, { setHeaders: setWebCacheHeaders }));
  console.log(`Serving PWA from ${webDistPath}`);
}

app.use('/admin/api', adminRoutes);
app.use('/api/admin/whatsapp', requireAdminAuth, require('./services/adminActivity').activityLogger, require('./services/adminAccess').requireModule('whatsapp'), whatsappAdminRouter);

app.use('/api/auth', requireAppAuth, authRoutes);
app.use('/api', requireAppAuth, userRoutes);
app.use('/api', requireAppAuth, require('./routes/tts'));
app.use('/api', requireAppAuth, aiRoutes);
app.use('/api/payments', requireAppAuth, paymentRoutes);
app.use('/api/emergency', requireAppAuth, emergencyRoutes);
app.use('/api/home-visits', requireAppAuth, require('./routes/homeVisits'));
app.use('/api/provider', requireAppAuth, require('./routes/provider'));
app.use('/api/doctor', requireAppAuth, require('./routes/doctorPortal'));
app.use('/api/notifications', requireAppAuth, require('./routes/notifications'));
app.use('/api', requireAppAuth, healthRoutes);
app.use('/api', requireAppAuth, consultationRoutes);

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html'));
});

if (webDistPath && fs.existsSync(webDistPath)) {
  const indexHtml = path.join(webDistPath, 'index.html');
  app.get('*', (req, res, next) => {
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/admin') ||
      req.path.startsWith('/payment') ||
      req.path.startsWith('/assets') ||
      req.path === '/whatsapp-webhook'
    ) {
      return next();
    }
    if (req.method !== 'GET') return next();
    const ext = path.extname(req.path);
    if (ext && ext !== '.html') return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml, (err) => (err ? next() : undefined));
  });
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { message: 'Invalid JSON body' } });
  }
  if (err?.message === 'Not allowed by CORS') {
    return res.status(403).json({ error: { message: 'Origin not allowed', code: 'CORS' } });
  }
  console.error('Unhandled error:', req.method, req.path, err);
  res.status(500).json({
    error: { message: 'Server error', detail: isProd ? undefined : err.message },
  });
});

app.use((req, res) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/admin/api')) {
    return res.status(404).json({ error: { message: 'API route not found', path: req.path } });
  }
  res.status(404).end();
});

function flushDbSync() {
  try {
    if (typeof db.flush === 'function') return Promise.resolve(db.flush()).catch(() => undefined);
  } catch {
    /* ignore */
  }
  return Promise.resolve();
}

function onListen() {
  const listenPort = Number(process.env.PORT) || PORT;
  console.log(`eHealth AI API on ${HOST}:${listenPort}`);
  startDbMaintenance();
  try {
    const st = require('./services/settings');
    const provider = st.getAiProvider();
    if (st.getAiApiKey()) console.log(`AI: ${provider} (model: ${st.getActiveAiModel()})`);
    else console.warn('WARNING: no AI key — set OPENROUTER_API_KEY (Coolify env or Admin → Settings & Keys)');
  } catch (e) {
    console.warn('AI status check skipped:', e.message);
  }
  const src = require('./services/runtimeSecrets').secretSources();
  if (src.appApiSecret === 'generated' || src.jwtSecret === 'generated') {
    console.log('[secrets] APP_API_SECRET/JWT_SECRET not set — using generated secrets saved in the data volume.');
  }
}

// Keep the admin activity log to ADMIN_ACTIVITY_RETENTION_DAYS (default 365).
{
  const { pruneActivity } = require('./services/adminActivity');
  setTimeout(pruneActivity, 60 * 1000).unref();
  setInterval(pruneActivity, 24 * 3600 * 1000).unref();
}

// Keep the per-request AI cost log (Admin → Dashboard → OpenRouter spend) to about 13 months.
{
  const { pruneAiCosts } = require('./services/aiCost');
  setTimeout(pruneAiCosts, 90 * 1000).unref();
  setInterval(pruneAiCosts, 24 * 3600 * 1000).unref();
  const { pruneApiCalls } = require('./services/apiUsage');
  setTimeout(pruneApiCalls, 120 * 1000).unref();
  setInterval(pruneApiCalls, 24 * 3600 * 1000).unref();
}

// Automatic encrypted database backups (see services/backup.js and COOLIFY.md).
require('./services/backup').startBackupScheduler();
require('./services/notifications').startReminderScheduler();

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
  process.on(sig, async () => {
    // Docker/Coolify send SIGTERM on redeploy — exit once the DB is written to
    // disk, so changes from the last few seconds are not lost.
    await Promise.race([flushDbSync(), new Promise((r) => setTimeout(r, 8000))]);
    clearDbArtifacts();
    if (sig !== 'SIGHUP' && !process.env.PASSENGER_APP_ENV) process.exit(0);
  });
}
process.once('beforeExit', flushDbSync);

module.exports = app;

// cPanel Node.js: must listen on PORT from the panel (also export for Passenger)
const listenPort = Number(process.env.PORT) || PORT;

(async () => {
  await dbStartupPromise;
  try {
    const { getDashboardData } = require('./services/dashboardCache');
    await getDashboardData(db);
    console.log('[cache] Dashboard stats warmed');
  } catch (e) {
    console.warn('[cache] Dashboard warm skipped:', e.message);
  }
  if (!process.env.PASSENGER_APP_ENV) {
    const server = app.listen(listenPort, '0.0.0.0', onListen);
    require('./services/videoCall').attach(server);
  } else {
    onListen();
  }
})();
