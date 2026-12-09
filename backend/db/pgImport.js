/**
 * Moving data between the SQLite file and PostgreSQL.
 *
 *  importOnStartup()     First start on PostgreSQL: copy everything from the old SQLite file
 *                        (data/medassistant.db) so no patient, payment or setting is lost.
 *                        Also installs a backup waiting at restore-pending-<db name>
 *                        (scripts/restore-backup.js --install): PostgreSQL's data is replaced
 *                        by the backup's.
 *  exportToSqliteBytes() The live PostgreSQL data as one SQLite file, so backups keep the same
 *                        format on both engines (open, test and restore them the same way).
 */
const fs = require('fs');
const path = require('path');
const { db, pgPool } = require('./index');

const SETTING_MIGRATED = 'migrated_from_sqlite_at';
const BATCH = 200;

function isSqliteFile(file) {
  try {
    if (!fs.existsSync(file) || fs.statSync(file).size < 512) return false;
    const head = Buffer.alloc(16);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, head, 0, 16, 0);
    fs.closeSync(fd);
    return head.toString('latin1', 0, 15) === 'SQLite format 3';
  } catch {
    return false;
  }
}

async function openSqlite(bytes) {
  const { loadSqlModule } = require('./driver-sqljs');
  const SQL = await loadSqlModule();
  return new SQL.Database(bytes);
}

function sqliteRows(sdb, sql, params = []) {
  const stmt = sdb.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}

/**
 * Tables of the SQLite file, parents before the tables that point at them. The links come
 * from both the file and PostgreSQL (a backup made from PostgreSQL has none of its own).
 */
