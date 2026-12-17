import crypto from 'node:crypto';
import { config, isAutoTopupEnabled, qrisProviderName, qrisApiKeyValue } from '../../config.js';
import { getDb } from '../../db/index.js';
import { api } from '../../api/client.js';
import { resolveQrImage } from '../qris.js';
import { validateTopupAmount, updateTopup, creditAutoTopup, getTopup } from '../topup.js';
import { getOrder, getOrderByInvoiceRef, updateOrder } from '../../db/orders.js';
import { nowIso } from '../../db/index.js';
import { pushOrderStatus } from '../orderStatus.js';
import { notifyAdmin } from '../notify.js';
import { escapeHtml, rupiah } from '../../ui/format.js';

function newInvoiceRef() {
  return `TP-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
}

/**
 * Isi saldo otomatis (opsional). Hanya aktif bila PAYMENT_AUTO_ENABLED=true dan
 * QRIS_PROVIDER + QRIS_API_KEY terisi. Bila nonaktif, tombol disembunyikan.
 */
export async function createTopupInvoice(user, amount) {
  if (!isAutoTopupEnabled()) return { ok: false, reason: 'Isi saldo otomatis nonaktif.' };
  const check = validateTopupAmount(amount);
  if (!check.ok) return check;
  const value = check.value;
  const invoiceRef = newInvoiceRef();
  const expiresAt = new Date(Date.now() + config.topupTtlHours * 3600_000).toISOString();
  const info = getDb()
    .prepare(
      "INSERT INTO topups (user_id, amount, unique_amount, method, channel, invoice_ref, status, expires_at) VALUES (?, ?, ?, 'auto', ?, ?, 'pending', ?)",
    )
    .run(Number(user.id), value, value, qrisProviderName(), invoiceRef, expiresAt);
  const topup = getTopup(info.lastInsertRowid);

  try {
    let channelCode = null;
    try {
      const channels = await api.channels();
      const list = Array.isArray(channels?.data) ? channels.data : [];
      const qris = list.find((c) => c.status === 'on' && /qris|qr/i.test(`${c.name || ''} ${c.service || ''} ${c.code || ''}`));
      channelCode = qris?.service || qris?.code || qris?.id || null;
    } catch {
      channelCode = null;
    }
    if (!channelCode) {
      updateTopup(topup.id, { status: 'rejected', note: 'Channel QRIS tidak tersedia' });
      return { ok: false, reason: 'Channel QRIS otomatis belum tersedia di provider.' };
    }
    const res = await api.topup({ ref_id: invoiceRef, code: channelCode, amount: value });
    const data = res?.data || {};
    const realRef = data.ref_id || data.invoice || invoiceRef;
    updateTopup(topup.id, { invoice_ref: realRef, channel: channelCode });
    const qrImage = await resolveQrImage(data);
    return { ok: true, topup: getTopup(topup.id), qrImage, data };
  } catch (err) {
    console.error('[qris] gagal buat invoice:', err?.code || err?.message);
    updateTopup(topup.id, { status: 'rejected', note: String(err?.code || err?.message || 'gagal') });
    return { ok: false, reason: 'Gagal membuat tagihan QRIS. Coba lagi nanti.' };
  }
}

function verifySignature(rawBody, signature) {
  const apiKey = qrisApiKeyValue();
  if (!signature || !apiKey) return false;
  const expected = crypto.createHmac('sha256', apiKey).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature));
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/** Callback pembayaran QRIS otomatis: wajib signature valid, lalu kredit saldo sekali. */
export async function handleQrisCallback(rawBody, signature) {
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  if (!verifySignature(body, signature)) return { status: 401, body: { error: 'INVALID_SIGNATURE' } };
  let payload = {};
  try {
    payload = JSON.parse(body);
  } catch {
    return { status: 400, body: { error: 'INVALID_JSON' } };
  }
  const data = payload?.data || payload;
  const ref = data.ref_id || data.invoice || data.merchant_ref_id;
  const status = String(data.status || payload?.status || '').toLowerCase();
  if (!ref) return { status: 400, body: { error: 'MISSING_REF' } };
  if (!['paid', 'completed', 'success', 'settled'].includes(status)) return { status: 200, body: { status: 'ignored' } };
  const result = creditAutoTopup(ref, Number(data.amount) || 0, 'Callback QRIS otomatis');
  if (result.ok) {
    return { status: 200, body: { status: 'ok', amount: rupiah(result.topup?.amount || 0) } };
  }
  // Bukan topup saldo: cek invoice QRIS order.
  const order = getOrderByInvoiceRef(ref);
  if (order) {
    const paid = await payOrderFromQrisInvoice(ref, 'Callback QRIS otomatis');
    if (paid.ok) return { status: 200, body: { status: 'ok', order: order.id } };
  }
  notifyAdmin(`⚠️ <b>Callback QRIS</b>\nRef: ${escapeHtml(ref)}\n${escapeHtml(result.reason || '')}`).catch(() => {});
  return { status: 200, body: { status: 'ignored', amount: rupiah(result.topup?.amount || 0) } };
}

export const ORDER_PAYMENT_TTL_MINS = 15;

async function pickQrisChannel() {
  try {
    const channels = await api.channels();
    const list = Array.isArray(channels?.data) ? channels.data : [];
    const qris = list.find((c) => c.status === 'on' && /qris|qr/i.test(`${c.name || ''} ${c.service || ''} ${c.code || ''}`));
    return qris?.service || qris?.code || qris?.id || null;
  } catch {
    return null;
  }
}

/** Buat invoice QRIS untuk order (TTL 15 menit). */
export async function createOrderInvoice(order) {
  if (!isQrisActive()) return { ok: false, reason: 'Pembayaran QRIS otomatis nonaktif.' };
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (!['draft', 'awaiting_payment'].includes(order.status)) return { ok: false, reason: 'Order ini sudah diproses.' };
  const channelCode = await pickQrisChannel();
  if (!channelCode) return { ok: false, reason: 'Channel QRIS otomatis belum tersedia di provider.' };
  const invoiceRef = `INV-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
  try {
    const res = await api.topup({ ref_id: invoiceRef, code: channelCode, amount: order.sell_amount });
    const data = res?.data || {};
    const realRef = data.ref_id || data.invoice || invoiceRef;
    const expiresAt = new Date(Date.now() + ORDER_PAYMENT_TTL_MINS * 60_000).toISOString();
    const updated = updateOrder(order.id, {
      payment_method: 'qris',
      status: 'awaiting_payment',
      invoice_ref: realRef,
      expires_at: expiresAt,
      unique_amount: null,
    });
    const qrImage = await resolveQrImage(data);
    return { ok: true, order: updated, qrImage, expiresAt };
  } catch (err) {
    console.error('[qris] gagal buat invoice order:', err?.code || err?.message);
    return { ok: false, reason: 'Gagal membuat tagihan QRIS. Coba lagi nanti.' };
  }
}

