import { config, maskSecret, isAiEnabled, aiProviderLabel, activeAiModel } from '../../config.js';
import { logAdmin } from '../../db/adminLog.js';
import { addFaq, deleteFaq, listFaq } from '../../services/faq.js';
import { aiLogs, unansweredQuestions, geminiThinkingLevel } from '../../services/assistant.js';
import { notifyUser } from '../../services/notify.js';
import { aiAdminKeyboard } from '../../keyboards/admin.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, formatDate, truncate } from '../../ui/format.js';

function aiText() {
  const faqs = listFaq(false);
  return [
    '🧠 <b>Asisten AI & FAQ</b>',
    `<blockquote>Asisten AI: ${config.aiAssistantEnabled ? 'AKTIF di env' : 'nonaktif di env'} · ${isAiEnabled() ? 'API key terisi' : (config.aiAssistantEnabled ? 'API key KOSONG → mode FAQ rule-based' : 'tanpa LLM')}\nProvider: ${escapeHtml(aiProviderLabel())} · Model: ${escapeHtml(activeAiModel() || '-')}\nThinking level: ${escapeHtml(config.aiThinkingLevel)}${geminiThinkingLevel() ? ` → ${escapeHtml(geminiThinkingLevel())}` : ' (tidak dipakai model ini)'}\nAPI key: ${maskSecret(config.aiApiKey)}\nMode gratis: ${config.aiFreeMode ? 'ya (Google AI Studio/Groq/OpenRouter free tier)' : 'tidak'}\nRate limit: ${config.aiRateLimitSecs} detik/user\nJumlah FAQ: ${faqs.length}</blockquote><i>API key hanya diatur lewat .env, bukan dari panel.</i>`,
  ].join('\n');
}

export async function handleAssistantAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action) {
    await answerCb(ctx);
    return respondText(ctx, { text: aiText(), keyboard: aiAdminKeyboard() });
  }
  if (action === 'add') {
    await answerCb(ctx);
    session.admin = { action: 'ai:add' };
    return respondText(ctx, {
      text: '➕ <b>Tambah FAQ</b>\nKirim dengan format:\n<code>keyword1, keyword2 | Pertanyaan | Jawaban</code>',
      keyboard: keyboard([[button('❌ Batal', 'adm:ai')]]),
    });
  }
  if (action === 'list') {
    await answerCb(ctx);
    const faqs = listFaq(false);
    const kb = faqs.slice(0, 15).map((f) => [button(`🗑️ ${String(f.question || f.keywords).slice(0, 35)}`, `adm:ai:del:${f.id}`)]);
    kb.push([button('◀️ Kembali', 'adm:ai'), button('🏠 Menu Utama', 'm:main')]);
    return respondText(ctx, {
      text: `📋 <b>Daftar FAQ</b>\n<blockquote>${faqs.map((f) => `#${f.id} ${escapeHtml(f.question || '-')}\n   Kata kunci: ${escapeHtml(f.keywords || '-')}\n   ${escapeHtml(String(f.answer || '').slice(0, 100))}`).join('\n') || 'Belum ada FAQ.'}</blockquote>Tekan tombol untuk menghapus FAQ.`,
      keyboard: keyboard(kb),
    });
  }
  if (action === 'del') {
    deleteFaq(Number(rest[1]));
    logAdmin(ctx.from.id, 'faq_delete', 'faq', rest[1]);
    await answerCb(ctx, 'FAQ dihapus.');
    return handleAssistantAdmin(ctx, session, ['list']);
  }
  if (action === 'logs') {
    await answerCb(ctx);
    const logs = aiLogs(15);
    return respondText(ctx, {
      text: `💬 <b>Log Chat Asisten</b>\n<blockquote>${logs.map((l) => `#${l.id} ${l.role === 'user' ? '👤' : '🤖'} ${escapeHtml(String(l.content || '').slice(0, 90))}${l.rating ? ` · rating ${l.rating === 'up' ? '👍' : '👎'}` : ''}\n   ${formatDate(l.created_at)}`).join('\n') || 'Belum ada percakapan.'}</blockquote>`,
      keyboard: keyboard([[button('◀️ Kembali', 'adm:ai')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (action === 'unanswered') {
    await answerCb(ctx);
    const rows = unansweredQuestions(10);
    const kb = [];
    for (const row of rows.slice(0, 5)) {
      if (!row.telegram_id) continue;
      kb.push([button(`✉️ Balas: ${String(row.content || '').slice(0, 28)}`, `adm:ai:reply:${row.telegram_id}`)]);
    }
    return respondText(ctx, {
      text: `❓ <b>Pertanyaan Belum Terjawab</b>\n<blockquote>${rows.map((r) => `${formatDate(r.created_at)} · ${escapeHtml(String(r.content || '').slice(0, 120))}`).join('\n') || 'Tidak ada pertanyaan yang belum terjawab.'}</blockquote>`,
      keyboard: keyboard([...kb, [button('◀️ Kembali', 'adm:ai'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (action === 'reply') {
    await answerCb(ctx);
    const target = rest[1];
    session.admin = { action: 'ai_reply', target };
    return respondText(ctx, { text: '✉️ Kirim balasan manual ke user (akan dikirim oleh bot).', keyboard: keyboard([[button('❌ Batal', 'adm:ai')]]) });
  }
  return answerCb(ctx);
}

export async function handleAssistantAdminText(ctx, session, admin, text) {
  if (admin.action === 'ai:add') {
    const parts = String(text).split('|').map((p) => p.trim());
    session.admin = null;
    if (parts.length < 3) return ctx.reply('Format salah. Gunakan: <code>keyword1, keyword2 | Pertanyaan | Jawaban</code>', { parse_mode: 'HTML' });
    const [keywords, question, ...answerParts] = parts;
    addFaq({ keywords, question, answer: answerParts.join(' | ') });
    logAdmin(ctx.from.id, 'faq_add', 'faq', null, question.slice(0, 80));
    return respondText(ctx, { text: `✅ FAQ ditambahkan.\n\n${aiText()}`, keyboard: aiAdminKeyboard() });
  }
  if (admin.action === 'ai_reply') {
    session.admin = null;
    if (!/^\d+$/.test(String(admin.target))) return ctx.reply('User tidak memiliki Telegram ID yang valid.');
    const sent = await notifyUser(Number(admin.target), `📩 <b>Balasan Admin</b>\n${escapeHtml(String(text).slice(0, 3500))}`);
    logAdmin(ctx.from.id, 'ai_manual_reply', 'user', admin.target, String(text).slice(0, 80));
    return respondText(ctx, {
      text: sent ? `✅ Balasan terkirim ke <code>${admin.target}</code>.` : '❌ Gagal mengirim balasan (user mungkin memblokir bot).',
      keyboard: aiAdminKeyboard(),
    });
  }
  return false;
}

export { truncate };
