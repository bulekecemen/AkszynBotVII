import { config } from '../config.js';
import { getLeaderboard } from '../services/leaderboard.js';
import { leaderboardKeyboard } from '../keyboards/referral.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, rupiah } from '../ui/format.js';
import { t, langOf } from '../ui/messages.js';

export async function showLeaderboard(ctx, user) {
  const lang = langOf(user);
  if (!config.leaderboardEnabled) {
    return respondText(ctx, { text: 'Fitur leaderboard sedang nonaktif.', keyboard: leaderboardKeyboard() });
  }
  const data = getLeaderboard();
  const lines = [t(lang, 'leaderboardTitle')];
  if (data?.buyers?.length) {
    lines.push(
      '🏅 <b>10 Pembeli Teratas</b>',
      `<blockquote>${data.buyers.map((b) => `${b.rank}. ${escapeHtml(b.name)} — ${rupiah(b.total)} (${b.orders} order)`).join('\n')}</blockquote>`,
    );
  } else {
    lines.push('Belum ada data pembeli.');
  }
  if (config.referralEnabled && data?.referrers?.length) {
    lines.push(
      '🤝 <b>10 Referrer Teratas</b>',
      `<blockquote>${data.referrers.map((b) => `${b.rank}. ${escapeHtml(b.name)} — ${rupiah(b.commission)} (${b.refs} rekan)`).join('\n')}</blockquote>`,
    );
  }
  return respondText(ctx, { text: lines.join('\n'), keyboard: leaderboardKeyboard() });
}

export async function handleLeaderboardCallback(ctx, user, parts) {
  await answerCb(ctx);
  return showLeaderboard(ctx, user);
}
