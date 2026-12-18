//! Klien provider SekaliPay untuk worker: cek deposit & submit order.
//! Idempotensi memakai ref_id = order_id dari Node (tidak pernah membuat transaksi ganda).

use crate::config::Config;
use crate::db::Job;
use serde_json::Value;
use std::time::Duration;

fn client(cfg: &Config) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(cfg.timeout_secs))
        .build()
        .map_err(|e| e.to_string())
}

pub fn check_balance(cfg: &Config) -> Result<i64, String> {
    if cfg.api_key.is_empty() {
        return Err("SEKALIPAY_API_KEY kosong".into());
    }
    let url = format!("{}/v1/balance", cfg.api_url);
    let res = client(cfg)?
        .get(url)
        .header("X-APIKEY", &cfg.api_key)
        .header("Accept", "application/json")
        .send()
        .map_err(|e| e.to_string())?;
    let json: Value = res.json().map_err(|e| e.to_string())?;
    let balance = json
        .pointer("/data/balance")
        .or_else(|| json.get("balance"))
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)))
        .ok_or_else(|| "respons balance tidak dikenali".to_string())?;
    Ok(balance)
}

/// Submit order ke POST /v1/trx. Mengembalikan (provider_ref, status).
pub fn submit_order(cfg: &Config, job: &Job) -> Result<(String, String), String> {
    if cfg.api_key.is_empty() {
        return Err("SEKALIPAY_API_KEY kosong".into());
    }
    let url = format!("{}/v1/trx", cfg.api_url);
    let body = serde_json::json!({
        "ref_id": job.order_id,
        "carts": [{
            "item_id": job.provider_code.parse::<i64>().unwrap_or(0),
            "quantity": job.qty.max(1),
            "note": job.destination,
        }]
    });
    let res = client(cfg)?
        .post(url)
        .header("X-APIKEY", &cfg.api_key)
        .header("Content-Type", "application/json")
        .json(&body)
        .send()
        .map_err(|e| e.to_string())?;
    let status_code = res.status();
    let json: Value = res.json().map_err(|e| e.to_string())?;
    if !status_code.is_success() {
        // Bentuk error SekaliPay: message = kode error, error = pesan (sama seperti klien Node).
        let code = json
            .get("message")
            .or_else(|| json.get("code"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let msg = json
            .get("error")
            .or_else(|| json.get("message"))
            .and_then(|v| v.as_str())
            .unwrap_or("provider gagal")
            .trim();
        let detail = if code.is_empty() || code == msg {
            msg.to_string()
        } else {
            format!("{code}: {msg}")
        };
        return Err(format!("HTTP {}: {}", status_code.as_u16(), detail));
    }
    let data = json.get("data").cloned().unwrap_or(json);
    let provider_ref = data
        .get("ref_id")
        .or_else(|| data.get("invoice"))
        .and_then(|v| v.as_str())
        .unwrap_or(&job.order_id)
        .to_string();
    let status = data
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("processing")
        .to_lowercase();
    Ok((provider_ref, status))
}
