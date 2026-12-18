import { config } from '../config.js';
import { retryNet } from '../services/netRetry.js';
import { getSetting } from '../db/settings.js';
import { getBalance, listTransactions } from '../db/balance.js';
import { getUserById } from '../db/users.js';
import {
  attachTopupProof,
  createManualTopup,
  getTopup,
  listUserTopups,
  markTopupTransfer,
  updateTopup,
} from '../services/topup.js';
import { createTopupInvoice, isQrisActive, listPaymentChannels, channelIsOn, estimateChannelFee, checkTopupPayment } from '../services/gateway/qris.js';
import { sendQrImage } from '../services/telegramUpload.js';
import { balanceMenuKeyboard, topupAmountKeyboard, topupPayKeyboard } from '../keyboards/order.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, formatDate, minutesLeft, paymentMethodLabel, rupiah, statusLabel } from '../ui/format.js';
import { t, langOf } from '../ui/messages.js';
import { memberText } from '../services/membership.js';

const TYPE_LABEL = {
  topup: 'Isi saldo',
  topup_manual: 'Isi saldo manual',
  topup_auto: 'Isi saldo otomatis',
  deduct: 'Bayar order',
  admin_add: 'Tambah admin',
  admin_reduce: 'Kurangi admin',
  refund_balance: 'Mutasi order gagal',
  refund_manual: 'Refund manual',
  bonus: 'Bonus',
  referral_commission: 'Komisi referral',
  voucher_credit: 'Kredit voucher',
};

export function saldoText(user) {
  const balance = getBalance(user.id);
  const txs = listTransactions(user.id, 5);
  const lines = [
    `💰 <b>${t(langOf(user), 'balance')}</b>`,
    `<blockquote>Saldo: <b>${rupiah(balance)}</b></blockquote>`,
  ];
  if (txs.length) {
    const rows = txs.map((tx) => {
      const sign = tx.amount >= 0 ? '+' : '-';
      return `${TYPE_LABEL[tx.type] || tx.type}: ${sign}${rupiah(Math.abs(tx.amount))} · ${formatDate(tx.created_at)}`;
    });
    lines.push('🧾 <b>5 Mutasi Terakhir</b>', `<blockquote>${rows.join('\n')}</blockquote>`);
  } else {
    lines.push('Belum ada mutasi saldo.');
  }
  const lvl = memberText(user);
  if (lvl) lines.push('', lvl);
  if (config.topupBonusEnabled) {
    lines.push('🎁 Bonus isi saldo aktif untuk nominal tertentu.');
  }
  return lines.join('\n');
}

export async function showBalance(ctx, user) {
  return respondText(ctx, { text: saldoText(user), keyboard: balanceMenuKeyboard({ auto: isQrisActive() }) });
}

export function manualTopupText(topup) {
  const left = minutesLeft(topup.expires_at);
  return [
    `➕ <b>Isi Saldo Manual #${topup.id}</b>`,
    `<blockquote>Nominal saldo: ${rupiah(topup.amount)}\nTransfer tepat: <b>${rupiah(topup.unique_amount)}</b>\n${escapeHtml(manualInfo())}${left !== null ? `\nBatas waktu: ± ${left} menit` : ''}</blockquote>`,
    'Nominal unik dipakai untuk mencocokkan bukti transfer Anda. Setelah transfer tekan <b>Saya Sudah Transfer</b> atau kirim <b>Bukti</b>.',
  ].join('\n');
}

function manualInfo() {
  // Info transfer dari .env, bisa diubah admin di Panel -> Tampilan Toko.
  return getSetting('manual_payment_info', config.manualPaymentInfo) || config.manualPaymentInfo;
}

export async function handleTopupAmount(ctx, user, rawAmount) {
  const amount = Number(String(rawAmount).replace(/[^\d]/g, ''));
  const result = createManualTopup(user, amount);
  if (!result.ok) {
    return respondText(ctx, {
      text: `❌ ${escapeHtml(result.reason)}`,
      keyboard: keyboard([[button('✏️ Nominal Lain', 'bal:custom')], [button('◀️ Kembali', 'bal:menu')]]),
    });
  }
  return respondText(ctx, { text: manualTopupText(result.topup), keyboard: topupPayKeyboard(result.topup.id) });
}

