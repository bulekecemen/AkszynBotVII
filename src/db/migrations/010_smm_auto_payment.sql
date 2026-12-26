-- Pembayaran otomatis (QRIS SekaliPay) untuk order Jasa sosmed.
CREATE TABLE IF NOT EXISTS smm_auto_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL,
  user_id INTEGER,
  ref TEXT NOT NULL UNIQUE,
  provider_invoice TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  bill_amount INTEGER NOT NULL DEFAULT 0,
  channel TEXT,
  channel_name TEXT,
  qr_link TEXT,
  qr_string TEXT,
  payment_link TEXT,
  payment_links TEXT,
  virtual_account TEXT,
  payload TEXT NOT NULL,
  service_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  panel_order_id TEXT,
  refund_note TEXT,
  expires_at TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_smm_auto_payments_status ON smm_auto_payments(status, created_at);
CREATE INDEX IF NOT EXISTS idx_smm_auto_payments_user ON smm_auto_payments(telegram_id, created_at);
