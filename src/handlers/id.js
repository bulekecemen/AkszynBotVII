import { getBalance } from '../db/balance.js';
import { rupiah, formatDateShort } from '../ui/format.js';
import { escapeHtml } from '../ui/format.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { respondText } from '../ui/respond.js';

export async function showId(ctx, user) {
  const lines = [
    '🆔 <b>Info Akun Anda</b>',
    `<blockquote>Nama: ${escapeHtml(user.first_name || '-')}\nUsername: ${user.username ? `@${escapeHtml(user.username)}` : '-'}\nTelegram ID: <code>${user.telegram_id}</code>\nUser ID: <code>${user.id}</code>\nSaldo: ${rupiah(getBalance(user.id))}\nBergabung: ${formatDateShort(user.created_at)}\nStatus: ${user.verified_at ? '✅ Terverifikasi' : 'Belum verifikasi'}</blockquote>`,
  ];
  return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
}
