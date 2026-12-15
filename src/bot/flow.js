import { Markup } from 'telegraf';
import { api } from '../api/client.js';
import { friendlyError } from '../api/errors.js';
import { config } from '../config.js';
import { merchant } from '../api/merchant.js';
import { isMerchantEnabled } from '../config.js';
import { findVariant } from '../services/catalog.js';
import {
  checkout,
  fieldLabel,
  isPostpaid,
  newOrderRef,
  orderAmount,
  orderSummary,
  receiptText,
  requiresNote,
} from '../services/orders.js';
import { saveOrder, updateOrder } from '../services/store.js';
import { resolveQrImage } from '../services/qris.js';
import { notifyAdmin } from '../services/notify.js';
import { clearFlow } from '../services/session.js';
import { escapeHtml, rupiah, truncate } from '../utils/format.js';
import { confirmKeyboard, keyboard, sendOptions } from './views.js';

function stepsFor(variant) {
  let steps;
  if (isPostpaid(variant)) steps = ['tagihan_target', 'confirm'];
  else if (variant.providerMeta.openDenom) steps = ['target', 'provider_qty', 'confirm'];
  else if (variant.orderProcess === 'smm') steps = ['smm_target', 'confirm'];
  else {
    steps = [];
    if (variant.orderProcess === 'auto' || variant.orderProcess === 'manual') steps.push('quantity');
    if (variant.validation.requiresZoneId) steps.push('zone');
    if (variant.orderProcess === 'manual') steps.push('note_optional');
    else if (requiresNote(variant)) steps.push('note');
    steps.push('confirm');
  }

  // Jika payment gateway merchant aktif, kumpulkan data pembeli sebelum konfirmasi.
  if (isMerchantEnabled()) {
    const buyerSteps = ['buyer_name', 'buyer_email', 'buyer_phone'];
    const idx = steps.lastIndexOf('confirm');
    if (idx >= 0) steps.splice(idx, 0, ...buyerSteps);
    else steps.push(...buyerSteps, 'confirm');
  }

  return steps;
}

const TEXT_STEPS = new Set([
  'quantity',
  'zone',
  'note',
  'note_optional',
  'target',
  'provider_qty',
  'smm_target',
  'tagihan_target',
  'buyer_name',
  'buyer_email',
  'buyer_phone',
]);

function ask(ctx, text, kb) {
  return ctx.reply(text, sendOptions(kb));
}

async function promptStep(ctx, session) {
  const flow = session.flow;
  const variant = findVariant(flow.variantId);
  if (!variant || !flow) {
    clearFlow(session);
    return ctx.reply('Produk tidak ditemukan. Silakan buka katalog lagi.');
  }

  const step = flow.steps[flow.i];
  const head = `<b>${escapeHtml(variant.productName || variant.name)}</b>\n${escapeHtml(variant.name)}\n`;

  if (step === 'quantity') {
    return ask(
      ctx,
      `${head}\nMasukkan jumlah pembelian (angka).`,
      keyboard([[Markup.button.callback('1️⃣ Beli 1', 'flow:qty:1')], [Markup.button.callback('❌ Batal', 'flow:cancel')]]),
    );
  }

  if (step === 'zone') {
    const label = fieldLabel(variant, 'zone_id', 'Server ID / Zone ID');
    return ask(ctx, `${head}\nMasukkan <b>${escapeHtml(label)}</b> akun tujuan.`);
  }

  if (step === 'note') {
    const label = fieldLabel(variant, 'note', 'Nomor Tujuan / User ID');
    return ask(ctx, `${head}\nMasukkan <b>${escapeHtml(label)}</b>.\nMaksimal 50 karakter.`);
  }

  if (step === 'note_optional') {
    return ask(
      ctx,
      `${head}\nMasukkan catatan untuk admin (opsional).\nContoh: email akun tujuan.`,
      keyboard([[Markup.button.callback('⏭️ Lewati', 'flow:skip')], [Markup.button.callback('❌ Batal', 'flow:cancel')]]),
    );
  }

  if (step === 'target') {
    let prompt = 'Masukkan <b>nomor tujuan</b> (nomor HP / ID pelanggan).';
    if (variant.categoryKey === 'digital' && variant.digitalKind === 'data') {
      prompt = 'Masukkan <b>nomor HP tujuan</b> untuk paket data.';
    } else if (variant.categoryKey === 'digital' && variant.digitalKind === 'pulsa') {
      prompt = 'Masukkan <b>nomor HP tujuan</b> untuk isi pulsa.';
    }
    return ask(ctx, `${head}\n${prompt}`);
  }

  if (step === 'provider_qty') {
    const meta = variant.providerMeta;
    const label = meta.qtyLabel || 'Nominal';
    const range = [
      meta.minQty ? `min ${rupiah(meta.minQty)}` : null,
      meta.maxQty ? `maks ${rupiah(meta.maxQty)}` : null,
      meta.stepQty && Number(meta.stepQty) > 1 ? `kelipatan ${meta.stepQty}` : null,
    ]
      .filter(Boolean)
      .join(' · ');
    return ask(ctx, `${head}\nMasukkan <b>${escapeHtml(label)}</b>.\n${escapeHtml(range)}`);
  }

  if (step === 'smm_target') {
    return ask(ctx, `${head}\nMasukkan <b>link postingan</b> atau <b>username</b> target.`);
  }

  if (step === 'tagihan_target') {
    return ask(
      ctx,
      `${head}\nMasukkan <b>nomor pelanggan / ID pelanggan</b> untuk cek tagihan.`,
      keyboard([[Markup.button.callback('❌ Batal', 'flow:cancel')]]),
    );
  }

  if (step === 'buyer_name') {
    return ask(ctx, `${head}\nMasukkan <b>nama pembeli</b>.`);
  }

  if (step === 'buyer_email') {
    return ask(ctx, `${head}\nMasukkan <b>email pembeli</b> untuk notifikasi pembayaran.`);
  }

  if (step === 'buyer_phone') {
    return ask(ctx, `${head}\nMasukkan <b>nomor HP pembeli</b>.`);
  }

  return promptConfirm(ctx, session);
}

