// Deposit saldo untuk order Jasa sosmed.
// Alur: order disimpan di smm_pending_deposits -> user isi saldo (otomatis QRIS,
// manual transfer, atau tambah saldo admin) -> saldo masuk -> order dibayar dari
// saldo dan dikirim ke panel otomatis.
import { getDb } from '../db/index.js';
import { buildConfiguredSmmPanelClient } from './smmPanelClient.js';
import { recordSmmPanelOrder } from '../db/smmPanelOrders.js';
import { creditBalance, debitBalance, getBalance } from '../db/balance.js';
import { notifyAdmin, notifyUser } from './notify.js';
import { escapeHtml, rupiah, truncate } from '../ui/format.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import {
  cancelSmmPendingDepositsByTelegram,
  claimSmmPendingDeposit,
  createSmmPendingDeposit,
  getActiveSmmPendingDepositByTelegram,
  getSmmPendingDeposit,
  listSmmPendingDepositsByUser,
  updateSmmPendingDeposit,
} from '../db/smmPendingDeposits.js';

/** Simpan order Jasa sosmed yang menunggu deposit saldo. */
export function createSmmPendingDepositOrder({ telegramId, userId, order, serviceName, quantity, amount, type }) {
  const total = Math.trunc(Number(amount) || 0);
  if (!Number.isFinite(total) || total <= 0) return { ok: false, reason: 'Total pembayaran tidak valid.' };
  if (!userId || !telegramId) return { ok: false, reason: 'Data akun belum siap. Kirim /start lalu coba lagi.' };

  const payload = JSON.stringify({
    order,
    serviceName: String(serviceName || ''),
    quantity: Number(quantity) || null,
    type: type || (order?.komen !== undefined ? 'comments' : 'default'),
  });

  const existing = getActiveSmmPendingDepositByTelegram(telegramId);
  if (existing && existing.payload === payload && Number(existing.amount) === total) {
    return { ok: true, reused: true, pending: existing };
  }
  if (existing) {
    return {
      ok: false,
      reason: 'Masih ada order Jasa sosmed yang menunggu pembayaran. Selesaikan atau batalkan order itu dulu.',
    };
  }

  const id = createSmmPendingDeposit({
    telegramId,
    userId,
    payload,
    serviceId: order?.service,
    serviceName,
    quantity,
    type,
    amount: total,
  });
  return { ok: true, reused: false, pending: getSmmPendingDeposit(id) };
}

/** Batalkan order Jasa sosmed yang masih menunggu saldo. */
export function cancelSmmPendingDeposit(telegramId) {
  return cancelSmmPendingDepositsByTelegram(telegramId);
}

export function activeSmmPendingDeposit(telegramId) {
  return getActiveSmmPendingDepositByTelegram(telegramId);
}

