//! Notifikasi Telegram sederhana dari worker (alert deposit rendah, error job).

use crate::config::Config;
use std::sync::atomic::{AtomicBool, Ordering};

static LOW_ALERTED: AtomicBool = AtomicBool::new(false);

pub fn send_telegram(cfg: &Config, text: &str) {
    if cfg.bot_token.is_empty() || cfg.admin_group_id.is_empty() {
        return;
    }
    let url = format!("https://api.telegram.org/bot{}/sendMessage", cfg.bot_token);
    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build();
    if let Ok(client) = client {
        let _ = client
            .post(url)
            .json(&serde_json::json!({
                "chat_id": cfg.admin_group_id,
                "text": text,
                "parse_mode": "HTML",
                "disable_web_page_preview": true
            }))
            .send();
    }
}

/// Alert sekali per penurunan saat deposit < DEPOSIT_MIN_ALERT.
pub fn check_low_deposit(cfg: &Config, balance: i64) {
    let low = cfg.deposit_min_alert > 0 && balance < cfg.deposit_min_alert;
    if low && !LOW_ALERTED.swap(true, Ordering::SeqCst) {
        send_telegram(
            cfg,
            &format!(
                "⚠️ <b>Deposit SekaliPay menipis (worker)</b>\nSisa deposit: Rp{}\nAmbang: Rp{}",
                balance, cfg.deposit_min_alert
            ),
        );
    } else if !low && LOW_ALERTED.swap(false, Ordering::SeqCst) {
        // reset agar alert berikutnya terkirim lagi saat turun kembali
    }
}
