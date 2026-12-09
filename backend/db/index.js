/**
 * The app's database, one async API for both engines:
 *
 *   PostgreSQL  when DATABASE_URL is set (production: many users, several server copies).
 *   SQLite file otherwise (development, small installs; the original engine, via sql.js).
 *
 *   const { db } = require('../db');
 *   const row  = await db.get('SELECT * FROM users WHERE id = ?', id);   // row or undefined
 *   const rows = await db.all('SELECT ...', a, b);                        // array
 *   const { changes } = await db.run('UPDATE ...', a, b);
 *   await db.tx(async (t) => { await t.run(...); await t.get(...); });   // all or nothing
 *
 * Write SQL that both engines understand: `?` placeholders (turned into $1, $2… for
 * PostgreSQL), COALESCE not IFNULL, ON CONFLICT … DO NOTHING / DO UPDATE instead of
 * INSERT OR IGNORE / REPLACE, dates passed in as ISO strings from JavaScript. LIKE is
 * case-insensitive on both (ILIKE on PostgreSQL), and mixed-case aliases (AS totalUsers)
 * keep their case on both.
 */

const usePg = () => Boolean(String(process.env.DATABASE_URL || '').trim());

// ---------------------------------------------------------------- SQL translation (PostgreSQL)

const pgCache = new Map();

/** `?` → $n outside quotes; ILIKE for LIKE; quote mixed-case aliases. */
function toPg(sql) {
  const cached = pgCache.get(sql);
  if (cached) return cached;
  let out = '';
  let n = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) {
          out += sql[i + 1];
          i += 1;
        } else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
    } else if (ch === '?') {
      n += 1;
      out += `$${n}`;
    } else out += ch;
  }
  out = out
    .replace(/\bLIKE\b/g, 'ILIKE')
    .replace(/\bAS\s+([a-z][a-z0-9_]*[A-Z][A-Za-z0-9_]*)\b/g, 'AS "$1"');
  if (pgCache.size > 5000) pgCache.clear();
  pgCache.set(sql, out);
  return out;
}

/** Table definitions written for SQLite, adjusted for PostgreSQL. */
function ddlToPg(sql) {
  return sql
    .replace(/\bINTEGER\b/g, 'BIGINT')
    .replace(/\bREAL\b/g, 'DOUBLE PRECISION')
    .replace(/\bBLOB\b/g, 'BYTEA')
    .replace(/ADD COLUMN (?!IF NOT EXISTS)/gi, 'ADD COLUMN IF NOT EXISTS ');
}

function normParams(params) {
  const list = params.length === 1 && Array.isArray(params[0]) ? params[0] : params;
  return list.map((v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v));
}

// ---------------------------------------------------------------- PostgreSQL engine

let pool = null;

/**
 * PG_SCHEMA: keep the app's tables in their own schema (e.g. "ehealth"). Needed on Supabase,
 * whose API publishes everything in "public" to anyone with its public (anon) key.
 */
function pgSchema() {
  const name = String(process.env.PG_SCHEMA || '').trim();
  if (!name) return null;
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(name)) throw new Error('PG_SCHEMA must be lower-case letters, digits and _');
  return name;
}

/** PG_SSL=require (encrypted, certificate not checked: managed/self-signed) or verify. */
function pgSsl() {
  const v = String(process.env.PG_SSL || '').trim().toLowerCase();
  if (v === 'require' || v === 'no-verify') return { rejectUnauthorized: false };
  if (v === 'verify' || v === 'verify-full') return { rejectUnauthorized: true };
  return undefined;
}

function pgPool() {
  if (pool) return pool;
  const pg = require('pg');
  // COUNT(*), SUM() and BIGINT columns come back as numbers, as they did with SQLite.
  pg.types.setTypeParser(20, (v) => (v == null ? null : Number(v)));
  pg.types.setTypeParser(1700, (v) => (v == null ? null : Number(v)));
  pool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    max: Number(process.env.PG_POOL_MAX) || 15,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS) || 10_000,
    statement_timeout: Number(process.env.PG_STATEMENT_TIMEOUT_MS) || 30_000,
    application_name: 'ehealth-ai',
    ssl: pgSsl(),
    // Every connection uses the app's own schema (set at connect time).
    ...(pgSchema() ? { options: `-c search_path=${pgSchema()}` } : {}),
  });
  pool.on('error', (err) => console.error('[db] idle PostgreSQL client error:', err.message));
  return pool;
}

