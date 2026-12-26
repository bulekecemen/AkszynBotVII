import { getDb, tx, nowIso } from '../db/index.js';
import { config } from '../config.js';
import { getSetting, getNumber } from '../db/settings.js';
import { creditBalance } from '../db/balance.js';
import { getUserById } from '../db/users.js';
import { logAdmin } from '../db/adminLog.js';
import { notifyAdmin, notifyUser } from './notify.js';
import { queueSmmPendingResume } from './smmPendingDeposit.js';
import { rupiah, escapeHtml } from '../ui/format.js';

const ALLOWED = ['status', 'proof_file_id', 'note', 'admin_id', 'paid_at', 'chat_id', 'message_id', 'invoice_ref', 'channel', 'method', 'unique_amount', 'expires_at', 'price', 'provider_invoice'];

export function getTopup(id) {
  return getDb().prepare('SELECT * FROM topups WHERE id = ?').get(Number(id)) || null;
}

export function updateTopup(id, patch) {
  const cols = [];
  const values = [];
  for (const key of ALLOWED) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (!cols.length) return getTopup(id);
  values.push(Number(id));
  getDb().prepare(`UPDATE topups SET ${cols.join(', ')} WHERE id = ?`).run(...values);
  return getTopup(id);
}

function randomSuffix() {
  return 1 + Math.floor(Math.random() * 899);
}

/** Nominal unik: base + suffix 3 digit agar bukti transfer bisa dicocokkan ke user. */
export function uniqueTopupAmount(base) {
  const db = getDb();
  for (let i = 0; i < 30; i += 1) {
    const value = base + randomSuffix();
    const clash =
      db.prepare("SELECT 1 FROM topups WHERE unique_amount = ? AND status IN ('awaiting_payment','waiting_manual')").get(value) ||
      db.prepare("SELECT 1 FROM skp_orders WHERE unique_amount = ? AND status IN ('waiting_payment','awaiting_payment','waiting_confirmation','awaiting_confirmation')").get(value) ||
      db.prepare("SELECT 1 FROM skp_topups WHERE unique_amount = ? AND status IN ('waiting_payment','waiting_confirmation')").get(value);
    if (!clash) return value;
  }
  return base + randomSuffix();
}

export function topupBonusFor(amount) {
  if (!config.topupBonusEnabled) return 0;
  const percent = getNumber('topup_bonus_percent', 0);
  if (percent <= 0) return 0;
  const minAmount = getNumber('topup_bonus_min', 0);
  const maxBonus = getNumber('topup_bonus_max', 0);
  if (amount < minAmount) return 0;
  let bonus = Math.round((amount * percent) / 100);
  if (maxBonus > 0) bonus = Math.min(bonus, maxBonus);
  return Math.max(0, bonus);
}

export function validateTopupAmount(amount) {
  const value = Number(amount);
  if (!Number.isInteger(value) || value <= 0) return { ok: false, reason: `Nominal harus bilangan bulat rupiah.` };
  if (value < config.topupMin) return { ok: false, reason: `Minimal isi saldo ${rupiah(config.topupMin)}.` };
  if (value > config.topupMax) return { ok: false, reason: `Maksimal isi saldo ${rupiah(config.topupMax)}.` };
  return { ok: true, value };
}

export function createManualTopup(user, amount) {
  const check = validateTopupAmount(amount);
  if (!check.ok) return check;
  const value = check.value;
  const uniqueAmount = uniqueTopupAmount(value);
  const expiresAt = new Date(Date.now() + config.topupTtlHours * 3600_000).toISOString();
  const info = getDb()
    .prepare(
      `INSERT INTO topups (user_id, amount, unique_amount, method, status, expires_at) VALUES (?, ?, ?, 'manual', 'awaiting_payment', ?)`,
    )
    .run(Number(user.id), value, uniqueAmount, expiresAt);
  return { ok: true, topup: getTopup(info.lastInsertRowid) };
}

