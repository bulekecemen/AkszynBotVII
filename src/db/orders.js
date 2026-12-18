import { getDb, nowIso } from './index.js';

// Status "menunggu pembayaran" pada alur SekaliPay adalah waiting_payment.
// awaiting_payment masih diterima sebagai status lama (data sebelum migrasi 007).
export const WAITING_PAYMENT = ['waiting_payment', 'awaiting_payment'];
export const WAITING_CONFIRMATION = ['waiting_confirmation', 'awaiting_confirmation'];

const ALLOWED = [
  'service_id', 'service_name', 'destination', 'qty', 'sell_amount', 'cost_amount', 'profit', 'discount_amount',
  'payment_method', 'refund_type', 'status', 'provider_ref', 'fallback_used', 'receipt_file_id', 'paid_at',
  'completed_at', 'note', 'chat_id', 'message_id', 'unique_amount', 'voucher_code', 'flow_data',
  'provider_status', 'error', 'updated_at', 'invoice_ref', 'expires_at', 'provider_invoice', 'payment_amount',
];

export function createOrder(data) {
  const db = getDb();
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO skp_orders (code, user_id, service_id, service_name, destination, qty, sell_amount, cost_amount, profit,
        discount_amount, payment_method, status, unique_amount, voucher_code, flow_data, note, chat_id, message_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      data.code, data.userId, data.serviceId ?? null, data.serviceName || '', data.destination || '', data.qty || 1,
      data.sellAmount || 0, data.costAmount || 0, data.discountAmount || 0, data.paymentMethod || null,
      data.status || 'waiting_payment', data.uniqueAmount ?? null, data.voucherCode || null,
      JSON.stringify(data.flowData || {}), data.note || null, data.chatId || null, data.messageId || null, now, now,
    );
  return getOrder(Number(info.lastInsertRowid));
}

export function getOrder(id) {
  const row = getDb().prepare('SELECT * FROM skp_orders WHERE id = ?').get(Number(id));
  return row ? withFlow(row) : null;
}

export function getOrderByCode(code) {
  const row = getDb().prepare('SELECT * FROM skp_orders WHERE code = ?').get(String(code));
  return row ? withFlow(row) : null;
}

export function getOrderByInvoiceRef(ref) {
  const key = String(ref || '');
  if (!key) return null;
  const row = getDb()
    .prepare('SELECT * FROM skp_orders WHERE invoice_ref = ? OR provider_invoice = ? ORDER BY id DESC LIMIT 1')
    .get(key, key);
  return row ? withFlow(row) : null;
}

export function getOrderByProviderRef(ref) {
  const row = getDb().prepare('SELECT * FROM skp_orders WHERE provider_ref = ?').get(String(ref));
  return row ? withFlow(row) : null;
}

function withFlow(row) {
  let flow = {};
  try {
    flow = row.flow_data ? JSON.parse(row.flow_data) : {};
  } catch {
    flow = {};
  }
  return { ...row, flowData: flow };
}

export function updateOrder(id, patch) {
  const cols = [];
  const values = [];
  for (const key of ALLOWED) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(key === 'flow_data' && typeof patch[key] === 'object' ? JSON.stringify(patch[key]) : patch[key]);
    }
  }
  if (!cols.length) return getOrder(id);
  cols.push('updated_at = ?');
  values.push(nowIso(), Number(id));
  getDb().prepare(`UPDATE skp_orders SET ${cols.join(', ')} WHERE id = ?`).run(...values);
  return getOrder(id);
}

export function listUserOrders(userId, limit = 10) {
  return getDb()
    .prepare('SELECT * FROM skp_orders WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(Number(userId), limit)
    .map(withFlow);
}

export function ordersByStatus(status, limit = 50) {
  return getDb()
    .prepare('SELECT * FROM skp_orders WHERE status = ? ORDER BY id ASC LIMIT ?')
    .all(String(status), limit)
    .map(withFlow);
}

export function unpaidOrders() {
  return getDb()
    .prepare("SELECT * FROM skp_orders WHERE status IN ('waiting_payment','awaiting_payment','waiting_confirmation','awaiting_confirmation') ORDER BY id ASC")
    .all()
    .map(withFlow);
}

export function recentOrders(limit = 10, fromIso = null, toIso = null) {
  const db = getDb();
  if (fromIso && toIso) {
    return db
      .prepare('SELECT * FROM skp_orders WHERE created_at >= ? AND created_at <= ? ORDER BY id DESC LIMIT ?')
      .all(fromIso, toIso, limit)
      .map(withFlow);
  }
  return db.prepare('SELECT * FROM skp_orders ORDER BY id DESC LIMIT ?').all(limit).map(withFlow);
}

export function orderStats(fromIso = null, toIso = null) {
  const db = getDb();
  const range = fromIso && toIso ? ' AND created_at >= ? AND created_at <= ?' : '';
  const args = fromIso && toIso ? [fromIso, toIso] : [];
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS total,
        SUM(CASE WHEN status IN ('completed','processing','awaiting_provider','submit_failed') THEN 1 ELSE 0 END) AS paid_count,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN sell_amount ELSE 0 END), 0) AS omzet,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN cost_amount ELSE 0 END), 0) AS modal,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN profit ELSE 0 END), 0) AS laba,
        COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
       FROM skp_orders WHERE 1 = 1${range}`,
    )
    .get(...args);
  return totals;
}

export function topProducts(limit = 5, fromIso = null, toIso = null) {
  const range = fromIso && toIso ? ' AND created_at >= ? AND created_at <= ?' : '';
  const args = fromIso && toIso ? [fromIso, toIso, limit] : [limit];
  return getDb()
    .prepare(
      `SELECT service_name, SUM(qty) AS qty, COUNT(*) AS orders, SUM(sell_amount) AS omzet
       FROM skp_orders WHERE status = 'completed'${range}
       GROUP BY service_name ORDER BY qty DESC LIMIT ?`,
    )
    .all(...args);
}

export function failedOrders(limit = 10) {
  return getDb()
    .prepare("SELECT * FROM skp_orders WHERE status = 'failed' ORDER BY id DESC LIMIT ?")
    .all(limit)
    .map(withFlow);
}

export function waitingBalanceOrders(limit = 10) {
  return getDb()
    .prepare("SELECT * FROM skp_orders WHERE status = 'submit_failed' OR (status = 'processing' AND provider_status IN ('submit_failed','waiting_balance')) ORDER BY id ASC LIMIT ?")
    .all(limit)
    .map(withFlow);
}

export function completedOrdersForUser(userId) {
  return getDb().prepare("SELECT * FROM skp_orders WHERE user_id = ? AND status = 'completed' ORDER BY id DESC").all(Number(userId)).map(withFlow);
}

export function allCompletedOrders() {
  return getDb().prepare("SELECT * FROM skp_orders WHERE status = 'completed' ORDER BY id DESC").all().map(withFlow);
}

export function countOrders() {
  return getDb().prepare('SELECT COUNT(*) AS n FROM skp_orders').get().n;
}