function pgApi(client) {
  const q = async (sql, params) => client.query(toPg(sql), normParams(params));
  return {
    dialect: 'postgres',
    async get(sql, ...params) {
      const r = await q(sql, params);
      return r.rows[0];
    },
    async all(sql, ...params) {
      return (await q(sql, params)).rows;
    },
    async run(sql, ...params) {
      const r = await q(sql, params);
      return { changes: r.rowCount || 0 };
    },
    async exec(sql) {
      if (/^\s*PRAGMA\b/i.test(sql)) return;
      await client.query(ddlToPg(sql));
    },
  };
}

// ---------------------------------------------------------------- SQLite engine (sql.js)

function sqliteRaw() {
  return require('./init').getDb();
}

// A transaction holds the single SQLite connection: other queries wait until it ends.
let sqliteTxGate = null;

async function waitGate(inTx) {
  while (!inTx && sqliteTxGate) await sqliteTxGate;
}

function sqliteApi(inTx = false) {
  return {
    dialect: 'sqlite',
    async get(sql, ...params) {
      await waitGate(inTx);
      return sqliteRaw().prepare(sql).get(...normParams(params));
    },
    async all(sql, ...params) {
      await waitGate(inTx);
      return sqliteRaw().prepare(sql).all(...normParams(params));
    },
    async run(sql, ...params) {
      await waitGate(inTx);
      return sqliteRaw().prepare(sql).run(...normParams(params));
    },
    async exec(sql) {
      await waitGate(inTx);
      sqliteRaw().exec(sql);
    },
  };
}

// ---------------------------------------------------------------- public API

const sqliteDb = sqliteApi(false);

const db = {
  get dialect() {
    return usePg() ? 'postgres' : 'sqlite';
  },
  get isPostgres() {
    return usePg();
  },
  get: (sql, ...p) => (usePg() ? pgApi(pgPool()).get(sql, ...p) : sqliteDb.get(sql, ...p)),
  all: (sql, ...p) => (usePg() ? pgApi(pgPool()).all(sql, ...p) : sqliteDb.all(sql, ...p)),
  run: (sql, ...p) => (usePg() ? pgApi(pgPool()).run(sql, ...p) : sqliteDb.run(sql, ...p)),
  exec: (sql) => (usePg() ? pgApi(pgPool()).exec(sql) : sqliteDb.exec(sql)),

  /** Run fn(t) as one transaction: everything is saved, or nothing is. */
  async tx(fn) {
    if (usePg()) {
      const client = await pgPool().connect();
      try {
        await client.query('BEGIN');
        const result = await fn(pgApi(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          /* connection lost */
        }
        throw err;
      } finally {
        client.release();
      }
    }
    while (sqliteTxGate) await sqliteTxGate;
    let open;
    sqliteTxGate = new Promise((r) => {
      open = r;
    });
    const raw = sqliteRaw();
    try {
      raw.begin();
      try {
        const result = await fn(sqliteApi(true));
        raw.commit();
        return result;
      } catch (err) {
        raw.rollback();
        throw err;
      }
    } finally {
      sqliteTxGate = null;
      open();
    }
  },

  /** SQLite: write pending changes to the file now. PostgreSQL: nothing to do. */
  async flush() {
    if (!usePg()) await require('./init').flushDb();
  },

  /** For SELECT … FOR UPDATE: locks the rows on PostgreSQL; SQLite needs no lock (one writer). */
  get forUpdate() {
    return usePg() ? ' FOR UPDATE' : '';
  },
};

async function closeDb() {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

module.exports = { db, toPg, ddlToPg, usePg, pgPool, pgSchema, closeDb };
