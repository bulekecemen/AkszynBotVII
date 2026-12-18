import { getOrder } from '../db/orders.js';
import { getBot } from './notify.js';
import { escapeHtml, rupiah, statusLabel } from '../ui/format.js';
import { button, keyboard } from '../keyboards/mainMenu.js';

const PENDING = ['draft', 'waiting_payment', 'awaiting_payment', 'waiting_confirmation', 'awaiting_confirmation'];
const PROCESSING = ['awaiting_provider', 'processing', 'submit_failed'];

function stateOf(order) {
  if (PENDING.includes(order.status)) return 'pending';
  if (PROCESSING.includes(order.status)) return 'processing';
  if (order.status === 'completed') return 'completed';
  return 'failed';
}

export function orderStatusText(order, { forAdmin = false } = {}) {
  const state = stateOf(order);
  const title = state === 'pending'
    ? '⏳ <b>Pesanan Menunggu Pembayaran</b>'
    : state === 'processing'
      ? '🔄 <b>Pesanan Sedang Diproses</b>'
      : state === 'completed'
        ? '✅ <b>Pesanan Sukses</b>'
        : '❌ <b>Pesanan Gagal</b>';
  const lines = [
    `${title} — #${order.id}`,
    '<blockquote>',
    `Layanan: ${escapeHtml(order.service_name || '-')}`,
    `Tujuan: ${escapeHtml(order.destination || '-')}`,
    `Total: ${rupiah(order.sell_amount)}`,
    ...(Number(order.payment_amount) > Number(order.sell_amount) ? [`Total bayar (termasuk biaya): ${rupiah(order.payment_amount)}`] : []),
    `Status: ${statusLabel(order.status)}`,
  ];
  if (state === 'failed' && order.error) lines.push(`Alasan: ${escapeHtml(order.error)}`);
  if (order.status === 'submit_failed') lines.push('Info: saldo reseller belum cukup; pesanan dikirim ulang otomatis dengan ref_id yang sama.');
  if (state === 'pending' && order.payment_method) lines.push(`Metode: ${escapeHtml(order.payment_method)}`);
  if (state === 'pending' && order.expires_at) lines.push(`Kedaluwarsa: ${escapeHtml(new Date(order.expires_at).toLocaleString('id-ID'))}`);
  lines.push('</blockquote>');
  if (forAdmin) lines.push(`Kode: <code>${escapeHtml(order.code)}</code>`);
  return lines.join('\n');
}

export function orderUserKeyboard(order) {
  const rows = [];
  if (order.status === 'completed') {
    rows.push([button('🔁 Beli Lagi', `b:again:${order.id}`), button('🧾 Struk PDF', `hist:pdf:${order.id}`)]);
  } else if (order.status === 'failed') {
    rows.push([button('📄 Detail', `hist:detail:${order.id}`), button('🛠 Bantuan', 'panduan:menu')]);
  } else if (PENDING.includes(order.status)) {
    rows.push([button('❌ Batalkan Order', `order:cancel:${order.id}`)]);
  } else {
    rows.push([button('🧾 Riwayat', 'hist:list')]);
  }
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

/** Edit pesan status order di chat user (status realtime di tempat). */
export async function pushOrderStatus(orderOrId) {
  const order = typeof orderOrId === 'object' && orderOrId ? orderOrId : getOrder(orderOrId);
  if (!order || !order.chat_id || !order.message_id) return false;
  const bot = getBot();
  if (!bot) return false;
  try {
    await bot.telegram.editMessageText(
      Number(order.chat_id),
      Number(order.message_id),
      undefined,
      orderStatusText(order),
      { parse_mode: 'HTML', disable_web_page_preview: true, reply_markup: orderUserKeyboard(order).reply_markup },
    );
    return true;
  } catch (err) {
    const desc = err?.description || err?.message || '';
    if (/message is not modified/i.test(desc)) return true;
    // Pesan invoice QRIS berupa foto: ganti caption agar status tetap berubah otomatis.
    if (/no text in the message|caption/i.test(desc)) {
      try {
        await bot.telegram.editMessageCaption(
          Number(order.chat_id),
          Number(order.message_id),
          undefined,
          orderStatusText(order),
          { parse_mode: 'HTML', reply_markup: orderUserKeyboard(order).reply_markup },
        );
        return true;
      } catch (err2) {
        const d2 = err2?.description || err2?.message || '';
        if (/message is not modified/i.test(d2)) return true;
        console.warn('[order] update caption status gagal:', d2);
        return false;
      }
    }
    console.warn('[order] update status message gagal:', desc);
    return false;
  }
}
