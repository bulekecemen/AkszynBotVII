import { Telegraf, Markup } from 'telegraf';
import { config, isAdmin } from '../config.js';
import { api } from '../api/client.js';
import { friendlyError } from '../api/errors.js';
import {
  CATEGORY_MAP,
  counts,
  defaultFilters,
  findVariant,
  pageOf,
  searchItems,
} from '../services/catalog.js';
import { getSession, resetSession, clearFlow } from '../services/session.js';
import { bindBot, notifyAdmin } from '../services/notify.js';
import { checkMerchantPayment } from '../webhook.js';
import { bannerView, storeDescription } from '../services/settings.js';
import { newTopupRef, receiptText } from '../services/orders.js';
import { resolveQrImage } from '../services/qris.js';
import { allOrders } from '../services/store.js';
import { memberCount, memberOf, touchMember } from '../services/members.js';
import { rupiah, truncate, escapeHtml, minutesLeft } from '../utils/format.js';
import * as views from './views.js';
import { handleCekText, handleFlowButton, handleFlowText, startCek, startOrder } from './flow.js';
import { handleAdminCallback, handleAdminPhoto, handleAdminText, showAdminPanel } from './admin.js';

function extraOf(view) {
  return { parse_mode: 'HTML', disable_web_page_preview: true, ...(view.keyboard || {}) };
}

async function respondText(ctx, view) {
  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageText(view.text, extraOf(view));
      return;
    } catch (err) {
      if (/message is not modified/i.test(err?.description || '')) return;
    }
  }
  await ctx.reply(view.text, extraOf(view));
}

async function respondRich(ctx, view) {
  const markup = view.keyboard?.reply_markup;
  const extra = markup ? { reply_markup: markup } : {};
  const richMessage = { html: view.rich };
  try {
    if (ctx.callbackQuery) {
      const messageId = ctx.callbackQuery.message?.message_id;
      if (messageId) {
        await ctx.telegram.callApi('editMessageText', {
          chat_id: ctx.chat?.id,
          message_id: messageId,
          rich_message: richMessage,
          ...extra,
        });
        return;
      }
    }
    await ctx.telegram.callApi('sendRichMessage', {
      chat_id: ctx.chat?.id,
      rich_message: richMessage,
      ...extra,
    });
  } catch (err) {
    if (/message is not modified/i.test(err?.description || '')) return;
    // Bot API lama belum punya rich message: pakai teks biasa.
    return respondText(ctx, view);
  }
}

async function respond(ctx, view) {
  if (!view.photo && view.rich) return respondRich(ctx, view);
  if (!view.photo) return respondText(ctx, view);

  // Caption foto dibatasi 1024 karakter oleh Telegram. Bila teks menu lebih
  // panjang, foto dikirim terpisah lalu teks menu menyusul.
  const kb = view.keyboard || {};
  if (view.text.length > 1024) {
    if (ctx.callbackQuery) await ctx.deleteMessage().catch(() => {});
    await ctx.replyWithPhoto(view.photo).catch(() => {});
    return respondText(ctx, view);
  }

  if (ctx.callbackQuery) {
    try {
      await ctx.editMessageMedia(
        {
          type: 'photo',
          media: view.photo,
          caption: view.text,
          parse_mode: 'HTML',
        },
        kb,
      );
      return;
    } catch (err) {
      if (/message is not modified/i.test(err?.description || '')) return;
      await ctx.deleteMessage().catch(() => {});
    }
  }
  await ctx.replyWithPhoto(view.photo, {
    caption: view.text,
    parse_mode: 'HTML',
    ...kb,
  });
}

async function answer(ctx, text, alert = false) {
  try {
    await ctx.answerCbQuery(text, alert ? { show_alert: true } : undefined);
  } catch {
    /* callback lama */
  }
}

/* ------------------------------------------------------------------ */
/* Menu & katalog                                                      */
/* ------------------------------------------------------------------ */

function orderAmountOf(order) {
  return Number(order?.amount ?? order?.total ?? order?.price ?? 0) || 0;
}

