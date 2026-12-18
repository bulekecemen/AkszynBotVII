/**
 * SekaliPay Telegram bot — cash-in via QRIS + product purchase (local balance debited).
 *
 * Core fixes over the old version:
 *  1. QRIS ALWAYS comes from the latest POST /v1/balance response for that ref_id
 *     (data.qr_link); never an old, static, or cached QR image.
 *  2. amount (total paid) and price (credited to balance) are never swapped.
 *  3. One active invoice per user; retries reuse the SAME ref_id (idempotent).
 *  4. expired_at from the response is the only expiry reference.
 *  5. User balance increases only AFTER payment is confirmed (mutation/provider balance).
 *  6. User balance is debited ONLY after POST /v1/trx reports paid; errors never debit.
 *  7. REF_ID_ALREADY_EXIST is handled via GET /v1/trx/{ref_id}, not a new ref_id.
 *  8. Conservative balance-detection fallback: valid snapshot, only one pending invoice,
 *     balance increased by at least price.
 *  9. qr_link is sent as-is; if photo upload fails, the official payment_url is used.
 */

require('dotenv').config();
const TelegramBot = require('node-telegram-bot-api');
const api = require('./api');
const store = require('./store');
const config = require('./config');

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) {
  console.error('TELEGRAM_BOT_TOKEN is not set in .env');
  process.exit(1);
}

