import crypto from 'node:crypto';
import { config, isAutoTopupEnabled, qrisProviderName, qrisApiKeyValue } from '../../config.js';
import { getDb } from '../../db/index.js';
import { api } from '../../api/client.js';
import { validateTopupAmount, updateTopup, creditAutoTopup, getTopup } from '../topup.js';
import { getOrder, getOrderByInvoiceRef, updateOrder } from '../../db/orders.js';
import { createSkpTopup, getSkpTopupByRef, activeSkpTopup, updateSkpTopup, payableChannelSkpTopups } from '../../db/skpTopups.js';
import { nowIso, tx } from '../../db/index.js';
import { pushOrderStatus } from '../orderStatus.js';
import { notifyAdmin } from '../notify.js';
import { escapeHtml, rupiah } from '../../ui/format.js';
import { qrStringCandidate } from '../qris.js';
import { getSmmAutoPaymentByRef } from '../../db/smmAutoPayments.js';
import { paySmmFromInvoiceRef } from '../smmAutoPay.js';

function newInvoiceRef() {
  return `TP-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
}

const PAID_STATUSES = new Set(['paid', 'completed', 'success', 'settled']);

function logTopupResponse() {}

/** Semua link pembayaran dari respons SekaliPay (tanpa duplikat, urutan tetap). */
export function paymentLinksOf(data) {
  const keys = [
    ['payment_link', 'Link Pembayaran'],
    ['payment_url', 'Link Pembayaran (URL)'],
    ['checkout_url', 'Link Checkout'],
    ['qr_link', 'Link Gambar QR'],
    ['qr_url', 'Link Gambar QR (URL)'],
  ];
  const seen = new Set();
  const out = [];
  for (const [key, label] of keys) {
    const value = data?.[key];
    if (typeof value !== 'string') continue;
    const url = value.trim();
    if (!url || !/^https?:\/\//i.test(url) || seen.has(url)) continue;
    seen.add(url);
    out.push({ key, label, url });
  }
  return out;
}

let channelCache = { list: [], at: 0 };
const CHANNEL_CACHE_MS = 60_000;

/** Ambil daftar channel dari GET /v1/balance/channels sesuai urutan API (aktif lebih dulu). */
export async function listPaymentChannels({ force = false } = {}) {
  if (!force && channelCache.at && Date.now() - channelCache.at < CHANNEL_CACHE_MS) return channelCache.list;
  const res = await api.channels();
  const list = Array.isArray(res?.data) ? res.data.filter((c) => c && typeof c === 'object' && c.service) : [];
  channelCache = { list, at: Date.now() };
  return list;
}

export function channelIsOn(channel) {
  return String(channel?.status || '').toLowerCase() === 'on';
}

/** Pilih channel berdasarkan kode service; bila tidak diisi, pilih QRIS aktif pertama. */
async function pickChannel(service) {
  const list = await listPaymentChannels({ force: true });
  if (service) {
    const found = list.find((c) => String(c.service) === String(service));
    return found || null;
  }
  const active = list.filter(channelIsOn);
  return (
    active.find((c) => /qris/i.test(String(c.type || ''))) ||
    active.find((c) => /qris|qr/i.test(`${c.name || ''} ${c.service || ''}`)) ||
    null
  );
}

async function pickQrisChannel() {
  try {
    return await pickChannel();
  } catch (err) {
    console.error('[qris] gagal ambil channel:', err?.code || err?.message);
    return null;
  }
}

/** Perkiraan biaya admin dari fee_flat + fee_percentage (bukan total bayar final). */
export function estimateChannelFee(channel, amount) {
  const flat = Number(channel?.fee_flat) || 0;
  const percent = Number(channel?.fee_percentage) || 0;
  return Math.max(0, Math.round(flat + (Number(amount) || 0) * percent / 100));
}

function sameHex(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (!x.length || x.length !== y.length) return false;
  try {
    return crypto.timingSafeEqual(x, y);
  } catch {
    return false;
  }
}

/**
 * Isi saldo otomatis via SekaliPay QRIS:
 * GET /v1/balance/channels -> POST /v1/balance {ref_id, code, amount}.
 */
async function fetchOldInvoice(ref) {
  try {
    const res = await api.trxDetail(ref);
    return res?.data || null;
  } catch {
    return null;
  }
}

function invoiceLinks(data) {
  const paymentLinks = paymentLinksOf(data || {});
  const paymentLink = paymentLinks.find((l) => l.key !== 'qr_link' && l.key !== 'qr_url')?.url || null;
  const qrLink = paymentLinks.find((l) => l.key === 'qr_link' || l.key === 'qr_url')?.url || null;
  const qrString = qrStringCandidate(data || {});
  return { paymentLinks, paymentLink, qrLink, qrString };
}

export async function createTopupInvoice(user, amount, service = null) {
  if (!isAutoTopupEnabled()) return { ok: false, reason: 'Isi saldo otomatis nonaktif.' };
  const check = validateTopupAmount(amount);
  if (!check.ok) return check;
  const value = check.value;
  // Satu user hanya boleh punya satu invoice top-up otomatis yang belum dibayar.
  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM topups WHERE user_id = ? AND method = 'auto' AND status IN ('pending','awaiting_payment') AND invoice_ref IS NOT NULL ORDER BY id DESC LIMIT 1")
    .get(Number(user.id));
  if (existing) {
    const expired = existing.expires_at && new Date(existing.expires_at).getTime() < Date.now();
    if (expired) {
      updateTopup(existing.id, { status: 'expired' });
    } else {
      // Bila ternyata sudah lunas, kredit dulu lalu izinkan invoice baru.
      const paid = await checkTopupPayment(existing);
      if (paid?.reason === 'Invoice sudah dikreditkan.') {
        updateTopup(existing.id, { status: 'paid', paid_at: existing.paid_at || nowIso() });
      } else if (!paid?.ok) {
        const oldData = await fetchOldInvoice(existing.invoice_ref);
        const links = invoiceLinks(oldData);
        return {
          ok: true,
          reused: true,
          topup: existing,
          qrImage: null,
          paymentLink: links.paymentLink,
          paymentLinks: links.paymentLinks,
          qrLink: links.qrLink,
          qrString: links.qrString,
          data: oldData || {},
          price: existing.price || existing.amount,
          totalBill: existing.unique_amount || existing.amount,
          channelName: existing.channel || 'SekaliPay',
          channelType: '',
          virtualAccount: oldData?.virtual_account || null,
          checkoutUrl: oldData?.checkout_url || oldData?.checkoutUrl || null,
          feeEstimate: 0,
          feeFlat: 0,
          feePercent: 0,
          expiresAt: existing.expires_at,
          virtualAccountNote: '',
          oldData,
        };
      }
    }
  }
  let channel = null;
  try {
    channel = await pickChannel(service);
  } catch (err) {
    console.error('[qris] gagal ambil channel:', err?.code || err?.message);
    return { ok: false, reason: 'Daftar channel pembayaran SekaliPay belum bisa diambil. Coba lagi nanti.' };
  }
  if (!channel?.service) {
    return { ok: false, reason: service ? 'Channel pembayaran tidak ditemukan di SekaliPay.' : 'Channel QRIS otomatis belum tersedia di provider.' };
  }
  if (!channelIsOn(channel)) {
    return { ok: false, reason: `Channel ${channel.name || channel.service} sedang sementara tidak tersedia. Pilih channel lain.` };
  }
  const min = Number(channel.minimum) || 0;
  const max = Number(channel.maximum) || 0;
  if (min && value < min) return { ok: false, reason: `Minimal isi saldo lewat ${channel.name || channel.service} ${rupiah(min)}.` };
  if (max && value > max) return { ok: false, reason: `Maksimal isi saldo lewat ${channel.name || channel.service} ${rupiah(max)}.` };
  const invoiceRef = newInvoiceRef();
  const fallbackExpiry = new Date(Date.now() + config.topupTtlHours * 3600_000).toISOString();
  const info = getDb()
    .prepare(
      "INSERT INTO topups (user_id, amount, unique_amount, method, channel, invoice_ref, status, expires_at) VALUES (?, ?, ?, 'auto', ?, ?, 'pending', ?)",
    )
    .run(Number(user.id), value, value, channel.service, invoiceRef, fallbackExpiry);
  const topup = getTopup(info.lastInsertRowid);

  try {
    let data = {};
    let fromOldInvoice = false;
    try {
      const res = await api.topup({ ref_id: invoiceRef, code: channel.service, amount: value });
      data = res?.data || {};
    } catch (firstErr) {
      if (firstErr?.code === 'REF_ID_ALREADY_EXIST') {
        data = (await fetchOldInvoice(invoiceRef)) || {};
        fromOldInvoice = true;
      } else {
        throw firstErr;
      }
    }
    // Bila qr_link/link pembayaran belum ada, ulangi POST dengan ref_id yang SAMA (idempoten).
    // Bila provider membalas REF_ID_ALREADY_EXIST, ambil invoice lama dan tampilkan itu; jangan buat invoice baru.
    let retries = 0;
    while (!fromOldInvoice && !data.qr_link && !data.payment_url && !data.payment_link && !qrStringCandidate(data) && retries < 5) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      try {
        const res = await api.topup({ ref_id: invoiceRef, code: channel.service, amount: value });
        data = res?.data || {};
      } catch (retryErr) {
        if (retryErr?.code === 'REF_ID_ALREADY_EXIST') {
          const old = await fetchOldInvoice(invoiceRef);
          if (old) {
            data = old;
            fromOldInvoice = true;
            break;
          }
          // Invoice lama tidak bisa dibaca: berhenti retry, pakai data terakhir; jangan buat ref baru.
          break;
        }
        throw retryErr;
      }
      retries += 1;
    }
    const realRef = data.ref_id || invoiceRef;
    // Total bayar final selalu dari field amount respons POST /v1/balance.
    const totalBill = Number(data.amount) || value;
    const price = Number(data.price) > 0 ? Number(data.price) : value;
    const expiresAt = data.expired_at || data.expires_at || fallbackExpiry;
    updateTopup(topup.id, {
      invoice_ref: realRef,
      provider_invoice: data.invoice || null,
      price,
      channel: data.payment_code || channel.service,
      unique_amount: totalBill,
      expires_at: expiresAt,
    });
    const paymentLinks = paymentLinksOf(data);
    const paymentLink = paymentLinks.find((l) => l.key !== 'qr_link' && l.key !== 'qr_url')?.url || null;
    const qrLink = paymentLinks.find((l) => l.key === 'qr_link' || l.key === 'qr_url')?.url || null;
    const qrString = qrStringCandidate(data);
    return {
      ok: true,
      topup: getTopup(topup.id),
      qrImage: null,
      paymentLink,
      paymentLinks,
      qrLink,
      qrString,
      data,
      price,
      totalBill,
      channelName: channel.name || channel.service,
      channelType: channel.type || '',
      virtualAccount: data.virtual_account || null,
      checkoutUrl: data.checkout_url || data.checkoutUrl || null,
      feeEstimate: estimateChannelFee(channel, value),
      feeFlat: Number(channel.fee_flat) || 0,
      feePercent: Number(channel.fee_percentage) || 0,
    };
  } catch (err) {
    console.error('[qris] gagal buat invoice:', err?.code || err?.message);
    updateTopup(topup.id, { status: 'rejected', note: String(err?.code || err?.message || 'gagal') });
    return { ok: false, reason: 'Gagal membuat tagihan pembayaran. Coba lagi nanti.' };
  }
}

function verifySignature(rawBody, signature, payload) {
  if (!signature) return false;
  // Signature webhook SekaliPay: SHA256(ref_id:invoice:status:webhook_secret).
  if (config.sekalipayWebhookSecret && payload?.data) {
    const event = payload.event || '';
    const status = event === 'order.item.sent' ? 'item.sent' : event === 'webhook.test' ? 'test' : (payload.data.status || '');
    const raw = [payload.data.ref_id || '', payload.data.invoice || '', status, config.sekalipayWebhookSecret].join(':');
    const expected = crypto.createHash('sha256').update(raw).digest('hex');
    if (sameHex(expected, signature)) return true;
  }
  // Callback QRIS generik: HMAC-SHA256(raw body, API key SekaliPay).
  const apiKey = qrisApiKeyValue();
  if (!apiKey) return false;
  const expected = crypto.createHmac('sha256', apiKey).update(rawBody).digest('hex');
  return sameHex(expected, signature);
}

/** Pembayaran QRIS otomatis: wajib signature valid, lalu kredit saldo sekali. */
export async function handleQrisCallback(rawBody, signature) {
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody || '');
  let payload = {};
  try {
    payload = JSON.parse(body);
  } catch {
    return { status: 400, body: { error: 'INVALID_JSON' } };
  }
  if (!verifySignature(body, signature, payload)) return { status: 401, body: { error: 'INVALID_SIGNATURE' } };
  const data = payload?.data || payload;
  const ref = data.ref_id || data.invoice || data.merchant_ref_id;
  const event = String(payload?.event || '').toLowerCase();
  const eventPaid = ['order.paid', 'order.completed', 'payment.paid', 'balance.topup'].includes(event);
  const status = String(data.status || payload?.status || (eventPaid ? 'paid' : '')).toLowerCase();
  if (!ref) return { status: 400, body: { error: 'MISSING_REF' } };
  if (!PAID_STATUSES.has(status) && !eventPaid) return { status: 200, body: { status: 'ignored' } };
  const result = creditAutoTopup(ref, Number(data.amount) || 0, 'Callback QRIS otomatis');
  if (result.ok) {
    return { status: 200, body: { status: 'ok', amount: rupiah(result.topup?.amount || 0) } };
  }
  if (result.reason === 'Invoice sudah dikreditkan.') {
    return { status: 200, body: { status: 'ok', duplicate: true } };
  }
  // Tagihan pembayaran otomatis Jasa sosmed: jalankan order setelah terbayar.
  if (getSmmAutoPaymentByRef(ref)) {
    const paidSmm = await paySmmFromInvoiceRef(ref, 'Callback QRIS otomatis');
    if (paidSmm?.ok || paidSmm?.processing) {
      return { status: 200, body: { status: 'ok', smm: paidSmm.payment?.ref || ref } };
    }
    return { status: 200, body: { status: 'ignored' } };
  }
  // Bukan topup saldo: cek invoice QRIS order (ref_id maupun nomor invoice provider).
  const order = getOrderByInvoiceRef(ref);
  if (order) {
    const paid = await payOrderFromQrisInvoice(ref, 'Callback QRIS otomatis');
    if (paid.ok) return { status: 200, body: { status: 'ok', order: order.id } };
  }
  notifyAdmin(`⚠️ <b>Callback QRIS</b>\nRef: ${escapeHtml(ref)}\n${escapeHtml(result.reason || '')}`).catch(() => {});
  return { status: 200, body: { status: 'ignored', amount: rupiah(result.topup?.amount || 0) } };
}

export const ORDER_PAYMENT_TTL_MINS = 15;

function hasPaymentInfo(data) {
  return Boolean(data?.qr_link || data?.qr_url || data?.payment_url || data?.payment_link || data?.checkout_url || qrStringCandidate(data));
}

function linksFromStored(topup) {
  const stored = Array.isArray(topup?.paymentLinks) ? topup.paymentLinks : [];
  const paymentLinks = stored.filter((l) => l && typeof l.url === 'string' && /^https?:\/\//i.test(l.url));
  const paymentLink = paymentLinks.find((l) => l.key !== 'qr_link' && l.key !== 'qr_url')?.url || topup?.payment_link || null;
  const qrLink = paymentLinks.find((l) => l.key === 'qr_link' || l.key === 'qr_url')?.url || topup?.qr_link || null;
  const qrString = topup?.qr_string || null;
  return { paymentLinks, paymentLink, qrLink, qrString };
}

function reusedOrderResult(order, oldData, topup) {
  const fromProvider = invoiceLinks(oldData || {});
  const fromStore = linksFromStored(topup);
  const paymentLinks = fromProvider.paymentLinks.length ? fromProvider.paymentLinks : fromStore.paymentLinks;
  const paymentLink = fromProvider.paymentLink || fromStore.paymentLink;
  const qrLink = fromProvider.qrLink || fromStore.qrLink;
  const qrString = fromProvider.qrString || fromStore.qrString;
  const totalBill = Number(oldData?.amount) > 0
    ? Number(oldData.amount)
    : Number(topup?.unique_amount) || Number(order.payment_amount) || Number(order.unique_amount) || Number(order.sell_amount) || 0;
  return {
    ok: true,
    reused: true,
    order,
    topup,
    qrImage: null,
    expiresAt: topup?.expires_at || order.expires_at,
    paymentLink,
    paymentLinks,
    qrLink,
    qrString,
    // Sertakan QR yang tersimpan agar bisa digambar ulang walau data invoice lama kosong.
    data: {
      ...(oldData || {}),
      ...(qrLink ? { qr_link: qrLink } : {}),
      ...(qrString ? { qr_string: qrString } : {}),
    },
    totalBill,
    channelName: topup?.channel_name || 'SekaliPay',
    channelType: '',
    virtualAccount: oldData?.virtual_account || topup?.virtual_account || null,
  };
}

/** Buat invoice pembayaran order memakai channel SekaliPay (QRIS/VA/E-Wallet, sesuai pilihan). */
export async function createOrderInvoice(order, service = null) {
  if (!isQrisActive()) return { ok: false, reason: 'Pembayaran otomatis nonaktif.' };
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (!['draft', 'waiting_payment', 'awaiting_payment'].includes(order.status)) return { ok: false, reason: 'Order ini sudah diproses.' };
  const fresh = getOrder(order.id) || order;
  // Satu order hanya boleh punya satu tagihan aktif. Tampilkan tagihan lama bila belum kedaluwarsa.
  const existing = activeSkpTopup(fresh.id, 'channel');
  if (existing && existing.status === 'waiting_payment') {
    const expired = existing.expires_at && new Date(existing.expires_at).getTime() < Date.now();
    if (expired) {
      updateSkpTopup(existing.id, { status: 'expired' });
    } else {
      const paid = await checkOrderPayment(fresh);
      if (paid?.ok) {
        return { ok: false, paid: true, reason: 'Pembayaran order ini sudah diterima dan sedang diproses.' };
      }
      const oldData = await fetchOldInvoice(existing.ref);
      return reusedOrderResult(fresh, oldData || null, existing);
    }
  } else if (existing) {
    // Tagihan channel sudah pernah dibuat untuk order ini dan menunggu pengecekan.
    const paid = await checkOrderPayment(fresh);
    if (paid?.ok) return { ok: false, paid: true, reason: 'Pembayaran order ini sudah diterima dan sedang diproses.' };
    const oldData = await fetchOldInvoice(existing.ref);
    return reusedOrderResult(fresh, oldData || null, existing);
  }
  let channel = null;
  try {
    channel = service ? await pickChannel(service) : await pickQrisChannel();
  } catch (err) {
    console.error('[qris] gagal ambil channel order:', err?.code || err?.message);
    return { ok: false, reason: 'Daftar metode pembayaran belum bisa diambil. Coba lagi nanti.' };
  }
  if (!channel?.service) return { ok: false, reason: 'Metode pembayaran tidak ditemukan di provider.' };
  if (!channelIsOn(channel)) return { ok: false, reason: `Metode ${channel.name || channel.service} sedang sementara tidak tersedia. Pilih metode lain.` };
  const min = Number(channel.minimum) || 0;
  const max = Number(channel.maximum) || 0;
  if ((min && fresh.sell_amount < min) || (max && fresh.sell_amount > max)) {
    return { ok: false, reason: `Nominal order di luar batas ${channel.name || 'metode'} (${rupiah(min)} – ${rupiah(max)}).` };
  }
  const invoiceRef = `INV-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
  try {
    let data = {};
    let fromOldInvoice = false;
    try {
      const res = await api.topup({ ref_id: invoiceRef, code: channel.service, amount: fresh.sell_amount });
      logTopupResponse('order', res);
      data = res?.data || {};
    } catch (firstErr) {
      if (firstErr?.code === 'REF_ID_ALREADY_EXIST') {
        data = (await fetchOldInvoice(invoiceRef)) || {};
        fromOldInvoice = true;
      } else {
        throw firstErr;
      }
    }
    // Bila link/QR belum siap, ulangi POST dengan ref_id yang SAMA (idempoten).
    let retries = 0;
    while (!fromOldInvoice && !hasPaymentInfo(data) && retries < 5) {
      await new Promise((resolve) => setTimeout(resolve, 4000));
      try {
        const res = await api.topup({ ref_id: invoiceRef, code: channel.service, amount: fresh.sell_amount });
        logTopupResponse('order', res);
        data = res?.data || {};
      } catch (retryErr) {
        if (retryErr?.code === 'REF_ID_ALREADY_EXIST') {
          const old = await fetchOldInvoice(invoiceRef);
          if (old) {
            data = old;
            fromOldInvoice = true;
            break;
          }
          break;
        }
        throw retryErr;
      }
      retries += 1;
    }
    if (fromOldInvoice && !data.invoice && !data.ref_id && !hasPaymentInfo(data)) {
      return { ok: false, reason: 'Tagihan order sudah pernah dibuat, tetapi detailnya belum bisa diambil dari SekaliPay. Coba lagi nanti.' };
    }
    const realRef = data.ref_id || invoiceRef;
    const totalBill = Number(data.amount) > 0 ? Number(data.amount) : Number(fresh.sell_amount) || 0;
    const providerPrice = Number(data.price) > 0 ? Number(data.price) : Number(fresh.sell_amount) || 0;
    const expiresAt = data.expired_at || data.expires_at || new Date(Date.now() + ORDER_PAYMENT_TTL_MINS * 60_000).toISOString();
    const { paymentLinks, paymentLink, qrLink, qrString } = invoiceLinks(data);
    const flowData = { ...(fresh.flowData || {}) };
    flowData.qris_payment = {
      provider_invoice: data.invoice || null,
      bill_amount: totalBill,
      price_amount: providerPrice,
      payment_links: paymentLinks,
      payment_link: paymentLink,
      qr_link: qrLink,
      qr_string: qrString,
      channel_name: channel.name || channel.service,
      channel_type: channel.type || '',
      virtual_account: data.virtual_account || null,
    };
    // Tagihan dicatat di skp_topups (tabel khusus order SekaliPay, terpisah dari saldo user).
    const topup = createSkpTopup({
      orderId: fresh.id,
      userId: fresh.user_id,
      ref: realRef,
      method: 'channel',
      channel: channel.service,
      channelName: channel.name || channel.service,
      amount: Number(fresh.sell_amount) || 0,
      uniqueAmount: totalBill,
      price: providerPrice,
      providerInvoice: data.invoice || null,
      qrLink,
      qrString,
      paymentLink,
      paymentLinks,
      virtualAccount: data.virtual_account || null,
      status: 'waiting_payment',
      expiresAt,
    });
    const updated = updateOrder(fresh.id, {
      payment_method: 'qris',
      status: 'waiting_payment',
      invoice_ref: realRef,
      provider_invoice: data.invoice || null,
      payment_amount: totalBill,
      expires_at: expiresAt,
      unique_amount: totalBill,
      flow_data: flowData,
    });
    if (PAID_STATUSES.has(String(data.status || '').toLowerCase())) {
      const paid = await payOrderFromQrisInvoice(realRef, 'Invoice QRIS langsung lunas');
      return { ok: false, paid: true, reason: paid.ok ? 'Pembayaran order ini sudah diterima dan sedang diproses.' : 'Status pembayaran belum bisa dipastikan.' };
    }
    return {
      ok: true,
      order: updated,
      topup,
      qrImage: null,
      expiresAt,
      paymentLink,
      paymentLinks,
      qrLink,
      qrString,
      data,
      totalBill,
      price: providerPrice,
      channelName: channel.name || channel.service,
      channelType: channel.type || '',
      virtualAccount: data.virtual_account || null,
    };
  } catch (err) {
    console.error('[qris] gagal buat invoice order:', err?.code || err?.message);
    return { ok: false, reason: 'Gagal membuat tagihan pembayaran. Coba lagi nanti.' };
  }
}

