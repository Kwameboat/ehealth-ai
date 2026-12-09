/**
 * Automatic database backups.
 *
 *  - Takes a consistent snapshot of the database, gzips it and encrypts it (AES-256-GCM).
 *  - Keeps the last few copies on the server (data/backups) for quick rollback.
 *  - Uploads each copy to S3-compatible storage off the server (R2, B2, S3, Wasabi, Spaces, MinIO),
 *    and deletes remote copies older than the retention period (always keeping the newest 3).
 *  - Runs on a timer (default every 24 hours) and on demand from the admin Backups page.
 *  - "Test restore" downloads the newest copy, decrypts it and opens it, so you know restores work.
 *
 * Configure with environment variables (recommended for secrets) or the admin Backups page:
 *   BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_REGION, BACKUP_S3_ACCESS_KEY_ID,
 *   BACKUP_S3_SECRET_ACCESS_KEY, BACKUP_S3_PREFIX, BACKUP_ENCRYPTION_KEY,
 *   BACKUP_INTERVAL_HOURS (24), BACKUP_KEEP_DAYS (30), BACKUP_LOCAL_KEEP (7), BACKUP_ENABLED (true)
 */
const fs = require('fs');
const path = require('path');
const { getDb, DB_PATH } = require('../db/init');
const { usePg } = require('../db');
const settings = require('./settings');
const { createS3Client } = require('./s3Client');
const { packBackup, unpackBackup, isEncrypted } = require('./backupCrypto');

const FILE_RE = /ehealth-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z)\.db\.gz(\.enc)?$/;
const MIN_REMOTE_KEEP = 3;
const MIN_PASSPHRASE = 12;

// setting key → [env var, secret?]
const FIELDS = {
  endpoint: ['backup_s3_endpoint', 'BACKUP_S3_ENDPOINT'],
  bucket: ['backup_s3_bucket', 'BACKUP_S3_BUCKET'],
  region: ['backup_s3_region', 'BACKUP_S3_REGION'],
  accessKeyId: ['backup_s3_access_key_id', 'BACKUP_S3_ACCESS_KEY_ID'],
  secretAccessKey: ['backup_s3_secret_access_key', 'BACKUP_S3_SECRET_ACCESS_KEY', true],
  prefix: ['backup_s3_prefix', 'BACKUP_S3_PREFIX'],
  encryptionKey: ['backup_encryption_key', 'BACKUP_ENCRYPTION_KEY', true],
  intervalHours: ['backup_interval_hours', 'BACKUP_INTERVAL_HOURS'],
  keepDays: ['backup_keep_days', 'BACKUP_KEEP_DAYS'],
  localKeep: ['backup_local_keep', 'BACKUP_LOCAL_KEEP'],
  enabled: ['backup_enabled', 'BACKUP_ENABLED'],
};
const SECRET_SETTING_KEYS = Object.values(FIELDS).filter((f) => f[2]).map((f) => f[0]);

let running = null;
let timer = null;

function readSetting(key) {
  try {
    return settings.getSetting(key) ?? null;
  } catch {
    return null;
  }
}

function writeSetting(key, value) {
  return Promise.resolve(settings.setSetting(key, value == null ? '' : String(value))).catch((err) =>
    console.warn('[backup] could not save setting', key, err.message)
  );
}

function raw(field) {
  const [settingKey, envKey] = FIELDS[field];
  const fromSetting = readSetting(settingKey);
  if (fromSetting != null && String(fromSetting).trim() !== '') return { value: String(fromSetting).trim(), source: 'admin' };
  const fromEnv = process.env[envKey];
  if (fromEnv != null && String(fromEnv).trim() !== '') return { value: String(fromEnv).trim(), source: 'env' };
  return { value: '', source: null };
}

function num(field, fallback, min, max) {
  const n = Number(raw(field).value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.max(min, n));
}

function getConfig() {
  const cfg = {
    endpoint: raw('endpoint').value,
    bucket: raw('bucket').value,
    region: raw('region').value || 'auto',
    accessKeyId: raw('accessKeyId').value,
    secretAccessKey: raw('secretAccessKey').value,
    prefix: raw('prefix').value.replace(/^\/+/, ''),
    encryptionKey: raw('encryptionKey').value,
    intervalHours: num('intervalHours', 24, 1, 24 * 7),
    keepDays: num('keepDays', 30, 1, 3650),
    localKeep: Math.round(num('localKeep', 7, 1, 60)),
    enabled: !/^(0|false|no|off)$/i.test(raw('enabled').value || 'true'),
  };
  if (cfg.prefix && !cfg.prefix.endsWith('/')) cfg.prefix += '/';
  cfg.remoteConfigured = !!(cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey);
  cfg.encryptionConfigured = cfg.encryptionKey.length >= MIN_PASSPHRASE;
  return cfg;
}

