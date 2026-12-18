import { confirmTopup, rejectTopup, getTopup } from '../services/topup.js';
import { getUserById } from '../db/users.js';
import {
  closeOrder,
  completeOrder,
  failOrder,
  confirmManualOrder,
  refundOrderManual,
  refundOrderToBalance,
  rejectManualOrder,
  retryOrder,
  getOrder,
} from '../services/orders.js';
import { orderDetailText } from '../services/receipt.js';
import { answerCb, editOrReply } from '../ui/respond.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { escapeHtml, rupiah } from '../ui/format.js';

function stripKeyboard(statusLine) {
  return { inline_keyboard: [] };
}

/** Callback admin: adm:tp:ok:<id> / adm:tp:no:<id> (konfirmasi isi saldo manual, idempoten). */
export async function handleTopupAdminCallback(ctx, parts) {
  const action = parts[1];
  const topupId = Number(parts[2]);
  const topup = getTopup(topupId);
  if (!topup) return answerCb(ctx, 'Topup tidak ditemukan.', true);
  if (action === 'ok') {
    const result = confirmTopup(ctx.from.id, topupId, 'Dikonfirmasi admin');
    await answerCb(ctx, result.ok ? 'Saldo dikonfirmasi.' : result.reason, !result.ok);
    const owner = getUserById(topup.user_id);
    const userLabel = owner?.username ? `@${owner.username}` : owner?.first_name || `Telegram ID ${owner?.telegram_id || '-'}`;
    const text = result.ok
      ? `✅ <b>Topup #${topupId} dikonfirmasi</b>\n<blockquote>User: ${escapeHtml(userLabel)}\nNominal: ${rupiah(topup.amount)}${result.bonus ? `\nBonus: ${rupiah(result.bonus)}` : ''}\nSaldo masuk ke user.</blockquote>`
      : `ℹ️ <b>Topup #${topupId}</b>\n${escapeHtml(result.reason)}`;
    return editOrReply(ctx, text);
  }
  if (action === 'no') {
    const result = rejectTopup(ctx.from.id, topupId, 'Ditolak admin');
    await answerCb(ctx, result.ok ? 'Topup ditolak.' : result.reason, !result.ok);
    return editOrReply(ctx, `❌ <b>Topup #${topupId} ditolak</b>\n${result.ok ? 'User sudah diberi tahu.' : escapeHtml(result.reason)}`);
  }
  return answerCb(ctx);
}

