import { CATEGORIES, CATEGORY_MAP, activeFiltersText, defaultFilters, pageOf } from '../services/catalog.js';
import { getServiceRow, rowToVariant } from '../db/catalog.js';
import { serviceAvailable, serviceDisplayName } from '../services/orders.js';
import { isMaintenance } from '../services/settings.js';
import { chipsKeyboard, detailKeyboard, gameItemLabels, itemButton, itemEmoji, listNavKeyboard } from '../keyboards/catalog.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { answerCb, respondText } from '../ui/respond.js';
import { escapeHtml, rupiah, truncate } from '../ui/format.js';
import { t, langOf } from '../ui/messages.js';
import { startBuy } from '../scenes/buyWizard.js';
import { promptSearch } from './search.js';
import { showMainMenu } from './menu.js';

const STAGED_PRIMARY = { game: 'game', digital: 'jenis', pulsa: 'produk' };

/** Mundur satu tahap pada menu bertahap (region → pilihan utama → menu utama). */
function stepBackFilters(catKey, raw) {
  const primary = STAGED_PRIMARY[catKey];
  if (!primary) return null;
  const next = { ...(raw || {}) };
  if (next.region !== undefined) {
    delete next.region;
    return next;
  }
  if (next[primary] && next[primary] !== 'all' && next[primary] !== 'semua') {
    next[primary] = 'all';
    return next;
  }
  return null;
}

function pushHistory(session, catKey, page) {
  if (!Array.isArray(session.history)) session.history = [];
  const current = session.currentList;
  const basePage = current && current.catKey === catKey ? current.page : Number(page) || 1;
  session.history.push({
    catKey,
    page: basePage,
    filters: JSON.parse(JSON.stringify(session.filters[catKey] || {})),
  });
  if (session.history.length > 30) session.history.splice(0, session.history.length - 30);
}

export async function showCategory(ctx, session, catKey, page = 1) {
  if (!CATEGORY_MAP.has(catKey)) catKey = 'semua';
  const filters = defaultFilters(catKey, session.filters[catKey] || {});
  session.filters[catKey] = filters;
  const result = pageOf(catKey, filters, page, '');
  const category = CATEGORY_MAP.get(catKey);
  const maint = isMaintenance() ? '\n🚧 Sistem sedang dalam perbaikan maintenance sampai waktu yang tidak ditentukan.' : '';
  let lines;
  if (catKey === 'game' && result.stage === 'game') {
    lines = [
      `<b>${escapeHtml(category.title)}</b> — Pilih game`,
      `<blockquote>Pilih game dulu untuk melihat pilihan nominal.${maint}</blockquote>`,
    ];
  } else if (catKey === 'digital' && result.stage === 'jenis') {
    lines = [
      `<b>${escapeHtml(category.title)}</b> — Pilih jenis layanan`,
      `<blockquote>Pilih Pulsa Biasa, Data Internet/Paket, SMS, atau Roaming dulu.${maint}</blockquote>`,
    ];
  } else if (catKey === 'pulsa' && result.stage === 'produk') {
    lines = [
      `<b>${escapeHtml(category.title)}</b> — Pilih operator`,
      `<blockquote>Pilih operator dulu untuk melihat pilihan nominal.${maint}</blockquote>`,
    ];
  } else if (result.stage === 'region') {
    const sub = catKey === 'digital'
      ? 'Pilih negara untuk layanan roaming.'
      : catKey === 'game'
        ? 'Pilih region untuk melihat daftar diamond.'
        : 'Pilih negara/region layanan.';
    lines = [
      `<b>${escapeHtml(category.title)}</b> — ${escapeHtml(result.choice || 'Pilih region')}`,
      `<blockquote>${sub}${maint}</blockquote>`,
    ];
  } else {
    lines = [
      `<b>${escapeHtml(category.title)}</b> — ${escapeHtml(category.hint)}`,
      `<blockquote>Total: ${result.total} layanan\nHalaman ${result.page} / ${result.pages}${maint}</blockquote>`,
    ];
    const filterText = activeFiltersText(catKey, filters, result.rows);
    if (filterText) lines.push(`Filter: ${escapeHtml(filterText)}`);
    if (['game', 'digital', 'pulsa'].includes(catKey)) lines.push('Urut: termurah → termahal');
  }

  const gameLabels = catKey === 'game' ? gameItemLabels(result.items) : null;
  const rows = [];
  const stepMenu = ['game', 'digital', 'pulsa'].includes(catKey) && result.stage !== 'items';
  if (!result.items.length && !stepMenu) rows.push([button('🔎 Cari', `cari:${catKey}`)]);
  if (catKey === 'game' && result.stage === 'items') rows.push([button('🎮 Pilih Game Lain', 'f:game:game:all:p:1')]);
  rows.push(...chipsKeyboard(catKey, result.defs, filters, result.page));
  rows.push(...result.items.map((v) => [itemButton(v, '', gameLabels ? gameLabels.get(v.id) : '')]));
  rows.push(...listNavKeyboard(catKey, result.page, result.pages));
  session.currentList = { catKey, page: result.page };
  session.lastList = session.currentList;
  return respondText(ctx, { text: truncate(lines.join('\n'), 3800), keyboard: keyboard(rows) });
}

