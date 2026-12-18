import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { getSetting } from '../db/settings.js';
import { getOrder } from '../services/orders.js';
import { getBot, notifyAdmin } from '../services/notify.js';
import { answerCb, respondText } from '../ui/respond.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { escapeHtml } from '../ui/format.js';

/** rev:<orderId>:<stars> — rating bintang setelah order completed (REVIEW_ENABLED). */
export async function handleReviewCallback(ctx, user, parts) {
  if (!config.reviewEnabled) return answerCb(ctx, 'Fitur rating nonaktif.', true);
  const session = ctx.session;
  if (parts[1] === 'comment') {
    const orderId = Number(parts[2]);
    const order = getOrder(orderId);
    if (!order || Number(order.user_id) !== Number(user.id)) return answerCb(ctx, 'Order tidak ditemukan.', true);
    await answerCb(ctx);
    session.awaiting = 'review_comment';
    session.awaitingReviewOrderId = orderId;
    return respondText(ctx, {
      text: `✍️ <b>Tulis Ulasan Order #${orderId}</b>\nKirim testimoni singkat (maks 300 karakter). Admin akan meninjau sebelum diposting ke channel toko.`,
      keyboard: keyboard([[button('❌ Batal', 'rev:cancel')]]),
    });
  }
  if (parts[1] === 'cancel') {
    await answerCb(ctx);
    session.awaiting = null;
    session.awaitingReviewOrderId = null;
    return respondText(ctx, { text: 'Ulasan dibatalkan.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const orderId = Number(parts[1]);
  const stars = Math.max(1, Math.min(5, Number(parts[2]) || 0));
  const order = getOrder(orderId);
  if (!order || Number(order.user_id) !== Number(user.id)) return answerCb(ctx, 'Order tidak ditemukan.', true);
  if (order.status !== 'completed') return answerCb(ctx, 'Rating hanya untuk order selesai.', true);
  const existing = getDb().prepare('SELECT id FROM reviews WHERE order_id = ? AND user_id = ?').get(order.code, user.id);
  if (existing) return answerCb(ctx, 'Rating sudah dikirim sebelumnya.');
  getDb().prepare('INSERT INTO reviews (user_id, order_id, stars, approved) VALUES (?, ?, ?, 0)').run(user.id, order.code, stars);
  await answerCb(ctx, 'Terima kasih atas ratingnya!');
  return respondText(ctx, {
    text: `⭐ <b>Terima kasih!</b>\nRating ${'⭐'.repeat(stars)} untuk order #${order.id} sudah tersimpan.`,
    keyboard: keyboard([
      [button('✍️ Tulis Ulasan', `rev:comment:${order.id}`)],
      [button('🏠 Menu Utama', 'm:main')],
    ]),
  });
}

/** Simpan ulasan teks lalu kirim ke admin untuk disetujui sebelum diposting. */
export async function handleReviewCommentText(ctx, session, user, text) {
  const orderId = session.awaitingReviewOrderId;
  session.awaiting = null;
  session.awaitingReviewOrderId = null;
  const order = getOrder(Number(orderId));
  if (!order || Number(order.user_id) !== Number(user.id)) {
    return respondText(ctx, { text: 'Order tidak ditemukan.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const comment = String(text || '').trim().slice(0, 300);
  if (comment.length < 3) {
    session.awaiting = 'review_comment';
    session.awaitingReviewOrderId = orderId;
    return respondText(ctx, { text: 'Ulasan terlalu pendek. Kirim minimal 3 karakter.', keyboard: keyboard([[button('❌ Batal', 'rev:cancel')]]) });
  }
  const db = getDb();
  let review = db.prepare('SELECT * FROM reviews WHERE order_id = ? AND user_id = ?').get(order.code, user.id);
  if (review) {
    db.prepare('UPDATE reviews SET comment = ? WHERE id = ?').run(comment, review.id);
  } else {
    const info = db.prepare('INSERT INTO reviews (user_id, order_id, stars, comment, approved) VALUES (?, ?, 5, ?, 0)').run(user.id, order.code, comment);
    review = { id: info.lastInsertRowid };
  }
  const name = user.username ? `@${user.username}` : user.first_name || 'User';
  await notifyAdmin(
    `💬 <b>Testimoni baru menunggu persetujuan</b>\n<blockquote>Order: #${order.id} · ${escapeHtml(order.service_name || '')}\nUser: ${escapeHtml(name)}\nRating: ${'⭐'.repeat(Number(review.stars) || 5)}\nUlasan: ${escapeHtml(comment)}</blockquote>Setujui untuk memposting ke channel toko.`,
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Setujui & Posting', callback_data: `adm:rev:ok:${review.id}`, style: 'success' },
          { text: '❌ Tolak', callback_data: `adm:rev:no:${review.id}`, style: 'danger' },
        ]],
      },
    },
  ).catch(() => {});
  return respondText(ctx, {
    text: '✅ Ulasan terkirim dan menunggu persetujuan admin. Terima kasih!',
    keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
  });
}

/** Callback admin adm:rev:ok:<id> / adm:rev:no:<id>. */
export async function handleReviewAdminCallback(ctx, args) {
  const action = args[0];
  const id = Number(args[1]);
  const db = getDb();
  const review = db
    .prepare('SELECT r.*, u.username, u.first_name, o.service_name, o.id AS order_no FROM reviews r LEFT JOIN users u ON u.id = r.user_id LEFT JOIN skp_orders o ON o.code = r.order_id WHERE r.id = ?')
    .get(id);
  if (!review) return answerCb(ctx, 'Ulasan tidak ditemukan.', true);
  if (action === 'no') {
    db.prepare('UPDATE reviews SET approved = 0 WHERE id = ?').run(id);
    await answerCb(ctx, 'Testimoni tidak diposting.');
    return respondText(ctx, { text: `❌ Testimoni #${id} ditolak dan tidak diposting.`, keyboard: keyboard([[button('◀️ Panel Admin', 'adm:home')]]) });
  }
  if (action !== 'ok') return answerCb(ctx);
  if (review.approved === 1 && review.posted_at) return answerCb(ctx, 'Testimoni sudah diposting.');
  const channelId = config.reviewChannelId || getSetting('review_channel_id', '') || config.backupChannelId || config.adminGroupId;
  const name = review.username ? `@${review.username}` : review.first_name || 'Pelanggan';
  const caption = [
    `⭐ <b>Testimoni Pelanggan</b>`,
    `<blockquote>${'⭐'.repeat(Math.max(1, Number(review.stars) || 5))}\n${escapeHtml(review.comment || '(tanpa komentar)')}\n— ${escapeHtml(name)}${review.service_name ? ` · ${escapeHtml(review.service_name)}` : ''}</blockquote>`,
  ].join('\n');
  const bot = getBot();
  let posted = false;
  if (bot && channelId) {
    try {
      const chatId = /^-?\d+$/.test(String(channelId)) ? Number(channelId) : String(channelId);
      await bot.telegram.sendMessage(chatId, caption, { parse_mode: 'HTML' });
      posted = true;
    } catch (err) {
      console.warn('[review] gagal posting ke channel:', err?.description || err?.message || err);
    }
  }
  db.prepare('UPDATE reviews SET approved = 1, posted_at = ? WHERE id = ?').run(posted ? new Date().toISOString() : null, id);
  await answerCb(ctx, posted ? 'Testimoni diposting ke channel.' : 'Disetujui, tapi channel belum diatur / gagal kirim.');
  return respondText(ctx, {
    text: posted
      ? `✅ <b>Testimoni #${id} diposting</b> ke channel toko.`
      : `⚠️ <b>Testimoni #${id} disetujui</b>, tetapi channel posting belum diatur (atur REVIEW_CHANNEL_ID di Panel Admin → ✨ Aktivasi Fitur, atau isi BACKUP_CHANNEL_ID) atau bot gagal mengirim.`,
    keyboard: keyboard([[button('📢 Atur Channel Testimoni', 'adm:env:edit:REVIEW_CHANNEL_ID')], [button('◀️ Panel Admin', 'adm:home')]]),
  });
}

export function reviewSummary(limit = 5) {
  return getDb()
    .prepare('SELECT r.stars, r.comment, r.created_at, u.username FROM reviews r LEFT JOIN users u ON u.id = r.user_id ORDER BY r.id DESC LIMIT ?')
    .all(limit);
}

export function ratingStats() {
  return getDb().prepare('SELECT COUNT(*) AS total, COALESCE(AVG(stars), 0) AS avg FROM reviews').get();
}
