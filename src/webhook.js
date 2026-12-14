import crypto from 'node:crypto';
import { config } from './config.js';
import { api } from './api/client.js';
import { receiptText } from './services/orders.js';
import { getOrder, isDuplicateWebhook, updateOrder } from './services/store.js';
import { notifyAdmin } from './services/notify.js';
import { escapeHtml, statusLabel, truncate } from './utils/format.js';

function signatureStatus(event, payload) {
  if (event === 'order.item.sent') return 'item.sent';
  if (event === 'webhook.test') return 'test';
  return payload?.data?.status || '';
}

function verifySignature(payload, received) {
  if (!received || !config.webhookSecret) return false;
  const event = payload.event || '';
  const raw = [
    payload?.data?.ref_id || '',
    payload?.data?.invoice || '',
    signatureStatus(event, payload),
    config.webhookSecret,
  ].join(':');

  const expected = crypto.createHash('sha256').update(raw).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(received));
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

function detailKeyboard(refId) {
  return {
    inline_keyboard: [[{ text: '📄 Detail Pesanan', callback_data: `trx:detail:${refId}` }]],
  };
}

async function pushToUser(bot, refId, text, keyboard = true) {
  const stored = getOrder(refId);
  if (!stored?.chatId) return false;

  if (stored.messageId && keyboard) {
    try {
      await bot.telegram.editMessageText(stored.chatId, stored.messageId, undefined, truncate(text, 3900), {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: detailKeyboard(refId),
      });
      return true;
    } catch (err) {
      if (/message is not modified/i.test(err?.description || '')) return true;
    }
  }

  try {
    await bot.telegram.sendMessage(stored.chatId, truncate(text, 3900), {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      reply_markup: detailKeyboard(refId),
    });
    return true;
  } catch (err) {
    console.error('[webhook] gagal kirim ke pembeli:', err.message);
    return false;
  }
}

async function refreshOrder(bot, refId, note = '') {
  const stored = getOrder(refId);
  if (!stored) return;
  try {
    const detail = await api.trxDetail(refId);
    const text = `${receiptText(detail, refId)}${note ? `\n\n${note}` : ''}`;
    await pushToUser(bot, refId, text);
    updateOrder(refId, { status: detail?.data?.status || stored.status });
  } catch (err) {
    console.error('[webhook] gagal ambil detail transaksi:', err.message);
  }
}

async function handleItemSent(bot, payload) {
  const refId = payload?.data?.ref_id;
  const item = payload?.data?.item || {};
  const licenses = Array.isArray(item.licenses) ? item.licenses : [];

  const lines = [
    '📦 <b>Item pesanan Anda sudah dikirim</b>',
    '',
    `Ref: <code>${escapeHtml(refId || '-')}</code>`,
    `<b>${escapeHtml(item.product_name || '')}</b>${
      item.variant_name ? ` — ${escapeHtml(item.variant_name)}` : ''
    }`,
    `Status transaksi: ${statusLabel(payload?.data?.transaction_status)}`,
    '',
  ];

  licenses.forEach((license, index) => {
    lines.push(`${index + 1}. <code>${escapeHtml(license.product_license || '-')}</code>`);
    if (license.note) lines.push(`   ${escapeHtml(license.note)}`);
  });

  if (!licenses.length && item.seller_note) lines.push(escapeHtml(item.seller_note));
  if (item.seller_note && licenses.length) lines.push('', `Catatan: ${escapeHtml(item.seller_note)}`);

  const stored = getOrder(refId);
  if (stored?.chatId) {
    await bot.telegram
      .sendMessage(stored.chatId, truncate(lines.join('\n'), 3900), {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        reply_markup: detailKeyboard(refId),
      })
      .catch((err) => console.error('[webhook] kirim item manual gagal:', err.message));
  }

  await notifyAdmin(`📦 <b>Item manual terkirim</b>\nRef: <code>${escapeHtml(refId || '-')}</code>`);
}

async function processEvent(bot, event, payload) {
  const refId = payload?.data?.ref_id;

  if (event === 'webhook.test') {
    await notifyAdmin('✅ <b>Webhook test</b> dari SekaliPay diterima. Konfigurasi berhasil.');
    return;
  }

  if (!refId) {
    await notifyAdmin(`⚠️ Webhook tanpa ref_id: ${escapeHtml(event)}`);
    return;
  }

  updateOrder(refId, { status: payload?.data?.status || undefined });

  if (event === 'order.paid') {
    await refreshOrder(bot, refId, '💳 Pembayaran diterima. Pesanan sedang diproses.');
    await notifyAdmin(`💳 <b>Pembayaran diterima</b>\nRef: <code>${escapeHtml(refId)}</code>`);
    return;
  }

  if (event === 'order.completed') {
    await refreshOrder(bot, refId, '✅ Pesanan selesai.');
    await notifyAdmin(`✅ <b>Pesanan selesai</b>\nRef: <code>${escapeHtml(refId)}</code>`);
    return;
  }

  if (event === 'order.canceled') {
    await refreshOrder(bot, refId, '🚫 Pesanan dibatalkan. Saldo dikembalikan otomatis bila sudah dibayar.');
    await notifyAdmin(`🚫 <b>Pesanan dibatalkan</b>\nRef: <code>${escapeHtml(refId)}</code>`);
    return;
  }

  if (event === 'order.item.sent') {
    await handleItemSent(bot, payload);
    return;
  }

  await notifyAdmin(`ℹ️ Event webhook tidak dikenal: ${escapeHtml(event)}`);
}

export function createWebhookHandler(bot) {
  return async function handler(req, res) {
    if (!config.webhookSecret) {
      console.error('[webhook] SEKALIPAY_WEBHOOK_SECRET belum diatur, callback ditolak.');
      return res.status(503).json({ error: 'WEBHOOK_SECRET_NOT_SET' });
    }

    const payload = req.body || {};
    const received = req.get('x-signature');

    if (!verifySignature(payload, received)) {
      console.warn('[webhook] signature tidak valid');
      return res.status(401).json({ error: 'INVALID_SIGNATURE' });
    }

    const event = payload.event || '';
    const dedupKey = [
      event,
      payload?.data?.ref_id || '',
      payload?.data?.invoice || '',
      payload?.data?.item?.variant_id || '',
      payload?.data?.status || payload?.data?.item?.status || '',
    ].join(':');

    if (isDuplicateWebhook(dedupKey)) {
      return res.json({ status: 'duplicate' });
    }

    // Balas 2xx lebih dulu, proses sisanya async.
    res.json({ status: 'ok' });

    processEvent(bot, event, payload).catch(async (err) => {
      console.error('[webhook] proses gagal:', err);
      await notifyAdmin(`⚠️ <b>Webhook gagal diproses</b>\nEvent: ${escapeHtml(event)}\n${escapeHtml(err.message || '')}`);
    });
  };
}
