import { api } from '../api/client.js';
import { config } from '../config.js';
import { slugify, sanitizeText } from '../ui/format.js';
import { getSetting, setSetting, getNumber } from '../db/settings.js';
import {
  allServiceRows,
  catalogInfo,
  deactivateMissing,
  ensureCategory,
  listCategories,
  listServices,
  serviceCounts,
  updateService,
  upsertProviderService,
} from '../db/catalog.js';

export const CATEGORIES = [
  { key: 'semua', title: '🔎 SEMUA', short: 'Semua', hint: 'Pilih produk', emoji: '🔎' },
  { key: 'aplikasi', title: '🛍️ APLIKASI PREMIUM', short: 'Aplikasi Premium', hint: 'Pilih nominal/lisensi', emoji: '🛍️' },
  { key: 'game', title: '🎮 GAME 🇮🇩', short: 'Game', hint: 'Pilih nominal', emoji: '💎' },
  { key: 'pulsa', title: '📱 PULSA', short: 'Pulsa', hint: 'Pilih operator & nominal', emoji: '📱' },
  { key: 'ewallet', title: '💳 E-WALLET', short: 'E-Wallet', hint: 'Pilih layanan', emoji: '💳' },
  { key: 'digital', title: '📶 TOP UP & DIGITAL SERVICES', short: 'Top Up & Digital', hint: 'Pilih nominal', emoji: '📶' },
  { key: 'voucher', title: '🎟️ VOUCHER', short: 'Voucher', hint: 'Pilih voucher', emoji: '🎟️' },
  { key: 'smm', title: '📈 SMM', short: 'SMM', hint: 'Pilih layanan', emoji: '📈' },
  { key: 'nokos', title: '📱 NOMOR VIRTUAL', short: 'Nomor Virtual', hint: 'Pilih negara & masa sewa', emoji: '📱' },
  { key: 'tagihan', title: '🧾 TAGIHAN (PPOB)', short: 'Tagihan', hint: 'Cek & bayar tagihan', emoji: '🧾' },
];

export const CATEGORY_MAP = new Map(CATEGORIES.map((c) => [c.key, c]));

/* ------------------------------------------------------------------ */
/* Markup persen                                                      */
/* ------------------------------------------------------------------ */

export function markupSettings() {
  const mode = getSetting('markup_mode', 'percent');
  const value = getNumber('markup_value', config.markupValue);
  // Markup selalu persen. Nilai flat lama tidak dipakai agar harga tidak melonjak.
  if (mode !== 'percent') return { mode: 'percent', value: 0 };
  return { mode: 'percent', value };
}

export function calcSell(cost, _mode, value = markupSettings().value) {
  const base = Math.max(0, Number(cost) || 0);
  const percent = Math.max(0, Number(value) || 0);
  // Harga jual = modal + persen, dibulatkan ke rupiah terdekat agar perubahan markup selalu terlihat.
  return Math.round(base * (1 + percent / 100));
}

export function saveMarkup(value) {
  setSetting('markup_mode', 'percent');
  setSetting('markup_value', Math.max(0, Number(value) || 0));
  return markupSettings();
}

/* ------------------------------------------------------------------ */
/* Deteksi kategori & atribut (sama seperti bot lama)                  */
/* ------------------------------------------------------------------ */

const CATEGORY_PATTERNS = [
  ['tagihan', /tagihan|ppob|pascabayar|postpaid/i],
  ['smm', /\bsmm\b|social media/i],
  ['nokos', /nokos|nomor virtual|virtual number|otp/i],
  ['voucher', /voucher|gift\s?card|redeem|kode/i],
  ['ewallet', /e-?wallet|dompet|uang elektronik|emoney|e-money/i],
  ['digital', /pulsa|paket data|digital service|\btop ?up\b(?!\s*game)|operator|seluler|\bsms\b|telepon|roaming/i],
  ['game', /\bgame\b|gaming/i],
  ['aplikasi', /aplikasi|premium|apk|software|langganan/i],
];