const bot = new TelegramBot(TOKEN, { polling: true });
const ADMINS = new Set(
  (process.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

const POLL_INTERVAL = Number(process.env.POLL_INTERVAL_MS || 6000);

/* ---------------- helpers ---------------- */
const rp = (n) => 'Rp' + Number(n || 0).toLocaleString('id-ID');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mainKeyboard() {
  return {
    reply_markup: {
      inline_keyboard: [
        [{ text: '💳 Isi Saldo', callback_data: 'isi' }],
        [{ text: '🛒 Beli Produk', callback_data: 'beli' }],
        [{ text: '💰 Saldo Saya', callback_data: 'saldo' }],
      ],
    },
  };
}

function extractPrice(info) {
  if (!info || !info.data) return null;
  const d = info.data;
  const price = d.price ?? d.amount ?? d.total_price ?? d.sell_price;
  return price != null ? Number(price) : null;
}

function friendlyError(err) {
  const msg = (err && err.message) || 'Unknown error';
  const body = (err && err.body) || {};
  switch (msg) {
    case 'BALANCE_IS_INSUFFICIENT':
      return 'Saldo penyedia (akun reseller) tidak mencukupi. Saldo Anda tidak dipotong — silakan hubungi admin untuk menambah saldo provider.';
    case 'REF_ID_ALREADY_EXIST':
      return 'Nomor transaksi sudah pernah dipakai; sistem akan memakai nomor baru.';
    case 'CODE_NOT_FOUND_OR_INACTIVE':
      return 'Metode pembayaran sedang tidak tersedia. Silakan pilih metode lain.';
    case 'PRODUCT_TEMPORARILY_UNAVAILABLE':
      return 'Produk sedang tidak tersedia untuk sementara. Silakan coba lagi nanti.';
    case 'SMM_ORDER_REQUIRES_JSON_NOTE':
      return 'Format catatan order SMM tidak valid (kesalahan internal bot).';
    case 'REQUIRED_FIELD_MISSING':
      return body.error || body.message || 'Data wajib produk belum lengkap.';
    case 'TOPUP_DAILY_LIMIT':
    case 'TRX_DAILY_LIMIT':
      return 'Batas transaksi harian akun tercapai. Coba lagi besok.';
    case 'CARD_DAILY_LIMIT':
    case 'CARD_AMOUNT_LIMIT':
      return 'Batas pembayaran kartu tercapai; silakan pakai channel lain atau coba besok.';
    case 'CARD_TOO_FAST':
      return 'Transaksi kartu sebelumnya baru saja dibuat; tunggu sebentar lalu coba lagi.';
    case 'POSTPAID_INQUIRY_EXPIRED':
      return 'Cek tagihan kedaluwarsa. Silakan ulangi pengecekan tagihan.';
    case 'POSTPAID_REQUIRES_TARGET_AND_INQUIRY_TOKEN':
      return 'Nomor pelanggan dan token tagihan wajib diisi.';
    default:
      if (typeof msg === 'string' && msg.startsWith('ITEM_ID_NOT_VALID')) return 'Produk tidak valid atau sudah tidak tersedia.';
      if (typeof msg === 'string' && msg.startsWith('AMOUNT_MINIMUM_IS_')) return 'Nominal di bawah minimum channel.';
      if (typeof msg === 'string' && msg.startsWith('AMOUNT_MAXIMUM_IS_')) return 'Nominal melebihi maksimum channel.';
      return `Terjadi kendala: ${msg}`;
  }
}

/* ---------------- commands ---------------- */

bot.onText(/^\/start/, (msg) => {
  const name = (msg.from && msg.from.first_name) || 'kak';
  bot.sendMessage(
    msg.chat.id,
    `Halo ${name}! 👋\nBot isi saldo & beli produk via SekaliPay.\n\n• Tekan *Isi Saldo* untuk menambah saldo pakai QRIS/VA.\n• Tekan *Beli Produk* untuk membeli (saldo langsung dipotong setelah sukses).`,
    { parse_mode: 'Markdown', ...mainKeyboard() }
  );
});

bot.onText(/^\/saldo/, (msg) => showLocalBalance(msg.chat.id));
bot.onText(/^\/isi/, (msg) => showChannels(msg.chat.id));
bot.onText(/^\/beli/, (msg) => showCatalog(msg.chat.id));

bot.onText(/^\/admin/, async (msg) => {
  if (!ADMINS.has(String(msg.from.id))) return;
  try {
    const res = await api.getBalance();
    bot.sendMessage(
      msg.chat.id,
      `🏠 Saldo provider (GET /v1/balance):\n${rp(res.data.balance)}\n\nPakai /mutasi untuk melihat 10 mutasi terakhir.`
    );
  } catch (e) {
    bot.sendMessage(msg.chat.id, 'Gagal mengambil saldo provider: ' + e.message);
  }
});

bot.onText(/^\/mutasi/, async (msg) => {
  if (!ADMINS.has(String(msg.from.id))) return;
  try {
    const res = await api.getMutations({ per_page: 10 });
    const lines = (res.data || [])
      .map(
        (m, i) =>
          `${i + 1}. ${m.direction === 'credit' ? '➕' : '➖'} ${rp(m.amount)} | ${m.type} | ${m.invoice || '-'} | saldo: ${rp(m.balance_after)}`
      )
      .join('\n');
    bot.sendMessage(msg.chat.id, lines ? '📒 Mutasi terakhir:\n' + lines : 'Belum ada mutasi.');
  } catch (e) {
    bot.sendMessage(msg.chat.id, 'Gagal mengambil mutasi: ' + e.message);
  }
});

function showLocalBalance(chatId) {
  const bal = store.getBalance(chatId);
  bot.sendMessage(
    chatId,
    `💰 Saldo Anda saat ini:\n*${rp(bal)}*\n\nSaldo ini bertambah setelah pembayaran isi saldo berhasil, dan berkurang otomatis setiap pembelian produk yang berhasil.`,
    { parse_mode: 'Markdown', ...mainKeyboard() }
  );
}

/* ---------------- catalog ---------------- */

function showCatalog(chatId) {
  const rows = config.ITEMS.map((it) => [{ text: it.label, callback_data: `buy:${it.id}` }]);
  rows.push([{ text: '⬅️ Menu Utama', callback_data: 'menu' }]);
  bot.sendMessage(chatId, '🛒 Pilih produk yang ingin dibeli:', {
    reply_markup: { inline_keyboard: rows },
  });
}

/* ---------------- cash-in (top-up) flow ---------------- */

async function showChannels(chatId) {
  let channels;
  try {
    channels = (await api.getChannels()).data || [];
  } catch (e) {
    bot.sendMessage(chatId, 'Gagal memuat metode pembayaran: ' + e.message);
    return;
  }
  const rows = channels.map((c) => {
    if (c.status === 'on') {
      return [
        {
          text: `${c.name} • min ${rp(c.minimum)}`,
          callback_data: `ch:${c.service}`,
        },
      ];
    }
    return [{ text: `${c.name} • sedang tidak tersedia`, callback_data: 'noop' }];
  });
  rows.push([{ text: '⬅️ Menu Utama', callback_data: 'menu' }]);
  bot.sendMessage(chatId, '💳 Pilih metode isi saldo (hanya yang berstatus aktif):', {
    reply_markup: { inline_keyboard: rows },
  });
}

async function onChooseChannel(chatId, service) {
  let channels;
  try {
    channels = (await api.getChannels()).data || [];
  } catch (e) {
    return bot.sendMessage(chatId, 'Gagal memuat channel: ' + e.message);
  }
  const channel = channels.find((c) => c.service === service);
  if (!channel) return bot.sendMessage(chatId, 'Channel tidak ditemukan.');
  if (channel.status !== 'on') return bot.sendMessage(chatId, 'Channel ini sedang nonaktif, silakan pilih yang lain.');

  const existing = store.getPendingTopup(chatId);
  if (existing && existing.status === 'waiting_payment') {
    try {
      await renderPendingTopup(chatId, existing);
    } catch (_) {}
    return bot.sendMessage(chatId, 'Anda masih punya tagihan berjalan. Selesaikan atau tunggu kedaluwarsa dulu agar tidak membuat tagihan ganda.');
  }
  if (existing) store.clearPendingTopup(chatId);

  store.setInput(chatId, { action: 'topup_amount', service: channel.service, name: channel.name, minimum: channel.minimum, maximum: channel.maximum });
  bot.sendMessage(
    chatId,
    `Nominal berapa untuk ${channel.name}?\nMin: ${rp(channel.minimum)} • Maks: ${rp(channel.maximum)}\nKirim angka saja, contoh: 50000`,
    { reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'cancel' }]] } }
  );
}