export function markTopupTransfer(topupId, { forceNotify = false } = {}) {
  const topup = getTopup(topupId);
  if (!topup) return { ok: false, reason: 'Topup tidak ditemukan.' };
  if (!['awaiting_payment', 'waiting_manual', 'pending'].includes(topup.status)) {
    return { ok: false, reason: `Topup berstatus ${topup.status}.` };
  }
  const changed = topup.status === 'awaiting_payment';
  if (changed) updateTopup(topupId, { status: 'waiting_manual' });
  const fresh = getTopup(topupId);
  const user = getUserById(fresh.user_id);
  // Klik "Saya Sudah Transfer" berulang tidak mengirim notifikasi admin berulang.
  if (!changed && !forceNotify) return { ok: true, topup: fresh };
  const buttons = {
    inline_keyboard: [
      [
        { text: '✅ Konfirmasi Masuk', callback_data: `adm:tp:ok:${fresh.id}`, style: 'success' },
        { text: '❌ Tolak', callback_data: `adm:tp:no:${fresh.id}`, style: 'danger' },
      ],
    ],
  };
  notifyAdmin(
    `💰 <b>Konfirmasi Isi Saldo Manual</b>\n<blockquote>Topup: #${fresh.id}\nUser: ${escapeHtml(user?.first_name || '-')} (@${escapeHtml(user?.username || '-')})\nTelegram ID: <code>${user?.telegram_id || '-'}</code>\nNominal: ${rupiah(fresh.amount)}\nNominal unik: <b>${rupiah(fresh.unique_amount)}</b>${fresh.proof_file_id ? '\nBukti: terkirim' : '\nBukti: belum ada'}</blockquote>`,
    { reply_markup: buttons },
  ).catch(() => {});
  return { ok: true, topup: fresh };
}

export function attachTopupProof(topupId, fileId) {
  const topup = getTopup(topupId);
  if (!topup) return null;
  const patch = { proof_file_id: fileId };
  if (['awaiting_payment', 'waiting_manual', 'pending'].includes(topup.status)) patch.status = 'waiting_manual';
  updateTopup(topupId, patch);
  return getTopup(topupId);
}

/** Konfirmasi admin: saldo bertambah hanya setelah fungsi ini (idempoten). */
export function confirmTopup(adminId, topupId, note = '') {
  return tx(() => {
    const topup = getTopup(topupId);
    if (!topup) return { ok: false, reason: 'Topup tidak ditemukan.' };
    if (['confirmed', 'paid'].includes(topup.status)) return { ok: false, reason: 'Topup sudah dikonfirmasi sebelumnya.' };
    if (['rejected', 'expired'].includes(topup.status)) return { ok: false, reason: `Topup berstatus ${topup.status}.` };
    const bonus = topupBonusFor(topup.amount);
    creditBalance(topup.user_id, topup.amount, 'topup_manual', { topupId: topup.id, note: note || 'Isi saldo manual' });
    if (bonus > 0) creditBalance(topup.user_id, bonus, 'bonus', { topupId: topup.id, note: 'Bonus isi saldo' });
    updateTopup(topup.id, { status: 'confirmed', paid_at: nowIso(), admin_id: adminId, note: note || topup.note });
    logAdmin(adminId, 'topup_confirm', 'topup', topup.id, `${rupiah(topup.amount)}${bonus ? ` + bonus ${rupiah(bonus)}` : ''}`);
    const user = getUserById(topup.user_id);
    notifyUser(
      user?.telegram_id,
      `✅ <b>Isi saldo berhasil</b>\n<blockquote>Nominal: ${rupiah(topup.amount)}${bonus > 0 ? `\nBonus: ${rupiah(bonus)}` : ''}\nSaldo sekarang: ${rupiah((getUserById(topup.user_id)?.balance ?? 0))}</blockquote>`,
    ).catch(() => {});
    queueSmmPendingResume(topup.user_id);
    return { ok: true, topup: getTopup(topup.id), bonus };
  });
}

