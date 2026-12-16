import { getDb, nowIso } from '../db/index.js';
import { creditBalance } from '../db/balance.js';
import { addPoints } from './membership.js';
import { rupiah } from '../ui/format.js';

const DAY_MS = 24 * 3600_000;

const PRIZES = [
  { type: 'balance', min: 200, max: 700, label: 'Saldo bonus', weight: 45 },
  { type: 'balance', min: 1000, max: 2000, label: 'Saldo bonus besar', weight: 15 },
  { type: 'points', values: [5, 10, 20], label: 'Poin member', weight: 30 },
  { type: 'balance', min: 100, max: 100, label: 'Saldo hiburan', weight: 10 },
];

function pickPrize() {
  const total = PRIZES.reduce((sum, p) => sum + p.weight, 0);
  let roll = Math.random() * total;
  for (const prize of PRIZES) {
    roll -= prize.weight;
    if (roll <= 0) return prize;
  }
  return PRIZES[0];
}

export function lastSpin(userId) {
  return getDb().prepare('SELECT * FROM spin_history WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(Number(userId)) || null;
}

export function spinCooldownLeft(userId) {
  const last = lastSpin(userId);
  if (!last) return 0;
  const at = new Date(last.created_at).getTime();
  // created_at SQLite CURRENT_TIMESTAMP dianggap UTC.
  const stamp = Number.isNaN(at) ? 0 : at;
  return Math.max(0, DAY_MS - (Date.now() - stamp));
}

/** Jalankan spin harian (1x per 24 jam). Hadiah langsung masuk saldo/poin. */
export function spinDaily(userId) {
  const wait = spinCooldownLeft(userId);
  if (wait > 0) {
    const hours = Math.ceil(wait / 3600_000);
    return { ok: false, reason: `Sudah spin hari ini. Coba lagi dalam ± ${hours} jam.` };
  }
  const prize = pickPrize();
  let value = 0;
  let label = prize.label;
  let detail = '';
  if (prize.type === 'balance') {
    value = prize.min + Math.floor(Math.random() * (prize.max - prize.min + 1));
    creditBalance(userId, value, 'bonus', { note: 'Hadiah spin harian' });
    detail = `Saldo +${rupiah(value)}`;
    label = `🎁 ${label}`;
  } else {
    value = prize.values[Math.floor(Math.random() * prize.values.length)];
    addPoints(userId, value);
    detail = `Poin +${value}`;
    label = `⭐ ${label}`;
  }
  getDb()
    .prepare('INSERT INTO spin_history (user_id, prize_type, prize_value, prize_label, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(Number(userId), prize.type, value, detail, nowIso());
  return { ok: true, type: prize.type, value, label, detail };
}
