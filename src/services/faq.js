import { getDb, nowIso } from '../db/index.js';

export function listFaq(activeOnly = false) {
  const sql = activeOnly
    ? 'SELECT * FROM faq_entries WHERE active = 1 ORDER BY sort_order, id'
    : 'SELECT * FROM faq_entries ORDER BY sort_order, id';
  return getDb().prepare(sql).all();
}

export function addFaq({ keywords, question, answer }) {
  const info = getDb()
    .prepare('INSERT INTO faq_entries (keywords, question, answer, active, updated_at) VALUES (?, ?, ?, 1, ?)')
    .run(String(keywords || '').toLowerCase(), question, answer, nowIso());
  return getDb().prepare('SELECT * FROM faq_entries WHERE id = ?').get(info.lastInsertRowid);
}

export function updateFaq(id, patch) {
  const allowed = ['keywords', 'question', 'answer', 'active', 'sort_order'];
  const cols = [];
  const values = [];
  for (const key of allowed) {
    if (patch[key] !== undefined) {
      cols.push(`${key} = ?`);
      values.push(key === 'keywords' ? String(patch[key]).toLowerCase() : patch[key]);
    }
  }
  if (!cols.length) return;
  cols.push('updated_at = ?');
  values.push(nowIso(), Number(id));
  getDb().prepare(`UPDATE faq_entries SET ${cols.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteFaq(id) {
  getDb().prepare('DELETE FROM faq_entries WHERE id = ?').run(Number(id));
}

/** Pencocokan FAQ berbasis keyword (tanpa biaya, dipakai saat AI mati/gagal). */
export function matchFaq(text) {
  const clean = String(text || '').toLowerCase();
  if (!clean) return null;
  let best = null;
  let bestScore = 0;
  for (const row of listFaq(true)) {
    const keys = String(row.keywords || '')
      .split(/[,;|\n]+/)
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    let score = 0;
    for (const key of keys) if (clean.includes(key)) score += key.length;
    if (row.question && clean.includes(String(row.question).toLowerCase().slice(0, 12))) score += 5;
    if (score > bestScore) {
      best = row;
      bestScore = score;
    }
  }
  return best;
}

export function faqTemplate() {
  return [
    { keywords: 'cara beli, cara order, beli', question: 'Bagaimana cara membeli?', answer: 'Pilih menu katalog, pilih layanan, isi tujuan, lalu pilih metode pembayaran saldo atau transfer manual.' },
    { keywords: 'saldo, isi saldo, topup', question: 'Bagaimana cara isi saldo?', answer: 'Buka menu Isi Saldo, pilih nominal, transfer ke rekening yang tertera, lalu tekan Saya Sudah Transfer. Admin akan mengonfirmasi.' },
    { keywords: 'jam buka, buka, online', question: 'Jam berapa toko buka?', answer: 'Toko menerima order 24 jam. Konfirmasi manual diproses admin saat online.' },
  ];
}
