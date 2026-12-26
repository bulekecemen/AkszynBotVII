import { getDb, nowIso } from './index.js';

const ALLOWED = [
  'ref',
  'provider_invoice',
  'amount',
  'bill_amount',
  'channel',
  'channel_name',
  'qr_link',
  'qr_string',
  'payment_link',
  'payment_links',
  'virtual_account',
  'status',
  'panel_order_id',
  'refund_note',
  'expires_at',
  'paid_at',
];

export function getSmmAutoPayment(id) {
  return getDb().prepare('SELECT * FROM smm_auto_payments WHERE id = ?').get(Number(id)) || null;
}

export function getSmmAutoPaymentByRef(ref) {
  const text = String(ref ?? '').trim();
  if (!text) return null;
  return getDb()
    .prepare('SELECT * FROM smm_auto_payments WHERE ref = ? OR provider_invoice = ? ORDER BY id DESC LIMIT 1')
    .get(text, text) || null;
}

export function createSmmAutoPayment({
  telegramId,
  userId,
  ref,
  amount,
  billAmount,
  channel,
  channelName,
  payload,
  serviceName,
  expiresAt,
}) {
  const now = nowIso();
  const info = getDb()
    .prepare(
      `INSERT INTO smm_auto_payments (
        telegram_id, user_id, ref, amount, bill_amount, channel, channel_name, payload, service_name,
        status, expires_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(
      Number(telegramId) || 0,
      userId ? Number(userId) : null,
      String(ref),
      Math.max(0, Math.trunc(Number(amount) || 0)),
      Math.max(0, Math.trunc(Number(billAmount) || 0)),
      channel ? String(channel) : null,
      channelName ? String(channelName) : null,
      String(payload ?? '{}'),
      serviceName ? String(serviceName) : null,
      expiresAt || null,
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

export function updateSmmAutoPayment(id, patch) {
  const cols = [];
  const values = [];
  for (const key of ALLOWED) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (!cols.length) return getSmmAutoPayment(id);
  cols.push('updated_at = ?');
  values.push(nowIso());
  values.push(Number(id));
  getDb().prepare(`UPDATE smm_auto_payments SET ${cols.join(', ')} WHERE id = ?`).run(...values);
  return getSmmAutoPayment(id);
}

/** Klaim atomik: hanya satu proses yang boleh menjalankan order untuk satu tagihan. */
export function claimSmmAutoPayment(id) {
  const now = nowIso();
  const info = getDb()
    .prepare(
      `UPDATE smm_auto_payments SET status = 'processing', paid_at = COALESCE(paid_at, ?), updated_at = ?
       WHERE id = ? AND status IN ('pending', 'expired')`,
    )
    .run(now, now, Number(id));
  return Number(info.changes) === 1;
}
