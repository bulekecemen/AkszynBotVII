import { config } from '../config.js';
import { getDb, tx, nowIso } from '../db/index.js';
import {
  createOrder,
  getOrder,
  getOrderByCode,
  updateOrder,
  listUserOrders,
  unpaidOrders,
  ordersByStatus,
  WAITING_PAYMENT,
  WAITING_CONFIRMATION,
} from '../db/orders.js';
import { getServiceRow, rowToVariant, updateService, isServiceAvailableRow } from '../db/catalog.js';
import { getUserById } from '../db/users.js';
import { creditBalance, debitBalance, getBalance } from '../db/balance.js';
import { logAdmin } from '../db/adminLog.js';
import { upsertJob, updateJob } from '../db/provider.js';
import { commitOrderDeposit, releaseOrderDeposit, ensureDepositFresh, depositSummary } from './deposit.js';
import { reserveDeposit } from '../db/deposit.js';
import { notifyAdmin, notifyAdminPhoto, notifyUser } from './notify.js';
import {
  createSkpTopup,
  activeSkpTopup,
  cancelActiveSkpTopups,
  expireSkpTopupsForOrder,
  markSkpTopupPaid,
  updateSkpTopup,
} from '../db/skpTopups.js';
import { destinationOf, quantityOf, submitOrder, friendlyError, ApiError, fetchTrxDetail, releaseStockLock } from './resellerApi.js';
import { sendReceipt, receiptText } from './receipt.js';
import { validateVoucher, redeemVoucher } from './voucher.js';
import { payReferralCommission } from './referral.js';
import { addPoints, pointsForOrder, tierDiscountFor } from './membership.js';
import { pushOrderStatus } from './orderStatus.js';
import { isMaintenance } from './settings.js';
import { escapeHtml, paymentMethodLabel, rupiah, truncate } from '../ui/format.js';

/* ------------------------------------------------------------------ */
/* Helper                                                              */
/* ------------------------------------------------------------------ */

export function newOrderCode() {
  const rand = Math.random().toString(36).slice(2, 5).toUpperCase();
  // ref_id tetap untuk POST /v1/trx; maksimal 50 karakter sesuai batas SekaliPay.
  return `PENELSSMSTORE-SKP-${Date.now().toString(36).toUpperCase()}${rand}`;
}

const SUBMIT_FAILED_STATUSES = ['submit_failed', 'waiting_balance'];

/** Order sudah dibayar tetapi saldo reseller SekaliPay kurang saat submit. */
export function isSubmitFailed(order) {
  if (!order) return false;
  if (order.status === 'submit_failed') return true;
  return order.status === 'processing' && SUBMIT_FAILED_STATUSES.includes(String(order.provider_status || ''));
}

export function isWaitingPayment(order) {
  return ['waiting_payment', 'awaiting_payment'].includes(String(order?.status || ''));
}

export function isWaitingConfirmation(order) {
  return ['waiting_confirmation', 'awaiting_confirmation'].includes(String(order?.status || ''));
}

function uniqueSuffix() {
  return 1 + Math.floor(Math.random() * 899);
}

export function uniqueOrderAmount(base) {
  const db = getDb();
  for (let i = 0; i < 30; i += 1) {
    const value = base + uniqueSuffix();
    const clash =
      db.prepare("SELECT 1 FROM skp_orders WHERE unique_amount = ? AND status IN ('waiting_payment','awaiting_payment','waiting_confirmation','awaiting_confirmation')").get(value) ||
      db.prepare("SELECT 1 FROM skp_topups WHERE unique_amount = ? AND status IN ('waiting_payment','waiting_confirmation')").get(value) ||
      db.prepare("SELECT 1 FROM topups WHERE unique_amount = ? AND status IN ('awaiting_payment','waiting_manual')").get(value);
    if (!clash) return value;
  }
  return base + uniqueSuffix();
}

export function serviceDisplayName(service) {
  const product = (service.productName || '').trim();
  const name = (service.name || '').trim();
  if (!product) return name || '-';
  if (!name) return product;
  if (name.toLowerCase().includes(product.toLowerCase())) return name;
  return `${name} — ${product}`;
}

export function calcOrderTotals(service, flowData = {}, userId = null) {
  const qty = quantityOf(service, flowData);
  const baseAmount = Math.round((Number(service.sellPrice) || 0) * qty);
  const costAmount = Math.round((Number(service.costAmount) || 0) * qty);
  let discount = 0;
  let voucher = null;
  if (flowData.voucherCode) {
    const check = validateVoucher(flowData.voucherCode, baseAmount);
    if (!check.ok) throw new ApiError(400, 'VOUCHER_INVALID', check.reason);
    voucher = check.voucher;
    discount = check.discount;
  }
  // Harga khusus tier member dihitung setelah diskon voucher.
  const afterVoucher = Math.max(1, baseAmount - discount);
  const tierDiscount = tierDiscountFor(userId, afterVoucher);
  const totalDiscount = Math.min(baseAmount - 1, discount + tierDiscount);
  return {
    qty,
    baseAmount,
    sellAmount: Math.max(1, baseAmount - totalDiscount),
    costAmount,
    discount: totalDiscount,
    voucherDiscount: discount,
    tierDiscount,
    voucher,
  };
}

export function serviceAvailable(serviceRow) {
  return isServiceAvailableRow(serviceRow);
}

/* ------------------------------------------------------------------ */
/* Pembuatan order & pembayaran user                                   */
/* ------------------------------------------------------------------ */

export function createOrderForFlow({ user, service, flowData = {}, chatId = null, messageId = null }) {
  const totals = calcOrderTotals(service, flowData, user?.id);
  const order = createOrder({
    code: newOrderCode(),
    userId: user.id,
    serviceId: service.id,
    serviceName: serviceDisplayName(service),
    destination: destinationOf(service, flowData),
    qty: totals.qty,
    sellAmount: totals.sellAmount,
    costAmount: totals.costAmount,
    discountAmount: totals.discount,
    voucherCode: totals.voucher?.code || null,
    flowData,
    status: 'waiting_payment',
    chatId: chatId || user.telegram_id,
    messageId,
  });
  return order;
}

/** Bayar dengan saldo user: cek + potong saldo atomik dalam satu transaksi DB. */
export async function payOrderWithBalance(orderId, user) {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (Number(order.user_id) !== Number(user.id)) return { ok: false, reason: 'Order ini bukan milik Anda.' };
  if (order.status !== 'draft' && !isWaitingPayment(order)) return { ok: false, reason: 'Order sudah diproses.' };
  try {
    tx(() => {
      debitBalance(user.id, order.sell_amount, 'deduct', { orderId: order.code, note: `Pembayaran order ${order.code}` });
      cancelActiveSkpTopups(order.id, 'Dibayar dengan saldo');
      const now = nowIso();
      const topup = createSkpTopup({
        orderId: order.id,
        userId: order.user_id,
        ref: `SKP-BAL-${order.code}`,
        method: 'balance',
        amount: order.sell_amount,
        uniqueAmount: order.sell_amount,
        price: order.sell_amount,
        status: 'paid',
        expiresAt: now,
      });
      updateSkpTopup(topup.id, { paid_at: now });
      updateOrder(order.id, {
        payment_method: 'balance',
        status: 'awaiting_provider',
        paid_at: now,
        unique_amount: null,
      });
    });
  } catch (err) {
    if (err.message === 'SALDO_TIDAK_CUKUP') return { ok: false, reason: 'Saldo tidak cukup.' };
    throw err;
  }
  await processOrder(order.id);
  return { ok: true, order: getOrder(order.id) };
}

