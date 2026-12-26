import { createRequire } from 'node:module';
import { isAdmin } from '../config.js';
import { counts } from '../services/catalog.js';
import { menuBanner, maintenanceBannerText } from '../services/theme.js';
import { isMaintenance } from '../services/settings.js';
import { countUsers } from '../db/users.js';
import { orderStats } from '../db/orders.js';
import { userOrders } from '../services/orders.js';
import { escapeHtml, formatDateShort, formatUptime, rupiah, truncate } from '../ui/format.js';
import { langOf, menuHeading, t } from '../ui/messages.js';
import { mainMenuKeyboard } from '../keyboards/mainMenu.js';
import { respondPhoto, respondRich, respondText } from '../ui/respond.js';

const require = createRequire(import.meta.url);
/** Versi bot dibaca dari package.json saat bot start. */
export const BOT_VERSION = (() => {
  try {
    return String(require('../../package.json').version || '').trim();
  } catch {
    return '';
  }
})();

function versionLine() {
  return BOT_VERSION ? `🤖 Versi bot: ${escapeHtml(BOT_VERSION)}` : '';
}

export function memberLines(user, { admin = false } = {}) {
  const orders = userOrders(user.id, 500);
  const completed = orders.filter((o) => o.status === 'completed');
  const totalSpend = completed.reduce((sum, o) => sum + (Number(o.sell_amount) || 0), 0);
  const botRevenue = Number(orderStats().laba) || 0;
  const name = user.username ? `@${user.username}` : user.first_name || '-';
  const memberCell = user.username
    ? `<a href="tg://user?id=${user.telegram_id}">@${escapeHtml(user.username)}</a>`
    : escapeHtml(name);
  const rows = [
    { icon: '👥', label: 'Member', value: memberCell, plain: name, raw: true },
    { icon: '🆔', label: 'User ID', value: String(user.telegram_id), plain: String(user.telegram_id) },
    { icon: '🧾', label: 'Total Pesanan', value: String(orders.filter((o) => o.status !== 'draft').length), plain: String(orders.filter((o) => o.status !== 'draft').length) },
    { icon: '💸', label: 'Total Transaksi', value: rupiah(totalSpend), plain: rupiah(totalSpend) },
    { icon: '📅', label: 'Bergabung', value: formatDateShort(user.created_at), plain: formatDateShort(user.created_at) },
  ];
  // Pendapatan bot hanya untuk admin toko.
  if (admin) rows.push({ icon: '💰', label: 'Total Pendapatan Bot', value: rupiah(botRevenue), plain: rupiah(botRevenue) });
  rows.push(
    { icon: '👥', label: 'Total Member', value: String(countUsers()), plain: String(countUsers()) },
    { icon: '🕒', label: 'Runtime', value: formatUptime(process.uptime()), plain: formatUptime(process.uptime()) },
  );
  return rows;
}

export function memberBlock(user, options = {}) {
  return [
    '📊 <b>Info Member</b>',
    '<blockquote>',
    ...memberLines(user, options).map((row) => `${row.icon} ${escapeHtml(row.label)}: ${row.raw ? row.value : escapeHtml(row.value)}`),
    '</blockquote>',
  ].join('\n');
}

/** Lebar teks di font monospace (karakter lebar = 2). */
function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    if (code === 0xfe0f || code === 0xfe0e || code === 0x200d) continue;
    if (code >= 0x1100 && (code <= 0x115f || code === 0x2329 || code === 0x232a || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f000 && code <= 0x1faff) || (code >= 0x2600 && code <= 0x27bf))) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

function padWidth(text, width) {
  return `${text}${' '.repeat(Math.max(0, width - displayWidth(text)))}`;
}

/**
 * Tabel teks monospace (dipakai caption foto & fallback rich message).
 * Tanpa emoji di dalam sel: lebar emoji berbeda di tiap HP dan membuat kolom bergeser.
 * Ikon tetap ada di judul tabel.
 */
export function memberTableBlock(user, options = {}) {
  const rows = memberLines(user, options).map((row) => [row.label, truncate(row.plain, 32)]);
  const infoWidth = Math.max(displayWidth('Info'), ...rows.map(([label]) => displayWidth(label))) + 2;
  const detailWidth = Math.max(displayWidth('Detail'), ...rows.map(([, value]) => displayWidth(value)));
  const line = (a, b) => `${padWidth(a, infoWidth)}│ ${b}`;
  const table = [
    line('Info', 'Detail'),
    `${'─'.repeat(infoWidth)}┼${'─'.repeat(detailWidth + 1)}`,
    ...rows.map(([a, b]) => line(a, b)),
  ].join('\n');
  return ['📊 <b>Info Member</b>', `<pre>${escapeHtml(table)}</pre>`].join('\n');
}

