import { config } from '../config.js';
import { truncate } from '../ui/format.js';

let botRef = null;

export function bindBot(bot) {
  botRef = bot;
}

export function getBot() {
  return botRef;
}

export function adminChatTarget() {
  return config.adminGroupId || config.adminIds[0] || null;
}

export async function notifyAdmin(text, extra = {}) {
  if (!botRef) return false;
  const chatId = adminChatTarget();
  if (!chatId) return false;
  try {
    await botRef.telegram.sendMessage(chatId, truncate(text, 3900), {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
    return true;
  } catch (err) {
    console.error('[notify] gagal kirim ke admin:', err.message);
    return false;
  }
}

export async function notifyUser(telegramId, text, extra = {}) {
  if (!botRef || !telegramId) return false;
  try {
    await botRef.telegram.sendMessage(Number(telegramId), truncate(text, 3900), {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
      ...extra,
    });
    return true;
  } catch (err) {
    if (/blocked|deactivated|chat not found/i.test(err?.description || err?.message || '')) return false;
    console.error('[notify] gagal kirim ke user:', err.message);
    return false;
  }
}

export function notifyAdminRaw(text) {
  console.error(`[admin] ${text}`);
}

/** Kirim dokumen ke grup admin (mis. alert backup). */
export async function sendAdminDocument(filePath, caption) {
  if (!botRef) return false;
  const chatId = adminChatTarget();
  if (!chatId) return false;
  try {
    await botRef.telegram.sendDocument(chatId, { source: filePath }, { caption: truncate(caption, 1000), parse_mode: 'HTML' });
    return true;
  } catch (err) {
    console.error('[notify] gagal kirim dokumen admin:', err.message);
    return false;
  }
}
