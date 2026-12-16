import { getDb, nowIso } from './index.js';

/* Jalur Node (USE_RUST_WORKER=false) tetap memakai tabel provider_jobs,
   provider_events, dan worker_heartbeat agar idempotensi & audit sama. */

export function upsertJob({ orderId, providerCode, destination, qty, sellAmount, costAmount, idempotencyKey }) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM provider_jobs WHERE idempotency_key = ?').get(idempotencyKey);
  if (existing) return existing;
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO provider_jobs (order_id, provider_code, destination, qty, sell_amount, cost_amount, status, idempotency_key, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .run(String(orderId), String(providerCode), destination || '', qty || 1, sellAmount || 0, costAmount || 0, idempotencyKey, now, now);
  return db.prepare('SELECT * FROM provider_jobs WHERE id = ?').get(info.lastInsertRowid);
}

export function updateJob(id, patch) {
  const allowed = ['status', 'provider_ref', 'attempts', 'last_error', 'updated_at'];
  const cols = [];
  const values = [];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(patch[key]);
    }
  }
  if (!cols.length) return;
  cols.push('updated_at = ?');
  values.push(nowIso(), Number(id));
  getDb().prepare(`UPDATE provider_jobs SET ${cols.join(', ')} WHERE id = ?`).run(...values);
}

export function getJobByOrder(orderId) {
  return getDb().prepare('SELECT * FROM provider_jobs WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(String(orderId)) || null;
}

export function logProviderEvent(event, rawBody, signatureValid) {
  getDb()
    .prepare('INSERT INTO provider_events (event, raw_body, signature_valid, created_at) VALUES (?, ?, ?, ?)')
    .run(event || null, typeof rawBody === 'string' ? rawBody.slice(0, 20000) : JSON.stringify(rawBody || {}).slice(0, 20000), signatureValid ? 1 : 0, nowIso());
}

export function workerStatus(maxAgeMs = 60_000) {
  const row = getDb().prepare('SELECT * FROM worker_heartbeat ORDER BY last_beat DESC LIMIT 1').get();
  if (!row) return { alive: false, lastBeat: null, version: null };
  const age = Date.now() - new Date(row.last_beat).getTime();
  return { alive: age <= maxAgeMs, lastBeat: row.last_beat, version: row.version, workerId: row.worker_id };
}
