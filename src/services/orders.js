import { api, ApiError } from '../api/client.js';
import { config } from '../config.js';
import { escapeHtml, formatDate, rupiah, statusLabel, truncate } from '../utils/format.js';

export function isPostpaid(variant) {
  return variant.categoryKey === 'tagihan';
}

export function requiresNote(variant) {
  if (variant.orderProcess === 'h2h' || variant.orderProcess === 'smm') return true;
  return variant.requiredFields.some((f) => f.key === 'note' && f.required);
}

export function fieldLabel(variant, key, fallback) {
  const field =
    variant.requiredFields.find((f) => f.key === key) ||
    variant.validation.fields.find((f) => f.key === key);
  return field?.label || fallback;
}

export function quantityOf(variant, data) {
  if (variant.providerMeta.openDenom) return 1;
  return Math.max(1, Math.min(100000, Number(data.quantity) || 1));
}

export function estimatedTotal(variant, data) {
  return variant.sellPrice * quantityOf(variant, data);
}

/** Terapkan markup toko ke harga dasar dari provider. */
export function markupPrice(base) {
  const price = Number(base) || 0;
  if (!config.markupPercent) return Math.round(price);
  return Math.round(price * (1 + config.markupPercent / 100));
}

function itemQuery(variant, data) {
  if (variant.providerMeta.openDenom) {
    return { quantity: 1, provider_qty: Number(data.provider_qty) };
  }
  return { quantity: quantityOf(variant, data) };
}

/**
 * Harga dari respons GET /v1/item, sudah termasuk markup toko.
 * Open denom memakai total yang dihitung provider dari provider_qty.
 */
export function priceFromItem(item, variant, data) {
  const qty = variant.providerMeta.openDenom ? 1 : quantityOf(variant, data);
  const total = Number(item?.total ?? item?.total_price ?? item?.amount);
  const unit = Number(item?.price ?? item?.sell_price);
  let base = null;
  if (Number.isFinite(total) && total > 0) base = total;
  else if (Number.isFinite(unit) && unit > 0) base = unit * qty;
  return base === null ? null : markupPrice(base);
}

/**
 * Nominal tagihan yang sebenarnya. Open denom bergantung pada nominal
 * yang diminta pembeli, jadi harga diambil dari provider. Bila harga
 * tidak ada di respons, pakai harga katalog supaya tagihan tetap dibuat.
 */
export async function orderAmount(variant, data) {
  if (!variant.providerMeta.openDenom || isPostpaid(variant)) {
    return estimatedTotal(variant, data);
  }

  const res = await api.item(variant.id, itemQuery(variant, data));
  const check = res?.data?.purchase_check;
  if (check && check.purchasable === false) {
    throw new ApiError(400, check.code || 'PRODUCT_TEMPORARILY_UNAVAILABLE', check.message || 'Tidak dapat dibeli.');
  }
  return priceFromItem(res?.data, variant, data) ?? estimatedTotal(variant, data);
}

export function buildNote(variant, data) {
  if (variant.orderProcess === 'smm') {
    return JSON.stringify({
      target: data.target || '',
      opt_smm: Array.isArray(data.opt_smm) ? data.opt_smm : [],
      comment_smm: data.comment_smm || '',
    });
  }
  if (variant.providerMeta.openDenom) {
    const payload = { target: data.target, provider_qty: Number(data.provider_qty) };
    if (data.zone_id) payload.zone_id = String(data.zone_id);
    return JSON.stringify(payload);
  }
  if (isPostpaid(variant)) return String(data.target || '');
  if (data.note) return String(data.note);
  if (data.target) return String(data.target);
  return null;
}

