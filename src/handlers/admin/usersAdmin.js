import { getDb } from '../../db/index.js';
import { countUsers, findUser, listUsers } from '../../db/users.js';
import { listTransactions } from '../../db/balance.js';
import { failedOrders, waitingBalanceOrders, getOrder } from '../../db/orders.js';
import { pendingTopups } from '../../services/topup.js';
import { waitingManualSkpTopups, countWaitingManualSkpTopups } from '../../db/skpTopups.js';
import { orderDetailText } from '../../services/receipt.js';
import { usersAdminKeyboard } from '../../keyboards/admin.js';
import { promptAdminBalance, handleAdminBalanceText, handleAddSaldoCommand } from '../../scenes/adminBalance.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { isAdmin } from '../../config.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, formatDate, rupiah, statusLabel, truncate } from '../../ui/format.js';

function waitingBalanceCount() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE status = 'submit_failed' OR (status = 'processing' AND provider_status IN ('submit_failed','waiting_balance'))").get().n;
}

function usersText() {
  const pending = pendingTopups().length;
  const failed = getDb().prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE status = 'failed'").get().n;
  const waiting = waitingBalanceCount();
  return [
    '👥 <b>Pengguna & Saldo</b>',
    `<blockquote>Total user: ${countUsers()}\nAntrean isi saldo manual: ${pending}\nAntrean bukti transfer order: ${countWaitingManualSkpTopups()}\nAntrean order gagal: ${failed}\nOrder menunggu saldo (submit_failed): ${waiting}</blockquote>Pilih menu di bawah.`,
  ].join('\n');
}

export async function viewUsersAdmin(ctx) {
  const pending = pendingTopups().length;
  const failed = getDb().prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE status = 'failed'").get().n;
  const waiting = waitingBalanceCount();
  return respondText(ctx, { text: usersText(), keyboard: usersAdminKeyboard({ pendingTopups: pending, failedOrders: failed, waitingBalance: waiting }) });
}

async function showPendingTopups(ctx) {
  const rows = pendingTopups();
  const orderRows = waitingManualSkpTopups(10);
  const lines = ['🕓 <b>Antrean Isi Saldo Manual</b>'];
  const kb = [];
  if (!rows.length) {
    lines.push('<blockquote>Tidak ada antrean isi saldo.</blockquote>');
  } else {
    for (const row of rows.slice(0, 5)) {
      lines.push(
        `<blockquote>Topup #${row.id} · ${escapeHtml(row.first_name || '-')} (@${escapeHtml(row.username || '-')})\nNominal: ${rupiah(row.amount)} → transfer ${rupiah(row.unique_amount)}\nBukti: ${row.proof_file_id ? 'ada' : 'belum ada'} · ${formatDate(row.created_at)}</blockquote>`,
      );
    }
    for (const row of rows.slice(0, 5)) {
      kb.push([
        button(`✅ Konfirmasi #${row.id}`, `adm:tp:ok:${row.id}`),
        button(`❌ Tolak #${row.id}`, `adm:tp:no:${row.id}`),
      ]);
      if (row.proof_file_id) {
        try {
          await ctx.telegram.sendPhoto(ctx.chat.id, row.proof_file_id, {
            caption: `📎 Bukti transfer topup #${row.id} · ${escapeHtml(row.first_name || '')} · ${rupiah(row.unique_amount)}`,
            parse_mode: 'HTML',
          });
        } catch {
          /* file bukti tidak bisa dikirim */
        }
      }
    }
  }
  if (orderRows.length) {
    lines.push('', '🧾 <b>Antrean Bukti Transfer Order</b>');
    for (const topup of orderRows.slice(0, 5)) {
      const order = getOrder(topup.order_id);
      if (!order) continue;
      lines.push(
        `<blockquote>Order #${order.id} (${escapeHtml(order.code || '-')}) · ${escapeHtml(order.service_name || '')}\nTujuan: ${escapeHtml(order.destination || '-')}\nTotal: ${rupiah(order.sell_amount)} → transfer ${rupiah(topup.unique_amount || order.unique_amount)}\nBukti: ${topup.proof_file_id ? 'ada' : 'belum ada'} · ${formatDate(topup.created_at)}</blockquote>`,
      );
      kb.push([
        button(`✅ Tandai Lunas #${order.id}`, `adm:ord:confirm:${order.id}`),
        button(`❌ Tolak #${order.id}`, `adm:ord:reject:${order.id}`),
      ]);
      if (topup.proof_file_id) {
        try {
          await ctx.telegram.sendPhoto(ctx.chat.id, topup.proof_file_id, {
            caption: `📎 Bukti transfer order #${order.id} · ${rupiah(topup.unique_amount || order.unique_amount)}`,
            parse_mode: 'HTML',
            reply_markup: { inline_keyboard: [[
              { text: '✅ Tandai Lunas & Kirim', callback_data: `adm:ord:confirm:${order.id}`, style: 'success' },
              { text: '❌ Tolak', callback_data: `adm:ord:reject:${order.id}`, style: 'danger' },
            ]] },
          });
        } catch {
          /* file bukti tidak bisa dikirim */
        }
      }
    }
  }
  kb.push([button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: keyboard(kb) });
}

