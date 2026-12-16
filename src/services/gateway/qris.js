import crypto from 'node:crypto';
import { config, isAutoTopupEnabled } from '../../config.js';
import { getDb } from '../../db/index.js';
import { api } from '../../api/client.js';
import { resolveQrImage } from '../qris.js';
import { validateTopupAmount, updateTopup, creditAutoTopup, getTopup } from '../topup.js';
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
    .run(Number(user.id), value, value, config.qrisProvider, invoiceRef, expiresAt);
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
  if (!signature || !config.qrisApiKey) return false;
  const expected = crypto.createHmac('sha256', config.qrisApiKey).update(rawBody).digest('hex');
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
  if (!result.ok) notifyAdmin(`⚠️ <b>Callback QRIS</b>\nRef: ${escapeHtml(ref)}\n${escapeHtml(result.reason || '')}`).catch(() => {});
  return { status: 200, body: { status: result.ok ? 'ok' : 'ignored', amount: rupiah(result.topup?.amount || 0) } };
}

export function isQrisActive() {
  return isAutoTopupEnabled();
}
