-- 004_engagement.sql : poin member, invoice QRIS order, spin harian, approval testimoni

ALTER TABLE users ADD COLUMN points INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN invoice_ref TEXT;
ALTER TABLE orders ADD COLUMN expires_at TEXT;
ALTER TABLE reviews ADD COLUMN approved INTEGER DEFAULT 0;
ALTER TABLE reviews ADD COLUMN posted_at TEXT;

CREATE TABLE IF NOT EXISTS spin_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  prize_type TEXT NOT NULL,
  prize_value INTEGER DEFAULT 0,
  prize_label TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_spin_user ON spin_history(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_invoice_ref ON orders(invoice_ref);
