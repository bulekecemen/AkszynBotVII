import crypto from 'node:crypto';
import { config, isMerchantEnabled } from './config.js';
import { api } from './api/client.js';
import { merchant, merchantPaymentStatus } from './api/merchant.js';
import { receiptText, checkout } from './services/orders.js';
import { findVariant } from './services/catalog.js';
import { getOrder, isDuplicateWebhook, ordersWithStatus, updateOrder } from './services/store.js';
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
    inline_keyboard: [[{ text: '📄 Detail Pesanan', callback_data: `trx:detail:${refId}`, style: 'success' }]],
  };
}

async function pushToUser(bot, refId, text) {
  const stored = getOrder(refId);
  if (!stored?.chatId) return false;

  if (stored.messageId) {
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
      payload?.data?.item?.order_item_id || payload?.data?.item?.variant_id || '',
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

/* ------------------------------------------------------------------ */
/* Payment gateway merchant (SekaliPay Merchant)                       */
/* ------------------------------------------------------------------ */

// Status resmi gateway: pending, paid, completed (sandbox), canceled, failed.
const PAID_STATUS = new Set(['paid', 'completed']);
const POLLABLE_STATUS = new Set(['pending_payment', 'payment_canceled']);
// Tagihan berlaku 30 menit. Setelah kedaluwarsa, cek berkala masih jalan
// selama 1 jam untuk menangkap pembayaran yang telat dikonfirmasi.
const EXPIRY_GRACE_MS = 60 * 60 * 1000;
const FALLBACK_WINDOW_MS = 90 * 60 * 1000;

// Cegah dua fulfillment untuk satu tagihan (webhook dan cek status bisa bersamaan).
const fulfilling = new Set();

function verifyMerchantSignature(rawBody, received) {
  if (!received || !config.merchantSecretKey) return false;
  const expected = crypto.createHmac('sha256', config.merchantSecretKey).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(received));
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

async function fulfillMerchantOrder(bot, refId) {
  const stored = getOrder(refId);
  if (!stored) {
    await notifyAdmin(`⚠️ <b>Fulfillment</b>\nRef tidak ditemukan: <code>${escapeHtml(refId || '-')}</code>`);
    return;
  }
  if (!POLLABLE_STATUS.has(stored.status)) return;
  if (fulfilling.has(refId)) return;

  fulfilling.add(refId);
  try {
    updateOrder(refId, { status: 'payment_received' });

    const variant = findVariant(stored.variantId);
    if (!variant) {
      updateOrder(refId, { status: 'fulfillment_failed', error: 'variant_not_found' });
      await notifyAdmin(`⚠️ <b>Fulfillment gagal</b>\nRef: <code>${escapeHtml(refId)}</code>\nVarian tidak ditemukan.`);
      if (stored.chatId) {
        await bot.telegram
          .sendMessage(stored.chatId, `❌ Pembayaran diterima, tetapi produk tidak ditemukan.\nRef: <code>${escapeHtml(refId)}</code>`, { parse_mode: 'HTML' })
          .catch(() => {});
      }
      return;
    }

    try {
      const { res, refId: r } = await checkout(variant, stored.flowData || {}, { chatId: stored.chatId, refId });
      const trx = res?.data || {};
      const status = trx.status || 'paid';
      updateOrder(refId, { status, invoice: trx.invoice || stored.invoice, resellerRef: r });

      try {
        const detail = await api.trxDetail(r);
        const text = receiptText(detail, r);
        if (stored.chatId) {
          const markup = { inline_keyboard: [[{ text: '📄 Detail Pesanan', callback_data: `trx:detail:${r}`, style: 'success' }]] };
          if (stored.messageId) {
            await bot.telegram.editMessageText(stored.chatId, stored.messageId, undefined, truncate(text, 3900), {
              parse_mode: 'HTML',
              disable_web_page_preview: true,
              reply_markup: markup,
            }).catch(() => {});
          } else {
            await bot.telegram.sendMessage(stored.chatId, truncate(text, 3900), {
              parse_mode: 'HTML',
              disable_web_page_preview: true,
              reply_markup: markup,
            }).catch(() => {});
          }
        }
      } catch {
        /* detail bisa dibuka lewat tombol */
      }

      await notifyAdmin(`✅ <b>Fulfillment selesai</b>\nRef: <code>${escapeHtml(r)}</code>`);
    } catch (err) {
      updateOrder(refId, { status: 'fulfillment_failed', error: err?.message });
      if (stored.chatId) {
        await bot.telegram
          .sendMessage(
            stored.chatId,
            `❌ Pembayaran diterima, tetapi pesanan gagal diproses.\nRef: <code>${escapeHtml(refId)}</code>\n${escapeHtml(err?.message || '')}`,
            { parse_mode: 'HTML' },
          )
          .catch(() => {});
      }
      await notifyAdmin(`⚠️ <b>Fulfillment gagal</b>\nRef: <code>${escapeHtml(refId)}</code>\n${escapeHtml(err?.message || '')}`);
    }
  } finally {
    fulfilling.delete(refId);
  }
}

/**
 * Cek ulang status pembayaran ke SekaliPay Merchant, lalu proses pesanan
 * bila sudah dibayar. Dipakai tombol Cek Status Bayar dan pemeriksa berkala,
 * sehingga pesanan tetap jalan walau webhook tidak masuk.
 */
export async function checkMerchantPayment(bot, refId) {
  const stored = getOrder(refId);
  if (!stored) return { status: 'not_found' };
  if (!POLLABLE_STATUS.has(stored.status)) return { status: stored.status };
  if (!isMerchantEnabled()) return { status: stored.status, error: 'payment_gateway_off' };

  let res;
  try {
    res = await merchant.paymentStatus(refId);
  } catch (err) {
    updateOrder(refId, { lastPaymentCheck: new Date().toISOString() });
    if (err?.code === 'PAYMENT_NOT_FOUND') {
      return { status: stored.status, gatewayStatus: 'not_found' };
    }
    return { status: stored.status, error: err?.message || 'Gagal cek status pembayaran.' };
  }

  const gatewayStatus = merchantPaymentStatus(res);

  updateOrder(refId, {
    lastPaymentCheck: new Date().toISOString(),
    gatewayStatus: gatewayStatus || null,
  });

  if (PAID_STATUS.has(gatewayStatus)) {
    await fulfillMerchantOrder(bot, refId);
    return { status: getOrder(refId)?.status || 'payment_received', gatewayStatus };
  }

  // canceled = kedaluwarsa tanpa bayar. Status ini bisa kembali jadi paid,
  // jadi pesanan tetap dicek sampai batas waktu pemantauan habis.
  if (gatewayStatus === 'canceled') {
    if (stored.status !== 'payment_canceled') {
      updateOrder(refId, { status: 'payment_canceled' });
      if (stored.chatId) {
        await bot.telegram
          .sendMessage(
            stored.chatId,
            `⌛ Tagihan <code>${escapeHtml(refId)}</code> sudah lewat batas waktu.\nBila Anda telat membayar, pesanan tetap diproses saat pembayaran diterima.`,
            { parse_mode: 'HTML' },
          )
          .catch(() => {});
      }
    }
    return { status: 'payment_canceled', gatewayStatus };
  }

  if (gatewayStatus === 'failed') {
    updateOrder(refId, { status: 'payment_failed' });
    if (stored.chatId) {
      await bot.telegram
        .sendMessage(
          stored.chatId,
          `❌ Pembayaran <code>${escapeHtml(refId)}</code> gagal.\nSilakan buat pesanan baru.`,
          { parse_mode: 'HTML' },
        )
        .catch(() => {});
    }
    return { status: 'payment_failed', gatewayStatus };
  }

  return { status: stored.status, gatewayStatus };
}

/** Batas akhir pemantauan satu tagihan: kedaluwarsa + 1 jam. */
function checkDeadline(order) {
  const expired = order.expiredAt ? new Date(order.expiredAt).getTime() : NaN;
  if (Number.isFinite(expired)) return expired + EXPIRY_GRACE_MS;
  const created = new Date(order.savedAt || order.updatedAt || 0).getTime();
  return Number.isFinite(created) ? created + FALLBACK_WINDOW_MS : 0;
}

/**
 * Pemeriksa berkala untuk tagihan yang belum lunas. Hanya tagihan yang masih
 * dalam masa pemantauan yang dicek, maksimal 5 per putaran (limit gateway
 * 30 permintaan per menit).
 */
export function startPaymentWatcher(bot) {
  if (!isMerchantEnabled()) return null;

  const timer = setInterval(() => {
    const now = Date.now();
    const candidates = [...ordersWithStatus('pending_payment'), ...ordersWithStatus('payment_canceled')];

    const pending = candidates
      .filter((order) => {
        const created = new Date(order.savedAt || order.updatedAt || 0).getTime();
        if (!Number.isFinite(created) || now - created < 60_000) return false;
        if (now >= checkDeadline(order)) return false;
        const lastCheck = new Date(order.lastPaymentCheck || 0).getTime();
        return !Number.isFinite(lastCheck) || now - lastCheck >= 60_000;
      })
      .sort((a, b) => checkDeadline(a) - checkDeadline(b))
      .slice(0, 5);

    for (const order of pending) {
      checkMerchantPayment(bot, order.refId).catch((err) => {
        console.error('[payment-watcher] gagal cek status:', err?.message || err);
      });
    }
  }, config.paymentCheckIntervalMs);
  timer.unref?.();
  return timer;
}

export function createMerchantWebhookHandler(bot) {
  return async function handler(req, res) {
    const raw = req.body;
    const bodyString = Buffer.isBuffer(raw)
      ? raw.toString('utf8')
      : typeof raw === 'string'
        ? raw
        : JSON.stringify(raw || {});

    let payload;
    try {
      payload = JSON.parse(bodyString);
    } catch {
      return res.status(400).json({ error: 'INVALID_JSON' });
    }

    const received = req.get('x-signature');
    if (!verifyMerchantSignature(bodyString, received)) {
      console.warn('[merchant-webhook] signature tidak valid');
      return res.status(401).json({ error: 'INVALID_SIGNATURE' });
    }

    const status = String(payload?.status || '').toLowerCase();
    const refId = payload?.merchant_ref_id;

    if (PAID_STATUS.has(status)) {
      res.json({ status: 'ok' });
      if (refId) {
        fulfillMerchantOrder(bot, refId).catch(async (err) => {
          console.error('[merchant-webhook] fulfillment gagal:', err);
          await notifyAdmin(`⚠️ <b>Webhook merchant gagal</b>\n${escapeHtml(err?.message || '')}`);
        });
      }
      return;
    }

    return res.json({ status: 'ignored' });
  };
}
