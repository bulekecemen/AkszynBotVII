import { getDb } from '../db/index.js';
import { config } from '../config.js';
import { getJson, getSetting, setJson } from '../db/settings.js';
import { topReferrers } from './referral.js';

function maskName(row, privacy) {
  const name = row.username ? `@${row.username}` : row.first_name || `User ${row.user_id}`;
  if (!privacy) return name;
  return name
    .replace(/@/g, '')
    .split(/\s+/)
    .map((part) => (part ? `${part[0]}${'*'.repeat(Math.max(1, Math.min(4, part.length - 1)))}` : ''))
    .join(' ');
}

export function computeLeaderboard() {
  const db = getDb();
  const privacy = getSetting('leaderboard_privacy', '0') === '1';
  const buyers = db
    .prepare(
      `SELECT u.id AS user_id, u.username, u.first_name, COUNT(*) AS orders, SUM(o.sell_amount) AS total
       FROM skp_orders o JOIN users u ON u.id = o.user_id
       WHERE o.status = 'completed' GROUP BY o.user_id ORDER BY total DESC LIMIT 10`,
    )
    .all()
    .map((row, index) => ({ ...row, rank: index + 1, name: maskName(row, privacy) }));
  const referrers = topReferrers(10).map((row, index) => ({
    ...row, rank: index + 1, name: maskName(row, privacy),
  }));
  return { buyers, referrers, privacy, at: new Date().toISOString() };
}

/** Cache harian di settings agar tidak menghitung ulang tiap dibuka. */
export function getLeaderboard({ force = false } = {}) {
  if (!config.leaderboardEnabled) return null;
  const today = new Date().toISOString().slice(0, 10);
  const cache = getJson('leaderboard_cache', null);
  if (!force && cache && cache.date === today && cache.data) return cache.data;
  const data = computeLeaderboard();
  setJson('leaderboard_cache', { date: today, data });
  return data;
}