async function showFailedOrders(ctx) {
  const rows = failedOrders(5);
  const lines = ['⚠️ <b>Antrean Order Gagal</b>'];
  const kb = [];
  if (!rows.length) lines.push('<blockquote>Tidak ada order gagal.</blockquote>');
  for (const order of rows) {
    lines.push(
      `<blockquote>#${order.id} · ${escapeHtml(order.service_name || '')}\nTujuan: ${escapeHtml(order.destination || '-')}\nJual: ${rupiah(order.sell_amount)} · Modal: ${rupiah(order.cost_amount)}\nAlasan: ${escapeHtml(order.error || '-')}</blockquote>`,
    );
    kb.push([button(`💼 Mutasi #${order.id}`, `adm:ord:balance:${order.id}`), button(`🔁 Retry #${order.id}`, `adm:ord:retry:${order.id}`)]);
    kb.push([button(`📄 Detail #${order.id}`, `adm:ord:view:${order.id}`), button(`❌ Tutup #${order.id}`, `adm:ord:close:${order.id}`)]);
  }
  kb.push([button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: keyboard(kb) });
}

async function showWaitingBalanceOrders(ctx) {
  const rows = waitingBalanceOrders(5);
  const lines = ['⏳ <b>Order Menunggu Saldo SekaliPay</b>'];
  const kb = [];
  if (!rows.length) {
    lines.push('<blockquote>Tidak ada order yang menunggu saldo.</blockquote>');
  } else {
    for (const order of rows) {
      lines.push(
        `<blockquote>#${order.id} (${escapeHtml(order.code || '-')}) · ${escapeHtml(order.service_name || '')}\nTujuan: ${escapeHtml(order.destination || '-')}\nJual: ${rupiah(order.sell_amount)} · Modal: ${rupiah(order.cost_amount)}\nDibuat: ${formatDate(order.created_at)}</blockquote>`,
      );
      kb.push([
        button(`🔁 Coba Lagi #${order.id}`, `adm:ord:retry:${order.id}`),
        button(`📄 Detail #${order.id}`, `adm:ord:view:${order.id}`),
      ]);
    }
  }
  kb.push([button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: keyboard(kb) });
}

async function showUserTransactions(ctx, user) {
  const txs = listTransactions(user.id, 10);
  const lines = ['💸 <b>Mutasi Saldo</b>', `<blockquote>${user.username ? `@${escapeHtml(user.username)}` : escapeHtml(user.first_name || '-')} · <code>${user.telegram_id}</code>\nSaldo: ${rupiah(user.balance)}</blockquote>`];
  lines.push(`<blockquote>${txs.map((tx) => `${tx.amount >= 0 ? '+' : '-'}${rupiah(Math.abs(tx.amount))} · ${escapeHtml(tx.type)} · ${formatDate(tx.created_at)}${tx.note ? `\n   ${escapeHtml(tx.note)}` : ''}`).join('\n') || 'Belum ada mutasi.'}</blockquote>`);
  return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: keyboard([[button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]]) });
}