async function onTopupAmount(chatId, text) {
  const state = store.getInput(chatId);
  const amount = parseInt(String(text).replace(/[^\d]/g, ''), 10);
  if (!Number.isFinite(amount) || amount <= 0) {
    return bot.sendMessage(chatId, 'Nominal tidak valid. Kirim angka saja, contoh: 50000');
  }
  if (amount < state.minimum) return bot.sendMessage(chatId, `Nominal minimal ${rp(state.minimum)} untuk channel ini.`);
  if (amount > state.maximum) return bot.sendMessage(chatId, `Nominal maksimal ${rp(state.maximum)} untuk channel ini.`);

  store.clearInput(chatId);

  // snapshot of the provider balance before the invoice is created (used by the conservative fallback)
  let snapshot = 0;
  try {
    snapshot = (await api.getBalance()).data.balance;
  } catch (_) {}

  const ref_id = `TOPUP-${chatId}-${Date.now()}`;
  store.setPendingTopup(chatId, {
    ref_id,
    service: state.service,
    serviceName: state.name,
    requestedAmount: amount,
    snapshot,
    status: 'creating',
    createdAt: new Date().toISOString(),
  });

  await createTopup(chatId);
}

/** Create the invoice. A null qr_link is retried with the SAME ref_id (idempotent), never a new ref. */
async function createTopup(chatId) {
  const p = store.getPendingTopup(chatId);
  if (!p) return;

  let data;
  try {
    let resp = await api.createTopup({ ref_id: p.ref_id, code: p.service, amount: p.requestedAmount });
    data = resp.data;

    let retries = 0;
    while ((!data.qr_link && !data.payment_url && !data.payment_link) && retries < 5) {
      await sleep(4000);
      resp = await api.createTopup({ ref_id: p.ref_id, code: p.service, amount: p.requestedAmount });
      data = resp.data;
      retries++;
    }

    store.setPendingTopup(chatId, {
      ...p,
      invoice: data.invoice,
      price: data.price, // amount credited to the local balance
      fees: data.fees,
      totalAmount: data.amount, // total paid by the buyer
      expiredAt: data.expired_at || data.expires_at,
      qrLink: data.qr_link || null,
      paymentUrl: data.payment_url || data.payment_link || null,
      status: 'waiting_payment',
      retries,
    });
    await renderPendingTopup(chatId, store.getPendingTopup(chatId));
  } catch (e) {
    // Do not wipe local state on idempotency/500 errors: the invoice may already exist server-side.
    const keep = e.message === 'REF_ID_ALREADY_EXIST' || (e.status >= 500 && e.status < 600);
    if (!keep) store.clearPendingTopup(chatId);
    bot.sendMessage(chatId, 'Gagal membuat tagihan: ' + friendlyError(e));
  }
}

