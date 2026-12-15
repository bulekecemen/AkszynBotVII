import { api } from '../api/client.js';
import { config } from '../config.js';
import { slugify, sanitizeText } from '../utils/format.js';

export const CATEGORIES = [
  { key: 'semua', title: '🔎 SEMUA', short: 'Semua', hint: 'Pilih produk', emoji: '🔎' },
  { key: 'aplikasi', title: '🛍️ APLIKASI PREMIUM', short: 'Aplikasi Premium', hint: 'Pilih nominal/lisensi', emoji: '🛍️' },
  { key: 'game', title: '🎮 GAME 🇮🇩', short: 'Game', hint: 'Pilih nominal', emoji: '💎' },
  { key: 'ewallet', title: '💳 E-WALLET', short: 'E-Wallet', hint: 'Pilih layanan', emoji: '💳' },
  { key: 'digital', title: '📶 TOP UP & DIGITAL SERVICES', short: 'Top Up & Digital', hint: 'Pilih nominal', emoji: '📶' },
  { key: 'voucher', title: '🎟️ VOUCHER', short: 'Voucher', hint: 'Pilih voucher', emoji: '🎟️' },
  { key: 'smm', title: '📈 SMM', short: 'SMM', hint: 'Pilih layanan', emoji: '📈' },
  { key: 'tagihan', title: '🧾 TAGIHAN (PPOB)', short: 'Tagihan', hint: 'Cek & bayar tagihan', emoji: '🧾' },
];

export const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.key, c]));

const state = {
  variants: [],
  byId: new Map(),
  serverTime: null,
  syncedAt: null,
  syncing: null,
  lastError: null,
};

/* ------------------------------------------------------------------ */
/* Deteksi kategori & atribut filter                                   */
/* ------------------------------------------------------------------ */

const CATEGORY_PATTERNS = [
  ['tagihan', /tagihan|ppob|pascabayar|postpaid/i],
  ['smm', /\bsmm\b|social media/i],
  ['voucher', /voucher|gift\s?card|redeem|kode/i],
  ['ewallet', /e-?wallet|dompet|uang elektronik|emoney|e-money/i],
  ['digital', /pulsa|paket data|digital service|top ?up &|operator|\bsms\b|telepon/i],
  ['game', /\bgame\b|gaming/i],
  ['aplikasi', /aplikasi|premium|apk|software|langganan/i],
];

const TAGIHAN_HINTS = /bpjs|pln|indihome|biznet|first media|iconnet|cbn|comet|pdam|tagihan|telkom|speedy|tv kabel|gramedia|gas pgn|internet/i;
const EWALLET_HINTS = /\bdana\b|gopay|go pay|ovo|shopeepay|astra ?pay|brizzi|flazz|e-?money|tapcash|linkaja|jenius|sakuku/i;
const DIGITAL_HINTS = /pulsa|paket data|\bdata\b|telkomsel|indosat|smartfren|by\.?u|\bxl\b|\baxis\b|\btri\b|three|sms|telepon|voice/i;
const VOUCHER_HINTS = /voucher|gift ?card|redeem|steam wallet|google play|itunes/i;

// Status katalog yang berarti layanan sedang tidak siap jual.
const UNAVAILABLE_STATUS = /^(off|inactive|disabled|sold[_ -]?out|habis|empty|unavailable|not[_ ]?ready)$/i;

function detectCategory(apiCategoryName, variant) {
  const name = String(apiCategoryName || '');
  for (const [key, pattern] of CATEGORY_PATTERNS) {
    if (pattern.test(name)) return key;
  }
  if (variant.order_process === 'smm') return 'smm';
  const combined = `${name} ${variant.name || ''}`;
  if (TAGIHAN_HINTS.test(combined)) return 'tagihan';
  if (EWALLET_HINTS.test(combined)) return 'ewallet';
  if (VOUCHER_HINTS.test(combined)) return 'voucher';
  if (DIGITAL_HINTS.test(combined)) return 'digital';
  if (variant.order_process === 'h2h') return 'game';
  return 'aplikasi';
}

const REGION_RULES = [
  ['indonesia', /indonesia/i],
  ['membership', /membership|pass\b/i],
  ['brazil', /brazil/i],
  ['filipina', /filipina|philippines/i],
  ['global', /global/i],
  ['malaysia', /malaysia/i],
  ['russia', /russia/i],
  ['singapore', /singapore/i],
  ['turkey', /turkey|türkiye/i],
];