async function promptConfirm(ctx, session) {
  const flow = session.flow;
  const variant = findVariant(flow.variantId);
  if (!variant) {
    clearFlow(session);
    return ctx.reply('Produk tidak ditemukan. Silakan buka katalog lagi.');
  }
  const text = orderSummary(variant, flow.data);
  return ask(ctx, text, confirmKeyboard());
}

export async function startOrder(ctx, session, variant) {
  const cek = session.cek;
  const seed = { quantity: 1 };

  if (isMerchantEnabled()) {
    const name = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ').trim();
    if (name) seed.buyer_name = name;
  }

  if (cek?.itemId === variant.id && cek.data?.customer_id) {
    seed.note = cek.data.customer_id;
    if (cek.data.zone_id) seed.zone_id = cek.data.zone_id;
  }

  const steps = stepsFor(variant).filter((step) => {
    if (step === 'note' && seed.note) return false;
    if (step === 'zone' && seed.zone_id) return false;
    if (step === 'buyer_name' && seed.buyer_name) return false;
    return true;
  });

  session.flow = { variantId: variant.id, steps, i: 0, data: seed };
  if (steps[0] === 'confirm') return promptConfirm(ctx, session);
  return promptStep(ctx, session);
}

async function advance(ctx, session) {
  session.flow.i += 1;
  if (session.flow.i >= session.flow.steps.length) {
    session.flow.steps.push('confirm');
  }
  if (session.flow.steps[session.flow.i] === 'confirm') return promptConfirm(ctx, session);
  return promptStep(ctx, session);
}

