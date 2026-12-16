import { config } from '../config.js';
import { CATEGORY_MAP } from '../services/catalog.js';
import { getServiceRow, rowToVariant } from '../db/catalog.js';
import { getBalance } from '../db/balance.js';
import { updateOrder, getOrder } from '../db/orders.js';
import {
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
import { isPostpaid } from '../services/resellerApi.js';

export function stepsFor(variant) {
  if (isPostpaid(variant)) return ['tagihan_target', 'confirm'];
  if (variant.providerMeta?.openDenom) return ['target', 'provider_qty', 'confirm'];
  if (variant.orderProcess === 'smm') return ['smm_target', 'confirm'];
  const steps = [];
  if (['auto', 'manual'].includes(variant.orderProcess)) steps.push('quantity');
  if (variant.validation?.requiresZoneId) steps.push('zone');
  if (variant.orderProcess === 'manual') steps.push('note_optional');
  else if (['h2h', 'smm', 'vip'].includes(variant.orderProcess) || (variant.requiredFields || []).some((f) => f.key === 'note' && f.required)) {
    steps.push('note');
  }
  steps.push('confirm');
  return steps;
}

const TEXT_STEPS = new Set(['quantity', 'zone', 'note', 'note_optional', 'target', 'provider_qty', 'smm_target', 'tagihan_target']);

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
  if (step === 'zone') {
    const label = fieldLabel(variant, 'zone_id', 'Server ID / Zone ID');
    return ask(ctx, `${head}\nMasukkan <b>${escapeHtml(label)}</b> akun tujuan.`, cancelKb());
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
  if (step === 'tagihan_target') {
    return ask(ctx, `${head}\nMasukkan <b>nomor pelanggan / ID pelanggan</b> untuk cek tagihan.`, cancelKb());
  }
  return promptConfirm(ctx, session, ctx.state.user);
}

export async function promptConfirm(ctx, session, user) {
  const flow = session.flow;
  if (!flow) return null;
  const row = getServiceRow(flow.serviceId);
  const variant = row ? rowToVariant(row) : null;
  if (!variant) {
    session.flow = null;
    return respondText(ctx, { text: 'Produk tidak ditemukan. Silakan buka katalog lagi.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  if (!flow.orderId) {
    const order = createOrderForFlow({
      user,
      service: variant,
      flowData: flow.data,
      chatId: ctx.chat?.id,
      messageId: ctx.callbackQuery?.message?.message_id || null,
    });
    flow.orderId = order.id;
  }
  const order = getOrder(flow.orderId);
  if (!order) {
    session.flow = null;
    return respondText(ctx, { text: 'Order tidak ditemukan.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const balance = getBalance(user.id);
  const text = [
    orderSummaryText(order),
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
    if (old && old.status === 'draft') updateOrder(old.id, { status: 'cancelled', error: 'Ditinggalkan user' });
  }
  session.flow = { type: 'buy', serviceId: Number(serviceId), steps: stepsFor(variant), i: 0, data: { quantity: 1 }, orderId: null };
  return promptStep(ctx, session);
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
  if (step === 'tagihan_target') {
    if (!/^[0-9A-Za-z-]{3,40}$/.test(value)) return ctx.reply('Nomor pelanggan tidak valid.');
    flow.data.target = value;
    flow.data.note = value;
    return advance(ctx, session, user);
  }
  return ctx.reply('Ketik /cancel untuk membatalkan, lalu mulai lagi dari menu.');
}

export function manualPaymentText(order) {
  return [
    `💸 <b>Transfer Manual — Order #${order.id}</b>`,
    `<blockquote>Transfer tepat: <b>${rupiah(order.unique_amount)}</b>\nTotal tagihan: ${rupiah(order.sell_amount)}\n${escapeHtml(config.manualPaymentInfo)}</blockquote>`,
    'Setelah transfer, tekan <b>Saya Sudah Bayar</b>. Admin akan memeriksa lalu memproses pesanan.',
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
        if (old && ['draft', 'awaiting_payment'].includes(old.status)) await cancelOrderByUser(old.id, user.id);
      }
      session.flow = null;
      return respondText(ctx, { text: t(langOf(user), 'cancelled'), keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
    }
    if (action === 'skip' && session.flow) {
      await answerCb(ctx);
      session.flow.data.note = '';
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
        await respondText(ctx, {
          text: `${t(langOf(user), 'insufficient')}\n${t(langOf(user), 'topupHint')}`,
          keyboard: keyboard([[button('💰 Isi Saldo', 'bal:menu')], [button('◀️ Kembali', `svc:${order.service_id}`)]]),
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
      await answerCb(ctx);
      session.flow = null;
      const updated = startManualPayment(order.id, { chatId: ctx.chat?.id, messageId: ctx.callbackQuery?.message?.message_id });
      return respondText(ctx, { text: manualPaymentText(updated), keyboard: manualPaymentKeyboard(updated.id) });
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
        text: `${t(langOf(user), 'waitingConfirm')}\n<blockquote>Order #${result.order.id}\nTotal: ${rupiah(result.order.sell_amount)}</blockquote>Pesanan diproses otomatis setelah admin mengonfirmasi.`,
        keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
      });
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
  const baseAmount = order.sell_amount + (order.discount_amount || 0);
  const check = validateVoucher(text, baseAmount);
  if (!check.ok) {
    session.flow = { type: 'buy', serviceId: order.service_id, steps: ['confirm'], i: 0, data: order.flowData || {}, orderId: order.id };
    return respondText(ctx, { text: `❌ Voucher gagal: ${escapeHtml(check.reason)}`, keyboard: confirmKeyboard(order, { balance: getBalance(user.id), voucherEnabled: true }) });
  }
  const updated = updateOrder(order.id, {
    sell_amount: Math.max(1, baseAmount - check.discount),
    discount_amount: check.discount,
    voucher_code: check.voucher.code,
  });
  session.flow = { type: 'buy', serviceId: updated.service_id, steps: ['confirm'], i: 0, data: updated.flowData || {}, orderId: updated.id };
  return respondText(ctx, {
    text: `✅ Voucher <b>${escapeHtml(check.voucher.code)}</b> dipakai. Diskon ${rupiah(check.discount)}.\n\n${orderSummaryText(updated)}`,
    keyboard: confirmKeyboard(updated, { balance: getBalance(user.id), voucherEnabled: true }),
  });
}

export { CATEGORY_MAP };
