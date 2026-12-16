// Pratinjau struk gambar tanpa menjalankan bot:
//   node scripts/preview-receipt.js
import fs from 'node:fs';
import path from 'node:path';
import { getDb, closeDb } from '../src/db/index.js';
import { renderReceiptImage } from '../src/services/receipt.js';

const outDir = path.resolve('preview');
fs.mkdirSync(outDir, { recursive: true });

const order = {
  id: 1024,
  code: 'ORD-CONTOH-1024',
  service_id: 1,
  service_name: '12 Diamonds — Mobile Legends',
  destination: 'ID 12345678 · Zone 9876',
  qty: 1,
  sell_amount: 8000,
  cost_amount: 7000,
  profit: 1000,
  payment_method: 'balance',
  status: 'completed',
  created_at: '2026-12-15T07:32:00.000Z',
  paid_at: '2026-12-15T07:32:00.000Z',
  completed_at: '2026-12-15T07:32:00.000Z',
};

const settings = {
  storeName: 'Topup Store',
  receiptColor: '#5b3df5',
  receiptFooter: 'Terima kasih sudah berbelanja!',
  botUsername: 'namabotmu',
  join1Url: 'https://t.me/namachannel',
  join2Url: '',
};

const buffer = renderReceiptImage({ order, settings, logoBuffer: null });
if (!buffer) {
  console.error('Render gagal: canvas/font tidak tersedia.');
  process.exit(1);
}
const file = path.join(outDir, 'struk-contoh.png');
fs.writeFileSync(file, buffer);
console.log(`Struk contoh tersimpan: ${path.relative(process.cwd(), file)} (${buffer.length} byte)`);
closeDb();