export async function handleFlowText(ctx, session, text) {
  const flow = session.flow;
  const variant = findVariant(flow.variantId);
  if (!variant) {
    clearFlow(session);
    return ctx.reply('Produk tidak ditemukan. Silakan buka katalog lagi.');
  }

  const step = flow.steps[flow.i];
  if (!TEXT_STEPS.has(step)) {
    return ctx.reply('Tekan tombol yang tersedia, atau ketik /start untuk membuka katalog.');
  }

  const value = String(text).trim();

  if (step === 'quantity') {
    const qty = Number(value.replace(/[^\d]/g, ''));
    if (!qty || qty < 1 || qty > 100000) {
      return ctx.reply('Jumlah tidak valid. Masukkan angka 1 – 100.000.');
    }
    if (variant.orderProcess === 'manual' && qty > 100) {
      return ctx.reply('Maksimal 100 item per pesanan untuk produk manual.');
    }
    flow.data.quantity = qty;
    return advance(ctx, session);
  }

  if (step === 'provider_qty') {
    const nominal = Number(value.replace(/[^\d]/g, ''));
    const meta = variant.providerMeta;
    if (!nominal) return ctx.reply('Nominal tidak valid. Masukkan angka.');
    if (meta.minQty && nominal < meta.minQty) return ctx.reply(`Nominal minimum ${rupiah(meta.minQty)}.`);
    if (meta.maxQty && nominal > meta.maxQty) return ctx.reply(`Nominal maksimum ${rupiah(meta.maxQty)}.`);
    if (meta.stepQty && Number(meta.stepQty) > 1 && nominal % Number(meta.stepQty) !== 0) {
      return ctx.reply(`Nominal harus kelipatan ${meta.stepQty}.`);
    }
    flow.data.provider_qty = nominal;
    return advance(ctx, session);
  }

  if (step === 'zone') {
    if (!/^[0-9A-Za-z_-]{1,30}$/.test(value)) return ctx.reply('Server ID tidak valid.');
    flow.data.zone_id = value;
    return advance(ctx, session);
  }

  if (step === 'note') {
    if (value.length > 50) return ctx.reply('Data tujuan maksimal 50 karakter.');
    flow.data.note = value;
    return advance(ctx, session);
  }

  if (step === 'note_optional') {
    if (value.length > 50) return ctx.reply('Catatan maksimal 50 karakter.');
    flow.data.note = value;
    return advance(ctx, session);
  }

  if (step === 'target') {
    if (value.length > 50) return ctx.reply('Nomor tujuan maksimal 50 karakter.');
    flow.data.target = value;
    return advance(ctx, session);
  }

  if (step === 'smm_target') {
    if (value.length > 300) return ctx.reply('Target terlalu panjang.');
    flow.data.target = value;
    return advance(ctx, session);
  }

  if (step === 'tagihan_target') {
    if (!/^[0-9A-Za-z._-]{3,40}$/.test(value)) return ctx.reply('Nomor pelanggan tidak valid.');
    flow.data.target = value;
    return doInquiry(ctx, session, variant);
  }

  if (step === 'buyer_name') {
    if (value.length < 1 || value.length > 100) return ctx.reply('Nama pembeli tidak valid.');
    flow.data.buyer_name = value;
    return advance(ctx, session);
  }

  if (step === 'buyer_email') {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return ctx.reply('Email tidak valid.');
    flow.data.buyer_email = value;
    return advance(ctx, session);
  }

  if (step === 'buyer_phone') {
    const phone = value.replace(/[^\d+]/g, '');
    if (phone.length < 8 || phone.length > 20) return ctx.reply('Nomor HP tidak valid.');
    flow.data.buyer_phone = phone;
    return advance(ctx, session);
  }

  return null;
}

async function doInquiry(ctx, session, variant) {
  const flow = session.flow;
  await ctx.reply('⏳ Mengecek tagihan...');
  try {
    const res = await api.inquiry({ item_id: variant.id, target: flow.data.target });
    const inquiry = res?.data || {};
    flow.data.inquiry = inquiry;
    flow.data.inquiry_token = inquiry.inquiry_token;
    flow.steps = ['confirm'];
    flow.i = 0;
    return promptConfirm(ctx, session);
  } catch (err) {
    const friendly = friendlyError(err);
    notifyAdmin(`⚠️ <b>Inquiry gagal</b>\nItem: ${variant.id}\nKode: ${escapeHtml(friendly.code)}\n${escapeHtml(err.message || '')}`);
    return ctx.reply(`❌ ${friendly.text}`, sendOptions(keyboard([[Markup.button.callback('❌ Batal', 'flow:cancel')]])));
  }
}

export async function handleFlowButton(ctx, session, action) {
  const flow = session.flow;
  if (!flow) {
    return ctx.answerCbQuery('Sesi pesanan sudah berakhir. Buka katalog lagi.');
  }

  if (action === 'cancel') {
    clearFlow(session);
    await ctx.answerCbQuery('Pesanan dibatalkan');
    return ctx.reply('Pesanan dibatalkan.', sendOptions(keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]])));
  }

  if (action === 'skip') {
    await ctx.answerCbQuery();
    return advance(ctx, session);
  }

  if (action.startsWith('qty:')) {
    flow.data.quantity = Number(action.split(':')[1]) || 1;
    await ctx.answerCbQuery(`Jumlah: ${flow.data.quantity}`);
    return advance(ctx, session);
  }

  if (action === 'confirm') {
    await ctx.answerCbQuery('Memproses pesanan...');
    return confirmOrder(ctx, session);
  }

  return ctx.answerCbQuery();
}