/** Buat order transfer manual dengan nominal unik + tagihan di skp_topups. */
export function startManualPayment(orderId, { method = 'manual', chatId = null, messageId = null } = {}) {
  const order = getOrder(orderId);
  if (!order) return null;
  if (!['draft', ...WAITING_PAYMENT, ...WAITING_CONFIRMATION].includes(order.status)) return order;
  // Tagihan manual yang masih aktif dipakai ulang agar nominal unik tidak berubah.
  let topup = activeSkpTopup(order.id, 'manual');
  if (!topup) {
    cancelActiveSkpTopups(order.id, 'Ganti ke transfer manual');
    const amount = Number(order.sell_amount) || 0;
    const uniqueAmount = uniqueOrderAmount(amount);
    const expiresAt = new Date(Date.now() + config.topupTtlHours * 3600_000).toISOString();
    const ref = `SKP-MAN-${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 5).toUpperCase()}`;
    topup = createSkpTopup({
      orderId: order.id,
      userId: order.user_id,
      ref,
      method: 'manual',
      amount,
      uniqueAmount,
      status: 'waiting_payment',
      expiresAt,
    });
  }
  const updated = updateOrder(order.id, {
    payment_method: method,
    status: 'waiting_payment',
    invoice_ref: topup.ref,
    unique_amount: topup.unique_amount,
    expires_at: topup.expires_at,
    ...(chatId ? { chat_id: chatId } : {}),
    ...(messageId ? { message_id: messageId } : {}),
  });
  return updated;
}

async function notifyAdminOrderProof(order, topup, title = 'Pembayaran order menunggu konfirmasi') {
  const user = getUserById(order.user_id);
  const caption = [
    `🕓 <b>${escapeHtml(title)}</b>`,
    `<blockquote>Order: #${order.id} (${escapeHtml(order.code)})`,
    `User: ${escapeHtml(user?.first_name || '-')} (@${escapeHtml(user?.username || '-')})`,
    `Layanan: ${escapeHtml(order.service_name || '-')}`,
    `Tujuan: ${escapeHtml(order.destination || '-')}`,
    `Total: <b>${rupiah(order.sell_amount)}</b>`,
    `Transfer tepat: <b>${rupiah(order.unique_amount || topup?.unique_amount || order.sell_amount)}</b>`,
    `Metode: ${escapeHtml(paymentMethodLabel(order.payment_method))}`,
    `Bukti transfer: ${topup?.proof_file_id ? 'terlampir' : 'belum ada'}</blockquote>`,
  ].join('\n');
  const buttons = {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Tandai Lunas & Kirim', callback_data: `adm:ord:confirm:${order.id}`, style: 'success' },
          { text: '❌ Tolak', callback_data: `adm:ord:reject:${order.id}`, style: 'danger' },
        ],
        [{ text: '📄 Detail Order', callback_data: `adm:ord:view:${order.id}` }],
      ],
    },
  };
  if (topup?.proof_file_id) {
    const sent = await notifyAdminPhoto(topup.proof_file_id, caption, buttons);
    if (sent) return true;
  }
  return notifyAdmin(caption, buttons);
}

/** User mengirim foto bukti transfer untuk order manual. */
export async function attachOrderProof(orderId, userId, fileId) {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (Number(order.user_id) !== Number(userId)) return { ok: false, reason: 'Order ini bukan milik Anda.' };
  if (!fileId) return { ok: false, reason: 'Foto bukti tidak terbaca.' };
  if (!['draft', ...WAITING_PAYMENT, ...WAITING_CONFIRMATION].includes(order.status)) {
    return { ok: false, reason: `Order berstatus ${order.status}; bukti tidak disimpan.` };
  }
  let topup = activeSkpTopup(order.id, 'manual');
  if (!topup) {
    const started = startManualPayment(order.id, {});
    if (!started) return { ok: false, reason: 'Gagal membuat tagihan manual.' };
    topup = activeSkpTopup(order.id, 'manual');
  }
  if (!topup) return { ok: false, reason: 'Tagihan manual tidak ditemukan.' };
  const updatedTopup = updateSkpTopup(topup.id, { proof_file_id: fileId, status: 'waiting_confirmation' });
  const fresh = updateOrder(order.id, {
    payment_method: 'manual',
    status: 'waiting_confirmation',
    invoice_ref: updatedTopup.ref,
    unique_amount: updatedTopup.unique_amount,
    message_id: order.message_id,
  });
  logAdmin(null, 'order_proof_upload', 'order', order.code, 'Bukti transfer diterima');
  await notifyAdminOrderProof(fresh, updatedTopup, 'Bukti transfer order diterima');
  await pushOrderStatus(fresh).catch(() => {});
  return { ok: true, order: fresh, topup: updatedTopup };
}

/** User menekan [✅ Saya Sudah Bayar] untuk order transfer manual. */
export async function markOrderPaidByUser(orderId, userId) {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (Number(order.user_id) !== Number(userId)) return { ok: false, reason: 'Order ini bukan milik Anda.' };
  if (order.payment_method === 'balance') return { ok: false, reason: 'Order ini sudah dibayar dengan saldo.' };
  if (isWaitingConfirmation(order)) return { ok: true, order };
  if (!isWaitingPayment(order)) return { ok: false, reason: 'Status order tidak bisa dikonfirmasi.' };
  let topup = activeSkpTopup(order.id, 'manual');
  if (!topup) {
    const started = startManualPayment(order.id, {});
    topup = started ? activeSkpTopup(order.id, 'manual') : null;
  }
  if (topup && topup.status === 'waiting_payment') {
    topup = updateSkpTopup(topup.id, { status: 'waiting_confirmation' });
  }
  const fresh = updateOrder(order.id, {
    payment_method: 'manual',
    status: 'waiting_confirmation',
    ...(topup ? { invoice_ref: topup.ref, unique_amount: topup.unique_amount } : {}),
  });
  await notifyAdminOrderProof(fresh, topup, 'Pembayaran order menunggu konfirmasi');
  await pushOrderStatus(fresh).catch(() => {});
  return { ok: true, order: fresh };
}

export async function confirmManualOrder(adminId, orderId) {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (!isWaitingConfirmation(order)) return { ok: false, reason: `Status order: ${order.status}` };
  const paidAt = nowIso();
  const topup = activeSkpTopup(order.id, 'manual');
  if (topup) updateSkpTopup(topup.id, { status: 'paid', paid_at: paidAt });
  updateOrder(order.id, { status: 'awaiting_provider', paid_at: paidAt });
  logAdmin(adminId, 'order_confirm_payment', 'order', order.code, rupiah(order.sell_amount));
  await processOrder(order.id);
  return { ok: true, order: getOrder(order.id) };
}