function sqliteTablesInOrder(sdb, pgLinks = new Map()) {
  const names = sqliteRows(sdb, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
  const deps = new Map(
    names.map((n) => [
      n,
      [
        ...sqliteRows(sdb, `PRAGMA foreign_key_list("${n.replace(/"/g, '""')}")`).map((r) => r.table),
        ...(pgLinks.get(n) || []),
      ].filter((t) => t !== n),
    ])
  );
  const out = [];
  const seen = new Set();
  const visit = (n, stack = new Set()) => {
    if (seen.has(n) || stack.has(n) || !deps.has(n)) return;
    stack.add(n);
    for (const d of deps.get(n)) visit(d, stack);
    seen.add(n);
    out.push(n);
  };
  names.forEach((n) => visit(n));
  return out;
}

async function pgLinks(client) {
  const r = await client.query(
    `SELECT tc.table_name AS child, ccu.table_name AS parent
       FROM information_schema.table_constraints tc
       JOIN information_schema.constraint_column_usage ccu
         ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = current_schema()`
  );
  const map = new Map();
  for (const { child, parent } of r.rows) {
    if (!map.has(child)) map.set(child, []);
    map.get(child).push(parent);
  }
  return map;
}

async function pgColumns(client) {
  const r = await client.query(
    `SELECT table_name, column_name, data_type, is_nullable, column_default
       FROM information_schema.columns
      WHERE table_schema = current_schema()
      ORDER BY table_name, ordinal_position`
  );
  const map = new Map();
  for (const c of r.rows) {
    if (!map.has(c.table_name)) map.set(c.table_name, []);
    map.get(c.table_name).push(c);
  }
  return map;
}

const NUMERIC = /^(bigint|integer|smallint|double precision|real|numeric)$/;

function convert(value, col) {
  if (value === undefined || value === null) return null;
  if (value instanceof Uint8Array) return col.data_type === 'bytea' ? Buffer.from(value) : Buffer.from(value).toString('utf8');
  if (NUMERIC.test(col.data_type)) {
    if (typeof value === 'number') return /^(bigint|integer|smallint)$/.test(col.data_type) ? Math.round(value) : value;
    const n = Number(String(value).trim());
    if (String(value).trim() !== '' && Number.isFinite(n)) return n;
    return col.is_nullable === 'YES' ? null : 0;
  }
  if (col.data_type === 'bytea') return Buffer.from(String(value));
  return typeof value === 'string' ? value.replace(/\u0000/g, '') : String(value);
}

/**
 * Copy every table of the SQLite file into PostgreSQL (columns both have).
 * replace: empty PostgreSQL's copies of those tables first (restoring a backup).
 */
async function copySqliteIntoPg(bytes, { replace = false, label = 'SQLite file' } = {}) {
  const sdb = await openSqlite(bytes);
  const client = await pgPool().connect();
  const summary = {};
  let skipped = 0;
  try {
    const pgCols = await pgColumns(client);
    const tables = sqliteTablesInOrder(sdb, await pgLinks(client)).filter((t) => pgCols.has(t));
    await client.query('BEGIN');
    if (replace && tables.length) {
      await client.query(`TRUNCATE ${tables.map((t) => `"${t}"`).join(', ')} CASCADE`);
    }
    for (const table of tables) {
      const sqliteCols = new Set(sqliteRows(sdb, `PRAGMA table_info("${table}")`).map((r) => r.name));
      const cols = pgCols.get(table).filter((c) => sqliteCols.has(c.column_name));
      if (!cols.length) continue;
      const colList = cols.map((c) => `"${c.column_name}"`).join(', ');
      const rows = sqliteRows(sdb, `SELECT ${colList} FROM "${table}"`);
      let copied = 0;
      for (let i = 0; i < rows.length; i += BATCH) {
        const chunk = rows.slice(i, i + BATCH);
        const params = [];
        const values = chunk.map((row) => `(${cols.map((c) => {
          params.push(convert(row[c.column_name], c));
          return `$${params.length}`;
        }).join(', ')})`);
        await client.query('SAVEPOINT batch');
        try {
          const r = await client.query(`INSERT INTO "${table}" (${colList}) VALUES ${values.join(', ')} ON CONFLICT DO NOTHING`, params);
          copied += r.rowCount;
          await client.query('RELEASE SAVEPOINT batch');
        } catch {
          // One bad row: go row by row so the rest of the batch still arrives.
          await client.query('ROLLBACK TO SAVEPOINT batch');
          for (const row of chunk) {
            const p = cols.map((c) => convert(row[c.column_name], c));
            await client.query('SAVEPOINT one');
            try {
              const r = await client.query(
                `INSERT INTO "${table}" (${colList}) VALUES (${p.map((_, k) => `$${k + 1}`).join(', ')}) ON CONFLICT DO NOTHING`,
                p
              );
              copied += r.rowCount;
              await client.query('RELEASE SAVEPOINT one');
            } catch (err) {
              await client.query('ROLLBACK TO SAVEPOINT one');
              skipped += 1;
              if (skipped <= 20) console.warn(`[pg-import] ${table}: skipped a row (${err.message})`);
            }
          }
        }
      }
      summary[table] = copied;
    }
    await client.query(
      `INSERT INTO system_settings (key, value, updated_at) VALUES ($1, $2, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [SETTING_MIGRATED, new Date().toISOString()]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
    sdb.close();
  }
  const total = Object.values(summary).reduce((a, b) => a + b, 0);
  console.log(`[pg-import] copied ${total} rows from the ${label} into PostgreSQL${skipped ? ` (${skipped} unreadable rows skipped)` : ''}`);
  return { summary, total, skipped };
}

async function importOnStartup(dbPath, pendingPath) {
  // 1. A backup waiting to be restored replaces what PostgreSQL holds.
  if (pendingPath && fs.existsSync(pendingPath)) {
    if (!isSqliteFile(pendingPath)) {
      fs.renameSync(pendingPath, `${pendingPath}.invalid-${Date.now()}`);
      console.error('[restore] pending restore file is not a SQLite database — skipped');
    } else {
      await copySqliteIntoPg(fs.readFileSync(pendingPath), { replace: true, label: 'restored backup' });
      const done = path.join(path.dirname(pendingPath), `restored-${new Date().toISOString().replace(/[:.]/g, '-')}-${path.basename(dbPath)}`);
      fs.renameSync(pendingPath, done);
      console.log('[restore] Backup restored into PostgreSQL');
      return;
    }
  }
  // 2. First start on PostgreSQL with an old SQLite file next to the app: bring it over once.
  if (!isSqliteFile(dbPath)) return;
  const migrated = await db.get('SELECT value FROM system_settings WHERE key = ?', SETTING_MIGRATED);
  if (migrated?.value) return;
  const users = await db.get('SELECT COUNT(*) AS c FROM users');
  const admins = await db.get('SELECT COUNT(*) AS c FROM admins');
  if (users.c > 0 || admins.c > 0) return; // PostgreSQL already in use: never mix
  console.log(`[pg-import] First start on PostgreSQL: copying data from ${dbPath}`);
  await copySqliteIntoPg(fs.readFileSync(dbPath), { label: 'SQLite file' });
  // The file stays where it is (untouched) as a fallback copy.
}

// ---------------------------------------------------------------- PostgreSQL → SQLite (backups)

function sqliteType(dataType) {
  if (/^(bigint|integer|smallint|boolean)$/.test(dataType)) return 'INTEGER';
  if (/^(double precision|real|numeric)$/.test(dataType)) return 'REAL';
  if (dataType === 'bytea') return 'BLOB';
  return 'TEXT';
}

/** Simple defaults only: numbers and quoted text ('owner'::text → 'owner'). */
function sqliteDefault(def) {
  if (def == null) return '';
  const s = String(def).trim();
  const num = s.match(/^\(?(-?\d+(\.\d+)?)\)?(::[a-z ]+)?$/i);
  if (num) return ` DEFAULT ${num[1]}`;
  const str = s.match(/^('(?:[^']|'')*')(::[a-z ]+)?$/i);
  if (str) return ` DEFAULT ${str[1]}`;
  return '';
}

async function exportToSqliteBytes() {
  const client = await pgPool().connect();
  let sdb;
  try {
    // One consistent picture of the data, even while people keep using the app.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const pgCols = await pgColumns(client);
    const pks = await client.query(
      `SELECT tc.table_name, kcu.column_name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
        WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = current_schema()
        ORDER BY kcu.ordinal_position`
    );
    const pkMap = new Map();
    for (const r of pks.rows) {
      if (!pkMap.has(r.table_name)) pkMap.set(r.table_name, []);
      pkMap.get(r.table_name).push(r.column_name);
    }
    sdb = await openSqlite();
    for (const [table, cols] of pgCols) {
      const pk = pkMap.get(table) || [];
      const defs = cols.map((c) => {
        const single = pk.length === 1 && pk[0] === c.column_name;
        return `"${c.column_name}" ${sqliteType(c.data_type)}${single ? ' PRIMARY KEY' : ''}${c.is_nullable === 'NO' && !single ? ' NOT NULL' : ''}${sqliteDefault(c.column_default)}`;
      });
      if (pk.length > 1) defs.push(`PRIMARY KEY (${pk.map((k) => `"${k}"`).join(', ')})`);
      sdb.run(`CREATE TABLE "${table}" (${defs.join(', ')})`);
      const colList = cols.map((c) => `"${c.column_name}"`).join(', ');
      const insert = sdb.prepare(`INSERT INTO "${table}" (${colList}) VALUES (${cols.map(() => '?').join(', ')})`);
      try {
        // Read in pages so a big table does not have to fit in memory twice.
        const order = pk.length ? ` ORDER BY ${pk.map((k) => `"${k}"`).join(', ')}` : '';
        for (let offset = 0; ; offset += 5000) {
          const r = await client.query(`SELECT ${colList} FROM "${table}"${order} LIMIT 5000 OFFSET ${offset}`);
          sdb.run('BEGIN');
          for (const row of r.rows) {
            insert.run(cols.map((c) => {
              const v = row[c.column_name];
              if (v == null) return null;
              if (Buffer.isBuffer(v)) return new Uint8Array(v);
              if (typeof v === 'boolean') return v ? 1 : 0;
              if (v instanceof Date) return v.toISOString();
              if (typeof v === 'object') return JSON.stringify(v);
              return v;
            }));
          }
          sdb.run('COMMIT');
          if (r.rows.length < 5000) break;
        }
      } finally {
        insert.free();
      }
    }
    await client.query('COMMIT');
    return Buffer.from(sdb.export());
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
    if (sdb) sdb.close();
  }
}

module.exports = { importOnStartup, copySqliteIntoPg, exportToSqliteBytes, isSqliteFile };
