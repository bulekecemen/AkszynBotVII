import { isAiEnabled, config } from '../config.js';
import { listFaq } from '../services/faq.js';
import { storeSettings } from '../services/settings.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, truncate } from '../ui/format.js';

export async function showGuide(ctx) {
  const settings = storeSettings();
  const faqs = listFaq(true);
  const lines = [
    '📖 <b>Panduan Toko</b>',
    '<blockquote>Cara beli:\n1. Pilih kategori & layanan\n2. Isi tujuan & jumlah\n3. Cek ringkasan lalu pilih Bayar Saldo atau Transfer Manual\n4. Setelah dibayar, order dikirim ke provider dan struk dikirim otomatis.</blockquote>',
  ];
  if (faqs.length) {
    lines.push('<b>Pertanyaan Umum</b>');
    for (const faq of faqs.slice(0, 6)) {
      lines.push(`❓ <b>${escapeHtml(faq.question || '')}</b>\n${escapeHtml(faq.answer || '')}`);
    }
  }
  if (settings.supportContact) lines.push('', `☎️ Kontak bantuan: ${escapeHtml(settings.supportContact)}`);
  const rows = [];
  if (isAiEnabled() || (config.aiAssistantEnabled && config.aiApiKey)) rows.push([button('💬 Tanya Asisten', 'ai:open')]);
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: truncate(lines.join('\n'), 3900), keyboard: keyboard(rows) });
}

export async function handleGuideCallback(ctx) {
  await answerCb(ctx);
  return showGuide(ctx);
}