/** Tandai order lunas dari invoice channel lalu proses ke provider (idempoten). */
export async function payOrderFromQrisInvoice(ref, note = '') {
  const topup = getSkpTopupByRef(ref);
  const order = topup ? getOrder(topup.order_id) : getOrderByInvoiceRef(ref);
  if (!order) return { ok: false, reason: 'Invoice order tidak ditemukan.' };
  if (order.status === 'completed') return { ok: true, order };
  if (!['waiting_payment', 'awaiting_payment', 'draft', 'expired'].includes(order.status)) {
    return { ok: false, reason: `Order berstatus ${order.status}.` };
  }
  if (order.paid_at) return { ok: true, order };
  // Tandai lunas secara atomik agar callback dan polling tidak memproses dua kali.
  const paid = tx(() => {
    const fresh = getOrder(order.id);
    if (!fresh || fresh.paid_at || !['waiting_payment', 'awaiting_payment', 'draft', 'expired'].includes(fresh.status)) return null;
    // Tagihan yang sudah kedaluwarsa tidak lagi terkunci sebagai aktif, jadi pakai topup yang ditemukan lewat ref.
    const target = topup && Number(topup.order_id) === Number(fresh.id) ? topup : activeSkpTopup(fresh.id, 'channel');
    if (target && target.status !== 'paid') updateSkpTopup(target.id, { status: 'paid', paid_at: nowIso() });
    return updateOrder(fresh.id, {
      status: 'awaiting_provider',
      payment_method: 'qris',
      paid_at: nowIso(),
      unique_amount: null,
      note: fresh.note ? `${fresh.note} | ${note}` : note || 'QRIS otomatis',
    });
  });
  if (!paid) return { ok: true, order: getOrder(order.id) };
  await pushOrderStatus(paid).catch(() => {});
  const { processOrder } = await import('../orders.js');
  await processOrder(order.id);
  return { ok: true, order: getOrder(order.id) };
}

