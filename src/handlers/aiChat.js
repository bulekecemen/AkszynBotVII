import { config, isAiEnabled } from '../config.js';
import { askAssistant, rateAiLog } from '../services/assistant.js';
import { aiKeyboard } from '../keyboards/referral.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { answerCb as ack } from '../ui/respond.js';
import { escapeHtml, truncate } from '../ui/format.js';

export async function openAiChat(ctx, session) {
  if (!isAiEnabled()) {
    return respondText(ctx, {
      text: '💬 Asisten AI sedang nonaktif. Ketik /panduan untuk melihat FAQ dan kontak bantuan.',
      keyboard: keyboard([[button('📖 Panduan', 'panduan')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  session.awaiting = 'ai';
  return respondText(ctx, {
    text: '💬 <b>Tanya Asisten</b>\n<blockquote>Ketik pertanyaan seputar toko atau cara memakai bot: cara beli, harga layanan, status order Anda, saldo, perintah /panduan, atau fitur bot.</blockquote>Asisten hanya menjawab topik toko dan cara memakai bot.',
    keyboard: aiKeyboard(),
  });
}

export async function handleAiText(ctx, session, user, text) {
  if (!isAiEnabled()) {
    session.awaiting = null;
    return openAiChat(ctx, session);
  }
  const now = Date.now();
  if (config.aiRateLimitSecs > 0 && now - (session.ai.lastAt || 0) < config.aiRateLimitSecs * 1000) {
    return ctx.reply('Tunggu beberapa detik sebelum bertanya lagi.');
  }
  await ctx.sendChatAction?.('typing').catch?.(() => {});
  const history = session.ai.history || [];
  const result = await askAssistant(user, text, history.slice(-config.aiHistoryMessages));
  session.ai.lastAt = Date.now();
  session.ai.lastLogId = result.logId;
  session.ai.history = [...history, { role: 'user', content: text }, { role: 'assistant', content: String(result.answer).replace(/<[^>]+>/g, '') }].slice(-Math.max(1, config.aiHistoryMessages));
  const rows = [];
  if (result.logId) rows.push([button('👍 Membantu', `ai:rate:${result.logId}:up`), button('👎 Kurang', `ai:rate:${result.logId}:down`)]);
  rows.push([button('✏️ Tanya Lagi', 'ai:open'), button('🏠 Menu Utama', 'm:main')]);
  const tail = result.source === 'ai' ? '' : '\n\n<i>Jawaban dari FAQ toko.</i>';
  return ctx.reply(`${truncate(result.answer, 3500)}${tail}`, { parse_mode: 'HTML', reply_markup: keyboard(rows).reply_markup });
}

export async function handleAiCallback(ctx, session, parts) {
  if (parts[1] === 'open') {
    await ack(ctx);
    return openAiChat(ctx, session);
  }
  if (parts[1] === 'rate') {
    rateAiLog(Number(parts[2]), parts[3]);
    return ack(ctx, 'Terima kasih atas penilaiannya.');
  }
  return ack(ctx);
}

export { escapeHtml };
