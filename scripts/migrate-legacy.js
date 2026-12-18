// Migrasi data bot lama (JSON) ke SQLite. Jalankan SEBELUM bot lama dimatikan:
//   node scripts/migrate-legacy.js [folder-data]
// Sumber: data/users.json, data/orders.json, data/settings.json
// Aman diulang: user berdasarkan telegram_id, order berdasarkan kode (refId lama).
import fs from 'node:fs';
import path from 'node:path';
import { getDb, tx, nowIso } from '../src/db/index.js';
import { setSetting } from '../src/db/settings.js';

const dir = path.resolve(process.argv[2] || 'data');

function readJson(name, fallback = {}) {
  try {
    const raw = fs.readFileSync(path.join(dir, name), 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

const users = readJson('users.json', {});
const orders = readJson('orders.json', {});
const settings = readJson('settings.json', {});
const db = getDb();
let userCount = 0;
let orderCount = 0;
let skipped = 0;

const STATUS_MAP = {
  completed: 'completed',
  success: 'completed',
  paid: 'completed',
  processing: 'processing',
  pending_payment: 'waiting_payment',
  payment_received: 'awaiting_provider',
  failed: 'failed',
  fulfillment_failed: 'failed',
  canceled: 'cancelled',
  expired: 'expired',
};

tx(() => {
  // 1) User / member
  for (const [telegramId, entry] of Object.entries(users || {})) {
    if (!/^\d+$/.test(String(telegramId))) continue;
    const exists = db.prepare('SELECT id FROM users WHERE telegram_id = ?').get(Number(telegramId));
    if (exists) continue;
    db.prepare('INSERT INTO users (telegram_id, username, first_name, balance, created_at) VALUES (?, ?, ?, 0, ?)').run(
      Number(telegramId),
      entry?.username || null,
      entry?.firstName || entry?.first_name || null,
      entry?.firstSeen || nowIso(),
    );
    userCount += 1;
  }

  // 2) Order lama
  for (const [refId, order] of Object.entries(orders || {})) {
    if (!order || typeof order !== 'object') continue;
    const code = String(refId).slice(0, 100);
    if (db.prepare('SELECT id FROM skp_orders WHERE code = ?').get(code)) {
      skipped += 1;
      continue;
    }
    const chatId = order.chatId || order.chat_id || null;
    let userId = null;
    if (chatId && /^\d+$/.test(String(chatId))) {
      let user = db.prepare('SELECT id FROM users WHERE telegram_id = ?').get(Number(chatId));
      if (!user) {
        const info = db.prepare('INSERT INTO users (telegram_id, username, first_name, balance, created_at) VALUES (?, ?, ?, 0, ?)').run(Number(chatId), null, 'User Lama', order.savedAt || nowIso());
        user = { id: info.lastInsertRowid };
        userCount += 1;
      }
      userId = user.id;
    }
    if (!userId) {
      skipped += 1;
      continue;
    }
    const flow = order.flowData || order.flow_data || {};
    const parts = [];
    if (flow.note) parts.push(flow.note);
    if (flow.target) parts.push(flow.target);
    if (flow.zone_id) parts.push(`Zone ${flow.zone_id}`);
    const destination = parts.join(' · ') || '-';
    const status = STATUS_MAP[String(order.status || '').toLowerCase()] || 'cancelled';
    const amount = Number(order.amount ?? order.total ?? order.price ?? order.sellAmount ?? 0) || 0;
    const qty = Number(order.qty ?? flow.quantity ?? 1) || 1;
    const created = order.savedAt || order.created_at || nowIso();
    db.prepare(
      `INSERT INTO skp_orders (code, user_id, service_id, service_name, destination, qty, sell_amount, cost_amount, profit,
        payment_method, status, provider_ref, note, chat_id, flow_data, created_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, 'legacy', ?, ?, 'Migrasi bot lama', ?, ?, ?, ?, ?)`,
    ).run(
      code,
      userId,
      order.variantId || order.serviceId || null,
      order.serviceName || order.variantName || `Layanan #${order.variantId || '-'}`,
      destination,
      qty,
      amount,
      status,
      order.invoice || order.resellerRef || null,
      chatId ? Number(chatId) : null,
      JSON.stringify(flow),
      created,
      order.updatedAt || created,
      status === 'completed' ? order.updatedAt || created : null,
    );
    orderCount += 1;
  }
});

// 3) Pengaturan lama -> settings
if (typeof settings.markupPercent === 'number' && settings.markupPercent > 0) {
  setSetting('markup_mode', 'percent');
  setSetting('markup_value', settings.markupPercent);
}
const map = {
  storeName: 'store_name',
  bannerText: 'banner_text',
  storeDescription: 'store_about',
  announcement: 'announcement',
  supportContact: 'support_contact',
};
for (const [from, to] of Object.entries(map)) {
  if (typeof settings[from] === 'string' && settings[from].trim()) setSetting(to, settings[from].trim());
}
if (typeof settings.bannerEnabled === 'boolean') setSetting('banner_active', settings.bannerEnabled ? '1' : '0');
if (typeof settings.bannerPhoto === 'string' && settings.bannerPhoto.trim()) setSetting('menu_photo_file_id', settings.bannerPhoto.trim());

console.log(`[migrasi] selesai: ${userCount} user baru, ${orderCount} order dipindahkan, ${skipped} dilewati.`);
console.log('[migrasi] periksa kembali laporan & saldo; catatan: modal/laba order lama tidak tersedia (0).');