const MUTATION_PAGE_SIZE = 100;
const MUTATION_MAX_PAGES = 5;

/** Cari mutasi kredit topup yang invoice-nya cocok dengan salah satu ref (cek beberapa halaman). */
async function paidMutationFor(refs) {
  const wanted = new Set(refs.filter(Boolean).map(String));
  if (!wanted.size) return null;
  try {
    for (let page = 1; page <= MUTATION_MAX_PAGES; page += 1) {
      const mut = await api.mutations({ type: 'topup', direction: 'credit', per_page: MUTATION_PAGE_SIZE, page });
      const list = Array.isArray(mut?.data) ? mut.data : [];
      const hit = list.find((m) => {
        const inv = String(m?.invoice || '');
        const ref = String(m?.ref_id || '');
        return (inv && wanted.has(inv)) || (ref && wanted.has(ref));
      });
      if (hit) return hit;
      // Berhenti bila halaman terakhir atau tidak ada halaman berikutnya.
      const meta = mut?.meta || mut;
      const lastPage = Number(meta?.last_page ?? meta?.total_pages ?? meta?.page_count);
      if (Number.isFinite(lastPage) && lastPage > 0 && page >= lastPage) break;
      if (mut?.links && 'next' in mut.links && !mut.links.next) break;
      if (meta && 'has_more' in meta && !meta.has_more) break;
      if (list.length < MUTATION_PAGE_SIZE) break;
    }
    return null;
  } catch {
    return null;
  }
}