export function rejectTopup(adminId, topupId, reason = '') {
  const topup = getTopup(topupId);
  if (!topup) return { ok: false, reason: 'Topup tidak ditemukan.' };
  if (['confirmed', 'paid'].includes(topup.status)) return { ok: false, reason: 'Topup sudah dikonfirmasi.' };
  updateTopup(topupId, { status: 'rejected', admin_id: adminId, note: reason || null });
  logAdmin(adminId, 'topup_reject', 'topup', topupId, reason || '');
  const user = getUserById(topup.user_id);
  notifyUser(user?.telegram_id, `❌ <b>Isi saldo ditolak</b>\nTopup #${topup.id} (${rupiah(topup.amount)}) tidak dapat dikonfirmasi. Hubungi admin bila Anda sudah transfer.`).catch(() => {});
  return { ok: true };
}

export function creditAutoTopup(invoiceRef, amount, note = '') {
  return tx(() => {
    const db = getDb();
    const ref = String(invoiceRef || '');
    const topup = db
      .prepare('SELECT * FROM topups WHERE invoice_ref = ? OR provider_invoice = ? ORDER BY id DESC LIMIT 1')
      .get(ref, ref);
    if (!topup) return { ok: false, reason: 'Invoice tidak ditemukan.' };
    if (['confirmed', 'paid'].includes(topup.status)) return { ok: false, reason: 'Invoice sudah dikreditkan.' };
    // Saldo yang dikreditkan = price dari respons SekaliPay (bukan amount total bayar).
    const creditAmount = Number(topup.price) > 0 ? Number(topup.price) : Number(topup.amount) || Number(amount) || 0;
    const bonus = topupBonusFor(creditAmount);
    creditBalance(topup.user_id, creditAmount, 'topup_auto', { topupId: topup.id, note: note || 'Topup QRIS otomatis' });
    if (bonus > 0) creditBalance(topup.user_id, bonus, 'bonus', { topupId: topup.id, note: 'Bonus isi saldo' });
    updateTopup(topup.id, { status: 'paid', paid_at: nowIso() });
    const user = getUserById(topup.user_id);
    notifyUser(user?.telegram_id, `✅ <b>Saldo masuk otomatis</b>\nNominal: ${rupiah(creditAmount)}${bonus > 0 ? ` + bonus ${rupiah(bonus)}` : ''}`).catch(() => {});
    queueSmmPendingResume(topup.user_id);
    return { ok: true, topup: getTopup(topup.id) };
  });
}

export function pendingTopups() {
  return getDb()
    .prepare("SELECT t.*, u.telegram_id, u.username, u.first_name FROM topups t JOIN users u ON u.id = t.user_id WHERE t.status = 'waiting_manual' ORDER BY t.id ASC")
    .all();
}

export function listUserTopups(userId, limit = 5) {
  return getDb().prepare('SELECT * FROM topups WHERE user_id = ? ORDER BY id DESC LIMIT ?').all(Number(userId), limit);
}

/** Job sweep: topup kedaluwarsa diubah expired + notifikasi ke user. */
export function expireTopups() {
  const now = nowIso();
  const rows = getDb()
    .prepare("SELECT * FROM topups WHERE status IN ('awaiting_payment','waiting_manual','pending') AND expires_at IS NOT NULL AND expires_at < ?")
    .all(now);
  for (const row of rows) {
    updateTopup(row.id, { status: 'expired' });
    const user = getUserById(row.user_id);
    notifyUser(user?.telegram_id, `⌛ <b>Isi saldo kedaluwarsa</b>\nTopup #${row.id} (${rupiah(row.amount)}) sudah lewat batas waktu ${config.topupTtlHours} jam. Buat permintaan baru bila masih ingin mengisi saldo.`).catch(() => {});
  }
  return rows.length;
}

export function topupSettings() {
  return {
    min: config.topupMin,
    max: config.topupMax,
    ttlHours: config.topupTtlHours,
    bonusEnabled: config.topupBonusEnabled,
    bonusPercent: getNumber('topup_bonus_percent', 0),
    bonusMin: getNumber('topup_bonus_min', 0),
    bonusMax: getNumber('topup_bonus_max', 0),
  };
}
