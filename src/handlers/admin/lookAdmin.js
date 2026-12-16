import { logAdmin } from '../../db/adminLog.js';
import { getSetting, setSetting } from '../../db/settings.js';
import { storeSettings, resetPanelSettings } from '../../services/settings.js';
import { lookAdminKeyboard } from '../../keyboards/admin.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml } from '../../ui/format.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';

const TEXT_KEYS = {
  store_name: 'store_name',
  banner_text: 'banner_text',
  about: 'store_about',
  announcement: 'announcement',
  contact: 'support_contact',
  manual_info: 'manual_payment_info',
};

const PROMPTS = {
  store_name: '🏪 Kirim nama toko baru.',
  banner_text: '📝 Kirim teks banner menu utama (maks 300 karakter).',
  about: 'ℹ️ Kirim teks "Tentang Toko" (maks 600 karakter).',
  announcement: '📢 Kirim teks pengumuman (maks 300 karakter).',
  contact: '☎️ Kirim kontak bantuan (mis. @admin atau nomor WA).',
  manual_info: '💸 Kirim info rekening/tujuan transfer manual (maks 300 karakter).',
  menu_photo: '🖼️ Kirim satu foto untuk menu utama.',
};

function lookText() {
  const s = storeSettings();
  return [
    '🎨 <b>Tampilan Toko</b>',
    `<blockquote>Nama toko: ${escapeHtml(s.storeName)}\nBanner: ${s.bannerActive ? 'aktif' : 'mati'}\nTeks banner: ${escapeHtml(s.bannerText ? s.bannerText.slice(0, 80) : '-')}\nFoto menu: ${s.menuPhoto ? 'terpasang' : 'belum ada'}\nTentang: ${escapeHtml(s.about ? s.about.slice(0, 60) : '-')}\nPengumuman: ${escapeHtml(s.announcement ? s.announcement.slice(0, 60) : '-')}\nKontak bantuan: ${escapeHtml(s.supportContact || '-')}\nInfo transfer: ${escapeHtml((getSetting('manual_payment_info', '') || '(default .env)').slice(0, 60))}</blockquote>`,
  ].join('\n');
}

export async function viewLookAdmin(ctx) {
  return respondText(ctx, { text: lookText(), keyboard: lookAdminKeyboard() });
}

export async function handleLookAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action) {
    await answerCb(ctx);
    return viewLookAdmin(ctx);
  }
  if (action === 'banner_toggle') {
    const next = getSetting('banner_active', '1') === '1' ? '0' : '1';
    setSetting('banner_active', next);
    logAdmin(ctx.from.id, 'banner_toggle', 'settings', 'banner_active', next);
    await answerCb(ctx, next === '1' ? 'Banner dinyalakan.' : 'Banner dimatikan.');
    return viewLookAdmin(ctx);
  }
  if (action === 'menu_photo_clear') {
    setSetting('menu_photo_file_id', '');
    setSetting('banner_menu_file_id', '');
    logAdmin(ctx.from.id, 'menu_photo_clear', 'settings', 'menu_photo');
    await answerCb(ctx, 'Foto menu dihapus.');
    return viewLookAdmin(ctx);
  }
  if (action === 'menu_photo_test') {
    const photo = storeSettings().menuPhoto || storeSettings().bannerPhoto;
    if (!photo) {
      await answerCb(ctx, 'Belum ada foto menu. Tekan 🖼️ Foto Menu untuk memasang.', true);
      return viewLookAdmin(ctx);
    }
    await answerCb(ctx, 'Mengirim tes foto menu...');
    try {
      const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id;
      await ctx.telegram.sendPhoto(chatId, photo, {
        caption: '🖼️ <b>Tes foto menu</b>\nJika foto ini tampil, foto menu siap dipakai di menu utama.',
        parse_mode: 'HTML',
      });
    } catch (err) {
      const reason = err?.description || err?.message || String(err);
      logAdmin(ctx.from.id, 'menu_photo_test_fail', 'settings', 'menu_photo', reason.slice(0, 120));
      return respondText(ctx, {
        text: `❌ <b>Tes foto menu gagal</b>\n<blockquote>${escapeHtml(reason)}</blockquote>Kirim ulang foto menu (atau kirim URL gambar http/https) lewat tombol 🖼️ Foto Menu.`,
        keyboard: lookAdminKeyboard(),
      });
    }
    return viewLookAdmin(ctx);
  }
  if (TEXT_KEYS[action] || action === 'menu_photo') {
    await answerCb(ctx);
    session.admin = { action: `look:${action}` };
    const rows = action === 'menu_photo' ? [[{ text: '🗑️ Hapus Foto Menu', callback_data: 'adm:look:menu_photo_clear' }], [{ text: '❌ Batal', callback_data: 'adm:look' }]] : undefined;
    return respondText(ctx, {
      text: PROMPTS[action],
      keyboard: rows ? { reply_markup: { inline_keyboard: rows } } : undefined,
    });
  }
  return answerCb(ctx);
}