/** Cek satu topup otomatis: utama lewat mutasi credit topup yang cocok invoice, cadangan lewat detail trx. */
export async function checkTopupPayment(topup) {
  if (!topup) return { ok: false, reason: 'Topup tidak ditemukan.' };
  // 1) Utama: mutation type=topup direction=credit dengan invoice yang cocok.
  const hit = await paidMutationFor([topup.provider_invoice, topup.invoice_ref]);
  if (hit) {
    return creditAutoTopup(topup.invoice_ref, topup.price ?? topup.amount, 'Mutasi topup SekaliPay');
  }
  // 2) Cadangan: GET /v1/trx/:ref menyatakan paid.
  try {
    const res = await api.trxDetail(topup.invoice_ref);
    const status = String(res?.data?.status || '').toLowerCase();
    if (PAID_STATUSES.has(status)) {
      const paidPrice = Number(res?.data?.price) > 0 ? Number(res.data.price) : (topup.price ?? topup.amount);
      return creditAutoTopup(topup.invoice_ref, paidPrice, 'Cek status QRIS otomatis');
    }
  } catch {
    /* status belum bisa dicek */
  }
  return { ok: false, reason: 'Belum lunas.' };
}

/** Cek pembayaran invoice channel order: mutasi kredit topup SekaliPay, lalu detail trx sebagai cadangan. */
export async function checkOrderPayment(order) {
  const topup = activeSkpTopup(order?.id, 'channel') || getSkpTopupByRef(order?.invoice_ref || '');
  const ref = topup?.ref || order?.invoice_ref;
  if (!order || !ref) return { ok: false, reason: 'Invoice order tidak ditemukan.' };
  const refs = [topup?.provider_invoice, topup?.ref, order.provider_invoice, order.flowData?.qris_payment?.provider_invoice, order.invoice_ref];
  const hit = await paidMutationFor(refs);
  if (hit) return payOrderFromQrisInvoice(ref, 'Mutasi topup SekaliPay');
  try {
    const res = await api.trxDetail(ref);
    const status = String(res?.data?.status || '').toLowerCase();
    if (PAID_STATUSES.has(status)) return payOrderFromQrisInvoice(ref, 'Cek status QRIS otomatis');
  } catch {
    /* status belum bisa dicek */
  }
  return { ok: false, reason: 'Belum lunas.' };
}