async function handleMerchantCheckout(ctx, session, variant, flow) {
  if (session.busy) return ctx.reply('Pesanan sedang diproses. Tunggu sebentar.');
  session.busy = true;
  try {
    const buyerName =
      flow.data.buyer_name ||
      [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(' ').trim() ||
      'Pembeli';
    const buyerEmail = flow.data.buyer_email;
    const buyerPhone = flow.data.buyer_phone;
    if (!buyerEmail || !buyerPhone) {
      return ctx.reply('Data pembeli belum lengkap. Ulangi pesanan.');
    }

    // Open denom: nominal tagihan mengikuti harga provider untuk nominal yang diminta.
    const amount = isPostpaid(variant)
      ? Number(flow.data.inquiry?.total || (await orderAmount(variant, flow.data)))
      : await orderAmount(variant, flow.data);

    flow.refId ||= newOrderRef('TG', ctx.chat.id);
    const refId = flow.refId;

    // Pilih metode pembayaran yang aktif, prioritaskan QRIS.
    let paymentCode = 'QRIS';
    try {
      const methodsRes = await merchant.paymentMethods();
      const list = Array.isArray(methodsRes?.data)
        ? methodsRes.data
        : Array.isArray(methodsRes?.data?.methods)
          ? methodsRes.data.methods
          : [];
      const qris = list.find((m) => /qris/i.test(String(m.payment_code || m.code || '')));
      const chosen = qris || list[0];
      paymentCode = chosen?.payment_code || chosen?.code || paymentCode;
    } catch {
      /* pakai default */
    }

    const paymentRes = await merchant.createPayment({
      merchant_ref_id: refId,
      amount,
      payment_code: paymentCode,
      customer_name: buyerName,
      customer_email: buyerEmail,
      customer_phone: buyerPhone,
      callback_url: config.publicUrl ? `${config.publicUrl}/sekalipay/merchant/webhook` : undefined,
      return_url: config.publicUrl || undefined,
      metadata: { variant_id: variant.id, chat_id: ctx.chat.id },
    });

    const data = paymentRes?.data || {};
    const total = Number(data.total || data.amount || amount);

    saveOrder(refId, {
      chatId: ctx.chat.id,
      variantId: variant.id,
      flowData: { ...flow.data },
      status: 'pending_payment',
      invoice: data.invoice,
      amount: total,
      baseAmount: amount,
      providerQty: variant.providerMeta.openDenom ? Number(flow.data.provider_qty) : null,
      paymentCode,
      paymentLink: data.payment_link || data.payment_url,
      qrLink: data.qr_link,
      expiredAt: data.expired_at || null,
    });

    clearFlow(session);

    const lines = [
      '💳 <b>Tagihan Pembayaran</b>',
      '',
      `Invoice: <code>${escapeHtml(data.invoice || '-')}</code>`,
      `Ref: <code>${escapeHtml(refId)}</code>`,
      `Metode: ${escapeHtml(paymentCode)}`,
      `Total: <b>${rupiah(total)}</b>`,
      '',
      'Silakan bayar melalui tautan berikut. Setelah pembayaran berhasil, pesanan akan diproses otomatis.',
      'Bila status belum berubah beberapa menit setelah bayar, tekan <b>Cek Status Bayar</b>.',
    ];

    const rows = [];
    const payUrl = data.payment_link || data.payment_url;
    if (payUrl) rows.push([Markup.button.url('💳 Bayar Sekarang', payUrl)]);
    if (data.qr_link) rows.push([Markup.button.url('📷 Lihat QR', data.qr_link)]);
    rows.push([Markup.button.callback('🔄 Cek Status Bayar', `pay:check:${refId}`)]);
    rows.push([Markup.button.callback('🏠 Menu Utama', 'menu:utama')]);

    const text = truncate(lines.join('\n'), 3900);
    const kb = keyboard(rows);
    let sent = null;
    const qrImage = await resolveQrImage(data);
    if (qrImage && text.length <= 1024) {
      try {
        sent = await ctx.replyWithPhoto(qrImage, { caption: text, ...sendOptions(kb) });
      } catch {
        sent = null;
      }
    }
    if (!sent) sent = await ctx.reply(text, sendOptions(kb));
    if (sent?.message_id) updateOrder(refId, { messageId: sent.message_id });

    notifyAdmin(
      `🧾 <b>Tagihan dibuat</b>\nRef: <code>${escapeHtml(refId)}</code>\nTotal: ${rupiah(total)}\nMetode: ${escapeHtml(paymentCode)}`,
    );

    return null;
  } catch (err) {
    const friendly = friendlyError(err);
    notifyAdmin(
      `⚠️ <b>Buat tagihan gagal</b>\nKode: ${escapeHtml(friendly.code)}\n${escapeHtml(err?.message || '')}`,
    );
    const retryRows = [[Markup.button.callback('🔁 Coba Lagi', 'flow:confirm')]];
    if (err?.code === 'BALANCE_IS_INSUFFICIENT') {
      retryRows.push([Markup.button.callback('💰 Isi Saldo', 'saldo:channels')]);
    }
    retryRows.push([Markup.button.callback('❌ Batal', 'flow:cancel')]);
    return ctx.reply(`❌ ${friendly.text}`, sendOptions(keyboard(retryRows)));
  } finally {
    session.busy = false;
  }
}

export async function confirmOrder(ctx, session) {
  const flow = session.flow;
  if (!flow) return null;
  if (session.busy) {
    return ctx.reply('Pesanan sedang diproses. Tunggu sebentar.');
  }

  const variant = findVariant(flow.variantId);
  if (!variant) {
    clearFlow(session);
    return ctx.reply('Produk tidak ditemukan. Silakan buka katalog lagi.');
  }

  // Payment gateway merchant: buat tagihan, fulfillment dilakukan setelah webhook paid.
  if (isMerchantEnabled()) {
    return handleMerchantCheckout(ctx, session, variant, flow);
  }

  session.busy = true;
  try {
    // ref_id yang sama dipakai ulang saat pembeli menekan Coba Lagi (idempoten).
    flow.refId ||= newOrderRef('TG', ctx.chat.id);
    const { res, refId } = await checkout(variant, flow.data, { chatId: ctx.chat.id, refId: flow.refId });
    const trx = res?.data || {};
    const status = trx.status || 'pending';

    const lines = [
      '✅ <b>Pesanan dibuat</b>',
      '',
      `Invoice: <code>${escapeHtml(trx.invoice || '-')}</code>`,
      `Ref: <code>${escapeHtml(trx.ref_id || refId)}</code>`,
      `Status: <b>${escapeHtml(status)}</b>`,
      `Total: <b>${rupiah(trx.amount)}</b>`,
    ];

    const sent = await ctx.reply(
      truncate(lines.join('\n'), 3900),
      sendOptions(
        keyboard([[Markup.button.callback('📄 Detail Pesanan', `trx:detail:${trx.ref_id || refId}`)]]),
      ),
    );

    saveOrder(trx.ref_id || refId, {
      chatId: ctx.chat.id,
      messageId: sent?.message_id,
      status,
      invoice: trx.invoice,
      variantId: variant.id,
    });

    clearFlow(session);

    notifyAdmin(
      `🛒 <b>Pesanan baru</b>\nRef: <code>${escapeHtml(trx.ref_id || refId)}</code>\nProduk: ${escapeHtml(variant.productName)} — ${escapeHtml(variant.name)}\nTotal: ${rupiah(trx.amount)}\nStatus: ${escapeHtml(status)}`,
    );

    // Ambil lisensi/SN agar pembeli langsung melihat hasilnya.
    try {
      const detail = await api.trxDetail(trx.ref_id || refId);
      const text = receiptText(detail, trx.ref_id || refId);
      await ctx.telegram.editMessageText(ctx.chat.id, sent.message_id, undefined, text, {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: keyboard([[Markup.button.callback('📄 Detail Pesanan', `trx:detail:${trx.ref_id || refId}`)]]).reply_markup,
      });
    } catch {
      /* detail bisa dibuka lewat tombol */
    }

    return null;
  } catch (err) {
    // ref_id bentrok: transaksi lama sudah ada. Tampilkan hasilnya, jangan buat baru.
    if (err.code === 'REF_ID_ALREADY_EXIST' && flow.refId) {
      try {
        const detail = await api.trxDetail(flow.refId);
        const refId = flow.refId;
        saveOrder(refId, {
          chatId: ctx.chat.id,
          status: detail?.data?.status,
          invoice: detail?.data?.invoice,
          variantId: variant.id,
        });
        clearFlow(session);
        return ctx.reply(
          receiptText(detail, refId),
          sendOptions(keyboard([[Markup.button.callback('📄 Detail Pesanan', `trx:detail:${refId}`)]])),
        );
      } catch {
        /* lanjut ke pesan error */
      }
    }

    const friendly = friendlyError(err);
    notifyAdmin(
      `⚠️ <b>Order gagal</b>\nItem: ${variant.id}\nKode: ${escapeHtml(friendly.code)}\nPesan: ${escapeHtml(err.message || '')}`,
    );
    const retryRows = [[Markup.button.callback('🔁 Coba Lagi', 'flow:confirm')]];
    if (err?.code === 'BALANCE_IS_INSUFFICIENT') {
      retryRows.push([Markup.button.callback('💰 Isi Saldo', 'saldo:channels')]);
    }
    retryRows.push([Markup.button.callback('❌ Batal', 'flow:cancel')]);
    return ctx.reply(`❌ ${friendly.text}`, sendOptions(keyboard(retryRows)));
  } finally {
    session.busy = false;
  }
}

/* ------------------------------------------------------------------ */
/* Cek akun                                                            */
/* ------------------------------------------------------------------ */

export async function startCek(ctx, session, variant) {
  session.cek = { itemId: variant.id, step: 'customer_id', data: {} };
  const label = fieldLabel(variant, 'customer_id', 'User ID / Nomor Tujuan');
  return ctx.reply(
    `🛡️ <b>Cek Akun</b>\n${escapeHtml(variant.productName)} — ${escapeHtml(variant.name)}\n\nMasukkan <b>${escapeHtml(label)}</b>.`,
    sendOptions(keyboard([[Markup.button.callback('❌ Batal', 'nav:back')]])),
  );
}

export async function handleCekText(ctx, session, text) {
  const cek = session.cek;
  const variant = findVariant(cek.itemId);
  if (!variant) {
    session.cek = null;
    return ctx.reply('Produk tidak ditemukan.');
  }

  const value = String(text).trim();
  if (!value || value.length > 50) return ctx.reply('Data tidak valid. Maksimal 50 karakter.');

  if (cek.step === 'customer_id') {
    cek.data.customer_id = value;
    if (variant.validation.requiresZoneId) {
      cek.step = 'zone_id';
      const label = fieldLabel(variant, 'zone_id', 'Server ID / Zone ID');
      return ctx.reply(`Masukkan <b>${escapeHtml(label)}</b>.`, sendOptions(keyboard([[Markup.button.callback('❌ Batal', 'nav:back')]])));
    }
    return runValidate(ctx, session, variant);
  }

  if (cek.step === 'zone_id') {
    cek.data.zone_id = value;
    return runValidate(ctx, session, variant);
  }

  return null;
}

async function runValidate(ctx, session, variant) {
  const cek = session.cek;
  await ctx.reply('⏳ Mengecek akun...');
  try {
    const res = await api.validate({
      item_id: variant.id,
      customer_id: cek.data.customer_id,
      ...(cek.data.zone_id ? { zone_id: cek.data.zone_id } : {}),
    });
    const data = res?.data || {};
    cek.data.display_name = data.display_name || data.account_name || cek.data.customer_id;
    cek.step = 'done';

    const lines = [
      '✅ <b>Akun ditemukan</b>',
      '',
      `Nama: <b>${escapeHtml(cek.data.display_name)}</b>`,
    ];
    if (data.region) lines.push(`Region: ${escapeHtml(data.region)}`);
    if (data.cached) lines.push('Sumber: cache');
    lines.push('', 'Lanjutkan pembelian dengan akun ini?');

    return ctx.reply(
      lines.join('\n'),
      sendOptions(
        keyboard([
          [Markup.button.callback('✅ Beli Sekarang', `order:${variant.id}`)],
          [Markup.button.callback('⬅️ Kembali', `prod:${variant.id}`)],
        ]),
      ),
    );
  } catch (err) {
    const friendly = friendlyError(err);
    notifyAdmin(`⚠️ <b>Validasi gagal</b>\nItem: ${variant.id}\nKode: ${escapeHtml(friendly.code)}`);
    session.cek = null;
    return ctx.reply(`❌ ${friendly.text}`, sendOptions(keyboard([[Markup.button.callback('⬅️ Kembali', `prod:${variant.id}`)]])));
  }
}