const TAGIHAN_HINTS = /bpjs|pln|indihome|biznet|first media|iconnet|cbn|comet|pdam|tagihan|\btelkom\b|speedy|tv kabel|gas pgn|internet/i;
const EWALLET_HINTS = /\bdana\b|gopay|go pay|ovo|shopeepay|astra ?pay|brizzi|flazz|e-?money|tapcash|linkaja|jenius|sakuku/i;
const DIGITAL_HINTS = /pulsa|paket data|\bdata\b|telkomsel|indosat|smartfren|by\.?u|\bxl\b|\baxis\b|\btri\b|three|sms|telepon|voice|roaming/i;
const ROAMING_HINTS = /roaming|international|internasional|luar negeri|foreign/i;
const VOUCHER_HINTS = /voucher|gift ?card|redeem|steam wallet|google play|itunes/i;
const NOKOS_HINTS = /nokos|nomor virtual|virtual number|\botp\b/i;
const UNAVAILABLE_STATUS = /^(deposit_low|removed|off|inactive|disabled|sold[_ -]?out|habis|empty|out[_ -]?of[_ -]?stock|no[_ -]?stock|stok[_ -]?kosong|kosong|unavailable|not[_ -]?ready|maintenance)$/i;

function detectCategory(apiCategoryName, variant) {
  const name = String(apiCategoryName || '');
  for (const [key, pattern] of CATEGORY_PATTERNS) if (pattern.test(name)) return key;
  if (variant.order_process === 'smm') return 'smm';
  const combined = `${name} ${variant.name || ''}`;
  if (NOKOS_HINTS.test(combined)) return 'nokos';
  if (EWALLET_HINTS.test(combined)) return 'ewallet';
  if (VOUCHER_HINTS.test(combined)) return 'voucher';
  if (DIGITAL_HINTS.test(combined)) return 'digital';
  if (TAGIHAN_HINTS.test(combined)) return 'tagihan';
  if (variant.order_process === 'h2h') return 'game';
  return 'aplikasi';
}

