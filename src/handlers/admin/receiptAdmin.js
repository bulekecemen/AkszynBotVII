import { config } from '../../config.js';
import { logAdmin } from '../../db/adminLog.js';
import { getSetting, setSetting } from '../../db/settings.js';
import { renderReceiptImage } from '../../services/receipt.js';
import { storeSettings } from '../../services/settings.js';
import { receiptAdminKeyboard } from '../../keyboards/admin.js';
import { answerCb, respondPhoto, respondText } from '../../ui/respond.js';
import { escapeHtml } from '../../ui/format.js';

function receiptStatusText() {
  const s = storeSettings();
  return [
    '🧾 <b>Struk Digital Bergambar</b>',
    `<blockquote>Status gambar: ${config.receiptImageEnabled ? 'AKTIF (fallback teks otomatis)' : 'nonaktif (pakai struk teks)'}\nLogo: ${s.receiptLogo ? 'terpasang' : 'default koin emas'}\nWarna tema: ${escapeHtml(s.receiptColor)}\nFooter: ${escapeHtml(s.receiptFooter)}\nTagline: ${escapeHtml(getSetting('store_tagline', 'Bot Top-Up Game, SMM & Voucher'))}\nTombol URL di struk: ${config.receiptButtonsEnabled ? 'aktif' : 'nonaktif'}\nTombol Beli di arsip channel: ${s.archiveHideBuy ? 'disembunyikan' : 'ditampilkan'}</blockquote>Gunakan tombol di bawah untuk mengatur templat. Desain terpusat sehingga semua struk memakai templat yang sama.`,
  ].join('\n');
}

async function sendPreview(ctx) {
  const sample = {
    id: 1024,
    code: 'ORD-PREVIEW',
    service_id: 1,
    service_name: '12 Diamonds — Mobile Legends',
    destination: 'ID 12345678 · Zone 9876',
    qty: 1,
    sell_amount: 8000,
    cost_amount: 7000,
    profit: 1000,
    payment_method: 'balance',
    status: 'completed',
    created_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
  };
  const settings = storeSettings();
  let buffer = null;
  try {
    buffer = renderReceiptImage({ order: sample, settings, logoBuffer: null });
  } catch (err) {
    return ctx.reply(`❌ Render pratinjau gagal: ${escapeHtml(err.message)}`);
  }
  if (!buffer) return ctx.reply('❌ Render gambar tidak tersedia di server ini. Struk teks tetap dipakai.');
  return respondPhoto(ctx, { source: buffer, filename: 'pratinjau-struk.png' }, '🔄 Pratinjau struk dengan pengaturan saat ini.', { reply_markup: receiptAdminKeyboard().reply_markup });
}

export async function handleReceiptAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action) {
    await answerCb(ctx);
    return respondText(ctx, { text: receiptStatusText(), keyboard: receiptAdminKeyboard() });
  }
  if (action === 'preview') {
    await answerCb(ctx, 'Merender pratinjau...');
    return sendPreview(ctx);
  }
  if (action === 'archive') {
    const next = getSetting('receipt_archive_hide_buy', '1') === '1' ? '0' : '1';
    setSetting('receipt_archive_hide_buy', next);
    logAdmin(ctx.from.id, 'receipt_archive_toggle', 'settings', 'receipt_archive_hide_buy', next);
    await answerCb(ctx, next === '1' ? 'Tombol Beli di arsip disembunyikan.' : 'Tombol Beli di arsip ditampilkan.');
    return respondText(ctx, { text: receiptStatusText(), keyboard: receiptAdminKeyboard() });
  }
  const prompts = {
    logo: '🖼️ Kirim URL logo atau kirim satu foto logo untuk struk.',
    color: '🎨 Kirim warna tema hex, contoh: <code>#5b3df5</code>',
    footer: '✍️ Kirim teks footer struk, contoh: <code>Terima kasih sudah berbelanja!</code>',
    tagline: '🏷️ Kirim tagline di bawah nama toko, contoh: <code>Bot Top-Up Game, SMM & Voucher</code>',
  };
  if (prompts[action]) {
    await answerCb(ctx);
    session.admin = { action: `rcpt:${action}` };
    return respondText(ctx, {
      text: prompts[action],
      keyboard: { reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'adm:rcpt' }]] } },
    });
  }
  return answerCb(ctx);
}

export async function handleReceiptAdminText(ctx, session, admin, text) {
  if (!admin.action?.startsWith('rcpt:')) return false;
  const key = admin.action.slice(5);
  const value = String(text).trim();
  if (key === 'logo') {
    if (!/^https?:\/\//i.test(value)) return ctx.reply('Kirim URL logo (https://...) atau kirim foto logo.');
    setSetting('receipt_logo', value);
  } else if (key === 'color') {
    if (!/^#[0-9a-fA-F]{6}$/.test(value)) return ctx.reply('Warna harus format hex 6 digit, contoh #5b3df5.');
    setSetting('receipt_color', value);
  } else if (key === 'footer') {
    setSetting('receipt_footer', value.slice(0, 120));
  } else if (key === 'tagline') {
    setSetting('store_tagline', value.slice(0, 80));
  } else {
    return false;
  }
  logAdmin(ctx.from.id, 'receipt_setting', 'settings', key, value.slice(0, 80));
  session.admin = null;
  return respondText(ctx, { text: `✅ Pengaturan struk disimpan.\n\n${receiptStatusText()}`, keyboard: receiptAdminKeyboard() });
}

export async function handleReceiptAdminPhoto(ctx, session, admin) {
  if (admin?.action !== 'rcpt:logo') return false;
  const photo = ctx.message?.photo;
  const doc = ctx.message?.document;
  const fileId = photo?.[photo.length - 1]?.file_id || (doc?.file_id && /^image\//i.test(String(doc.mime_type || '')) ? doc.file_id : null);
  if (!fileId) return false;
  setSetting('receipt_logo', fileId);
  logAdmin(ctx.from.id, 'receipt_logo_update', 'settings', 'receipt_logo');
  session.admin = null;
  await ctx.reply('✅ Logo struk disimpan.', { reply_markup: { inline_keyboard: [[{ text: '🔄 Pratinjau Struk', callback_data: 'adm:rcpt:preview' }]] } });
  return true;
}
