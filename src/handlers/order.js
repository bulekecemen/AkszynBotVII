import { getUserById } from '../db/users.js';
import { userOrders, getOrder } from '../services/orders.js';
import { receiptText } from '../services/receipt.js';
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
    return answerCb(ctx, t(langOf(user), 'orderNotFound'), true);
  }
  const lines = [
    receiptText(order),
    '',
    `<blockquote>Metode: ${escapeHtml(paymentMethodLabel(order.payment_method))}\nKode: <code>${escapeHtml(order.code)}</code>\nProvider Ref: <code>${escapeHtml(order.provider_ref || '-')}</code>${order.note ? `\nCatatan: ${escapeHtml(order.note)}` : ''}${order.error ? `\nInfo: ${escapeHtml(order.error)}` : ''}</blockquote>`,
  ];
  return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: orderDetailKeyboard(order) });
}

export async function handleHistoryCallback(ctx, session, user, parts) {
  await answerCb(ctx);
  if (parts[1] === 'list') return showHistory(ctx, user);
  if (parts[1] === 'detail') return showOrderDetail(ctx, user, Number(parts[2]));
  return showHistory(ctx, user);
}

export { getUserById };