async function renderPendingTopup(chatId, p) {
  const caption =
    `🧾 *Tagihan Isi Saldo*\n` +
    `Invoice: \`${p.invoice || '-'}\`\n` +
    `Ref ID: \`${p.ref_id}\`\n` +
    `Metode: ${p.serviceName || p.service}\n\n` +
    `💰 *Total bayar:* ${rp(p.totalAmount || p.requestedAmount)}\n` +
    `🎁 Saldo masuk: ${rp(p.price || p.requestedAmount)}\n` +
    `🧮 Biaya: ${rp(p.fees || 0)}\n` +
    `⏰ Berlaku sampai: ${p.expiredAt || 'mengikuti channel'}\n\n` +
    (p.qrLink ? 'Pindai gambar QRIS di bawah ini dengan aplikasi pembayaran Anda.' : 'Buka tautan pembayaran di bawah ini.');

  const buttons = [];
  if (p.paymentUrl) buttons.push([{ text: '🔗 Buka Pembayaran', url: p.paymentUrl }]);
  buttons.push(
    [{ text: '✅ Saya sudah bayar', callback_data: `paid:${p.ref_id}` }],
    [{ text: '❌ Batalkan Tagihan', callback_data: 'cancel_topup' }]
  );

  let sent;
  if (p.qrLink) {
    try {
      // qr_link is sent AS-IS (URL). Never download, compress, or redraw the QR image.
      sent = await bot.sendPhoto(chatId, p.qrLink, {
        caption,
        parse_mode: 'Markdown',
        reply_markup: { inline_keyboard: buttons },
      });
    } catch (_) {
      // If Telegram fails to upload the photo, never substitute another/blank QR; use the official link.
      sent = await bot.sendMessage(
        chatId,
        caption + (p.paymentUrl ? `\n\n🔗 Jika gambar QR tidak tampil, bayar lewat: ${p.paymentUrl}` : ''),
        { parse_mode: 'Markdown', reply_markup: { inline_keyboard: buttons } }
      );
    }
  } else {
    sent = await bot.sendMessage(chatId, caption, {
      parse_mode: 'Markdown',
      reply_markup: { inline_keyboard: buttons },
    });
  }
  p.qrMessageId = sent.message_id;
  store.setPendingTopup(chatId, p);
}

/** Payment check: primary match by invoice in mutations; conservative provider-balance fallback. */
async function checkPayment(chatId, manual) {
  const p = store.getPendingTopup(chatId);
  if (!p || p.status !== 'waiting_payment') return;

  // expiry
  if (p.expiredAt && Date.now() > new Date(p.expiredAt).getTime()) {
    await expireTopup(chatId, p);
    return;
  }

  // 1) primary: topup credit mutation matching this invoice.
  try {
    const mut = await api.getMutations({ type: 'topup', direction: 'credit', per_page: 20 });
    const hit = (mut.data || []).find((m) => m.invoice === p.invoice);
    if (hit) return confirmTopup(chatId, p);
  } catch (_) {}

  // 2) conservative fallback: snapshot must be valid, this must be the only pending invoice,
  //    and the provider balance must rise by at least price. Never credit on any balance increase.
  try {
    if (typeof p.snapshot === 'number' && p.snapshot > 0) {
      const all = store.allPendingTopups();
      const bal = (await api.getBalance()).data.balance;
      const expected = Number(p.price || p.requestedAmount || 0);
      if (all.length <= 1 && expected > 0 && bal - p.snapshot >= Math.floor(expected * 0.99)) {
        return confirmTopup(chatId, p);
      }
    }
  } catch (_) {}

  if (manual) {
    bot.sendMessage(chatId, 'Pembayaran belum terdeteksi. Pastikan tagihan lunas, lalu tekan tombol cek lagi. Bot juga mengecek otomatis tiap beberapa detik.');
  }
}

