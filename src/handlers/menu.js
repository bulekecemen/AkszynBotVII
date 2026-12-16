import { isAdmin } from '../config.js';
import { counts } from '../services/catalog.js';
import { menuBanner } from '../services/theme.js';
import { isMaintenance } from '../services/settings.js';
import { getDb } from '../db/index.js';
import { countUsers } from '../db/users.js';
import { orderStats } from '../db/orders.js';
import { userOrders } from '../services/orders.js';
import { escapeHtml, formatDateShort, formatUptime, rupiah, truncate } from '../ui/format.js';
import { langOf, menuHeading, t } from '../ui/messages.js';
import { mainMenuKeyboard } from '../keyboards/mainMenu.js';
import { respondPhoto, respondRich, respondText } from '../ui/respond.js';

export function memberLines(user) {
  const orders = userOrders(user.id, 500);
  const completed = orders.filter((o) => o.status === 'completed');
  const totalSpend = completed.reduce((sum, o) => sum + (Number(o.sell_amount) || 0), 0);
  const botRevenue = Number(orderStats().laba) || 0;
  const name = user.username ? `@${user.username}` : user.first_name || '-';
  const memberCell = user.username
    ? `<a href="tg://user?id=${user.telegram_id}">@${escapeHtml(user.username)}</a>`
    : escapeHtml(name);
  return [
    { icon: '👥', label: 'Member', value: memberCell, raw: true },
    { icon: '🆔', label: 'User ID', value: String(user.telegram_id) },
    { icon: '🧾', label: 'Total Pesanan', value: String(orders.filter((o) => o.status !== 'draft').length) },
    { icon: '💸', label: 'Total Transaksi', value: rupiah(totalSpend) },
    { icon: '📅', label: 'Bergabung', value: formatDateShort(user.created_at) },
    { icon: '💰', label: 'Total Pendapatan Bot', value: rupiah(botRevenue) },
    { icon: '👥', label: 'Total Member', value: String(countUsers()) },
    { icon: '⏱️', label: 'Runtime', value: formatUptime(process.uptime()) },
  ];
}

export function memberBlock(user) {
  return [
    '📊 <b>Info Member</b>',
    '<blockquote>',
    ...memberLines(user).map((row) => `${row.icon} ${row.label}: ${row.value}`),
    '</blockquote>',
  ].join('\n');
}

/** HTML rich message: tabel Info/Detail dalam bagian lipat. */
export function buildMainMenuRich({ user, banner, lang, maintenance }) {
  const rows = memberLines(user)
    .map((row) => {
      const value = row.raw ? row.value : escapeHtml(row.value);
      return `<tr><td>${row.icon} ${escapeHtml(row.label)}</td><td>${value}</td></tr>`;
    })
    .join('');
  const parts = [];
  const head = menuHeading(banner.storeName, lang).replace(/<\/?[^>]+>/g, '');
  parts.push(`<p><b>${escapeHtml(head.split('\n')[0])}</b>\n${escapeHtml(head.split('\n').slice(1).join(' '))}</p>`);
  if (banner.text) parts.push(`<p>📝 ${escapeHtml(banner.text)}</p>`);
  if (maintenance) parts.push(`<p>🚧 <b>${escapeHtml(t(lang, 'maintenance'))}</b></p>`);
  if (banner.announcement) parts.push(`<p>📢 ${escapeHtml(banner.announcement)}</p>`);
  parts.push([
    '<details open><summary>📊 Tap untuk melihat Info Member</summary>',
    '<table bordered striped>',
    '<tr><th>Info</th><th>Detail</th></tr>',
    rows,
    '</table>',
    '</details>',
  ].join(''));
  if (banner.about) {
    parts.push([
      `<details open><summary>📄 Tentang ${escapeHtml(banner.storeName)}</summary>`,
      `<blockquote>${escapeHtml(banner.about)}</blockquote>`,
      '</details>',
    ].join(''));
  }
  if (banner.supportContact) parts.push(`<p>☎️ Bantuan: ${escapeHtml(banner.supportContact)}</p>`);
  parts.push(`<p>${escapeHtml(t(lang, 'chooseCategory'))}</p>`);
  return parts.join('\n');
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
  const kb = mainMenuKeyboard({ counts: catCounts, admin, lang: session?.userLang || lang, maintenance });
  const richHtml = buildMainMenuRich({ user, banner, lang, maintenance });

  const lines = [menuHeading(banner.storeName, lang), ''];
  if (banner.text) lines.push(`📝 ${escapeHtml(banner.text)}`);
  if (maintenance) lines.push('', `🚧 <b>${escapeHtml(t(lang, 'maintenance'))}</b>`);
  if (banner.announcement) lines.push('', `📢 ${escapeHtml(banner.announcement)}`);
  lines.push('', memberBlock(user));
  if (banner.about) lines.push('', `📄 <b>Tentang ${escapeHtml(banner.storeName)}</b>`, `<blockquote>${escapeHtml(banner.about)}</blockquote>`);
  if (banner.supportContact) lines.push(`☎️ Bantuan: ${escapeHtml(banner.supportContact)}`);
  lines.push('', escapeHtml(t(lang, 'chooseCategory')));

  const text = truncate(lines.join('\n'), 4000);

  if (banner.photo) {
    if (text.length <= 1000) return respondPhoto(ctx, banner.photo, text, kb);
    await ctx.replyWithPhoto(banner.photo).catch(() => {});
  }
  return respondRich(ctx, { html: richHtml, fallbackText: text, keyboard: kb });
}