export function newOrderRef(prefix, chatId) {
  const random = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${prefix}-${chatId || '0'}-${Date.now().toString(36).toUpperCase()}${random}`.slice(0, 50);
}

async function purchaseCheck(variant, data) {
  // Pascabayar tidak memakai purchase_check; nominal dicek lewat inquiry.
  if (isPostpaid(variant)) return null;

  const res = await api.item(variant.id, itemQuery(variant, data));
  const check = res?.data?.purchase_check;
  if (check && check.purchasable === false) {
    throw new ApiError(400, check.code || 'PRODUCT_TEMPORARILY_UNAVAILABLE', check.message || 'Tidak dapat dibeli.');
  }
  return res;
}

/**
 * Buat pesanan: purchase_check -> lock stok (auto) -> POST /v1/trx.
 * Error lock dilepas otomatis supaya stok tidak tertahan.
 */
export async function checkout(variant, data, { chatId, prefix = 'TG', refId = null } = {}) {
  await purchaseCheck(variant, data);

  let lockToken = null;
  const quantity = quantityOf(variant, data);

  if (variant.orderProcess === 'auto' && variant.stock !== null && variant.stock > 0) {
    try {
      const lockRes = await api.lock({ item_id: variant.id, quantity });
      lockToken = lockRes?.data?.lock_token || null;
    } catch (err) {
      if (err.code !== 'LOCK_NOT_REQUIRED') throw err;
    }
  }

  const cart = { item_id: variant.id, quantity };
  const note = buildNote(variant, data);
  if (note) cart.note = note;
  if (data.zone_id) cart.zone_id = String(data.zone_id);
  if (variant.providerMeta.openDenom) cart.provider_qty = Number(data.provider_qty);
  if (data.inquiry_token) cart.inquiry_token = data.inquiry_token;

  const body = { ref_id: refId || newOrderRef(prefix, chatId), carts: [cart] };
  if (lockToken) body.lock_token = lockToken;

  try {
    const res = await api.trxCreate(body);
    return { res, refId: body.ref_id };
  } catch (err) {
    if (lockToken) {
      api.unlock(lockToken).catch(() => {});
    }
    throw err;
  }
}

/* ------------------------------------------------------------------ */
/* Tampilan pesanan                                                    */
/* ------------------------------------------------------------------ */

export function orderSummary(variant, data) {
  const qty = quantityOf(variant, data);
  const lines = [
    '🧾 <b>Konfirmasi Pesanan</b>',
    '',
    `<b>${escapeHtml(variant.productName)}</b>`,
    escapeHtml(variant.name),
    '',
  ];

  if (variant.providerMeta.openDenom) {
    lines.push(`Nominal: <b>${rupiah(data.provider_qty)}</b>`);
  } else {
    lines.push(`Jumlah: <b>${qty}</b>`);
  }

  if (data.note) lines.push(`Tujuan: <code>${escapeHtml(data.note)}</code>`);
  if (data.target) lines.push(`Target: <code>${escapeHtml(data.target)}</code>`);
  if (data.zone_id) lines.push(`Server ID: <code>${escapeHtml(data.zone_id)}</code>`);
  if (data.buyer_name) lines.push(`Pembeli: ${escapeHtml(data.buyer_name)}`);
  if (data.buyer_email) lines.push(`Email: ${escapeHtml(data.buyer_email)}`);
  if (data.buyer_phone) lines.push(`HP: ${escapeHtml(data.buyer_phone)}`);

  if (data.inquiry) {
    const bill = data.inquiry;
    lines.push('', '<b>Tagihan</b>');
    if (bill.nama) lines.push(`Nama: ${escapeHtml(bill.nama)}`);
    if (bill.periode) lines.push(`Periode: ${escapeHtml(bill.periode)}`);
    if (bill.bill_amount) lines.push(`Tagihan: ${rupiah(bill.bill_amount)}`);
    if (bill.admin) lines.push(`Admin: ${rupiah(bill.admin)}`);
    if (bill.total) lines.push(`Total: <b>${rupiah(bill.total)}</b>`);
  } else {
    lines.push('', `Total: <b>${rupiah(estimatedTotal(variant, data))}</b>`);
  }

  lines.push('', 'Tekan <b>Bayar Sekarang</b> untuk memproses pesanan.');
  return truncate(lines.join('\n'), 3800);
}

export function receiptText(json, fallbackRef = null) {
  const data = json?.data || json || {};
  const h2h = json?.h2h_results || data.h2h_results || [];
  const smm = json?.smm_results || data.smm_results || [];
  const items = data.items || [];

  const lines = [
    '🧾 <b>Detail Pesanan</b>',
    '',
    `Invoice: <code>${escapeHtml(data.invoice || '-')}</code>`,
    `Ref: <code>${escapeHtml(data.ref_id || fallbackRef || '-')}</code>`,
    `Status: <b>${statusLabel(data.status)}</b>`,
  ];

  if (data.price !== undefined && data.price !== null) lines.push(`Harga: ${rupiah(data.price)}`);
  if (data.fees) lines.push(`Biaya: ${rupiah(data.fees)}`);
  if (data.amount !== undefined && data.amount !== null) lines.push(`Total: <b>${rupiah(data.amount)}</b>`);
  if (data.created_at) lines.push(`Dibuat: ${formatDate(data.created_at)}`);
  if (data.expired_at) lines.push(`Kedaluwarsa: ${formatDate(data.expired_at)}`);
  if (data.payment_link) lines.push(`Bayar: ${escapeHtml(data.payment_link)}`);

  for (const item of items) {
    lines.push('', '➖➖➖➖➖');
    lines.push(`<b>${escapeHtml(item.product_name || '')}</b>${item.variant_name ? ` — ${escapeHtml(item.variant_name)}` : ''}`);
    if (item.qty) lines.push(`Jumlah: ${item.qty} × ${rupiah(item.price)}`);
    if (item.note) lines.push(`Tujuan: <code>${escapeHtml(item.note)}</code>`);
    if (item.product_license) lines.push(`Lisensi: <code>${escapeHtml(item.product_license)}</code>`);
    if (item.seller_note) lines.push(`Catatan: ${escapeHtml(item.seller_note)}`);
    if (item.status) lines.push(`Status item: ${statusLabel(item.status)}`);

    const h2hItem = h2h.find((h) => Number(h.variant_id) === Number(item.variant_id));
    if (h2hItem) {
      if (h2hItem.sn) lines.push(`SN: <code>${escapeHtml(h2hItem.sn)}</code>`);
      if (h2hItem.dispatch_status) lines.push(`Pengiriman: ${escapeHtml(h2hItem.dispatch_status)}`);
      const units = h2hItem.units || item.h2h_results?.units || [];
      for (const unit of units) {
        lines.push(`• Unit ${unit.unit}: ${escapeHtml(unit.sn || unit.dispatch_status || '-')}`);
      }
    } else if (item.h2h_results) {
      if (item.h2h_results.sn) lines.push(`SN: <code>${escapeHtml(item.h2h_results.sn)}</code>`);
      if (item.h2h_results.dispatch_status) lines.push(`Pengiriman: ${escapeHtml(item.h2h_results.dispatch_status)}`);
    }

    const smmItem = smm.find((s) => Number(s.variant_id) === Number(item.variant_id));
    if (smmItem) {
      lines.push(`Status SMM: ${escapeHtml(smmItem.status || '-')}`);
      if (smmItem.start_count !== undefined) lines.push(`Awal: ${smmItem.start_count}`);
      if (smmItem.delivered_count !== undefined) lines.push(`Terkirim: ${smmItem.delivered_count}`);
      if (smmItem.remains !== undefined) lines.push(`Sisa: ${smmItem.remains}`);
      if (smmItem.refund_amount) lines.push(`Refund: ${rupiah(smmItem.refund_amount)}`);
    }
  }

  return truncate(lines.join('\n'), 3900);
}

export function newTopupRef(chatId) {
  return newOrderRef('TP', chatId);
}

