import { getDb, nowIso } from './index.js';

export function getSetting(key, fallback = null) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
  if (!row || row.value === null || row.value === undefined) return fallback;
  return row.value;
}

export function setSetting(key, value) {
  const text = value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value);
  getDb()
    .prepare(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(String(key), text);
  return value;
}

export function getJson(key, fallback = null) {
  const raw = getSetting(key);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export function setJson(key, value) {
  return setSetting(key, JSON.stringify(value));
}

export function getNumber(key, fallback = 0) {
  const raw = getSetting(key);
  const n = Number(raw);
  return raw === null || !Number.isFinite(n) ? fallback : n;
}

export function getAllSettings() {
  const out = {};
  for (const row of getDb().prepare('SELECT key, value FROM settings').all()) out[row.key] = row.value;
  return out;
}

export function deleteSetting(key) {
  getDb().prepare('DELETE FROM settings WHERE key = ?').run(String(key));
}

export function touchSetting(key) {
  setSetting(key, nowIso());
}
