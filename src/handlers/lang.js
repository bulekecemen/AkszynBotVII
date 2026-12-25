import { config } from '../config.js';
import { setUserLang } from '../db/users.js';
import { getUserById } from '../db/users.js';
import { langKeyboard } from '../keyboards/referral.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml } from '../ui/format.js';
import { isLang, langLabel, normalizeLang, t } from '../ui/messages.js';
import { showMainMenu } from './menu.js';

export async function showLangMenu(ctx) {
  if (!config.langToggleEnabled) {
    return respondText(ctx, { text: 'Pengaturan bahasa sedang nonaktif.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  const current = normalizeLang(ctx.state?.user?.lang);
  const text = [
    '🌏 <b>Pilih Bahasa</b>',
    `<blockquote>Bahasa aktif: ${escapeHtml(langLabel(current))}.\nMenu dan tombol utama mengikuti bahasa pilihan. Pesan lain tetap Bahasa Indonesia.</blockquote>`,
  ].join('\n');
  return respondText(ctx, { text, keyboard: langKeyboard() });
}

export async function handleLangCallback(ctx, user, parts) {
  if (!config.langToggleEnabled) return answerCb(ctx, 'Fitur bahasa nonaktif.', true);
  if (parts[1] === 'menu') {
    await answerCb(ctx);
    return showLangMenu(ctx);
  }
  if (parts[1] === 'set') {
    const lang = String(parts[2] || '').toLowerCase();
    if (!isLang(lang)) return answerCb(ctx, 'Bahasa tidak tersedia.', true);
    setUserLang(user.id, lang);
    const fresh = getUserById(user.id);
    ctx.state.user = fresh;
    await answerCb(ctx, t(lang, 'langChanged'));
    return showMainMenu(ctx);
  }
  return answerCb(ctx);
}
