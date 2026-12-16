import { getDb, nowIso } from '../db/index.js';
import { activeUserIds } from '../db/users.js';
import { usersWithBalance } from '../db/balance.js';
import { getBot } from './notify.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Target broadcast: semua user / user aktif 30 hari / pemilik saldo. */
export function broadcastTargets(targetType) {
  const db = getDb();
  if (targetType === 'active') {
    const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
    return activeUserIds(since);
  }
  if (targetType === 'balance') return usersWithBalance();
  return db.prepare('SELECT telegram_id FROM users').all().map((r) => r.telegram_id);
}

export function createBroadcast({ targetType = 'all', message, createdBy = null, scheduledAt = null }) {
  const info = getDb()
    .prepare('INSERT INTO broadcasts (target_type, message, created_by, status, scheduled_at) VALUES (?, ?, ?, ?, ?)')
    .run(targetType, String(message).slice(0, 3800), createdBy, scheduledAt ? 'scheduled' : 'queued', scheduledAt);
  return getDb().prepare('SELECT * FROM broadcasts WHERE id = ?').get(info.lastInsertRowid);
}

/** Kirim broadcast dengan jeda anti-flood (±30 detik per 20 pesan), lewati user yang memblokir bot. */
export async function runBroadcast(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM broadcasts WHERE id = ?').get(Number(id));
  if (!row) return { ok: false, reason: 'Broadcast tidak ditemukan.' };
  if (row.status === 'done') return { ok: true, sent: row.sent_count, failed: row.failed_count };
  const bot = getBot();
  if (!bot) return { ok: false, reason: 'Bot belum terhubung.' };
  db.prepare("UPDATE broadcasts SET status = 'sending' WHERE id = ?").run(row.id);
  const targets = broadcastTargets(row.target_type);
  let sent = 0;
  let failed = 0;
  for (const telegramId of targets) {
    try {
      await bot.telegram.sendMessage(Number(telegramId), row.message, { parse_mode: 'HTML', disable_web_page_preview: true });
      sent += 1;
    } catch (err) {
      failed += 1; // termasuk user yang memblokir bot (403)
    }
    if (sent + failed < targets.length) await sleep(1500);
  }
  db.prepare("UPDATE broadcasts SET status = 'done', sent_count = ?, failed_count = ? WHERE id = ?").run(sent, failed, row.id);
  return { ok: true, sent, failed, total: targets.length };
}

export async function runDueBroadcasts() {
  const due = getDb().prepare("SELECT id FROM broadcasts WHERE status = 'scheduled' AND scheduled_at <= ?").all(nowIso());
  for (const row of due) await runBroadcast(row.id);
  return due.length;
}

export function broadcastHistory(limit = 10) {
  return getDb().prepare('SELECT * FROM broadcasts ORDER BY id DESC LIMIT ?').all(limit);
}
