// Pembayaran otomatis (QRIS SekaliPay) untuk order Jasa sosmed.
// Alur: buat tagihan QRIS -> pembayaran terverifikasi (webhook/callback/polling) ->
// order Jasa sosmed dijalankan otomatis dan hasilnya dikirim ke user.
import { config, isAutoTopupEnabled } from '../config.js';
import { getDb } from '../db/index.js';
import { api } from '../api/client.js';
import { buildConfiguredSmmPanelClient } from './smmPanelClient.js';
import { recordSmmPanelOrder } from '../db/smmPanelOrders.js';
import { creditBalance } from '../db/balance.js';
import { notifyAdmin, notifyUser } from './notify.js';
import { escapeHtml, rupiah, truncate } from '../ui/format.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { qrStringCandidate } from './qris.js';
import {
  claimSmmAutoPayment,
  createSmmAutoPayment,
  getSmmAutoPayment,
  getSmmAutoPaymentByRef,
  updateSmmAutoPayment,
} from '../db/smmAutoPayments.js';

const SMM_PAYMENT_TTL_MINS = 15;
const PAID_STATUSES = new Set(['paid', 'completed', 'success', 'settled']);
const MUTATION_PAGE_SIZE = 100;
const MUTATION_MAX_PAGES = 5;

/** Pembayaran otomatis hanya aktif bila pembayaran saldo SMM aktif dan QRIS SekaliPay aktif. */
export function isSmmAutoPayAvailable() {
  return Boolean(config.smmPanelPaymentEnabled && isAutoTopupEnabled());
}