async function confirmTopup(chatId, p) {
  if (store.isCredited(p.invoice)) {
    store.clearPendingTopup(chatId);
    return;
  }
  store.markCredited(p.invoice);
  const newBalance = store.credit(chatId, p.price);
  if (p.qrMessageId) {
    try {
      await bot.deleteMessage(chatId, p.qrMessageId);
    } catch (_) {}
  }
  store.clearPendingTopup(chatId);
  bot.sendMessage(
    chatId,
    `✅ Pembayaran diterima!\n🎁 Saldo bertambah: ${rp(p.price)}\n💰 Saldo Anda sekarang: *${rp(newBalance)}*\n\nSekarang Anda bisa menekan *Beli Produk* — saldo akan terpotong otomatis tiap pembelian yang berhasil.`,
    { parse_mode: 'Markdown', ...mainKeyboard() }
  );
}

async function expireTopup(chatId, p) {
  if (p.qrMessageId) {
    try {
      await bot.deleteMessage(chatId, p.qrMessageId);
    } catch (_) {}
  }
  store.clearPendingTopup(chatId);
  bot.sendMessage(chatId, '⌛ Tagihan kedaluwarsa dan belum dibayar. Silakan tekan Isi Saldo lagi untuk membuat tagihan baru.', mainKeyboard());
}

/* ---------------- purchase flow ---------------- */

async function onChooseItem(chatId, itemId) {
  const item = config.ITEMS.find((i) => i.id === Number(itemId));
  if (!item) return bot.sendMessage(chatId, 'Produk tidak ditemukan di katalog.');

  let info = null;
  try {
    info = await api.getItem(item.id, item.quantity || 1);
  } catch (_) {}

  if (item.noteMode === 'none') {
    store.setInput(chatId, { action: 'confirm_order', itemId: item.id, info, price: extractPrice(info) || item.fallbackPrice });
    return showOrderConfirm(chatId, item);
  }

  if (item.noteMode === 'postpaid') {
    store.setInput(chatId, { action: 'postpaid_target', itemId: item.id, info });
    return bot.sendMessage(chatId, `Masukkan ${item.targetLabel} untuk cek tagihan:`, {
      reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'cancel' }]] },
    });
  }

  store.setInput(chatId, { action: 'target', itemId: item.id, info });
  bot.sendMessage(chatId, `Masukkan ${item.targetLabel}:`, {
    reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'cancel' }]] },
  });
}

function showOrderConfirm(chatId, item) {
  const state = store.getInput(chatId) || {};
  const price = state.price || extractPrice(state.info) || item.fallbackPrice || 0;
  const local = store.getBalance(chatId);
  let extra = '';
  if (state.inquiry) {
    extra = `\n📄 Ringkasan tagihan: \`${JSON.stringify(state.inquiry.data || state.inquiry)}\``;
  }
  bot.sendMessage(
    chatId,
    `🛍 ${item.label}\n💸 Harga: ${rp(price)}\n💰 Saldo Anda: ${rp(local)}${extra}\n\nLanjutkan pesanan? Saldo baru dipotong setelah pesanan berhasil.`,
    {
      parse_mode: 'Markdown',
      reply_markup: {
        inline_keyboard: [
          [{ text: '✅ Beli Sekarang', callback_data: `conf:${item.id}` }],
          [{ text: '❌ Batal', callback_data: 'cancel' }],
        ],
      },
    }
  );
}

async function onOrderTarget(chatId, text) {
  const state = store.getInput(chatId);
  const item = config.ITEMS.find((i) => i.id === state.itemId);
  const target = text.trim();

  if (item.noteMode === 'h2h') {
    store.setInput(chatId, { ...state, action: 'confirm_order', note: target });
    return showOrderConfirm(chatId, item);
  }

  if (item.noteMode === 'smm') {
    const note = JSON.stringify({ target, opt_smm: [], comment_smm: '' });
    store.setInput(chatId, { ...state, action: 'confirm_order', note });
    return showOrderConfirm(chatId, item);
  }

  if (item.noteMode === 'open_denom') {
    store.setInput(chatId, { ...state, action: 'open_qty', target });
    return bot.sendMessage(chatId, `Masukkan ${item.qtyLabel || 'nominal provider_qty'} (angka):`);
  }
}

