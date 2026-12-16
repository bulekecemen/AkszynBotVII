// Uji asap alur inti (DB, order, saldo, hold modal, refund, struk teks).
process.env.BOT_TOKEN = '123:smoke';
process.env.SEKALIPAY_API_KEY = 'smoke-key';
process.env.ADMIN_IDS = '111';
process.env.OWNER_IDS = '111';
process.env.ADMIN_GROUP_ID = '111';
process.env.DB_PATH = 'data/smoke.db';
process.env.DRY_RUN = 'true';
process.env.RECEIPT_IMAGE_ENABLED = 'true';

import fs from 'node:fs';
for (const f of ['data/smoke.db', 'data/smoke.db-wal', 'data/smoke.db-shm']) fs.rmSync(f, { force: true });

const { getDb, closeDb } = await import('../src/db/index.js');
const { ensureCategory, upsertProviderService, getServiceRow, rowToVariant } = await import('../src/db/catalog.js');
const { ensureUser, getUserById } = await import('../src/db/users.js');
const { creditBalance, debitBalance, getBalance, listTransactions } = await import('../src/db/balance.js');
const { updateOrder } = await import('../src/db/orders.js');
const { createOrderForFlow, payOrderWithBalance, startManualPayment, markOrderPaidByUser, confirmManualOrder, failOrder, refundOrderToBalance, getOrder } = await import('../src/services/orders.js');
const { recordSnapshot, depositSummary } = await import('../src/services/deposit.js');
const { reservedTotal } = await import('../src/db/deposit.js');
const { receiptText, renderReceiptImage } = await import('../src/services/receipt.js');
const { createBot } = await import('../src/bot.js');
const { createExpressApp } = await import('../src/webhook.js');

getDb();
const catId = ensureCategory({ key: 'game', name: '🎮 GAME', icon: '💎', sortOrder: 1 });
upsertProviderService({
  id: 999, categoryId: catId, providerCode: '999', name: '12 Diamonds', productName: 'Mobile Legends', unit: 'diamond',
  costAmount: 7000, sellAmount: 8000, minQty: 1, maxQty: 100, stockStatus: 'ready', stock: 50, active: true,
  meta: { categoryKey: 'game', orderProcess: 'auto', listed: true, providerMeta: { openDenom: false }, requiredFields: [], validation: { available: false, requiresZoneId: false, fields: [] } },
});
const service = rowToVariant(getServiceRow(999));
if (!service) throw new Error('service tidak terbaca dari DB');

const user = ensureUser({ id: 111, username: 'tester', first_name: 'Tester' });
recordSnapshot(100000, { type: 'smoke' });
creditBalance(user.id, 20000, 'topup_manual', { note: 'smoke topup' });

// 1) Order bayar saldo + DRY_RUN -> completed, profit dihitung saat completed.
const order1 = createOrderForFlow({ user, service, flowData: { quantity: 1, note: '12345678', zone_id: '9876' } });
const pay1 = await payOrderWithBalance(order1.id, user);
const done1 = getOrder(order1.id);
console.log('order1', pay1.ok, done1.status, 'profit', done1.profit, 'saldo', getBalance(user.id), 'hold', reservedTotal());
if (!pay1.ok || done1.status !== 'completed' || done1.profit !== 1000) throw new Error('alur saldo gagal');
if (done1.receipt_file_id) throw new Error('dry run tidak boleh mengirim struk ke telegram');

// 2) Order transfer manual -> konfirmasi admin -> completed.
const order2 = createOrderForFlow({ user, service, flowData: { quantity: 1, note: '22222222', zone_id: '1111' } });
const manual = startManualPayment(order2.id);
if (!manual.unique_amount || manual.unique_amount <= manual.sell_amount) throw new Error('nominal unik tidak dibuat');
await markOrderPaidByUser(order2.id, user.id);
const conf = await confirmManualOrder(111, order2.id);
console.log('order2', conf.ok, getOrder(order2.id).status);
if (!conf.ok || getOrder(order2.id).status !== 'completed') throw new Error('alur transfer manual gagal');

// 3) Order gagal -> mutasi ke saldo (refund_balance), tanpa saldo minus.
const order3 = createOrderForFlow({ user, service, flowData: { quantity: 1, note: '33333333' } });
// Simulasikan order sudah dibayar saldo dan sedang dikirim ke provider (tanpa DRY_RUN selesai instan).
debitBalance(user.id, order3.sell_amount, 'deduct', { orderId: order3.code });
updateOrder(order3.id, { status: 'awaiting_provider', payment_method: 'balance', paid_at: new Date().toISOString() });
const afterPay = getBalance(user.id);
await failOrder(order3.id, 'Stok provider habis');
const refund = await refundOrderToBalance(111, order3.id);
console.log('order3', getOrder(order3.id).status, 'refund', refund.ok, 'saldo', getBalance(user.id));
if (!refund.ok || getOrder(order3.id).status !== 'refunded_to_balance') throw new Error('mutasi ke saldo gagal');
if (getBalance(user.id) !== afterPay + 8000) throw new Error('saldo refund tidak cocok');
if (listTransactions(user.id, 10).every((t) => t.type !== 'refund_balance')) throw new Error('mutasi refund_balance tidak tercatat');

// 4) Struk teks blockquote.
const txt = receiptText(getOrder(order1.id), { forAdmin: true });
if (!txt.includes('<blockquote>') || !txt.includes('Modal:')) throw new Error('struk teks salah');

// 5) Bot & express app bisa dibuat tanpa koneksi Telegram.
const bot = createBot();
const app = createExpressApp(bot);
if (!app || typeof app !== 'function') throw new Error('express app gagal dibuat');

// 6) Deposit summary.
const dep = depositSummary();
console.log('deposit', dep.balance, dep.reserved, dep.available);

closeDb();
console.log('SMOKE OK');
