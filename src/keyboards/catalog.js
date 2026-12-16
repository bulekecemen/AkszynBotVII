import { CATEGORIES, CATEGORY_MAP } from '../services/catalog.js';
import { chunk, rupiah, truncateButton } from '../ui/format.js';
import { button, keyboard } from './mainMenu.js';

export function itemName(variant) {
  const variantName = variant.name || '';
  const productName = variant.productName || '';
  if (!productName) return variantName;
  if (!variantName) return productName;
  if (variantName.toLowerCase().includes(productName.toLowerCase())) return variantName;
  return `${variantName} — ${productName}`;
}

export function itemEmoji(variant) {
  if (variant.categoryKey === 'game') return variant.gameType === 'membership' ? '🎫' : '💎';
  const cat = CATEGORY_MAP.get(variant.categoryKey);
  return cat?.emoji || '🛒';
}

const REGION_NAMES = {
  indonesia: 'Indonesia',
  membership: 'Membership',
  brazil: 'Brazil',
  filipina: 'Filipina',
  global: 'Global',
  malaysia: 'Malaysia',
  russia: 'Russia',
  singapore: 'Singapore',
  turkey: 'Turkey',
};

/** Nama singkat item game, contoh: "1.045 Diamonds (indonesia)" -> "DIAMOND 1.045". */
export function shortGameName(variant) {
  const raw = String(variant.name || variant.productName || '').trim();
  const cleaned = raw
    .replace(/\s*\([^)]*\)/g, ' ')
    .replace(/\s*\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const source = cleaned || raw;
  const diamonds =
    source.match(/(\d[\d.,]*(?:\s*\+\s*\d+)?)\s*diamonds?\b/i) ||
    source.match(/\bdiamonds?\s*(\d[\d.,]*(?:\s*\+\s*\d+)?)\b/i);
  if (diamonds) return `DIAMOND ${diamonds[1].replace(/[.,]+$/, '').replace(/\s+/g, '')}`;
  return source.toUpperCase();
}

/** Label unik untuk daftar game: duplikat diberi region/produk, lalu #id. */
export function gameItemLabels(items = []) {
  const bases = items.map((v) => shortGameName(v));
  const counts = new Map();
  for (const base of bases) counts.set(base, (counts.get(base) || 0) + 1);
  const labels = new Map();
  const used = new Set();
  items.forEach((variant, index) => {
    const base = bases[index];
    let label = base;
    if ((counts.get(base) || 0) > 1) {
      const hint = REGION_NAMES[variant.region] || variant.region || String(variant.productName || '').trim();
      if (hint) label = `${base} · ${hint}`;
    }
    if (used.has(label)) label = `${base} · #${variant.id}`;
    used.add(label);
    labels.set(variant.id, label);
  });
  return labels;
}

export function itemButton(variant, suffix = '', label = '') {
  if (variant.categoryKey === 'game') {
    return button(truncateButton(`${itemEmoji(variant)} ${label || shortGameName(variant)}`, 60), `svc:${variant.id}`);
  }
  const price = ` — ${rupiah(variant.sellPrice)}${suffix}`;
  const prefix = `${itemEmoji(variant)} `;
  const name = truncateButton(itemName(variant), Math.max(10, 62 - prefix.length - price.length));
  return button(truncateButton(`${prefix}${name}${price}`, 62), `svc:${variant.id}`);
}

export function chipsKeyboard(catKey, defs, filters, page) {
  const rows = [];
  for (const def of defs) {
    const active = filters[def.key] || 'all';
    const chips = def.options.map((opt) =>
      button(truncateButton(opt.value === active ? `✅ ${opt.label}` : opt.label, 40), `f:${catKey}:${def.key}:${opt.value}:p:${page}`),
    );
    rows.push(...chunk(chips, 3));
  }
  return rows;
}

export function listNavKeyboard(catKey, page, pages) {
  const rows = [];
  if (page < pages) rows.push([button('➡️', `page:${catKey}:${page + 1}`)]);
  rows.push([button('◀️ Kembali', 'nav:back'), button('🔎 Cari', `cari:${catKey}`)]);
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return rows;
}

export function detailKeyboard(variant, { maintenance = false } = {}) {
  const rows = [];
  const available = variant.listed !== false && variant.active !== false && !maintenance;
  if (available) rows.push([button('🛒 Beli Sekarang', `b:start:${variant.id}`)]);
  rows.push([button('◀️ Kembali', 'nav:list'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function searchResultKeyboard(items, page, pages) {
  const gameLabels = gameItemLabels(items.filter((v) => v.categoryKey === 'game'));
  const rows = items.map((v) => [itemButton(v, '', v.categoryKey === 'game' ? gameLabels.get(v.id) : '')]);
  if (page < pages) rows.push([button('➡️', `search:q:${page + 1}`)]);
  rows.push([button('🔎 Cari Lagi', 'cari:semua'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export { CATEGORIES, CATEGORY_MAP };