const REGION_LABELS = {
  indonesia: 'Indonesia 🇮🇩',
  membership: 'Membership',
  brazil: 'Brazil',
  filipina: 'Filipina',
  global: 'Global',
  malaysia: 'Malaysia',
  russia: 'Russia',
  singapore: 'Singapore',
  turkey: 'Turkey',
};

function regionOf(name) {
  for (const [key, pattern] of REGION_RULES) {
    if (pattern.test(name)) return key;
  }
  return null;
}

function gameTypeOf(name) {
  if (/membership|pass\b|weekly|monthly/i.test(name)) return 'membership';
  if (/diamond|diamonds|uc\b|point|coin|gem|token/i.test(name)) return 'diamond';
  return null;
}

function smmTypeOf(name) {
  if (/follower|subscriber|member/i.test(name)) return 'followers';
  if (/like|reaction|heart/i.test(name)) return 'likes';
  if (/save|bookmark/i.test(name)) return 'saves';
  if (/story|view story/i.test(name)) return 'story';
  if (/view|play|impression|watch/i.test(name)) return 'views';
  if (/comment/i.test(name)) return 'comments';
  return null;
}

// Jenis layanan top up digital: paket data tampil sebagai Data, isi pulsa sebagai Pulsa saja.
export function digitalKindOf(variant) {
  const text = `${variant.productName || ''} ${variant.name || ''}`;
  if (/\bsms\b|telepon|voice|nelpon/i.test(text)) return 'sms';
  if (/paket data|kuota|\bdata\b|internet|\bomb\b|\bmb\b|\bgb\b/i.test(text)) return 'data';
  return 'pulsa';
}

function digitalTypeOf(variant) {
  if (digitalKindOf(variant) === 'sms') return 'sms';
  return `prod_${slugify(variant.productName)}`;
}

function aplikasiGroupOf(variant) {
  const text = `${variant.productName} ${variant.name}`;
  if (/netflix|spotify|vidio|viu|disney|hbo|youtube|apple music|wetv|iqiyi|prime|bilibili|music|streaming/i.test(text)) {
    return 'streaming';
  }
  if (/windows|office|microsoft|vpn|antivirus|idm|grammarly|google one|adobe|os\b|driver/i.test(text)) return 'tools';
  if (/canva|picsart|lightroom|capcut|filmora|editor|design/i.test(text)) return 'editor';
  if (/game|mod\b|apk mod/i.test(text)) return 'game_mod';
  if (/edu|course|belajar|kelas|produktivitas|notion|chatgpt|gemini/i.test(text)) return 'edukasi';
  return 'lainnya';
}

function voucherGroupOf(variant) {
  const text = `${variant.productName} ${variant.name}`;
  if (/gift ?card|google play|itunes|apple|amazon|playstation|steam wallet/i.test(text)) return 'giftcard';
  if (/voucher|mobile legends|free fire|pubg|garena|valorant|genshin|roblox|diamond/i.test(text)) return 'game';
  return 'lainnya';
}

function ewalletGroupOf(variant) {
  if (/brizzi|flazz|e-?money|tapcash|kartu|card/i.test(`${variant.productName} ${variant.name}`)) return 'kartu';
  return 'lokal';
}

function tagihanGroupOf(variant) {
  const text = `${variant.productName} ${variant.name}`;
  if (/internet|indihome|biznet|first media|iconnet|cbn|comet|tv kabel|speedy/i.test(text)) return 'internet';
  if (/bpjs|pln|token listrik/i.test(text)) return 'pln_bpjs';
  if (/gas|pdam|air|utilitas/i.test(text)) return 'utilitas';
  if (/tv|vidio|nex|berlangganan|hiburan/i.test(text)) return 'tv';
  return 'lainnya';
}

/* ------------------------------------------------------------------ */
/* Pemetaan variant dari respons API                                   */
/* ------------------------------------------------------------------ */

function sellPrice(base) {
  const price = Number(base) || 0;
  if (!config.markupPercent) return price;
  return Math.round(price * (1 + config.markupPercent / 100));
}

