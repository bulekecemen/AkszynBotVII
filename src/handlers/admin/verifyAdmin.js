import { config } from '../../config.js';
import { getDb } from '../../db/index.js';
import { logAdmin } from '../../db/adminLog.js';
import { getSetting, setSetting } from '../../db/settings.js';
import { findUser, markVerified } from '../../db/users.js';
import { verifyConfig } from '../../services/verify.js';
import { verifyAdminKeyboard } from '../../keyboards/admin.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml } from '../../ui/format.js';

function isJoinUrl(value) {
  return /^https?:\/\/[^\s]+$/i.test(String(value ?? '').trim());
}

function joinStatus(url) {
  return isJoinUrl(url) ? escapeHtml(url) : 'belum diatur (tombol join tidak tampil)';
}

function verifyText() {
  const cfg = verifyConfig();
  const pass = getDb().prepare("SELECT COUNT(*) AS n FROM verify_passes WHERE passed_at IS NOT NULL").get().n;
  const whitelist = getDb().prepare("SELECT COUNT(*) AS n FROM verify_passes WHERE note LIKE 'whitelist%'").get().n;
  const pending = getDb().prepare('SELECT COUNT(*) AS n FROM users WHERE verified_at IS NULL').get().n;
  return [
    '🛡️ <b>Verifikasi User Baru</b>',
    `<blockquote>Status: ${config.verifyEnabled ? 'AKTIF (VERIFY_ENABLED=true)' : 'nonaktif (atur VERIFY_ENABLED di .env)'}\n1️⃣ ${escapeHtml(cfg.join1Name)}: ID <code>${escapeHtml(cfg.join1Id || '-')}</code> · ${joinStatus(cfg.join1Url)}\n2️⃣ ${escapeHtml(cfg.join2Name)}: ID <code>${escapeHtml(cfg.join2Id || '-')}</code> · ${joinStatus(cfg.join2Url)}</blockquote>`,
    `<blockquote>Lolos: ${pass} · Whitelist admin: ${whitelist} · Belum verifikasi: ${pending}\nCaptcha kadaluwarsa: ${config.captchaExpireMins} menit</blockquote>`,
  ].join('\n');
}

export async function handleVerifyAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action || action === 'menu') {
    await answerCb(ctx);
    return respondText(ctx, { text: verifyText(), keyboard: verifyAdminKeyboard() });
  }
  if (action === 'edit') {
    const which = rest[1] === 'join2' ? 'join2' : 'join1';
    await answerCb(ctx);
    session.admin = { action: `v:edit:${which}` };
    return respondText(ctx, {
      text: `Kirim data ${which === 'join1' ? 'Channel/Grup 1' : 'Channel/Grup 2'} dengan format:\n<code>ID|URL|Nama</code>\nContoh: <code>-1001234567890|https://t.me/namachannel|Channel Utama</code>\n\nID dipakai bot untuk cek keanggotaan (getChatMember).\nURL harus diawali <code>https://</code> (mis. <code>https://t.me/namachannel</code>). Tanpa URL, tombol join tidak tampil di pesan verifikasi.`,
      keyboard: { reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'adm:v:menu' }]] } },
    });
  }
  if (action === 'whitelist') {
    await answerCb(ctx);
    session.admin = { action: 'v:whitelist' };
    return respondText(ctx, {
      text: '✅ Kirim userId / @username / Telegram ID user yang dilewati verifikasi.',
      keyboard: { reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'adm:v:menu' }]] } },
    });
  }
  return answerCb(ctx);
}

export async function handleVerifyAdminText(ctx, session, admin, text) {
  if (!admin.action?.startsWith('v:')) return false;
  if (admin.action.startsWith('v:edit:')) {
    const which = admin.action.endsWith('join2') ? 'join2' : 'join1';
    const parts = String(text).split('|').map((p) => p.trim());
    if (parts.length < 2) return ctx.reply('Format salah. Gunakan: ID|URL|Nama');
    const [id, url, name] = parts;
    if (url && !isJoinUrl(url)) {
      return ctx.reply('URL tidak valid. Tombol join hanya tampil bila URL diawali http:// atau https://. Contoh: -1001234567890|https://t.me/namachannel|Channel Utama');
    }
    setSetting(`${which}_id`, id || '');
    setSetting(`${which}_url`, url || '');
    setSetting(`${which}_name`, name || (which === 'join1' ? 'Channel 1' : 'Grup/Channel 2'));
    logAdmin(ctx.from.id, 'verify_setting', 'settings', which, `${id} ${url}`);
    session.admin = null;
    const note = isJoinUrl(url) ? '' : '\n\nCatatan: URL kosong, jadi tombol join untuk tujuan ini tidak tampil.';
    return respondText(ctx, { text: `✅ Tujuan verifikasi ${which} disimpan.${note}\n\n${verifyText()}`, keyboard: verifyAdminKeyboard() });
  }
  if (admin.action === 'v:whitelist') {
    const user = findUser(text);
    session.admin = null;
    if (!user) return ctx.reply('User tidak ditemukan.');
    if (!user.verified_at) markVerified(user.id, 'whitelist admin');
    logAdmin(ctx.from.id, 'verify_whitelist', 'user', user.telegram_id);
    return respondText(ctx, { text: `✅ User <code>${user.telegram_id}</code> (${escapeHtml(user.username || user.first_name || '-')}) dilewati verifikasi.`, keyboard: verifyAdminKeyboard() });
  }
  return false;
}

export { getSetting };
