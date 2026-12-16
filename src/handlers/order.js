import { getUserById } from '../db/users.js';
import { userOrders, getOrder } from '../services/orders.js';
import { receiptPdf, receiptText } from '../services/receipt.js';
import { getBot } from '../services/notify.js';
import { retryNet } from '../services/netRetry.js';
import { orderDetailKeyboard, orderHistoryKeyboard } from '../keyboards/order.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, formatDate, paymentMethodLabel, rupiah, statusLabel, truncate } from '../ui/format.js';
import { t, langOf } from '../ui/messages.js';

export async function showHistory(ctx, user) {
  const lang = langOf(user);
  const orders = userOrders(user.id, 10).filter((o) => o.status !== 'draft');
  const lines = [t(lang, 'historyTitle')];
  if (!orders.length) {
    lines.push('', t(lang, 'historyEmpty'));
    return respondText(ctx, {
      text: lines.join('\n'),
      keyboard: keyboard([[button('🛒 Belanja', 'm:main')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  const recent = orders.slice(0, 5);
  lines.push(
    `<blockquote>${recent
      .map((o) => `#${o.id} · ${escapeHtml(o.service_name || '-')}\n   ${statusLabel(o.status)} · ${rupiah(o.sell_amount)} · ${formatDate(o.created_at)}`)
      .join('\n')}</blockquote>`,
    'Tekan tombol order untuk melihat detail.',
  );
  return respondText(ctx, { text: truncate(lines.join('\n'), 3800), keyboard: orderHistoryKeyboard(recent) });
}

export async function showOrderDetail(ctx, user, orderId) {
  const order = getOrder(Number(orderId));
  if (!order || Number(order.user_id) !== Number(user.id)) {
    if (ctx.callbackQuery) return answerCb(ctx, t(langOf(user), 'orderNotFound'), true);
    return respondText(ctx, {
      text: `❌ Order #${escapeHtml(orderId)} tidak ditemukan. Cek /history untuk daftar pesanan Anda.`,
      keyboard: keyboard([[button('🧾 Riwayat', 'hist:list'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  const lines = [
    receiptText(order),
    '',
    `<blockquote>Metode: ${escapeHtml(paymentMethodLabel(order.payment_method))}\nKode: <code>${escapeHtml(order.code)}</code>\nProvider Ref: <code>${escapeHtml(order.provider_ref || '-')}</code>${order.note ? `\nCatatan: ${escapeHtml(order.note)}` : ''}${order.error ? `\nInfo: ${escapeHtml(order.error)}` : ''}</blockquote>`,
  ];
  return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: orderDetailKeyboard(order) });
}

export async function showOrderByInput(ctx, user, raw) {
  const id = Number(String(raw || '').replace(/[^\d]/g, ''));
  if (!id) {
    return respondText(ctx, {
      text: 'Format: <code>/order 123</code> — ganti 123 dengan nomor order Anda. Lihat daftar di /history.',
      keyboard: keyboard([[button('🧾 Riwayat', 'hist:list'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  return showOrderDetail(ctx, user, id);
}

async function sendStrukPdf(ctx, user, orderId) {
  const order = getOrder(Number(orderId));
  if (!order || Number(order.user_id) !== Number(user.id)) {
    return ctx.callbackQuery ? answerCb(ctx, 'Order tidak ditemukan.', true) : respondText(ctx, { text: 'Order tidak ditemukan.' });
  }
  if (ctx.callbackQuery) await answerCb(ctx, 'Menyiapkan struk PDF...');
  const pdf = await receiptPdf(order);
  const chatId = ctx.chat?.id ?? ctx.from?.id;
  if (!pdf) {
    return respondText(ctx, { text: `${receiptText(order)}\n\n<i>PDF tidak tersedia di perangkat ini; ini struk teks.</i>`, keyboard: orderDetailKeyboard(order) });
  }
  const bot = getBot();
  const tg = bot?.telegram || ctx.telegram;
  try {
    await retryNet(() => tg.sendDocument(Number(chatId), { source: pdf, filename: `struk-${order.code}.pdf` }, {
      caption: `🧾 <b>Struk PDF #${order.id}</b> · ${statusLabel(order.status)}\n${escapeHtml(order.service_name || '')}`,
      parse_mode: 'HTML',
    }));
    return true;
  } catch (err) {
    console.warn('[receipt] gagal kirim PDF:', err?.description || err?.message || err);
    return respondText(ctx, { text: `${receiptText(order)}\n\n<i>Gagal mengirim PDF; ini struk teks.</i>`, keyboard: orderDetailKeyboard(order) });
  }
}

export async function handleHistoryCallback(ctx, session, user, parts) {
  if (parts[1] === 'pdf') return sendStrukPdf(ctx, user, Number(parts[2]));
  await answerCb(ctx);
  if (parts[1] === 'list') return showHistory(ctx, user);
  if (parts[1] === 'detail') return showOrderDetail(ctx, user, Number(parts[2]));
  return showHistory(ctx, user);
}

export { sendStrukPdf };

export { getUserById };