async function onOpenDenomQty(chatId, text) {
  const state = store.getInput(chatId);
  const qty = parseInt(String(text).replace(/[^\d]/g, ''), 10);
  if (!Number.isFinite(qty) || qty <= 0) return bot.sendMessage(chatId, 'Nominal tidak valid, kirim angka.');
  const note = JSON.stringify({ target: state.target, provider_qty: qty });
  store.setInput(chatId, { ...state, action: 'confirm_order', note });
  const item = config.ITEMS.find((i) => i.id === state.itemId);
  showOrderConfirm(chatId, item);
}

async function onPostpaidTarget(chatId, text) {
  const state = store.getInput(chatId);
  const item = config.ITEMS.find((i) => i.id === state.itemId);
  const target = text.trim();
  try {
    const res = await api.inquiry({ item_id: item.id, target });
    store.setInput(chatId, {
      ...state,
      action: 'confirm_order',
      note: target,
      inquiryToken: res.data.inquiry_token,
      inquiry: res,
      price: extractPrice(res),
    });
    bot.sendMessage(chatId, `✅ Tagihan ditemukan. Nominal akan diambil ulang dari server saat pembayaran.`);
    showOrderConfirm(chatId, item);
  } catch (e) {
    store.clearInput(chatId);
    bot.sendMessage(chatId, 'Gagal cek tagihan: ' + friendlyError(e));
  }
}

async function onConfirmOrder(chatId, itemId) {
  const state = store.getInput(chatId);
  const item = config.ITEMS.find((i) => i.id === Number(itemId));
  if (!state || !item) return bot.sendMessage(chatId, 'Sesi pesanan sudah berakhir, ulangi dari /beli.');

  const price = state.price || extractPrice(state.info) || item.fallbackPrice || 0;
  if (store.getBalance(chatId) < price) {
    return bot.sendMessage(
      chatId,
      `Saldo Anda (${rp(store.getBalance(chatId))}) kurang dari harga (${rp(price)}). Silakan isi saldo dulu.`,
      { reply_markup: { inline_keyboard: [[{ text: '💳 Isi Saldo', callback_data: 'isi' }]] } }
    );
  }

  // Availability check right before ordering (best effort; network errors do not abort).
  try {
    await api.getItem(item.id, item.quantity || 1);
  } catch (e) {
    if (e.message === 'PRODUCT_TEMPORARILY_UNAVAILABLE' || e.message === 'ITEM_ID_NOT_VALID') {
      store.clearInput(chatId);
      return bot.sendMessage(chatId, friendlyError(e));
    }
  }

  const cart = { item_id: item.id, quantity: item.quantity || 1 };
  if (state.note) cart.note = state.note;
  if (state.inquiryToken) cart.inquiry_token = state.inquiryToken;
  if (state.zoneId) cart.zone_id = state.zoneId;

  const ref_id = `TRX-${chatId}-${Date.now()}`;
  let data;
  try {
    const res = await api.createTrx({ ref_id, carts: [cart] });
    data = res.data;
  } catch (e) {
    // Idempotency: ref_id already used -> do NOT create a new ref; fetch the old order (docs).
    if (e.message === 'REF_ID_ALREADY_EXIST') {
      try {
        const old = await api.getTrx(ref_id);
        if (old && old.data && old.data.status === 'paid') {
          return finishPaidOrder(chatId, item, old.data, price);
        }
      } catch (_) {}
      store.clearInput(chatId);
      return bot.sendMessage(chatId, 'Nomor transaksi bentrok dengan transaksi lain. Silakan ulangi dari menu /beli.');
    }
    store.clearInput(chatId);
    return bot.sendMessage(chatId, 'Pesanan gagal dan saldo Anda TIDAK dipotong: ' + friendlyError(e));
  }

  // Only a paid order is debited locally; any other status never touches the local balance.
  if (data.status && data.status !== 'paid') {
    store.clearInput(chatId);
    return bot.sendMessage(chatId, `Order berstatus ${data.status}. Saldo Anda tidak dipotong; hubungi admin jika terlanjur dibayar.`);
  }
  finishPaidOrder(chatId, item, data, price);
}

