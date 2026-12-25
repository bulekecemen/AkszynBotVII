import { getDb, nowIso } from './index.js';

// Tabel skp_topups: tagihan pembayaran order katalog SekaliPay
// (channel top up reseller / transfer manual). Terpisah dari tabel topups (isi saldo user).

const ALLOWED = [
  'status', 'proof_file_id', 'note', 'paid_at', 'updated_at', 'channel', 'channel_name',
  'amount', 'unique_amount', 'price', 'provider_invoice', 'qr_link', 'qr_string',
  'payment_link', 'payment_links', 'virtual_account', 'expires_at', 'method', 'ref',
];

function withLinks(row) {
  if (!row) return null;
  let links = [];
  try {
    links = row.payment_links ? JSON.parse(row.payment_links) : [];
  } catch {
    links = [];
  }
  return { ...row, paymentLinks: Array.isArray(links) ? links : [] };
}

export function createSkpTopup(data) {
  const db = getDb();
  const now = nowIso();
  const info = db
    .prepare(
      `INSERT INTO skp_topups (order_id, user_id, ref, method, channel, channel_name, amount, unique_amount, price,
        provider_invoice, qr_link, qr_string, payment_link, payment_links, virtual_account, status, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(data.orderId), Number(data.userId), String(data.ref), data.method || 'channel',
      data.channel || null, data.channelName || null, Number(data.amount) || 0,
      data.uniqueAmount ?? null, data.price ?? null, data.providerInvoice || null,
      data.qrLink || null, data.qrString || null, data.paymentLink || null,
      JSON.stringify(Array.isArray(data.paymentLinks) ? data.paymentLinks : []),
      data.virtualAccount || null, data.status || 'waiting_payment', data.expiresAt || null, now, now,
    );
  return getSkpTopup(Number(info.lastInsertRowid));
}

export function getSkpTopup(id) {
  return withLinks(getDb().prepare('SELECT * FROM skp_topups WHERE id = ?').get(Number(id)));
}

export function getSkpTopupByRef(ref) {
  const key = String(ref || '');
  if (!key) return null;
  return withLinks(
    getDb().prepare('SELECT * FROM skp_topups WHERE ref = ? OR provider_invoice = ? ORDER BY id DESC LIMIT 1').get(key, key),
  );
}

export function updateSkpTopup(id, patch) {
  const cols = [];
  const values = [];
  for (const key of ALLOWED) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(key === 'payment_links' && typeof patch[key] === 'object' ? JSON.stringify(patch[key]) : patch[key]);
    }
  }
  if (!cols.length) return getSkpTopup(id);
  cols.push('updated_at = ?');
  values.push(nowIso(), Number(id));
  getDb().prepare(`UPDATE skp_topups SET ${cols.join(', ')} WHERE id = ?`).run(...values);
  return getSkpTopup(id);
}

/** Tagihan aktif (belum lunas) milik satu order. method: 'channel' | 'manual' | undefined. */
export function activeSkpTopup(orderId, method = null) {
  const db = getDb();
  if (method) {
    return withLinks(
      db
        .prepare("SELECT * FROM skp_topups WHERE order_id = ? AND method = ? AND status IN ('waiting_payment','waiting_confirmation') ORDER BY id DESC LIMIT 1")
        .get(Number(orderId), String(method)),
    );
  }
  return withLinks(
    db
      .prepare("SELECT * FROM skp_topups WHERE order_id = ? AND status IN ('waiting_payment','waiting_confirmation') ORDER BY id DESC LIMIT 1")
      .get(Number(orderId)),
  );
}

export function latestSkpTopup(orderId) {
  return withLinks(getDb().prepare('SELECT * FROM skp_topups WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(Number(orderId)));
}

/** Job skp_topup 25 dtk: tagihan channel yang masih menunggu pembayaran. */
export function waitingChannelSkpTopups(limit = 10) {
  return getDb()
    .prepare("SELECT * FROM skp_topups WHERE method = 'channel' AND status = 'waiting_payment' AND ref IS NOT NULL ORDER BY id ASC LIMIT ?")
    .all(limit)
    .map(withLinks);
}

/** Tagihan channel yang perlu dicek: menunggu bayar lebih dulu, lalu yang baru kedaluwarsa (masih dalam grace). */
export function payableChannelSkpTopups(limit = 10, graceMs = 24 * 60 * 60_000) {
  const cutoff = new Date(Date.now() - Math.max(0, Number(graceMs) || 0)).toISOString();
  return getDb()
    .prepare(
      `SELECT * FROM skp_topups WHERE method = 'channel' AND ref IS NOT NULL
        AND (
          status = 'waiting_payment'
          OR (status = 'expired' AND expires_at IS NOT NULL AND expires_at >= ? AND (paid_at IS NULL OR paid_at = ''))
        )
       ORDER BY CASE WHEN status = 'waiting_payment' THEN 0 ELSE 1 END, id ASC LIMIT ?`,
    )
    .all(cutoff, limit)
    .map(withLinks);
}

/** Tagihan transfer manual yang menunggu konfirmasi admin (sudah ada bukti / klaim bayar). */
export function waitingManualSkpTopups(limit = 10) {
  return getDb()
    .prepare("SELECT * FROM skp_topups WHERE method = 'manual' AND status = 'waiting_confirmation' ORDER BY id ASC LIMIT ?")
    .all(limit)
    .map(withLinks);
}

export function countWaitingManualSkpTopups() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM skp_topups WHERE method = 'manual' AND status = 'waiting_confirmation'").get().n;
}

export function countWaitingBalanceOrders() {
  return getDb()
    .prepare("SELECT COUNT(*) AS n FROM skp_orders WHERE status = 'submit_failed' OR (status = 'processing' AND provider_status IN ('submit_failed','waiting_balance'))")
    .get().n;
}

/** Tandai tagihan order lunas (dipanggil setelah pembayaran terverifikasi). */
export function markSkpTopupPaid(orderId, method = null) {
  const topup = activeSkpTopup(orderId, method);
  if (!topup) return null;
  return updateSkpTopup(topup.id, { status: 'paid', paid_at: nowIso() });
}

/** Batalkan semua tagihan aktif order (order dibatalkan / diganti metode). */
export function cancelActiveSkpTopups(orderId, note = '') {
  const rows = getDb()
    .prepare("SELECT id FROM skp_topups WHERE order_id = ? AND status IN ('waiting_payment','waiting_confirmation')")
    .all(Number(orderId));
  for (const row of rows) updateSkpTopup(row.id, { status: 'cancelled', note: note || 'Dibatalkan' });
  return rows.length;
}

export function expireSkpTopupsForOrder(orderId) {
  const rows = getDb()
    .prepare("SELECT id FROM skp_topups WHERE order_id = ? AND status IN ('waiting_payment','waiting_confirmation')")
    .all(Number(orderId));
  for (const row of rows) updateSkpTopup(row.id, { status: 'expired' });
  return rows.length;
}