/** Polling topup saldo QRIS: cek mutasi + status bayar via GET /v1/trx/:ref (dipanggil sweep 60 detik). */
export async function pollQrisTopups(limit = 10) {
  if (!isQrisActive()) return 0;
  const rows = getDb()
    .prepare("SELECT id FROM topups WHERE method = 'auto' AND status IN ('pending','awaiting_payment') AND invoice_ref IS NOT NULL ORDER BY id ASC LIMIT ?")
    .all(limit);
  let changed = 0;
  for (const row of rows) {
    const topup = getTopup(row.id);
    if (!topup) continue;
    try {
      const result = await checkTopupPayment(topup);
      if (result.ok) changed += 1;
    } catch {
      /* status belum bisa dicek */
    }
  }
  return changed;
}

/** Batas waktu tagihan kedaluwarsa tetap dicek agar pembayaran yang masuk terlambat tidak hilang. */
export const EXPIRED_PAYMENT_GRACE_MS = 24 * 60 * 60_000;

/** Job skp_topup (25 dtk): cek tagihan channel di skp_topups & kedaluwarsa 15 menit. */
export async function pollQrisOrders(limit = 10) {
  if (!isQrisActive()) return 0;
  const rows = payableChannelSkpTopups(limit, EXPIRED_PAYMENT_GRACE_MS);
  let changed = 0;
  for (const topup of rows) {
    const order = getOrder(topup.order_id);
    if (!order) continue;
    if (topup.status === 'expired') {
      // Tagihan baru kedaluwarsa: tetap cek pembayaran yang masuk sedikit terlambat.
      if (order.status !== 'expired') {
        updateSkpTopup(topup.id, { status: 'cancelled', note: 'Order tidak lagi menunggu tagihan channel' });
        changed += 1;
        continue;
      }
      try {
        const paid = await checkOrderPayment(order);
        if (paid?.ok) changed += 1;
      } catch {
        /* status belum bisa dicek */
      }
      continue;
    }
    if (!['waiting_payment', 'awaiting_payment'].includes(order.status)) {
      // Order sudah dibatalkan/kedaluwarsa/berpindah metode: tutup tagihan channel.
      updateSkpTopup(topup.id, { status: 'cancelled', note: 'Order tidak lagi menunggu tagihan channel' });
      changed += 1;
      continue;
    }
    // Cek pembayaran dulu sebelum menandai kedaluwarsa agar pembayaran tepat waktu tidak hilang.
    try {
      const paid = await checkOrderPayment(order);
      if (paid?.ok) {
        changed += 1;
        continue;
      }
    } catch {
      /* status belum bisa dicek */
    }
    const expiresAt = topup.expires_at || order.expires_at;
    if (expiresAt && new Date(expiresAt).getTime() < Date.now()) {
      updateSkpTopup(topup.id, { status: 'expired' });
      const expired = updateOrder(order.id, { status: 'expired', unique_amount: null });
      await pushOrderStatus(expired).catch(() => {});
      const user = getDb().prepare('SELECT telegram_id FROM users WHERE id = ?').get(Number(order.user_id));
      if (user?.telegram_id) {
        const { notifyUser } = await import('../notify.js');
        notifyUser(user.telegram_id, `⌛ <b>Invoice order #${order.id} kedaluwarsa</b>\nBuat order baru bila masih ingin membeli.`).catch(() => {});
      }
      changed += 1;
    }
  }
  return changed;
}

export function isQrisActive() {
  return isAutoTopupEnabled();
}