function memberInfo(ctx, admin) {
  const entry = memberOf(ctx.from?.id);
  const chatKey = String(ctx.chat?.id ?? ctx.from?.id ?? '');
  const orders = allOrders();
  const mine = orders.filter((order) => String(order.chatId) === chatKey);
  const name = entry?.username
    ? `@${entry.username}`
    : entry?.firstName || ctx.from?.first_name || '-';

  return {
    name,
    userId: ctx.from?.id ?? '-',
    orderCount: mine.length,
    totalSpend: mine.reduce((sum, order) => sum + orderAmountOf(order), 0),
    joinedAt: entry?.firstSeen || null,
    totalMembers: memberCount(),
    uptime: process.uptime(),
    botRevenue: admin ? orders.reduce((sum, order) => sum + orderAmountOf(order), 0) : null,
  };
}

async function showMainMenu(ctx) {
  const admin = isAdmin(ctx.chat?.id);
  let balance = null;
  if (admin) {
    try {
      const res = await api.balance();
      balance = res?.data?.balance ?? null;
    } catch {
      balance = null;
    }
  }
  return respond(
    ctx,
    views.mainMenuView(counts(), {
      balance,
      banner: bannerView(),
      admin,
      member: memberInfo(ctx, admin),
      description: storeDescription(),
    }),
  );
}

async function showList(ctx, session, catKey, page = 1) {
  if (!CATEGORY_MAP.has(catKey)) catKey = 'semua';
  const filters = defaultFilters(catKey, session.filters[catKey] || {});
  session.filters[catKey] = filters;

  const result = pageOf(catKey, filters, page, '');
  const category = CATEGORY_MAP.get(catKey);
  const view = views.listView({
    catKey,
    title: `${category.title} — ${category.hint}`,
    total: result.total,
    page: result.page,
    pages: result.pages,
    items: result.items,
    defs: result.defs,
    filters,
  });

  const rows = [
    ...views.chipsKeyboard(catKey, result.defs, filters, result.page),
    ...view.rows,
    ...views.listNavKeyboard(catKey, result.page, result.pages),
  ];

  session.lastList = { catKey, page: result.page };
  return respond(ctx, { text: view.text, keyboard: views.keyboard(rows) });
}

async function showDetail(ctx, variant) {
  if (!variant) return answer(ctx, 'Produk tidak ditemukan', true);
  return respond(ctx, views.detailView(variant));
}

function listFiltersFromCallback(session, catKey, key, value) {
  const next = { ...(session.filters[catKey] || {}), [key]: value };
  // Pilihan utama berubah (produk/game/jenis): pilihan lain ikut kembali ke Semua.
  const primary = catKey === 'game' ? 'game' : catKey === 'digital' ? 'jenis' : 'produk';
  if (key === primary) {
    for (const k of Object.keys(next)) if (k !== key) next[k] = 'all';
  }
  session.filters[catKey] = next;
}

/* ------------------------------------------------------------------ */
/* Pencarian                                                           */
/* ------------------------------------------------------------------ */

async function promptSearch(ctx, session, catKey) {
  const category = CATEGORY_MAP.get(catKey || 'semua');
  session.search = { catKey: catKey || 'semua', awaiting: true };
  return respond(ctx, {
    text: `🔎 <b>Cari varian produk</b>\nKategori: ${escapeHtml(category?.short || 'Semua')}\n\nKetik kata kunci produk, misalnya <i>netflix</i>, <i>telkomsel</i>, atau <i>diamond</i>.`,
    keyboard: views.keyboard([[Markup.button.callback('❌ Batal', 'nav:back')]]),
  });
}

async function runSearch(ctx, session, text) {
  const { catKey } = session.search;
  await ctx.reply('🔎 Mencari...');
  try {
    const rows = await searchItems(text, catKey);
    session.search = { catKey, text, rows, page: 1 };
    return renderSearch(ctx, session, 1);
  } catch (err) {
    const friendly = friendlyError(err);
    session.search = null;
    return ctx.reply(`❌ ${friendly.text}`);
  }
}