export async function handleLookAdminText(ctx, session, admin, text) {
  if (!admin.action?.startsWith('look:')) return false;
  const key = admin.action.slice(5);
  if (key === 'menu_photo') {
    const value = String(text).trim();
    if (!/^https?:\/\/\S+$/i.test(value)) {
      return respondText(ctx, {
        text: '❌ Kirim satu foto (bukan teks), atau kirim URL gambar yang diawali http:// atau https://.',
        keyboard: keyboard([[button('❌ Batal', 'adm:look')]]),
      });
    }
    setSetting('menu_photo_file_id', value);
    setSetting('banner_menu_file_id', value);
    logAdmin(ctx.from.id, 'menu_photo_update', 'settings', 'menu_photo_file_id', value.slice(0, 80));
    session.admin = null;
    return respondText(ctx, { text: `✅ URL foto menu disimpan.\n\n${lookText()}`, keyboard: lookAdminKeyboard() });
  }
  const settingKey = TEXT_KEYS[key];
  if (!settingKey) return false;
  const value = String(text).trim().slice(0, 600);
  setSetting(settingKey, value);
  if (settingKey === 'banner_text') setSetting('banner_text', value.slice(0, 300));
  if (settingKey === 'announcement') setSetting('announcement', value.slice(0, 300));
  if (settingKey === 'support_contact') setSetting('support_contact', value.slice(0, 150));
  if (settingKey === 'manual_payment_info') setSetting('manual_payment_info', value.slice(0, 300));
  logAdmin(ctx.from.id, 'setting_update', 'settings', settingKey, value.slice(0, 80));
  session.admin = null;
  return respondText(ctx, { text: `✅ Pengaturan disimpan.\n\n${lookText()}`, keyboard: lookAdminKeyboard() });
}

export async function handleLookPhoto(ctx, session, admin) {
  if (admin?.action !== 'look:menu_photo') return false;
  const fileId = mediaFileId(ctx.message);
  if (!fileId) return false;
  setSetting('menu_photo_file_id', fileId);
  setSetting('banner_menu_file_id', fileId);
  logAdmin(ctx.from.id, 'menu_photo_update', 'settings', 'menu_photo_file_id');
  session.admin = null;
  await ctx.reply('✅ Foto menu disimpan. Foto tampil di menu utama. Tekan 🖼️ Tes Foto Menu di Panel untuk mengecek.', {
    reply_markup: { inline_keyboard: [[{ text: '🖼️ Tes Foto Menu', callback_data: 'adm:look:menu_photo_test' }, { text: '🗑️ Hapus Foto', callback_data: 'adm:look:menu_photo_clear' }]] },
  });
  return true;
}

/** Ambil file_id dari foto atau dokumen gambar yang dikirim admin. */
export function mediaFileId(message) {
  const photo = message?.photo;
  if (Array.isArray(photo) && photo.length) return photo[photo.length - 1]?.file_id || null;
  const doc = message?.document;
  if (doc?.file_id && /^image\//i.test(String(doc.mime_type || ''))) return doc.file_id;
  return null;
}

export { resetPanelSettings };
