-- 002_provider.sql : tabel jalur provider (Node & Rust worker opsional)

CREATE TABLE IF NOT EXISTS provider_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  provider_code TEXT NOT NULL,
  destination TEXT,
  qty INTEGER DEFAULT 1,
  sell_amount INTEGER DEFAULT 0,
  cost_amount INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  provider_ref TEXT,
  attempts INTEGER DEFAULT 0,
  idempotency_key TEXT UNIQUE,
  last_error TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS provider_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT DEFAULT 'sekalipay',
  event TEXT,
  raw_body TEXT,
  signature_valid INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS deposit_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_code TEXT DEFAULT 'sekalipay',
  balance INTEGER NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS worker_heartbeat (
  worker_id TEXT PRIMARY KEY,
  last_beat TEXT,
  version TEXT
);

CREATE INDEX IF NOT EXISTS idx_provider_jobs_status ON provider_jobs(status, created_at);
CREATE INDEX IF NOT EXISTS idx_provider_jobs_order ON provider_jobs(order_id);
CREATE INDEX IF NOT EXISTS idx_provider_events_created ON provider_events(created_at);