function renderSearch(ctx, session, page) {
  const { catKey, text, rows } = session.search;
  const pages = Math.max(1, Math.ceil(rows.length / config.pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const items = rows.slice((current - 1) * config.pageSize, current * config.pageSize);

  const lines = [`🔎 <b>Hasil pencarian: ${escapeHtml(text)}</b>`, `${rows.length} varian`, `Halaman ${current} / ${pages}`];
  if (!rows.length) lines.push('', 'Tidak ada produk yang cocok. Coba kata kunci lain.');

  const rowsKb = items.map((variant) => [views.itemButton(variant)]);

  const nav = [];
  if (current < pages) nav.push([Markup.button.callback('➡️', `sp:${current + 1}`)]);
  nav.push([
    Markup.button.callback('⬅️ Kembali', `cat:${catKey}:1`),
    Markup.button.callback('🔎 Cari Lagi', `cari:${catKey}`),
  ]);
  nav.push([Markup.button.callback('🏠 Menu Utama', 'menu:utama')]);

  session.search.page = current;
  return respond(ctx, { text: truncate(lines.join('\n'), 3800), keyboard: views.keyboard([...rowsKb, ...nav]) });
}

/* ------------------------------------------------------------------ */
/* Pesanan saya                                                        */
/* ------------------------------------------------------------------ */

async function showTrxList(ctx, page = 1) {
  try {
    const res = await api.trxList({ page, per_page: 5 });
    const transactions = res?.data?.transactions || [];
    const pagination = res?.data?.pagination || {};
    return respond(ctx, views.trxListView(transactions, pagination));
  } catch (err) {
    const friendly = friendlyError(err);
    return respond(ctx, {
      text: `❌ ${friendly.text}`,
      keyboard: views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
    });
  }
}

async function showTrxDetail(ctx, ref) {
  try {
    const res = await api.trxDetail(ref);
    const text = receiptText(res, ref);
    const item = res?.data?.items?.[0];
    const rows = [];
    if (item?.variant_id && findVariant(item.variant_id)) {
      rows.push([Markup.button.callback('🔁 Beli Lagi', `prod:${item.variant_id}`)]);
    }
    rows.push([
      Markup.button.callback('⬅️ Kembali', 'trx:list:1'),
      Markup.button.callback('🏠 Menu Utama', 'menu:utama'),
    ]);
    return respond(ctx, { text, keyboard: views.keyboard(rows) });
  } catch (err) {
    const friendly = friendlyError(err);
    return respond(ctx, {
      text: `❌ ${friendly.text}`,
      keyboard: views.keyboard([[Markup.button.callback('⬅️ Kembali', 'trx:list:1')]]),
    });
  }
}

/* ------------------------------------------------------------------ */
/* Cek status pembayaran gateway                                       */
/* ------------------------------------------------------------------ */

const PAID_ORDER_STATUS = new Set(['paid', 'completed', 'success', 'payment_received', 'processing', 'in progress', 'sent']);

function paymentStatusView(refId, result) {
  const status = String(result?.status || '');
  const gateway = result?.gatewayStatus ? `\nStatus gateway: ${escapeHtml(result.gatewayStatus)}` : '';
  let body;

  if (status === 'not_found') {
    body = '❌ Tagihan tidak ditemukan.';
  } else if (status === 'payment_failed') {
    body = '❌ Pembayaran gagal. Silakan buat pesanan baru.';
  } else if (status === 'payment_canceled') {
    body = '⌛ Tagihan sudah lewat batas waktu. Bot masih memantau pembayaran; pesanan diproses bila pembayaran masuk terlambat.';
  } else if (PAID_ORDER_STATUS.has(status)) {
    body = '✅ Pembayaran diterima. Pesanan sedang diproses.';
  } else if (result?.gatewayStatus === 'not_found') {
    body = '⏳ Tagihan belum tercatat di gateway. Coba cek lagi beberapa saat.';
  } else if (result?.error) {
    body = `❌ Gagal cek status pembayaran.\n${escapeHtml(result.error)}`;
  } else {
    body = '⏳ Pembayaran belum masuk. Bila Anda sudah membayar, tunggu sebentar lalu cek lagi.';
  }

  const text = `💳 <b>Status Pembayaran</b>\nRef: <code>${escapeHtml(refId)}</code>\n\n${body}${gateway}`;

  return {
    text,
    keyboard: views.keyboard([
      [Markup.button.callback('🔄 Cek Status Lagi', `pay:check:${refId}`)],
      [Markup.button.callback('🏠 Menu Utama', 'menu:utama')],
    ]),
  };
}

/* ------------------------------------------------------------------ */
/* Isi saldo                                                           */
/* ------------------------------------------------------------------ */

async function showChannels(ctx, session) {
  try {
    const res = await api.channels();
    // Hanya metode aktif yang disimpan dan ditampilkan.
    const channels = views
      .activeChannels(res?.data)
      .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
    session.channels = channels;
    return respond(ctx, views.saldoChannelsView(channels));
  } catch (err) {
    const friendly = friendlyError(err);
    return respond(ctx, {
      text: `❌ ${friendly.text}`,
      keyboard: views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
    });
  }
}

async function pickChannel(ctx, session, service) {
  let channel = (session.channels || []).find((c) => c.service === service);
  if (!channel) {
    try {
      const res = await api.channels();
      session.channels = views.activeChannels(res?.data);
      channel = session.channels.find((c) => c.service === service);
    } catch {
      channel = null;
    }
  }

  if (!channel) return answer(ctx, 'Metode tidak ditemukan. Buka lagi menu Isi Saldo.', true);
  if (channel.status !== 'on') return answer(ctx, 'Metode ini sedang nonaktif.', true);

  session.topup = {
    service: channel.service,
    name: channel.name,
    minimum: Number(channel.minimum) || 0,
    maximum: Number(channel.maximum) || 0,
    awaiting: true,
  };

  return respond(ctx, {
    text: [
      `➕ <b>Isi Saldo — ${escapeHtml(channel.name)}</b>`,
      '',
      `Minimal ${rupiah(channel.minimum)}`,
      `Maksimal ${rupiah(channel.maximum)}`,
      `Biaya: ${rupiah(channel.fee_flat)}${Number(channel.fee_percentage) ? ` + ${channel.fee_percentage}%` : ''}`,
      '',
      'Ketik nominal isi saldo (angka).',
    ].join('\n'),
    keyboard: views.keyboard([[Markup.button.callback('❌ Batal', 'saldo:channels')]]),
  });
}

// Kirim tagihan isi saldo. Bila API memberi gambar QRIS, gambar dikirim
// langsung di chat supaya pembayaran bisa di-scan tanpa membuka website.
async function sendTopupInvoice(ctx, data, refId) {
  const rows = [];
  if (refId) rows.push([Markup.button.callback('🔄 Cek Status Bayar', `saldo:check:${refId}`)]);
  const payUrl = data.payment_link || data.payment_url;
  if (payUrl) rows.push([Markup.button.url('💳 Buka Halaman Bayar', payUrl)]);
  rows.push([Markup.button.callback('🏠 Menu Utama', 'menu:utama')]);
  const kb = views.keyboard(rows);

  const left = data.expired_at ? minutesLeft(data.expired_at) : null;
  const qrImage = await resolveQrImage(data);
  if (qrImage) {
    try {
      await ctx.replyWithPhoto(qrImage, {
        caption: views.saldoQrCaption(data, left),
        parse_mode: 'HTML',
        ...kb,
      });
      return;
    } catch {
      /* foto gagal dikirim: pakai teks biasa */
    }
  }

  const view = views.saldoPendingView(data);
  if (left !== null) view.text += `\nSisa waktu: ± ${left} menit`;
  return ctx.reply(view.text, extraOf({ keyboard: kb }));
}

async function checkTopupStatus(ctx, refId) {
  const rowRetry = [Markup.button.callback('🔄 Cek Status Lagi', `saldo:check:${refId}`)];
  const rowHome = [Markup.button.callback('🏠 Menu Utama', 'menu:utama')];
  try {
    const res = await api.trxDetail(refId);
    const data = res?.data || {};
    const view = views.saldoPendingView(data);
    const status = String(data.status || '').toLowerCase();
    let note = '⏳ Pembayaran belum masuk. Selesaikan pembayaran lalu cek lagi.';
    if (['paid', 'completed', 'success', 'settled'].includes(status)) {
      note = '✅ Saldo sudah masuk. Silakan lanjutkan pesanan.';
    } else if (['failed', 'canceled', 'expired'].includes(status)) {
      note = '❌ Tagihan sudah tidak aktif. Buat tagihan baru lewat menu Isi Saldo.';
    }
    return ctx.reply(`${view.text}\n\n${note}`, extraOf({ keyboard: views.keyboard([rowRetry, rowHome]) }));
  } catch (err) {
    const friendly = friendlyError(err);
    return ctx.reply(
      `❌ ${friendly.text}`,
      extraOf({ keyboard: views.keyboard([rowRetry, rowHome]) }),
    );
  }
}

async function createTopup(ctx, session, amount) {
  const topup = session.topup;
  const value = Number(String(amount).replace(/[^\d]/g, ''));

  if (!value) return ctx.reply('Nominal tidak valid. Masukkan angka.');
  if (topup.minimum && value < topup.minimum) return ctx.reply(`Minimal ${rupiah(topup.minimum)}.`);
  if (topup.maximum && value > topup.maximum) return ctx.reply(`Maksimal ${rupiah(topup.maximum)}.`);

  // ref_id tetap sama saat pembeli mengulang nominal yang sama (idempoten).
  topup.refId ||= newTopupRef(ctx.chat.id);

  await ctx.reply('⏳ Membuat tagihan...');
  try {
    const res = await api.topup({
      ref_id: topup.refId,
      code: topup.service,
      amount: value,
    });
    session.topup = null;
    const data = res?.data || {};
    return sendTopupInvoice(ctx, data, data.ref_id || topup.refId);
  } catch (err) {
    if (err.code === 'REF_ID_ALREADY_EXIST' && topup.refId) {
      try {
        const detail = await api.trxDetail(topup.refId);
        const refId = topup.refId;
        session.topup = null;
        return ctx.reply(
          receiptText(detail, refId),
          extraOf({
            keyboard: views.keyboard([[Markup.button.callback('📄 Detail Pesanan', `trx:detail:${refId}`)]]),
          }),
        );
      } catch {
        /* lanjut ke pesan error */
      }
    }
    const friendly = friendlyError(err);
    notifyAdmin(`⚠️ <b>Top up gagal</b>\nChannel: ${escapeHtml(topup.service)}\nKode: ${escapeHtml(friendly.code)}`);
    return ctx.reply(`❌ ${friendly.text}`, extraOf(views.saldoChannelsView(session.channels || [])));
  }
}

/* ------------------------------------------------------------------ */
/* Leaderboard                                                         */
/* ------------------------------------------------------------------ */

function lbEntries(res) {
  const data = res?.data ?? res;
  if (Array.isArray(data)) return data;
  for (const key of ['data', 'leaderboard', 'rankings', 'top']) {
    if (Array.isArray(data?.[key])) return data[key];
  }
  return [];
}

function lbName(entry) {
  return entry?.name || entry?.username || entry?.reseller_name || entry?.user || 'Reseller';
}

function lbValue(entry) {
  for (const key of ['total', 'turnover', 'amount', 'omset', 'omzet', 'total_amount', 'trx_total', 'total_transaction']) {
    if (entry?.[key] !== undefined && entry?.[key] !== null) return entry[key];
  }
  return null;
}

async function showLeaderboard(ctx) {
  try {
    const [topRes, meRes] = await Promise.all([api.leaderboard(), api.leaderboardProfile().catch(() => null)]);
    const entries = lbEntries(topRes);
    const lines = ['🏆 <b>Leaderboard Reseller</b>', ''];

    if (!entries.length) lines.push('Data leaderboard belum tersedia.');
    entries.slice(0, 10).forEach((entry, index) => {
      const value = lbValue(entry);
      lines.push(`${index + 1}. ${escapeHtml(lbName(entry))}${value !== null ? ` — ${typeof value === 'number' ? rupiah(value) : escapeHtml(value)}` : ''}`);
    });

    const profile = meRes?.data || null;
    if (profile && !Array.isArray(profile)) {
      lines.push('', '<b>Peringkat Anda</b>');
      lines.push(`Nama: ${escapeHtml(lbName(profile))}`);
      if (profile.rank || profile.position) lines.push(`Peringkat: #${profile.rank || profile.position}`);
      const value = lbValue(profile);
      if (value !== null) lines.push(`Total: ${typeof value === 'number' ? rupiah(value) : escapeHtml(value)}`);
    }

    return respond(ctx, {
      text: truncate(lines.join('\n'), 3800),
      keyboard: views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
    });
  } catch (err) {
    const friendly = friendlyError(err);
    return respond(ctx, {
      text: `❌ ${friendly.text}`,
      keyboard: views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
    });
  }
}

/* ------------------------------------------------------------------ */
/* Router callback                                                     */
/* ------------------------------------------------------------------ */

async function handleCallback(ctx) {
  const data = ctx.callbackQuery?.data || '';
  const session = getSession(ctx);
  const parts = data.split(':');
  const ns = parts[0];

  if (ns === 'noop') return answer(ctx, 'Stok produk habis.');

  if (ns === 'menu') {
    await answer(ctx);
    return showMainMenu(ctx);
  }

  if (ns === 'cat') {
    await answer(ctx);
    return showList(ctx, session, parts[1], Number(parts[2]) || 1);
  }

  if (ns === 'f') {
    const [, catKey, key, value, , page] = parts;
    await answer(ctx);
    listFiltersFromCallback(session, catKey, key, value);
    return showList(ctx, session, catKey, Number(page) || 1);
  }

  if (ns === 'prod') {
    await answer(ctx);
    return showDetail(ctx, findVariant(parts[1]));
  }

  if (ns === 'cek') {
    const variant = findVariant(parts[1]);
    await answer(ctx);
    if (!variant?.validation.available) return showDetail(ctx, variant);
    return startCek(ctx, session, variant);
  }

  if (ns === 'order') {
    const variant = findVariant(parts[1]);
    if (!variant) {
      await answer(ctx, 'Produk tidak ditemukan.', true);
      return ctx.reply('Produk tidak ditemukan. Buka katalog lagi.');
    }
    // Keputusan bisa dibeli diambil dari purchase_check, bukan angka stok katalog.
    await answer(ctx);
    return startOrder(ctx, session, variant);
  }

  if (ns === 'flow') {
    return handleFlowButton(ctx, session, parts.slice(1).join(':'));
  }

  if (ns === 'nav') {
    await answer(ctx);
    if (session.lastList) return showList(ctx, session, session.lastList.catKey, session.lastList.page);
    return showMainMenu(ctx);
  }

  if (ns === 'cari') {
    await answer(ctx);
    return promptSearch(ctx, session, parts[1] || 'semua');
  }

  if (ns === 'sp') {
    await answer(ctx);
    if (!session.search?.rows) return showMainMenu(ctx);
    return renderSearch(ctx, session, Number(parts[1]) || 1);
  }

  if (ns === 'trx') {
    await answer(ctx);
    if (parts[1] === 'list') return showTrxList(ctx, Number(parts[2]) || 1);
    if (parts[1] === 'detail') return showTrxDetail(ctx, parts.slice(2).join(':'));
  }

  if (ns === 'pay') {
    const refId = parts.slice(2).join(':');
    if (parts[1] !== 'check' || !refId) return answer(ctx);
    await answer(ctx, 'Mengecek status pembayaran...');
    const result = await checkMerchantPayment(botInstance, refId);
    // Balas pesan baru agar tombol Bayar pada tagihan tetap bisa dipakai.
    const view = paymentStatusView(refId, result);
    return ctx.reply(view.text, extraOf(view));
  }

  if (ns === 'saldo') {
    if (parts[1] === 'channels') {
      await answer(ctx);
      return showChannels(ctx, session);
    }
    if (parts[1] === 'ch') {
      await answer(ctx);
      return pickChannel(ctx, session, parts.slice(2).join(':'));
    }
    if (parts[1] === 'check') {
      const refId = parts.slice(2).join(':');
      if (!refId) return answer(ctx);
      await answer(ctx, 'Mengecek status pembayaran...');
      return checkTopupStatus(ctx, refId);
    }
  }

  if (ns === 'lb') {
    await answer(ctx);
    return showLeaderboard(ctx);
  }

  if (ns === 'adm') {
    if (!isAdmin(ctx.chat?.id)) return answer(ctx, 'Panel ini khusus admin toko.', true);
    await answer(ctx);
    const result = await handleAdminCallback(ctx, session, parts.slice(1));
    if (result === 'menu') return showMainMenu(ctx);
    return result;
  }

  return answer(ctx);
}

/* ------------------------------------------------------------------ */
/* Router pesan teks                                                   */
/* ------------------------------------------------------------------ */

async function handleText(ctx) {
  const session = getSession(ctx);
  const text = ctx.message?.text || '';

  if (text === '/start' || text === '/menu') {
    resetSession(ctx);
    return showMainMenu(ctx);
  }

  if (text === '/batal' || text === '/cancel') {
    clearFlow(session);
    return ctx.reply('Sesi dibatalkan. Ketik /start untuk membuka katalog.');
  }

  // Perintah lain ditangani bot.command; jangan dipakai sebagai input form.
  if (text.startsWith('/')) return null;

  if (session.admin?.awaiting) return handleAdminText(ctx, session, text);
  if (session.flow) return handleFlowText(ctx, session, text);
  if (session.cek) return handleCekText(ctx, session, text);
  if (session.search?.awaiting) return runSearch(ctx, session, text);
  if (session.topup?.awaiting) return createTopup(ctx, session, text);

  return ctx.reply(
    'Ketik /start untuk membuka katalog Telgaram Store.',
    extraOf(views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]])),
  );
}

