import { config, qrisProviderName, qrisApiKeyValue } from '../../config.js';
import { logAdmin } from '../../db/adminLog.js';
import { isOwnerCtx } from '../../middlewares/adminGuard.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, truncate } from '../../ui/format.js';
import { findDef, displayValue, setEnvValue } from '../../services/envSettings.js';

/** Daftar fitur baru yang bisa diaktifkan/nonaktifkan dari panel. */
const TOGGLES = [
  { env: 'VOUCHER_ENABLED', label: '🎟️ Voucher diskon' },
  { env: 'REFERRAL_ENABLED', label: '🤝 Program referral' },
  { env: 'REVIEW_ENABLED', label: '⭐ Rating & testimoni' },
  { env: 'PAYMENT_AUTO_ENABLED', label: '📱 Pembayaran QRIS otomatis (saldo & order)' },
  { env: 'SPIN_ENABLED', label: '🎁 Spin hadiah harian' },
];

function statusOf(env) {
  const def = findDef(env);
  return def ? Boolean(config[def.key]) : false;
}

function channelText() {
  if (config.reviewChannelId) return String(config.reviewChannelId);
  if (config.backupChannelId) return `${config.backupChannelId} (fallback BACKUP_CHANNEL_ID)`;
  if (config.adminGroupId) return `${config.adminGroupId} (fallback ADMIN_GROUP_ID)`;
  return 'belum diatur';
}

function featureText() {
  const lines = [
    '✨ <b>Aktivasi Fitur Baru</b>',
    '<blockquote>Semua fitur bisa diaktifkan atau dimatikan dari sini tanpa edit database atau file .env. Perubahan langsung berlaku.</blockquote>',
  ];
  for (const item of TOGGLES) {
    lines.push(`${item.label}: <b>${statusOf(item.env) ? 'AKTIF' : 'NONAKTIF'}</b>`);
  }
  lines.push(
    `💸 Komisi referral: <b>${config.referralCommissionPercent}%</b>`,
    `📢 Channel testimoni: <code>${escapeHtml(channelText())}</code>`,
    `📱 Provider QRIS: <code>${escapeHtml(qrisProviderName() || 'belum diatur')}</code> · API key: ${qrisApiKeyValue() ? 'terisi' : 'belum diisi'}`,
    '',
    'Diskon tier member, poin, riwayat order, struk PDF, dan tombol Beli Lagi selalu aktif.',
  );
  return lines.join('\n');
}

function featureKeyboard() {
  const rows = TOGGLES.map((item) => {
    const on = statusOf(item.env);
    const text = truncate(`${on ? '✅' : '❌'} ${item.label}: ${on ? 'AKTIF' : 'NONAKTIF'}`, 40);
    return [button(text, `adm:feat:tog:${item.env}`)];
  });
  rows.push([
    button(`💸 Komisi referral (${config.referralCommissionPercent}%)`, 'adm:feat:edit:REFERRAL_COMMISSION_PERCENT'),
  ]);
  rows.push([
    button(truncate(`📢 Channel testimoni: ${channelText()}`, 40), 'adm:feat:edit:REVIEW_CHANNEL_ID'),
  ]);
  rows.push([button('🎟️ Kelola Voucher', 'adm:vcr:list'), button('🔌 Provider & Key QRIS', 'adm:env:sec:provider-qris:1')]);
  rows.push([button('⚙️ Semua Pengaturan .env', 'adm:env'), button('◀️ Panel Admin', 'adm:home')]);
  return keyboard(rows);
}

async function showFeaturePanel(ctx) {
  return respondText(ctx, { text: featureText(), keyboard: featureKeyboard() });
}

function typeNote(def) {
  if (def.type === 'number') return 'angka (contoh 2 atau 2,5)';
  if (def.type === 'string') return 'teks ID channel (-100...) atau @username';
  return 'teks';
}

export async function handleFeatureAdmin(ctx, session, args) {
  const action = args[0];
  if (!action) {
    await answerCb(ctx);
    return showFeaturePanel(ctx);
  }
  if (action === 'tog') {
    const env = args[1];
    const def = findDef(env);
    if (!def || def.type !== 'bool') return answerCb(ctx, 'Fitur tidak dikenal.', true);
    const next = !Boolean(config[def.key]);
    const result = setEnvValue(env, next ? 'true' : 'false');
    if (!result.ok) return answerCb(ctx, result.reason, true);
    logAdmin(ctx.from.id, 'env_change', 'settings', env, next ? 'true' : 'false');
    await answerCb(ctx, `${next ? '✅' : '❌'} ${env} = ${next ? 'true' : 'false'}`);
    return showFeaturePanel(ctx);
  }
  if (action === 'edit') {
    const env = args[1];
    const def = findDef(env);
    if (!def) return answerCb(ctx, 'Pengaturan tidak dikenal.', true);
    if (def.secret && !isOwnerCtx(ctx)) return answerCb(ctx, '⛔ Hanya OWNER toko yang bisa mengubah nilai rahasia ini.', true);
    await answerCb(ctx);
    session.admin = { action: `feat:${env}` };
    return respondText(ctx, {
      text: `✏️ <b>Ubah ${escapeHtml(env)}</b>\n<blockquote>${escapeHtml(def.label)}\nNilai sekarang: <code>${escapeHtml(displayValue(def))}</code>\nTipe: ${escapeHtml(typeNote(def))}</blockquote>Kirim nilai baru. Ketuk Batal untuk kembali.`,
      keyboard: keyboard([[button('❌ Batal', 'adm:feat')]]),
    });
  }
  await answerCb(ctx);
  return showFeaturePanel(ctx);
}

export async function handleFeatureAdminText(ctx, session, admin, text) {
  if (!admin?.action?.startsWith('feat:')) return false;
  const env = admin.action.slice(5);
  const def = findDef(env);
  session.admin = null;
  if (!def) {
    return respondText(ctx, { text: 'Pengaturan tidak dikenal.', keyboard: keyboard([[button('◀️ Aktivasi Fitur', 'adm:feat')]]) });
  }
  const result = setEnvValue(env, text);
  if (!result.ok) {
    session.admin = { action: `feat:${env}` };
    return respondText(ctx, {
      text: `❌ ${escapeHtml(result.reason)}\nKirim nilai lain untuk <code>${escapeHtml(env)}</code>.`,
      keyboard: keyboard([[button('❌ Batal', 'adm:feat')]]),
    });
  }
  logAdmin(ctx.from.id, 'env_change', 'settings', env, def.secret ? '(disembunyikan)' : String(text).slice(0, 80));
  return showFeaturePanel(ctx);
}
