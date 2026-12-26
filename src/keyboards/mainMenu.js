import { Markup } from 'telegraf';
import { config, isAiEnabled } from '../config.js';
import { CATEGORIES } from '../services/catalog.js';
import { t } from '../ui/messages.js';
import { chunk, truncateButton } from '../ui/format.js';

// Telegram hanya mendukung tiga warna tombol: merah, biru, hijau.
const BUTTON_STYLES = ['danger', 'primary', 'success'];

export function keyboard(rows) {
  const markup = Markup.inlineKeyboard(rows.filter((row) => row && row.length));
  let index = 0;
  for (const row of markup.reply_markup.inline_keyboard) {
    for (const btn of row) {
      btn.style = BUTTON_STYLES[index % BUTTON_STYLES.length];
      index += 1;
    }
  }
  return markup;
}

export function button(text, callback_data) {
  return Markup.button.callback(text, callback_data);
}

export function urlButton(text, url) {
  return Markup.button.url(text, url);
}

export function mainMenuKeyboard({ counts, admin = false, lang = 'id', maintenance = false } = {}) {
  const rows = [];
  const catButtons = CATEGORIES.filter((c) => c.key !== 'semua' && (counts[c.key] || c.key === 'semua')).map((c) =>
    button(truncateButton(`${c.emoji} ${c.short} (${counts[c.key] || 0})`, 30), `cat:${c.key}:1`),
  );
  const allButton = button(truncateButton(`🔎 Semua (${counts.semua || 0})`, 30), 'cat:semua:1');
  rows.push(...chunk([allButton, ...catButtons], 2));
  rows.push([button(t(lang, 'topup'), 'bal:menu'), button(t(lang, 'orders'), 'hist:list')]);
  const extras = [button(t(lang, 'search'), 'cari:semua'), button(t(lang, 'guide'), 'panduan')];
  rows.push(extras);
  // Jasa sosmed hanya tampil bila fitur aktif dan user berhak memakainya.
  // Ditempatkan di tengah menu (bukan di bawah) agar mudah dijangkau.
  if (config.smmPanelEnabled && (!config.smmPanelAdminOnly || admin)) {
    rows.push([button('📈 Jasa sosmed', 'smm:menu')]);
  }
  if (isAiEnabled()) rows.push([button(t(lang, 'ai'), 'ai:open')]);
  if (config.leaderboardEnabled) rows.push([button(t(lang, 'leaderboard'), 'lb:top')]);
  if (config.referralEnabled) rows.push([button(t(lang, 'referral'), 'ref:menu')]);
  if (config.langToggleEnabled) {
    rows.push([button('🌏 Bahasa / Language', 'lang:menu')]);
  }
  if (admin) rows.push([button(t(lang, 'admin'), 'adm:home')]);
  if (maintenance) rows.push([button(t(lang, 'mainMenu'), 'm:main')]);
  return keyboard(rows);
}
