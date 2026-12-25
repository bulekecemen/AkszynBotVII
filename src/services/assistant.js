import { config, isAiEnabled, isAutoTopupEnabled, activeAiModel, activeAiProvider } from '../config.js';
import { getDb } from '../db/index.js';
import { getBalance } from '../db/balance.js';
import { listUserOrders } from '../db/orders.js';
import { listServices } from '../db/catalog.js';
import { storeSettings } from './settings.js';
import { matchFaq, listFaq } from './faq.js';
import { escapeHtml, rupiah, statusLabel, truncate } from '../ui/format.js';

/** Panduan cara memakai bot; hanya memuat fitur yang benar-benar aktif. */
export function botGuide(settings = storeSettings()) {
  const guide = {
    menu_utama: 'Buka /start atau /menu. Semua fitur ada di tombol menu utama.',
    cara_beli: [
      'Pilih kategori atau 🔎 Semua, lalu pilih layanan.',
      'Isi tujuan (mis. ID game / nomor tujuan) dan jumlah.',
      'Cek ringkasan order, lalu pilih 💳 Bayar dengan Saldo (tampil bila saldo cukup) atau 💸 Transfer Manual (kirim bukti transfer, tunggu konfirmasi admin).',
      'Order diproses setelah pembayaran diterima. Status tampil di Riwayat Pesanan.',
      'Setelah order selesai, struk dikirim otomatis ke chat ini.',
    ],
    cek_order: 'Menu Riwayat Pesanan atau perintah /riwayat. Cek satu order: /order <kode order>.',
    saldo_dan_isi_saldo: `Menu Isi Saldo atau /saldo. Isi saldo manual: pilih nominal, transfer tepat sesuai nominal unik, lalu tekan "Saya Sudah Transfer" atau kirim foto bukti. Saldo bertambah setelah admin mengonfirmasi, batas waktu ${config.topupTtlHours} jam.${isAutoTopupEnabled() ? ' Isi saldo otomatis (QRIS/VA) tersedia: pilih channel, bayar sesuai tagihan, saldo masuk otomatis setelah terverifikasi.' : ''}`,
    cari_layanan: 'Tombol 🔎 Cari atau perintah /search <kata kunci>. Nomor virtual: /nokos.',
    panduan_dan_bantuan: `Perintah /panduan berisi cara beli dan FAQ.${settings.supportContact ? ` Kontak bantuan: ${settings.supportContact}.` : ' Kontak bantuan ada di menu utama.'}`,
    batal: 'Perintah /cancel membatalkan proses yang sedang berjalan.',
    id_telegram: 'Perintah /id menampilkan ID Telegram Anda.',
    asisten_ai: 'Asisten AI tidak bisa mengubah order, saldo, atau harga. Untuk masalah order/saldo, hubungi admin lewat kontak bantuan dan sebutkan kode order.',
    fitur_admin: 'Pengaturan toko, katalog, dan laporan hanya lewat Panel Admin (/admin), khusus admin toko.',
  };
  if (config.langToggleEnabled) guide.bahasa = 'Perintah /lang untuk memilih bahasa tampilan.';
  if (config.referralEnabled) guide.referral = `Menu Referral atau /ref: salin link referral. Komisi ${config.referralCommissionPercent}% dari omzet order selesai rekan Anda, masuk otomatis ke saldo.`;
  if (config.voucherEnabled) guide.voucher = 'Saat ringkasan order, tekan 🎟️ Pakai Voucher lalu ketik kode voucher.';
  if (config.spinEnabled) guide.spin = 'Perintah /spin untuk spin hadiah harian gratis, satu kali sehari.';
  if (config.leaderboardEnabled) guide.leaderboard = 'Menu Leaderboard menampilkan pembeli teratas.';
  if (config.verifyEnabled) guide.verifikasi = 'User baru wajib menyelesaikan captcha dan bergabung ke channel/grup yang diminta bot sebelum memakai menu.';
  return guide;
}

/**
 * Context yang BOLEH dikirim ke LLM: harga jual, order milik user, saldo,
 * pengumuman, kontak bantuan, FAQ, dan panduan cara memakai bot.
 * Modal/profit/deposit/secret TIDAK PERNAH disertakan.
 */
export function buildSafeContext(user) {
  const settings = storeSettings();
  const services = listServices({ limit: 60 }).map((s) => ({
    name: `${s.productName ? `${s.productName} — ` : ''}${s.name}`,
    price: s.sellPrice,
    category: s.categoryName || s.categoryKey,
  }));
  const orders = listUserOrders(user.id, 3).map((o) => ({
    id: o.id,
    service: o.service_name,
    status: o.status,
    total: o.sell_amount,
    tanggal: o.created_at,
  }));
  const faqs = listFaq(true).map((f) => ({ tanya: f.question, jawab: f.answer }));
  return {
    toko: settings.storeName,
    pengumuman: settings.announcement || undefined,
    kontak_bantuan: settings.supportContact || undefined,
    saldo_user: getBalance(user.id),
    layanan: services,
    order_terakhir_user: orders,
    faq: faqs,
    panduan_bot: botGuide(settings),
  };
}

