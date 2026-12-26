-- Deposit saldo untuk order Jasa sosmed: order disimpan menunggu saldo masuk,
-- lalu diproses otomatis setelah topup otomatis/manual/admin menambah saldo user.
CREATE TABLE IF NOT EXISTS smm_pending_deposits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  payload TEXT NOT NULL,
  service_id TEXT,
  service_name TEXT,
  quantity INTEGER,
  type TEXT NOT NULL DEFAULT 'default',
  amount INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  panel_order_id TEXT,
  refund_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_smm_pending_deposits_user ON smm_pending_deposits(user_id, status);
CREATE INDEX IF NOT EXISTS idx_smm_pending_deposits_tg ON smm_pending_deposits(telegram_id, status);
