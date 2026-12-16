import { config } from '../config.js';
import { referralStats } from '../services/referral.js';
import { storeSettings } from '../services/settings.js';
import { t, langOf } from '../ui/messages.js';
import { referralKeyboard } from '../keyboards/referral.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, rupiah } from '../ui/format.js';

export async function showReferral(ctx, user) {
  const lang = langOf(user);
  if (!config.referralEnabled) {
    return respondText(ctx, { text: 'Fitur referral sedang nonaktif.', keyboard: referralKeyboard() });
  }
  const username = String(storeSettings().botUsername || config.botUsername || '').replace(/^@/, '');
  const link = username ? `https://t.me/${username}?start=ref_${user.telegram_id}` : '(BOT_USERNAME belum diatur)';
  const stats = referralStats(user.id);
  const lines = [
    t(lang, 'referralTitle'),
    `<blockquote>Link referral Anda:\n<code>${escapeHtml(link)}</code>\nJumlah rekan: ${stats.count}\nTotal komisi: ${rupiah(stats.total)}\nKomisi: ${config.referralCommissionPercent}% dari omzet order selesai rekan Anda.</blockquote>`,
    'Bagikan link ini ke teman. Komisi masuk otomatis ke saldo saat order rekan selesai.',
  ];
  return respondText(ctx, { text: lines.join('\n'), keyboard: referralKeyboard() });
}

export async function handleReferralCallback(ctx, user, parts) {
  await answerCb(ctx);
  if (parts[1] === 'menu') return showReferral(ctx, user);
  return answerCb(ctx);
}
