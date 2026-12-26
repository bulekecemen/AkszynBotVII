import crypto from 'node:crypto';
import express from 'express';
import { config, isAutoTopupEnabled } from './config.js';
import { api } from './api/client.js';
import { applyProviderEvent } from './services/orders.js';
import { handleQrisCallback, payOrderFromQrisInvoice } from './services/gateway/qris.js';
import { creditAutoTopup } from './services/topup.js';
import { getSmmAutoPaymentByRef } from './db/smmAutoPayments.js';
import { paySmmFromInvoiceRef } from './services/smmAutoPay.js';
import { getOrderByInvoiceRef } from './db/orders.js';
import { logProviderEvent } from './db/provider.js';
import { catalogStatus } from './services/catalog.js';
import { getDb } from './db/index.js';
import { notifyAdmin } from './services/notify.js';
import { escapeHtml } from './ui/format.js';

const processed = new Set();

function signatureStatus(event, payload) {
  if (event === 'order.item.sent') return 'item.sent';
  if (event === 'webhook.test') return 'test';
  return payload?.data?.status || '';
}

function verifyProviderSignature(payload, received) {
  if (!received || !config.sekalipayWebhookSecret) return false;
  const event = payload.event || '';
  const raw = [
    payload?.data?.ref_id || '',
    payload?.data?.invoice || '',
    signatureStatus(event, payload),
    config.sekalipayWebhookSecret,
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

function dedupeKey(event, payload) {
  return [
    event,
    payload?.data?.ref_id || '',
    payload?.data?.invoice || '',
    payload?.data?.item?.order_item_id || payload?.data?.item?.variant_id || '',
    payload?.data?.status || payload?.data?.item?.status || '',
  ].join(':');
}

async function processProviderEvent(event, payload) {
  if (event === 'webhook.test') {
    await notifyAdmin('✅ <b>Webhook test</b> dari SekaliPay diterima. Konfigurasi berhasil.');
    return;
  }
  // Callback pembayaran QRIS SekaliPay (isi saldo / invoice order).
  const pdata = payload?.data || {};
  const paidStatus = ['paid', 'completed', 'success', 'settled'].includes(String(pdata.status || '').toLowerCase());
  if (paidStatus || ['order.paid', 'order.completed'].includes(event)) {
    const ref = pdata.ref_id || pdata.invoice;
    if (ref) {
      const credited = creditAutoTopup(ref, Number(pdata.amount) || 0, 'Webhook QRIS SekaliPay');
      if (credited.ok || credited.reason === 'Invoice sudah dikreditkan.') return;
      // Tagihan pembayaran otomatis Jasa sosmed: jalankan order setelah terbayar.
      if (getSmmAutoPaymentByRef(ref)) {
        await paySmmFromInvoiceRef(ref, 'Webhook QRIS SekaliPay');
        return;
      }
      const qrisOrder = getOrderByInvoiceRef(ref);
      if (qrisOrder && qrisOrder.payment_method === 'qris' && ['waiting_payment', 'awaiting_payment', 'draft', 'expired'].includes(qrisOrder.status)) {
        await payOrderFromQrisInvoice(ref, 'Webhook QRIS SekaliPay');
        return;
      }
    }
  }
  const result = await applyProviderEvent(event, payload);
  if (!result?.order) {
    await notifyAdmin(`⚠️ <b>Webhook SekaliPay</b>\nEvent: ${escapeHtml(event)}\nRef tidak cocok dengan order mana pun: <code>${escapeHtml(payload?.data?.ref_id || payload?.data?.invoice || '-')}</code>`);
    return;
  }
  const order = result.order;
  if (event === 'order.completed' || order.status === 'completed') {
    await notifyAdmin(`✅ <b>Pesanan selesai</b>\n<blockquote>Order: #${order.id} (${escapeHtml(order.code)})\nLayanan: ${escapeHtml(order.service_name)}\nHarga Jual: ${order.sell_amount}\nRef: <code>${escapeHtml(order.provider_ref || '-')}</code></blockquote>`);
  } else if (order.status === 'failed') {
    await notifyAdmin(`⚠️ <b>Pesanan gagal</b>\nOrder #${order.id} (${escapeHtml(order.code)})\n${escapeHtml(order.error || '')}`);
  } else if (event === 'order.paid') {
    await notifyAdmin(`💳 <b>Pembayaran provider diterima</b>\nRef: <code>${escapeHtml(payload?.data?.ref_id || order.code)}</code>`);
  }
}

export function createProviderWebhookHandler() {
  return async (req, res) => {
    if (!config.sekalipayWebhookSecret) {
      console.error('[webhook] SEKALIPAY_WEBHOOK_SECRET belum diatur, callback ditolak.');
      return res.status(503).json({ error: 'WEBHOOK_SECRET_NOT_SET' });
    }
    const payload = req.body || {};
    const raw = req.rawBody || JSON.stringify(payload);
    const received = req.get('x-signature');
    if (!verifyProviderSignature(payload, received)) {
      console.warn('[webhook] signature tidak valid');
      logProviderEvent(payload?.event || 'unknown', raw, false);
      return res.status(401).json({ error: 'INVALID_SIGNATURE' });
    }
    const event = payload.event || '';
    logProviderEvent(event, raw, true);
    const key = dedupeKey(event, payload);
    if (processed.has(key)) return res.json({ status: 'duplicate' });
    processed.add(key);
    if (processed.size > 5000) processed.delete(processed.values().next().value);
    res.json({ status: 'ok' });
    processProviderEvent(event, payload).catch(async (err) => {
      // Lepas kunci dedupe agar event yang sama bisa diproses ulang bila dikirim lagi.
      processed.delete(key);
      console.error('[webhook] proses gagal:', err);
      await notifyAdmin(`⚠️ <b>Webhook gagal diproses</b>\nEvent: ${escapeHtml(event)}\n${escapeHtml(err.message || '')}`);
    });
    return undefined;
  };
}

export function createExpressApp(bot) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (req, res) => {
    const db = getDb();
    const status = catalogStatus();
    res.json({
      ok: true,
      store: config.storeName,
      mode: config.webhookUrl ? 'webhook' : 'polling',
      dryRun: config.dryRun,
      maintenance: config.maintenanceMode,
      catalog: { variants: status.count, total: status.total, syncedAt: status.syncedAt, lastError: status.lastError },
      users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
      orders: db.prepare('SELECT COUNT(*) AS n FROM skp_orders').get().n,
      apiKeyConfigured: Boolean(config.sekalipayApiKey),
      webhookSecretConfigured: Boolean(config.sekalipayWebhookSecret),
      adminGroupConfigured: Boolean(config.adminGroupId),
      autoTopup: isAutoTopupEnabled(),
    });
  });

  app.get('/', (req, res) => {
    const status = catalogStatus();
    res.type('html').send(`<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(config.storeName)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.5;color:#111}code{background:#f3f4f6;padding:2px 6px;border-radius:4px}</style>
</head><body>
<h1>🤖 ${escapeHtml(config.storeName)} — Bot Telegram</h1>
<p>Bot berjalan. Buka Telegram dan kirim <code>/start</code> ke bot.</p>
<ul>
  <li>Layanan aktif: <b>${status.count}</b> / ${status.total}</li>
  <li>Sync terakhir: ${status.syncedAt ? new Date(status.syncedAt).toLocaleString('id-ID') : '-'}</li>
  <li>Webhook SekaliPay: <code>POST /sekalipay/webhook</code></li>
  <li>Callback QRIS otomatis: <code>POST /payment/qris/callback</code></li>
</ul>
</body></html>`);
  });

  app.post(
    '/sekalipay/webhook',
    express.json({
      limit: '1mb',
      verify: (req, res, buf) => {
        req.rawBody = buf.toString('utf8');
      },
    }),
    createProviderWebhookHandler(),
  );

  app.post('/payment/qris/callback', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
    try {
      const result = await handleQrisCallback(req.body, req.get('x-signature') || req.get('x-callback-signature'));
      res.status(result.status).json(result.body);
    } catch (err) {
      console.error('[qris] callback error:', err.message);
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  // Mode webhook Telegram: path rahasia berisi hash secret.
  if (config.webhookUrl) {
    const secretPath = crypto
      .createHash('sha256')
      .update(`${config.webhookSecret || config.botToken}:telegram`)
      .digest('hex')
      .slice(0, 32);
    app.use(`/telegram/webhook/${secretPath}`, bot.webhookCallback(`/telegram/webhook/${secretPath}`));
    app.locals.telegramWebhookPath = `/telegram/webhook/${secretPath}`;
  }

  app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' }));
  return app;
}

export { api };
