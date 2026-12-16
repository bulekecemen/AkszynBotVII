//! Konfigurasi worker dari environment (dibaca dari .env yang sama dengan bot Node).

#[derive(Clone, Debug)]
pub struct Config {
    pub db_path: String,
    pub api_url: String,
    pub api_key: String,
    pub bot_token: String,
    pub admin_group_id: String,
    pub deposit_min_alert: i64,
    pub bind_addr: String,
    pub timeout_secs: u64,
    pub max_retries: i64,
    pub poll_ms: u64,
}

fn env(key: &str, default: &str) -> String {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_string())
}

impl Config {
    pub fn from_env() -> Self {
        let api_url = env("SEKALIPAY_API_URL", "https://sekalipay.com/api");
        let api_url = env("SEKALIPAY_BASE_URL", &api_url).trim_end_matches('/').to_string();
        Config {
            db_path: env("DB_PATH", "data/bot.db"),
            api_url,
            api_key: env("SEKALIPAY_API_KEY", ""),
            bot_token: env("BOT_TOKEN", ""),
            admin_group_id: env("ADMIN_GROUP_ID", ""),
            deposit_min_alert: env("DEPOSIT_MIN_ALERT", "100000").parse().unwrap_or(100_000),
            bind_addr: env("RUST_BIND_ADDR", "127.0.0.1:8080"),
            timeout_secs: env("PROVIDER_TIMEOUT_SECS", "15").parse().unwrap_or(15),
            max_retries: env("MAX_RETRIES", "5").parse().unwrap_or(5),
            poll_ms: 2000,
        }
    }
}
