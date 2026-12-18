import { config } from '../config.js';
import {
  addDepositLog,
  availableDeposit,
  commitDeposit,
  lastDepositSnapshot,
  listDepositLogs,
  releaseDeposit,
  reservedTotal,
} from '../db/deposit.js';
import { getSetting, setSetting } from '../db/settings.js';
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

export function commitOrderDeposit(orderCode) {
  commitDeposit(orderCode);
}

export function releaseOrderDeposit(orderCode) {
  releaseDeposit(orderCode);
}

export function recentDepositLogs(limit = 10) {
  return listDepositLogs(limit);
}
