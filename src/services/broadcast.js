import { getDb, nowIso } from '../db/index.js';
import { activeUserIds } from '../db/users.js';
import { usersWithBalance } from '../db/balance.js';
import { getBot } from './notify.js';
import { escapeHtml } from '../ui/format.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MAX_CHANNELS = 20;

/** Target broadcast: semua user / user aktif 30 hari / pemilik saldo. Channel diatur terpisah. */
export function broadcastTargets(targetType) {
  const db = getDb();
  if (targetType === 'channel') return [];
  if (targetType === 'active') {
    const since = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
    return activeUserIds(since);
  }
  if (targetType === 'balance') return usersWithBalance();
  return db.prepare('SELECT telegram_id FROM users').all().map((r) => r.telegram_id);
}

/** Pisahkan input channel (@nama atau ID -100...) menjadi daftar unik dan valid. */
export function parseChannels(input) {
  const seen = new Set();
  const out = [];
  for (const raw of String(input || '').split(/[,\s]+/)) {
    let value = raw.trim();
    if (!value) continue;
    if (!value.startsWith('@') && !/^-?\d+$/.test(value)) value = `@${value}`;
    const valid = /^@[A-Za-z][A-Za-z0-9_]{3,}$/.test(value) || /^-?\d{5,}$/.test(value);
    if (!valid || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
    if (out.length >= MAX_CHANNELS) break;
  }
  return out;
}

/** Baris pembuka broadcast: "📢 Broadcast dari @username". */
export function broadcastHeader(sender) {
  const name = String(sender || '').trim();
  return name ? `📢 <b>Broadcast dari ${escapeHtml(name)}</b>` : '📢 <b>Broadcast</b>';
}

export function createBroadcast({
  targetType = 'all',
  message,
  createdBy = null,
  scheduledAt = null,
  channelTarget = null,
  sender = null,
}) {
  const info = getDb()
    .prepare(
      'INSERT INTO broadcasts (target_type, message, created_by, status, scheduled_at, channel_target, sender) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      targetType,
      String(message).slice(0, 3800),
      createdBy,
      scheduledAt ? 'scheduled' : 'queued',
      scheduledAt,
      channelTarget ? parseChannels(channelTarget).join(', ') || null : null,
      sender ? String(sender).slice(0, 64) : null,
    );
  return getDb().prepare('SELECT * FROM broadcasts WHERE id = ?').get(info.lastInsertRowid);
}

/** Kirim broadcast dengan jeda anti-flood (±30 detik per 20 pesan), lewati user yang memblokir bot. */
export async function runBroadcast(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM broadcasts WHERE id = ?').get(Number(id));
  if (!row) return { ok: false, reason: 'Broadcast tidak ditemukan.' };
  if (row.status === 'done') {
    return {
      ok: true,
      sent: row.sent_count,
      failed: row.failed_count,
      channelSent: row.channel_sent || 0,
      channelFailed: row.channel_failed || 0,
    };
  }
  const bot = getBot();
  if (!bot) return { ok: false, reason: 'Bot belum terhubung.' };
  db.prepare("UPDATE broadcasts SET status = 'sending' WHERE id = ?").run(row.id);
  const text = `${broadcastHeader(row.sender)}\n\n${row.message}`;
  const options = { parse_mode: 'HTML', disable_web_page_preview: true };
  const targets = broadcastTargets(row.target_type);
  let sent = 0;
  let failed = 0;
  for (const telegramId of targets) {
    try {
      await bot.telegram.sendMessage(Number(telegramId), text, options);
      sent += 1;
    } catch (err) {
      failed += 1; // termasuk user yang memblokir bot (403)
    }
    if (sent + failed < targets.length) await sleep(1500);
  }
  const channels = parseChannels(row.channel_target || '');
  let channelSent = 0;
  let channelFailed = 0;
  const channelErrors = [];
  for (const chatId of channels) {
    try {
      await bot.telegram.sendMessage(chatId, text, options);
      channelSent += 1;
    } catch (err) {
      channelFailed += 1;
      channelErrors.push(`${chatId}: ${err.description || err.message || 'gagal'}`);
    }
    if (channelSent + channelFailed < channels.length) await sleep(1500);
  }
  db.prepare(
    "UPDATE broadcasts SET status = 'done', sent_count = ?, failed_count = ?, channel_sent = ?, channel_failed = ? WHERE id = ?",
  ).run(sent, failed, channelSent, channelFailed, row.id);
  return { ok: true, sent, failed, total: targets.length, channelSent, channelFailed, channelErrors };
}

export async function runDueBroadcasts() {
  const due = getDb().prepare("SELECT id FROM broadcasts WHERE status = 'scheduled' AND scheduled_at <= ?").all(nowIso());
  for (const row of due) await runBroadcast(row.id);
  return due.length;
}

export function broadcastHistory(limit = 10) {
  return getDb().prepare('SELECT * FROM broadcasts ORDER BY id DESC LIMIT ?').all(limit);
}
