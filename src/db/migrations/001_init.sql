-- 001_init.sql : skema inti bot (users, katalog, order, saldo, topup, log)

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT UNIQUE,
  name TEXT NOT NULL,
  icon TEXT DEFAULT '',
  sort_order INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER REFERENCES categories(id),
  provider_code TEXT,
  fallback_provider_code TEXT,
  name TEXT NOT NULL,
  product_name TEXT DEFAULT '',
  unit TEXT DEFAULT 'item',
  cost_amount INTEGER DEFAULT 0,
  fallback_cost_amount INTEGER DEFAULT 0,
  markup_mode TEXT DEFAULT 'percent',
  markup_value INTEGER DEFAULT 0,
  sell_amount INTEGER DEFAULT 0,
  min_qty INTEGER DEFAULT 1,
  max_qty INTEGER DEFAULT 100000,
  stock_status TEXT DEFAULT 'ready',
  stock INTEGER,
  active INTEGER DEFAULT 1,
  detail_label TEXT,
  manual INTEGER DEFAULT 0,
  meta TEXT DEFAULT '{}',
  sort_order INTEGER DEFAULT 0,
  last_synced_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_id INTEGER NOT NULL UNIQUE,
  username TEXT,
  first_name TEXT,
  balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0),
  lang TEXT DEFAULT 'id',
  verified_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS balance_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  type TEXT NOT NULL,
  note TEXT,
  order_id TEXT,
  topup_id INTEGER,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS orders (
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
  status TEXT NOT NULL DEFAULT 'draft',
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
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS topups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount INTEGER NOT NULL,
  unique_amount INTEGER,
  method TEXT DEFAULT 'manual',
  channel TEXT,
  invoice_ref TEXT,
  status TEXT NOT NULL DEFAULT 'awaiting_payment',
  proof_file_id TEXT,
  note TEXT,
  admin_id INTEGER,
  chat_id INTEGER,
  message_id INTEGER,
  expires_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  paid_at TEXT
);

CREATE TABLE IF NOT EXISTS admin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  note TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS deposit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_code TEXT DEFAULT 'sekalipay',
  balance INTEGER NOT NULL,
  snapshot_type TEXT DEFAULT 'sync',
  note TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS deposit_holds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  provider_code TEXT DEFAULT 'sekalipay',
  amount INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'reserved',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_orders_user_status_created ON orders(user_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS idx_balance_tx_user_created ON balance_transactions(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_topups_status_created ON topups(status, created_at);
CREATE INDEX IF NOT EXISTS idx_services_active_category ON services(active, category_id);
CREATE INDEX IF NOT EXISTS idx_deposit_holds_order ON deposit_holds(order_id);
CREATE INDEX IF NOT EXISTS idx_admin_logs_created ON admin_logs(created_at);
