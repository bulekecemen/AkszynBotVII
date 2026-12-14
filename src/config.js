import 'dotenv/config';

function num(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export const config = {
  botToken: (process.env.BOT_TOKEN || '').trim(),
  storeName: (process.env.STORE_NAME || 'Telgaram Store').trim(),
  apiKey: (process.env.SEKALIPAY_API_KEY || '').trim(),
  baseUrl: (process.env.SEKALIPAY_BASE_URL || 'https://sekalipay.com/api').replace(/\/+$/, ''),
  webhookSecret: (process.env.SEKALIPAY_WEBHOOK_SECRET || '').trim(),
  adminChatId: (process.env.ADMIN_CHAT_ID || '').trim(),
  port: num(process.env.PORT, 3000),
  publicUrl: (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
  markupPercent: num(process.env.MARKUP_PERCENT, 0),
  pageSize: Math.max(1, Math.min(10, num(process.env.PAGE_SIZE, 8))),
  syncIntervalMs: Math.max(60_000, num(process.env.CATALOG_SYNC_INTERVAL_MS, 600_000)),
  merchantApiKey: (process.env.MERCHANT_API_KEY || process.env.SEKALIPAY_API_KEY || '').trim(),
  merchantSecretKey: (process.env.MERCHANT_SECRET_KEY || process.env.SEKALIPAY_MERCHANT_SECRET_KEY || '').trim(),
  merchantBaseUrl: (process.env.MERCHANT_BASE_URL || 'https://sekalipay.com/api/v1/gateway').replace(/\/+$/, ''),
  paymentCheckIntervalMs: Math.max(30_000, num(process.env.PAYMENT_CHECK_INTERVAL_MS, 120_000)),
};

export function isMerchantEnabled() {
  return Boolean(config.merchantApiKey && config.merchantSecretKey);
}

export function isAdmin(chatId) {
  return Boolean(config.adminChatId) && String(chatId) === config.adminChatId;
}
