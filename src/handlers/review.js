import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { getOrder } from '../services/orders.js';
import { answerCb, respondText } from '../ui/respond.js';
import { button, keyboard } from '../keyboards/mainMenu.js';

/** rev:<orderId>:<stars> — rating bintang setelah order completed (REVIEW_ENABLED). */
export async function handleReviewCallback(ctx, user, parts) {
  if (!config.reviewEnabled) return answerCb(ctx);
  const orderId = Number(parts[1]);
  const stars = Math.max(1, Math.min(5, Number(parts[2]) || 0));
  const order = getOrder(orderId);
  if (!order || Number(order.user_id) !== Number(user.id)) return answerCb(ctx, 'Order tidak ditemukan.', true);
  const existing = getDb().prepare('SELECT id FROM reviews WHERE order_id = ? AND user_id = ?').get(order.code, user.id);
  if (existing) return answerCb(ctx, 'Rating sudah dikirim sebelumnya.');
  getDb().prepare('INSERT INTO reviews (user_id, order_id, stars) VALUES (?, ?, ?)').run(user.id, order.code, stars);
  await answerCb(ctx, 'Terima kasih atas ratingnya!');
  return respondText(ctx, {
    text: `⭐ <b>Terima kasih!</b>\nRating ${'⭐'.repeat(stars)} untuk order #${order.id} sudah tersimpan.`,
    keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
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