/* ------------------------------------------------------------------ */
/* Perintah admin                                                      */
/* ------------------------------------------------------------------ */

function adminOnly(handler) {
  return (ctx) => {
    if (!isAdmin(ctx.chat?.id)) return ctx.reply('Perintah ini khusus admin toko.');
    return handler(ctx);
  };
}

async function showMutations(ctx) {
  try {
    const res = await api.mutations({ page: 1, per_page: 10 });
    const rows = res?.data || [];
    const lines = ['💸 <b>Mutasi Saldo</b>', ''];
    if (!rows.length) lines.push('Belum ada mutasi.');
    for (const row of rows) {
      const mark = row.direction === 'credit' ? '⬆️' : '⬇️';
      lines.push(
        `${mark} ${escapeHtml(row.type || '-')} · ${rupiah(row.amount)}`,
        `   ${escapeHtml(row.invoice || '-')} · saldo ${rupiah(row.balance_after)}`,
      );
    }
    const meta = res?.meta || {};
    if (meta.total !== undefined) lines.push('', `Total mutasi: ${meta.total}`);
    return respond(ctx, {
      text: truncate(lines.join('\n'), 3800),
      keyboard: views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
    });
  } catch (err) {
    const friendly = friendlyError(err);
    return ctx.reply(`❌ ${friendly.text}`);
  }
}

