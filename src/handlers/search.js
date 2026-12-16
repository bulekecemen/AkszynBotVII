import { config } from '../config.js';
import { searchServices } from '../services/catalog.js';
import { searchResultKeyboard } from '../keyboards/catalog.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, truncate } from '../ui/format.js';
import { t, langOf } from '../ui/messages.js';

export async function promptSearch(ctx, session, catKey = 'semua') {
  session.awaiting = 'search';
  session.search = { catKey, awaiting: true };
  return respondText(ctx, {
    text: '🔎 <b>Cari layanan</b>\nKetik kata kunci nama layanan atau kategori, misalnya <i>diamond</i>, <i>netflix</i>, atau <i>smm</i>.',
    keyboard: keyboard([[button('❌ Batal', 'm:main')]]),
  });
}

export function renderSearch(ctx, session, page = 1) {
  const { text, rows } = session.search || {};
  const user = ctx.state.user;
  const lang = langOf(user);
  const pages = Math.max(1, Math.ceil((rows?.length || 0) / config.pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const items = (rows || []).slice((current - 1) * config.pageSize, current * config.pageSize);
  if (!rows?.length) {
    return respondText(ctx, {
      text: `🔎 <b>Hasil pencarian: ${escapeHtml(text || '')}</b>\n\n${t(lang, 'noResult')}`,
      keyboard: keyboard([[button('🔎 Cari Lagi', 'cari:semua')], [button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  const lines = [
    `🔎 <b>Hasil pencarian: ${escapeHtml(text)}</b>`,
    `<blockquote>${rows.length} layanan ditemukan\nHalaman ${current} / ${pages}</blockquote>`,
  ];
  return respondText(ctx, {
    text: truncate(lines.join('\n'), 3800),
    keyboard: searchResultKeyboard(items, current, pages),
  });
}

export async function runSearch(ctx, session, text) {
  session.awaiting = null;
  const clean = String(text || '').trim();
  if (!clean) return promptSearch(ctx, session, session.search?.catKey || 'semua');
  const rows = searchServices(clean);
  session.search = { catKey: 'semua', text: clean, rows, page: 1 };
  return renderSearch(ctx, session, 1);
}

export async function handleSearchCallback(ctx, session, parts) {
  await answerCb(ctx);
  if (parts[1] === 'q') return renderSearch(ctx, session, Number(parts[2]) || 1);
  return respondText(ctx, { text: 'Ketik /start untuk membuka menu.', keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]) });
}
