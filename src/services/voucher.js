import { getDb, tx, nowIso } from '../db/index.js';
import { config } from '../config.js';

export function listVouchers() {
  return getDb().prepare('SELECT * FROM vouchers ORDER BY id DESC').all();
}

export function createVoucher({ code, discountMode = 'flat', discountValue = 0, maxUses = 0, expiresAt = null }) {
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return null;
  getDb()
    .prepare('INSERT INTO vouchers (code, discount_mode, discount_value, max_uses, expires_at, active) VALUES (?, ?, ?, ?, ?, 1)')
    .run(clean, discountMode === 'percent' ? 'percent' : 'flat', Math.max(0, Number(discountValue) || 0), Math.max(0, Number(maxUses) || 0), expiresAt || null);
  return getDb().prepare('SELECT * FROM vouchers WHERE code = ?').get(clean);
}

export function toggleVoucher(id, active) {
  getDb().prepare('UPDATE vouchers SET active = ? WHERE id = ?').run(active ? 1 : 0, Number(id));
}

export function deleteVoucher(id) {
  getDb().prepare('DELETE FROM vouchers WHERE id = ?').run(Number(id));
}

/** Validasi kode voucher untuk nominal order. */
export function validateVoucher(code, amount) {
  if (!config.voucherEnabled) return { ok: false, reason: 'Voucher tidak aktif.' };
  const clean = String(code || '').trim().toUpperCase();
  if (!clean) return { ok: false, reason: 'Kode voucher kosong.' };
  const voucher = getDb().prepare('SELECT * FROM vouchers WHERE code = ?').get(clean);
  if (!voucher || voucher.active !== 1) return { ok: false, reason: 'Kode voucher tidak ditemukan atau nonaktif.' };
  if (voucher.expires_at && new Date(voucher.expires_at).getTime() < Date.now()) return { ok: false, reason: 'Voucher sudah kedaluwarsa.' };
  if (voucher.max_uses > 0 && voucher.used_count >= voucher.max_uses) return { ok: false, reason: 'Kuota pemakaian voucher sudah habis.' };
  const total = Math.max(0, Math.trunc(Number(amount) || 0));
  let discount = 0;
  if (voucher.discount_mode === 'percent') discount = Math.round((total * Math.min(100, voucher.discount_value)) / 100);
  else discount = Math.min(total, voucher.discount_value);
  if (discount <= 0) return { ok: false, reason: 'Voucher tidak memberi potongan untuk order ini.' };
  return { ok: true, voucher, discount };
}

export function redeemVoucher(voucher, userId, orderCode) {
  if (!voucher) return;
  tx(() => {
    const db = getDb();
    db.prepare('INSERT INTO voucher_redemptions (voucher_id, user_id, order_id) VALUES (?, ?, ?)').run(voucher.id, userId, orderCode);
    db.prepare('UPDATE vouchers SET used_count = used_count + 1 WHERE id = ?').run(voucher.id);
  });
}