async function showLocks(ctx) {
  try {
    const res = await api.locks();
    const rows = Array.isArray(res?.data) ? res.data : [];
    const lines = ['🔒 <b>Lock Stok Aktif</b>', ''];
    if (!rows.length) lines.push('Tidak ada lock aktif.');
    for (const row of rows) {
      lines.push(`• Item ${row.item_id} × ${row.quantity}`, `  <code>${escapeHtml(row.lock_token || '-')}</code>`, `  Sampai: ${escapeHtml(row.expires_at || '-')}`);
    }
    return respond(ctx, {
      text: truncate(lines.join('\n'), 3800),
      keyboard: views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
    });
  } catch (err) {
    const friendly = friendlyError(err);
    return ctx.reply(`❌ ${friendly.text}`);
  }
}

async function setWebhookUrl(ctx, url) {
  if (!/^https:\/\/[^\s]+$/i.test(url || '')) {
    return ctx.reply('Format: /setwebhook https://domain-anda.com/sekalipay/webhook');
  }
  try {
    await api.webhookSet({ callback_url: url, webhook_enabled: true });
    return ctx.reply('✅ URL webhook disimpan dan diaktifkan. Uji dengan /webhooktest.');
  } catch (err) {
    const friendly = friendlyError(err);
    return ctx.reply(`❌ ${friendly.text}`);
  }
}

