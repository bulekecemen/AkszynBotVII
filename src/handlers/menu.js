import { isAdmin } from '../config.js';
import { counts } from '../services/catalog.js';
import { menuBanner } from '../services/theme.js';
import { isMaintenance } from '../services/settings.js';
import { getBalance } from '../db/balance.js';
import { getDb } from '../db/index.js';
import { countUsers } from '../db/users.js';
import { userOrders } from '../services/orders.js';
import { escapeHtml, formatDateShort, formatUptime, rupiah, truncate } from '../ui/format.js';
import { langOf, menuHeading, t } from '../ui/messages.js';
import { mainMenuKeyboard } from '../keyboards/mainMenu.js';
import { respondPhoto, respondText } from '../ui/respond.js';

export function memberBlock(user) {
  const orders = userOrders(user.id, 500);
  const completed = orders.filter((o) => o.status === 'completed');
  const totalSpend = completed.reduce((sum, o) => sum + (Number(o.sell_amount) || 0), 0);
  const name = user.username ? `@${user.username}` : user.first_name || '-';
  return [
    '📊 <b>Info Member</b>',
    '<blockquote>',
    `👤 Nama: ${escapeHtml(name)}`,
    `🆔 User ID: <code>${user.telegram_id}</code>`,
    `🧾 Total Pesanan: ${orders.filter((o) => o.status !== 'draft').length}`,
    `💸 Total Transaksi: ${rupiah(totalSpend)}`,
    `💰 Saldo: ${rupiah(getBalance(user.id))}`,
    `📅 Bergabung: ${formatDateShort(user.created_at)}`,
    `👥 Total Member: ${countUsers()}`,
    `⌛ Runtime: ${formatUptime(process.uptime())}`,
    '</blockquote>',
  ].join('\n');
}

export async function showMainMenu(ctx) {
  const user = ctx.state.user;
  const session = ctx.session;
  const lang = langOf(user);
  const banner = menuBanner();
  const admin = isAdmin(ctx.from?.id ?? ctx.chat?.id);
  const maintenance = isMaintenance();

  // Hitung ulang kategori secara langsung dari DB.
  const totalActive = getDb().prepare('SELECT COUNT(*) AS n FROM services WHERE active = 1').get().n;
  const catCounts = { ...counts(), semua: totalActive };

  const lines = [menuHeading(banner.storeName, lang), ''];
  if (banner.text) lines.push(`📝 ${escapeHtml(banner.text)}`);
  if (maintenance) lines.push('', `🚧 <b>${escapeHtml(t(lang, 'maintenance'))}</b>`);
  if (banner.announcement) lines.push('', `📢 ${escapeHtml(banner.announcement)}`);
  lines.push('', memberBlock(user));
  if (banner.about) lines.push('', `📄 <b>Tentang ${escapeHtml(banner.storeName)}</b>`, `<blockquote>${escapeHtml(banner.about)}</blockquote>`);
  if (banner.supportContact) lines.push(`☎️ Bantuan: ${escapeHtml(banner.supportContact)}`);
  lines.push('', escapeHtml(t(lang, 'chooseCategory')));

  const text = truncate(lines.join('\n'), 4000);
  const kb = mainMenuKeyboard({ counts: catCounts, admin, lang: session?.userLang || lang, maintenance });

  if (banner.photo) {
    if (text.length <= 1000) return respondPhoto(ctx, banner.photo, text, kb);
    await ctx.replyWithPhoto(banner.photo).catch(() => {});
  }
  return respondText(ctx, { text, keyboard: kb });
}