function mapVariant(apiCategory, product, variant) {
  const categoryKey = detectCategory(apiCategory?.name, variant);
  const meta = variant.provider_meta || {};
  const requiredFields = Array.isArray(variant.required_fields) ? variant.required_fields : [];
  const requiresField = (key) => requiredFields.some((field) => field.key === key && field.required !== false);
  // Item SMM memakai note JSON, walau order_process di API kadang tertulis h2h.
  const isSmm = Boolean(variant.is_smm) || variant.order_process === 'smm' || categoryKey === 'smm';
  const orderProcess = isSmm ? 'smm' : variant.order_process || 'auto';
  const openDenom = Boolean(meta.open_denom) || requiresField('provider_qty');
  const rawStatus = variant.status === undefined ? null : variant.status;
  const rawStock = variant.stock === undefined ? null : variant.stock;
  const status = rawStatus === null ? null : String(rawStatus).trim().toLowerCase();
  const stock = rawStock === null ? null : Number(rawStock);
  const statusOff = UNAVAILABLE_STATUS.test(status || '');
  const stockEmpty = stock !== null && stock <= 0;
  // Item SMM yang habis/belum siap tidak ditampilkan. Nilainya ikut sync katalog,
  // jadi item muncul lagi otomatis saat status provider kembali siap.
  const listed = !isSmm || !(statusOff || stockEmpty);
  return {
    id: Number(variant.id),
    sku: variant.sku ? sanitizeText(variant.sku) : null,
    name: sanitizeText(variant.name || ''),
    price: Number(variant.price) || 0,
    sellPrice: sellPrice(variant.price),
    comparePrice:
      Number(variant.compare_price || variant.original_price || variant.price_normal || variant.price_before) || null,
    stock,
    status,
    rawStatus,
    rawStock,
    listed,
    // Alasan item disembunyikan, untuk panel admin.
    hiddenReason: listed
      ? null
      : [statusOff ? 'status' : null, stockEmpty ? 'stok' : null].filter(Boolean).join(' + '),
    orderProcess,
    isSmm,
    h2hProvider: variant.h2h_provider || null,
    providerMeta: {
      openDenom,
      minQty: meta.min_qty ?? null,
      maxQty: meta.max_qty ?? null,
      stepQty: meta.step_qty ?? null,
      qtyLabel: meta.qty_label || null,
    },
    requiredFields,
    validation: {
      available: Boolean(variant.validation?.available),
      requiresZoneId: Boolean(variant.validation?.requires_zone_id) || requiresField('zone_id'),
      fields: Array.isArray(variant.validation?.fields) ? variant.validation.fields : [],
    },
    description: variant.description ? sanitizeText(variant.description) : null,
    categoryKey,
    apiCategory: apiCategory?.name || '',
    apiCategoryId: apiCategory?.id ?? null,
    productId: product?.id ?? null,
    productName: sanitizeText(product?.name || ''),
    region: regionOf(variant.name || ''),
    gameType: gameTypeOf(variant.name || ''),
    smmType: smmTypeOf(`${product?.name || ''} ${variant.name || ''}`),
    digitalKind: digitalKindOf({ productName: product?.name || '', name: variant.name || '' }),
    digitalType: digitalTypeOf({ productName: product?.name || '', name: variant.name || '' }),
    aplikasiGroup: aplikasiGroupOf({ productName: product?.name || '', name: variant.name || '' }),
    voucherGroup: voucherGroupOf({ productName: product?.name || '', name: variant.name || '' }),
    ewalletGroup: ewalletGroupOf({ productName: product?.name || '', name: variant.name || '' }),
    tagihanGroup: tagihanGroupOf({ productName: product?.name || '', name: variant.name || '' }),
    updatedAt: variant.updated_at || null,
  };
}

/* ------------------------------------------------------------------ */
/* Sinkronisasi katalog                                                */
/* ------------------------------------------------------------------ */

function upsert(rows) {
  for (const row of rows) {
    const existing = state.byId.get(row.id);
    if (existing) {
      Object.assign(existing, row);
    } else {
      const mapped = row;
      state.variants.push(mapped);
      state.byId.set(mapped.id, mapped);
    }
  }
}

