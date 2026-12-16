import { getDb, nowIso } from './index.js';

export function logAdmin(adminId, action, targetType = null, targetId = null, note = null) {
  getDb()
    .prepare('INSERT INTO admin_logs (admin_id, action, target_type, target_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(adminId ?? null, action, targetType, targetId === null || targetId === undefined ? null : String(targetId), note, nowIso());
}

export function listAdminLogs(limit = 15) {
  return getDb().prepare('SELECT * FROM admin_logs ORDER BY id DESC LIMIT ?').all(limit);
}