const REGION_RULES = [
  ['indonesia', /indonesia|\bindo\b|\(id\)|\[id\]|🇮🇩/i],
  ['brazil', /brazil|brasil|\(br\)|\[br\]|🇧🇷/i],
  ['filipina', /filipina|philippines|\(ph\)|\[ph\]|🇵🇭/i],
  ['malaysia', /malaysia|\(my\)|\[my\]|🇲🇾/i],
  ['russia', /russia|rusia|\(ru\)|\[ru\]|🇷🇺/i],
  ['singapore', /singapore|singapura|\(sg\)|\[sg\]|🇸🇬/i],
  ['turkey', /turkey|türkiye|turki|\(tr\)|\[tr\]|🇹🇷/i],
  ['thailand', /thailand|thai|thailan|\(th\)|\[th\]|🇹🇭/i],
  ['vietnam', /vietnam|viet nam|\(vn\)|\[vn\]|🇻🇳/i],
  ['india', /\bindia\b|\(in\)|\[in\]|🇮🇳/i],
  ['china', /china|tiongkok|cina|\(cn\)|\[cn\]|🇨🇳/i],
  ['japan', /japan|jepang|\(jp\)|\[jp\]|🇯🇵/i],
  ['korea', /korea|\(kr\)|\[kr\]|🇰🇷/i],
  ['taiwan', /taiwan|\(tw\)|\[tw\]|🇹🇼/i],
  ['hongkong', /hong ?kong|\(hk\)|\[hk\]|🇭🇰/i],
  ['usa', /\busa\b|united states|amerika|\(us\)|\[us\]|🇺🇸/i],
  ['canada', /canada|kanada|\(ca\)|\[ca\]|🇨🇦/i],
  ['australia', /australia|australia|\(au\)|\[au\]|🇦🇺/i],
  ['uae', /\buae\b|emirates|dubai|uni emirat arab|arab emirates|🇦🇪/i],
  ['saudi', /saudi|\(sa\)|\[sa\]|🇸🇦/i],
  ['uk', /\buk\b|united kingdom|england|inggris|\(gb\)|\[gb\]|🇬🇧/i],
  ['germany', /germany|jerman|\(de\)|\[de\]|🇩🇪/i],
  ['france', /france|prancis|perancis|\(fr\)|\[fr\]|🇫🇷/i],
  ['netherlands', /netherlands|belanda|\(nl\)|\[nl\]|🇳🇱/i],
  ['myanmar', /myanmar|burma|\(mm\)|\[mm\]|🇲🇲/i],
  ['cambodia', /cambodia|kamboja|\(kh\)|\[kh\]|🇰🇭/i],
  ['laos', /laos|\(la\)|\[la\]|🇱🇦/i],
  ['brunei', /brunei|\(bn\)|\[bn\]|🇧🇳/i],
  ['pakistan', /pakistan|\(pk\)|\[pk\]|🇵🇰/i],
  ['bangladesh', /bangladesh|\(bd\)|\[bd\]|🇧🇩/i],
  ['nigeria', /nigeria|\(ng\)|\[ng\]|🇳🇬/i],
  ['mexico', /mexico|meksiko|\(mx\)|\[mx\]|🇲🇽/i],
  ['argentina', /argentina|\(ar\)|\[ar\]|🇦🇷/i],
  ['chile', /chile|cile|\(cl\)|\[cl\]|🇨🇱/i],
  ['colombia', /colombia|kolombia|\(co\)|\[co\]|🇨🇴/i],
  ['peru', /peru|\(pe\)|\[pe\]|🇵🇪/i],
  ['south africa', /south africa|afrika selatan|\(za\)|\[za\]|🇿🇦/i],
  ['new zealand', /new zealand|selandia baru|\(nz\)|\[nz\]|🇳🇿/i],
  ['spain', /spain|spanyol|\(es\)|\[es\]|🇪🇸/i],
  ['italy', /italy|italia|\(it\)|\[it\]|🇮🇹/i],
  ['poland', /poland|polandia|\(pl\)|\[pl\]|🇵🇱/i],
  ['ukraine', /ukraine|ukraina|\(ua\)|\[ua\]|🇺🇦/i],
  // Global dan membership dicek terakhir agar negara spesifik selalu menang,
  // mis. "Mobile Legends Global (Malaysia)" tetap Malaysia dan "Weekly Diamond Pass (Brazil)" tetap Brazil.
  ['global', /global|\bworldwide\b|internasional|international/i],
  ['membership', /membership|\bpass\b/i],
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
  thailand: 'Thailand',
  vietnam: 'Vietnam',
  india: 'India',
  china: 'China',
  japan: 'Japan',
  korea: 'Korea',
  taiwan: 'Taiwan',
  hongkong: 'Hong Kong',
  usa: 'USA',
  canada: 'Canada',
  australia: 'Australia',
  saudi: 'Saudi Arabia',
  uae: 'UAE',
  uk: 'United Kingdom',
  germany: 'Germany',
  france: 'France',
  netherlands: 'Netherlands',
  myanmar: 'Myanmar',
  cambodia: 'Cambodia',
  laos: 'Laos',
  brunei: 'Brunei',
  pakistan: 'Pakistan',
  bangladesh: 'Bangladesh',
  nigeria: 'Nigeria',
  mexico: 'Mexico',
  argentina: 'Argentina',
  chile: 'Chile',
  colombia: 'Colombia',
  peru: 'Peru',
  'south africa': 'South Africa',
  'new zealand': 'New Zealand',
  spain: 'Spain',
  italy: 'Italy',
  poland: 'Poland',
  ukraine: 'Ukraine',
};

function regionLabelOf(key) {
  if (REGION_LABELS[key]) return REGION_LABELS[key];
  const text = String(key || '').replace(/[_\-]+/g, ' ').trim();
  return text ? text.replace(/\b\w/g, (ch) => ch.toUpperCase()) : key;
}

const REGION_SCAN_SKIP = /^(description|desc|note|notes|seller_note|instruction|instructions|terms|content|html|image|icon|thumbnail|url|link|slug|sku|id|product_id|category_id|item_id|variant_id|created_at|updated_at|deleted_at|last_synced_at|price|stock|stock_status|status|order_process|h2h_provider|provider_code|fallback_provider_code|apiCategory|apiCategoryId|is_smm|unit|required_fields|validation)$/i;

function collectRegionText(value, out, depth = 0) {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text && text.length <= 80) out.push(text);
    return;
  }
  if (typeof value !== 'object' || depth > 2) return;
  for (const [key, item] of Object.entries(value)) {
    if (REGION_SCAN_SKIP.test(key)) continue;
    collectRegionText(item, out, depth + 1);
  }
}