async function testWebhook(ctx) {
  try {
    await api.webhookTest();
    return ctx.reply('📨 Permintaan tes webhook dikirim. Cek pesan yang masuk setelah ini.');
  } catch (err) {
    const friendly = friendlyError(err);
    return ctx.reply(`❌ ${friendly.text}`);
  }
}

async function showWebhookInfo(ctx) {
  try {
    const res = await api.webhookInfo();
    const data = res?.data || res || {};
    const lines = [
      '🪝 <b>Konfigurasi Webhook</b>',
      '',
      `URL: <code>${escapeHtml(data.callback_url || '-')}</code>`,
      `Aktif: ${data.webhook_enabled ? 'ya' : 'tidak'}`,
    ];
    if (config.webhookSecret) lines.push('', 'Secret verifikasi: tersimpan di environment.');
    return respond(ctx, {
      text: lines.join('\n'),
      keyboard: views.keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
    });
  } catch (err) {
    const friendly = friendlyError(err);
    return ctx.reply(`❌ ${friendly.text}`);
  }
}

/* ------------------------------------------------------------------ */
/* Bot instance                                                        */
/* ------------------------------------------------------------------ */

let botInstance = null;

export function createBot() {
  const token = config.botToken || '0:missing-token';
  const bot = new Telegraf(token);
  botInstance = bot;
  bindBot(bot);

  // Catat setiap pengguna agar tanggal bergabung dan jumlah member akurat.
  bot.use((ctx, next) => {
    touchMember(ctx.from);
    return next();
  });

  bot.start((ctx) => {
    resetSession(ctx);
    return showMainMenu(ctx);
  });

  bot.command('menu', (ctx) => {
    resetSession(ctx);
    return showMainMenu(ctx);
  });

  bot.command('saldo', (ctx) => {
    const session = getSession(ctx);
    return showChannels(ctx, session);
  });

  bot.command('pesanan', (ctx) => showTrxList(ctx, 1));

  bot.command('mutasi', adminOnly(showMutations));
  bot.command('locks', adminOnly(showLocks));
  bot.command('webhookinfo', adminOnly(showWebhookInfo));
  bot.command('setwebhook', adminOnly((ctx) => setWebhookUrl(ctx, (ctx.message.text.split(/\s+/)[1] || '').trim())));
  bot.command('webhooktest', adminOnly(testWebhook));
  bot.command('admin', adminOnly((ctx) => showAdminPanel(ctx, getSession(ctx))));

  bot.on('callback_query', async (ctx) => {
    try {
      return await handleCallback(ctx);
    } catch (err) {
      console.error('[bot] callback error:', err);
      await notifyAdmin(`⚠️ <b>Callback error</b>\n${escapeHtml(err.message || '')}`);
      return answer(ctx, 'Terjadi kesalahan. Coba lagi.', true);
    }
  });

  bot.on('text', async (ctx) => {
    try {
      return await handleText(ctx);
    } catch (err) {
      console.error('[bot] text error:', err);
      await notifyAdmin(`⚠️ <b>Error</b>\n${escapeHtml(err.message || '')}`);
      return ctx.reply('Terjadi kesalahan. Ketik /start untuk memulai lagi.');
    }
  });

  bot.on('photo', async (ctx) => {
    try {
      if (!isAdmin(ctx.chat?.id)) return;
      return await handleAdminPhoto(ctx, getSession(ctx));
    } catch (err) {
      console.error('[bot] photo error:', err);
      await notifyAdmin(`⚠️ <b>Error</b>\n${escapeHtml(err.message || '')}`);
      return ctx.reply('Terjadi kesalahan. Coba lagi.');
    }
  });

  bot.catch((err, ctx) => {
    console.error('[bot] fatal:', err);
    notifyAdmin(`⚠️ <b>Bot error</b>\n${escapeHtml(err.message || '')}`);
    ctx.reply('Terjadi kesalahan. Coba lagi sebentar lagi.').catch(() => {});
  });

  return bot;
}