function newSmmRef() {
  return `SMM-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
}

function paymentLinksOf(data) {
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

function hasPaymentInfo(data) {
  return Boolean(
    data?.qr_link ||
      data?.qr_url ||
      data?.payment_url ||
      data?.payment_link ||
      data?.checkout_url ||
      qrStringCandidate(data),
  );
}

function parseLinks(row) {
  try {
    const parsed = JSON.parse(row?.payment_links || '[]');
    return Array.isArray(parsed) ? parsed.filter((l) => l && typeof l.url === 'string') : [];
  } catch {
    return [];
  }
}

function reusedInvoice(row) {
  const paymentLinks = parseLinks(row);
  const data = {
    ...(row.qr_link ? { qr_link: row.qr_link } : {}),
    ...(row.qr_string ? { qr_string: row.qr_string } : {}),
  };
  return {
    ok: true,
    reused: true,
    payment: row,
    qrLink: row.qr_link || null,
    qrString: row.qr_string || null,
    data,
    totalBill: Number(row.bill_amount) || Number(row.amount) || 0,
    channelName: row.channel_name || 'SekaliPay',
    virtualAccount: row.virtual_account || null,
    paymentLinks,
    paymentLink: row.payment_link || null,
    expiresAt: row.expires_at,
  };
}

async function pickQrisChannel() {
  const res = await api.channels();
  const list = Array.isArray(res?.data) ? res.data.filter((c) => c && typeof c === 'object' && c.service) : [];
  if (!list.length) return null;
  const active = list.filter((c) => String(c?.status || '').toLowerCase() === 'on');
  return (
    active.find((c) => /qris/i.test(String(c.type || ''))) ||
    active.find((c) => /qris|qr/i.test(`${c.name || ''} ${c.service || ''}`)) ||
    null
  );
}

/** Buat (atau pakai ulang) tagihan QRIS untuk satu order Jasa sosmed. */
export async function createSmmAutoInvoice({ user, telegramId, order, serviceName, quantity, amount, type }) {
  if (!isSmmAutoPayAvailable()) return { ok: false, reason: 'Pembayaran otomatis nonaktif.' };
  const total = Math.trunc(Number(amount) || 0);
  if (!Number.isFinite(total) || total <= 0) return { ok: false, reason: 'Total pembayaran tidak valid.' };
  if (!user?.id) return { ok: false, reason: 'Data akun belum siap. Kirim /start lalu coba lagi.' };

  const payload = JSON.stringify({
    order,
    serviceName: String(serviceName || ''),
    quantity: Number(quantity) || null,
    type: type || (order?.komen !== undefined ? 'comments' : 'default'),
  });

  const db = getDb();
  const existing = db
    .prepare("SELECT * FROM smm_auto_payments WHERE telegram_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1")
    .get(Number(telegramId) || 0);
  if (existing && existing.expires_at && new Date(existing.expires_at).getTime() < Date.now()) {
    updateSmmAutoPayment(existing.id, { status: 'expired' });
  } else if (existing && existing.payload === payload && Number(existing.amount) === total) {
    return reusedInvoice(existing);
  } else if (existing) {
    return {
      ok: false,
      reason: 'Masih ada tagihan pembayaran otomatis yang belum selesai. Selesaikan tagihan itu dulu.',
    };
  }

  let channel = null;
  try {
    channel = await pickQrisChannel();
  } catch (err) {
    console.error('[smm-pay] gagal ambil channel:', err?.code || err?.message);
    return { ok: false, reason: 'Daftar metode pembayaran belum bisa diambil. Coba lagi nanti.' };
  }
  if (!channel?.service) return { ok: false, reason: 'Metode QRIS otomatis belum tersedia di provider.' };
  const min = Number(channel.minimum) || 0;
  const max = Number(channel.maximum) || 0;
  if ((min && total < min) || (max && total > max)) {
    return {
      ok: false,
      reason: `Nominal order di luar batas ${channel.name || 'metode'} (${rupiah(min)} – ${rupiah(max)}).`,
    };
  }

  const ref = newSmmRef();
  const fallbackExpiry = new Date(Date.now() + SMM_PAYMENT_TTL_MINS * 60_000).toISOString();
  const id = createSmmAutoPayment({
    telegramId,
    userId: user.id,
    ref,
    amount: total,
    billAmount: total,
    channel: channel.service,
    channelName: channel.name || channel.service,
    payload,
    serviceName,
    expiresAt: fallbackExpiry,
  });

  try {
    let data = {};
    let fromOldInvoice = false;
    try {
      const res = await api.topup({ ref_id: ref, code: channel.service, amount: total });
      data = res?.data || {};
    } catch (firstErr) {
      if (firstErr?.code === 'REF_ID_ALREADY_EXIST') {
        data = (await api.trxDetail(ref).catch(() => null))?.data || {};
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
        const res = await api.topup({ ref_id: ref, code: channel.service, amount: total });
        data = res?.data || {};
      } catch (retryErr) {
        if (retryErr?.code === 'REF_ID_ALREADY_EXIST') {
          const old = (await api.trxDetail(ref).catch(() => null))?.data;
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
    const realRef = data.ref_id || ref;
    const totalBill = Number(data.amount) > 0 ? Number(data.amount) : total;
    const expiresAt = data.expired_at || data.expires_at || fallbackExpiry;
    const paymentLinks = paymentLinksOf(data);
    const paymentLink = paymentLinks.find((l) => l.key !== 'qr_link' && l.key !== 'qr_url')?.url || null;
    const qrLink = paymentLinks.find((l) => l.key === 'qr_link' || l.key === 'qr_url')?.url || null;
    const qrString = qrStringCandidate(data);
    updateSmmAutoPayment(id, {
      ref: realRef,
      provider_invoice: data.invoice || null,
      bill_amount: totalBill,
      qr_link: qrLink,
      qr_string: qrString,
      payment_link: paymentLink,
      payment_links: JSON.stringify(paymentLinks),
      virtual_account: data.virtual_account || null,
      expires_at: expiresAt,
    });
    const fresh = getSmmAutoPayment(id);
    return {
      ok: true,
      reused: false,
      payment: fresh,
      qrLink,
      qrString,
      data: { ...data, ...(qrString ? { qr_string: qrString } : {}) },
      totalBill,
      channelName: channel.name || channel.service,
      virtualAccount: data.virtual_account || null,
      paymentLinks,
      paymentLink,
      expiresAt,
    };
  } catch (err) {
    console.error('[smm-pay] gagal buat invoice:', err?.code || err?.message);
    updateSmmAutoPayment(id, { status: 'failed', refund_note: 'Gagal membuat tagihan' });
    return { ok: false, reason: 'Gagal membuat tagihan pembayaran. Coba lagi nanti.' };
  }
}

function extractOrderId(result) {
  if (Array.isArray(result)) return extractOrderId(result[0]);
  if (result && typeof result === 'object') {
    for (const key of ['id', 'order', 'order_id']) {
      const value = result[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
    }
    return '';
  }
  if (result === undefined || result === null) return '';
  return String(result).trim();
}

function successKeyboard(panelOrderId) {
  const rows = [];
  if (panelOrderId) {
    rows.push([button('📋 Cek Status', `smm:st:${String(panelOrderId).slice(0, 48)}`), button('🛍️ Katalog', 'smm:cat')]);
  } else {
    rows.push([button('🛍️ Katalog', 'smm:cat')]);
  }
  rows.push([button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

/** Jalankan order SMM setelah pembayaran terverifikasi. Idempoten (klaim atomik). */
export async function completeSmmAutoPayment(ref, note = '') {
  const row = getSmmAutoPaymentByRef(ref);
  if (!row) return { ok: false, reason: 'Tagihan tidak ditemukan.' };
  if (row.status === 'completed') return { ok: true, duplicate: true, payment: row, panelOrderId: row.panel_order_id };
  if (row.status === 'processing') return { ok: true, processing: true, payment: row };
  if (row.status === 'pending' || row.status === 'expired') {
    if (!claimSmmAutoPayment(row.id)) {
      const fresh = getSmmAutoPayment(row.id);
      if (fresh?.status === 'completed') return { ok: true, duplicate: true, payment: fresh, panelOrderId: fresh.panel_order_id };
      if (fresh?.status === 'processing') return { ok: true, processing: true, payment: fresh };
      return { ok: false, reason: `Tagihan berstatus ${fresh?.status || 'tidak diketahui'}.` };
    }
  } else {
    return { ok: false, reason: `Tagihan berstatus ${row.status}.` };
  }

  let payload;
  try {
    payload = JSON.parse(row.payload || '{}');
  } catch {
    payload = null;
  }
  if (!payload?.order) {
    updateSmmAutoPayment(row.id, { status: 'failed', refund_note: 'Data order tidak valid' });
    return { ok: false, reason: 'Data order tidak valid.' };
  }

  try {
    const result = await buildConfiguredSmmPanelClient().order(payload.order);
    const panelOrderId = extractOrderId(result);
    if (panelOrderId) {
      try {
        recordSmmPanelOrder({
          telegramId: row.telegram_id,
          panelOrderId,
          type: payload.type === 'comments' ? 'comments' : 'default',
          serviceId: payload.order.service,
          serviceName: payload.serviceName || payload.order.serviceName || null,
          target: payload.order.data,
          username: payload.order.username || null,
          quantity: payload.order.quantity,
          comment: payload.order.komen ?? null,
          charge: result && typeof result === 'object' && !Array.isArray(result) ? result.charge : null,
          totalPaid: row.amount,
          paymentStatus: 'paid',
        });
      } catch (err) {
        console.warn('[smm-pay] gagal menyimpan order lokal:', err?.code || err?.name || 'db');
      }
    }
    updateSmmAutoPayment(row.id, {
      status: 'completed',
      panel_order_id: panelOrderId || null,
      paid_at: row.paid_at || new Date().toISOString(),
    });
    const fresh = getSmmAutoPayment(row.id);
    const lines = [
      '✅ <b>Pembayaran diterima — Order Jasa sosmed dibuat</b>',
      '<blockquote>',
      panelOrderId
        ? `ID Order: <code>${escapeHtml(truncate(panelOrderId, 60))}</code>`
        : 'ID Order: tidak dikembalikan panel',
      `Layanan: ${escapeHtml(truncate(String(payload.serviceName || payload.order.serviceName || payload.order.service), 120))}`,
      `Target: ${escapeHtml(truncate(String(payload.order.data), 200))}`,
      `Jumlah: ${escapeHtml(String(payload.order.quantity ?? '-'))}`,
      `Total dibayar: ${rupiah(row.amount)}`,
      '</blockquote>',
    ];
    if (panelOrderId) lines.push(`Cek progres dengan /status ${escapeHtml(truncate(panelOrderId, 60))} atau tombol di bawah.`);
    else lines.push('Periksa panel untuk memastikan order tercatat.');
    await notifyUser(row.telegram_id, lines.join('\n'), { reply_markup: successKeyboard(panelOrderId).reply_markup }).catch(() => {});
    return { ok: true, payment: fresh, panelOrderId };
  } catch (error) {
    let refunded = false;
    if (row.user_id) {
      try {
        creditBalance(row.user_id, row.amount, 'refund_balance', {
          orderId: row.ref,
          note: `Refund order Jasa sosmed ${String(payload.serviceName || row.service_name || '').slice(0, 70)}`,
        });
        refunded = true;
      } catch (err) {
        console.error('[smm-pay] gagal refund saldo:', err?.code || err?.message || 'db');
      }
    }
    updateSmmAutoPayment(row.id, {
      status: refunded ? 'refunded' : 'failed',
      refund_note: refunded ? 'Saldo dikembalikan' : 'Refund saldo gagal diproses',
    });
    const reason =
      error?.name === 'SmmPanelError'
        ? String(error.message || 'Permintaan gagal.')
        : 'Terjadi kesalahan saat memproses permintaan Jasa sosmed.';
    const refundLine = refunded ? `\nSaldo ${rupiah(row.amount)} sudah dikembalikan ke akun Anda.` : '\nRefund saldo gagal diproses. Hubungi admin.';
    await notifyUser(
      row.telegram_id,
      `❌ <b>Order Jasa sosmed gagal</b>\n<blockquote>${escapeHtml(truncate(reason, 300))}${refundLine}</blockquote>`,
      { reply_markup: keyboard([[button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]]).reply_markup },
    ).catch(() => {});
    if (error?.name === 'SmmPanelError') console.warn(`[smm-pay] order gagal (${error.code || 'error'})`);
    else console.error('[smm-pay] order gagal:', error?.code || error?.name || 'unknown');
    notifyAdmin(
      `⚠️ <b>Pembayaran Jasa sosmed gagal diproses</b>\n<blockquote>Ref: <code>${escapeHtml(row.ref)}</code>\nNominal: ${rupiah(row.amount)}\n${refunded ? 'Saldo sudah dikembalikan ke user.' : 'Refund saldo GAGAL, cek manual.'}</blockquote>`,
    ).catch(() => {});
    return { ok: false, reason, refunded, payment: getSmmAutoPayment(row.id) };
  }
}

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

/** Cek status pembayaran satu tagihan SMM lalu jalankan order bila sudah lunas. */
export async function checkSmmAutoPayment(ref, note = '') {
  const row = getSmmAutoPaymentByRef(ref);
  if (!row) return { ok: false, reason: 'Tagihan tidak ditemukan.' };
  if (row.status === 'completed' || row.status === 'processing') return { ok: true, already: true, payment: row };
  if (['refunded', 'failed'].includes(row.status)) return { ok: false, reason: `Tagihan berstatus ${row.status}.` };
  let paid = Boolean(await paidMutationFor([row.provider_invoice, row.ref]));
  if (!paid) {
    try {
      const res = await api.trxDetail(row.ref);
      const status = String(res?.data?.status || '').toLowerCase();
      if (PAID_STATUSES.has(status)) paid = true;
    } catch {
      /* status belum bisa dicek */
    }
  }
  if (paid) return completeSmmAutoPayment(row.ref, note || 'Pembayaran QRIS otomatis');
  if (row.status === 'pending' && row.expires_at && new Date(row.expires_at).getTime() < Date.now()) {
    updateSmmAutoPayment(row.id, { status: 'expired' });
    return { ok: false, expired: true, reason: 'Tagihan sudah kedaluwarsa. Order ulang untuk membuat tagihan baru.' };
  }
  return { ok: false, reason: 'Pembayaran belum diterima.' };
}

/** Dipanggil webhook/callback pembayaran yang sudah terverifikasi. */
export async function paySmmFromInvoiceRef(ref, note = '') {
  return completeSmmAutoPayment(ref, note);
}

/** Polling tagihan SMM (dipanggil job 25 detik): cek mutasi/status lalu proses order. */
export async function pollSmmAutoPayments(limit = 10, graceMs = 24 * 60 * 60_000) {
  if (!isSmmAutoPayAvailable()) return 0;
  const grace = new Date(Date.now() - graceMs).toISOString();
  const rows = getDb()
    .prepare(
      `SELECT ref FROM smm_auto_payments
       WHERE status = 'pending' OR (status = 'expired' AND expires_at >= ?)
       ORDER BY id ASC LIMIT ?`,
    )
    .all(grace, limit);
  let changed = 0;
  for (const row of rows) {
    try {
      const result = await checkSmmAutoPayment(row.ref, 'Polling QRIS otomatis');
      if (result?.ok && !result.already) changed += 1;
    } catch {
      /* status belum bisa dicek */
    }
  }
  return changed;
}