/** Config safe to show in the admin panel: secrets are never returned. */
function publicConfig() {
  const cfg = getConfig();
  const sources = {};
  for (const f of Object.keys(FIELDS)) sources[f] = raw(f).source;
  return {
    endpoint: cfg.endpoint,
    bucket: cfg.bucket,
    region: cfg.region,
    accessKeyId: cfg.accessKeyId ? `${cfg.accessKeyId.slice(0, 4)}…${cfg.accessKeyId.slice(-3)}` : '',
    secretAccessKeySet: !!cfg.secretAccessKey,
    prefix: cfg.prefix,
    encryptionKeySet: !!cfg.encryptionKey,
    encryptionKeyStrong: cfg.encryptionConfigured,
    intervalHours: cfg.intervalHours,
    keepDays: cfg.keepDays,
    localKeep: cfg.localKeep,
    enabled: cfg.enabled,
    remoteConfigured: cfg.remoteConfigured,
    sources,
  };
}

function localDir() {
  const dir = process.env.BACKUP_LOCAL_DIR || path.join(path.dirname(DB_PATH), 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function stampName(date, encrypted) {
  const stamp = date.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-');
  return `ehealth-${stamp}.db.gz${encrypted ? '.enc' : ''}`;
}

function parseStamp(name) {
  const m = FILE_RE.exec(name);
  if (!m) return null;
  const iso = m[1].replace(/T(\d{2})-(\d{2})-(\d{2})Z/, 'T$1:$2:$3Z');
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function listLocal() {
  const dir = localDir();
  return fs
    .readdirSync(dir)
    .filter((f) => FILE_RE.test(f))
    .map((f) => {
      const st = fs.statSync(path.join(dir, f));
      return { name: f, size: st.size, createdAt: new Date(parseStamp(f) || st.mtimeMs).toISOString(), encrypted: f.endsWith('.enc') };
    })
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

function pruneLocal(keep) {
  const removed = [];
  const dir = localDir();
  for (const f of listLocal().slice(keep)) {
    try {
      fs.renameSync(path.join(dir, f.name), path.join(dir, `${f.name}.old`));
      fs.unlinkSync(path.join(dir, `${f.name}.old`));
      removed.push(f.name);
    } catch {
      /* ignore */
    }
  }
  return removed;
}

function client(cfg = getConfig()) {
  if (!cfg.remoteConfigured) throw new Error('Off-server storage is not set up yet');
  return createS3Client(cfg);
}

async function listRemote(cfg = getConfig()) {
  const items = await client(cfg).listObjects(cfg.prefix);
  return items
    .filter((o) => FILE_RE.test(o.key))
    .map((o) => ({ ...o, name: o.key.split('/').pop(), createdAt: new Date(parseStamp(o.key) || Date.parse(o.lastModified) || 0).toISOString() }))
    .sort((a, b) => (a.name < b.name ? 1 : -1));
}

async function pruneRemote(cfg) {
  const items = await listRemote(cfg);
  const cutoff = Date.now() - cfg.keepDays * 86400 * 1000;
  const s3 = client(cfg);
  const removed = [];
  for (const o of items.slice(MIN_REMOTE_KEEP)) {
    if (Date.parse(o.createdAt) < cutoff) {
      await s3.deleteObject(o.key);
      removed.push(o.name);
    }
  }
  return removed;
}

async function snapshotBytes() {
  // PostgreSQL: the backup is still one SQLite file, built from the live data, so every
  // backup can be opened, tested and restored the same way (restoring imports it back).
  if (usePg()) return require('../db/pgImport').exportToSqliteBytes();
  const db = getDb();
  if (typeof db.snapshot === 'function') return db.snapshot();
  if (typeof db.flush === 'function') await db.flush();
  return fs.readFileSync(DB_PATH);
}

function recordSystemActivity(summary, outcome, details) {
  try {
    Promise.resolve(require('./adminActivity').recordActivity({
      username: 'automatic',
      kind: 'system',
      action: 'backups.auto',
      module: 'backups',
      outcome,
      summary,
      details,
    })).catch(() => undefined);
  } catch {
    /* ignore */
  }
}

/**
 * Make one backup now. Returns { key, name, size, remote, local, prunedLocal, prunedRemote }.
 * Throws if the off-server upload fails (the local copy is still kept).
 */
async function runBackup({ reason = 'manual' } = {}) {
  if (running) return running;
  running = (async () => {
    const cfg = getConfig();
    const started = Date.now();
    writeSetting('backup_running_since', new Date(started).toISOString());
    try {
      if (cfg.remoteConfigured && !cfg.encryptionConfigured) {
        throw new Error(
          `Set an encryption passphrase (at least ${MIN_PASSPHRASE} characters) before backups can be sent off the server.`
        );
      }
      const passphrase = cfg.encryptionConfigured ? cfg.encryptionKey : null;
      const dbBytes = await snapshotBytes();
      const file = packBackup(dbBytes, passphrase);
      const date = new Date();
      const name = stampName(date, !!passphrase);

      const dir = localDir();
      fs.writeFileSync(path.join(dir, `${name}.tmp`), file, { mode: 0o600 });
      fs.renameSync(path.join(dir, `${name}.tmp`), path.join(dir, name));
      const prunedLocal = pruneLocal(cfg.localKeep);

      let key = null;
      let prunedRemote = [];
      if (cfg.remoteConfigured) {
        key = `${cfg.prefix}${name}`;
        await client(cfg).putObject(key, file, 'application/octet-stream');
        try {
          prunedRemote = await pruneRemote(cfg);
        } catch (err) {
          console.warn('[backup] remote cleanup failed:', err.message);
        }
      }

      const result = {
        name,
        key,
        size: file.length,
        dbSize: dbBytes.length,
        encrypted: !!passphrase,
        remote: !!key,
        local: true,
        prunedLocal,
        prunedRemote,
        tookMs: Date.now() - started,
        at: date.toISOString(),
      };
      writeSetting('backup_last_at', result.at);
      writeSetting('backup_last_status', key ? 'ok' : 'local-only');
      writeSetting('backup_last_error', '');
      writeSetting('backup_last_size', String(file.length));
      writeSetting('backup_last_name', name);
      writeSetting('backup_last_remote_at', key ? result.at : readSetting('backup_last_remote_at') || '');
      if (reason === 'schedule') {
        recordSystemActivity(
          key ? `Automatic backup saved off the server (${name})` : `Automatic backup saved on the server only (${name}) — off-server storage is not set up`,
          key ? 'ok' : 'failed',
          { size: file.length, encrypted: !!passphrase }
        );
      }
      console.log(`[backup] ${name} (${Math.round(file.length / 1024)} KB) ${key ? 'uploaded' : 'saved locally only'}`);
      return result;
    } catch (err) {
      writeSetting('backup_last_attempt_at', new Date().toISOString());
      writeSetting('backup_last_status', 'error');
      writeSetting('backup_last_error', String(err.message || err).slice(0, 400));
      if (reason === 'schedule') recordSystemActivity(`Automatic backup FAILED: ${String(err.message || err).slice(0, 200)}`, 'failed');
      console.error('[backup] failed:', err.message);
      throw err;
    } finally {
      writeSetting('backup_running_since', '');
    }
  })();
  try {
    return await running;
  } finally {
    running = null;
  }
}

async function readBackupFile(source, name) {
  const cfg = getConfig();
  if (!name || !FILE_RE.test(name) || name.includes('..') || name.includes('/')) {
    throw Object.assign(new Error('Unknown backup file'), { status: 400 });
  }
  if (source === 'local') {
    const p = path.join(localDir(), name);
    if (!fs.existsSync(p)) throw Object.assign(new Error('That backup is no longer on the server'), { status: 404 });
    return fs.readFileSync(p);
  }
  return client(cfg).getObject(`${cfg.prefix}${name}`);
}

/** Download the newest backup (off-server if available), decrypt it and open it. */
async function testRestore() {
  const cfg = getConfig();
  const started = Date.now();
  let source = 'local';
  let name = null;
  let bytes;
  const result = { ok: false };
  try {
    if (cfg.remoteConfigured) {
      const items = await listRemote(cfg);
      if (!items.length) throw new Error('No backups found in off-server storage yet. Run a backup first.');
      source = 'remote';
      name = items[0].name;
      bytes = await client(cfg).getObject(items[0].key);
    } else {
      const items = listLocal();
      if (!items.length) throw new Error('No backups yet. Run a backup first.');
      name = items[0].name;
      bytes = fs.readFileSync(path.join(localDir(), name));
    }
    const dbBytes = unpackBackup(bytes, cfg.encryptionKey);
    const { loadSqlModule } = require('../db/driver-sqljs');
    const SQL = await loadSqlModule();
    const copy = new SQL.Database(dbBytes);
    try {
      const integrity = copy.exec('PRAGMA integrity_check')?.[0]?.values?.[0]?.[0];
      const count = (table) => {
        try {
          return Number(copy.exec(`SELECT COUNT(*) FROM ${table}`)?.[0]?.values?.[0]?.[0] || 0);
        } catch {
          return null;
        }
      };
      Object.assign(result, {
        ok: integrity === 'ok',
        integrity,
        counts: {
          users: count('users'),
          homeVisits: count('home_visits'),
          consultations: count('consultations'),
          payments: count('payments'),
          admins: count('admins'),
        },
      });
    } finally {
      copy.close();
    }
    if (!result.ok) result.error = `Integrity check said: ${result.integrity}`;
  } catch (err) {
    result.ok = false;
    result.error = String(err.message || err);
  }
  Object.assign(result, { source, name, encrypted: bytes ? isEncrypted(bytes) : null, size: bytes?.length || 0, tookMs: Date.now() - started, at: new Date().toISOString() });
  writeSetting('backup_last_test', JSON.stringify(result));
  return result;
}

async function status({ withRemote = true } = {}) {
  const cfg = getConfig();
  let remote = null;
  let remoteError = null;
  if (withRemote && cfg.remoteConfigured) {
    try {
      remote = await listRemote(cfg);
    } catch (err) {
      remoteError = String(err.message || err);
    }
  }
  let lastTest = null;
  try {
    lastTest = JSON.parse(readSetting('backup_last_test') || 'null');
  } catch {
    lastTest = null;
  }
  const lastAt = readSetting('backup_last_at') || null;
  const nextDue = cfg.enabled ? new Date((lastAt ? Date.parse(lastAt) : Date.now()) + cfg.intervalHours * 3600 * 1000).toISOString() : null;
  const lastRemoteAt = readSetting('backup_last_remote_at') || null;
  let health = 'ok';
  if (!cfg.remoteConfigured) health = 'not-configured';
  else if (readSetting('backup_last_status') === 'error') health = 'error';
  else if (!lastRemoteAt || Date.now() - Date.parse(lastRemoteAt) > cfg.intervalHours * 2 * 3600 * 1000 + 3600 * 1000) health = 'stale';
  return {
    config: publicConfig(),
    health,
    running: !!running,
    last: {
      at: lastAt,
      remoteAt: lastRemoteAt,
      attemptAt: readSetting('backup_last_attempt_at') || null,
      status: readSetting('backup_last_status') || null,
      error: readSetting('backup_last_error') || null,
      size: Number(readSetting('backup_last_size') || 0) || null,
      name: readSetting('backup_last_name') || null,
    },
    nextDue,
    lastTest,
    local: listLocal(),
    remote,
    remoteError,
  };
}

/** Save settings from the admin panel. Blank secret fields keep the current value. */
function saveSettings(body = {}) {
  const changed = [];
  for (const [field, [settingKey, , secret]] of Object.entries(FIELDS)) {
    if (!(field in body)) continue;
    let v = body[field];
    if (v === undefined || v === null) continue;
    if (typeof v === 'boolean') v = v ? 'true' : 'false';
    v = String(v).trim();
    if (secret) {
      if (!v || v.includes('••••')) continue;
      if (field === 'encryptionKey' && v.length < MIN_PASSPHRASE) {
        throw Object.assign(new Error(`The encryption passphrase must be at least ${MIN_PASSPHRASE} characters.`), { status: 400 });
      }
    }
    if (field === 'accessKeyId' && v.includes('…')) continue;
    if (['intervalHours', 'keepDays', 'localKeep'].includes(field) && v !== '' && !(Number(v) > 0)) {
      throw Object.assign(new Error(`${field} must be a positive number`), { status: 400 });
    }
    if (field === 'endpoint' && v && !/^https?:\/\/[^\s/]+/i.test(v)) {
      throw Object.assign(new Error('The storage endpoint must start with https://'), { status: 400 });
    }
    writeSetting(settingKey, v);
    changed.push(field);
  }
  return changed;
}

async function checkSchedule() {
  const cfg = getConfig();
  if (!cfg.enabled || running) return;
  const last = Date.parse(readSetting('backup_last_at') || readSetting('backup_last_attempt_at') || '') || 0;
  const lastAttempt = Date.parse(readSetting('backup_last_attempt_at') || '') || 0;
  const dueAt = last + cfg.intervalHours * 3600 * 1000;
  // After a failure, retry at most once an hour.
  if (Date.now() < dueAt || Date.now() - lastAttempt < 55 * 60 * 1000) return;
  try {
    await runBackup({ reason: 'schedule' });
  } catch {
    /* recorded in status */
  }
}

function startBackupScheduler() {
  if (timer || /^(0|false|no|off)$/i.test(String(process.env.BACKUP_SCHEDULER || 'on'))) return;
  const first = setTimeout(checkSchedule, Number(process.env.BACKUP_FIRST_CHECK_MS) || 3 * 60 * 1000);
  first.unref?.();
  timer = setInterval(checkSchedule, Number(process.env.BACKUP_CHECK_INTERVAL_MS) || 15 * 60 * 1000);
  timer.unref?.();
}

module.exports = {
  getConfig,
  publicConfig,
  runBackup,
  testRestore,
  status,
  saveSettings,
  readBackupFile,
  listLocal,
  listRemote,
  startBackupScheduler,
  checkSchedule,
  SECRET_SETTING_KEYS,
  FILE_RE,
};
