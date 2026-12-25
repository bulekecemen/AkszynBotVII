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
const { createOrderForFlow, payOrderWithBalance, startManualPayment, markOrderPaidByUser, confirmManualOrder, failOrder, refundOrderToBalance, getOrder, processOrder, processWaitingBalanceOrders, finalizeRustJobs } = await import('../src/services/orders.js');
const { config } = await import('../src/config.js');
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

// 4b) Mode Rust worker: saldo kurang -> submit_failed -> retry otomatis dengan ref_id sama.
const order4 = createOrderForFlow({ user, service, flowData: { quantity: 1, note: '44444444' } });
debitBalance(user.id, order4.sell_amount, 'deduct', { orderId: order4.code });
updateOrder(order4.id, { status: 'awaiting_provider', payment_method: 'balance', paid_at: new Date().toISOString() });
const oldDry = config.dryRun;
const oldRust = config.useRustWorker;
config.dryRun = false;
config.useRustWorker = true;
try {
  await processOrder(order4.id);
  const job4 = getDb().prepare('SELECT * FROM provider_jobs WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(order4.code);
  if (!job4 || job4.status !== 'pending' || job4.order_id !== order4.code) throw new Error('job rust tidak dibuat');
  if (getOrder(order4.id).status !== 'processing') throw new Error('order rust tidak masuk processing');
  // Simulasikan worker Rust menandai saldo reseller kurang.
  getDb()
    .prepare("UPDATE provider_jobs SET status='waiting_balance', attempts=0, last_error=? WHERE id=?")
    .run('HTTP 400: BALANCE_IS_INSUFFICIENT: saldo kurang', job4.id);
  await finalizeRustJobs();
  if (getOrder(order4.id).status !== 'submit_failed') throw new Error('order rust tidak masuk submit_failed');
  if (getOrder(order4.id).provider_status !== 'submit_failed') throw new Error('provider_status rust bukan submit_failed');
  // Sweep 60 dtk: job dikembalikan ke pending, order tetap submit_failed, ref_id sama.
  await processWaitingBalanceOrders();
  const job4b = getDb().prepare('SELECT * FROM provider_jobs WHERE id = ?').get(job4.id);
  if (job4b.status !== 'pending' || job4b.attempts !== 0) throw new Error('retry rust tidak mengembalikan job ke pending');
  if (job4b.order_id !== order4.code) throw new Error('ref_id retry rust berubah');
  if (getOrder(order4.id).status !== 'submit_failed') throw new Error('retry rust mengubah status order');
  // Worker berhasil: job done -> order selesai.
  getDb().prepare("UPDATE provider_jobs SET status='done', provider_ref=?, last_error=NULL WHERE id=?").run(order4.code, job4.id);
  await finalizeRustJobs();
  const done4 = getOrder(order4.id);
  console.log('order4', done4.status, 'job', job4b.status, 'ref', job4b.order_id === order4.code);
  if (done4.status !== 'completed' || done4.profit !== 1000) throw new Error('order rust tidak selesai setelah job done');
} finally {
  config.dryRun = oldDry;
  config.useRustWorker = oldRust;
}

// 4d) Mode Rust worker: job done lama tidak boleh menghalangi job baru (order tidak stuck).
const order5 = createOrderForFlow({ user, service, flowData: { quantity: 1, note: '55555555' } });
creditBalance(user.id, 10000, 'topup_manual', { note: 'smoke order5' });
debitBalance(user.id, order5.sell_amount, 'deduct', { orderId: order5.code });
updateOrder(order5.id, { status: 'awaiting_provider', payment_method: 'balance', paid_at: new Date().toISOString() });
config.dryRun = false;
config.useRustWorker = true;
try {
  // Isi 25 job done lama milik order yang sudah selesai (harus dilewati filter).
  const insJob = getDb().prepare("INSERT INTO provider_jobs (order_id, provider_code, destination, qty, status, idempotency_key) VALUES (?, ?, ?, 1, 'done', ?)");
  for (let i = 0; i < 25; i += 1) insJob.run(order1.code, '999', '12345678', `old-done-${i}:${order1.code}`);
  await processOrder(order5.id);
  const job5 = getDb().prepare('SELECT * FROM provider_jobs WHERE order_id = ? ORDER BY id DESC LIMIT 1').get(order5.code);
  if (!job5 || job5.status !== 'pending') throw new Error('job order5 tidak dibuat');
  getDb().prepare("UPDATE provider_jobs SET status='done', provider_ref=? WHERE id=?").run(order5.code, job5.id);
  await finalizeRustJobs();
  const done5 = getOrder(order5.id);
  console.log('order5', done5.status, 'job', job5.status);
  if (done5.status !== 'completed') throw new Error('job done lama menghalangi order baru');
} finally {
  config.dryRun = oldDry;
  config.useRustWorker = oldRust;
}

// 4c) Gambar QR SekaliPay: jalur qr_string dan unduhan qr_link wajib punya bingkai putih.
const { resolveQrImage } = await import('../src/services/qris.js');
const { encodeQr } = await import('../src/services/qrEncode.js');
const { createRequire } = await import('node:module');
const requireSmoke = createRequire(import.meta.url);
let qrCanvas = null;
try {
  qrCanvas = requireSmoke('@napi-rs/canvas');
} catch {
  qrCanvas = null;
}
async function assertWhiteBorder(label, buffer) {
  if (!buffer?.length) throw new Error(`${label}: gambar QR kosong`);
  if (!qrCanvas) return;
  const img = await qrCanvas.loadImage(buffer);
  const w = img.width;
  const h = img.height;
  if (w < 100 || h < 100) throw new Error(`${label}: gambar QR terlalu kecil`);
  const c = qrCanvas.createCanvas(w, h);
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  const { data } = g.getImageData(0, 0, w, h);
  const px = (x, y) => {
    const i = (y * w + x) * 4;
    return [data[i], data[i + 1], data[i + 2], data[i + 3]];
  };
  const isWhite = (p) => p[0] >= 245 && p[1] >= 245 && p[2] >= 245 && p[3] === 255;
  // Sudut dan pita tipis di tepi atas/kiri/bawah/kanan harus putih penuh (zona tenang).
  for (const [x, y] of [[0, 0], [w - 1, 0], [0, h - 1], [w - 1, h - 1]]) {
    if (!isWhite(px(x, y))) throw new Error(`${label}: sudut QR tidak putih`);
  }
  for (let x = 0; x < w; x += 1) {
    if (!isWhite(px(x, 0)) || !isWhite(px(x, h - 1))) throw new Error(`${label}: tepi atas/bawah QR tidak putih`);
  }
  for (let y = 0; y < h; y += 1) {
    if (!isWhite(px(0, y)) || !isWhite(px(w - 1, y))) throw new Error(`${label}: tepi kiri/kanan QR tidak putih`);
  }
  // Pastikan masih ada modul hitam di dalam gambar (bukan kanvas putih kosong).
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) dark += 1;
  }
  if (dark < 100) throw new Error(`${label}: modul QR tidak ditemukan`);
  console.log('qr', label, 'border ok', `${w}x${h}`);
}
{
  const qrText = '00020101021126610014COM.GO-JEK.WWW01189360091200000000000215ID1020260100000303UKE51440014ID.CO.QRIS.WWW0215ID10202601000000303UKE5204581253033605802ID5914TELGARAM STORE6007JAKARTA61051016062070703A01';
  // Jalur 1: qr_string -> QR digambar ulang dengan zona putih 4 modul.
  const fromString = await resolveQrImage({ qr_string: qrText });
  if (!fromString?.source?.length) throw new Error('qr_string: gambar QR gagal dibuat');
  await assertWhiteBorder('qr_string', fromString.source);
  // Jalur 2: unduhan qr_link (di sini lewat data URI) yang menempel ke tepi -> diberi bingkai putih.
  if (qrCanvas) {
    const { size, modules } = encodeQr(qrText);
    const cell = 8;
    const tight = qrCanvas.createCanvas(size * cell, size * cell);
    const tg = tight.getContext('2d');
    tg.fillStyle = '#ffffff';
    tg.fillRect(0, 0, size * cell, size * cell);
    tg.fillStyle = '#000000';
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) if (modules[y][x]) tg.fillRect(x * cell, y * cell, cell, cell);
    }
    const dataUri = `data:image/png;base64,${tight.toBuffer('image/png').toString('base64')}`;
    const fromDownload = await resolveQrImage({ qr_image: dataUri });
    if (!fromDownload?.source?.length) throw new Error('qr_link: gambar QR gagal diunduh');
    await assertWhiteBorder('qr_link', fromDownload.source);
  } else {
    console.log('qr qr_link dilewati: canvas tidak tersedia');
  }
}