export async function syncCatalog({ delta = false } = {}) {
  if (state.syncing) return state.syncing;

  state.syncing = (async () => {
    const query = { per_page: 'all' };
    if (delta && state.serverTime) {
      // server_time dari API sudah dimundurkan ±10 menit; upsert tetap berdasarkan id.
      query.updated_since = new Date(state.serverTime).toISOString();
    }

    const res = await api.items(query);
    const rows = [];
    for (const category of res.data || []) {
      for (const product of category.products || []) {
        for (const variant of product.variants || []) {
          rows.push(mapVariant(category, product, variant));
        }
      }
    }

    if (!delta) {
      state.variants = rows;
      state.byId = new Map(rows.map((row) => [row.id, row]));
    } else {
      upsert(rows);
      // Buang duplikat id (jaga-jaga bila delta mengirim ulang item yang sama).
      const seen = new Set();
      state.variants = state.variants.filter((row) => {
        if (seen.has(row.id)) return false;
        seen.add(row.id);
        return true;
      });
    }

    state.serverTime = res.server_time || new Date().toISOString();
    state.syncedAt = new Date();
    state.lastError = null;
    return rows.length;
  })()
    .catch((err) => {
      state.lastError = err.message;
      throw err;
    })
    .finally(() => {
      state.syncing = null;
    });

  return state.syncing;
}

export function startCatalogSync(onSync) {
  const run = async (delta) => {
    try {
      await syncCatalog({ delta });
      if (onSync) onSync();
    } catch (err) {
      console.error('[catalog] sync gagal:', err.code || err.message);
    }
  };
  run(false).then(() => {
    const timer = setInterval(() => run(true), config.syncIntervalMs);
    timer.unref?.();
  });
}

export function catalogStatus() {
  return {
    count: state.variants.length,
    syncedAt: state.syncedAt,
    serverTime: state.serverTime,
    lastError: state.lastError,
  };
}

export function counts() {
  const out = Object.fromEntries(CATEGORIES.map((c) => [c.key, 0]));
  let total = 0;
  for (const row of state.variants) {
    if (row.listed === false) continue;
    out[row.categoryKey] = (out[row.categoryKey] || 0) + 1;
    total += 1;
  }
  out.semua = total;
  return out;
}

export function findVariant(id) {
  return state.byId.get(Number(id)) || null;
}

/** Item SMM yang sedang disembunyikan dari katalog, untuk cek di panel admin. */
export function hiddenSmmItems() {
  return state.variants.filter((row) => row.listed === false);
}

/* ------------------------------------------------------------------ */
/* Filter chip                                                         */
/* ------------------------------------------------------------------ */

function option(value, label, match) {
  return { value, label, match };
}

function presentOptions(variants, field, labels, extra = {}) {
  const seen = new Set(variants.map((v) => v[field]).filter(Boolean));
  const rows = [option('all', extra.allLabel || 'Semua', null)];
  for (const [key, label] of Object.entries(labels)) {
    if (seen.has(key)) rows.push(option(key, label, (v) => v[field] === key));
  }
  return rows;
}

function variantsOf(catKey) {
  const rows = catKey === 'semua' ? state.variants : state.variants.filter((v) => v.categoryKey === catKey);
  // Item SMM yang habis tidak ikut tampil sampai statusnya siap lagi.
  return rows.filter((v) => v.listed !== false);
}

function productNameOf(variant) {
  return (variant.productName || variant.name || '').trim();
}

function productOptions(variants, limit = 12) {
  const counts = new Map();
  for (const v of variants) {
    const label = productNameOf(v);
    if (!label) continue;
    const key = slugify(label);
    const entry = counts.get(key) || { key, label, count: 0 };
    entry.count += 1;
    counts.set(key, entry);
  }
  const options = [option('all', 'Semua', null)];
  const items = [...counts.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'id'))
    .slice(0, limit);
  for (const item of items) {
    options.push(option(item.key, item.label, (v) => slugify(productNameOf(v)) === item.key));
  }
  return options;
}

function productDef(variants, label = 'Produk') {
  const options = productOptions(variants);
  return options.length > 1 ? { key: 'produk', label, options } : null;
}

function regionDef(variants) {
  const options = presentOptions(variants, 'region', REGION_LABELS, { allLabel: 'Semua' });
  return options.length > 1 ? { key: 'region', label: 'Negara', options } : null;
}