export async function rejectManualOrder(adminId, orderId, reason = 'Pembayaran tidak ditemukan') {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (!['waiting_payment', 'awaiting_payment', 'waiting_confirmation', 'awaiting_confirmation'].includes(order.status)) {
    return { ok: false, reason: `Status order: ${order.status}` };
  }
  cancelActiveSkpTopups(order.id, `Ditolak admin: ${reason}`);
  const cancelled = updateOrder(order.id, { status: 'cancelled', error: reason });
  releaseOrderDeposit(order.code);
  await releaseStockLock(order.flowData?.lock_token);
  await pushOrderStatus(cancelled).catch(() => {});
  logAdmin(adminId, 'order_reject_payment', 'order', order.code, reason);
  const user = getUserById(order.user_id);
  notifyUser(user?.telegram_id, `❌ <b>Pembayaran order #${order.id} ditolak</b>\nAlasan: ${escapeHtml(reason)}\nHubungi admin bila Anda sudah transfer.`).catch(() => {});
  return { ok: true, order: getOrder(order.id) };
}

/* ------------------------------------------------------------------ */
/* Proses ke provider (jalur Node)                                     */
/* ------------------------------------------------------------------ */

function mapProviderStatus(status) {
  const value = String(status || '').toLowerCase();
  if (['completed', 'complete', 'success', 'sukses', 'done'].includes(value)) return 'completed';
  if (['failed', 'fail', 'gagal', 'canceled', 'cancelled', 'expired'].includes(value)) return 'failed';
  return 'processing';
}

/* ------------------------------------------------------------------ */
/* Provider failover (PROVIDER_FAILOVER_ENABLED)                       */
/* ------------------------------------------------------------------ */

// Error yang berasal dari input user / validasi: provider cadangan tidak akan menolong.
const NON_FAILOVER_CODES = new Set([
  'MISSING_API_KEY',
  'REQUIRED_FIELD_MISSING',
  'ZONE_ID_REQUIRED',
  'BELOW_MIN_ORDER',
  'ABOVE_MAX_ORDER',
  'PROVIDER_QTY_NOT_ALLOWED',
  'POSTPAID_INQUIRY_EXPIRED',
  'POSTPAID_REQUIRES_TARGET_AND_INQUIRY_TOKEN',
  'SMM_ORDER_REQUIRES_JSON_NOTE',
  'VALIDATION_NOT_AVAILABLE',
  'PURCHASE_CHECK_INVALID_PARAMS',
  'INVALID_PARAMS',
  'LOCK_ALREADY_USED',
  'REF_ID_ALREADY_EXIST',
]);

/** True bila order boleh dicoba ke provider cadangan setelah provider utama gagal. */
export function isFailoverEligible(err) {
  return !NON_FAILOVER_CODES.has(String(err?.code || ''));
}

/** True bila hasil submit tidak jelas: provider utama mungkin sudah menerima order. */
function isUnclearSubmitError(err) {
  if (!(err instanceof ApiError)) return true;
  if (['NETWORK_ERROR', 'INTERNAL_SERVER_ERROR'].includes(String(err.code || ''))) return true;
  return Number(err.status) >= 500;
}

/** Cek transaksi provider utama dengan ref_id order; null bila transaksi tidak ada. */
async function lookupPrimaryTrx(order) {
  try {
    const res = await fetchTrxDetail(order.code);
    const trx = res?.data && typeof res.data === 'object' ? res.data : null;
    if (!trx || (!trx.status && !trx.ref_id && !trx.invoice)) return null;
    if (['not_found', 'not found', 'tidak ditemukan'].includes(String(trx.status || '').toLowerCase())) return null;
    return trx;
  } catch (err) {
    const code = String(err?.code || '');
    if (['TRX_NOT_FOUND', 'TRANSACTION_NOT_FOUND'].includes(code) || err?.status === 404) return null;
    throw err;
  }
}

/** Baca fallback_provider_code dari katalog; null bila failover nonaktif/tidak diatur. */
export function failoverTarget(serviceRow) {
  if (!config.providerFailoverEnabled || !serviceRow) return null;
  const code = String(serviceRow.fallback_provider_code || '').trim();
  const id = Number(code);
  if (!code || !Number.isFinite(id) || id <= 0) return null;
  const primaryCode = String(serviceRow.provider_code || serviceRow.id).trim();
  if (code === primaryCode || id === Number(serviceRow.id)) return null;
  return { code, id };
}

/** Kirim order ke satu item provider (utama atau cadangan) dan catat provider_jobs. */
async function submitToProvider({ order, serviceRow, variant, providerCode, refId, costAmount, idempotencyKey }) {
  const job = upsertJob({
    orderId: order.code,
    providerCode,
    destination: order.destination,
    qty: order.qty,
    sellAmount: order.sell_amount,
    costAmount,
    idempotencyKey,
  });
  try {
    const { res, refId: usedRef } = await submitOrder({
      variant,
      flowData: order.flowData || {},
      refId,
      stock: serviceRow.stock,
    });
    const trx = res?.data || {};
    const providerRef = trx.ref_id || trx.invoice || usedRef;
    const mapped = mapProviderStatus(trx.status);
    updateJob(job.id, { status: 'submitted', provider_ref: providerRef, attempts: (job.attempts || 0) + 1 });
    return { job, trx, providerRef, mapped };
  } catch (err) {
    const friendly = friendlyError(err);
    updateJob(job.id, { status: 'failed', last_error: `${friendly.code}: ${friendly.text}`, attempts: (job.attempts || 0) + 1 });
    throw err;
  }
}

/** Terapkan hasil submit provider ke order (completed / failed / masih diproses). */
async function notifyAdminProcessing(order) {
  await notifyAdmin(
    `🔄 <b>Order sedang diproses</b>\n<blockquote>Order: #${order.id} (${escapeHtml(order.code)})\nUser: #${order.user_id}\nLayanan: ${escapeHtml(order.service_name)}\nTujuan: ${escapeHtml(order.destination)}\nTotal: ${rupiah(order.sell_amount)}</blockquote>Tandai selesai atau gagal secara manual bila perlu:`,
    {
      reply_markup: {
        inline_keyboard: [[
          { text: '✅ Selesai', callback_data: `adm:ord:done:${order.id}`, style: 'success' },
          { text: '❌ Gagal', callback_data: `adm:ord:fail:${order.id}`, style: 'danger' },
        ]],
      },
    },
  ).catch(() => {});
}

async function finishProviderResult(orderId, { trx, providerRef, mapped }, extraPatch = {}) {
  const order = updateOrder(orderId, {
    ...extraPatch,
    provider_ref: providerRef,
    provider_status: String(trx.status || 'processing'),
    status: 'processing',
  });
  if (mapped === 'completed') return completeOrder(order.id, { detail: trx });
  if (mapped === 'failed') {
    await failOrder(order.id, trx.message || trx.error || 'Provider menolak pesanan.');
    return getOrder(order.id);
  }
  await pushOrderStatus(order);
  await notifyAdminProcessing(order);
  return getOrder(order.id);
}