// 4e) Cek pembayaran QRIS order: mutasi kredit lebih dari satu halaman + tagihan baru kedaluwarsa tetap dicek.
const { api } = await import('../src/api/client.js');
const { createSkpTopup, getSkpTopupByRef } = await import('../src/db/skpTopups.js');
const { pollQrisOrders } = await import('../src/services/gateway/qris.js');
{
  const oldMutations = api.mutations;
  const oldTrxDetail = api.trxDetail;
  const oldAuto = config.paymentAutoEnabled;
  config.paymentAutoEnabled = true;
  let checkRefs = new Set();
  let pages = [];
  const future = new Date(Date.now() + 5 * 60_000).toISOString();
  const recentExpired = new Date(Date.now() - 5 * 60_000).toISOString();
  const oldExpired = new Date(Date.now() - 48 * 3600_000).toISOString();
  function makeQrisOrder(tag, expiresAt, status) {
    const o = createOrderForFlow({ user, service, flowData: { quantity: 1, note: `66${tag}6666` } });
    const ref = `INV-SMOKE-${tag}-${o.code}`;
    const prov = `PRV-SMOKE-${tag}-${o.code}`;
    updateOrder(o.id, {
      status, payment_method: 'qris', invoice_ref: ref, provider_invoice: prov,
      payment_amount: 8000, unique_amount: 8000, expires_at: expiresAt,
    });
    createSkpTopup({
      orderId: o.id, userId: user.id, ref, method: 'channel', channel: 'qris',
      amount: 8000, uniqueAmount: 8000, price: 8000, providerInvoice: prov,
      status: status === 'expired' ? 'expired' : 'waiting_payment', expiresAt,
    });
    return { order: o, ref, prov };
  }
  const q6 = makeQrisOrder('6', future, 'waiting_payment');
  const q7 = makeQrisOrder('7', recentExpired, 'expired');
  const q8 = makeQrisOrder('8', oldExpired, 'expired');
  api.trxDetail = async () => ({ data: { status: 'pending' } });
  // Halaman 1 penuh tanpa kecocokan, halaman 2 berisi mutasi yang cocok.
  api.mutations = async (query) => {
    pages.push(query.page);
    if (query.page === 1) {
      return { data: Array.from({ length: 100 }, (_, i) => ({ invoice: `OTHER-${i}` })), meta: { current_page: 1, last_page: 2 } };
    }
    return {
      data: Array.from(checkRefs, (ref) => ({ invoice: ref, type: 'topup', direction: 'credit' })),
      meta: { current_page: 2, last_page: 2 },
    };
  };
  try {
    checkRefs = new Set([q6.prov]);
    await pollQrisOrders();
    if (!pages.includes(1) || !pages.includes(2)) throw new Error('mutasi kredit tidak dicek sampai halaman 2: ' + pages.join(','));
    if (getOrder(q6.order.id).status !== 'completed') throw new Error('order6 tidak selesai dari mutasi halaman 2');
    if (getSkpTopupByRef(q6.ref)?.status !== 'paid') throw new Error('tagihan order6 tidak ditandai paid');
    if (getOrder(q7.order.id).status !== 'expired') throw new Error('order7 tanpa mutasi berubah status');
    if (getOrder(q8.order.id).status !== 'expired') throw new Error('order8 kedaluwarsa lama ikut diproses');
    // Mutasi untuk tagihan yang baru kedaluwarsa tetap ditemukan dan order diproses.
    pages = [];
    checkRefs = new Set([q7.prov]);
    await pollQrisOrders();
    if (getOrder(q7.order.id).status !== 'completed') throw new Error('order7 kedaluwarsa baru tidak selesai dari mutasi terlambat');
    if (getSkpTopupByRef(q7.ref)?.status !== 'paid') throw new Error('tagihan order7 kedaluwarsa tidak ditandai paid');
    const untouched = getDb().prepare("SELECT COUNT(*) AS n FROM skp_topups WHERE ref = ? AND status = 'expired'").get(q8.ref).n;
    if (untouched !== 1) throw new Error('tagihan kedaluwarsa lama ikut berubah');
    console.log('order6 mutasi halaman2', getOrder(q6.order.id).status, 'order7 kedaluwarsa telat', getOrder(q7.order.id).status);
  } finally {
    api.mutations = oldMutations;
    api.trxDetail = oldTrxDetail;
    config.paymentAutoEnabled = oldAuto;
  }
}

// 5) Bot & express app bisa dibuat tanpa koneksi Telegram.
const bot = createBot();
const app = createExpressApp(bot);
if (!app || typeof app !== 'function') throw new Error('express app gagal dibuat');

// 6) Deposit summary.
const dep = depositSummary();
console.log('deposit', dep.balance, dep.reserved, dep.available);

closeDb();
console.log('SMOKE OK');
