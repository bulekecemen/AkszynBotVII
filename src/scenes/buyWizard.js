import { config } from '../config.js';
import { CATEGORY_MAP, calcSell, markupSettings } from '../services/catalog.js';
import { getServiceRow, rowToVariant } from '../db/catalog.js';
import { getBalance } from '../db/balance.js';
import { updateOrder, getOrder } from '../db/orders.js';
import {
  attachOrderProof,
  cancelOrderByUser,
  createOrderForFlow,
  markOrderPaidByUser,
  payOrderWithBalance,
  serviceAvailable,
  startManualPayment,
} from '../services/orders.js';
import { isMaintenance } from '../services/settings.js';
import { orderSummaryText } from '../services/receipt.js';
import { validateVoucher } from '../services/voucher.js';
import { confirmKeyboard, manualPaymentKeyboard } from '../keyboards/order.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, rupiah } from '../ui/format.js';
import { t, langOf } from '../ui/messages.js';
import { friendlyError, isPostpaid, purchaseCheck, lockStockForOrder, releaseStockLock } from '../services/resellerApi.js';
import { createOrderInvoice, checkOrderPayment, isQrisActive, listPaymentChannels, channelIsOn } from '../services/gateway/qris.js';
import { sendQrImage } from '../services/telegramUpload.js';
import { retryNet } from '../services/netRetry.js';
import { orderStatusText, orderUserKeyboard, pushOrderStatus } from '../services/orderStatus.js';
import { formatDate } from '../ui/format.js';
import { api } from '../api/client.js';
import { getSetting } from '../db/settings.js';
import { tierDiscountFor } from '../services/membership.js';

const ZONE_GAME_HINTS = /mobile\s*legends|\bmlbb\b|magic\s*chess|wild\s*rift|league\s*of\s*legends|arena\s*of\s*valor|honor\s*of\s*kings/i;
const ZONE_FIELD_KEY = /^(zone|zone_id|zoneid|server|server_id|serverid)$/i;

/** Game yang memakai User ID + Server ID (Mobile Legends, dll), atau varian dengan field server/zone. */
export function needsZoneId(variant) {
  if (!variant) return false;
  if (variant.validation?.requiresZoneId) return true;
  const fields = [...(variant.requiredFields || []), ...(variant.validation?.fields || [])];
  if (fields.some((f) => f && f.required !== false && ZONE_FIELD_KEY.test(String(f.key || '')))) return true;
  return ZONE_GAME_HINTS.test(`${variant.productName || ''} ${variant.name || ''}`);
}

export function stepsFor(variant) {
  if (isPostpaid(variant)) return ['tagihan_target', 'confirm'];
  if (variant.orderProcess === 'smm') return ['smm_target', 'smm_opt', 'smm_comment', 'confirm'];
  const steps = [];
  if (['auto', 'manual'].includes(variant.orderProcess)) steps.push('quantity');
  const zoneRequired = needsZoneId(variant);
  const openDenom = Boolean(variant.providerMeta?.openDenom);
  const noteRequired = (variant.requiredFields || []).some((f) => f.key === 'note' && f.required);
  const hasValidation = Boolean(variant.validation?.available || zoneRequired);
  // Game/akun dengan validasi atau ID+server: minta User ID dulu, lalu Server ID.
  const needTarget =
    zoneRequired ||
    openDenom ||
    (hasValidation && variant.orderProcess !== 'manual' && !noteRequired && !['h2h', 'vip'].includes(variant.orderProcess));
  if (needTarget) steps.push('target');
  if (zoneRequired) steps.push('zone');
  if (openDenom) steps.push('provider_qty');
  if (variant.orderProcess === 'manual') steps.push('note_optional');
  else if (['h2h', 'vip'].includes(variant.orderProcess) || noteRequired) {
    steps.push('note');
  }
  steps.push('confirm');
  return steps;
}

const TEXT_STEPS = new Set(['quantity', 'zone', 'note', 'note_optional', 'target', 'provider_qty', 'smm_target', 'smm_opt', 'smm_comment', 'tagihan_target']);

export function fieldLabel(variant, key, fallback) {
  const field =
    (variant.requiredFields || []).find((f) => f.key === key) ||
    (variant.validation?.fields || []).find((f) => f.key === key);
  return field?.label || fallback;
}

function ask(ctx, text, kb) {
  return respondText(ctx, { text, keyboard: kb });
}

function cancelKb() {
  return keyboard([[button('❌ Batal', 'b:cancel')]]);
}

