import { config } from '../config.js';
import { truncate } from '../ui/format.js';
import { retryNet } from './netRetry.js';

let botRef = null;
const badTargets = new Set();

function adminTargets() {
  const list = [];
  if (config.adminGroupId) list.push(config.adminGroupId);
  for (const id of config.adminIds || []) if (!list.includes(id)) list.push(id);
  return list;
}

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
  const targets = adminTargets().filter((id) => !badTargets.has(String(id)));
  if (!targets.length) return false;
  for (const chatId of targets) {
    try {
      await retryNet(() => botRef.telegram.sendMessage(chatId, truncate(text, 3900), {
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...extra,
      }));
      return true;
    } catch (err) {
      const desc = err?.description || err?.message || '';
      if (/chat not found|bot was blocked|user is deactivated|PEER_ID_INVALID/i.test(desc)) {
        badTargets.add(String(chatId));
        console.warn(`[notify] chat admin ${chatId} tidak bisa dihubungi (${desc}). Pastikan admin sudah /start bot atau ADMIN_GROUP_ID benar.`);
        continue;
      }
      console.error('[notify] gagal kirim ke admin:', err.message);
    }
  }
  return false;
}

export async function notifyAdminPhoto(fileId, caption, extra = {}) {
  if (!botRef || !fileId) return false;
  const targets = adminTargets().filter((id) => !badTargets.has(String(id)));
  if (!targets.length) return false;
  for (const chatId of targets) {
    try {
      await retryNet(() => botRef.telegram.sendPhoto(chatId, fileId, {
        caption: truncate(caption, 1000),
        parse_mode: 'HTML',
        ...extra,
      }));
      return true;
    } catch (err) {
      const desc = err?.description || err?.message || '';
      if (/chat not found|bot was blocked|user is deactivated|PEER_ID_INVALID/i.test(desc)) {
        badTargets.add(String(chatId));
        continue;
      }
      console.error('[notify] gagal kirim foto ke admin:', err.message);
    }
  }
  return false;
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
  if (badTargets.has(String(chatId))) return false;
  try {
    await retryNet(() => botRef.telegram.sendDocument(chatId, { source: filePath }, { caption: truncate(caption, 1000), parse_mode: 'HTML' }));
    return true;
  } catch (err) {
    const desc = err?.description || err?.message || '';
    if (/chat not found|bot was blocked|PEER_ID_INVALID/i.test(desc)) {
      badTargets.add(String(chatId));
      console.warn(`[notify] chat admin ${chatId} tidak bisa dihubungi (${desc}).`);
      return false;
    }
    console.error('[notify] gagal kirim dokumen admin:', err.message);
    return false;
  }
}