export function filtersFor(catKey, variants = variantsOf(catKey)) {
  if (!variants.length) return [];
  const defs = [];
  const add = (def) => {
    if (def) defs.push(def);
  };

  if (catKey === 'game') {
    add({ key: 'game', label: 'Game', options: productOptions(variants) });
    add(regionDef(variants));
    add({
      key: 'jenis',
      label: 'Jenis',
      options: presentOptions(variants, 'gameType', { diamond: 'Diamond', membership: 'Membership' }),
    });
    return defs;
  }

  if (catKey === 'digital') {
    add(digitalJenisDef(variants));
    add(digitalTipeDef(variants));
    add(regionDef(variants));
    return defs;
  }

  // Semua kategori lain: pilih produk/akun dulu, lalu negara (bila ada), lalu jenis.
  add(productDef(variants));
  add(regionDef(variants));

  if (catKey === 'smm') {
    const options = [option('all', 'Semua', null)];
    for (const [key, label] of [
      ['followers', 'Followers'],
      ['likes', 'Likes'],
      ['saves', 'Saves'],
      ['story', 'Story'],
      ['views', 'Views'],
      ['comments', 'Comments'],
    ]) {
      if (variants.some((v) => v.smmType === key)) options.push(option(key, label, (v) => v.smmType === key));
    }
    if (variants.some((v) => /indonesia/i.test(`${v.productName} ${v.name}`))) {
      options.push(option('indonesia', 'Indonesia', (v) => /indonesia/i.test(`${v.productName} ${v.name}`)));
    }
    if (options.length > 1) add({ key: 'tipe', label: 'Jenis', options });
    return defs;
  }

  if (catKey === 'aplikasi') {
    const labels = {
      streaming: '🎬 Streaming & Musik',
      tools: '🛠️ Tools & Utilitas',
      editor: '🎨 Editor & Kreatif',
      game_mod: '🎮 Game/Aplikasi Mod',
      edukasi: '📚 Edukasi & Produktivitas',
      lainnya: '🗂️ Lainnya',
    };
    add({ key: 'grup', label: 'Grup', options: presentOptions(variants, 'aplikasiGroup', labels) });
    return defs;
  }

  if (catKey === 'voucher') {
    const labels = { game: '🎟️ Voucher Game', giftcard: '🎬 Gift Card', lainnya: '📋 Voucher Lainnya' };
    add({ key: 'grup', label: 'Jenis', options: presentOptions(variants, 'voucherGroup', labels) });
    return defs;
  }

  if (catKey === 'ewallet') {
    const labels = { lokal: '💵 E-Wallet Lokal', kartu: '💳 Kartu/Uang Elektronik' };
    add({ key: 'grup', label: 'Jenis', options: presentOptions(variants, 'ewalletGroup', labels) });
    return defs;
  }

  if (catKey === 'tagihan') {
    const labels = {
      internet: '🌐 Internet & TV Kabel',
      pln_bpjs: '🏥 BPJS & PLN',
      utilitas: '⛽ Utilitas (Gas/PDAM)',
      tv: '📺 TV Berlangganan',
      lainnya: '🗂️ Lainnya',
    };
    add({ key: 'grup', label: 'Jenis', options: presentOptions(variants, 'tagihanGroup', labels) });
    return defs;
  }

  return defs;
}

function digitalJenisDef(variants) {
  const options = [option('all', 'Semua', null)];
  if (variants.some((v) => v.digitalKind === 'pulsa')) {
    options.push(option('pulsa', '📱 Pulsa', (v) => v.digitalKind === 'pulsa'));
  }
  if (variants.some((v) => v.digitalKind === 'data')) {
    options.push(option('data', '🌐 Data', (v) => v.digitalKind === 'data'));
  }
  if (variants.some((v) => v.digitalKind === 'sms')) {
    options.push(option('sms', '📞 SMS & Telepon', (v) => v.digitalKind === 'sms'));
  }
  return { key: 'jenis', label: 'Jenis', options };
}

function digitalTipeDef(variants) {
  const productCount = new Map();
  for (const v of variants) {
    if (v.digitalKind === 'sms') continue;
    const key = v.digitalType;
    const entry = productCount.get(key) || { label: v.productName || 'Lainnya', count: 0 };
    entry.count += 1;
    productCount.set(key, entry);
  }
  const options = [option('all', 'Semua', null)];
  const products = [...productCount.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[1].label.localeCompare(b[1].label, 'id'))
    .slice(0, 10);
  for (const [key, entry] of products) {
    options.push(option(key, entry.label, (v) => v.digitalType === key));
  }
  return options.length > 1 ? { key: 'tipe', label: 'Layanan', options } : null;
}

