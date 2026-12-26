import { getDb, nowIso } from './index.js';

/** Satu order Jasa sosmed milik user (per telegram_id). */
export function getSmmPendingDeposit(id) {
  return getDb().prepare('SELECT * FROM smm_pending_deposits WHERE id = ?').get(Number(id)) || null;
}

export function getActiveSmmPendingDepositByTelegram(telegramId) {
  return (
    getDb()
      .prepare(
        "SELECT * FROM smm_pending_deposits WHERE telegram_id = ? AND status IN ('pending','processing') ORDER BY id DESC LIMIT 1",
      )
      .get(Number(telegramId) || 0) || null
  );
}

export function listSmmPendingDepositsByUser(userId, statuses = ['pending']) {
  const marks = statuses.map(() => '?').join(', ');
  return getDb()
    .prepare(`SELECT * FROM smm_pending_deposits WHERE user_id = ? AND status IN (${marks}) ORDER BY id ASC`)
    .all(Number(userId) || 0, ...statuses);
}

export function createSmmPendingDeposit({
  telegramId,
  userId,
  payload,
  serviceId,
  serviceName,
  quantity,
  type = 'default',
  amount,
}) {
  const now = nowIso();
  const info = getDb()
    .prepare(
      `INSERT INTO smm_pending_deposits (
        telegram_id, user_id, payload, service_id, service_name, quantity, type, amount, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .run(
      Number(telegramId) || 0,
      Number(userId) || 0,
      String(payload),
      serviceId === undefined || serviceId === null ? null : String(serviceId),
      serviceName ? String(serviceName) : null,
      quantity === undefined || quantity === null ? null : Number(quantity),
      type === 'comments' ? 'comments' : 'default',
      Math.max(0, Math.trunc(Number(amount) || 0)),
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

const ALLOWED = ['status', 'panel_order_id', 'refund_note', 'amount'];

export function updateSmmPendingDeposit(id, patch = {}) {
  const cols = [];
  const values = [];
  for (const key of ALLOWED) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (!cols.length) return getSmmPendingDeposit(id);
  cols.push('updated_at = ?');
  values.push(nowIso(), Number(id));
  getDb().prepare(`UPDATE smm_pending_deposits SET ${cols.join(', ')} WHERE id = ?`).run(...values);
  return getSmmPendingDeposit(id);
}

/** Klaim atomik: pending -> processing. Mengembalikan true hanya untuk satu pemanggil. */
export function claimSmmPendingDeposit(id) {
  const info = getDb()
    .prepare("UPDATE smm_pending_deposits SET status = 'processing', updated_at = ? WHERE id = ? AND status = 'pending'")
    .run(nowIso(), Number(id));
  return Number(info.changes) > 0;
}

export function cancelSmmPendingDepositsByTelegram(telegramId) {
  const info = getDb()
    .prepare(
      "UPDATE smm_pending_deposits SET status = 'cancelled', updated_at = ? WHERE telegram_id = ? AND status = 'pending'",
    )
    .run(nowIso(), Number(telegramId) || 0);
  return Number(info.changes) || 0;
}