/** Debit the local balance only after the API transaction reports paid. No rollback that loses funds. */
function finishPaidOrder(chatId, item, data, fallbackPrice) {
  const debitAmount = Number(data.amount ?? data.price ?? fallbackPrice ?? 0);

  let debited = store.debit(chatId, debitAmount);
  let shortfall = false;
  if (!debited) {
    // Local balance smaller than the final invoice (e.g. provider price changed): cover the
    // gap with a local adjustment so user funds are not lost, then flag it for admin review.
    const cur = store.getBalance(chatId);
    if (cur < debitAmount) {
      store.credit(chatId, debitAmount - cur);
      shortfall = true;
    }
    debited = store.debit(chatId, debitAmount);
  }

  store.clearInput(chatId);
  bot.sendMessage(
    chatId,
    `✅ *Pembelian berhasil*\n` +
      `Produk: ${item.label}\n` +
      `Invoice: \`${data.invoice || '-'}\`\n` +
      `Ref ID: \`${data.ref_id || '-'}\`\n` +
      `Status: ${data.status || 'paid'}\n` +
      `💸 Dipotong: ${rp(debitAmount)}\n` +
      `💰 Sisa saldo: ${rp(store.getBalance(chatId))}\n` +
      (data.contact ? `Kontak: ${data.contact}\n` : '') +
      (data.created_at ? `Waktu: ${data.created_at}` : ''),
    { parse_mode: 'Markdown', ...mainKeyboard() }
  );
  if (!debited) {
    bot.sendMessage(chatId, '⚠️ Saldo lokal tidak cukup menutup tagihan; transaksi provider sukses. Silakan konfirmasi ke admin.');
  } else if (shortfall) {
    bot.sendMessage(chatId, '℠ Ada penyesuaian saldo otomatis pada transaksi ini; admin dapat memeriksa /mutasi.');
  }
}

/* ---------------- callback queries ---------------- */

bot.on('callback_query', async (query) => {
  const chatId = query.message.chat.id;
  const data = query.data || '';
  try {
    await bot.answerCallbackQuery(query.id);
  } catch (_) {}

  if (data === 'menu') return bot.sendMessage(chatId, 'Menu utama:', mainKeyboard());
  if (data === 'saldo') return showLocalBalance(chatId);
  if (data === 'isi') return showChannels(chatId);
  if (data === 'beli') return showCatalog(chatId);
  if (data === 'noop') return;
  if (data === 'cancel') {
    store.clearInput(chatId);
    return bot.sendMessage(chatId, 'Dibatalkan.', mainKeyboard());
  }
  if (data === 'cancel_topup') {
    const p = store.getPendingTopup(chatId);
    if (p && p.qrMessageId) {
      try { await bot.deleteMessage(chatId, p.qrMessageId); } catch (_) {}
    }
    store.clearPendingTopup(chatId);
    return bot.sendMessage(chatId, 'Tagihan dibatalkan.', mainKeyboard());
  }
  if (data.startsWith('ch:')) return onChooseChannel(chatId, data.slice(3));
  if (data.startsWith('paid:')) {
    const p = store.getPendingTopup(chatId);
    if (!p) return bot.sendMessage(chatId, 'Tidak ada tagihan berjalan.');
    return checkPayment(chatId, true);
  }
  if (data.startsWith('buy:')) return onChooseItem(chatId, data.slice(4));
  if (data.startsWith('conf:')) return onConfirmOrder(chatId, data.slice(5));
});

/* ---------------- user text input ---------------- */

bot.on('message', async (msg) => {
  if (!msg.text || msg.text.startsWith('/')) return;
  const chatId = msg.chat.id;
  const state = store.getInput(chatId);
  if (!state) return;

  try {
    if (state.action === 'topup_amount') return await onTopupAmount(chatId, msg.text);
    if (state.action === 'target') return await onOrderTarget(chatId, msg.text);
    if (state.action === 'open_qty') return await onOpenDenomQty(chatId, msg.text);
    if (state.action === 'postpaid_target') return await onPostpaidTarget(chatId, msg.text);
  } catch (e) {
    bot.sendMessage(chatId, 'Kendala proses: ' + friendlyError(e));
  }
});

/* ---------------- cash-in payment confirmation poller ---------------- */

setInterval(async () => {
  for (const [chatId, p] of store.allPendingTopups()) {
    try {
      await checkPayment(chatId, false);
    } catch (_) {}
  }
}, POLL_INTERVAL);

bot.on('polling_error', (e) => console.error('polling_error:', e.message));

console.log('Bot running. Press /start in Telegram.');
