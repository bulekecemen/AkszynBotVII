import { config } from '../config.js';
import {
  addDepositLog,
  availableDeposit,
  commitDeposit,
  lastDepositSnapshot,
  listDepositLogs,
  releaseDeposit,
  reservedTotal,
  reservedTotalExcept,
  reserveDeposit,
} from '../db/deposit.js';
import { getSetting, setSetting } from '../db/settings.js';
import { getServiceRow, updateService } from '../db/catalog.js';
import { fetchBalance } from './resellerApi.js';
import { notifyAdmin } from './notify.js';
import { rupiah } from '../ui/format.js';

let refreshing = null;

/** Simpan snapshot deposit + kirim alert sekali saat turun di bawah ambang. */
export function recordSnapshot(balance, { type = 'sync', note = '' } = {}) {
  const value = Math.trunc(Number(balance) || 0);
  addDepositLog(value, { type, note });
  const threshold = config.depositMinAlert;
  const low = threshold > 0 && value < threshold;
  const alertActive = getSetting('deposit_alert_active', '0') === '1';
  if (low && !alertActive) {
    setSetting('deposit_alert_active', '1');
    notifyAdmin(
      `⚠️ <b>Deposit SekaliPay menipis</b>\n<blockquote>Deposit tersisa: ${rupiah(value)}\nAmbang batas: ${rupiah(threshold)}</blockquote>\nSegera isi deposit agar order tidak gagal.`,
    ).catch(() => {});
  } else if (!low && alertActive) {
    setSetting('deposit_alert_active', '0');
  }
  return value;
}

export async function refreshDeposit() {
  if (config.useRustWorker) return lastDepositSnapshot()?.balance ?? null;
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      const balance = await fetchBalance();
      return recordSnapshot(balance, { type: 'sync' });
    } catch (err) {
      console.error('[deposit] gagal ambil saldo provider:', err?.code || err?.message);
      return null;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function ensureDepositFresh(maxAgeMs = 60_000) {
  const snap = lastDepositSnapshot();
  if (!snap || Date.now() - new Date(snap.at).getTime() > maxAgeMs) await refreshDeposit();
  return availableDeposit();
}

export function depositSummary() {
  const snap = lastDepositSnapshot();
  const reserved = reservedTotal();
  const available = snap ? snap.balance - reserved : null;
  const stale = snap ? Date.now() - new Date(snap.at).getTime() > 5 * 60_000 : true;
  return {
    balance: snap?.balance ?? null,
    reserved,
    available,
    at: snap?.at ?? null,
    stale,
    minAlert: config.depositMinAlert,
    autoTopup: false,
  };
}

/**
 * Hold modal saat order diajukan. Bila deposit tidak cukup:
 * layanan ditandai tidak tersedia dan admin diberi tahu.
 */
export async function reserveForOrder(order, serviceRow = null, { quiet = false } = {}) {
  const amount = Math.trunc(Number(order.cost_amount ?? order.costAmount) || 0);
  if (amount <= 0) return { ok: true };
  await ensureDepositFresh();
  // Hitung saldo tersedia tanpa hold milik order ini sendiri, agar retry tidak terkunci.
  const snap = lastDepositSnapshot();
  const available = snap ? snap.balance - reservedTotalExcept(order.code) : null;
  if (available === null) {
    // Belum ada snapshot: jangan blokir order, tapi beri tahu admin sekali.
    if (!quiet && getSetting('deposit_unknown_alerted') !== '1') {
      setSetting('deposit_unknown_alerted', '1');
      notifyAdmin('⚠️ <b>Snapshot deposit belum tersedia</b>\nBot tetap mencoba order. Cek API key / koneksi SekaliPay.');
    }
    reserveDeposit(order.code, amount);
    return { ok: true, unknown: true };
  }
  if (available < amount) {
    if (!quiet) {
      const row = serviceRow || (order.service_id ? getServiceRow(order.service_id) : null);
      if (row && row.manual !== 1) {
        updateService(row.id, { stock_status: 'deposit_low' });
        setSetting('deposit_low_service_ids', JSON.stringify([...(JSON.parse(getSetting('deposit_low_service_ids', '[]') || '[]')), row.id]));
      }
      notifyAdmin(
        `⚠️ <b>Deposit tidak cukup untuk order ${order.code}</b>\n<blockquote>Tersedia: ${rupiah(available)}\nModal dibutuhkan: ${rupiah(amount)}${row ? `\nLayanan: ${row.product_name || ''} ${row.name || ''}` : ''}</blockquote>Layanan ditandai tidak tersedia sementara. Isi deposit lalu jalankan Sync Katalog.`,
      ).catch(() => {});
    }
    return { ok: false, reason: 'insufficient', available, amount };
  }
  reserveDeposit(order.code, amount);
  return { ok: true, available };
}

export function commitOrderDeposit(orderCode) {
  commitDeposit(orderCode);
}

export function releaseOrderDeposit(orderCode) {
  releaseDeposit(orderCode);
}

export function recentDepositLogs(limit = 10) {
  return listDepositLogs(limit);
}
