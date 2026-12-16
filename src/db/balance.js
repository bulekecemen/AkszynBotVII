import { getDb, nowIso } from './index.js';

export const BALANCE_TYPES = [
  'topup',
  'topup_manual',
  'topup_auto',
  'deduct',
  'admin_add',
  'admin_reduce',
  'refund_balance',
  'refund_manual',
  'bonus',
  'referral_commission',
  'voucher_credit',
];

export function getBalance(userId) {
  const row = getDb().prepare('SELECT balance FROM users WHERE id = ?').get(Number(userId));
  return row ? row.balance : 0;
}

function recordTx(userId, delta, type, meta = {}) {
  const db = getDb();
  const info = db
    .prepare(
      'INSERT INTO balance_transactions (user_id, amount, type, note, order_id, topup_id) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(Number(userId), delta, type, meta.note || null, meta.orderId || null, meta.topupId || null);
  return info.lastInsertRowid;
}

/** Tambah saldo secara atomik. Dipanggil juga di dalam transaksi lain (savepoint). */
export function creditBalance(userId, amount, type, meta = {}) {
  const value = Math.trunc(Number(amount) || 0);
  if (value <= 0) throw new Error('NOMINAL_TIDAK_VALID');
  const db = getDb();
  return db.transaction(() => {
    const user = db.prepare('SELECT id, balance FROM users WHERE id = ?').get(Number(userId));
    if (!user) throw new Error('USER_TIDAK_DITEMUKAN');
    db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(value, Number(userId));
    const txId = recordTx(userId, value, type, meta);
    return { balance: user.balance + value, txId };
  })();
}

/** Potong saldo secara atomik: cek saldo + potong dalam satu transaksi DB. */
export function debitBalance(userId, amount, type, meta = {}) {
  const value = Math.trunc(Number(amount) || 0);
  if (value <= 0) throw new Error('NOMINAL_TIDAK_VALID');
  const db = getDb();
  return db.transaction(() => {
    const user = db.prepare('SELECT id, balance FROM users WHERE id = ?').get(Number(userId));
    if (!user) throw new Error('USER_TIDAK_DITEMUKAN');
    if (user.balance < value) throw new Error('SALDO_TIDAK_CUKUP');
    db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(value, Number(userId));
    const txId = recordTx(userId, -value, type, meta);
    return { balance: user.balance - value, txId };
  })();
}

export function listTransactions(userId, limit = 5) {
  return getDb()
    .prepare('SELECT * FROM balance_transactions WHERE user_id = ? ORDER BY id DESC LIMIT ?')
    .all(Number(userId), limit);
}

export function sumBalance() {
  return getDb().prepare('SELECT COALESCE(SUM(balance), 0) AS n FROM users').get().n;
}

export function usersWithBalance() {
  return getDb().prepare('SELECT telegram_id FROM users WHERE balance > 0').all().map((r) => r.telegram_id);
}