async function promptStep(ctx, session) {
  const flow = session.flow;
  const row = getServiceRow(flow.serviceId);
  const variant = row ? rowToVariant(row) : null;
  if (!variant) {
    session.flow = null;
    return respondText(ctx, { text: 'Produk tidak ditemukan. Silakan buka katalog lagi.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const step = flow.steps[flow.i];
  const head = `<b>${escapeHtml(variant.name)}${variant.productName ? ` — ${escapeHtml(variant.productName)}` : ''}</b>\n`;

  if (step === 'quantity') {
    return ask(
      ctx,
      `${head}\nMasukkan jumlah pembelian (angka 1 – 100.000).`,
      keyboard([[button('1️⃣ Beli 1', 'b:qty:1')], [button('❌ Batal', 'b:cancel')]]),
    );
  }
  const zoneRequired = needsZoneId(variant);
  if (step === 'zone') {
    const label = fieldLabel(variant, 'zone_id', fieldLabel(variant, 'server_id', 'Server ID'));
    return ask(ctx, `${head}\nSekarang masukkan <b>${escapeHtml(label)}</b> akun tujuan.`, cancelKb());
  }
  if (step === 'target' && (zoneRequired || variant.categoryKey === 'game')) {
    const label = fieldLabel(variant, 'customer_id', fieldLabel(variant, 'user_id', 'User ID'));
    const next = zoneRequired ? '\nSetelah itu Anda akan diminta Server ID.' : '';
    return ask(ctx, `${head}\nMasukkan <b>${escapeHtml(label)}</b> akun tujuan terlebih dahulu.${next}`, cancelKb());
  }
  if (step === 'note') {
    const label = fieldLabel(variant, 'note', 'Nomor Tujuan / User ID');
    return ask(ctx, `${head}\nMasukkan <b>${escapeHtml(label)}</b>.\nMaksimal 50 karakter.`, cancelKb());
  }
  if (step === 'note_optional') {
    return ask(
      ctx,
      `${head}\nMasukkan catatan untuk admin (opsional), misalnya email akun tujuan.`,
      keyboard([[button('⏭️ Lewati', 'b:skip')], [button('❌ Batal', 'b:cancel')]]),
    );
  }
  if (step === 'target') {
    let prompt = 'Masukkan <b>nomor tujuan</b> (nomor HP / ID pelanggan).';
    if (variant.digitalKind === 'data') prompt = 'Masukkan <b>nomor HP tujuan</b> untuk paket data.';
    else if (variant.digitalKind === 'pulsa' && (variant.categoryKey === 'digital' || variant.categoryKey === 'pulsa')) prompt = 'Masukkan <b>nomor HP tujuan</b> untuk isi pulsa.';
    else if (variant.categoryKey === 'nokos') prompt = 'Masukkan <b>negara / provider</b> nomor virtual yang dituju.';
    return ask(ctx, `${head}\n${prompt}`, cancelKb());
  }
  if (step === 'provider_qty') {
    const meta = variant.providerMeta || {};
    const label = meta.qtyLabel || 'Nominal';
    const range = [
      meta.minQty ? `min ${rupiah(meta.minQty)}` : null,
      meta.maxQty ? `maks ${rupiah(meta.maxQty)}` : null,
      meta.stepQty && Number(meta.stepQty) > 1 ? `kelipatan ${meta.stepQty}` : null,
    ].filter(Boolean).join(' · ');
    return ask(ctx, `${head}\nMasukkan <b>${escapeHtml(label)}</b>.\n${escapeHtml(range)}`, cancelKb());
  }
  if (step === 'smm_target') {
    return ask(ctx, `${head}\nMasukkan <b>link postingan</b> atau <b>username</b> target.\nSMM: estimasi kecepatan mengikuti layanan yang dipilih.`, cancelKb());
  }
  if (step === 'smm_opt') {
    return ask(
      ctx,
      `${head}\nMasukkan <b>opsi tambahan SMM</b> (opsional), pisahkan dengan koma.\nContoh: @username, #hashtag.`,
      keyboard([[button('⏭️ Lewati', 'b:skip')], [button('❌ Batal', 'b:cancel')]]),
    );
  }
  if (step === 'smm_comment') {
    return ask(
      ctx,
      `${head}\nMasukkan <b>komentar</b> untuk layanan SMM (opsional).\nKosongkan bila layanan tidak butuh komentar.`,
      keyboard([[button('⏭️ Lewati', 'b:skip')], [button('❌ Batal', 'b:cancel')]]),
    );
  }
  if (step === 'tagihan_target') {
    return ask(ctx, `${head}\nMasukkan <b>nomor pelanggan / ID pelanggan</b> untuk cek tagihan.`, cancelKb());
  }
  return promptConfirm(ctx, session, ctx.state.user);
}

let lowBalanceAlertAt = 0;
/** Beri tahu admin (maks. sekali per 10 menit) saat saldo SekaliPay toko kurang. */
function notifyLowStoreBalance() {
  const now = Date.now();
  if (now - lowBalanceAlertAt < 10 * 60_000) return;
  lowBalanceAlertAt = now;
  import('../services/notify.js')
    .then(({ notifyAdmin }) =>
      notifyAdmin(
        '⚠️ <b>Saldo SekaliPay toko kurang</b>\n<blockquote>Cek produk: BALANCE_IS_INSUFFICIENT.\nPembeli tetap diizinkan membayar dulu; pembayaran masuk ke saldo SekaliPay.\nPastikan saldo SekaliPay cukup sebelum pesanan dikirim ke provider.</blockquote>',
      ),
    )
    .catch(() => {});
}

export async function promptConfirm(ctx, session, user) {
  const flow = session.flow;
  if (!flow) return null;
  const row = getServiceRow(flow.serviceId);
  const variant = row ? rowToVariant(row) : null;
  if (!row || !variant) {
    session.flow = null;
    return respondText(ctx, { text: 'Produk tidak ditemukan. Silakan buka katalog lagi.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  if (!serviceAvailable(row)) {
    session.flow = null;
    return respondText(ctx, {
      text: `${t(langOf(user), 'unavailable')}\n<blockquote>${escapeHtml(variant.name)} — ${escapeHtml(variant.productName || '')}</blockquote>`,
      keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (!flow.orderId) {
    // Cek purchase_check tepat sebelum pembeli membayar (purchasable null = belum pasti, tetap lanjut).
    try {
      const check = await purchaseCheck(variant, flow.data);
      if (check?.data?.purchase_check?.code === 'BALANCE_IS_INSUFFICIENT') notifyLowStoreBalance();
    } catch (err) {
      const code = String(err?.code || '');
      const blockCodes = new Set([
        'PRODUCT_TEMPORARILY_UNAVAILABLE',
        'ITEM_ID_NOT_VALID',
        'PROVIDER_QTY_NOT_ALLOWED',
        'BELOW_MIN_ORDER',
        'ABOVE_MAX_ORDER',
        'OUT_OF_STOCK',
      ]);
      if (code === 'BALANCE_IS_INSUFFICIENT') {
        // Saldo toko kurang: jangan blokir pembelian. Beri tahu admin saja.
        notifyLowStoreBalance();
      } else if (blockCodes.has(code)) {
        session.flow = null;
        return respondText(ctx, {
          text: `❌ ${escapeHtml(friendlyError(err).text)}`,
          keyboard: keyboard([[button('◀️ Kembali', `svc:${flow.serviceId}`)], [button('🏠 Menu Utama', 'm:main')]]),
        });
      }
    }
    // Stock lock sebelum pembeli membayar (maks 10 menit) untuk item auto dengan stok terbatas.
    const lock = await lockStockForOrder({ variant, flowData: flow.data, stock: row.stock, lockDuration: 600 });
    if (!lock.ok) {
      session.flow = null;
      const friendly = friendlyError(lock.error);
      return respondText(ctx, {
        text: `❌ ${escapeHtml(friendly.text)}`,
        keyboard: keyboard([[button('◀️ Kembali', `svc:${flow.serviceId}`)], [button('🏠 Menu Utama', 'm:main')]]),
      });
    }
    if (lock.lockToken) {
      flow.data.lock_token = lock.lockToken;
      if (lock.expiresAt) flow.data.lock_expires_at = lock.expiresAt;
    } else {
      delete flow.data.lock_token;
      delete flow.data.lock_expires_at;
    }
    // Tagihan pascabayar: harga mengikuti total hasil cek tagihan + markup toko.
    let orderService = variant;
    const inquiryTotal = Number(flow.data?.inquiry_total) || 0;
    if (isPostpaid(variant) && inquiryTotal > 0) {
      const m = markupSettings();
      orderService = { ...variant, costAmount: inquiryTotal, sellPrice: Math.max(1, calcSell(inquiryTotal, m.mode, m.value)) };
    }
    let order;
    try {
      order = createOrderForFlow({
        user,
        service: orderService,
        flowData: flow.data,
        chatId: ctx.chat?.id,
        messageId: ctx.callbackQuery?.message?.message_id || null,
      });
    } catch (err) {
      await releaseStockLock(lock.lockToken);
      throw err;
    }
    flow.orderId = order.id;
  }
  const order = getOrder(flow.orderId);
  if (!order) {
    session.flow = null;
    return respondText(ctx, { text: 'Order tidak ditemukan.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const balance = getBalance(user.id);
  const accountLineParts = [];
  if (flow.data?.account_name) accountLineParts.push(`Akun: <b>${escapeHtml(flow.data.account_name)}</b>${flow.data.zone_id ? ` • Zone ${escapeHtml(flow.data.zone_id)}` : ''}`);
  if (flow.data?.inquiry_total) {
    accountLineParts.push(
      `Tagihan: <b>${rupiah(flow.data.inquiry_total)}</b>${flow.data.inquiry_period ? ` · Periode ${escapeHtml(flow.data.inquiry_period)}` : ''}${flow.data.inquiry_name ? `\nNama: ${escapeHtml(flow.data.inquiry_name)}` : ''}`,
    );
  }
  const accountLine = accountLineParts.length ? accountLineParts.join('\n') : null;
  const text = [
    orderSummaryText(order),
    ...(accountLine ? ['', accountLine] : []),
    '',
    balance >= order.sell_amount
      ? `Saldo Anda cukup (${rupiah(balance)}). Pilih metode pembayaran di bawah.`
      : `Saldo Anda ${rupiah(balance)} tidak cukup. Pilih Transfer Manual atau isi saldo dulu.`,
  ].join('\n');
  return respondText(ctx, { text, keyboard: confirmKeyboard(order, { balance, voucherEnabled: config.voucherEnabled }) });
}

export async function startBuy(ctx, user, serviceId) {
  if (isMaintenance()) {
    return respondText(ctx, { text: t(langOf(user), 'maintenance'), keyboard: keyboard([[button('◀️ Kembali', 'nav:list'), button('🏠 Menu Utama', 'm:main')]]) });
  }
  const row = getServiceRow(serviceId);
  if (!row) return respondText(ctx, { text: t(langOf(user), 'notFound'), keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  const variant = rowToVariant(row);
  if (!serviceAvailable(row)) {
    return respondText(ctx, {
      text: `${t(langOf(user), 'unavailable')}\n<blockquote>${escapeHtml(variant.name)} — ${escapeHtml(variant.productName || '')}</blockquote>`,
      keyboard: keyboard([[button('◀️ Kembali', 'nav:list'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  const session = ctx.session;
  session.awaiting = null;
  session.admin = null;
  if (session.flow?.orderId) {
    const old = getOrder(session.flow.orderId);
    if (old && ['draft', 'waiting_payment', 'awaiting_payment'].includes(old.status)) await cancelOrderByUser(old.id, user.id);
  }
  session.flow = { type: 'buy', serviceId: Number(serviceId), steps: stepsFor(variant), i: 0, data: { quantity: 1 }, orderId: null };
  return promptStep(ctx, session);
}

async function verifyAccountLookup(ctx, variant, data, step) {
  const zoneRequired = needsZoneId(variant);
  if (!(variant.validation?.available || zoneRequired)) return true;
  const customerId = data.target || data.note;
  if (!customerId) return true;
  if (zoneRequired && !data.zone_id) return true;
  try {
    const res = await api.validate({
      item_id: variant.id,
      customer_id: String(customerId),
      ...(data.zone_id ? { zone_id: String(data.zone_id) } : {}),
    });
    const d = res?.data || {};
    const display = d.display_name || [d.account_name, d.region].filter(Boolean).join(' • ') || null;
    if (display) {
      data.account_name = display;
      await ctx.reply(`✅ Akun ditemukan: <b>${escapeHtml(display)}</b>${data.zone_id ? ` • Zone ${escapeHtml(data.zone_id)}` : ''}`, { parse_mode: 'HTML' }).catch(() => {});
    } else {
      delete data.account_name;
    }
    return true;
  } catch (err) {
    const code = `${err?.code || ''} ${err?.message || ''}`;
    if (/NOT_FOUND|TIDAK_DITEMUKAN/i.test(code)) {
      await ctx.reply('❌ Akun tidak ditemukan. Periksa kembali User ID / Zone ID lalu kirim ulang.').catch(() => {});
      if (step === 'zone') delete data.zone_id;
      if (step === 'target') delete data.target;
      delete data.account_name;
      return false;
    }
    // Validasi tidak tersedia / gangguan provider: lanjut tanpa nickname.
    delete data.account_name;
    return true;
  }
}

async function advance(ctx, session, user) {
  session.flow.i += 1;
  const step = session.flow.steps[session.flow.i];
  if (step === 'confirm' || !step) return promptConfirm(ctx, session, user);
  return promptStep(ctx, session);
}

export async function handleBuyText(ctx, session, user, text) {
  const flow = session.flow;
  const row = getServiceRow(flow.serviceId);
  const variant = row ? rowToVariant(row) : null;
  if (!variant) {
    session.flow = null;
    return respondText(ctx, { text: 'Produk tidak ditemukan. Silakan buka katalog lagi.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const step = flow.steps[flow.i];
  if (!TEXT_STEPS.has(step)) {
    return ctx.reply('Tekan tombol yang tersedia, atau ketik /start untuk membuka katalog.');
  }
  const value = String(text).trim();

  if (step === 'quantity') {
    const qty = Number(value.replace(/[^\d]/g, ''));
    if (!qty || qty < 1 || qty > 100000) return ctx.reply('Jumlah tidak valid. Masukkan angka 1 – 100.000.');
    if (variant.orderProcess === 'manual' && qty > 100) return ctx.reply('Maksimal 100 item per pesanan untuk produk manual.');
    flow.data.quantity = qty;
    return advance(ctx, session, user);
  }
  if (step === 'provider_qty') {
    const nominal = Number(value.replace(/[^\d]/g, ''));
    const meta = variant.providerMeta || {};
    if (!nominal) return ctx.reply('Nominal tidak valid. Masukkan angka.');
    if (meta.minQty && nominal < meta.minQty) return ctx.reply(`Nominal minimum ${rupiah(meta.minQty)}.`);
    if (meta.maxQty && nominal > meta.maxQty) return ctx.reply(`Nominal maksimum ${rupiah(meta.maxQty)}.`);
    if (meta.stepQty && Number(meta.stepQty) > 1 && nominal % Number(meta.stepQty) !== 0) return ctx.reply(`Nominal harus kelipatan ${meta.stepQty}.`);
    flow.data.provider_qty = nominal;
    return advance(ctx, session, user);
  }
  if (step === 'zone') {
    if (!/^[0-9A-Za-z_-]{1,30}$/.test(value)) return ctx.reply('Server ID tidak valid (huruf/angka, maksimal 30 karakter).');
    flow.data.zone_id = value;
    if (!(await verifyAccountLookup(ctx, variant, flow.data, 'zone'))) return;
    return advance(ctx, session, user);
  }
  if (step === 'note' || step === 'note_optional') {
    if (value.length > 50) return ctx.reply('Maksimal 50 karakter.');
    if (step === 'note_optional' && !value) flow.data.note = '';
    else flow.data.note = value;
    return advance(ctx, session, user);
  }
  if (step === 'target') {
    if (!/^[0-9A-Za-z._:\/-]{3,120}$/.test(value)) return ctx.reply('Target tidak valid. Periksa kembali nomor/ID tujuan.');
    flow.data.target = value;
    if (!(await verifyAccountLookup(ctx, variant, flow.data, 'target'))) return;
    return advance(ctx, session, user);
  }
  if (step === 'smm_target') {
    if (/^https?:\/\//i.test(value)) {
      try {
        new URL(value);
      } catch {
        return ctx.reply('Format URL tidak valid. Contoh: https://instagram.com/p/xxxx');
      }
    } else if (!/^@?[A-Za-z0-9._]{2,40}$/.test(value)) {
      return ctx.reply('Link atau username tidak valid.');
    }
    flow.data.target = value;
    flow.data.note = value;
    return advance(ctx, session, user);
  }
  if (step === 'smm_opt') {
    if (value.length > 200) return ctx.reply('Opsi tambahan maksimal 200 karakter.');
    // Field opsi SMM masuk ke opt_smm (array string).
    flow.data.opt_smm = value.split(',').map((v) => v.trim()).filter(Boolean);
    return advance(ctx, session, user);
  }
  if (step === 'smm_comment') {
    if (value.length > 300) return ctx.reply('Komentar maksimal 300 karakter.');
    // Komentar SMM masuk ke comment_smm.
    flow.data.comment_smm = value;
    return advance(ctx, session, user);
  }
  if (step === 'tagihan_target') {
    if (!/^[0-9A-Za-z-]{3,40}$/.test(value)) return ctx.reply('Nomor pelanggan tidak valid.');
    try {
      const res = await api.trxInquiry({ item_id: variant.id, target: value });
      const d = res?.data || {};
      if (!d.inquiry_token) return ctx.reply('Cek tagihan gagal: token inquiry tidak diterima. Coba lagi beberapa saat lagi.');
      flow.data.target = value;
      flow.data.note = value;
      flow.data.inquiry_token = d.inquiry_token;
      flow.data.inquiry_name = d.nama || '';
      flow.data.inquiry_period = d.periode || '';
      flow.data.inquiry_bill = Number(d.bill_amount) || 0;
      flow.data.inquiry_admin = Number(d.admin) || 0;
      flow.data.inquiry_total = Number(d.total) || 0;
      flow.data.inquiry_expires_at = d.expired_at || null;
      flow.data.account_name = [d.nama, d.periode ? `Periode ${d.periode}` : ''].filter(Boolean).join(' • ') || undefined;
      return advance(ctx, session, user);
    } catch (err) {
      const friendly = friendlyError(err);
      return ctx.reply(`❌ Cek tagihan gagal: ${friendly.text || friendly.code || 'coba lagi nanti'}. Kirim ulang nomor pelanggan.`);
    }
  }
  return ctx.reply('Ketik /cancel untuk membatalkan, lalu mulai lagi dari menu.');
}

export function manualPaymentText(order) {
  const info = getSetting('manual_payment_info', config.manualPaymentInfo) || config.manualPaymentInfo;
  return [
    `💸 <b>Transfer Manual — Order #${order.id}</b>`,
    `<blockquote>Transfer tepat: <b>${rupiah(order.unique_amount)}</b>\nTotal tagihan: ${rupiah(order.sell_amount)}\n${escapeHtml(info)}</blockquote>`,
    'Langkah setelah transfer:',
    '1. Tekan <b>📎 Kirim Bukti Transfer</b>, lalu kirim satu foto bukti transfer.',
    '2. Bisa juga tekan <b>✅ Saya Sudah Bayar</b> bila tidak punya foto bukti.',
    'Admin memeriksa bukti lalu memproses pesanan. Status order berubah otomatis.',
  ].join('\n');
}

/** Callback scene belanja: b:*, pay:*, order:*, voucher:*. */
export async function handleBuyCallback(ctx, session, user, ns, parts) {
  if (ns === 'b') {
    const action = parts[1];
    if (action === 'cancel') {
      await answerCb(ctx);
      if (session.flow?.orderId) {
        const old = getOrder(session.flow.orderId);
        if (old && ['draft', 'waiting_payment', 'awaiting_payment'].includes(old.status)) await cancelOrderByUser(old.id, user.id);
      }
      session.flow = null;
      return respondText(ctx, { text: t(langOf(user), 'cancelled'), keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
    }
    if (action === 'skip' && session.flow) {
      await answerCb(ctx);
      const step = session.flow.steps[session.flow.i];
      if (step === 'smm_opt') session.flow.data.opt_smm = [];
      else if (step === 'smm_comment') session.flow.data.comment_smm = '';
      else session.flow.data.note = '';
      return advance(ctx, session, user);
    }
    if (action === 'qty' && session.flow) {
      await answerCb(ctx);
      session.flow.data.quantity = Number(parts[2]) || 1;
      return advance(ctx, session, user);
    }
    if (action === 'start') {
      await answerCb(ctx);
      return startBuy(ctx, user, parts[2]);
    }
    if (action === 'again') {
      await answerCb(ctx);
      const old = getOrder(Number(parts[2]));
      if (!old || Number(old.user_id) !== Number(user.id)) return answerCb(ctx, 'Order tidak ditemukan.', true);
      if (isMaintenance()) {
        return respondText(ctx, { text: t(langOf(user), 'maintenance'), keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
      }
      const row = getServiceRow(old.service_id);
      const variant = row ? rowToVariant(row) : null;
      if (!row || !variant || !serviceAvailable(row)) {
        return respondText(ctx, {
          text: '❌ Paket ini sudah tidak tersedia di katalog. Silakan pilih layanan lain.',
          keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
        });
      }
      session.awaiting = null;
      session.admin = null;
      const data = { ...(old.flowData || {}), quantity: old.flowData?.quantity || old.qty || 1 };
      delete data.voucherCode;
      delete data.lock_token;
      delete data.lock_expires_at;
      session.flow = { type: 'buy', serviceId: Number(old.service_id), steps: ['confirm'], i: 0, data, orderId: null };
      return promptConfirm(ctx, session, user);
    }
    return answerCb(ctx);
  }

  if (ns === 'pay') {
    const method = parts[1];
    const orderId = Number(parts[2]);
    const order = getOrder(orderId);
    if (!order || Number(order.user_id) !== Number(user.id)) return answerCb(ctx, 'Order tidak ditemukan.', true);
    if (method === 'bal') {
      await answerCb(ctx, 'Memproses pembayaran saldo...');
      const result = await payOrderWithBalance(order.id, user);
      if (!result.ok) {
        if (result.reason === 'Saldo tidak cukup.') {
          await respondText(ctx, {
            text: `${t(langOf(user), 'insufficient')}\n${t(langOf(user), 'topupHint')}`,
            keyboard: keyboard([[button('💰 Isi Saldo', 'bal:menu')], [button('◀️ Kembali', `svc:${order.service_id}`)]]),
          });
          return;
        }
        await respondText(ctx, {
          text: `❌ ${escapeHtml(result.reason)}`,
          keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
        });
        return;
      }
      session.flow = null;
      const fresh = getOrder(order.id);
      return respondText(ctx, {
        text: [
          `✅ <b>Pembayaran saldo berhasil</b>`,
          `<blockquote>Order: #${fresh.id}\nLayanan: ${escapeHtml(fresh.service_name)}\nTujuan: ${escapeHtml(fresh.destination)}\nTotal: ${rupiah(fresh.sell_amount)}\nStatus: ${fresh.status === 'completed' ? 'Selesai' : 'Sedang diproses'}</blockquote>`,
          fresh.status === 'completed' ? 'Struk sudah dikirim di atas.' : 'Pesanan sedang dikirim ke provider. Notifikasi akan dikirim setelah selesai.',
        ].join('\n'),
        keyboard: keyboard([[button('🧾 Riwayat', 'hist:list'), button('🏠 Menu Utama', 'm:main')]]),
      });
    }
    if (method === 'manual') {
      if (!['draft', 'waiting_payment', 'awaiting_payment'].includes(order.status)) return answerCb(ctx, 'Order sudah diproses.', true);
      await answerCb(ctx);
      session.flow = null;
      const updated = startManualPayment(order.id, { chatId: ctx.chat?.id, messageId: ctx.callbackQuery?.message?.message_id });
      return respondText(ctx, { text: manualPaymentText(updated), keyboard: manualPaymentKeyboard(updated.id) });
    }
    if (method === 'qris') {
      if (!isQrisActive()) return answerCb(ctx, 'Pembayaran otomatis nonaktif.', true);
      if (!['draft', 'waiting_payment', 'awaiting_payment'].includes(order.status)) return answerCb(ctx, 'Order sudah diproses.', true);
      await answerCb(ctx);
      let channels = [];
      try {
        channels = await listPaymentChannels({ force: true });
      } catch (err) {
        return respondText(ctx, {
          text: '❌ Daftar metode pembayaran SekaliPay belum bisa diambil. Coba lagi nanti.',
          keyboard: confirmKeyboard(order, { balance: getBalance(user.id), voucherEnabled: config.voucherEnabled }),
        });
      }
      if (!channels.length) {
        return respondText(ctx, {
          text: 'Belum ada metode pembayaran yang tersedia di SekaliPay.',
          keyboard: confirmKeyboard(order, { balance: getBalance(user.id), voucherEnabled: config.voucherEnabled }),
        });
      }
      const rows = channels.map((c) => {
        const on = channelIsOn(c);
        return [button(`${on ? '✅' : '⏸'} ${c.name || c.service}`, `pay:chan:${order.id}:${c.service}`)];
      });
      rows.push([button('◀️ Kembali', `svc:${order.service_id}`), button('❌ Batalkan Order', `order:cancel:${order.id}`)]);
      return respondText(ctx, {
        text: [
          `💳 <b>Pilih Metode Pembayaran — Order #${order.id}</b>`,
          `<blockquote>Total: <b>${rupiah(order.sell_amount)}</b></blockquote>`,
          'Pilih salah satu metode dari SekaliPay. Metode bertanda ⏸ sedang sementara tidak tersedia.',
        ].join('\n'),
        keyboard: keyboard(rows),
      });
    }
    if (method === 'chan') {
      const service = parts.slice(3).join(':');
      if (!isQrisActive()) return answerCb(ctx, 'Pembayaran otomatis nonaktif.', true);
      if (!['draft', 'waiting_payment', 'awaiting_payment'].includes(order.status)) return answerCb(ctx, 'Order sudah diproses.', true);
      await answerCb(ctx, 'Membuat tagihan...');
      const created = await createOrderInvoice(order, service || null);
      if (!created.ok) {
        if (created.paid) {
          const latest = getOrder(order.id) || order;
          return respondText(ctx, { text: orderStatusText(latest), keyboard: orderUserKeyboard(latest) });
        }
        const latest = getOrder(order.id) || order;
        return respondText(ctx, {
          text: `❌ ${escapeHtml(created.reason)}`,
          keyboard: confirmKeyboard(latest, { balance: getBalance(user.id), voucherEnabled: config.voucherEnabled }),
        });
      }
      session.flow = null;
      const inv = created.order;
      const channelName = created.channelName || 'SekaliPay';
      const totalBill = Number(created.totalBill) || Number(created.data?.amount) || Number(inv.payment_amount) || Number(inv.sell_amount) || 0;
      const orderPrice = Number(inv.sell_amount) || 0;
      const payLinks = Array.isArray(created.paymentLinks) && created.paymentLinks.length
        ? created.paymentLinks
        : (created.paymentLink ? [{ key: 'payment_link', label: 'Link Pembayaran', url: created.paymentLink }] : []);
      const linkLines = payLinks.map((l) => `🔗 <b>${escapeHtml(l.label)}</b>: <a href="${escapeHtml(l.url)}">${escapeHtml(l.url)}</a>`);
      const lines = [
        `🧾 <b>${created.reused ? 'Tagihan Berjalan' : 'Tagihan'} ${escapeHtml(channelName)} — Order #${inv.id}</b>`,
        `<blockquote>Layanan: ${escapeHtml(inv.service_name)}\nTujuan: ${escapeHtml(inv.destination)}\nMetode: ${escapeHtml(channelName)}\nHarga: ${rupiah(orderPrice)}${totalBill !== orderPrice ? `\nTotal bayar (termasuk biaya): <b>${rupiah(totalBill)}</b>` : `\nTotal bayar: <b>${rupiah(totalBill)}</b>`}${created.virtualAccount ? `\nNomor Virtual Account: <code>${escapeHtml(created.virtualAccount)}</code>` : ''}\nStatus: ⏳ Menunggu pembayaran\nKedaluwarsa: ${escapeHtml(formatDate(inv.expires_at, { withZone: true }))}</blockquote>`,
        created.reused ? 'Order ini masih punya tagihan berjalan. Bayar tagihan ini; bot tidak membuat invoice baru.' : '',
        (created.qrLink || created.qrString)
          ? 'Buka gambar QRIS di atas (ketuk file gambar), lalu scan. Atau bayar lewat link pembayaran di bawah. Nominal QR harus sama dengan Total bayar di atas. Status pesan ini berubah otomatis setelah pembayaran masuk.'
          : created.virtualAccount
            ? 'Bayar ke nomor Virtual Account di atas. Status pesan ini berubah otomatis setelah pembayaran masuk.'
            : linkLines.length
              ? 'Buka tautan pembayaran di bawah untuk menyelesaikan pembayaran. Status pesan ini berubah otomatis setelah pembayaran masuk.'
              : 'Tagihan masih disiapkan oleh SekaliPay. Tekan Cek Status Bayar beberapa saat lagi.',
        ...(linkLines.length ? ['', '<b>Link Pembayaran:</b>', ...linkLines] : []),
      ].filter(Boolean).join('\n');
      const kbRows = [];
      for (const l of payLinks) kbRows.push([{ text: `🔗 ${l.label}`, url: l.url }]);
      kbRows.push([button('🔄 Cek Status Bayar', `pay:check:${inv.id}`)]);
      kbRows.push([button('❌ Batalkan Order', `order:cancel:${inv.id}`)]);
      const kb = { reply_markup: { inline_keyboard: kbRows } };
      if (created.qrLink || created.qrString) {
        try {
          const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id;
          const sent = await sendQrImage(chatId, created.qrLink || null, created.data, {
            caption: lines,
            parse_mode: 'HTML',
            reply_markup: kb.reply_markup,
          });
          if (sent?.message_id) updateOrder(inv.id, { chat_id: sent.chat?.id || ctx.chat?.id, message_id: sent.message_id });
          return;
        } catch {
          /* kirim teks invoice */
        }
      }
      const sent = await retryNet(() => ctx.reply(lines, { parse_mode: 'HTML', ...kb }));
      if (sent?.message_id) updateOrder(inv.id, { chat_id: sent.chat?.id || ctx.chat?.id, message_id: sent.message_id });
      return;
    }
    if (method === 'check') {
      const fresh = getOrder(order.id);
      if (!fresh || Number(fresh.user_id) !== Number(user.id)) return answerCb(ctx, 'Order tidak ditemukan.', true);
      await answerCb(ctx, 'Mengecek status pembayaran...');
      if (fresh.payment_method === 'qris' && ['waiting_payment', 'awaiting_payment'].includes(fresh.status) && fresh.invoice_ref) {
        try {
          await checkOrderPayment(fresh);
        } catch {
          /* status belum bisa dicek */
        }
      }
      const latest = getOrder(order.id);
      const cbMsg = ctx.callbackQuery?.message;
      if (cbMsg?.message_id) updateOrder(order.id, { chat_id: cbMsg.chat?.id || ctx.chat?.id, message_id: cbMsg.message_id });
      return respondText(ctx, {
        text: orderStatusText(latest || fresh),
        keyboard: orderUserKeyboard(latest || fresh),
      });
    }
    return answerCb(ctx);
  }

  if (ns === 'order') {
    const action = parts[1];
    const orderId = Number(parts[2]);
    if (action === 'paid') {
      await answerCb(ctx, 'Mengirim konfirmasi ke admin...');
      const result = await markOrderPaidByUser(orderId, user.id);
      if (!result.ok) return answerCb(ctx, result.reason, true);
      return respondText(ctx, {
        text: `${t(langOf(user), 'waitingConfirm')}\n<blockquote>Order #${result.order.id}\nTransfer: ${rupiah(result.order.unique_amount || result.order.sell_amount)}\nStatus: menunggu konfirmasi admin</blockquote>Pesanan diproses otomatis setelah admin mengonfirmasi. Anda juga bisa mengirim foto bukti transfer lewat tombol di bawah.`,
        keyboard: keyboard([[button('📎 Kirim Bukti Transfer', `order:proof:${result.order.id}`)], [button('🏠 Menu Utama', 'm:main')]]),
      });
    }
    if (action === 'proof') {
      const order = getOrder(orderId);
      if (!order || Number(order.user_id) !== Number(user.id)) return answerCb(ctx, 'Order tidak ditemukan.', true);
      if (!['draft', 'waiting_payment', 'awaiting_payment', 'waiting_confirmation', 'awaiting_confirmation'].includes(order.status)) {
        return answerCb(ctx, `Order berstatus ${order.status}; bukti tidak bisa dikirim.`, true);
      }
      await answerCb(ctx);
      session.awaitingProofOrderId = order.id;
      return respondText(ctx, {
        text: `📎 Kirim satu foto bukti transfer untuk order #${order.id}.\n<blockquote>Transfer tepat: <b>${rupiah(order.unique_amount || order.sell_amount)}</b>\nTotal tagihan: ${rupiah(order.sell_amount)}</blockquote>`,
        keyboard: keyboard([[button('❌ Batal', `order:cancelmsg:${order.id}`)], [button('🏠 Menu Utama', 'm:main')]]),
      });
    }
    if (action === 'cancelmsg') {
      await answerCb(ctx);
      session.awaitingProofOrderId = null;
      return respondText(ctx, { text: 'Pengiriman bukti dibatalkan. Order tetap aktif.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
    }
    if (action === 'cancel') {
      await answerCb(ctx);
      const result = await cancelOrderByUser(orderId, user.id);
      if (!result.ok) return answerCb(ctx, result.reason, true);
      return respondText(ctx, {
        text: `❌ <b>Order #${orderId} dibatalkan</b>\nModal hold dilepas. Anda bisa membuat order baru kapan saja.`,
        keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
      });
    }
    return answerCb(ctx);
  }

  if (ns === 'voucher') {
    if (parts[1] === 'use') {
      await answerCb(ctx);
      const order = getOrder(Number(parts[2]));
      if (!order || Number(order.user_id) !== Number(user.id)) return respondText(ctx, { text: 'Order tidak ditemukan.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
      session.awaiting = 'voucher';
      session.awaitingVoucherOrderId = order.id;
      return respondText(ctx, { text: '🎟️ Ketik kode voucher Anda.', keyboard: keyboard([[button('❌ Batal', `svc:${order.service_id}`)]]),
      });
    }
  }
  return answerCb(ctx);
}

export async function handleVoucherText(ctx, session, user, text) {
  const order = getOrder(session.awaitingVoucherOrderId);
  session.awaiting = null;
  session.awaitingVoucherOrderId = null;
  if (!order || Number(order.user_id) !== Number(user.id)) return ctx.reply('Order tidak ditemukan.');
  if (!['draft', 'waiting_payment', 'awaiting_payment'].includes(order.status)) return ctx.reply('Order sudah diproses.');
  const baseAmount = order.sell_amount + (order.discount_amount || 0);
  const check = validateVoucher(text, baseAmount);
  if (!check.ok) {
    session.flow = { type: 'buy', serviceId: order.service_id, steps: ['confirm'], i: 0, data: order.flowData || {}, orderId: order.id };
    return respondText(ctx, { text: `❌ Voucher gagal: ${escapeHtml(check.reason)}`, keyboard: confirmKeyboard(order, { balance: getBalance(user.id), voucherEnabled: true }) });
  }
  // Voucher + diskon tier member digabung, bukan saling menimpa.
  const afterVoucher = Math.max(1, baseAmount - check.discount);
  const tierDiscount = tierDiscountFor(user.id, afterVoucher);
  const totalDiscount = Math.min(baseAmount - 1, check.discount + tierDiscount);
  const updated = updateOrder(order.id, {
    sell_amount: Math.max(1, baseAmount - totalDiscount),
    discount_amount: totalDiscount,
    voucher_code: check.voucher.code,
    flow_data: { ...(order.flowData || {}), voucherCode: check.voucher.code },
  });
  session.flow = { type: 'buy', serviceId: updated.service_id, steps: ['confirm'], i: 0, data: updated.flowData || {}, orderId: updated.id };
  return respondText(ctx, {
    text: `✅ Voucher <b>${escapeHtml(check.voucher.code)}</b> dipakai. Diskon ${rupiah(check.discount)}.\n\n${orderSummaryText(updated)}`,
    keyboard: confirmKeyboard(updated, { balance: getBalance(user.id), voucherEnabled: true }),
  });
}

/** Foto bukti transfer untuk order manual (skp_topups.proof_file_id). */
export async function handleOrderPhoto(ctx, session) {
  if (!session.awaitingProofOrderId) return false;
  const orderId = session.awaitingProofOrderId;
  const fileId = ctx.message?.photo?.[ctx.message.photo.length - 1]?.file_id;
  if (!fileId) return false;
  const order = getOrder(orderId);
  const user = ctx.state.user;
  session.awaitingProofOrderId = null;
  if (!order) {
    await ctx.reply('Order tidak ditemukan.');
    return true;
  }
  const result = await attachOrderProof(order.id, user?.id, fileId);
  if (!result.ok) {
    await ctx.reply(result.reason || 'Bukti transfer gagal disimpan.');
    return true;
  }
  await ctx.reply(
    `✅ Bukti transfer order #${order.id} diterima.\nAdmin akan memeriksa bukti lalu memproses pesanan. Status order berubah otomatis.`,
  );
  return true;
}

export { CATEGORY_MAP };
