import { api, ApiError } from '../api/client.js';
import { config } from '../config.js';
import { friendlyError } from '../api/errors.js';

export { ApiError };

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Error jaringan / 5xx / rate limit boleh diulang dengan exponential backoff. */
function isRetryable(err) {
  if (!(err instanceof ApiError)) return true;
  if (err.code === 'NETWORK_ERROR') return true;
  if (err.status === 429 || err.status >= 500) return true;
  return ['RATE_LIMIT_EXCEEDED', 'INTERNAL_SERVER_ERROR'].includes(err.code);
}

/**
 * Jalankan panggilan API provider dengan timeout + retry exponential backoff.
 * Idempotency key yang sama dipakai ulang di tiap percobaan.
 */
export async function withRetry(fn, { maxRetries = config.maxRetries, baseDelayMs = 500, label = 'provider' } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastError = err;
      if (!isRetryable(err) || attempt === maxRetries) break;
      const delay = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 250);
      console.warn(`[${label}] percobaan ${attempt + 1} gagal (${err.code || err.message}), ulangi dalam ${delay}ms`);
      await sleep(delay);
    }
  }
  throw lastError;
}

export function isPostpaidVariant(variant) {
  return variant.categoryKey === 'tagihan';
}

export const isPostpaid = isPostpaidVariant;

export function quantityOf(variant, data) {
  if (variant.providerMeta?.openDenom) return 1;
  return Math.max(1, Math.min(100000, Number(data.quantity) || 1));
}

export function requiresNote(variant) {
  if (variant.orderProcess === 'h2h' || variant.orderProcess === 'smm') return true;
  return (variant.requiredFields || []).some((f) => f.key === 'note' && f.required);
}

export function buildNote(variant, data) {
  if (variant.orderProcess === 'smm') {
    return JSON.stringify({
      target: data.target || '',
      opt_smm: Array.isArray(data.opt_smm) ? data.opt_smm : [],
      comment_smm: data.comment_smm || '',
    });
  }
  if (variant.providerMeta?.openDenom) {
    const payload = { target: data.target || data.note || '', provider_qty: Number(data.provider_qty) };
    if (data.zone_id) payload.zone_id = String(data.zone_id);
    return JSON.stringify(payload);
  }
  if (isPostpaidVariant(variant)) return String(data.target || data.note || '');
  if (data.note) return String(data.note);
  if (data.target) return String(data.target);
  return null;
}

/** Data tujuan ringkas untuk struk & riwayat. */
export function destinationOf(variant, data) {
  const parts = [];
  const label = data.destinationLabel;
  if (data.zone_id) parts.push(`Zone ${data.zone_id}`);
  if (label) parts.unshift(`${label} ${data.note || data.target || ''}`.trim());
  else if (data.target) parts.unshift(String(data.target));
  else if (data.note) parts.unshift(String(data.note));
  if (data.provider_qty) parts.push(`Nominal ${data.provider_qty}`);
  return parts.join(' · ') || '-';
}

async function purchaseCheck(variant, data) {
  if (isPostpaidVariant(variant)) return null;
  const query = variant.providerMeta?.openDenom
    ? { quantity: 1, provider_qty: Number(data.provider_qty) }
    : { quantity: quantityOf(variant, data) };
  const res = await withRetry(() => api.item(variant.id, query), { label: 'purchase-check' });
  const check = res?.data?.purchase_check;
  if (check && check.purchasable === false) {
    throw new ApiError(400, check.code || 'PRODUCT_TEMPORARILY_UNAVAILABLE', check.message || 'Tidak dapat dibeli.');
  }
  return res;
}

/**
 * Kirim order ke provider SekaliPay (jalur Node). Idempotensi memakai ref_id = kode order,
 * jadi retry tidak membuat transaksi ganda.
 */
export async function submitOrder({ variant, flowData = {}, refId, stock }) {
  await purchaseCheck(variant, flowData);

  let lockToken = null;
  const quantity = quantityOf(variant, flowData);
  if (variant.orderProcess === 'auto' && stock !== null && stock !== undefined && stock > 0) {
    try {
      const lockRes = await withRetry(() => api.lock({ item_id: variant.id, quantity }), { label: 'lock' });
      lockToken = lockRes?.data?.lock_token || null;
    } catch (err) {
      if (err.code !== 'LOCK_NOT_REQUIRED') throw err;
    }
  }

  const cart = { item_id: variant.id, quantity };
  const note = buildNote(variant, flowData);
  if (note) cart.note = note;
  if (flowData.zone_id) cart.zone_id = String(flowData.zone_id);
  if (variant.providerMeta?.openDenom) cart.provider_qty = Number(flowData.provider_qty);
  if (flowData.inquiry_token) cart.inquiry_token = flowData.inquiry_token;

  const body = { ref_id: refId, carts: [cart] };
  if (lockToken) body.lock_token = lockToken;

  try {
    const res = await withRetry(() => api.trxCreate(body), { label: 'trx-create' });
    return { res, refId };
  } catch (err) {
    if (lockToken) api.unlock(lockToken).catch(() => {});
    throw err;
  }
}

export async function fetchBalance() {
  const res = await withRetry(() => api.balance(), { label: 'balance', maxRetries: 2 });
  return Number(res?.data?.balance ?? res?.balance ?? 0) || 0;
}

export async function fetchTrxDetail(refId) {
  return withRetry(() => api.trxDetail(refId), { label: 'trx-detail', maxRetries: 2 });
}

export async function fetchChannels() {
  const res = await withRetry(() => api.channels(), { label: 'channels', maxRetries: 2 });
  return Array.isArray(res?.data) ? res.data : [];
}

export { friendlyError };