export function defaultFilters(catKey, filters = {}) {
  const defs = filtersFor(catKey);
  const out = { ...filters };
  for (const def of defs) {
    const current = out[def.key];
    const valid = current && current !== 'semua' && def.options.some((o) => o.value === current);
    if (valid) continue;
    out[def.key] = 'all';
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Daftar & pencarian                                                  */
/* ------------------------------------------------------------------ */

export function listVariants(catKey, filters = {}, search = '') {
  let rows = variantsOf(catKey);
  let defs = [];

  if (catKey === 'game') {
    // Daftar game dulu; negara dan jenis baru muncul setelah game dipilih.
    const gameDef = { key: 'game', label: 'Game', options: productOptions(rows) };
    const game = filters.game;
    const chosen = Boolean(game && game !== 'all' && game !== 'semua');
    if (chosen) {
      const opt = gameDef.options.find((o) => o.value === game);
      if (opt?.match) rows = rows.filter(opt.match);
    }
    const restDefs = chosen ? filtersFor(catKey, rows).filter((def) => def.key !== 'game') : [];
    defs = [gameDef, ...restDefs];
    for (const def of restDefs) {
      const value = filters[def.key];
      if (!value || value === 'all' || value === 'semua') continue;
      const opt = def.options.find((o) => o.value === value);
      if (opt?.match) rows = rows.filter(opt.match);
    }
  } else {
    // Pilihan pertama (produk/jenis) menyaring dulu, lalu pilihan berikutnya
    // (negara, jenis) dihitung dari hasil saringan itu.
    const first = filtersFor(catKey, rows)[0];
    if (first) {
      const value = filters[first.key];
      if (value && value !== 'all' && value !== 'semua') {
        const opt = first.options.find((o) => o.value === value);
        if (opt?.match) rows = rows.filter(opt.match);
      }
      const restDefs = filtersFor(catKey, rows).filter((def) => def.key !== first.key);
      defs = [first, ...restDefs];
      for (const def of restDefs) {
        const restValue = filters[def.key];
        if (!restValue || restValue === 'all' || restValue === 'semua') continue;
        const opt = def.options.find((o) => o.value === restValue);
        if (opt?.match) rows = rows.filter(opt.match);
      }
    }
  }

  if (search) {
    const q = search.toLowerCase();
    rows = rows.filter((v) => `${v.productName} ${v.name} ${v.sku || ''}`.toLowerCase().includes(q));
  }

  rows = [...rows].sort(
    (a, b) =>
      a.productName.localeCompare(b.productName, 'id') ||
      a.name.localeCompare(b.name, 'id') ||
      a.id - b.id,
  );

  const pages = Math.max(1, Math.ceil(rows.length / config.pageSize));
  return { rows, total: rows.length, pages, defs };
}

export function pageOf(catKey, filters, page, search = '') {
  const result = listVariants(catKey, filters, search);
  const current = Math.min(Math.max(1, Number(page) || 1), result.pages);
  const start = (current - 1) * config.pageSize;
  return {
    ...result,
    page: current,
    items: result.rows.slice(start, start + config.pageSize),
  };
}

export function activeFiltersText(catKey, filters) {
  const active = [];
  for (const def of filtersFor(catKey)) {
    const value = filters[def.key];
    if (!value || value === 'all') continue;
    const opt = def.options.find((o) => o.value === value);
    if (opt) active.push(opt.label.replace(/\s*🇮🇩$/, ' 🇮🇩'));
  }
  return active.join(' · ');
}

export async function searchItems(text, catKey = 'semua') {
  const res = await api.items({ search: text, per_page: 'all' });
  const rows = [];
  for (const category of res.data || []) {
    for (const product of category.products || []) {
      for (const variant of product.variants || []) {
        const mapped = mapVariant(category, product, variant);
        if (mapped.listed === false) continue;
        if (catKey === 'semua' || mapped.categoryKey === catKey) rows.push(mapped);
      }
    }
  }
  rows.sort(
    (a, b) => a.productName.localeCompare(b.productName, 'id') || a.name.localeCompare(b.name, 'id') || a.id - b.id,
  );
  return rows;
}
