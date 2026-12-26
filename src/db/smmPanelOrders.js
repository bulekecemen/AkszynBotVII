import { getDb, nowIso } from './index.js';

/** Simpan ID order panel SMM ke database lokal agar bisa dilacak. */
export function recordSmmPanelOrder({
  telegramId,
  panelOrderId,
  type = 'default',
  serviceId,
  serviceName,
  target,
  username,
  quantity,
  comment,
  charge,
  totalPaid = 0,
  paymentStatus = 'free',
}) {
  const db = getDb();
  const now = nowIso();
  const numericCharge = charge === undefined || charge === null || charge === '' ? NaN : Number(charge);
  const numericPaid = Math.max(0, Math.trunc(Number(totalPaid) || 0));
  const info = db
    .prepare(
      `INSERT INTO smm_panel_orders (
        telegram_id, panel_order_id, type, service_id, service_name, target, username, quantity, comment,
        panel_charge, panel_status, total_paid, payment_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(telegramId) || null,
      panelOrderId ? String(panelOrderId) : null,
      type === 'comments' ? 'comments' : 'default',
      String(serviceId ?? ''),
      serviceName ? String(serviceName) : null,
      String(target ?? ''),
      username ? String(username) : null,
      quantity === undefined || quantity === null ? null : Number(quantity),
      comment === undefined || comment === null ? null : String(comment),
      Number.isFinite(numericCharge) ? numericCharge : null,
      'submitted',
      numericPaid,
      paymentStatus === 'paid' ? 'paid' : 'free',
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

/** Perbarui status panel terakhir untuk order yang sudah tersimpan. */
export function updateSmmPanelOrderStatus(panelOrderId, status) {
  if (!panelOrderId) return 0;
  const info = getDb()
    .prepare('UPDATE smm_panel_orders SET panel_status = ?, updated_at = ? WHERE panel_order_id = ?')
    .run(status === undefined || status === null ? null : String(status), nowIso(), String(panelOrderId));
  return Number(info.changes) || 0;
}

/** Riwayat order panel SMM milik satu user. */
export function listSmmPanelOrders(telegramId, limit = 10) {
  return getDb()
    .prepare('SELECT * FROM smm_panel_orders WHERE telegram_id = ? ORDER BY id DESC LIMIT ?')
    .all(Number(telegramId) || 0, Math.max(1, Number(limit) || 10));
}