export async function handleBalanceCallback(ctx, session, user, parts) {
  const action = parts[1];
  if (!action || action === 'menu') {
    await answerCb(ctx);
    return showBalance(ctx, user);
  }
  if (action === 'manual') {
    await answerCb(ctx);
    return respondText(ctx, {
      text: `➕ <b>Isi Saldo Manual</b>\n<blockquote>Minimal ${rupiah(config.topupMin)}\nMaksimal ${rupiah(config.topupMax)}</blockquote>Pilih nominal atau ketik nominal lain.`,
      keyboard: topupAmountKeyboard(),
    });
  }
  if (action === 'amt') {
    await answerCb(ctx);
    return handleTopupAmount(ctx, user, parts[2]);
  }
  if (action === 'custom') {
    await answerCb(ctx);
    session.awaiting = 'topup_amount';
    return respondText(ctx, {
      text: `✏️ Ketik nominal isi saldo (angka bulat rupiah).\nMinimal ${rupiah(config.topupMin)}, maksimal ${rupiah(config.topupMax)}.`,
      keyboard: keyboard([[button('❌ Batal', 'bal:menu')]]),
    });
  }
  if (action === 'auto') {
    if (!isQrisActive()) return answerCb(ctx, 'Isi saldo otomatis nonaktif.', true);
    await answerCb(ctx);
    let channels = [];
    try {
      channels = await listPaymentChannels({ force: true });
    } catch (err) {
      return respondText(ctx, {
        text: `❌ Daftar channel pembayaran SekaliPay belum bisa diambil. Coba lagi nanti.`,
        keyboard: keyboard([[button('◀️ Kembali', 'bal:menu')]]),
      });
    }
    if (!channels.length) {
      return respondText(ctx, {
        text: 'Belum ada channel pembayaran yang tersedia di SekaliPay.',
        keyboard: keyboard([[button('◀️ Kembali', 'bal:menu')]]),
      });
    }
    const rows = channels.map((c) => {
      const on = channelIsOn(c);
      const flat = Number(c.fee_flat) || 0;
      const pct = Number(c.fee_percentage) || 0;
      const fee = flat || pct ? ` · biaya ${flat ? rupiah(flat) : ''}${flat && pct ? ' + ' : ''}${pct ? `${pct}%` : ''}` : ' · tanpa biaya';
      return [button(`${on ? '✅' : '⏸'} ${c.name || c.service}${fee}`, `bal:chan:${c.service}`)];
    });
    rows.push([button('◀️ Kembali', 'bal:menu')]);
    return respondText(ctx,
      {
        text: [
          '⚡ <b>Isi Saldo Otomatis</b>',
          '<blockquote>Pilih channel pembayaran dari SekaliPay. Channel bertanda ⏸ sedang sementara tidak tersedia.</blockquote>',
          'Biaya yang tampil hanya perkiraan. Total bayar final mengikuti tagihan dari SekaliPay.',
        ].join('\n'),
        keyboard: keyboard(rows),
      },
    );
  }
  if (action === 'chan') {
    const service = parts.slice(2).join(':');
    let channels = [];
    try {
      channels = await listPaymentChannels();
    } catch (err) {
      return answerCb(ctx, 'Daftar channel belum bisa diambil.', true);
    }
    const channel = channels.find((c) => String(c.service) === service);
    if (!channel) return answerCb(ctx, 'Channel pembayaran tidak ditemukan.', true);
    if (!channelIsOn(channel)) {
      return answerCb(ctx, `${channel.name || channel.service} sedang sementara tidak tersedia. Pilih channel lain.`, true);
    }
    await answerCb(ctx);
    session.topupChannel = service;
    session.awaiting = 'topup_auto_amount';
    const min = Number(channel.minimum) || 0;
    const max = Number(channel.maximum) || 0;
    const lines = [
      `⚡ <b>Isi Saldo Otomatis · ${escapeHtml(channel.name || channel.service)}</b>`,
      `<blockquote>Channel: ${escapeHtml(channel.name || channel.service)} (${escapeHtml(channel.type || '-')})\nMinimal: ${rupiah(min)}\nMaksimal: ${rupiah(max)}\nPerkiraan biaya: ${rupiah(estimateChannelFee(channel, min))} pada nominal minimum</blockquote>`,
      'Ketik nominal yang ingin diisi. Total bayar final mengikuti tagihan dari SekaliPay.',
    ];
    return respondText(ctx, {
      text: lines.join('\n'),
      keyboard: keyboard([[button('❌ Batal', 'bal:menu')]]),
    });
  }
  if (action === 'sent') {
    const topup = getTopup(Number(parts[2]));
    if (!topup || Number(topup.user_id) !== Number(user.id)) return answerCb(ctx, 'Topup tidak ditemukan.', true);
    const marked = markTopupTransfer(topup.id);
    if (!marked.ok) return answerCb(ctx, marked.reason, true);
    await answerCb(ctx, 'Konfirmasi dikirim ke admin.');
    return respondText(ctx, {
      text: `✅ <b>Konfirmasi terkirim</b>\n<blockquote>Topup #${topup.id}\nTransfer: ${rupiah(topup.unique_amount)}</blockquote>Admin akan memeriksa bukti transfer dan menambahkan saldo Anda.`,
      keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (action === 'proof') {
    const topup = getTopup(Number(parts[2]));
    if (!topup || Number(topup.user_id) !== Number(user.id)) return answerCb(ctx, 'Topup tidak ditemukan.', true);
    if (!['awaiting_payment', 'waiting_manual', 'pending'].includes(topup.status)) {
      return answerCb(ctx, `Topup berstatus ${topup.status}.`, true);
    }
    await answerCb(ctx);
    session.awaitingProofTopupId = topup.id;
    return respondText(ctx, {
      text: `📎 Kirim satu foto bukti transfer untuk topup #${topup.id} (${rupiah(topup.unique_amount)}).`,
      keyboard: keyboard([[button('❌ Batal', 'bal:menu')]]),
    });
  }
  if (action === 'cancel') {
    const topup = getTopup(Number(parts[2]));
    await answerCb(ctx);
    if (topup && Number(topup.user_id) === Number(user.id) && ['awaiting_payment', 'waiting_manual', 'pending'].includes(topup.status)) {
      updateTopup(topup.id, { status: 'rejected', note: 'Dibatalkan user' });
    }
    return respondText(ctx, { text: '❌ Permintaan isi saldo dibatalkan.', keyboard: keyboard([[button('💰 Isi Saldo', 'bal:menu')], [button('🏠 Menu Utama', 'm:main')]]) });
  }
  if (action === 'check') {
    const topup = getTopup(Number(parts[2]));
    if (!topup || Number(topup.user_id) !== Number(user.id)) return answerCb(ctx, 'Topup tidak ditemukan.', true);
    await answerCb(ctx, 'Mengecek status...');
    if (!['paid', 'confirmed'].includes(topup.status) && topup.invoice_ref) {
      try {
        await checkTopupPayment(topup);
      } catch {
        /* status belum bisa dicek */
      }
    }
    return showBalance(ctx, user);
  }
  if (action === 'tx') {
    await answerCb(ctx);
    const txs = listTransactions(user.id, 15);
    const rows = txs.map((tx) => {
      const sign = tx.amount >= 0 ? '+' : '-';
      return `${sign}${rupiah(Math.abs(tx.amount))} · ${TYPE_LABEL[tx.type] || tx.type} · ${formatDate(tx.created_at)}${tx.note ? `\n   ${escapeHtml(tx.note)}` : ''}`;
    });
    const topups = listUserTopups(user.id, 5);
    const topupRows = topups.map((tp) => `#${tp.id} ${rupiah(tp.amount)} · ${statusLabel(tp.status)} · ${paymentMethodLabel(tp.method)}`);
    return respondText(ctx, {
      text: [
        '🧾 <b>Mutasi Saldo</b>',
        `<blockquote>${rows.length ? rows.join('\n') : 'Belum ada mutasi.'}</blockquote>`,
        topupRows.length ? `➕ <b>Riwayat Isi Saldo</b>\n<blockquote>${topupRows.join('\n')}</blockquote>` : '',
      ].filter(Boolean).join('\n'),
      keyboard: keyboard([[button('◀️ Kembali', 'bal:menu')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  return answerCb(ctx);
}

export async function handleTopupText(ctx, session, user, text) {
  const mode = session.awaiting;
  session.awaiting = null;
  if (mode === 'topup_amount') return handleTopupAmount(ctx, user, text);
  if (mode === 'topup_auto_amount') {
    const amount = Number(String(text).replace(/[^\d]/g, ''));
    const service = session.topupChannel || null;
    session.topupChannel = null;
    const result = await createTopupInvoice(user, amount, service);
    if (!result.ok) {
      return respondText(ctx, {
        text: `❌ ${escapeHtml(result.reason)}`,
        keyboard: keyboard([[button('📱 Pilih Channel Lagi', 'bal:auto')], [button('◀️ Kembali', 'bal:menu')]]),
      });
    }
    const topup = result.topup;
    const totalBill = Number(topup.unique_amount) || Number(topup.amount) || 0;
    const creditAmount = Number(result.price) || Number(topup.price) || Number(topup.amount) || 0;
    const adminFee = Math.max(0, totalBill - creditAmount);
    const feeInfo = adminFee > 0 ? `Biaya admin: ${rupiah(adminFee)}` : 'Biaya admin: Rp0';
    const payLinks = Array.isArray(result.paymentLinks) && result.paymentLinks.length
      ? result.paymentLinks
      : (result.checkoutUrl || result.paymentLink ? [{ key: 'payment_link', label: 'Link Pembayaran', url: result.checkoutUrl || result.paymentLink }] : []);
    const linkLines = payLinks.map((l) => `🔗 <b>${escapeHtml(l.label)}</b>: <a href="${escapeHtml(l.url)}">${escapeHtml(l.url)}</a>`);
    const lines = [
      `⚡ <b>${result.reused ? 'Tagihan Isi Saldo Berjalan' : 'Isi Saldo Otomatis'} #${topup.id}</b>`,
      `<blockquote>Saldo yang masuk: <b>${rupiah(creditAmount)}</b>\nTotal bayar: <b>${rupiah(totalBill)}</b>\nMetode: ${escapeHtml(result.channelName || topup.channel || 'SekaliPay')}\n${feeInfo}${result.virtualAccount ? `\nNomor Virtual Account: <code>${escapeHtml(result.virtualAccount)}</code>` : ''}\nBatas waktu: ${formatDate(topup.expires_at)}</blockquote>`,
      result.reused ? 'Anda masih punya tagihan berjalan. Selesaikan tagihan ini dulu; bot tidak membuat invoice baru.' : '',
      (result.qrLink || result.qrString)
        ? 'Buka gambar QRIS di atas (ketuk file gambar), lalu scan. Atau bayar lewat link pembayaran di bawah. Nominal QR harus sama dengan Total bayar di atas. Saldo masuk otomatis setelah pembayaran terverifikasi.'
        : result.virtualAccount
          ? 'Bayar ke nomor Virtual Account di atas. Saldo masuk otomatis setelah pembayaran terverifikasi.'
          : linkLines.length
            ? 'Buka tautan pembayaran di bawah, lalu selesaikan pembayaran. Saldo masuk otomatis setelah terverifikasi.'
            : 'Tagihan masih disiapkan oleh SekaliPay. Tekan Cek Status Bayar beberapa saat lagi.',
      ...(linkLines.length ? ['', '<b>Link Pembayaran:</b>', ...linkLines] : []),
    ].join('\n');
    const kbRows = [];
    for (const l of payLinks) kbRows.push([{ text: `🔗 ${l.label}`, url: l.url }]);
    kbRows.push([button('🔄 Cek Status Bayar', `bal:check:${topup.id}`)]);
    kbRows.push([button('🏠 Menu Utama', 'm:main')]);
    const kb = { reply_markup: { inline_keyboard: kbRows } };
    if (result.qrLink || result.qrString) {
      try {
        const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id;
        return await sendQrImage(chatId, result.qrLink || null, result.data, {
          caption: lines,
          parse_mode: 'HTML',
          reply_markup: kb.reply_markup,
        });
      } catch {
        /* kirim teks dengan link */
      }
    }
    return retryNet(() => ctx.reply(lines, { parse_mode: 'HTML', ...kb }));
  }
  return null;
}

/** Foto bukti transfer topup. */
export async function handleTopupPhoto(ctx, session) {
  if (!session.awaitingProofTopupId) return false;
  const topup = getTopup(session.awaitingProofTopupId);
  const fileId = ctx.message?.photo?.[ctx.message.photo.length - 1]?.file_id;
  if (!topup || !fileId) return false;
  session.awaitingProofTopupId = null;
  if (!['awaiting_payment', 'waiting_manual', 'pending'].includes(topup.status)) {
    await ctx.reply(`Topup #${topup.id} sudah berstatus ${topup.status}; bukti tidak disimpan.`);
    return true;
  }
  attachTopupProof(topup.id, fileId);
  markTopupTransfer(topup.id, { forceNotify: true });
  await ctx.reply(`✅ Bukti transfer topup #${topup.id} diterima. Admin akan mengonfirmasi saldo Anda.`);
  return true;
}

export { getUserById };