export async function showService(ctx, user, serviceId) {
  const row = getServiceRow(serviceId);
  if (!row) return answerCb(ctx, t(langOf(user), 'notFound'), true);
  const variant = rowToVariant(row);
  const available = serviceAvailable(row) && !isMaintenance();
  const badge = variant.orderProcess === 'manual'
    ? '🛠️ Diproses Admin'
    : variant.orderProcess === 'smm'
      ? '📈 Proses Bertahap'
      : variant.orderProcess === 'vip'
        ? '🛠️ Konfirmasi Admin'
        : '⚡ Pengiriman Instan';
  const estimasi = variant.orderProcess === 'smm'
    ? 'Proses bertahap sesuai kecepatan layanan'
    : variant.orderProcess === 'manual'
      ? 'Diproses admin, estimasi 5–30 menit'
      : 'Instan / otomatis';
  const lines = [
    `🛍️ <b>${escapeHtml(variant.name)}</b>`,
    `<blockquote>${badge}\nLayanan: ${escapeHtml(serviceDisplayName(variant))}\nHarga Jual: <b>${rupiah(variant.sellPrice)}</b>\nSatuan: ${escapeHtml(variant.unit || 'item')}\nMin/Maks: ${variant.minQty} – ${variant.maxQty}\nEstimasi: ${escapeHtml(estimasi)}\nStatus: ${available ? '● Tersedia' : '⛔ Tidak tersedia'}</blockquote>`,
  ];
  if (variant.providerMeta?.openDenom) {
    lines.push(`Nominal: ${rupiah(variant.providerMeta.minQty || 0)} – ${rupiah(variant.providerMeta.maxQty || 0)}${variant.providerMeta.qtyLabel ? ` · ${escapeHtml(variant.providerMeta.qtyLabel)}` : ''}`);
  }
  if (variant.description) lines.push('', escapeHtml(String(variant.description).slice(0, 400)));
  if (!available) lines.push('', '⛔ Layanan sedang tidak tersedia. Coba lagi nanti atau pilih layanan lain.');
  return respondText(ctx, { text: truncate(lines.join('\n'), 3800), keyboard: detailKeyboard(variant, { maintenance: !available }) });
}

export async function handleCatalogCallback(ctx, session, user, parts, ns) {
  if (ns === 'cat') {
    await answerCb(ctx);
    session.history = [];
    session.currentList = null;
    session.lastList = null;
    // Buka kategori dari menu utama selalu mulai dari awal (pilih game/jenis/operator lagi).
    const freshCat = CATEGORY_MAP.has(parts[1]) ? parts[1] : 'semua';
    session.filters[freshCat] = {};
    return showCategory(ctx, session, freshCat, Number(parts[2]) || 1);
  }
  if (ns === 'page') {
    await answerCb(ctx);
    const catKey = parts[1];
    pushHistory(session, catKey, Number(parts[2]) || 1);
    return showCategory(ctx, session, catKey, Number(parts[2]) || 1);
  }
  if (ns === 'f') {
    const [, catKey, key, value, , page] = parts;
    await answerCb(ctx);
    pushHistory(session, catKey, Number(page) || 1);
    const next = { ...(session.filters[catKey] || {}), [key]: value };
    const primary = catKey === 'game' ? 'game' : catKey === 'digital' ? 'jenis' : 'produk';
    if (key === primary) {
      for (const k of Object.keys(next)) {
        if (k === key) continue;
        if (['game', 'digital', 'pulsa'].includes(catKey)) delete next[k];
        else next[k] = 'all';
      }
    }
    session.filters[catKey] = next;
    return showCategory(ctx, session, catKey, Number(page) || 1);
  }
  if (ns === 'svc') {
    await answerCb(ctx);
    return showService(ctx, user, Number(parts[1]));
  }
  if (ns === 'nav') {
    await answerCb(ctx);
    if (parts[1] === 'list') {
      const cur = session.currentList || session.lastList;
      if (cur) return showCategory(ctx, session, cur.catKey, cur.page);
      return showMainMenu(ctx);
    }
    const prev = Array.isArray(session.history) ? session.history.pop() : null;
    if (prev) {
      session.filters[prev.catKey] = prev.filters || {};
      return showCategory(ctx, session, prev.catKey, prev.page || 1);
    }
    const cur = session.currentList || session.lastList;
    if (cur) {
      const back = stepBackFilters(cur.catKey, session.filters[cur.catKey]);
      if (back) {
        session.filters[cur.catKey] = back;
        return showCategory(ctx, session, cur.catKey, 1);
      }
    }
    return showMainMenu(ctx);
  }
  if (ns === 'cari') {
    await answerCb(ctx);
    return promptSearch(ctx, session, parts[1] || 'semua');
  }
  return answerCb(ctx);
}

export { itemEmoji, startBuy, CATEGORIES, getServiceRow, rowToVariant };
