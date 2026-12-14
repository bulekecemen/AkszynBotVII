import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
import express from 'express';
import { config } from './config.js';
import { createBot } from './bot/index.js';
import { createWebhookHandler, createMerchantWebhookHandler, startPaymentWatcher } from './webhook.js';
import { catalogStatus, counts, startCatalogSync, syncCatalog } from './services/catalog.js';
import { applySettings } from './services/settings.js';

// Pengaturan dari panel admin bot menimpa nilai .env sebelum bot dibuat.
applySettings();

const bot = createBot();
const app = express();
app.disable('x-powered-by');

app.get('/health', (req, res) => {
  const status = catalogStatus();
  res.json({
    ok: true,
    store: config.storeName,
    catalog: {
      variants: status.count,
      syncedAt: status.syncedAt,
      lastError: status.lastError,
    },
    apiKeyConfigured: Boolean(config.apiKey),
    webhookSecretConfigured: Boolean(config.webhookSecret),
    adminChatConfigured: Boolean(config.adminChatId),
  });
});

app.get('/', (req, res) => {
  const status = catalogStatus();
  res.type('html').send(`<!doctype html>
<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${config.storeName}</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;line-height:1.5;color:#111}h1{font-size:22px}code{background:#f3f4f6;padding:2px 6px;border-radius:4px}</style>
</head><body>
<h1>🤖 ${config.storeName} — Bot Telegram</h1>
<p>Bot berjalan. Buka Telegram dan kirim <code>/start</code> ke bot.</p>
<ul>
  <li>Varian katalog: <b>${status.count}</b></li>
  <li>Total per kategori: <code>${JSON.stringify(counts())}</code></li>
  <li>Sync terakhir: ${status.syncedAt ? new Date(status.syncedAt).toLocaleString('id-ID') : '-'}</li>
  <li>Webhook SekaliPay: <code>POST /sekalipay/webhook</code></li>
</ul>
</body></html>`);
});

app.post('/sekalipay/webhook', express.json({ limit: '1mb' }), createWebhookHandler(bot));
app.post(
  '/sekalipay/merchant/webhook',
  express.raw({ type: 'application/json', limit: '1mb' }),
  createMerchantWebhookHandler(bot),
);

app.use((req, res) => res.status(404).json({ error: 'NOT_FOUND' }));

const server = app.listen(config.port, '0.0.0.0', () => {
  console.log(`[server] ${config.storeName} listening on :${config.port}`);
  if (config.publicUrl) {
    console.log(`[server] set callback_url SekaliPay ke ${config.publicUrl}/sekalipay/webhook`);
  }
});

if (!config.apiKey) {
  console.error('[config] SEKALIPAY_API_KEY kosong. Isi .env sebelum memakai bot.');
}

startCatalogSync(() => {
  const status = catalogStatus();
  console.log(`[catalog] siap: ${status.count} varian`);
});

if (config.botToken) {
  syncCatalog({ delta: false })
    .then(() => {
      if (!counts().semua) console.warn('[catalog] katalog kosong. Cek API key / IP whitelist.');
    })
    .catch((err) => console.error('[catalog] sync awal gagal:', err.code || err.message));

  bot
    .launch({ dropPendingUpdates: true })
    .then(() => {
      console.log('[bot] polling aktif');
      if (startPaymentWatcher(bot)) {
        console.log(`[payment] cek status tagihan tiap ${Math.round(config.paymentCheckIntervalMs / 1000)} detik`);
      }
      bot.telegram
        .setMyCommands([
          { command: 'start', description: 'Katalog produk' },
          { command: 'menu', description: 'Menu utama' },
          { command: 'saldo', description: 'Isi saldo' },
          { command: 'pesanan', description: 'Pesanan saya' },
        ])
        .catch(() => {});
    })
    .catch((err) => console.error('[bot] gagal start polling:', err.message));
} else {
  console.error('[bot] BOT_TOKEN kosong. Isi .env lalu jalankan ulang. Server webhook tetap jalan.');
}

async function shutdown(signal) {
  console.log(`[server] ${signal} diterima, berhenti...`);
  try {
    bot.stop(signal);
  } catch {
    /* bot tidak berjalan */
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
