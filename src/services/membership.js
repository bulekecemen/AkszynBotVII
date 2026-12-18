import { getDb } from '../db/index.js';
import { getUserById } from '../db/users.js';
import { rupiah } from '../ui/format.js';

/** Tier member: diskon khusus untuk order berikutnya. */
export const TIERS = [
  { key: 'bronze', name: 'Bronze', icon: '🥉', minSpend: 0, discountPercent: 0 },
  { key: 'silver', name: 'Silver', icon: '🥈', minSpend: 100_000, discountPercent: 1 },
  { key: 'gold', name: 'Gold', icon: '🥇', minSpend: 500_000, discountPercent: 2.5 },
  { key: 'diamond', name: 'Diamond', icon: '💎', minSpend: 1_500_000, discountPercent: 5 },
];

export function totalSpend(userId) {
  const row = getDb()
    .prepare("SELECT COALESCE(SUM(sell_amount), 0) AS total FROM skp_orders WHERE user_id = ? AND status = 'completed'")
    .get(Number(userId));
  return Number(row?.total) || 0;
}

export function tierForSpend(spend) {
  const value = Number(spend) || 0;
  let current = TIERS[0];
  for (const tier of TIERS) if (value >= tier.minSpend) current = tier;
  return current;
}

export function nextTier(tier) {
  const idx = TIERS.findIndex((t) => t.key === tier.key);
  return idx >= 0 && idx + 1 < TIERS.length ? TIERS[idx + 1] : null;
}

export function memberInfo(userId) {
  const spend = totalSpend(userId);
  const tier = tierForSpend(spend);
  const next = nextTier(tier);
  const user = getUserById(userId);
  return {
    tier,
    next,
    spend,
    points: Number(user?.points) || 0,
    toNext: next ? Math.max(0, next.minSpend - spend) : 0,
  };
}

/** Diskon tier dalam rupiah dari nominal setelah diskon voucher. */
export function tierDiscountFor(userId, amount) {
  const base = Math.max(0, Math.round(Number(amount) || 0));
  if (!userId || base <= 0) return 0;
  const tier = tierForSpend(totalSpend(userId));
  if (tier.discountPercent <= 0) return 0;
  return Math.min(base, Math.round((base * tier.discountPercent) / 100));
}

export function addPoints(userId, amount) {
  const value = Math.trunc(Number(amount) || 0);
  if (!userId || value <= 0) return 0;
  getDb().prepare('UPDATE users SET points = COALESCE(points, 0) + ? WHERE id = ?').run(value, Number(userId));
  return value;
}

export function pointsForOrder(sellAmount) {
  return Math.max(0, Math.floor((Number(sellAmount) || 0) / 1000));
}

export function memberText(user) {
  const info = memberInfo(user.id);
  const lines = [
    `${info.tier.icon} <b>Level: ${info.tier.name}</b> · ${info.points} poin`,
    info.tier.discountPercent > 0
      ? `Harga khusus member: diskon ${info.tier.discountPercent}% otomatis saat checkout.`
      : 'Capai Silver (total belanja Rp100.000) untuk diskon member 1%.',
  ];
  if (info.next) lines.push(`Kurang ${rupiah(info.toNext)} lagi untuk naik ke ${info.next.icon} ${info.next.name} (diskon ${info.next.discountPercent}%).`);
  else lines.push('Level tertinggi tercapai. Terima kasih sudah belanja!');
  return lines.join('\n');
}
