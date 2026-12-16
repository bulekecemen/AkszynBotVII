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

export function itemButton(variant, suffix = '') {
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
  if (page < pages) rows.push([button('➡️', `cat:${catKey}:${page + 1}`)]);
  rows.push([button('◀️ Kembali', 'nav:back'), button('🔎 Cari', `cari:${catKey}`)]);
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return rows;
}

export function detailKeyboard(variant, { maintenance = false } = {}) {
  const rows = [];
  const available = variant.listed !== false && variant.active !== false && !maintenance;
  if (available) rows.push([button('🛒 Beli Sekarang', `b:start:${variant.id}`)]);
  rows.push([button('◀️ Kembali', 'nav:back'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function searchResultKeyboard(items, page, pages) {
  const rows = items.map((v) => [itemButton(v)]);
  if (page < pages) rows.push([button('➡️', `search:q:${page + 1}`)]);
  rows.push([button('🔎 Cari Lagi', 'cari:semua'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export { CATEGORIES, CATEGORY_MAP };
