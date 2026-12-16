import { getDb, tx } from '../db/index.js';
import { config } from '../config.js';
import { getUserById, getUserByTelegramId } from '../db/users.js';
import { creditBalance } from '../db/balance.js';

/** Simpan hubungan referral saat user baru pertama kali /start ref_<telegramId>. */
export function registerReferral(newUserId, referrerTelegramId) {
  if (!config.referralEnabled) return false;
  const referrer = getUserByTelegramId(Number(referrerTelegramId));
  if (!referrer || referrer.id === newUserId) return false;
  const existing = getDb().prepare('SELECT id FROM referrals WHERE referee_id = ?').get(Number(newUserId));
  if (existing) return false;
  getDb().prepare("INSERT INTO referrals (referrer_id, referee_id, commission, status) VALUES (?, ?, 0, 'pending')").run(referrer.id, Number(newUserId));
  return true;
}

/** Komisi referral dari omzet order completed (type=referral_commission). */
export function payReferralCommission(order) {
  if (!config.referralEnabled) return 0;
  // Komisi dibayarkan untuk setiap order selesai dari teman yang direferensikan.
  const referral = getDb().prepare('SELECT * FROM referrals WHERE referee_id = ?').get(Number(order.user_id));
  if (!referral) return 0;
  const commission = Math.max(0, Math.round(((Number(order.sell_amount) || 0) * config.referralCommissionPercent) / 100));
  tx(() => {
    if (commission > 0) {
      creditBalance(referral.referrer_id, commission, 'referral_commission', { note: `Komisi referral order ${order.code}`, orderId: order.code });
    }
    getDb().prepare("UPDATE referrals SET commission = commission + ?, status = 'paid' WHERE id = ?").run(commission, referral.id);
  });
  return commission;
}

export function referralStats(userId) {
  const db = getDb();
  const count = db.prepare('SELECT COUNT(*) AS n FROM referrals WHERE referrer_id = ?').get(Number(userId)).n;
  const total = db.prepare('SELECT COALESCE(SUM(commission), 0) AS n FROM referrals WHERE referrer_id = ?').get(Number(userId)).n;
  return { count, total };
}

export function topReferrers(limit = 10) {
  return getDb()
    .prepare(
      `SELECT r.referrer_id AS user_id, u.username, u.first_name, COUNT(*) AS refs, SUM(r.commission) AS commission
       FROM referrals r JOIN users u ON u.id = r.referrer_id GROUP BY r.referrer_id ORDER BY commission DESC LIMIT ?`,
    )
    .all(limit);
}

export function referrerOfUser(userId) {
  const row = getDb().prepare('SELECT referrer_id FROM referrals WHERE referee_id = ?').get(Number(userId));
  return row ? getUserById(row.referrer_id) : null;
}
