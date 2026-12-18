-- 007_skp.sql : tabel khusus alur katalog SekaliPay (skp_orders & skp_topups).
-- Tabel lama orders/topups tetap ada dan tetap dipakai fitur saldo user (isi saldo manual/otomatis).

CREATE TABLE IF NOT EXISTS skp_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  service_id INTEGER,
  service_name TEXT,
  destination TEXT,
  qty INTEGER DEFAULT 1,
  sell_amount INTEGER NOT NULL DEFAULT 0,
  cost_amount INTEGER NOT NULL DEFAULT 0,
  profit INTEGER NOT NULL DEFAULT 0,
  discount_amount INTEGER DEFAULT 0,
  payment_method TEXT,
  refund_type TEXT,
  status TEXT NOT NULL DEFAULT 'waiting_payment',
  provider_ref TEXT,
  fallback_used INTEGER DEFAULT 0,
  receipt_file_id TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT,
  completed_at TEXT,
  note TEXT,
  chat_id INTEGER,
  message_id INTEGER,
  unique_amount INTEGER,
  voucher_code TEXT,
  flow_data TEXT DEFAULT '{}',
  provider_status TEXT,
  error TEXT,
  invoice_ref TEXT,
  expires_at TEXT,
  provider_invoice TEXT,
  payment_amount INTEGER,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS skp_topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES skp_orders(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  ref TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL DEFAULT 'channel',
  channel TEXT,
  channel_name TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  unique_amount INTEGER,
  price INTEGER,
  provider_invoice TEXT,
  qr_link TEXT,
  qr_string TEXT,
  payment_link TEXT,
  payment_links TEXT DEFAULT '[]',
  virtual_account TEXT,
  status TEXT NOT NULL DEFAULT 'waiting_payment',
  proof_file_id TEXT,
  note TEXT,
  expires_at TEXT,
  paid_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_skp_orders_user_status_created ON skp_orders(user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_skp_orders_status ON skp_orders(status);
CREATE INDEX IF NOT EXISTS idx_skp_orders_invoice_ref ON skp_orders(invoice_ref);
CREATE INDEX IF NOT EXISTS idx_skp_topups_order ON skp_topups(order_id, status);
CREATE INDEX IF NOT EXISTS idx_skp_topups_status ON skp_topups(status, created_at);
CREATE INDEX IF NOT EXISTS idx_skp_topups_user ON skp_topups(user_id, created_at);

-- Salin order lama agar riwayat & order berjalan tidak hilang.
INSERT INTO skp_orders (
  id, code, user_id, service_id, service_name, destination, qty, sell_amount, cost_amount, profit,
  discount_amount, payment_method, refund_type, status, provider_ref, fallback_used, receipt_file_id,
  created_at, paid_at, completed_at, note, chat_id, message_id, unique_amount, voucher_code,
  flow_data, provider_status, error, invoice_ref, expires_at, provider_invoice, payment_amount, updated_at
)
SELECT
  id, code, user_id, service_id, service_name, destination, qty, sell_amount, cost_amount, profit,
  discount_amount, payment_method, refund_type,
  CASE status
    WHEN 'awaiting_payment' THEN 'waiting_payment'
    WHEN 'awaiting_confirmation' THEN 'waiting_confirmation'
    WHEN 'processing' THEN CASE WHEN provider_status = 'submit_failed' THEN 'submit_failed' ELSE status END
    ELSE status
  END,
  provider_ref, fallback_used, receipt_file_id,
  created_at, paid_at, completed_at, note, chat_id, message_id, unique_amount, voucher_code,
  flow_data, provider_status, error, invoice_ref, expires_at, provider_invoice, payment_amount, updated_at
FROM orders
WHERE id NOT IN (SELECT id FROM skp_orders);

-- Salin tagihan QRIS order lama yang masih menunggu pembayaran ke skp_topups.
INSERT INTO skp_topups (order_id, user_id, ref, method, channel, amount, unique_amount, provider_invoice, status, expires_at, created_at, updated_at)
SELECT o.id, o.user_id, o.invoice_ref, 'channel', 'qris', o.sell_amount,
  COALESCE(o.payment_amount, o.unique_amount, o.sell_amount), o.provider_invoice,
  'waiting_payment', o.expires_at, o.created_at, o.updated_at
FROM skp_orders o
WHERE o.invoice_ref IS NOT NULL
  AND o.payment_method = 'qris'
  AND o.status = 'waiting_payment'
  AND NOT EXISTS (SELECT 1 FROM skp_topups t WHERE t.ref = o.invoice_ref);
