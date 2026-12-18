//! Loop klaim & eksekusi provider_jobs. Worker tidak pernah menyentuh saldo user;
//! Node membaca status job (done/failed) lalu memfinalkan order + laba.

use crate::config::Config;
use crate::db;
use crate::notify;
use crate::sekali;
use rusqlite::Connection;

pub fn run_once(cfg: &Config, conn: &Connection, _version: &str) -> Result<bool, String> {
    let mut conn_mut = Connection::open(&cfg.db_path).map_err(|e| e.to_string())?;
    // Pakai koneksi baru per klaim agar transaksi tidak menahan koneksi heartbeat.
    conn_mut.busy_timeout(std::time::Duration::from_millis(5000)).ok();
    let job = match db::claim_job(&mut conn_mut).map_err(|e| e.to_string())? {
        Some(job) => job,
        None => {
            let _ = conn;
            return Ok(false);
        }
    };

    match sekali::submit_order(cfg, &job) {
        Ok((provider_ref, status)) => {
            let done = matches!(status.as_str(), "completed" | "complete" | "success" | "sukses" | "done" | "paid");
            if done {
                db::mark_job(&conn_mut, job.id, "done", Some(&provider_ref), None).map_err(|e| e.to_string())?;
            } else if matches!(status.as_str(), "failed" | "fail" | "gagal" | "canceled" | "cancelled") {
                db::mark_job(&conn_mut, job.id, "failed", Some(&provider_ref), Some("provider menolak pesanan")).map_err(|e| e.to_string())?;
            } else {
                // Masih diproses provider: simpan ref, jangan kirim ulang.
                db::mark_job(&conn_mut, job.id, "submitted", Some(&provider_ref), None).map_err(|e| e.to_string())?;
            }
            Ok(true)
        }
        Err(err) => {
            if err.contains("BALANCE_IS_INSUFFICIENT") {
                // Saldo reseller belum cukup: tahan job, jangan hitung sebagai gagal.
                // Node menandai order submit_failed lalu mengirim ulang dengan ref_id yang sama.
                db::mark_waiting_balance(&conn_mut, job.id, &err).map_err(|e| e.to_string())?;
            } else if job.attempts + 1 >= cfg.max_retries {
                db::mark_job(&conn_mut, job.id, "failed", None, Some(&err)).map_err(|e| e.to_string())?;
                notify::send_telegram(
                    cfg,
                    &format!(
                        "⚠️ <b>Rust worker: job gagal</b>\nOrder: <code>{}</code>\nError: {}",
                        job.order_id, err
                    ),
                );
            } else {
                // Kembali ke pending untuk dicoba lagi (backoff via jeda loop).
                db::mark_job(&conn_mut, job.id, "pending", None, Some(&err)).map_err(|e| e.to_string())?;
            }
            Ok(true)
        }
    }
}