/** Tandai order lunas dari invoice QRIS lalu proses ke provider (idempoten). */
export async function payOrderFromQrisInvoice(ref, note = '') {
  const order = getOrderByInvoiceRef(ref);
  if (!order) return { ok: false, reason: 'Invoice order tidak ditemukan.' };
  if (order.status === 'completed') return { ok: true, order };
  if (!['awaiting_payment', 'draft', 'expired'].includes(order.status)) return { ok: true, order };
  if (order.paid_at) return { ok: true, order };
  const paid = updateOrder(order.id, {
    status: 'awaiting_provider',
    payment_method: 'qris',
    paid_at: nowIso(),
    unique_amount: null,
    note: order.note ? `${order.note} | ${note}` : note || 'QRIS otomatis',
  });
  await pushOrderStatus(paid).catch(() => {});
  const { processOrder } = await import('../orders.js');
  await processOrder(order.id);
  return { ok: true, order: getOrder(order.id) };
}

/** Polling order QRIS: cek status bayar & kedaluwarsa 15 menit (dipanggil sweep 60 detik). */
export async function pollQrisOrders(limit = 10) {
  if (!isQrisActive()) return 0;
  const db = getDb();
  const rows = db
    .prepare("SELECT id FROM orders WHERE payment_method = 'qris' AND status = 'awaiting_payment' AND invoice_ref IS NOT NULL ORDER BY id ASC LIMIT ?")
    .all(limit);
  let changed = 0;
  for (const row of rows) {
    const order = getOrder(row.id);
    if (!order) continue;
    if (order.expires_at && new Date(order.expires_at).getTime() < Date.now()) {
      const expired = updateOrder(order.id, { status: 'expired', unique_amount: null });
      await pushOrderStatus(expired).catch(() => {});
      const user = getDb().prepare('SELECT telegram_id FROM users WHERE id = ?').get(Number(order.user_id));
      if (user?.telegram_id) {
        const { notifyUser } = await import('../notify.js');
        notifyUser(user.telegram_id, `⌛ <b>Invoice QRIS order #${order.id} kedaluwarsa</b>\nBuat order baru bila masih ingin membeli.`).catch(() => {});
      }
      changed += 1;
      continue;
    }
    try {
      const res = await api.trxDetail(order.invoice_ref);
      const status = String(res?.data?.status || '').toLowerCase();
      if (['paid', 'completed', 'success', 'settled'].includes(status)) {
        await payOrderFromQrisInvoice(order.invoice_ref, 'Cek status QRIS otomatis');
        changed += 1;
      }
    } catch {
      /* status belum bisa dicek */
    }
  }
  return changed;
}

export function isQrisActive() {
  return isAutoTopupEnabled();
}