function extractOrderId(result) {
  if (Array.isArray(result)) return extractOrderId(result[0]);
  if (result && typeof result === 'object') {
    for (const key of ['id', 'order', 'order_id']) {
      const value = result[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
    }
    return '';
  }
  if (result === undefined || result === null) return '';
  return String(result).trim();
}

function successKeyboard(panelOrderId) {
  const rows = [];
  if (panelOrderId) {
    rows.push([button('📋 Cek Status', `smm:st:${String(panelOrderId).slice(0, 48)}`), button('🛍️ Katalog', 'smm:cat')]);
  } else {
    rows.push([button('🛍️ Katalog', 'smm:cat')]);
  }
  rows.push([button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

/** Proses satu order menunggu deposit: debit saldo lalu kirim order ke panel. Idempoten. */
export async function processSmmPendingDeposit(id, note = '') {
  const row = getSmmPendingDeposit(id);
  if (!row) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (row.status === 'completed') return { ok: true, duplicate: true, pending: row, panelOrderId: row.panel_order_id };
  if (row.status === 'processing') return { ok: true, processing: true, pending: row };
  if (row.status !== 'pending') return { ok: false, reason: `Order berstatus ${row.status}.` };

  if (getBalance(row.user_id) < row.amount) return { ok: false, insufficient: true, reason: 'Saldo belum cukup.' };
  if (!claimSmmPendingDeposit(row.id)) {
    const fresh = getSmmPendingDeposit(row.id);
    if (fresh?.status === 'completed') return { ok: true, duplicate: true, pending: fresh, panelOrderId: fresh.panel_order_id };
    if (fresh?.status === 'processing') return { ok: true, processing: true, pending: fresh };
    return { ok: false, reason: `Order berstatus ${fresh?.status || 'tidak diketahui'}.` };
  }

  let payload;
  try {
    payload = JSON.parse(row.payload || '{}');
  } catch {
    payload = null;
  }
  if (!payload?.order) {
    updateSmmPendingDeposit(row.id, { status: 'failed', refund_note: 'Data order tidak valid' });
    return { ok: false, reason: 'Data order tidak valid.' };
  }

  const token = `SMMD-${row.id}`;
  try {
    debitBalance(row.user_id, row.amount, 'deduct', {
      orderId: token,
      note: `Pembayaran order Jasa sosmed ${String(payload.serviceName || row.service_name || '').slice(0, 80)}`,
    });
  } catch (error) {
    if (error?.message === 'SALDO_TIDAK_CUKUP') {
      updateSmmPendingDeposit(row.id, { status: 'pending' });
      return { ok: false, insufficient: true, reason: 'Saldo belum cukup.' };
    }
    updateSmmPendingDeposit(row.id, { status: 'pending' });
    console.error('[smm-deposit] gagal potong saldo:', error?.code || error?.message || 'db');
    return { ok: false, reason: 'Gagal memproses pembayaran.' };
  }

  try {
    const result = await buildConfiguredSmmPanelClient().order(payload.order);
    const panelOrderId = extractOrderId(result);
    if (panelOrderId) {
      try {
        recordSmmPanelOrder({
          telegramId: row.telegram_id,
          panelOrderId,
          type: payload.type === 'comments' ? 'comments' : 'default',
          serviceId: payload.order.service,
          serviceName: payload.serviceName || row.service_name || null,
          target: payload.order.data,
          username: payload.order.username || null,
          quantity: payload.order.quantity,
          comment: payload.order.komen ?? null,
          charge: result && typeof result === 'object' && !Array.isArray(result) ? result.charge : null,
          totalPaid: row.amount,
          paymentStatus: 'paid',
        });
      } catch (err) {
        console.warn('[smm-deposit] gagal menyimpan order lokal:', err?.code || err?.name || 'db');
      }
    }
    updateSmmPendingDeposit(row.id, { status: 'completed', panel_order_id: panelOrderId || null });
    const fresh = getSmmPendingDeposit(row.id);
    const lines = [
      '✅ <b>Deposit saldo diterima — Order Jasa sosmed dibuat</b>',
      '<blockquote>',
      panelOrderId
        ? `ID Order: <code>${escapeHtml(truncate(panelOrderId, 60))}</code>`
        : 'ID Order: tidak dikembalikan panel',
      `Layanan: ${escapeHtml(truncate(String(payload.serviceName || row.service_name || payload.order.service), 120))}`,
      `Target: ${escapeHtml(truncate(String(payload.order.data), 200))}`,
      `Jumlah: ${escapeHtml(String(payload.order.quantity ?? '-'))}`,
      `Total dibayar: ${rupiah(row.amount)}`,
      `Saldo sekarang: ${rupiah(getBalance(row.user_id))}`,
      '</blockquote>',
    ];
    if (panelOrderId) lines.push(`Cek progres dengan /status ${escapeHtml(truncate(panelOrderId, 60))} atau tombol di bawah.`);
    else lines.push('Periksa panel untuk memastikan order tercatat.');
    await notifyUser(row.telegram_id, lines.join('\n'), { reply_markup: successKeyboard(panelOrderId).reply_markup }).catch(() => {});
    return { ok: true, pending: fresh, panelOrderId };
  } catch (error) {
    let refunded = false;
    try {
      creditBalance(row.user_id, row.amount, 'refund_balance', {
        orderId: token,
        note: `Refund order Jasa sosmed ${String(payload.serviceName || row.service_name || '').slice(0, 70)}`,
      });
      refunded = true;
    } catch (err) {
      console.error('[smm-deposit] gagal refund saldo:', err?.code || err?.message || 'db');
    }
    updateSmmPendingDeposit(row.id, {
      status: refunded ? 'refunded' : 'failed',
      refund_note: refunded ? 'Saldo dikembalikan' : 'Refund saldo gagal diproses',
    });
    const reason =
      error?.name === 'SmmPanelError'
        ? String(error.message || 'Permintaan gagal.')
        : 'Terjadi kesalahan saat memproses permintaan Jasa sosmed.';
    const refundLine = refunded
      ? `\nSaldo ${rupiah(row.amount)} sudah dikembalikan ke akun Anda.`
      : '\nRefund saldo gagal diproses. Hubungi admin.';
    await notifyUser(
      row.telegram_id,
      `❌ <b>Order Jasa sosmed gagal</b>\n<blockquote>${escapeHtml(truncate(reason, 300))}${refundLine}</blockquote>`,
      { reply_markup: keyboard([[button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]]).reply_markup },
    ).catch(() => {});
    if (error?.name === 'SmmPanelError') console.warn(`[smm-deposit] order gagal (${error.code || 'error'})`);
    else console.error('[smm-deposit] order gagal:', error?.code || error?.name || 'unknown');
    notifyAdmin(
      `⚠️ <b>Order Jasa sosmed (deposit saldo) gagal diproses</b>\n<blockquote>Order menunggu: #${row.id}\nNominal: ${rupiah(row.amount)}\n${refunded ? 'Saldo sudah dikembalikan ke user.' : 'Refund saldo GAGAL, cek manual.'}</blockquote>`,
    ).catch(() => {});
    return { ok: false, reason, refunded, pending: getSmmPendingDeposit(row.id) };
  }
}

/** Proses semua order menunggu deposit milik satu user (dipanggil setelah saldo bertambah). */
export async function resumeSmmPendingForUser(userId, note = '') {
  const rows = listSmmPendingDepositsByUser(userId, ['pending']);
  let done = 0;
  for (const row of rows) {
    try {
      const result = await processSmmPendingDeposit(row.id, note || 'Deposit saldo');
      if (result?.ok && !result.processing) done += 1;
      // Saldo tidak cukup untuk order berikutnya: hentikan, biarkan pending.
      if (result?.insufficient) break;
    } catch (err) {
      console.error('[smm-deposit] gagal proses order menunggu:', err?.code || err?.message || 'unknown');
    }
  }
  return done;
}

/** Jadwalkan proses order menunggu setelah transaksi saldo selesai (tidak memblokir pemanggil). */
export function queueSmmPendingResume(userId) {
  if (!userId) return;
  setImmediate(() => {
    resumeSmmPendingForUser(userId, 'Deposit saldo masuk').catch((err) => {
      console.error('[smm-deposit] gagal proses otomatis:', err?.code || err?.message || 'unknown');
    });
  });
}

/** Apakah user masih punya order menunggu deposit (untuk informasi ke user). */
export function hasSmmPendingDeposit(userId) {
  return getDb()
    .prepare("SELECT 1 FROM smm_pending_deposits WHERE user_id = ? AND status = 'pending' LIMIT 1")
    .get(Number(userId) || 0)
    ? true
    : false;
}
