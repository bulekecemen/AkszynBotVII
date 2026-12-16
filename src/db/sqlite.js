// Pemuat driver SQLite.
// Utama: better-sqlite3 (modul native). Bila modul native tidak tersedia
// (mis. Termux/Android tanpa binary prebuilt), otomatis pakai node:sqlite
// bawaan Node (22.13+ tanpa flag; backup() butuh 22.16+) dengan pembungkus
// API yang mirip better-sqlite3.
import { createRequire } from 'node:module';
import { config } from '../config.js';

const require = createRequire(import.meta.url);

let nodeSqlite;
let nodeSqliteLoaded = false;

function loadBetterSqlite() {
  if (config.sqliteDriver === 'node') return null;
  try {
    const mod = require('better-sqlite3');
    const BetterSqlite = mod.default || mod;
    // better-sqlite3 memuat binding native saat konstruksi, bukan saat require().
    // Coba buka DB memori agar binding yang hilang/rusak terdeteksi di sini.
    const probe = new BetterSqlite(':memory:');
    probe.close();
    return BetterSqlite;
  } catch {
    return null;
  }
}

function loadNodeSqlite() {
  if (!nodeSqliteLoaded) {
    nodeSqliteLoaded = true;
    try {
      nodeSqlite = require('node:sqlite');
    } catch {
      nodeSqlite = null;
    }
  }
  return nodeSqlite;
}

function normalizeParams(params) {
  return params.map((v) => {
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v === undefined) return null;
    return v;
  });
}

function wrapStatement(stmt) {
  return {
    run: (...params) => stmt.run(...normalizeParams(params)),
    get: (...params) => stmt.get(...normalizeParams(params)),
    all: (...params) => stmt.all(...normalizeParams(params)),
  };
}

class NodeSqliteCompat {
  constructor(filename, options = {}) {
    const { DatabaseSync } = loadNodeSqlite();
    this._db = options.readonly ? new DatabaseSync(filename, { readOnly: true }) : new DatabaseSync(filename);
    this._depth = 0;
    this._stmts = new Map();
  }

  prepare(sql) {
    let stmt = this._stmts.get(sql);
    if (!stmt) {
      stmt = wrapStatement(this._db.prepare(sql));
      this._stmts.set(sql, stmt);
    }
    return stmt;
  }

  exec(sql) {
    this._db.exec(sql);
    return this;
  }

  pragma(expr) {
    return this._db.prepare(`PRAGMA ${expr}`).all();
  }

  transaction(fn) {
    return (...args) => {
      const nested = this._depth > 0;
      const savepoint = `sp_${this._depth}`;
      this._db.exec(nested ? `SAVEPOINT ${savepoint}` : 'BEGIN');
      this._depth += 1;
      try {
        const result = fn(...args);
        if (result && typeof result.then === 'function') {
          throw new Error('Fungsi transaksi SQLite harus sinkron (tidak boleh async).');
        }
        this._db.exec(nested ? `RELEASE ${savepoint}` : 'COMMIT');
        return result;
      } catch (err) {
        try {
          this._db.exec(nested ? `ROLLBACK TO ${savepoint}; RELEASE ${savepoint}` : 'ROLLBACK');
        } catch {
          /* transaksi sudah tidak aktif */
        }
        throw err;
      } finally {
        this._depth -= 1;
      }
    };
  }

  async backup(destination) {
    const { backup } = loadNodeSqlite();
    if (typeof backup !== 'function') {
      throw new Error('backup() node:sqlite butuh Node 22.16+ (atau 23.8+).');
    }
    await backup(this._db, destination);
  }

  close() {
    this._stmts.clear();
    this._db.close();
  }
}

export function openDatabase(filename, options = {}) {
  const BetterSqlite = loadBetterSqlite();
  if (BetterSqlite) return new BetterSqlite(filename, options);
  if (loadNodeSqlite()) {
    if (!NodeSqliteCompat._announced) {
      console.warn('[db] better-sqlite3 tidak tersedia, memakai node:sqlite bawaan Node.');
      NodeSqliteCompat._announced = true;
    }
    return new NodeSqliteCompat(filename, options);
  }
  if (config.sqliteDriver === 'node') {
    throw new Error(
      'SQLITE_DRIVER=node dipaksa, tetapi node:sqlite tidak tersedia. Butuh Node 22.13+ ' +
        '(tanpa flag) atau Node 22.5+ dengan --experimental-sqlite.',
    );
  }
  throw new Error(
    'Driver SQLite tidak tersedia: better-sqlite3 gagal dimuat dan node:sqlite butuh Node 22.13+ ' +
      '(backup butuh Node 22.16+). Pasang ulang better-sqlite3 (npm rebuild better-sqlite3) atau pakai Node 22.16+.',
  );
}
