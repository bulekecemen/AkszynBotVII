//! Akses SQLite bersama (DB_PATH sama dengan bot Node). Worker tidak mengubah saldo user.

use rusqlite::{params, Connection, OptionalExtension};

#[derive(Debug, Clone)]
pub struct Job {
    pub id: i64,
    pub order_id: String,
    pub provider_code: String,
    pub destination: String,
    pub qty: i64,
    pub attempts: i64,
    pub idempotency_key: String,
}

pub fn open(path: &str) -> Connection {
    let conn = Connection::open(path).expect("gagal membuka DB");
    conn.execute_batch(
        "PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
         CREATE TABLE IF NOT EXISTS provider_jobs (
           id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, provider_code TEXT NOT NULL,
           destination TEXT, qty INTEGER DEFAULT 1, sell_amount INTEGER DEFAULT 0, cost_amount INTEGER DEFAULT 0,
           status TEXT NOT NULL DEFAULT 'pending', provider_ref TEXT, attempts INTEGER DEFAULT 0,
           idempotency_key TEXT UNIQUE, last_error TEXT,
           created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
         CREATE TABLE IF NOT EXISTS deposit_snapshots (
           id INTEGER PRIMARY KEY AUTOINCREMENT, provider_code TEXT DEFAULT 'sekalipay', balance INTEGER NOT NULL,
           created_at TEXT DEFAULT CURRENT_TIMESTAMP);
         CREATE TABLE IF NOT EXISTS deposit_logs (
           id INTEGER PRIMARY KEY AUTOINCREMENT, provider_code TEXT DEFAULT 'sekalipay', balance INTEGER NOT NULL,
           snapshot_type TEXT DEFAULT 'sync', note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
         CREATE TABLE IF NOT EXISTS worker_heartbeat (
           worker_id TEXT PRIMARY KEY, last_beat TEXT, version TEXT);
         CREATE TABLE IF NOT EXISTS provider_events (
           id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT DEFAULT 'sekalipay', event TEXT,
           raw_body TEXT, signature_valid INTEGER DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);",
    )
    .expect("gagal menyiapkan tabel");
    conn
}

pub fn heartbeat(conn: &Connection, worker_id: &str, version: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO worker_heartbeat (worker_id, last_beat, version) VALUES (?1, datetime('now'), ?2)
         ON CONFLICT(worker_id) DO UPDATE SET last_beat = excluded.last_beat, version = excluded.version",
        params![worker_id, version],
    )?;
    Ok(())
}

pub fn save_deposit(conn: &Connection, balance: i64) -> rusqlite::Result<()> {
    conn.execute("INSERT INTO deposit_logs (provider_code, balance, snapshot_type, note) VALUES ('sekalipay', ?1, 'worker', 'rust worker')", params![balance])?;
    conn.execute("INSERT INTO deposit_snapshots (provider_code, balance) VALUES ('sekalipay', ?1)", params![balance])?;
    Ok(())
}

/// Klaim satu job pending secara atomik (transaksi DB): status -> running.
pub fn claim_job(conn: &mut Connection) -> rusqlite::Result<Option<Job>> {
    let tx = conn.transaction()?;
    let row = tx
        .query_row(
            "SELECT id, order_id, provider_code, COALESCE(destination,''), qty, attempts, COALESCE(idempotency_key,'')
             FROM provider_jobs WHERE status = 'pending' ORDER BY id ASC LIMIT 1",
            [],
            |r| {
                Ok(Job {
                    id: r.get(0)?,
                    order_id: r.get(1)?,
                    provider_code: r.get(2)?,
                    destination: r.get(3)?,
                    qty: r.get(4)?,
                    attempts: r.get(5)?,
                    idempotency_key: r.get(6)?,
                })
            },
        )
        .optional()?;
    if let Some(job) = row {
        tx.execute("UPDATE provider_jobs SET status='running', attempts=attempts+1, updated_at=datetime('now') WHERE id=?1", params![job.id])?;
        tx.commit()?;
        return Ok(Some(job));
    }
    tx.commit()?;
    Ok(None)
}

/// Saldo reseller kurang: job ditahan (bukan gagal) agar Node menandai order submit_failed
/// dan mengirim ulang dengan ref_id yang sama saat saldo cukup. Attempts di-reset.
pub fn mark_waiting_balance(conn: &Connection, id: i64, error: &str) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE provider_jobs SET status='waiting_balance', attempts=0, last_error=?2, updated_at=datetime('now') WHERE id=?1",
        params![id, error],
    )?;
    Ok(())
}

pub fn mark_job(conn: &Connection, id: i64, status: &str, provider_ref: Option<&str>, error: Option<&str>) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE provider_jobs SET status=?2, provider_ref=COALESCE(?3, provider_ref), last_error=?4, updated_at=datetime('now') WHERE id=?1",
        params![id, status, provider_ref, error],
    )?;
    Ok(())
}
