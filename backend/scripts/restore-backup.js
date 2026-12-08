#!/usr/bin/env node
/**
 * Restore an eHealth database backup.
 *
 * Works even when the server and its database are gone: it reads storage settings from environment
 * variables (the same BACKUP_* variables the server uses).
 *
 *   node scripts/restore-backup.js --list
 *       List backups in off-server storage.
 *   node scripts/restore-backup.js --latest --install
 *       Download the newest backup, decrypt it, check it, and queue it to replace the live database
 *       the next time the app starts (then restart the app). The old database is kept beside it.
 *   node scripts/restore-backup.js --latest --out restored.db
 *       Same, but only write the database file (to inspect it, or move it in place yourself).
 *   node scripts/restore-backup.js --name ehealth-2026-12-08T02-00-00Z.db.gz.enc --out restored.db
 *   node scripts/restore-backup.js --file ./ehealth-....db.gz.enc --out restored.db
 *       Restore from a specific backup (in storage, or a file you downloaded).
 *
 * Needs: BACKUP_ENCRYPTION_KEY (for encrypted backups) and, for storage, BACKUP_S3_ENDPOINT,
 * BACKUP_S3_BUCKET, BACKUP_S3_REGION, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY, BACKUP_S3_PREFIX.
 *
 * In the Coolify container run it as: node backend/scripts/restore-backup.js …
 * It never overwrites a file that exists. See COOLIFY.md → Backups.
 */
const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { createS3Client } = require('../services/s3Client');
const { unpackBackup } = require('../services/backupCrypto');
const { loadSqlModule } = require('../db/driver-sqljs');

const FILE_RE = /ehealth-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.db\.gz(\.enc)?$/;

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}

function storage() {
  const env = process.env;
  const cfg = {
    endpoint: env.BACKUP_S3_ENDPOINT,
    bucket: env.BACKUP_S3_BUCKET,
    region: env.BACKUP_S3_REGION || 'auto',
    accessKeyId: env.BACKUP_S3_ACCESS_KEY_ID,
    secretAccessKey: env.BACKUP_S3_SECRET_ACCESS_KEY,
  };
  if (!cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
    throw new Error('Set BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID and BACKUP_S3_SECRET_ACCESS_KEY (and BACKUP_S3_ENDPOINT) first.');
  }
  let prefix = String(env.BACKUP_S3_PREFIX || '').replace(/^\/+/, '');
  if (prefix && !prefix.endsWith('/')) prefix += '/';
  return { s3: createS3Client(cfg), prefix };
}

async function listRemote() {
  const { s3, prefix } = storage();
  const items = (await s3.listObjects(prefix)).filter((o) => FILE_RE.test(o.key));
  items.sort((a, b) => (a.key < b.key ? 1 : -1));
  return { s3, items };
}

async function main() {
  if (arg('help') || process.argv.length <= 2) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*?/, '').replace(/^ \* ?/gm, ''));
    return;
  }

  if (arg('list')) {
    const { items } = await listRemote();
    if (!items.length) console.log('No backups found.');
    for (const o of items) console.log(`${o.key.split('/').pop()}\t${(o.size / 1024).toFixed(0)} KB`);
    return;
  }

  const install = !!arg('install');
  let out = arg('out');
  if (install) {
    const dbPath = require('../db/resolveDbPath').resolveDatabasePath();
    out = path.join(path.dirname(dbPath), `restore-pending-${path.basename(dbPath)}`);
  }
  if (!out || out === true) throw new Error('Choose --install (replace the live database at next start) or --out <file>.');
  const outPath = path.resolve(out);
  if (fs.existsSync(outPath)) throw new Error(`${outPath} already exists. Choose a new file name; this script never overwrites.`);

  let bytes;
  let label;
  const file = arg('file');
  const name = arg('name');
  if (file && file !== true) {
    bytes = fs.readFileSync(path.resolve(file));
    label = path.basename(file);
  } else if (arg('latest') || (name && name !== true)) {
    const { s3, items } = await listRemote();
    const pick = name && name !== true ? items.find((o) => o.key.endsWith(`/${name}`) || o.key === name) : items[0];
    if (!pick) throw new Error(name ? `Backup ${name} not found in storage.` : 'No backups found in storage.');
    console.log(`Downloading ${pick.key} …`);
    bytes = await s3.getObject(pick.key);
    label = pick.key.split('/').pop();
  } else {
    throw new Error('Choose a backup: --latest, --name <file name> or --file <path>.');
  }

  const dbBytes = unpackBackup(bytes, process.env.BACKUP_ENCRYPTION_KEY);
  const SQL = await loadSqlModule();
  const db = new SQL.Database(dbBytes);
  const integrity = db.exec('PRAGMA integrity_check')?.[0]?.values?.[0]?.[0];
  let users = '?';
  try {
    users = db.exec('SELECT COUNT(*) FROM users')[0].values[0][0];
  } catch {
    /* ignore */
  }
  db.close();
  if (integrity !== 'ok') throw new Error(`The backup opened but failed its integrity check: ${integrity}`);

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, dbBytes, { mode: 0o600, flag: 'wx' });
  console.log(`Restored ${label} → ${outPath}`);
  console.log(`Integrity: ok · patients: ${users} · size: ${(dbBytes.length / 1024).toFixed(0)} KB`);
  if (install) console.log('Now restart the app (Coolify → Restart). It will switch to this database and keep the old one beside it.');
  else console.log('To use it: stop the app, move the old database aside, put this file at DATABASE_PATH, start the app.');
}

main().catch((err) => {
  console.error(`Restore failed: ${err.message}`);
  process.exit(1);
});
