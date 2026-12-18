import { button, keyboard } from './mainMenu.js';
import { config, isAutoTopupEnabled } from '../config.js';
import { rupiah } from '../ui/format.js';

/** Keyboard ringkasan checkout: saldo (bila cukup) + transfer manual + QRIS. */
export function confirmKeyboard(order, { balance = 0, voucherEnabled = false } = {}) {
  const rows = [];
  const enough = Number(balance) >= Number(order.sell_amount);
  if (enough) rows.push([button(`💳 Bayar dengan Saldo (${rupiah(order.sell_amount)})`, `pay:bal:${order.id}`)]);
  if (isAutoTopupEnabled()) rows.push([button(`💳 Pilih Metode Bayar (${rupiah(order.sell_amount)})`, `pay:qris:${order.id}`)]);
  rows.push([button('💸 Transfer Manual', `pay:manual:${order.id}`)]);
  if (voucherEnabled && !order.voucher_code) rows.push([button('🎟️ Pakai Voucher', `voucher:use:${order.id}`)]);
  rows.push([button('❌ Batalkan Order', `order:cancel:${order.id}`)]);
  rows.push([button('◀️ Kembali', `svc:${order.service_id}`), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function manualPaymentKeyboard(orderId) {
  return keyboard([
    [button('📎 Kirim Bukti Transfer', `order:proof:${orderId}`)],
    [button('✅ Saya Sudah Bayar', `order:paid:${orderId}`)],
    [button('❌ Batalkan Order', `order:cancel:${orderId}`)],
    [button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function orderHistoryKeyboard(orders) {
  const rows = orders.slice(0, 5).map((o) => [button(`📄 #${o.id} · ${String(o.service_name || '').slice(0, 24)}`, `hist:detail:${o.id}`)]);
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function orderDetailKeyboard(order) {
  const rows = [];
  if (order.status === 'completed' && order.service_id) rows.push([button('🔁 Beli Lagi', `b:again:${order.id}`), button('🧾 Struk PDF', `hist:pdf:${order.id}`)]);
  else rows.push([button('🧾 Struk PDF', `hist:pdf:${order.id}`)]);
  if (['waiting_payment', 'awaiting_payment', 'waiting_confirmation', 'awaiting_confirmation'].includes(order.status)) rows.push([button('❌ Batalkan Order', `order:cancel:${order.id}`)]);
  rows.push([button('◀️ Riwayat', 'hist:list'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function balanceMenuKeyboard({ auto = false } = {}) {
  const rows = [[button('➕ Isi Saldo Manual', 'bal:manual')]];
  if (auto || isAutoTopupEnabled()) rows.push([button('⚡ Isi Saldo Otomatis', 'bal:auto')]);
  rows.push(config.spinEnabled ? [button('🧾 Mutasi Terakhir', 'bal:tx'), button('🎁 Spin Harian', 'spin:menu')] : [button('🧾 Mutasi Terakhir', 'bal:tx')]);
  rows.push([button('◀️ Kembali', 'm:main'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function topupAmountKeyboard(presets = [10000, 20000, 50000, 100000]) {
  const rows = presets.map((n) => [button(`Rp${n.toLocaleString('id-ID')}`, `bal:amt:${n}`)]);
  rows.push([button('✏️ Nominal Lain', 'bal:custom')]);
  rows.push([button('◀️ Kembali', 'bal:menu'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function topupPayKeyboard(topupId) {
  return keyboard([
    [button('✅ Saya Sudah Transfer', `bal:sent:${topupId}`), button('📎 Bukti', `bal:proof:${topupId}`)],
    [button('❌ Batal', `bal:cancel:${topupId}`), button('🏠 Menu Utama', 'm:main')],
  ]);
}