/** Coba provider cadangan setelah provider utama gagal melewati MAX_RETRIES. */
async function runFailover({ order, serviceRow, failover, cause, friendly }) {
  const qty = Math.max(1, Number(order.qty) || 1);
  const unit = Number(serviceRow.fallback_cost_amount) || 0;
  const fallbackCost = Math.round((unit > 0 ? unit : Number(serviceRow.cost_amount) || 0) * qty);
  const primaryCode = String(serviceRow.provider_code || serviceRow.id);
  const noteLine = `fallback:${failover.code} (utama ${primaryCode}: ${friendly.code})`;
  console.warn(`[order] ${order.code} failover ke provider ${failover.code} (modal ${fallbackCost})`);
  try {
    const result = await submitToProvider({
      order,
      serviceRow,
      variant: { ...rowToVariant(serviceRow), id: failover.id },
      providerCode: failover.code,
      refId: `${order.code}-F`,
      costAmount: fallbackCost,
      idempotencyKey: `${order.code}:${failover.code}:fb`,
    });
    // Hold modal mengikuti modal provider cadangan hanya bila provider menerima order.
    const accepted = result.mapped !== 'failed';
    if (accepted) {
      releaseOrderDeposit(order.code);
      reserveDeposit(order.code, fallbackCost);
    }
    logAdmin(null, 'order_failover', 'order', order.code, `${primaryCode} -> ${failover.code} | modal ${fallbackCost}`);
    await notifyAdmin(
      `🔄 <b>Failover provider dipakai</b>\n<blockquote>Order: #${order.id} (${escapeHtml(order.code)})\nLayanan: ${escapeHtml(order.service_name)}\nTujuan: ${escapeHtml(order.destination)}\nProvider utama: ${escapeHtml(primaryCode)} — gagal (${escapeHtml(friendly.code)}: ${escapeHtml(friendly.text)})\nProvider cadangan: ${escapeHtml(failover.code)}\nModal utama: ${rupiah(order.cost_amount)}\nModal cadangan: ${rupiah(fallbackCost)} (${qty} × ${rupiah(Math.round(fallbackCost / qty))})\nHarga jual: ${rupiah(order.sell_amount)}\nLaba: ${rupiah(order.sell_amount - fallbackCost)}</blockquote>`,
    );
    return finishProviderResult(order.id, result, {
      ...(accepted ? { fallback_used: 1, cost_amount: fallbackCost } : {}),
      note: order.note ? `${order.note} | ${noteLine}` : noteLine,
    });
  } catch (err) {
    const second = friendlyError(err);
    console.error(`[order] ${order.code} failover ke ${failover.code} juga gagal:`, err?.code || err?.message || err);
    await notifyAdmin(
      `⚠️ <b>Failover provider gagal</b>\n<blockquote>Order: #${order.id} (${escapeHtml(order.code)})\nProvider utama: ${escapeHtml(primaryCode)} — ${escapeHtml(friendly.code)}: ${escapeHtml(friendly.text)}\nProvider cadangan: ${escapeHtml(failover.code)} — ${escapeHtml(second.code)}: ${escapeHtml(second.text)}\nModal cadangan: ${rupiah(fallbackCost)}</blockquote>Order ditandai gagal. Pilih tindakan di pesan berikut.`,
    );
    await failOrder(order.id, `${friendly.text} (provider cadangan juga gagal)`);
    return getOrder(order.id);
  }
}

/** Tandai order menunggu saldo SekaliPay; sweep akan mencoba ulang otomatis (tidak digagalkan). */
async function holdWaitingBalance(order, reasonText = 'Saldo SekaliPay belum cukup.') {
  const before = getOrder(order.id);
  if (!before) return null;
  const waiting = updateOrder(before.id, {
    status: 'submit_failed',
    provider_status: 'submit_failed',
    error: null,
    profit: 0,
  });
  // Modal belum terpakai: lepas hold agar saldo yang masuk setelah pembayaran tidak terhalang hold lama.
  releaseOrderDeposit(waiting.code);
  await pushOrderStatus(waiting).catch(() => {});
  if (!isSubmitFailed(before)) {
    const dep = depositSummary();
    const depText =
      `Saldo API: ${dep.balance === null ? '-' : rupiah(dep.balance)}\n` +
      `Hold order lain: ${rupiah(dep.reserved)}\n` +
      `Tersedia: ${dep.available === null ? '-' : rupiah(dep.available)}`;
    await notifyAdmin(
      `⚠️ <b>Order submit_failed — saldo SekaliPay kurang</b>\n<blockquote>Order: #${waiting.id} (${escapeHtml(waiting.code)})\nLayanan: ${escapeHtml(waiting.service_name)}\nModal: ${rupiah(waiting.cost_amount)}\n${depText}\nAlasan: ${escapeHtml(reasonText)}</blockquote>Top up saldo reseller dulu. Setelah kredit masuk, bot mengirim ulang otomatis dengan ref_id yang sama.`,
      {
        reply_markup: {
          inline_keyboard: [[
            { text: '🔁 Coba Lagi', callback_data: `adm:ord:retry:${waiting.id}`, style: 'primary' },
            { text: '📄 Detail', callback_data: `adm:ord:view:${waiting.id}` },
          ]],
        },
      },
    ).catch(() => {});
  }
  return getOrder(waiting.id);
}

// Kunci per order: sweep dan polling QRIS tidak boleh memproses order yang sama bersamaan.
const processingLocks = new Map();

export function processOrder(orderId) {
  const key = String(orderId);
  const active = processingLocks.get(key);
  if (active) return active;
  const task = (async () => {
    try {
      return await processOrderInner(orderId);
    } finally {
      processingLocks.delete(key);
    }
  })();
  processingLocks.set(key, task);
  return task;
}