/** Kumpulkan semua nilai pendek dari variant/produk/meta untuk dideteksi regionnya. */
export function regionSourceOf({ productName, name, variant, product, meta, apiCategory } = {}) {
  const parts = [
    productName, name,
    variant?.region, variant?.country, variant?.negara,
    variant?.type, variant?.tipe, variant?.group,
    variant?.region_name, variant?.country_name, variant?.type_name,
    product?.region, product?.type, product?.tipe,
    product?.region_name, product?.country_name, product?.type_name,
    meta?.region, meta?.type, meta?.tipe,
    apiCategory?.region, apiCategory?.type,
  ];
  collectRegionText(variant, parts);
  collectRegionText(product, parts);
  collectRegionText(meta, parts);
  collectRegionText(apiCategory, parts);
  return parts.filter(Boolean).join(' ');
}

export function regionOf(name) {
  const text = String(name || '');
  for (const [key, pattern] of REGION_RULES) if (pattern.test(text)) return key;
  // Nama region dari provider yang belum ada di daftar: pakai tag dalam kurung, mis. "(Vietnam)".
  const tag = text.match(/[\(\[]\s*([A-Za-z][A-Za-z .'\-]{2,30})\s*[\)\]]/);
  if (tag) {
    const raw = tag[1].trim();
    if (!/^(diamond|diamonds|top ?up|reseller|official|promo|bonus|limited|new|unlimited|all|semua|aktif|ready|stok|stock|item|isi|regular|normal|mlbb|ml|ff|free fire|pubg|cod|codm|valorant|genshin|hsr|roblox|starlight|membership|pass|bundle|paket|event|skin|hero|game|diskon|murah)$/i.test(raw)) {
      return raw.toLowerCase().replace(/\s+/g, ' ');
    }
  }
  return null;
}

const ZONE_GAME_HINTS = /mobile\s*legends|\bmlbb\b|magic\s*chess|wild\s*rift|league\s*of\s*legends|arena\s*of\s*valor|honor\s*of\s*kings/i;
const ZONE_FIELD_KEY = /^(zone|zone_id|zoneid|server|server_id|serverid)$/i;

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

export function digitalKindOf(variant) {
  const text = `${variant.productName || ''} ${variant.name || ''}`;
  if (ROAMING_HINTS.test(text)) return 'roaming';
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
  if (/netflix|spotify|vidio|viu|disney|hbo|youtube|apple music|wetv|iqiyi|prime|bilibili|music|streaming/i.test(text)) return 'streaming';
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
/* Pemetaan varian API -> baris services                               */
/* ------------------------------------------------------------------ */

function mapVariant(apiCategory, product, variant, markup) {
  let categoryKey = detectCategory(apiCategory?.name, variant);
  const meta = variant.provider_meta || {};
  const requiredFields = Array.isArray(variant.required_fields) ? variant.required_fields : [];
  const requiresField = (key) => requiredFields.some((field) => field.key === key && field.required !== false);
  const isSmm = Boolean(variant.is_smm) || variant.order_process === 'smm' || categoryKey === 'smm';
  const orderProcess = isSmm ? 'smm' : variant.order_process || 'auto';
  const openDenom = Boolean(meta.open_denom) || requiresField('provider_qty');
  const rawStatus = variant.status === undefined ? null : variant.status;
  const rawStock = variant.stock === undefined ? null : variant.stock;
  const status = rawStatus === null ? null : String(rawStatus).trim().toLowerCase();
  // Stok tidak dilaporkan (null, kosong, atau bukan angka seperti "-") berarti tanpa batas stok.
  const stockNumber = typeof rawStock === 'string' && rawStock.trim() === '' ? NaN : Number(rawStock);
  const stock = rawStock === null || !Number.isFinite(stockNumber) ? null : stockNumber;
  const statusOff = UNAVAILABLE_STATUS.test(status || '');
  const stockEmpty = stock !== null && stock <= 0;
  const listed = !(statusOff || stockEmpty);
  const costAmount = Math.trunc(Number(variant.price) || 0);
  const productName = sanitizeText(product?.name || '');
  const name = sanitizeText(variant.name || '');
  const requiresZoneId =
    Boolean(variant.validation?.requires_zone_id) ||
    requiredFields.some((field) => field && field.required !== false && ZONE_FIELD_KEY.test(String(field.key || ''))) ||
    ZONE_GAME_HINTS.test(`${productName} ${name}`);
  const base = {
    productName,
    name,
  };
  // Pulsa punya menu sendiri di menu utama; data & SMS tetap di kategori digital.
  if (categoryKey === 'digital' && digitalKindOf(base) === 'pulsa') categoryKey = 'pulsa';
  return {
    id: Number(variant.id),
    providerCode: String(variant.id),
    productName,
    name,
    unit: variant.unit || meta.unit || (/diamond|diamonds/i.test(`${productName} ${name}`) ? 'diamond' : 'item'),
    costAmount,
    fallbackCostAmount: 0,
    markupMode: markup.mode,
    markupValue: markup.value,
    sellAmount: calcSell(costAmount, markup.mode, markup.value),
    minQty: Number(meta.min_qty ?? (openDenom ? 1 : 1)) || 1,
    maxQty: Number(meta.max_qty ?? 100000) || 100000,
    stockStatus: statusOff ? status : stockEmpty ? 'sold_out' : 'ready',
    stock,
    active: listed,
    detailLabel: meta.qty_label || null,
    meta: {
      sku: variant.sku ? sanitizeText(variant.sku) : null,
      comparePrice: Number(variant.compare_price || variant.original_price || variant.price_normal || variant.price_before) || null,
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
        requiresZoneId,
        fields: Array.isArray(variant.validation?.fields) ? variant.validation.fields : [],
      },
      description: variant.description ? sanitizeText(variant.description) : null,
      apiCategory: apiCategory?.name || '',
      apiCategoryId: apiCategory?.id ?? null,
      productId: product?.id ?? null,
      region: regionOf(regionSourceOf({ productName, name, variant, product, meta, apiCategory })),
      gameType: gameTypeOf(name),
      smmType: smmTypeOf(`${productName} ${name}`),
      digitalKind: digitalKindOf(base),
      digitalType: digitalTypeOf(base),
      aplikasiGroup: aplikasiGroupOf(base),
      voucherGroup: voucherGroupOf(base),
      ewalletGroup: ewalletGroupOf(base),
      tagihanGroup: tagihanGroupOf(base),
      rawStatus,
      rawStock,
      listed,
      hiddenReason: listed ? null : [statusOff ? 'status' : null, stockEmpty ? 'stok' : null].filter(Boolean).join(' + ') || null,
      updatedAt: variant.updated_at || null,
      categoryKey,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Sinkronisasi katalog ke SQLite                                      */
/* ------------------------------------------------------------------ */

let syncing = null;

export async function syncCatalog({ delta = false } = {}) {
  if (syncing) return syncing;
  syncing = (async () => {
    const startedIso = new Date().toISOString();
    const markup = markupSettings();
    // Delta sync memakai updated_since dari server_time respons sebelumnya (dokumentasi List Items).
    const query = { per_page: 'all' };
    const lastServerTime = getSetting('catalog_server_time', '');
    if (delta && lastServerTime) query.updated_since = lastServerTime;
    const res = await api.items(query);
    const categories = listCategories(false);
    for (const [index, category] of CATEGORIES.entries()) {
      if (category.key === 'semua') continue;
      ensureCategory({ key: category.key, name: category.title, icon: category.emoji, sortOrder: index });
    }
    const catRows = listCategories(false);
    const catMap = new Map(catRows.map((c) => [c.key, c.id]));

    const syncedIds = new Set();
    let inserted = 0;
    let updated = 0;
    const rows = [];
    for (const category of res.data || []) {
      for (const product of category.products || []) {
        for (const variant of product.variants || []) {
          rows.push(mapVariant(category, product, variant, markup));
        }
      }
    }
    const seen = new Set();
    for (const row of rows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const categoryKey = row.meta.categoryKey;
      row.categoryId = catMap.get(categoryKey) || catMap.get('aplikasi') || null;
      const result = upsertProviderService(row);
      if (result === 'inserted') inserted += 1;
      else if (result === 'updated') updated += 1;
      else continue;
      syncedIds.add(row.id);
    }
    // Item yang tidak muncul lagi di sync penuh ditandai nonaktif.
    if (!delta) deactivateMissing(syncedIds, startedIso);
    if (res.server_time) setSetting('catalog_server_time', String(res.server_time));
    else if (!delta) setSetting('catalog_server_time', new Date().toISOString());
    setSetting('catalog_last_sync', new Date().toISOString());
    setSetting('catalog_last_error', '');
    return { inserted, updated, total: rows.length, categories: categories.length };
  })()
    .catch((err) => {
      setSetting('catalog_last_error', String(err?.code || err?.message || err));
      throw err;
    })
    .finally(() => {
      syncing = null;
    });
  return syncing;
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

export function recomputeSellAmounts(value = markupSettings().value) {
  const mode = 'percent';
  const rows = allServiceRows();
  let changed = 0;
  for (const row of rows) {
    if (row.manual === 1) continue;
    const sell = calcSell(row.cost_amount, mode, value);
    if (sell !== row.sell_amount || row.markup_mode !== mode || Number(row.markup_value) !== Number(value)) {
      updateService(row.id, { sell_amount: sell, markup_mode: mode, markup_value: value });
      changed += 1;
    }
  }
  return changed;
}

export function catalogStatus() {
  const info = catalogInfo();
  return {
    count: info.active,
    total: info.total,
    inactive: info.inactive,
    syncedAt: getSetting('catalog_last_sync'),
    lastError: getSetting('catalog_last_error'),
    categories: listCategories(true).length,
  };
}

export function counts() {
  const raw = serviceCounts();
  const out = Object.fromEntries(CATEGORIES.map((c) => [c.key, 0]));
  let total = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (key === 'semua') continue;
    out[key] = value;
    total += value;
  }
  out.semua = total;
  return out;
}

export function findVariant(id) {
  return listServices({ includeHidden: false, limit: 5000 }).find((v) => v.id === Number(id)) || null;
}

export function hiddenSmmItems() {
  return allServiceRows()
    .filter((row) => row.meta && /"listed":false/.test(row.meta) && /"isSmm":true/.test(row.meta))
    .map((row) => ({ id: row.id, name: row.name, status: row.stock_status, stock: row.stock }));
}

/* ------------------------------------------------------------------ */
/* Filter chip, daftar, pencarian                                      */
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

function productNameOf(variant) {
  return (variant.productName || variant.name || '').trim();
}

function productOptions(variants, limit = 12) {
  const map = new Map();
  for (const v of variants) {
    const label = productNameOf(v);
    if (!label) continue;
    const key = slugify(label);
    const entry = map.get(key) || { key, label, count: 0 };
    entry.count += 1;
    map.set(key, entry);
  }
  const options = [option('all', 'Semua', null)];
  const items = [...map.values()]
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'id'))
    .slice(0, limit);
  for (const item of items) options.push(option(item.key, item.label, (v) => slugify(productNameOf(v)) === item.key));
  return options;
}

function productDef(variants, label = 'Produk') {
  const options = productOptions(variants);
  return options.length > 1 ? { key: 'produk', label, options } : null;
}

function regionDef(variants) {
  const seen = [...new Set(variants.map((v) => v.region).filter(Boolean))];
  if (!seen.length) return null;
  // Urutkan sesuai label resmi, lalu region lain dari provider.
  const ordered = [
    ...Object.keys(REGION_LABELS).filter((key) => seen.includes(key)),
    ...seen.filter((key) => !REGION_LABELS[key]),
  ];
  const options = [option('all', 'Semua', null)];
  for (const key of ordered) options.push(option(key, regionLabelOf(key), (v) => v.region === key));
  return { key: 'region', label: 'Negara', options };
}

const DIGITAL_KINDS = [
  ['pulsa', '📱 Pulsa Biasa'],
  ['data', '🌐 Data Internet / Paket'],
  ['sms', '📞 SMS & Telepon'],
  ['roaming', '✈️ Roaming'],
];

function digitalJenisDef(variants) {
  const options = DIGITAL_KINDS
    .filter(([kind]) => variants.some((v) => v.digitalKind === kind))
    .map(([kind, label]) => option(kind, label, (v) => v.digitalKind === kind));
  return options.length ? { key: 'jenis', label: 'Jenis', options } : null;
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
  for (const [key, entry] of products) options.push(option(key, entry.label, (v) => v.digitalType === key));
  return options.length > 1 ? { key: 'tipe', label: 'Layanan', options } : null;
}

export function filtersFor(catKey, variants = []) {
  if (!variants.length) return [];
  const defs = [];
  const add = (def) => {
    if (def) defs.push(def);
  };
  if (catKey === 'game') {
    add({ key: 'game', label: 'Game', options: productOptions(variants) });
    add(regionDef(variants));
    return defs;
  }
  if (catKey === 'digital') {
    add(digitalJenisDef(variants));
    add(regionDef(variants));
    return defs;
  }
  add(productDef(variants));
  add(regionDef(variants));
  if (catKey === 'smm') {
    const options = [option('all', 'Semua', null)];
    for (const [key, label] of [
      ['followers', 'Followers'], ['likes', 'Likes'], ['saves', 'Saves'], ['story', 'Story'], ['views', 'Views'], ['comments', 'Comments'],
    ]) {
      if (variants.some((v) => v.smmType === key)) options.push(option(key, label, (v) => v.smmType === key));
    }
    if (options.length > 1) add({ key: 'tipe', label: 'Jenis', options });
    return defs;
  }
  if (catKey === 'aplikasi') {
    const labels = {
      streaming: '🎬 Streaming & Musik', tools: '🛠️ Tools & Utilitas', editor: '🎨 Editor & Kreatif',
      game_mod: '🎮 Game/Aplikasi Mod', edukasi: '📚 Edukasi & Produktivitas', lainnya: '🗂️ Lainnya',
    };
    add({ key: 'grup', label: 'Grup', options: presentOptions(variants, 'aplikasiGroup', labels) });
    return defs;
  }
  if (catKey === 'voucher') {
    add({ key: 'grup', label: 'Jenis', options: presentOptions(variants, 'voucherGroup', { game: '🎟️ Voucher Game', giftcard: '🎬 Gift Card', lainnya: '📋 Voucher Lainnya' }) });
    return defs;
  }
  if (catKey === 'ewallet') {
    add({ key: 'grup', label: 'Jenis', options: presentOptions(variants, 'ewalletGroup', { lokal: '💵 E-Wallet Lokal', kartu: '💳 Kartu/Uang Elektronik' }) });
    return defs;
  }
  if (catKey === 'tagihan') {
    const labels = {
      internet: '🌐 Internet & TV Kabel', pln_bpjs: '🏥 BPJS & PLN', utilitas: '⛽ Utilitas (Gas/PDAM)', tv: '📺 TV Berlangganan', lainnya: '🗂️ Lainnya',
    };
    add({ key: 'grup', label: 'Jenis', options: presentOptions(variants, 'tagihanGroup', labels) });
    return defs;
  }
  return defs;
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

export function listVariants(catKey, filters = {}, search = '') {
  // Menu Top Up & Digital juga memuat layanan pulsa agar tombol Pulsa Biasa tersedia.
  let rows = catKey === 'digital'
    ? [...listServices({ categoryKey: 'digital', limit: 5000 }), ...listServices({ categoryKey: 'pulsa', limit: 5000 })]
    : listServices({ categoryKey: catKey === 'semua' ? 'semua' : catKey, limit: 5000 });
  let defs = [];
  let stage = null;
  let choice = null;

  if (catKey === 'game') {
    const gameDef = { key: 'game', label: 'Game', options: productOptions(rows) };
    const game = filters.game;
    const chosen = Boolean(game && game !== 'all' && game !== 'semua');
    // Tahap 1: pilih game. Daftar game tidak diulang dan nominal belum ditampilkan.
    if (!chosen) {
      const choices = { ...gameDef, options: gameDef.options.filter((o) => o.value !== 'all') };
      return { rows: [], total: 0, pages: 1, defs: [choices], stage: 'game', choice: null };
    }
    const gameOpt = gameDef.options.find((o) => o.value === game);
    if (gameOpt?.match) rows = rows.filter(gameOpt.match);
    choice = gameOpt?.label || game;
    // Tahap 2: jika game punya beberapa region, tampilkan menu region saja.
    const regions = regionDef(rows);
    if (regions) {
      const region = filters.region;
      const regionChosen = typeof region === 'string' && region !== '';
      if (!regionChosen) {
        return { rows: [], total: 0, pages: 1, defs: [regions], stage: 'region', choice };
      }
      const regionOpt = regions.options.find((o) => o.value === region);
      if (regionOpt?.match) rows = rows.filter(regionOpt.match);
    }
    // Tahap 3: daftar diamond, urut dari termurah ke termahal.
    defs = [];
    stage = 'items';
  } else if (catKey === 'digital') {
    // Tahap 1: pilih jenis layanan saja (Pulsa Biasa / Data / SMS / Roaming).
    const jenisDef = digitalJenisDef(rows);
    const jenis = filters.jenis;
    const jenisChosen = Boolean(jenisDef && jenis && jenis !== 'all' && jenis !== 'semua' && jenisDef.options.some((o) => o.value === jenis));
    if (!jenisChosen) {
      return { rows: [], total: 0, pages: 1, defs: jenisDef ? [jenisDef] : [], stage: 'jenis', choice: null };
    }
    const jenisOpt = jenisDef.options.find((o) => o.value === jenis);
    rows = rows.filter(jenisOpt.match);
    choice = jenisOpt.label;
    // Tahap 2: khusus Roaming, pilih negara/region dulu.
    if (jenis === 'roaming') {
      const regions = regionDef(rows);
      if (regions) {
        const region = filters.region;
        const regionChosen = typeof region === 'string' && region !== '';
        if (!regionChosen) {
          return { rows: [], total: 0, pages: 1, defs: [regions], stage: 'region', choice };
        }
        const regionOpt = regions.options.find((o) => o.value === region);
        if (regionOpt?.match) rows = rows.filter(regionOpt.match);
      }
    }
    // Tahap 3: daftar item, urut dari termurah ke termahal.
    defs = [];
    stage = 'items';
  } else if (catKey === 'pulsa') {
    // Tahap 1: pilih operator/produk, lalu region bila ada.
    const produkDef = { key: 'produk', label: 'Operator', options: productOptions(rows) };
    const produk = filters.produk;
    const produkChosen = Boolean(produk && produk !== 'all' && produk !== 'semua');
    if (!produkChosen) {
      const choices = { ...produkDef, options: produkDef.options.filter((o) => o.value !== 'all') };
      return { rows: [], total: 0, pages: 1, defs: [choices], stage: 'produk', choice: null };
    }
    const produkOpt = produkDef.options.find((o) => o.value === produk);
    if (produkOpt?.match) rows = rows.filter(produkOpt.match);
    choice = produkOpt?.label || produk;
    const regions = regionDef(rows);
    if (regions) {
      const region = filters.region;
      const regionChosen = typeof region === 'string' && region !== '';
      if (!regionChosen) {
        return { rows: [], total: 0, pages: 1, defs: [regions], stage: 'region', choice };
      }
      const regionOpt = regions.options.find((o) => o.value === region);
      if (regionOpt?.match) rows = rows.filter(regionOpt.match);
    }
    defs = [];
    stage = 'items';
  } else {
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
    rows = rows.filter((v) => `${v.productName} ${v.name} ${v.sku || ''} ${v.categoryName || ''}`.toLowerCase().includes(q));
  }

  const priceFirst = catKey === 'game' || catKey === 'digital' || catKey === 'pulsa';
  rows = [...rows].sort((a, b) =>
    priceFirst
      ? (Number(a.sellPrice) || 0) - (Number(b.sellPrice) || 0) || a.name.localeCompare(b.name, 'id') || a.id - b.id
      : a.productName.localeCompare(b.productName, 'id') || a.name.localeCompare(b.name, 'id') || a.id - b.id,
  );
  const pages = Math.max(1, Math.ceil(rows.length / config.pageSize));
  return { rows, total: rows.length, pages, defs, stage, choice };
}

export function pageOf(catKey, filters, page, search = '') {
  const result = listVariants(catKey, filters, search);
  const current = Math.min(Math.max(1, Number(page) || 1), result.pages);
  const start = (current - 1) * config.pageSize;
  return { ...result, page: current, items: result.rows.slice(start, start + config.pageSize) };
}

export function activeFiltersText(catKey, filters, variants = []) {
  const active = [];
  for (const def of filtersFor(catKey, variants)) {
    const value = filters?.[def.key];
    if (!value || value === 'all') continue;
    const opt = def.options.find((o) => o.value === value);
    if (opt) active.push(opt.label);
  }
  return active.join(' · ');
}

/** Pencarian /search case-insensitive pada nama layanan/kategori. */
export function searchServices(text, limit = 30) {
  const q = String(text || '').trim().toLowerCase();
  if (!q) return [];
  return listServices({ limit: 5000 })
    .filter((v) =>
      `${v.name} ${v.productName} ${v.categoryName} ${v.sku || ''}`.toLowerCase().includes(q),
    )
    .slice(0, limit);
}