/** HTML rich message: tabel Info/Detail dalam bagian lipat. */
export function buildMainMenuRich({ user, banner, lang, maintenance, admin = false }) {
  const rows = memberLines(user, { admin })
    .map((row) => {
      const value = row.raw ? row.value : escapeHtml(row.value);
      return `<tr><td align="left" valign="middle">${row.icon} ${escapeHtml(row.label)}</td><td align="left" valign="middle">${value}</td></tr>`;
    })
    .join('');
  const parts = [];
  const head = menuHeading(banner.storeName, lang).replace(/<\/?[^>]+>/g, '');
  parts.push(`<p><b>${escapeHtml(head.split('\n')[0])}</b>\n${escapeHtml(head.split('\n').slice(1).join(' '))}</p>`);
  if (banner.photo && /^https?:\/\//i.test(banner.photo)) parts.push(`<img src="${escapeHtml(banner.photo)}"/>`);
  if (banner.text) parts.push(`<p>📝 ${escapeHtml(banner.text)}</p>`);
  if (maintenance) parts.push(`<p>🚧 <b>${escapeHtml(t(lang, 'maintenance'))}</b></p>`);
  if (banner.announcement) parts.push(`<p>📢 ${escapeHtml(banner.announcement)}</p>`);
  parts.push([
    '<details open><summary>📊 Tap untuk melihat Info Member</summary>',
    '<table bordered striped>',
    '<tr><th align="center" valign="middle">Info</th><th align="center" valign="middle">Detail</th></tr>',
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
  if (BOT_VERSION) parts.push(`<p>🤖 Versi bot: ${escapeHtml(BOT_VERSION)}</p>`);
  return parts.join('\n');
}

/**
 * Caption foto menu (batas Telegram 1024 karakter). Bagian dipangkas berurutan
 * (tentang, pengumuman, kontak, teks, maintenance, lalu tabel) agar tetap muat.
 */
export function buildMenuCaption({ user, banner, lang, maintenance, admin = false }) {
  const sections = [
    ['text', banner.text ? `📝 ${escapeHtml(banner.text)}` : ''],
    ['maint', maintenance ? `🚧 <b>${escapeHtml(t(lang, 'maintenance'))}</b>` : ''],
    ['announce', banner.announcement ? `📢 ${escapeHtml(banner.announcement)}` : ''],
    ['about', banner.about ? `📄 <b>Tentang ${escapeHtml(banner.storeName)}</b>\n<blockquote>${escapeHtml(banner.about)}</blockquote>` : ''],
    ['support', banner.supportContact ? `☎️ Bantuan: ${escapeHtml(banner.supportContact)}` : ''],
  ];
  const active = new Set(sections.map(([key]) => key));
  const make = (withTable = true) => [
    menuHeading(banner.storeName, lang),
    ...sections.filter(([key, value]) => value && active.has(key)).map(([, value]) => `\n${value}`),
    withTable ? `\n${memberTableBlock(user, { admin })}` : '',
    `\n\n${escapeHtml(t(lang, 'chooseCategory'))}`,
    versionLine() ? `\n${versionLine()}` : '',
  ].join('');
  let caption = make(true);
  for (const key of ['about', 'announce', 'support', 'text', 'maint']) {
    if (caption.length <= 1000) break;
    active.delete(key);
    caption = make(true);
  }
  if (caption.length > 1000) caption = make(false);
  if (caption.length > 1000) {
    caption = [menuHeading(banner.storeName, lang), escapeHtml(t(lang, 'chooseCategory')), versionLine()]
      .filter(Boolean)
      .join('\n\n');
  }
  return caption;
}

/** Saat maintenance, user biasa hanya melihat teks maintenance (tanpa menu/tombol). */
export async function showMaintenanceOnly(ctx) {
  const session = ctx.session;
  if (session) {
    session.history = [];
    session.currentList = null;
    session.lastList = null;
  }
  return respondText(ctx, { text: maintenanceBannerText() });
}

export async function showMainMenu(ctx) {
  const user = ctx.state.user;
  const session = ctx.session;
  const lang = langOf(user);
  const banner = menuBanner();
  const admin = isAdmin(ctx.from?.id ?? ctx.chat?.id);
  const maintenance = isMaintenance();
  // Saat maintenance, user biasa hanya melihat teks maintenance (tanpa menu).
  if (maintenance && !admin) {
    return showMaintenanceOnly(ctx);
  }

  // Menu utama adalah akar navigasi: kosongkan riwayat Kembali.
  if (session) {
    session.history = [];
    session.currentList = null;
    session.lastList = null;
  }

  // Hitung ulang kategori dari layanan yang siap (ready dan stok tidak kosong).
  const catCounts = counts();
  const kb = mainMenuKeyboard({ counts: catCounts, admin, lang: session?.userLang || lang, maintenance });
  // Foto menu/banner (file_id Telegram atau URL http) dikirim sebagai foto dengan caption
  // karena file_id tidak bisa dipakai di rich message. Tanpa foto, menu memakai rich message
  // agar tabel Info Member tampil sebagai tabel asli Telegram.
  if (banner.photo) {
    try {
      return await respondPhoto(ctx, banner.photo, buildMenuCaption({ user, banner, lang, maintenance, admin }), kb);
    } catch (err) {
      console.warn('[menu] gagal kirim foto menu:', err?.description || err?.message || err);
    }
  }

  const richHtml = buildMainMenuRich({ user, banner, lang, maintenance, admin });

  const lines = [menuHeading(banner.storeName, lang), ''];
  if (banner.text) lines.push(`📝 ${escapeHtml(banner.text)}`);
  if (maintenance) lines.push('', `🚧 <b>${escapeHtml(t(lang, 'maintenance'))}</b>`);
  if (banner.announcement) lines.push('', `📢 ${escapeHtml(banner.announcement)}`);
  lines.push('', memberTableBlock(user, { admin }));
  if (banner.about) lines.push('', `📄 <b>Tentang ${escapeHtml(banner.storeName)}</b>`, `<blockquote>${escapeHtml(banner.about)}</blockquote>`);
  if (banner.supportContact) lines.push(`☎️ Bantuan: ${escapeHtml(banner.supportContact)}`);
  lines.push('', escapeHtml(t(lang, 'chooseCategory')));
  if (BOT_VERSION) lines.push('', versionLine());

  const text = truncate(lines.join('\n'), 4000);

  return respondRich(ctx, { html: richHtml, fallbackText: text, keyboard: kb });
}