export async function handleUsersAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action) {
    await answerCb(ctx);
    return viewUsersAdmin(ctx);
  }
  if (action === 'txq') {
    await answerCb(ctx);
    const user = findUser(rest[1]);
    if (!user) return respondText(ctx, { text: 'User tidak ditemukan.', keyboard: keyboard([[button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]]) });
    return showUserTransactions(ctx, user);
  }
  if (action === 'find') {
    await answerCb(ctx);
    session.admin = { action: 'usr:find' };
    return respondText(ctx, { text: '🔍 Kirim userId / @username / Telegram ID yang dicari.', keyboard: { reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'adm:usr' }]] } } });
  }
  if (action === 'add') {
    await answerCb(ctx);
    return promptAdminBalance(ctx, session);
  }
  if (action === 'tx') {
    await answerCb(ctx);
    session.admin = { action: 'usr:tx' };
    return respondText(ctx, { text: '📄 Kirim userId / @username untuk melihat 10 mutasi terakhir.', keyboard: { reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'adm:usr' }]] } } });
  }
  if (action === 'list') {
    await answerCb(ctx);
    const users = listUsers({ limit: 10 });
    const lines = ['📋 <b>10 User Terbaru</b>', `<blockquote>${users.map((u) => `${escapeHtml(u.username ? `@${u.username}` : u.first_name || '-')} · <code>${u.telegram_id}</code> · saldo ${rupiah(u.balance)}`).join('\n') || 'Belum ada user.'}</blockquote>`];
    return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: keyboard([[button('◀️ Kembali', 'adm:usr'), button('🏠 Menu Utama', 'm:main')]]) });
  }
  if (action === 'topups') {
    await answerCb(ctx);
    return showPendingTopups(ctx);
  }
  if (action === 'failed') {
    await answerCb(ctx);
    return showFailedOrders(ctx);
  }
  if (action === 'waiting') {
    await answerCb(ctx);
    return showWaitingBalanceOrders(ctx);
  }
  return answerCb(ctx);
}

export async function handleUsersAdminText(ctx, session, admin, text) {
  if (admin.action === 'balance') return handleAdminBalanceText(ctx, session, text);
  if (admin.action === 'usr:find') {
    session.admin = null;
    const user = findUser(text);
    if (!user) return ctx.reply('User tidak ditemukan.');
    const total = getDb().prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE user_id = ?").get(user.id).n;
    return respondText(ctx, {
      text: `👤 <b>${escapeHtml(user.first_name || '-')}</b> ${user.username ? `(@${escapeHtml(user.username)})` : ''}\n<blockquote>Telegram ID: <code>${user.telegram_id}</code>\nUser ID: <code>${user.id}</code>\nSaldo: ${rupiah(user.balance)}\nTotal order: ${total}\nBergabung: ${formatDate(user.created_at)}\nVerified: ${user.verified_at ? 'ya' : 'belum'}</blockquote>`,
      keyboard: keyboard([
        [button('📄 Mutasi', `adm:usr:txq:${user.telegram_id}`), button('◀️ Kembali', 'adm:usr')],
        [button('🏠 Menu Utama', 'm:main')],
      ]),
    });
  }
  if (admin.action === 'usr:tx') {
    session.admin = null;
    const user = findUser(text);
    if (!user) return ctx.reply('User tidak ditemukan.');
    return showUserTransactions(ctx, user);
  }
  return false;
}

export function registerAdminCommands(bot) {
  bot.command('addsaldo', (ctx) => {
    if (!isAdmin(ctx.from?.id)) return ctx.reply('⛔ Perintah ini khusus admin toko.');
    return handleAddSaldoCommand(ctx);
  });
  bot.command('admin', (ctx) => {
    if (!isAdmin(ctx.from?.id)) return ctx.reply('⛔ Perintah ini khusus admin toko.');
    return ctx.reply('Buka panel admin dari menu utama atau tekan tombol di bawah.', {
      reply_markup: { inline_keyboard: [[{ text: '⚙️ Panel Admin', callback_data: 'adm:home' }]] },
    });
  });
}

export { orderDetailText, getOrder, statusLabel };
