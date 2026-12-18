import { getDb, nowIso, tx } from './index.js';

const PROVIDER = 'sekalipay';

export function lastDepositSnapshot(provider = PROVIDER) {
  const row = getDb()
    .prepare('SELECT * FROM deposit_logs WHERE provider_code = ? ORDER BY id DESC LIMIT 1')
    .get(provider);
  return row ? { balance: row.balance, at: row.created_at, source: row.snapshot_type } : null;
}

export function addDepositLog(balance, { type = 'sync', note = '', provider = PROVIDER } = {}) {
  const value = Math.trunc(Number(balance) || 0);
  const db = getDb();
  db.prepare('INSERT INTO deposit_logs (provider_code, balance, snapshot_type, note) VALUES (?, ?, ?, ?)').run(provider, value, type, note || null);
  db.prepare('INSERT INTO deposit_snapshots (provider_code, balance) VALUES (?, ?)').run(provider, value);
  return value;
}

export function reservedTotal(provider = PROVIDER) {
  const row = getDb()
    .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM deposit_holds WHERE provider_code = ? AND status = 'reserved'")
    .get(provider);
  return row?.n || 0;
}

/** Total modal yang di-hold, tanpa menghitung hold milik order tertentu (mis. saat retry order itu sendiri). */
export function reservedTotalExcept(orderId, provider = PROVIDER) {
  const row = getDb()
    .prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM deposit_holds WHERE provider_code = ? AND status = 'reserved' AND order_id != ?")
    .get(provider, String(orderId));
  return row?.n || 0;
}

/** Saldo deposit yang bisa dipakai = snapshot terakhir - modal yang masih di-hold. */
export function availableDeposit(provider = PROVIDER) {
  const snap = lastDepositSnapshot(provider);
  if (!snap) return null;
  return snap.balance - reservedTotal(provider);
}

export function reserveDeposit(orderId, amount, provider = PROVIDER) {
  const value = Math.trunc(Number(amount) || 0);
  const db = getDb();
  const existing = db.prepare("SELECT id FROM deposit_holds WHERE order_id = ? AND status = 'reserved'").get(String(orderId));
  if (existing) return existing.id;
  const info = db
    .prepare("INSERT INTO deposit_holds (order_id, provider_code, amount, status) VALUES (?, ?, ?, 'reserved')")
    .run(String(orderId), provider, value);
  return Number(info.lastInsertRowid);
}

/**
 * Hitung saldo tersedia (tanpa hold milik order ini) dan pasang hold dalam satu transaksi,
 * agar dua order yang diproses bersamaan tidak bisa memakai saldo yang sama.
 */
export function claimDeposit(orderId, amount, provider = PROVIDER) {
  const value = Math.trunc(Number(amount) || 0);
  return tx(() => {
    const snap = lastDepositSnapshot(provider);
    const available = snap ? snap.balance - reservedTotalExcept(orderId, provider) : null;
    if (available !== null && available < value) {
      return { ok: false, reason: 'insufficient', available, amount: value };
    }
    reserveDeposit(orderId, value, provider);
    return { ok: true, available, unknown: available === null };
  });
}

export function commitDeposit(orderId, provider = PROVIDER) {
  getDb()
    .prepare("UPDATE deposit_holds SET status = 'committed', updated_at = ? WHERE order_id = ? AND provider_code = ? AND status = 'reserved'")
    .run(nowIso(), String(orderId), provider);
}

export function releaseDeposit(orderId, provider = PROVIDER) {
  getDb()
    .prepare("UPDATE deposit_holds SET status = 'released', updated_at = ? WHERE order_id = ? AND provider_code = ? AND status = 'reserved'")
    .run(nowIso(), String(orderId), provider);
}

export function listDepositLogs(limit = 10) {
  return getDb().prepare('SELECT * FROM deposit_logs ORDER BY id DESC LIMIT ?').all(limit);
}

export function providerHealth() {
  const row = getDb().prepare('SELECT * FROM worker_heartbeat ORDER BY last_beat DESC LIMIT 1').get();
  return row || null;
}
