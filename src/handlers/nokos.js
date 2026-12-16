import { listServices } from '../db/catalog.js';
import { userOrders } from '../services/orders.js';
import { itemButton } from '../keyboards/catalog.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { respondText } from '../ui/respond.js';
import { escapeHtml, formatDate, rupiah, statusLabel } from '../ui/format.js';

/** /nokos: daftar layanan nomor virtual + nomor aktif milik user (OTP, perpanjang, hapus). */
export async function showNokos(ctx, user) {
  const services = listServices({ categoryKey: 'nokos', limit: 30 });
  const activeOrders = userOrders(user.id, 20).filter(
    (o) => ['awaiting_provider', 'processing', 'completed'].includes(o.status) && /nokos|nomor|otp|virtual/i.test(`${o.service_name} ${o.note || ''}`),
  );
  const lines = ['📱 <b>Nomor Virtual (Nokos)</b>'];
  if (services.length) {
    lines.push('<blockquote>Pilih negara/provider nomor virtual. Harga dan masa sewa tertera pada detail layanan.</blockquote>');
  } else {
    lines.push('Belum ada layanan nomor virtual di katalog.');
  }
  if (activeOrders.length) {
    lines.push('', '📄 <b>Nomor Aktif Anda</b>');
    for (const o of activeOrders.slice(0, 5)) {
      lines.push(
        `<blockquote>Order #${o.id} · ${escapeHtml(o.service_name || '')}\nTujuan: ${escapeHtml(o.destination || '-')}\nStatus: ${statusLabel(o.status)} · ${rupiah(o.sell_amount)} · ${formatDate(o.created_at)}${o.note ? `\nOTP/Catatan: ${escapeHtml(o.note)}` : ''}</blockquote>`,
      );
    }
  }
  const rows = [];
  for (const s of services.slice(0, 8)) rows.push([itemButton(s)]);
  for (const o of activeOrders.slice(0, 3)) {
    rows.push([button(`🔄 Perpanjang #${o.id}`, `b:start:${o.service_id}`), button(`🗑️ Hapus #${o.id}`, `order:cancel:${o.id}`)]);
  }
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard(rows) });
}
