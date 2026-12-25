import { getOrder } from '../db/orders.js';
import { cancelOrderByUser } from '../services/orders.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { respondText } from '../ui/respond.js';
import { t, langOf } from '../ui/messages.js';

/** /cancel: hentikan alur yang sedang berjalan dan batalkan draft order. */
export async function handleCancel(ctx, user, session) {
  const flow = session?.flow;
  session.flow = null;
  session.awaiting = null;
  session.admin = null;
  session.awaitingVoucherOrderId = null;
  session.awaitingProofTopupId = null;
  session.awaitingProofOrderId = null;
  session.search = null;
  session.smm = null;
  if (flow?.orderId) {
    const order = getOrder(flow.orderId);
    if (order) await cancelOrderByUser(order.id, user.id);
  }
  return respondText(ctx, {
    text: `❌ ${t(langOf(user), 'cancelled')}\nKetik /start untuk membuka menu utama.`,
    keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
  });
}
