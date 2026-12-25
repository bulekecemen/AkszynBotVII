import { getDb, nowIso } from './index.js';
import { config } from '../config.js';
import { normalizeLang } from '../ui/messages.js';

export function ensureUser(from) {
  if (!from?.id) return null;
  const db = getDb();
  const telegramId = Number(from.id);
  const existing = db.prepare('SELECT * FROM users WHERE telegram_id = ?').get(telegramId);
  if (existing) {
    const username = from.username || existing.username || null;
    const firstName = from.first_name || existing.first_name || null;
    if (username !== existing.username || firstName !== existing.first_name) {
      db.prepare('UPDATE users SET username = ?, first_name = ? WHERE id = ?').run(username, firstName, existing.id);
      existing.username = username;
      existing.first_name = firstName;
    }
    return existing;
  }
  const lang = normalizeLang(from.language_code, normalizeLang(config.defaultLang));
  const info = db
    .prepare('INSERT INTO users (telegram_id, username, first_name, balance, lang) VALUES (?, ?, ?, 0, ?)')
    .run(telegramId, from.username || null, from.first_name || null, lang);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
}

export function getUserById(id) {
  return getDb().prepare('SELECT * FROM users WHERE id = ?').get(Number(id)) || null;
}

export function getUserByTelegramId(telegramId) {
  return getDb().prepare('SELECT * FROM users WHERE telegram_id = ?').get(Number(telegramId)) || null;
}

export function findUser(query) {
  const text = String(query || '').trim().replace(/^@/, '');
  if (!text) return null;
  if (/^\d+$/.test(text)) {
    return getUserByTelegramId(text) || getUserById(text);
  }
  return getDb().prepare('SELECT * FROM users WHERE lower(username) = lower(?)').get(text) || null;
}

export function updateUser(id, patch) {
  const allowed = ['username', 'first_name', 'lang', 'verified_at'];
  const cols = [];
  const values = [];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (!cols.length) return getUserById(id);
  values.push(Number(id));
  getDb().prepare(`UPDATE users SET ${cols.join(', ')} WHERE id = ?`).run(...values);
  return getUserById(id);
}

export function setUserLang(id, lang) {
  return updateUser(id, { lang: normalizeLang(lang) });
}

export function markVerified(id, note = 'verified') {
  const now = nowIso();
  updateUser(id, { verified_at: now });
  getDb().prepare("INSERT INTO verify_passes (user_id, captcha_ok, channel1_ok, channel2_ok, passed_at, note) VALUES (?, 1, 1, 1, ?, ?)").run(Number(id), now, note);
  return getUserById(id);
}

export function listUsers({ query = '', limit = 50 } = {}) {
  const db = getDb();
  if (query) {
    const like = `%${String(query).replace(/^@/, '')}%`;
    return db
      .prepare(
        'SELECT * FROM users WHERE username LIKE ? OR first_name LIKE ? OR CAST(telegram_id AS TEXT) LIKE ? ORDER BY created_at DESC LIMIT ?',
      )
      .all(like, like, like, limit);
  }
  return db.prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT ?').all(limit);
}

export function countUsers() {
  return getDb().prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

export function activeUserIds(sinceIso) {
  return getDb()
    .prepare(
      `SELECT DISTINCT u.telegram_id FROM users u
       WHERE u.created_at >= ? OR EXISTS (SELECT 1 FROM skp_orders o WHERE o.user_id = u.id AND o.created_at >= ?)`,
    )
    .all(sinceIso, sinceIso)
    .map((r) => r.telegram_id);
}
