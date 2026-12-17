import { config, maskSecret, isAutoTopupEnabled, qrisProviderName } from '../../config.js';
import { logAdmin } from '../../db/adminLog.js';
import { getSetting, setSetting } from '../../db/settings.js';
import { depositSummary, refreshDeposit } from '../../services/deposit.js';
import { workerStatus } from '../../db/provider.js';
import { backupInfoText, backupSummary } from '../../services/backup.js';
import { storeSettings, resetPanelSettings } from '../../services/settings.js';
import { connectionAdminKeyboard } from '../../keyboards/admin.js';
import { isOwnerCtx } from '../../middlewares/adminGuard.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, rupiah, formatDate } from '../../ui/format.js';

function connText() {
  const deposit = depositSummary();
  const worker = workerStatus();
  const set = storeSettings();
  return [
    '🔌 <b>Koneksi API</b>',
    `<blockquote>Mode: ${config.webhookUrl ? 'Webhook' : 'Long Polling'}\nDRY_RUN: ${config.dryRun ? 'AKTIF (order tidak dikirim ke provider)' : 'nonaktif'}\nAPI key SekaliPay: ${maskSecret(config.sekalipayApiKey)} (dari .env/panel)\nSecret webhook SekaliPay: ${maskSecret(config.sekalipayWebhookSecret)} (dari .env/panel)\nAPI merchant: ${maskSecret(config.merchantApiKey)} · secret merchant: ${maskSecret(config.merchantSecretKey)}\nURL publik: ${escapeHtml(set.publicUrlOverride || config.publicUrl || '-')}\nWebhook bot: ${escapeHtml(config.webhookUrl || '-')}\nDeposit tersedia: ${deposit.available === null ? 'belum ada snapshot' : rupiah(deposit.available)}${deposit.at ? ` (${formatDate(deposit.at)})` : ''}\nRust worker: ${config.useRustWorker ? `aktif (${worker.alive ? 'heartbeat hidup' : 'heartbeat mati'})` : 'nonaktif (Node langsung)'}\nIsi saldo otomatis: ${isAutoTopupEnabled() ? `aktif (${qrisProviderName()})` : 'nonaktif'}</blockquote>`,
    '🔐 <b>Backup SQLite</b>',
    `<blockquote>${escapeHtml(backupInfoText())}\nBackup terakhir: ${escapeHtml(backupSummary().lastText)}</blockquote>`,
    '<i>API key dan secret bisa diatur di .env atau Panel → Pengaturan .env (disimpan di database), dan tidak pernah ditampilkan penuh.</i>',
  ].join('\n');
}

export async function viewConnectionAdmin(ctx) {
  return respondText(ctx, { text: connText(), keyboard: connectionAdminKeyboard() });
}

export async function handleConnectionAdmin(ctx, session, rest) {
  const action = rest[0];
  if (!action) {
    await answerCb(ctx);
    return viewConnectionAdmin(ctx);
  }
  if (action === 'public_url') {
    await answerCb(ctx);
    session.admin = { action: 'conn:public_url' };
    return respondText(ctx, {
      text: 'Kirim URL publik server, contoh: <code>https://toko.example.com</code>',
      keyboard: { reply_markup: { inline_keyboard: [[{ text: '❌ Batal', callback_data: 'adm:conn' }]] } },
    });
  }
  if (action === 'reset') {
    if (!isOwnerCtx(ctx)) return answerCb(ctx, 'Hanya OWNER yang bisa mengembalikan pengaturan ke .env.', true);
    resetPanelSettings();
    logAdmin(ctx.from.id, 'settings_reset_env', 'settings', 'panel');
    await answerCb(ctx, 'Pengaturan panel dan .env dikembalikan ke file .env.');
    return viewConnectionAdmin(ctx);
  }
  if (action === 'deposit') {
    await answerCb(ctx, 'Mengambil saldo deposit...');
    const balance = await refreshDeposit();
    return respondText(ctx, {
      text: balance === null
        ? '❌ Gagal mengambil deposit provider. Cek API key / koneksi.'
        : `✅ Deposit terbaru: <b>${rupiah(balance)}</b>\nTersedia setelah hold: ${rupiah(depositSummary().available ?? 0)}`,
      keyboard: connectionAdminKeyboard(),
    });
  }
  return answerCb(ctx);
}

export async function handleConnectionAdminText(ctx, session, admin, text) {
  if (admin.action !== 'conn:public_url') return false;
  const url = String(text).trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/i.test(url)) return ctx.reply('URL tidak valid. Harus diawali http:// atau https://');
  setSetting('public_url_override', url);
  logAdmin(ctx.from.id, 'public_url_change', 'settings', 'public_url_override', url);
  session.admin = null;
  return respondText(ctx, { text: `✅ URL publik disimpan.\n\n${connText()}`, keyboard: connectionAdminKeyboard() });
}

export { getSetting };