function systemPrompt(user) {
  const ctx = buildSafeContext(user);
  return [
    config.aiSystemPrompt,
    'Jawab singkat, sopan, dalam Bahasa Indonesia, maksimal 4 kalimat. Jangan pernah menyebut harga modal, profit, deposit, API key, atau data internal.',
    'Boleh menjawab pertanyaan tentang cara memakai bot ini (menu, perintah /..., cara beli, isi saldo, cek order, voucher/referral/spin) memakai panduan_bot. Sebutkan langkah atau perintah yang tepat.',
    'Gunakan hanya fitur yang ada di panduan_bot dan data; jangan mengarang fitur, harga, atau kebijakan.',
    'Jangan pernah meminta OTP/password. Jangan menjanjikan refund atau mengubah saldo/order.',
    'Gunakan hanya data berikut:',
    JSON.stringify(ctx),
  ].join('\n');
}

function providerConfig() {
  const provider = activeAiProvider();
  const model = activeAiModel();
  if (provider === 'groq') return { url: 'https://api.groq.com/openai/v1/chat/completions', kind: 'openai', model };
  if (provider === 'openrouter') return { url: 'https://openrouter.ai/api/v1/chat/completions', kind: 'openai', model };
  if (provider === 'openai') return { url: 'https://api.openai.com/v1/chat/completions', kind: 'openai', model };
  if (provider === 'anthropic') return { url: 'https://api.anthropic.com/v1/messages', kind: 'anthropic', model };
  // Google AI Studio (Gemini API); API key dikirim lewat header x-goog-api-key.
  return { url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, kind: 'gemini', model };
}

/** Level thinking yang didukung tiap keluarga model Gemini 3/4. */
function geminiThinkingLevels(model) {
  const name = String(model || '').toLowerCase();
  if (/^gemini-3\.1-flash-lite-image/.test(name)) return ['minimal', 'high'];
  if (/^gemini-3\.1-flash-image/.test(name)) return ['minimal', 'high'];
  if (/^gemini-3-pro-image/.test(name)) return ['high'];
  if (/^gemini-(?:4-|3\.8-flash|3\.1-pro|3-pro(?:-|$))/.test(name)) return ['low', 'medium', 'high'];
  return ['minimal', 'low', 'medium', 'high'];
}

/**
 * Thinking level Gemini 3+ yang aman: hanya model Gemini 3+ yang menerima
 * thinkingConfig.thinkingLevel (model 2.x error bila dikirimi). Mode auto memilih
 * level paling hemat yang didukung model agar token thinking tidak menghabiskan
 * AI_MAX_TOKENS dan jawaban tidak kosong. Kembalikan null untuk model non-Gemini 3+.
 */
export function geminiThinkingLevel(model = activeAiModel()) {
  const name = String(model || '').toLowerCase();
  if (!/^gemini-(?:[3-9]|[1-9]\d)(?:[.-]|$)/.test(name)) return null;
  const allowed = geminiThinkingLevels(name);
  const wanted = String(config.aiThinkingLevel || 'auto').trim().toLowerCase();
  if (wanted !== 'auto' && allowed.includes(wanted)) return wanted;
  if (allowed.includes('minimal')) return 'minimal';
  if (allowed.includes('low')) return 'low';
  return allowed[0];
}

function llmErrorDetail(body) {
  try {
    const message = JSON.parse(body)?.error?.message;
    return message ? `: ${String(message).slice(0, 200)}` : '';
  } catch {
    return '';
  }
}