async function processOrderInner(orderId) {
  let order = getOrder(orderId);
  if (!order) return null;
  const waitingBalance = isSubmitFailed(order);
  if (order.status !== 'awaiting_provider' && !waitingBalance) return order;
  if (isMaintenance()) {
    await failOrder(order.id, 'Sistem sedang dalam perbaikan maintenance sampai waktu yang tidak ditentukan.');
    return getOrder(order.id);
  }
  const serviceRow = getServiceRow(order.service_id);
  if (!serviceRow) {
    await failOrder(order.id, 'Layanan sudah tidak tersedia di katalog.');
    return getOrder(order.id);
  }

  // Tidak ada cek saldo lokal yang menahan order: langsung kirim ke provider.
  // Provider yang menentukan cukup atau tidaknya saldo.
  reserveDeposit(order.code, Math.trunc(Number(order.cost_amount) || 0));

  // Layanan manual katalog (tanpa provider), atau mode DRY_RUN.
  if (serviceRow.manual === 1 || config.dryRun) {
    updateOrder(order.id, { status: 'processing', provider_status: 'dry_run', provider_ref: order.code });
    await pushOrderStatus(getOrder(order.id));
    return completeOrder(order.id, { note: config.dryRun ? 'DRY_RUN' : 'Layanan manual' });
  }

  // Mode Rust worker: Node hanya menulis job; worker yang mengirim ke provider.
  if (config.useRustWorker) {
    try {
      const job = upsertJob({
        orderId: order.code,
        providerCode: serviceRow.provider_code || String(serviceRow.id),
        destination: order.destination,
        qty: order.qty,
        sellAmount: order.sell_amount,
        costAmount: order.cost_amount,
        idempotencyKey: `${order.code}:${serviceRow.id}`,
      });
      // Retry otomatis order submit_failed: status order tetap submit_failed,
      // job dikembalikan ke pending dengan ref_id yang sama.
      const autoRetry = waitingBalance && order.status === 'submit_failed';
      if (autoRetry || ['waiting_balance', 'failed'].includes(job?.status)) {
        updateJob(job.id, { status: 'pending', attempts: 0, last_error: null });
      }
      if (autoRetry) {
        releaseOrderDeposit(order.code);
        return getOrder(order.id);
      }
      updateOrder(order.id, { status: 'processing', provider_status: 'queued' });
      const queued = getOrder(order.id);
      await pushOrderStatus(queued);
      await notifyAdminProcessing(queued);
      return queued;
    } catch (err) {
      await failOrder(order.id, 'Gagal membuat job provider.');
      return getOrder(order.id);
    }
  }

  // Jalur Node langsung (dengan failover opsional ke fallbackProviderCode).
  const primaryCode = String(serviceRow.provider_code || serviceRow.id);
  const failover = failoverTarget(serviceRow);
  let result;
  try {
    result = await submitToProvider({
      order,
      serviceRow,
      variant: rowToVariant(serviceRow),
      providerCode: primaryCode,
      refId: order.code,
      costAmount: order.cost_amount,
      idempotencyKey: `${order.code}:${serviceRow.id}`,
    });
  } catch (err) {
    const friendly = friendlyError(err);
    console.error(`[order] ${order.code} gagal ke provider ${primaryCode}:`, err?.code || err?.message || err);
    const errCode = String(err?.code || '');
    // Saldo SekaliPay belum cukup (mis. pembayaran QRIS belum masuk): jangan gagalkan order.
    // Tandai submit_failed; sweep mencoba ulang otomatis dengan ref_id yang sama.
    if (errCode === 'BALANCE_IS_INSUFFICIENT') {
      return holdWaitingBalance(order, 'BALANCE_IS_INSUFFICIENT');
    }
    // Ref sudah pernah terkirim: jangan kirim ulang. Ambil transaksi lama lalu lanjutkan.
    if (errCode === 'REF_ID_ALREADY_EXIST') {
      let existing = null;
      try {
        existing = await lookupPrimaryTrx(order);
      } catch {
        return holdWaitingBalance(order, 'Cek transaksi lama gagal. Dicoba ulang dengan ref_id yang sama.');
      }
      if (existing) {
        const mapped = mapProviderStatus(existing.status);
        const providerRef = existing.ref_id || existing.invoice || order.code;
        console.warn(`[order] ${order.code} sudah ada di provider; tidak dikirim ulang`);
        return finishProviderResult(order.id, { trx: existing, providerRef, mapped });
      }
      await failOrder(order.id, 'Ref pesanan sudah terpakai di SekaliPay, tetapi transaksi lama tidak ditemukan.');
      return getOrder(order.id);
    }
    if (!failover || !isFailoverEligible(err)) {
      await failOrder(order.id, friendly.text);
      return getOrder(order.id);
    }
    if (isUnclearSubmitError(err)) {
      // Provider utama mungkin sudah membuat transaksi. Cek dulu agar tidak membeli dua kali.
      let primaryTrx = null;
      try {
        primaryTrx = await lookupPrimaryTrx(order);
      } catch (checkErr) {
        console.error(`[order] ${order.code} gagal cek transaksi provider utama:`, checkErr?.code || checkErr?.message || checkErr);
        await failOrder(order.id, `${friendly.text} Status pesanan belum bisa dipastikan. Cek ke provider sebelum coba ulang.`);
        return getOrder(order.id);
      }
      if (primaryTrx) {
        const mapped = mapProviderStatus(primaryTrx.status);
        const providerRef = primaryTrx.ref_id || primaryTrx.invoice || order.code;
        const job = getDb().prepare('SELECT id FROM provider_jobs WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(order.code);
        if (job) updateJob(job.id, { status: 'submitted', provider_ref: providerRef, last_error: null });
        console.warn(`[order] ${order.code} sudah tercatat di provider utama; failover dibatalkan`);
        return finishProviderResult(order.id, { trx: primaryTrx, providerRef, mapped });
      }
    }
    return runFailover({ order, serviceRow, failover, cause: err, friendly });
  }
  return finishProviderResult(order.id, result);
}

/* ------------------------------------------------------------------ */
/* Selesai / gagal / refund / retry / batal                            */
/* ------------------------------------------------------------------ */

/** Ambil lisensi, SN, dan kode SMM dari detail transaksi SekaliPay. */
export function extractOrderResults(detail) {
  const root = detail && typeof detail === 'object' ? detail : {};
  const data = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data : root;
  const out = [];
  const push = (value) => {
    const text = String(value ?? '').trim();
    if (text && !out.includes(text)) out.push(text);
  };
  const collect = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.licenses)) {
      for (const lic of node.licenses) {
        if (typeof lic === 'string') push(lic);
        else if (lic && typeof lic === 'object') push(lic.product_license ?? lic.license ?? lic.code);
      }
    }
    const h2h = Array.isArray(node.h2h_results) ? node.h2h_results : node.h2h_results ? [node.h2h_results] : [];
    for (const h of h2h) {
      if (!h || typeof h !== 'object') continue;
      for (const unit of Array.isArray(h.units) ? h.units : []) push(unit?.sn);
      push(h.sn);
    }
    const smm = Array.isArray(node.smm_results) ? node.smm_results : node.smm_results ? [node.smm_results] : [];
    for (const s of smm) {
      if (s && typeof s === 'object') push(s.order_id ?? s.code ?? s.sn);
    }
  };
  collect(data);
  if (Array.isArray(data.items)) for (const item of data.items) collect(item);
  if (data.item) collect(data.item);
  return out;
}

