//! Rust worker OPSIONAL untuk Topup Store Bot.
//! Node tetap pemilik saldo user & perhitungan laba; worker hanya:
//! cek deposit, klaim provider_jobs, submit order ke SekaliPay, dan heartbeat.
//! Jalankan hanya bila USE_RUST_WORKER=true di .env (default mati).

#[path = "config.rs"]
mod config;
#[path = "db.rs"]
mod db;
#[path = "notify.rs"]
mod notify;
#[path = "health.rs"]
mod health;
#[path = "webhook.rs"]
mod webhook;
#[path = "provider/sekali.rs"]
mod sekali;
#[path = "jobs/worker.rs"]
mod worker;

use std::thread;
use std::time::{Duration, Instant};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const WORKER_ID: &str = "rust-worker-1";

fn main() {
    dotenv::dotenv().ok();
    let cfg = config::Config::from_env();
    let conn = db::open(&cfg.db_path);
    println!("[rust-worker] db={} provider={} bind={}", cfg.db_path, cfg.api_url, cfg.bind_addr);

    health::start(&cfg.bind_addr, &cfg.db_path, VERSION);

    let mut last_deposit = Instant::now() - Duration::from_secs(600);
    loop {
        // Heartbeat agar Node tahu worker hidup (GET /health lokal untuk cek manual).
        if let Err(err) = db::heartbeat(&conn, WORKER_ID, VERSION) {
            eprintln!("[rust-worker] heartbeat gagal: {err}");
        }

        // Cek deposit SekaliPay berkala -> deposit_snapshots + deposit_logs.
        if last_deposit.elapsed() >= Duration::from_secs(60) {
            last_deposit = Instant::now();
            match sekali::check_balance(&cfg) {
                Ok(balance) => {
                    let _ = db::save_deposit(&conn, balance);
                    notify::check_low_deposit(&cfg, balance);
                    println!("[rust-worker] deposit={balance}");
                }
                Err(err) => eprintln!("[rust-worker] gagal cek deposit: {err}"),
            }
        }

        // Klaim & kirim job yang masih pending (tidak pernah mengirim ulang job submitted).
        match worker::run_once(&cfg, &conn, VERSION) {
            Ok(true) => continue,
            Ok(false) => {}
            Err(err) => eprintln!("[rust-worker] job error: {err}"),
        }

        thread::sleep(Duration::from_millis(cfg.poll_ms));
    }
}