export async function callLlm(user, text, history = []) {
  const { url, kind, model } = providerConfig();
  const system = systemPrompt({ ...user, plainText: text });
  const messages = history.map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: String(h.content || '').slice(0, 1000) }));
  messages.push({ role: 'user', content: text });
  let res;
  if (kind === 'gemini') {
    const generationConfig = { temperature: config.aiTemperature, maxOutputTokens: config.aiMaxTokens };
    const thinking = geminiThinkingLevel(model);
    if (thinking) generationConfig.thinkingConfig = { thinkingLevel: thinking };
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.aiApiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
        generationConfig,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } else if (kind === 'anthropic') {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': config.aiApiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, system, max_tokens: config.aiMaxTokens, temperature: config.aiTemperature, messages }),
      signal: AbortSignal.timeout(20_000),
    });
  } else {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.aiApiKey}` },
      body: JSON.stringify({ model, temperature: config.aiTemperature, max_tokens: config.aiMaxTokens, messages: [{ role: 'system', content: system }, ...messages] }),
      signal: AbortSignal.timeout(20_000),
    });
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`LLM HTTP ${res.status}${llmErrorDetail(detail)}`);
  }
  const json = await res.json();
  if (kind === 'gemini') {
    const block = json?.promptFeedback?.blockReason;
    if (block) throw new Error(`jawaban diblokir Google (${block})`);
    const candidate = json?.candidates?.[0];
    const text = candidate?.content?.parts
      ?.filter((p) => !p.thought)
      .map((p) => p.text || '')
      .join('')
      .trim();
    if (!text) throw new Error(`jawaban kosong${candidate?.finishReason ? ` (${candidate.finishReason})` : ''}`);
    return text;
  }
  if (kind === 'anthropic') return json?.content?.map((p) => p.text || '').join('').trim() || '';
  return json?.choices?.[0]?.message?.content?.trim() || '';
}

function logAi(userId, role, content, contextRef = null) {
  const info = getDb()
    .prepare('INSERT INTO ai_chat_logs (user_id, role, content, context_ref) VALUES (?, ?, ?, ?)')
    .run(userId, role, String(content).slice(0, 4000), contextRef);
  return Number(info.lastInsertRowid);
}

/**
 * Tanya asisten: pakai LLM bila AI aktif + API key terisi; bila mati/gagal
 * jatuh ke FAQ keyword (nol biaya).
 */
export async function askAssistant(user, text, history = []) {
  const clean = String(text || '').trim();
  if (!clean) return { answer: 'Silakan ketik pertanyaan Anda.', source: 'empty', logId: null };
  if (!isAiEnabled()) {
    const faq = matchFaq(clean);
    const answer = faq
      ? `${escapeHtml(faq.answer)}`
      : `Maaf, saya belum bisa menjawab pertanyaan itu. Silakan hubungi kontak bantuan di menu utama atau ketik /panduan.`;
    if (!faq) logAi(user.id, 'user', clean, 'faq:question');
    const logId = logAi(user.id, 'assistant', answer.replace(/<[^>]+>/g, ''), faq ? `faq:${faq.id}` : 'faq:miss');
    return { answer, source: 'faq', logId };
  }
  try {
    logAi(user.id, 'user', clean, 'ai');
    const reply = await callLlm(user, clean, history);
    if (!reply) throw new Error('jawaban kosong');
    const safe = truncate(escapeHtml(reply), 3500);
    const logId = logAi(user.id, 'assistant', reply, `${activeAiProvider()}:${activeAiModel()}`);
    return { answer: safe, source: 'ai', logId };
  } catch (err) {
    console.warn('[assistant] LLM gagal, fallback FAQ:', err.message);
    const faq = matchFaq(clean);
    const answer = faq
      ? `${escapeHtml(faq.answer)}`
      : 'Maaf, asisten sedang tidak tersedia. Silakan hubungi kontak bantuan di menu utama.';
    const logId = logAi(user.id, 'assistant', answer.replace(/<[^>]+>/g, ''), faq ? `fallback-faq:${faq.id}` : 'fallback-miss');
    return { answer, source: 'faq-fallback', logId };
  }
}

export function rateAiLog(logId, rating) {
  if (!logId) return;
  getDb().prepare('UPDATE ai_chat_logs SET rating = ? WHERE id = ?').run(rating === 'up' ? 'up' : 'down', Number(logId));
}

export function aiLogs(limit = 20) {
  return getDb().prepare('SELECT * FROM ai_chat_logs ORDER BY id DESC LIMIT ?').all(limit);
}

export function topQuestions(limit = 5) {
  return getDb()
    .prepare("SELECT content, COUNT(*) AS n FROM ai_chat_logs WHERE role = 'user' GROUP BY lower(content) ORDER BY n DESC LIMIT ?")
    .all(limit);
}

export function unansweredQuestions(limit = 5) {
  return getDb()
    .prepare(
      `SELECT COALESCE(q.content, a.content) AS content, a.created_at, u.telegram_id
       FROM ai_chat_logs a
       LEFT JOIN ai_chat_logs q ON q.id = (
         SELECT MAX(x.id) FROM ai_chat_logs x WHERE x.user_id = a.user_id AND x.role = 'user' AND x.id < a.id
       )
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.role = 'assistant' AND a.context_ref LIKE '%miss%'
       ORDER BY a.id DESC LIMIT ?`,
    )
    .all(limit);
}

export { rupiah, statusLabel };