/** Kirim lisensi/SN/kode SMM hanya ke pemilik pesanan (chat privat). */
async function deliverOrderResult(order, results) {
  if (!Array.isArray(results) || !results.length) return false;
  const user = getUserById(order.user_id);
  if (!user?.telegram_id) return false;
  const lines = [
    `🎁 <b>Hasil Pesanan #${order.id}</b>`,
    '<blockquote>',
    `Layanan: ${escapeHtml(order.service_name || '-')}`,
    `Tujuan: ${escapeHtml(order.destination || '-')}`,
    '',
    '<b>Lisensi / SN / Kode:</b>',
    ...results.map((code, index) => `${index + 1}. <code>${escapeHtml(code)}</code>`),
    '</blockquote>',
    'Data ini hanya untuk pemilik pesanan. Jangan bagikan ke orang lain.',
  ];
  try {
    await notifyUser(user.telegram_id, lines.join('\n'));
    return true;
  } catch (err) {
    console.error('[order] gagal kirim hasil ke pemilik:', err?.message || err);
    return false;
  }
}

export async function completeOrder(orderId, { detail = null, note = '' } = {}) {
  const results = extractOrderResults(detail);
  const transition = tx(() => {
    const before = getOrder(orderId);
    if (!before) return { order: null, results: [], alreadyFinal: false };
    if (['completed', 'refunded_to_balance', 'refunded_manual', 'cancelled'].includes(before.status)) {
      // Hasil datang belakangan (mis. webhook): kirim sekali saja ke pemilik.
      if (before.status === 'completed' && results.length && !before.flowData?.result_sent) {
        const flow = { ...(before.flowData || {}), result: results, result_sent: true };
        return { order: updateOrder(before.id, { flow_data: flow }), results, alreadyFinal: true };
      }
      return { order: before, results: [], alreadyFinal: true };
    }
    const flow = { ...(before.flowData || {}) };
    if (results.length) {
      flow.result = results;
      flow.result_sent = true;
    }
    const profit = (Number(before.sell_amount) || 0) - (Number(before.cost_amount) || 0);
    const order = updateOrder(before.id, {
      status: 'completed',
      profit,
      provider_status: detail?.status ? String(detail.status) : before.provider_status || 'completed',
      completed_at: nowIso(),
      error: null,
      flow_data: flow,
      ...(note ? { note: before.note ? `${before.note} | ${note}` : note } : {}),
      ...(detail?.invoice && !before.provider_ref ? { provider_ref: detail.invoice } : {}),
    });
    return { order, results, alreadyFinal: false };
  });
  const order = transition.order;
  if (!order) return null;
  // Pembayaran sudah pasti diterima saat order selesai: tandai tagihan skp_topups lunas.
  if (!transition.alreadyFinal) {
    const active = activeSkpTopup(order.id);
    if (active && active.status !== 'paid') updateSkpTopup(active.id, { status: 'paid', paid_at: order.paid_at || nowIso() });
  }
  if (transition.results?.length) await deliverOrderResult(order, transition.results).catch(() => {});
  if (transition.alreadyFinal) return getOrder(order.id);
  commitOrderDeposit(order.code);
  try {
    if (order.voucher_code) {
      const voucher = getDb().prepare('SELECT * FROM vouchers WHERE code = ?').get(order.voucher_code);
      redeemVoucher(voucher, order.user_id, order.code);
    }
  } catch (err) {
    console.error('[order] gagal catat voucher:', err.message);
  }
  try {
    payReferralCommission(order);
  } catch (err) {
    console.error('[order] gagal catat komisi referral:', err.message);
  }
  try {
    addPoints(order.user_id, pointsForOrder(order.sell_amount));
  } catch (err) {
    console.error('[order] gagal tambah poin:', err.message);
  }
  // Update pesan status di chat user menjadi Sukses, lalu kirim struk.
  await pushOrderStatus(order).catch(() => {});
  // Kirim struk (gambar/teks) + arsip ke channel.
  try {
    await sendReceipt(order);
  } catch (err) {
    console.error('[order] gagal kirim struk:', err.message);
  }
  if (config.reviewEnabled) {
    const user = getUserById(order.user_id);
    notifyUser(user?.telegram_id, `⭐ <b>Beri rating pesanan #${order.id}</b>\nBagaimana pengalaman Anda?`, {
      reply_markup: {
        inline_keyboard: [[1, 2, 3, 4, 5].map((n) => ({ text: '⭐'.repeat(n), callback_data: `rev:${order.id}:${n}` }))],
      },
    }).catch(() => {});
  }
  return getOrder(order.id);
}

export async function failOrder(orderId, reason = 'Pesanan gagal diproses.') {
  const order = getOrder(orderId);
  if (!order) return null;
  if (['completed', 'failed', 'refunded_to_balance', 'refunded_manual', 'cancelled', 'expired'].includes(order.status)) return order;
  releaseOrderDeposit(order.code);
  await releaseStockLock(order.flowData?.lock_token);
  const fresh = updateOrder(order.id, { status: 'failed', profit: 0, error: String(reason), provider_status: order.provider_status || 'failed' });
  const job = getDb().prepare('SELECT id FROM provider_jobs WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(order.code);
  if (job) updateJob(job.id, { status: 'failed', last_error: String(reason) });
  await pushOrderStatus(fresh).catch(() => {});
  const user = getUserById(order.user_id);
  notifyUser(
    user?.telegram_id,
    `❌ <b>Pesanan #${order.id} gagal</b>\n<blockquote>Layanan: ${escapeHtml(order.service_name)}\nTujuan: ${escapeHtml(order.destination)}\nTotal: ${rupiah(order.sell_amount)}</blockquote>${escapeHtml(reason)}\n\nAdmin akan membantu menyelesaikan pesanan Anda.`,
  ).catch(() => {});
  await notifyAdmin(
    `⚠️ <b>Order gagal diproses</b>\n<blockquote>Order: #${order.id} (${escapeHtml(order.code)})\nLayanan: ${escapeHtml(order.service_name)}\nTujuan: ${escapeHtml(order.destination)}\nHarga Jual: ${rupiah(order.sell_amount)}\nModal: ${rupiah(order.cost_amount)}\nAlasan: ${escapeHtml(reason)}</blockquote>Pilih tindakan:`,
    {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '✅ Selesai', callback_data: `adm:ord:done:${order.id}`, style: 'success' },
            { text: '❌ Gagal', callback_data: `adm:ord:fail:${order.id}`, style: 'danger' },
          ],
          [
            { text: '💼 Mutasi ke Saldo', callback_data: `adm:ord:balance:${order.id}`, style: 'success' },
            { text: '🔁 Coba Ulang', callback_data: `adm:ord:retry:${order.id}`, style: 'primary' },
          ],
          [{ text: '❌ Tutup Order', callback_data: `adm:ord:close:${order.id}`, style: 'danger' }],
        ],
      },
    },
  );
  return fresh;
}

