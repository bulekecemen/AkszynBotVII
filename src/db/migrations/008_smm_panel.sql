-- Order panel SMM (Pusat Panel) untuk pelacakan ID order dari bot.
CREATE TABLE IF NOT EXISTS smm_panel_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER,
  panel_order_id TEXT,
  type TEXT NOT NULL DEFAULT 'default',
  service_id TEXT NOT NULL,
  target TEXT NOT NULL,
  username TEXT,
  quantity REAL,
  comment TEXT,
  panel_charge REAL,
  panel_status TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_smm_panel_orders_user ON smm_panel_orders(telegram_id, created_at);
CREATE INDEX IF NOT EXISTS idx_smm_panel_orders_panel_id ON smm_panel_orders(panel_order_id);
