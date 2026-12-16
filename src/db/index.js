import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './sqlite.js';
import { config } from '../config.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(HERE, 'migrations');

let instance = null;

function open() {
  const file = path.resolve(config.dbPath);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDatabase(file);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    runMigrations(db);
    return db;
  } catch (err) {
    try {
      db.close();
    } catch {
      /* sudah tertutup */
    }
    throw err;
  }
}

export function runMigrations(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT DEFAULT CURRENT_TIMESTAMP
  )`);
  const applied = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    const apply = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(file);
    });
    apply();
    console.log(`[db] migrasi diterapkan: ${file}`);
  }
}

export function getDb() {
  if (!instance) instance = open();
  return instance;
}

/** Jalankan fungsi di dalam satu transaksi DB. */
export function tx(fn) {
  const db = getDb();
  return db.transaction(fn)();
}

export function closeDb() {
  if (!instance) return;
  try {
    instance.close();
  } catch {
    /* sudah tertutup */
  }
  instance = null;
}

export function integrityCheck(db = getDb()) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  const value = rows?.[0]?.integrity_check ?? Object.values(rows?.[0] || {})[0];
  return String(value).toLowerCase() === 'ok';
}

/** Backup DB ke file tujuan memakai API backup SQLite. */
export async function backupTo(destination) {
  const db = getDb();
  fs.mkdirSync(path.dirname(path.resolve(destination)), { recursive: true });
  await db.backup(destination);
  return destination;
}

export function nowIso() {
  return new Date().toISOString();
}