/** Mutasi dana order gagal ke saldo user (type=refund_balance, tanpa mengubah laba). */
export async function refundOrderToBalance(adminId, orderId) {
  return tx(() => {
    const order = getOrder(orderId);
    if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
    if (['refunded_to_balance', 'refunded_manual'].includes(order.status)) return { ok: false, reason: 'Order sudah direfund.' };
    if (order.status !== 'failed') return { ok: false, reason: `Hanya order gagal yang bisa dimutasi (status: ${order.status}).` };
    const amount = Number(order.sell_amount) || 0;
    creditBalance(order.user_id, amount, 'refund_balance', { orderId: order.code, note: `Mutasi order gagal #${order.id}` });
    updateOrder(order.id, { status: 'refunded_to_balance', refund_type: 'balance', profit: 0 });
    releaseOrderDeposit(order.code);
    logAdmin(adminId, 'order_refund_balance', 'order', order.code, rupiah(amount));
    const user = getUserById(order.user_id);
    const balance = getBalance(order.user_id);
    notifyUser(
      user?.telegram_id,
      `💼 <b>Dana order #${order.id} dimutasi ke saldo</b>\n<blockquote>Nominal: ${rupiah(amount)}\nSaldo sekarang: ${rupiah(balance)}</blockquote>`,
      {
        reply_markup: {
          inline_keyboard: [[{ text: '🛒 Belanja Pakai Saldo', callback_data: 'm:main', style: 'success' }]],
        },
      },
    ).catch(() => {});
    return { ok: true, order: getOrder(order.id), balance };
  });
}

/** Refund manual via transfer (tidak menambah laba, tidak mengubah modal). */
export async function refundOrderManual(adminId, orderId, note = '') {
  return tx(() => {
    const order = getOrder(orderId);
    if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
    if (['refunded_to_balance', 'refunded_manual'].includes(order.status)) return { ok: false, reason: 'Order sudah direfund.' };
    if (!['failed', 'processing', 'submit_failed', 'awaiting_provider', 'waiting_confirmation', 'awaiting_confirmation'].includes(order.status)) {
      return { ok: false, reason: `Status order ${order.status} tidak bisa direfund manual.` };
    }
    updateOrder(order.id, { status: 'refunded_manual', refund_type: 'manual', note: note || order.note, profit: 0 });
    releaseOrderDeposit(order.code);
    logAdmin(adminId, 'order_refund_manual', 'order', order.code, note || rupiah(order.sell_amount));
    const user = getUserById(order.user_id);
    notifyUser(
      user?.telegram_id,
      `↩️ <b>Refund manual order #${order.id}</b>\nNominal ${rupiah(order.sell_amount)} akan dikembalikan lewat transfer manual.${note ? `\nCatatan: ${escapeHtml(note)}` : ''}`,
    ).catch(() => {});
    return { ok: true, order: getOrder(order.id) };
  });
}

/** Coba ulang order gagal tanpa memotong saldo user lagi. */
export async function retryOrder(adminId, orderId) {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  const waitingBalance = isSubmitFailed(order);
  if (order.status !== 'failed' && !waitingBalance) {
    return { ok: false, reason: `Hanya order gagal atau menunggu saldo yang bisa diulang (status: ${order.status}${order.provider_status ? `/${order.provider_status}` : ''}).` };
  }
  releaseOrderDeposit(order.code);
  const serviceRow = getServiceRow(order.service_id);
  const qty = Math.max(1, Number(order.qty) || 1);
  const primaryCost = serviceRow ? Math.round((Number(serviceRow.cost_amount) || 0) * qty) : null;
  updateOrder(order.id, {
    status: 'awaiting_provider',
    error: null,
    profit: 0,
    provider_status: null,
    fallback_used: 0,
    ...(primaryCost !== null ? { cost_amount: primaryCost } : {}),
  });
  logAdmin(adminId, 'order_retry', 'order', order.code);
  await processOrder(order.id);
  return { ok: true, order: getOrder(order.id) };
}

/** Tutup order gagal (tidak ada mutasi/refund). */
export async function closeOrder(adminId, orderId, note = '') {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (['completed', 'refunded_to_balance', 'refunded_manual'].includes(order.status)) return { ok: false, reason: 'Order sudah final.' };
  releaseOrderDeposit(order.code);
  await releaseStockLock(order.flowData?.lock_token);
  updateOrder(order.id, { status: 'cancelled', note: note || order.note });
  logAdmin(adminId, 'order_close', 'order', order.code, note || '');
  return { ok: true, order: getOrder(order.id) };
}

/** User membatalkan order sebelum masuk waiting_provider. */
export async function cancelOrderByUser(orderId, userId) {
  const order = getOrder(orderId);
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };
  if (Number(order.user_id) !== Number(userId)) return { ok: false, reason: 'Order ini bukan milik Anda.' };
  if (!['waiting_payment', 'awaiting_payment', 'waiting_confirmation', 'awaiting_confirmation', 'draft'].includes(order.status)) {
    return { ok: false, reason: 'Order sudah diproses dan tidak bisa dibatalkan.' };
  }
  cancelActiveSkpTopups(order.id, 'Dibatalkan user');
  releaseOrderDeposit(order.code);
  await releaseStockLock(order.flowData?.lock_token);
  const cancelled = updateOrder(order.id, { status: 'cancelled', unique_amount: null });
  await pushOrderStatus(cancelled).catch(() => {});
  return { ok: true, order: cancelled };
}

/** Job sweep: order yang tertahan karena saldo SekaliPay kurang dicoba ulang saat saldo cukup. */
export async function processWaitingBalanceOrders(limit = 10) {
  if (config.dryRun) return 0;
  const rows = getDb()
    .prepare("SELECT id, cost_amount FROM skp_orders WHERE status = 'submit_failed' OR (status = 'processing' AND provider_status IN ('submit_failed','waiting_balance')) ORDER BY id ASC LIMIT ?")
    .all(limit);
  if (!rows.length) return 0;
  // Order submit_failed tidak boleh menyimpan hold modal; lepas sisa hold lama.
  for (const row of rows) {
    const waiting = getOrder(row.id);
    if (waiting) releaseOrderDeposit(waiting.code);
  }
  let count = 0;
  // Coba ulang semua order menunggu saldo tanpa cek saldo lokal yang bisa menghambat.
  for (const row of rows) {
    await processOrder(row.id);
    count += 1;
  }
  return count;
}

/** Job sweep: order unpaid lewat TTL menjadi expired + lepas hold modal. */
export async function expireStaleOrders() {
  const cutoff = new Date(Date.now() - config.topupTtlHours * 3600_000).toISOString();
  const rows = unpaidOrders();
  let count = 0;
  for (const order of rows) {
    if (new Date(order.created_at).getTime() > new Date(cutoff).getTime()) continue;
    const expired = updateOrder(order.id, { status: 'expired', unique_amount: null });
    expireSkpTopupsForOrder(order.id);
    releaseOrderDeposit(order.code);
    await releaseStockLock(order.flowData?.lock_token);
    await pushOrderStatus(expired).catch(() => {});
    count += 1;
    const user = getUserById(order.user_id);
    notifyUser(user?.telegram_id, `⌛ <b>Order #${order.id} kedaluwarsa</b>\nOrder ${escapeHtml(order.service_name)} dibatalkan karena tidak ada pembayaran dalam ${config.topupTtlHours} jam.`).catch(() => {});
  }
  return count;
}

/* ------------------------------------------------------------------ */
/* Webhook provider                                                    */
/* ------------------------------------------------------------------ */

