import { config } from '../config.js';
import { setUserLang } from '../db/users.js';
import { getUserById } from '../db/users.js';
import { langKeyboard } from '../keyboards/referral.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { t } from '../ui/messages.js';
import { showMainMenu } from './menu.js';

export async function showLangMenu(ctx) {
  if (!config.langToggleEnabled) {
    return respondText(ctx, { text: 'Pengaturan bahasa sedang nonaktif.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
  }
  return respondText(ctx, { text: '🌏 <b>Pilih Bahasa / Choose Language</b>', keyboard: langKeyboard() });
}

export async function handleLangCallback(ctx, user, parts) {
  if (!config.langToggleEnabled) return answerCb(ctx, 'Fitur bahasa nonaktif.', true);
  if (parts[1] === 'menu') {
    await answerCb(ctx);
    return showLangMenu(ctx);
  }
  if (parts[1] === 'set') {
    const lang = parts[2] === 'en' ? 'en' : 'id';
    setUserLang(user.id, lang);
    const fresh = getUserById(user.id);
    ctx.state.user = fresh;
    await answerCb(ctx, t(lang, 'langChanged'));
    return showMainMenu(ctx);
  }
  return answerCb(ctx);
}