/** Callback admin order: adm:ord:<aksi>:<id>. */
export async function handleOrderAdminCallback(ctx, parts) {
  const action = parts[1];
  const orderId = Number(parts[2]);
  const order = getOrder(orderId);
  if (!order) return answerCb(ctx, 'Order tidak ditemukan.', true);
  const adminId = ctx.from.id;

  if (action === 'view') {
    await answerCb(ctx);
    return editOrReply(
      ctx,
      orderDetailText(order, { forAdmin: true }),
      keyboard([
        [button('🔁 Retry', `adm:ord:retry:${order.id}`), button('↩️ Refund Manual', `adm:ord:refundmanual:${order.id}`)],
        [button('◀️ Antrean Gagal', 'adm:usr:failed'), button('🏠 Menu Utama', 'm:main')],
      ]),
    );
  }
  if (action === 'confirm') {
    const result = await confirmManualOrder(adminId, orderId);
    await answerCb(ctx, result.ok ? 'Ditandai lunas dan dikirim.' : result.reason, !result.ok);
    return editOrReply(ctx, result.ok ? `✅ <b>Order #${orderId} ditandai lunas & dikirim</b>\nPesanan dikirim ke provider.` : `ℹ️ ${escapeHtml(result.reason)}`);
  }
  if (action === 'done') {
    if (order.status === 'completed') return answerCb(ctx, 'Order sudah selesai.');
    await answerCb(ctx, 'Menandai selesai...');
    const done = await completeOrder(order.id, { note: 'Ditandai selesai oleh admin' });
    return editOrReply(ctx, `✅ <b>Order #${orderId} ditandai selesai</b>\nStatus: ${escapeHtml(done?.status || '-')}\nStruk dikirim ke user.`);
  }
  if (action === 'fail') {
    if (['completed', 'failed', 'refunded_to_balance', 'refunded_manual', 'cancelled', 'expired'].includes(order.status)) {
      return answerCb(ctx, `Status order sudah final: ${order.status}`, true);
    }
    await answerCb(ctx, 'Menandai gagal...');
    const failed = await failOrder(order.id, 'Ditandai gagal oleh admin');
    return editOrReply(ctx, `❌ <b>Order #${orderId} ditandai gagal</b>\nStatus: ${escapeHtml(failed?.status || '-')}\nUser sudah diberi tahu.`);
  }
  if (action === 'reject') {
    const result = await rejectManualOrder(adminId, orderId, 'Pembayaran tidak ditemukan');
    await answerCb(ctx, result.ok ? 'Order ditolak.' : result.reason, !result.ok);
    return editOrReply(ctx, `❌ <b>Order #${orderId} ditolak</b>\n${result.ok ? 'User sudah diberi tahu.' : escapeHtml(result.reason)}`);
  }
  if (action === 'balance') {
    const result = await refundOrderToBalance(adminId, orderId);
    await answerCb(ctx, result.ok ? 'Dana dimutasi ke saldo.' : result.reason, !result.ok);
    return editOrReply(
      ctx,
      result.ok
        ? `💼 <b>Order #${orderId} dimutasi ke saldo</b>\n<blockquote>Nominal: ${rupiah(order.sell_amount)}\nSaldo user: ${rupiah(result.balance)}</blockquote>`
        : `ℹ️ ${escapeHtml(result.reason)}`,
    );
  }
  if (action === 'retry') {
    await answerCb(ctx, 'Mengulang order...');
    const result = await retryOrder(adminId, orderId);
    if (!result.ok) return editOrReply(ctx, `ℹ️ ${escapeHtml(result.reason)}`);
    const fresh = result.order;
    return editOrReply(
      ctx,
      `🔁 <b>Order #${orderId} dicoba ulang</b>\n<blockquote>Status: ${escapeHtml(fresh.status)}${fresh.provider_status ? `\nProvider Status: ${escapeHtml(fresh.provider_status)}` : ''}\nProvider Ref: ${escapeHtml(fresh.provider_ref || '-')}${fresh.error ? `\nError: ${escapeHtml(fresh.error)}` : ''}</blockquote>${['submit_failed', 'waiting_balance'].includes(fresh.provider_status) ? 'Status submit_failed: saldo SekaliPay belum cukup. Order tetap menunggu dan dicoba otomatis dengan ref_id yang sama.' : ''}`,
      keyboard([[button('📄 Detail', `adm:ord:view:${order.id}`)], [button('🏠 Menu Utama', 'm:main')]]),
    );
  }
  if (action === 'close') {
    const result = await closeOrder(adminId, orderId, 'Ditutup admin');
    await answerCb(ctx, result.ok ? 'Order ditutup.' : result.reason, !result.ok);
    return editOrReply(ctx, result.ok ? `❌ <b>Order #${orderId} ditutup</b>` : `ℹ️ ${escapeHtml(result.reason)}`);
  }
  if (action === 'refundmanual') {
    const result = await refundOrderManual(adminId, orderId, 'Refund manual oleh admin');
    await answerCb(ctx, result.ok ? 'Refund manual ditandai.' : result.reason, !result.ok);
    return editOrReply(
      ctx,
      result.ok
        ? `↩️ <b>Order #${orderId} direfund manual</b>\n<blockquote>Nominal: ${rupiah(order.sell_amount)}\nLaba tidak bertambah dan modal tidak berubah.</blockquote>Kembalikan dana ke user lewat transfer manual.`
        : `ℹ️ ${escapeHtml(result.reason)}`,
    );
  }
  return answerCb(ctx);
}

export { getTopup, stripKeyboard };