export async function applyProviderEvent(event, payload) {
  const data = payload?.data || payload || {};
  const ref = data.ref_id || data.invoice || data.merchant_ref_id;
  let order = ref ? getOrderByCode(ref) : null;
  if (!order && ref && String(ref).endsWith('-F')) order = getOrderByCode(String(ref).slice(0, -2));
  if (!order && ref) {
    const byRef = getDb().prepare('SELECT id FROM skp_orders WHERE provider_ref = ?').get(String(ref));
    if (byRef) order = getOrder(byRef.id);
  }
  if (!order) return { ok: false, reason: 'Order tidak ditemukan.' };

  if (event === 'order.paid') {
    if (!order.paid_at) updateOrder(order.id, { paid_at: nowIso() });
    return { ok: true, order };
  }
  if (event === 'order.completed' || data.status === 'completed' || data.status === 'success') {
    const done = await completeOrder(order.id, { detail: data });
    return { ok: true, order: done };
  }
  if (['order.canceled', 'order.failed', 'order.cancelled'].includes(event) || ['failed', 'canceled', 'cancelled', 'expired'].includes(String(data.status || '').toLowerCase())) {
    const failed = await failOrder(order.id, data.message || 'Provider membatalkan pesanan.');
    return { ok: true, order: failed };
  }
  if (event === 'order.item.sent') {
    const done = await completeOrder(order.id, { detail: data });
    return { ok: true, order: done };
  }
  return { ok: true, order };
}

/** Sinkronisasi status order processing lewat polling detail provider (cadangan webhook). */
export async function pollProcessingOrders(limit = 5) {
  if (config.dryRun || config.useRustWorker) return 0;
  const rows = ordersByStatus('processing', limit);
  let changed = 0;
  for (const order of rows) {
    if (!order.provider_ref || order.provider_status === 'queued') continue;
    try {
      const res = await fetchTrxDetail(order.provider_ref || order.code);
      const data = res?.data || {};
      const mapped = mapProviderStatus(data.status);
      if (mapped === 'completed') {
        await completeOrder(order.id, { detail: data });
        changed += 1;
      } else if (mapped === 'failed') {
        await failOrder(order.id, data.message || 'Provider menyatakan transaksi gagal.');
        changed += 1;
      } else {
        updateOrder(order.id, { provider_status: String(data.status || order.provider_status || 'processing') });
      }
    } catch (err) {
      console.warn('[order] poll status gagal:', err?.code || err?.message);
    }
  }
  return changed;
}

/** Mode Rust worker: baca hasil job yang sudah selesai dan finalkan order di Node. */
export async function finalizeRustJobs() {
  if (!config.useRustWorker) return 0;
  const db = getDb();
  // Hanya job yang order-nya masih perlu difinalkan. Job lama yang sudah selesai
  // tidak boleh memenuhi LIMIT dan menghalangi job baru (order stuck di processing).
  const jobs = db
    .prepare(
      `SELECT j.* FROM provider_jobs j
       LEFT JOIN skp_orders o ON o.code = j.order_id
       WHERE (j.status = 'done' AND (o.status IS NULL OR o.status NOT IN ('completed','failed','cancelled','expired','refunded_to_balance','refunded_manual')))
          OR (j.status = 'failed' AND (o.status IN ('processing','submit_failed') OR o.status IS NULL))
          OR (j.status = 'waiting_balance' AND (o.status IS NULL OR o.status NOT IN ('submit_failed','completed','failed','cancelled','expired','refunded_to_balance','refunded_manual')))
          OR (j.status = 'submitted' AND (o.status IN ('processing','awaiting_provider','submit_failed') OR o.status IS NULL))
       ORDER BY j.id ASC LIMIT 20`,
    )
    .all();
  let changed = 0;
  for (const job of jobs) {
    const order = getOrderByCode(job.order_id);
    if (!order) continue;
    const balanceError = job.status === 'waiting_balance'
      || (job.status === 'failed' && String(job.last_error || '').includes('BALANCE_IS_INSUFFICIENT'));
    if (balanceError) {
      // Saldo reseller kurang: order ditahan submit_failed, bukan digagalkan.
      // Sweep 60 dtk mengembalikan job ke pending agar worker mengirim ulang dengan ref_id sama.
      if (!isSubmitFailed(order) && !['completed', 'failed', 'cancelled', 'expired', 'refunded_to_balance', 'refunded_manual'].includes(order.status)) {
        await holdWaitingBalance(order, 'BALANCE_IS_INSUFFICIENT');
        changed += 1;
      }
      continue;
    }
    // Job submitted: provider masih memproses. Cek ulang ke provider agar order tidak
    // tertahan di processing selamanya bila webhook tidak masuk.
    if (job.status === 'submitted') {
      let data = null;
      try {
        const res = await fetchTrxDetail(job.provider_ref || order.code);
        data = res?.data && typeof res.data === 'object' ? res.data : {};
      } catch (err) {
        console.warn('[order] cek status job rust gagal:', err?.code || err?.message);
        continue;
      }
      const mapped = mapProviderStatus(data.status);
      if (mapped === 'completed') {
        updateJob(job.id, { status: 'done', provider_ref: data.ref_id || data.invoice || job.provider_ref || order.code, last_error: null });
        const fresh = await completeOrder(order.id, { detail: data });
        if (fresh) changed += 1;
      } else if (mapped === 'failed') {
        const reason = data.message || data.error || 'Provider menyatakan transaksi gagal.';
        updateJob(job.id, { status: 'failed', last_error: reason });
        await failOrder(order.id, reason);
        changed += 1;
      }
      continue;
    }
    if (job.status === 'done' && !['completed', 'failed', 'refunded_to_balance', 'refunded_manual', 'cancelled'].includes(order.status)) {
      // Ambil detail transaksi agar lisensi/SN/kode SMM ikut terkirim ke pemilik.
      let detail = { status: 'completed', ref_id: job.provider_ref || order.code };
      try {
        const res = await fetchTrxDetail(job.provider_ref || order.code);
        const data = res?.data && typeof res.data === 'object' ? res.data : null;
        if (data && (data.status || data.licenses || data.h2h_results || data.smm_results || data.items || data.item)) detail = data;
      } catch {
        /* pakai detail minimal */
      }
      const fresh = await completeOrder(order.id, { detail });
      if (fresh) changed += 1;
    } else if (job.status === 'failed' && ['processing', 'submit_failed'].includes(order.status)) {
      await failOrder(order.id, job.last_error || 'Worker provider gagal memproses order.');
      changed += 1;
    }
  }
  return changed;
}

/* ------------------------------------------------------------------ */
/* Ringkasan & riwayat                                                 */
/* ------------------------------------------------------------------ */

export function userOrders(userId, limit = 10) {
  return listUserOrders(userId, limit);
}

export function orderDetailText(order, { forAdmin = false } = {}) {
  return receiptText(order, { forAdmin });
}

export function statusText(order) {
  return truncate(
    `${receiptText(order)}`,
    3900,
  );
}

export { ensureDepositFresh, updateService, getOrder, getOrderByCode };
