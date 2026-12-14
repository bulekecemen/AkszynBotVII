import { config } from '../config.js';
import { truncate } from '../utils/format.js';

let botRef = null;

export function bindBot(bot) {
  botRef = bot;
}

export async function notifyAdmin(text) {
  if (!botRef || !config.adminChatId) return;
  try {
    await botRef.telegram.sendMessage(config.adminChatId, truncate(text, 3900), {
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    });
  } catch (err) {
    console.error('[notify] gagal kirim ke admin:', err.message);
  }
}

export function notifyAdminRaw(text) {
  if (!config.adminChatId) return;
  console.error(`[admin] ${text}`);
}
