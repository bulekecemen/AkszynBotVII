import { config, isAdmin, isAutoTopupEnabled } from '../config.js';
import { SmmPanelError, buildConfiguredSmmPanelClient, normalizeIds } from '../services/smmPanelClient.js';
import { isSmmAutoPayAvailable, createSmmAutoInvoice, checkSmmAutoPayment } from '../services/smmAutoPay.js';
import {
  activeSmmPendingDeposit,
  cancelSmmPendingDeposit,
  createSmmPendingDepositOrder,
  processSmmPendingDeposit,
} from '../services/smmPendingDeposit.js';
import { createTopupInvoice, listPaymentChannels, channelIsOn } from '../services/gateway/qris.js';
import { createManualTopup } from '../services/topup.js';
import { manualTopupText } from '../scenes/topupSaldo.js';
import { sendQrImage } from '../services/telegramUpload.js';
import { checkRate } from '../middlewares/rateLimit.js';
import { recordSmmPanelOrder, updateSmmPanelOrderStatus } from '../db/smmPanelOrders.js';
import { creditBalance, debitBalance, getBalance } from '../db/balance.js';
import { getUserByTelegramId } from '../db/users.js';
import { answerCb, respondText } from '../ui/respond.js';
import { button, keyboard } from '../keyboards/mainMenu.js';
import { chunk, escapeHtml, formatDate, rupiah, truncate, truncateButton } from '../ui/format.js';

const ADMIN_ONLY_TEXT = '⛔ Perintah ini khusus admin toko.';
const DISABLED_TEXT =
  '📈 Jasa sosmed sedang nonaktif. Admin dapat mengaktifkannya di Panel Admin → Pengaturan .env → Jasa Sosmed.';
const MISSING_CREDENTIALS_TEXT =
  '⚠️ Kredensial Jasa sosmed belum lengkap. Isi SMM_PANEL_API_KEY dan SMM_PANEL_SECRET_KEY di Panel Admin → Pengaturan .env → Jasa Sosmed.';
const GENERIC_ERROR_TEXT = 'Terjadi kesalahan saat memproses permintaan Jasa sosmed.';
const SERVICES_TTL_MS = 5 * 60_000;
const SERVICE_PAGE_SIZE = 8;
const PLATFORM_PAGE_SIZE = 20;
const KIND_PAGE_SIZE = 12;
// Grup layanan dari nama kategori + nama layanan, misalnya "Instagram Followers".
const PLATFORM_PATTERNS = [
  [/instagram|\big\b/i, 'Instagram'],
  [/tiktok/i, 'TikTok'],
  [/youtube|\byt\b/i, 'YouTube'],
  [/facebook|\bfb\b/i, 'Facebook'],
  [/twitter|\bx\b/i, 'Twitter/X'],
  [/telegram/i, 'Telegram'],
  [/whatsapp|\bwa\b/i, 'WhatsApp'],
  [/spotify/i, 'Spotify'],
  [/shopee/i, 'Shopee'],
  [/tokopedia/i, 'Tokopedia'],
  [/soundcloud/i, 'SoundCloud'],
  [/threads/i, 'Threads'],
  [/linkedin/i, 'LinkedIn'],
  [/snapchat/i, 'Snapchat'],
  [/pinterest/i, 'Pinterest'],
  [/twitch/i, 'Twitch'],
  [/discord/i, 'Discord'],
  [/google/i, 'Google'],
  [/\bline\b/i, 'Line'],
];
const KIND_PATTERNS = [
  [/followers?|\bfollow\b|pengikut/i, 'Followers'],
  [/\blikes?\b|\bsuka\b/i, 'Likes'],
  [/\bviews?\b|ditonton|viewer/i, 'Views'],
  [/comments?|komentar/i, 'Comments'],
  [/shares?/i, 'Shares'],
  [/saves?/i, 'Saves'],
  [/subscribers?|\bsubs\b/i, 'Subscribers'],
  [/members?/i, 'Members'],
  [/stor(y|ies)/i, 'Story'],
  [/\bplays?\b/i, 'Plays'],
  [/\bstreams?\b/i, 'Streams'],
  [/\bvotes?\b/i, 'Votes'],
  [/\breviews?\b/i, 'Reviews'],
  [/reposts?|retweets?/i, 'Reposts'],
  [/joins?/i, 'Joins'],
  [/live/i, 'Live'],
];
const PLATFORM_ICONS = {
  Instagram: '📸',
  TikTok: '🎵',
  YouTube: '▶️',
  Facebook: '👍',
  'Twitter/X': '🐦',
  Telegram: '✈️',
  WhatsApp: '💬',
  Spotify: '🎧',
  Shopee: '🛒',
  Tokopedia: '🛒',
  SoundCloud: '☁️',
  Threads: '🧵',
  LinkedIn: '💼',
  Snapchat: '👻',
  Pinterest: '📌',
  Twitch: '🎮',
  Discord: '🎮',
  Google: '🔎',
  Line: '💬',
};
const KIND_ICONS = {
  Followers: '👥',
  Likes: '❤️',
  Views: '👁️',
  Comments: '💬',
  Shares: '🔁',
  Saves: '🔖',
  Subscribers: '🔔',
  Members: '👥',
  Story: '📖',
  Plays: '▶️',
  Streams: '🎧',
  Votes: '🗳️',
  Reviews: '⭐',
  Reposts: '🔁',
  Joins: '➕',
  Live: '🔴',
};
const PROMPT_REASKS = {
  status: 'Kirim ID order yang ingin dicek.',
  refill: 'Kirim ID order yang ingin di-refill.',
  cancel: 'Kirim ID order yang ingin di-cancel.',
  refstatus: 'Kirim ID refill yang ingin dicek statusnya.',
};
let servicesCache = { at: 0, items: [] };

const FIELD_LABELS = {
  status: 'Status',
  refill: 'ID Refill',
  cancel: 'Cancel',
  order: 'ID Order',
  id: 'ID',
  charge: 'Charge',
  start_count: 'Start count',
  remains: 'Remaining',
  currency: 'Mata uang',
  msg: 'Pesan',
  message: 'Pesan',
};

function actorId(ctx) {
  return String(ctx.from?.id ?? ctx.chat?.id ?? '');
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function clearWizard(session) {
  if (!session) return;
  session.awaiting = null;
  session.smm = null;
}

function commandBody(text) {
  const raw = String(text ?? '');
  const match = raw.match(/^\/[^\s@]+(?:@[^\s@]+)?(?:\s+([\s\S]*))?$/);
  return match ? String(match[1] ?? '').trim() : raw.trim();
}

function firstArg(body) {
  return String(body ?? '').trim().split(/\s+/)[0] || '';
}

/** Teks aman dari nilai panel (tanpa membocorkan objek mentah). */
function textValue(value) {
  if (value === undefined || value === null || value === '') return '-';
  if (typeof value === 'object') return '-';
  return escapeHtml(truncate(String(value), 200));
}

function accessProblem(userId) {
  if (config.smmPanelAdminOnly && !isAdmin(userId)) return ADMIN_ONLY_TEXT;
  if (!config.smmPanelEnabled) return DISABLED_TEXT;
  if (!String(config.smmPanelApiKey || '').trim() || !String(config.smmPanelSecretKey || '').trim()) {
    return MISSING_CREDENTIALS_TEXT;
  }
  return null;
}

function backKeyboard(extraRows = []) {
  return keyboard([
    ...extraRows,
    [button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')],
  ]);
}

function rateLimited(ctx) {
  return respondText(ctx, { text: '⏳ Terlalu cepat. Tunggu beberapa detik lalu coba lagi.', keyboard: backKeyboard() });
}

async function needAccess(ctx, userId) {
  const problem = accessProblem(userId);
  if (!problem) return false;
  await respondText(ctx, {
    text: problem,
    keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
  });
  return true;
}

function buildClient() {
  return buildConfiguredSmmPanelClient();
}

export function smmMenuText() {
  return [
    '🤖 <b>Jasa sosmed</b>',
    '<blockquote>Pilih menu lewat tombol di bawah. Katalog layanan, order, cek status, refill, dan cancel terhubung langsung ke panel. Kunci API dan secret tidak pernah ditampilkan.</blockquote>',
    '',
    '<i>Aksi massal: /refillmassal &lt;id1,id2,...&gt; dan /cancelmassal &lt;id1,id2,...&gt; (maks 100 ID).</i>',
  ].join('\n');
}

export function smmMenuKeyboard() {
  const rows = [
    [button('🛍️ Katalog Layanan', 'smm:cat')],
    [button('👤 Saldo Panel', 'smm:profile'), button('📋 Cek Status', 'smm:status')],
    [button('🛒 Order Custom Comments', 'smm:comments')],
    [button('🔁 Refill', 'smm:refill'), button('❌ Cancel', 'smm:cancel')],
    [button('📦 Status Refill', 'smm:refstatus')],
  ];
  // Isi saldo otomatis hanya tampil bila QRIS otomatis aktif.
  if (isAutoTopupEnabled()) rows.splice(1, 0, [button('⚡ Isi Saldo Otomatis', 'smm:topup')]);
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

async function loadServices(force = false) {
  const now = Date.now();
  if (!force && servicesCache.at && now - servicesCache.at < SERVICES_TTL_MS) return servicesCache.items;
  const data = await buildClient().services();
  if (!Array.isArray(data)) {
    throw new SmmPanelError('Respons daftar layanan dari panel tidak valid.', { code: 'INVALID_SERVICES' });
  }
  const items = data.filter(
    (s) =>
      s &&
      typeof s === 'object' &&
      !Array.isArray(s) &&
      s.id !== undefined &&
      s.id !== null &&
      String(s.id).trim() !== '' &&
      s.name !== undefined &&
      s.name !== null &&
      String(s.name).trim() !== '',
  );
  servicesCache = { at: now, items };
  return items;
}

function detectPattern(text, patterns) {
  for (const [pattern, label] of patterns) {
    if (pattern.test(text)) return label;
  }
  return '';
}

/** Platform layanan, misalnya "Instagram" atau "TikTok". */
function servicePlatformName(service) {
  const category = String(service?.category ?? '').trim();
  const name = String(service?.name ?? '').trim();
  const platform = detectPattern(category, PLATFORM_PATTERNS) || detectPattern(name, PLATFORM_PATTERNS);
  if (platform) return platform;
  return category || 'Lainnya';
}

/** Jenis layanan, misalnya "Followers", "Likes", atau "Views". */
function serviceKindLabel(service) {
  const category = String(service?.category ?? '').trim();
  const name = String(service?.name ?? '').trim();
  const kind = detectPattern(`${category} ${name}`, KIND_PATTERNS);
  if (kind) return kind;
  const type = `${service?.type ?? ''} ${service?.service_type ?? ''} ${service?.subcategory ?? ''}`.toLowerCase();
  if (/comment/.test(type)) return 'Comments';
  return 'Lainnya';
}

function sortLabel(a, b) {
  if (a.name === 'Lainnya' && b.name !== 'Lainnya') return 1;
  if (b.name === 'Lainnya' && a.name !== 'Lainnya') return -1;
  return a.name.localeCompare(b.name, 'id');
}

/** Katalog dua tingkat: platform lalu jenis layanan. */
function buildCatalog(items) {
  const platformMap = new Map();
  for (const service of items) {
    const platform = servicePlatformName(service);
    if (!platformMap.has(platform)) platformMap.set(platform, new Map());
    const kindMap = platformMap.get(platform);
    const kind = serviceKindLabel(service);
    if (!kindMap.has(kind)) kindMap.set(kind, []);
    kindMap.get(kind).push(service);
  }
  return [...platformMap.entries()]
    .map(([name, kindMap]) => {
      const kinds = [...kindMap.entries()]
        .map(([kindName, list]) => ({ name: kindName, items: list }))
        .sort(sortLabel);
      return { name, kinds, count: kinds.reduce((sum, k) => sum + k.items.length, 0) };
    })
    .sort(sortLabel);
}

function serviceKind(service) {
  const type = `${service?.type ?? ''} ${service?.service_type ?? ''} ${service?.subcategory ?? ''}`.toLowerCase();
  const name = String(service?.name ?? '').toLowerCase();
  if (/comment/.test(type) || /custom\s+comments?/.test(name)) return 'comments';
  return 'default';
}

function paymentEnabled() {
  return Boolean(config.smmPanelPaymentEnabled);
}

function priceSettings() {
  const unit = Math.max(1, Number(config.smmPanelPriceUnit) || 1000);
  const rate = Math.max(0, Number(config.smmPanelCurrencyRate) || 0);
  const markup = Math.max(0, Number(config.smmPanelMarkupPercent) || 0);
  return { unit, rate, markup };
}

/** Harga jual panel dalam Rupiah untuk satu satuan harga (per PRICE_UNIT jumlah). */
function sellPriceForUnit(service) {
  const price = Number(service?.price);
  if (!Number.isFinite(price) || price <= 0) return 0;
  const { rate, markup } = priceSettings();
  const raw = price * rate * (1 + markup / 100);
  return Number.isFinite(raw) && raw > 0 ? Math.max(1, Math.ceil(raw - 1e-9)) : 0;
}

/** Total harga jual (Rupiah, dibulatkan ke atas) untuk jumlah order. 0 bila harga tidak valid. */
export function calcSmmOrderPrice(service, quantity) {
  const price = Number(service?.price);
  const qty = Number(quantity);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(qty) || qty <= 0) return 0;
  const { unit, rate, markup } = priceSettings();
  const raw = ((price * qty) / unit) * rate * (1 + markup / 100);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return Math.max(1, Math.ceil(raw - 1e-9));
}

function quantityError(service, quantity) {
  const qty = Number(quantity);
  if (!Number.isFinite(qty) || qty <= 0) return 'Quantity harus berupa angka positif.';
  const min = Number(service?.min);
  const max = Number(service?.max);
  if (Number.isFinite(min) && qty < min) return `Jumlah minimal untuk layanan ini ${min}.`;
  if (Number.isFinite(max) && max > 0 && qty > max) return `Jumlah maksimal untuk layanan ini ${max}.`;
  return '';
}

function countComments(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean).length;
}

function serviceSnapshot(service) {
  return {
    service: String(service.id),
    serviceName: String(service.name),
    price: service.price,
    min: service.min,
    max: service.max,
  };
}

function serviceDetailText(service) {
  const lines = [
    `🛍️ <b>${textValue(service.name)}</b>`,
    '<blockquote>',
    `ID Layanan: <code>${textValue(service.id)}</code>`,
  ];
  if (service.category) lines.push(`Kategori: ${textValue(service.category)}`);
  if (service.price !== undefined && service.price !== null && String(service.price).trim() !== '') {
    lines.push(`Harga: ${textValue(service.price)}`);
    if (paymentEnabled()) {
      const per = sellPriceForUnit(service);
      if (per > 0) lines.push(`Harga jual: ${rupiah(per)} per ${priceSettings().unit}`);
    }
  }
  if (service.min !== undefined || service.max !== undefined) {
    lines.push(`Min / Maks: ${textValue(service.min)} / ${textValue(service.max)}`);
  }
  const type = service.type ?? service.service_type;
  if (type !== undefined && type !== null && String(type).trim() !== '') lines.push(`Tipe: ${textValue(type)}`);
  lines.push('</blockquote>');
  const comments = serviceKind(service) === 'comments';
  lines.push(comments ? 'Tekan 💬 Order Custom Comments untuk mengisi komentar.' : 'Tekan 🛒 Order untuk melanjutkan.');
  return lines.join('\n');
}

function serviceBackKeyboard(service, items) {
  const catalog = buildCatalog(items);
  const pName = servicePlatformName(service);
  const kName = serviceKindLabel(service);
  const pIdx = Math.max(0, catalog.findIndex((p) => p.name === pName));
  const kinds = catalog[pIdx]?.kinds ?? [];
  const kIdx = Math.max(0, kinds.findIndex((k) => k.name === kName));
  const index = kinds[kIdx]?.items.findIndex((s) => String(s.id) === String(service.id)) ?? 0;
  const page = Math.max(1, Math.floor(Math.max(0, index) / SERVICE_PAGE_SIZE) + 1);
  const comments = serviceKind(service) === 'comments';
  return keyboard([
    [
      button(comments ? '💬 Order Custom Comments' : '🛒 Order', `smm:order:${String(service.id).slice(0, 48)}`),
    ],
    [button('◀️ Kembali', `smm:kind:${pIdx}:${kIdx}:${page}`), button('🏠 Menu Utama', 'm:main')],
  ]);
}

async function showServicesCatalog(ctx, pageNumber = 1) {
  const items = await loadServices();
  const catalog = buildCatalog(items);
  if (!catalog.length) {
    return respondText(ctx, {
      text: 'Belum ada layanan yang tersedia di panel.',
      keyboard: backKeyboard(),
    });
  }
  const pages = Math.max(1, Math.ceil(catalog.length / PLATFORM_PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(pageNumber) || 1), pages);
  const start = (page - 1) * PLATFORM_PAGE_SIZE;
  const slice = catalog.slice(start, start + PLATFORM_PAGE_SIZE);
  const lines = [
    '🛍️ <b>Katalog Jasa sosmed</b>',
    `<blockquote>Pilih platform layanan. Halaman ${page} / ${pages} · Total ${items.length} layanan dalam ${catalog.length} platform.</blockquote>`,
  ];
  const rows = chunk(
    slice.map((p, i) =>
      button(
        truncateButton(`${PLATFORM_ICONS[p.name] || '📱'} ${p.name} (${p.count})`, 40),
        `smm:plat:${start + i}:1`,
      ),
    ),
    2,
  );
  const nav = [];
  if (page > 1) nav.push(button('⬅️ Sebelumnya', `smm:cat:${page - 1}`));
  if (page < pages) nav.push(button('➡️ Berikutnya', `smm:cat:${page + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([button('👤 Saldo Panel', 'smm:profile'), button('📋 Cek Status', 'smm:status')]);
  rows.push([button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard(rows) });
}

async function showServicePlatform(ctx, platformIndex, pageNumber = 1) {
  const items = await loadServices();
  const catalog = buildCatalog(items);
  const platform = catalog[Math.trunc(Number(platformIndex))];
  if (!platform) return showServicesCatalog(ctx);
  const pages = Math.max(1, Math.ceil(platform.kinds.length / KIND_PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(pageNumber) || 1), pages);
  const start = (page - 1) * KIND_PAGE_SIZE;
  const slice = platform.kinds.slice(start, start + KIND_PAGE_SIZE);
  const lines = [
    `${PLATFORM_ICONS[platform.name] || '📱'} <b>${escapeHtml(truncate(platform.name, 80))}</b>`,
    `<blockquote>Pilih jenis layanan. Halaman ${page} / ${pages} · Total ${platform.count} layanan dalam ${platform.kinds.length} jenis.</blockquote>`,
  ];
  const rows = chunk(
    slice.map((kind, i) =>
      button(
        truncateButton(`${KIND_ICONS[kind.name] || '📂'} ${kind.name} (${kind.items.length})`, 40),
        `smm:kind:${Math.trunc(Number(platformIndex))}:${start + i}:1`,
      ),
    ),
    2,
  );
  const nav = [];
  if (page > 1) nav.push(button('⬅️ Sebelumnya', `smm:plat:${Math.trunc(Number(platformIndex))}:${page - 1}`));
  if (page < pages) nav.push(button('➡️ Berikutnya', `smm:plat:${Math.trunc(Number(platformIndex))}:${page + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([button('◀️ Katalog', 'smm:cat'), button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard(rows) });
}

async function showServiceKind(ctx, platformIndex, kindIndex, pageNumber = 1) {
  const items = await loadServices();
  const catalog = buildCatalog(items);
  const pIdx = Math.trunc(Number(platformIndex));
  const kIdx = Math.trunc(Number(kindIndex));
  const platform = catalog[pIdx];
  const kind = platform?.kinds[kIdx];
  if (!kind) return showServicesCatalog(ctx);
  const pages = Math.max(1, Math.ceil(kind.items.length / SERVICE_PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(pageNumber) || 1), pages);
  const slice = kind.items.slice((page - 1) * SERVICE_PAGE_SIZE, page * SERVICE_PAGE_SIZE);
  const lines = [
    `${KIND_ICONS[kind.name] || '📂'} <b>${escapeHtml(truncate(`${platform.name} ${kind.name}`, 80))}</b>`,
    `<blockquote>Halaman ${page} / ${pages} · Total ${kind.items.length} layanan</blockquote>`,
  ];
  const rows = slice.map((service) => {
    const icon = serviceKind(service) === 'comments' ? '💬' : '📈';
    const price =
      service.price !== undefined && service.price !== null && String(service.price).trim() !== ''
        ? ` — ${String(service.price)}`
        : '';
    const label = truncateButton(`${icon} ${String(service.name)}${price}`, 60);
    return [button(label, `smm:svc:${String(service.id).slice(0, 48)}`)];
  });
  const nav = [];
  if (page > 1) nav.push(button('⬅️ Sebelumnya', `smm:kind:${pIdx}:${kIdx}:${page - 1}`));
  if (page < pages) nav.push(button('➡️ Berikutnya', `smm:kind:${pIdx}:${kIdx}:${page + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([
    button(truncateButton(`◀️ ${platform.name}`, 24), `smm:plat:${pIdx}:1`),
    button('🏠 Menu Utama', 'm:main'),
  ]);
  return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard(rows) });
}

async function findService(serviceId) {
  let items = await loadServices();
  let service = items.find((s) => String(s.id) === String(serviceId));
  if (!service) {
    items = await loadServices(true);
    service = items.find((s) => String(s.id) === String(serviceId));
  }
  return { items, service };
}

const NOT_FOUND_KEYBOARD = keyboard([
  [button('🛍️ Katalog', 'smm:cat'), button('🏠 Menu Utama', 'm:main')],
]);

async function showServiceDetail(ctx, serviceId) {
  const { items, service } = await findService(serviceId);
  if (!service) {
    return respondText(ctx, {
      text: '❌ Layanan tidak ditemukan. Katalog mungkin sudah berubah. Buka ulang katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  return respondText(ctx, { text: serviceDetailText(service), keyboard: serviceBackKeyboard(service, items) });
}

async function startOrderFromCatalog(ctx, session, serviceId) {
  const { service } = await findService(serviceId);
  if (!service) {
    return respondText(ctx, {
      text: '❌ Layanan tidak ditemukan. Katalog mungkin sudah berubah. Buka ulang katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  const type = serviceKind(service) === 'comments' ? 'comments' : 'default';
  const total = type === 'comments' ? 3 : 2;
  const label = type === 'comments' ? 'Custom Comments' : 'Default';
  session.awaiting = 'smm';
  session.smm = {
    type,
    step: 'target',
    data: serviceSnapshot(service),
  };
  return respondText(ctx, {
    text: [
      `🧩 <b>Order Jasa sosmed — ${label}</b>`,
      `<blockquote>Layanan: ${textValue(service.name)} (ID ${textValue(service.id)})`,
      `Langkah 1/${total}: kirim URL atau username target.`,
      'Ketik /batal untuk membatalkan.</blockquote>',
    ].join('\n'),
    keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
  });
}

function startPrompt(ctx, session, type, promptText) {
  session.awaiting = 'smm';
  session.smm = { type, step: 'input', data: {} };
  return respondText(ctx, {
    text: `${promptText}\nKetik /batal untuk membatalkan.`,
    keyboard: keyboard([[button('🏠 Menu Utama', 'm:main')]]),
  });
}

export function formatProfile(profile) {
  const data = Array.isArray(profile) ? profile[0] : profile;
  if (!data || typeof data !== 'object') {
    return '❌ Profil Jasa sosmed tidak tersedia.';
  }
  const balance = data.balance ?? data.funds;
  const currency = data.currency ? ` ${textValue(data.currency)}` : '';
  return [
    '👤 <b>Profil Jasa sosmed</b>',
    '<blockquote>',
    `Username: ${textValue(data.username)}`,
    `Nama: ${textValue(data.full_name ?? data.name)}`,
    `Saldo: ${textValue(balance)}${currency}`,
    '</blockquote>',
  ].join('\n');
}

export function formatServices(services, category) {
  if (!Array.isArray(services)) {
    return '❌ Respons daftar layanan dari panel tidak valid.';
  }

  const keyword = String(category ?? '').trim().toLowerCase();
  const filtered = keyword
    ? services.filter((service) =>
        `${String(service?.category ?? '')} ${servicePlatformName(service)} ${serviceKindLabel(service)}`
          .toLowerCase()
          .includes(keyword),
      )
    : services;

  if (filtered.length === 0) {
    return keyword
      ? `Tidak ada layanan untuk kategori "${escapeHtml(truncate(category, 60))}".`
      : 'Belum ada layanan yang tersedia.';
  }

  const lines = [`📈 <b>Daftar layanan Jasa sosmed (${filtered.length})</b>`];
  let length = lines[0].length;
  let shown = 0;
  for (const service of filtered.slice(0, 30)) {
    const s = service && typeof service === 'object' ? service : {};
    const categoryText = s.category ? ` | ${textValue(s.category)}` : '';
    const line = [
      `• ${textValue(s.id)} — ${textValue(s.name)}`,
      `  Harga: ${textValue(s.price)} | Min: ${textValue(s.min)} | Max: ${textValue(s.max)}${categoryText}`,
    ].join('\n');
    if (shown > 0 && length + line.length > 3300) break;
    lines.push(line);
    length += line.length + 1;
    shown += 1;
  }
  if (filtered.length > shown) {
    lines.push('', `Menampilkan ${shown} dari ${filtered.length} layanan. Gunakan kategori untuk mempersempit.`);
  }
  lines.push(
    '',
    '<b>Order default</b>',
    '/smmorder &lt;service_id&gt; &lt;target&gt; &lt;quantity&gt;',
    '',
    '<b>Order custom comments</b>',
    '/orderkomentar &lt;service_id&gt; &lt;target&gt; &lt;username&gt; &lt;komentar&gt;',
  );
  return lines.join('\n');
}

export function formatOrderStatus(data, orderId) {
  const item = Array.isArray(data) ? data[0] : data;
  if (!item || typeof item !== 'object') {
    return `ℹ️ Status order <code>${escapeHtml(truncate(String(orderId), 60))}</code> tidak tersedia.`;
  }
  const lines = [
    '📋 <b>Status Order Jasa sosmed</b>',
    '<blockquote>',
    `ID Order: <code>${escapeHtml(truncate(String(orderId), 60))}</code>`,
    `Status: ${textValue(item.status)}`,
  ];
  if (item.start_count !== undefined) lines.push(`Start count: ${textValue(item.start_count)}`);
  if (item.remains !== undefined) lines.push(`Remaining: ${textValue(item.remains)}`);
  if (item.charge !== undefined) {
    lines.push(`Charge: ${textValue(item.charge)}${item.currency ? ` ${textValue(item.currency)}` : ''}`);
  }
  if (item.msg) lines.push(`Pesan: ${textValue(item.msg)}`);
  lines.push('</blockquote>');
  return lines.join('\n');
}

function itemLine(item, idKey) {
  if (item === null || item === undefined) return '❌ -: data kosong';
  if (typeof item !== 'object' || Array.isArray(item)) return `• ${textValue(item)}`;

  const id = item[idKey] ?? item.order ?? item.refill ?? item.cancel ?? item.id ?? '-';
  const statusVal = item.status;
  const msg = item.msg ?? item.message ?? item.error;
  let ok;
  if (typeof statusVal === 'boolean') {
    ok = statusVal;
  } else if (typeof statusVal === 'string' && statusVal.trim()) {
    ok = !/fail|error|gagal|invalid|ditolak|rejected|denied/i.test(statusVal);
  } else {
    ok = !item.error;
  }

  const parts = [];
  if (statusVal !== undefined && statusVal !== null && statusVal !== '' && typeof statusVal !== 'boolean') {
    parts.push(textValue(statusVal));
  }
  if (item.refill !== undefined && item.refill !== null && String(item.refill) !== String(id)) {
    parts.push(`Refill: ${textValue(item.refill)}`);
  }
  if (item.cancel !== undefined && item.cancel !== null && String(item.cancel) !== String(id)) {
    parts.push(`Cancel: ${textValue(item.cancel)}`);
  }
  if (item.order !== undefined && item.order !== null && String(item.order) !== String(id)) {
    parts.push(`Order: ${textValue(item.order)}`);
  }
  if (msg !== undefined && msg !== null && msg !== '') parts.push(textValue(msg));
  if (!parts.length) parts.push(ok ? 'berhasil' : 'gagal');
  return `${ok ? '✅' : '❌'} ${textValue(id)}: ${parts.join(' | ')}`;
}

export function formatMassResult(data, idKey = 'order', label = 'aksi') {
  const heading = `📦 <b>Hasil ${escapeHtml(label)}</b>`;

  if (Array.isArray(data)) {
    if (!data.length) return `${heading}\n<blockquote>Tidak ada data hasil.</blockquote>`;
    const lines = [heading];
    let length = heading.length;
    let shown = 0;
    for (const item of data.slice(0, 100)) {
      const line = itemLine(item, idKey);
      if (shown > 0 && length + line.length > 3400) break;
      lines.push(line);
      length += line.length + 1;
      shown += 1;
    }
    if (shown < data.length) lines.push(`…dan ${data.length - shown} item lainnya.`);
    return lines.join('\n');
  }

  if (data && typeof data === 'object') {
    const singleKeys = ['status', 'msg', 'message', 'error', 'refill', 'cancel', 'order', 'id'];
    if (singleKeys.some((key) => hasOwn(data, key))) {
      return `${heading}\n${itemLine(data, idKey)}`;
    }
    const entries = Object.entries(data);
    if (!entries.length) return `${heading}\n<blockquote>Tidak ada data hasil.</blockquote>`;
    const lines = [heading];
    let length = heading.length;
    let shown = 0;
    for (const [key, value] of entries.slice(0, 100)) {
      const line =
        value && typeof value === 'object' && !Array.isArray(value)
          ? itemLine({ ...value, [idKey]: value[idKey] ?? key }, idKey)
          : `• ${textValue(key)}: ${textValue(value)}`;
      if (shown > 0 && length + line.length > 3400) break;
      lines.push(line);
      length += line.length + 1;
      shown += 1;
    }
    if (shown < entries.length) lines.push(`…dan ${entries.length - shown} item lainnya.`);
    return lines.join('\n');
  }

  if (data === null || data === undefined || data === '') {
    return `${heading}\n<blockquote>Permintaan terkirim.</blockquote>`;
  }
  return `${heading}\n<blockquote>${textValue(data)}</blockquote>`;
}

export function formatSingleDetail(data, { icon = '✅', title, idLabel = 'ID Order', fallbackId = '', idKey = 'order' }) {
  const head = `${icon} <b>${escapeHtml(title)}</b>`;
  if (Array.isArray(data)) return formatMassResult(data, idKey, title);
  if (data === null || data === undefined || data === '') {
    return `${head}\n<blockquote>${escapeHtml(idLabel)}: <code>${escapeHtml(truncate(String(fallbackId), 60))}</code></blockquote>`;
  }
  if (typeof data !== 'object') {
    return `${head}\n<blockquote>${escapeHtml(idLabel)}: <code>${escapeHtml(truncate(String(fallbackId), 60))}</code>\nHasil: ${textValue(data)}</blockquote>`;
  }
  if (data.status === false) {
    const msg = data.msg ?? data.message ?? 'Panel menolak permintaan.';
    return `❌ <b>${escapeHtml(title)} ditolak</b>\n<blockquote>${textValue(msg)}</blockquote>`;
  }

  const lines = [head, '<blockquote>', `${escapeHtml(idLabel)}: <code>${escapeHtml(truncate(String(fallbackId), 60))}</code>`];
  for (const key of ['status', 'refill', 'cancel', 'order', 'id', 'charge', 'start_count', 'remains', 'currency', 'msg', 'message']) {
    if (!hasOwn(data, key)) continue;
    const value = data[key];
    if (value === undefined || value === null || value === '' || typeof value === 'object') continue;
    if ((key === idKey || key === 'order' || key === 'id') && String(value) === String(fallbackId)) continue;
    const label = FIELD_LABELS[key] || key;
    const shown = key === 'status' && typeof value === 'boolean' ? (value ? 'berhasil' : 'gagal') : value;
    lines.push(`${label}: ${textValue(shown)}`);
  }
  lines.push('</blockquote>');
  return lines.join('\n');
}

function replyError(ctx, error) {
  if (error instanceof SmmPanelError) {
    console.warn(`[smm-panel] gagal (${error.code || 'error'})`);
    return respondText(ctx, {
      text: `❌ ${escapeHtml(truncate(String(error.message || 'Permintaan gagal.'), 300))}`,
    });
  }
  console.error('[smm-panel] error:', error?.code || error?.name || 'unknown');
  return respondText(ctx, { text: `❌ ${GENERIC_ERROR_TEXT}` });
}

function extractOrderId(result) {
  if (Array.isArray(result)) return extractOrderId(result[0]);
  if (result && typeof result === 'object') {
    for (const key of ['id', 'order', 'order_id']) {
      const value = result[key];
      if (value !== undefined && value !== null && String(value).trim() !== '') return String(value);
    }
    return '';
  }
  if (result === undefined || result === null) return '';
  return String(result).trim();
}

async function prepareOrder(ctx, session, userId, payload) {
  const { service } = await findService(payload.service);
  if (!service) {
    clearWizard(session);
    return respondText(ctx, {
      text: '❌ Layanan tidak ditemukan. Katalog mungkin sudah berubah. Buka ulang katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  const isComments = payload.komen !== undefined;
  const quantity = isComments ? countComments(payload.komen) : Number(payload.quantity);
  if (isComments && quantity <= 0) {
    clearWizard(session);
    return respondText(ctx, { text: '❌ Komentar tidak boleh kosong. Mulai order lagi.' });
  }
  const qtyError = quantityError(service, quantity);
  if (qtyError) {
    return respondText(ctx, { text: `❌ ${escapeHtml(qtyError)}` });
  }

  const pay = paymentEnabled();
  const total = pay ? calcSmmOrderPrice(service, quantity) : 0;
  if (pay && total <= 0) {
    return respondText(ctx, { text: '❌ Harga layanan tidak tersedia. Order belum diproses.' });
  }
  const user = getUserByTelegramId(userId);
  if (pay && !user) {
    return respondText(ctx, { text: '❌ Data akun belum siap. Kirim /start lalu coba lagi.' });
  }
  const balance = pay ? getBalance(user.id) : 0;
  const autoPay = pay && isSmmAutoPayAvailable();

  const order = { service: String(service.id), data: payload.data, quantity };
  if (isComments) {
    order.username = payload.username || '';
    order.komen = payload.komen;
  }
  session.awaiting = 'smm';
  session.smm = {
    type: isComments ? 'comments' : 'default',
    step: 'confirm',
    userId: String(userId),
    data: {
      order,
      userId: user?.id ?? null,
      serviceName: String(service.name),
      quantity,
      total,
    },
  };

  const lines = [
    '🧾 <b>Konfirmasi Order Jasa sosmed</b>',
    '<blockquote>',
    `Layanan: ${textValue(service.name)} (ID ${textValue(service.id)})`,
    `Target: ${textValue(payload.data)}`,
    `Jumlah: ${quantity}`,
  ];
  if (order.username) lines.push(`Username: ${textValue(order.username)}`);
  if (isComments) lines.push(`Komentar: ${textValue(order.komen)}`);
  if (pay) {
    lines.push(`Total bayar: <b>${rupiah(total)}</b>`);
    lines.push(`Saldo Anda: ${rupiah(balance)}`);
    if (balance >= total) lines.push(`Sisa saldo: ${rupiah(balance - total)}`);
    else lines.push(`Saldo kurang: ${rupiah(total - balance)}`);
  } else {
    lines.push('Pembayaran saldo nonaktif. Order tidak memotong saldo.');
  }
  lines.push('</blockquote>');
  if (!pay) lines.push('Tekan ✅ Kirim Order untuk memproses.');
  else if (balance >= total) {
    lines.push(
      autoPay
        ? 'Tekan ✅ Bayar & Order untuk bayar dengan saldo, atau 💳 Bayar Otomatis (QRIS) untuk bayar lewat QRIS.'
        : 'Tekan ✅ Bayar & Order untuk memproses.',
    );
  } else {
    const options = [];
    if (autoPay) options.push('💳 Bayar Otomatis (QRIS)');
    options.push('💰 Deposit Saldo & Bayar');
    lines.push(`Saldo kurang ${rupiah(total - balance)}. Tekan ${options.join(' atau ')} untuk membayar.`);
  }
  return respondText(ctx, {
    text: lines.join('\n'),
    keyboard: smmConfirmKeyboard({ pay, enough: balance >= total, autoPay }),
  });
}

function smmConfirmKeyboard({ pay, enough, autoPay }) {
  const rows = [];
  if (!pay) rows.push([button('✅ Kirim Order', 'smm:pay')]);
  else if (enough) rows.push([button('✅ Bayar & Order', 'smm:pay')]);
  if (pay && autoPay) rows.push([button('💳 Bayar Otomatis (QRIS)', 'smm:qris')]);
  if (pay && !enough) rows.push([button('💰 Deposit Saldo & Bayar', 'smm:dep')]);
  rows.push([button('❌ Batal', 'smm:pc')]);
  return keyboard(rows);
}

function insufficientBalanceKeyboard() {
  return keyboard([
    [button('💰 Isi Saldo', 'bal:menu'), button('🛍️ Katalog', 'smm:cat')],
    [button('🏠 Menu Utama', 'm:main')],
  ]);
}

async function handleSmmPay(ctx, session) {
  const wizard = session?.smm;
  const d = wizard?.data;
  if (!wizard || wizard.step !== 'confirm' || !d?.order) {
    return respondText(ctx, {
      text: '⌛ Sesi order sudah berakhir. Mulai order lagi dari katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  const userId = actorId(ctx);
  if (String(wizard.userId) !== String(userId)) {
    return respondText(ctx, { text: '❌ Sesi order ini bukan milik Anda.' });
  }
  if (d.paying) return;
  if (!checkRate(`smm-order:${userId}`, { max: 3, windowMs: 60_000 })) {
    return respondText(ctx, {
      text: '⏳ Terlalu banyak percobaan order. Tunggu 1 menit lalu coba lagi lewat /smmorder.',
    });
  }

  d.paying = true;
  const pay = paymentEnabled() && d.total > 0;
  const token = `SMM-${Date.now().toString(36).toUpperCase()}`;
  let debited = false;
  if (pay) {
    try {
      debitBalance(d.userId, d.total, 'deduct', {
        orderId: token,
        note: `Pembayaran order Jasa sosmed ${String(d.serviceName).slice(0, 80)}`,
      });
      debited = true;
    } catch (error) {
      d.paying = false;
      clearWizard(session);
      if (error.message === 'SALDO_TIDAK_CUKUP') {
        return respondText(ctx, {
          text: '❌ Saldo tidak cukup. Isi saldo lalu ulangi order.',
          keyboard: insufficientBalanceKeyboard(),
        });
      }
      console.error('[smm-panel] gagal potong saldo:', error?.code || error?.message || 'db');
      return respondText(ctx, { text: '❌ Gagal memproses pembayaran. Coba lagi nanti.' });
    }
  }

  try {
    const result = await buildClient().order(d.order);
    clearWizard(session);
    const orderId = extractOrderId(result);
    if (orderId) {
      try {
        recordSmmPanelOrder({
          telegramId: userId,
          panelOrderId: orderId,
          type: d.order.komen !== undefined ? 'comments' : 'default',
          serviceId: d.order.service,
          serviceName: d.serviceName,
          target: d.order.data,
          username: d.order.username || null,
          quantity: d.order.quantity,
          comment: d.order.komen ?? null,
          charge: result && typeof result === 'object' && !Array.isArray(result) ? result.charge : null,
          totalPaid: debited ? d.total : 0,
          paymentStatus: debited ? 'paid' : 'free',
        });
      } catch (err) {
        console.warn('[smm-panel] gagal menyimpan order lokal:', err?.code || err?.name || 'db');
      }
    }

    const lines = [
      '✅ <b>Order Jasa sosmed berhasil dibuat</b>',
      '<blockquote>',
      orderId ? `ID Order: <code>${escapeHtml(truncate(orderId, 60))}</code>` : 'ID Order: tidak dikembalikan panel',
      `Service ID: ${escapeHtml(truncate(String(d.order.service), 40))}`,
      `Target: ${escapeHtml(truncate(String(d.order.data), 200))}`,
      `Jumlah: ${escapeHtml(String(d.order.quantity))}`,
    ];
    if (d.order.username) lines.push(`Username: ${escapeHtml(truncate(String(d.order.username), 60))}`);
    if (debited) {
      const current = getUserByTelegramId(userId);
      lines.push(`Total dibayar: ${rupiah(d.total)}`);
      lines.push(current ? `Sisa saldo: ${rupiah(getBalance(current.id))}` : `Kode transaksi: ${token}`);
    }
    lines.push('</blockquote>');
    if (orderId) {
      lines.push(`Cek progres dengan /status ${escapeHtml(truncate(orderId, 60))} atau tombol di bawah.`);
    } else {
      lines.push('Periksa panel untuk memastikan order tercatat.');
    }
    const rows = [];
    if (orderId) {
      rows.push([
        button('📋 Cek Status', `smm:st:${String(orderId).slice(0, 48)}`),
        button('🛍️ Katalog', 'smm:cat'),
      ]);
    } else {
      rows.push([button('🛍️ Katalog', 'smm:cat')]);
    }
    rows.push([button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]);
    return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard(rows) });
  } catch (error) {
    clearWizard(session);
    let refundNote = '';
    if (debited) {
      try {
        creditBalance(d.userId, d.total, 'refund_balance', {
          orderId: token,
          note: `Refund order Jasa sosmed ${String(d.serviceName).slice(0, 70)}`,
        });
        refundNote = `\nSaldo ${rupiah(d.total)} sudah dikembalikan.`;
      } catch (err) {
        console.error('[smm-panel] gagal refund saldo:', err?.code || err?.message || 'db');
        refundNote = '\nRefund saldo gagal diproses. Hubungi admin.';
      }
    }
    if (error instanceof SmmPanelError) {
      console.warn(`[smm-panel] gagal (${error.code || 'error'})`);
      return respondText(ctx, {
        text: `❌ ${escapeHtml(truncate(String(error.message || 'Permintaan gagal.'), 300))}${refundNote}`,
      });
    }
    console.error('[smm-panel] error:', error?.code || error?.name || 'unknown');
    return respondText(ctx, { text: `❌ ${GENERIC_ERROR_TEXT}${refundNote}` });
  }
}

async function handleSmmQris(ctx, session) {
  const wizard = session?.smm;
  const d = wizard?.data;
  if (!wizard || wizard.step !== 'confirm' || !d?.order) {
    return respondText(ctx, {
      text: '⌛ Sesi order sudah berakhir. Mulai order lagi dari katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  const userId = actorId(ctx);
  if (String(wizard.userId) !== String(userId)) {
    return respondText(ctx, { text: '❌ Sesi order ini bukan milik Anda.' });
  }
  if (d.paying) return;
  if (!paymentEnabled()) {
    return respondText(ctx, { text: 'Pembayaran saldo nonaktif. Order tidak memotong saldo.' });
  }
  if (!isSmmAutoPayAvailable()) {
    const tgUser = getUserByTelegramId(userId);
    const balance = tgUser ? getBalance(tgUser.id) : 0;
    return respondText(ctx, {
      text: '⚠️ Pembayaran otomatis (QRIS) sedang nonaktif. Admin dapat mengaktifkannya lewat PAYMENT_AUTO_ENABLED dan kunci SekaliPay.',
      keyboard: smmConfirmKeyboard({ pay: true, enough: balance >= Number(d.total), autoPay: false }),
    });
  }
  if (!checkRate(`smm-order:${userId}`, { max: 3, windowMs: 60_000 })) {
    return respondText(ctx, {
      text: '⏳ Terlalu banyak percobaan order. Tunggu 1 menit lalu coba lagi lewat /smmorder.',
    });
  }

  d.paying = true;
  let result;
  try {
    result = await createSmmAutoInvoice({
      user: { id: d.userId },
      telegramId: userId,
      order: d.order,
      serviceName: d.serviceName,
      quantity: d.quantity,
      amount: d.total,
      type: d.order.komen !== undefined ? 'comments' : 'default',
    });
  } catch (error) {
    console.error('[smm-panel] gagal buat tagihan otomatis:', error?.code || error?.name || 'unknown');
    result = { ok: false, reason: 'Gagal membuat tagihan pembayaran. Coba lagi nanti.' };
  }
  if (!result?.ok) {
    d.paying = false;
    const tgUser = getUserByTelegramId(userId);
    const balance = tgUser ? getBalance(tgUser.id) : 0;
    return respondText(ctx, {
      text: `❌ ${escapeHtml(result?.reason || 'Gagal membuat tagihan pembayaran.')}`,
      keyboard: smmConfirmKeyboard({ pay: true, enough: balance >= Number(d.total), autoPay: isSmmAutoPayAvailable() }),
    });
  }

  clearWizard(session);
  const payment = result.payment;
  const ref = payment?.ref || '';
  const payLinks = Array.isArray(result.paymentLinks) && result.paymentLinks.length
    ? result.paymentLinks
    : result.paymentLink ? [{ key: 'payment_link', label: 'Link Pembayaran', url: result.paymentLink }] : [];
  const linkLines = payLinks.map((l) => `🔗 <b>${escapeHtml(l.label)}</b>: <a href="${escapeHtml(l.url)}">${escapeHtml(l.url)}</a>`);
  const lines = [
    `🧾 <b>${result.reused ? 'Tagihan Berjalan' : 'Tagihan'} Pembayaran Otomatis — Jasa sosmed</b>`,
    `<blockquote>Layanan: ${textValue(d.serviceName)} (ID ${textValue(d.order.service)})\nTarget: ${textValue(d.order.data)}\nJumlah: ${escapeHtml(String(d.quantity))}\nMetode: ${escapeHtml(result.channelName || 'SekaliPay')}\nTotal bayar: <b>${rupiah(result.totalBill)}</b>${result.virtualAccount ? `\nNomor Virtual Account: <code>${escapeHtml(result.virtualAccount)}</code>` : ''}\nStatus: ⏳ Menunggu pembayaran\nKedaluwarsa: ${escapeHtml(formatDate(result.expiresAt))}</blockquote>`,
    result.reused ? 'Tagihan ini masih berjalan. Bayar tagihan ini; bot tidak membuat tagihan baru.' : '',
    result.qrLink || result.qrString
      ? 'Buka gambar QRIS di atas (ketuk file gambar), lalu scan. Atau bayar lewat link pembayaran di bawah. Nominal QR harus sama dengan Total bayar di atas. Order diproses otomatis setelah pembayaran terverifikasi.'
      : result.virtualAccount
        ? 'Bayar ke nomor Virtual Account di atas. Order diproses otomatis setelah pembayaran terverifikasi.'
        : linkLines.length
          ? 'Buka tautan pembayaran di bawah, lalu selesaikan pembayaran. Order diproses otomatis setelah pembayaran terverifikasi.'
          : 'Tagihan masih disiapkan oleh SekaliPay. Tekan Cek Status Bayar beberapa saat lagi.',
    ...(linkLines.length ? ['', '<b>Link Pembayaran:</b>', ...linkLines] : []),
  ].filter(Boolean).join('\n');
  const kbRows = [];
  for (const l of payLinks) kbRows.push([{ text: `🔗 ${l.label}`, url: l.url }]);
  if (ref) kbRows.push([button('🔄 Cek Status Bayar', `smm:qchk:${String(ref).slice(0, 48)}`)]);
  kbRows.push([button('🏠 Menu Utama', 'm:main')]);
  const kb = { reply_markup: { inline_keyboard: kbRows } };
  if (result.qrLink || result.qrString) {
    try {
      const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id;
      return await sendQrImage(chatId, result.qrLink || null, result.data, {
        caption: lines,
        parse_mode: 'HTML',
        reply_markup: kb.reply_markup,
      });
    } catch {
      /* kirim teks dengan link */
    }
  }
  return respondText(ctx, { text: lines, keyboard: kb });
}

async function handleSmmQcheck(ctx, ref) {
  if (!ref) return respondText(ctx, { text: '❌ Tagihan tidak ditemukan.' });
  let result;
  try {
    result = await checkSmmAutoPayment(ref, 'Cek status QRIS');
  } catch (error) {
    console.error('[smm-panel] gagal cek pembayaran otomatis:', error?.code || error?.name || 'unknown');
    return respondText(ctx, { text: '❌ Status pembayaran belum bisa dicek. Coba lagi nanti.' });
  }
  if (result?.ok) {
    return respondText(ctx, {
      text: result.already
        ? '✅ Pembayaran sudah diterima. Order Jasa sosmed sedang atau sudah diproses.'
        : '✅ Pembayaran diterima. Order Jasa sosmed sedang diproses; hasilnya dikirim otomatis.',
      keyboard: keyboard([[button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  return respondText(ctx, {
    text: `⏳ ${escapeHtml(result?.reason || 'Pembayaran belum diterima.')}`,
    keyboard: keyboard([
      [button('🔄 Cek Status Bayar', `smm:qchk:${String(ref).slice(0, 48)}`)],
      [button('🏠 Menu Utama', 'm:main')],
    ]),
  });
}

function clampDeposit(value, min, max) {
  const lo = Math.max(1, Math.trunc(Number(min) || 1));
  const hi = Number(max) > 0 ? Math.max(lo, Math.trunc(Number(max))) : Number.MAX_SAFE_INTEGER;
  const raw = Math.trunc(Number(value) || 0);
  return Math.min(Math.max(raw, lo), hi);
}

function depositMethodKeyboard({ auto }) {
  const rows = [];
  if (auto) rows.push([button('⚡ Deposit Otomatis (QRIS)', 'smm:depa')]);
  rows.push([button('➕ Deposit Manual (Transfer)', 'smm:depm')]);
  rows.push([button('❌ Batalkan Order', 'smm:depx')]);
  rows.push([button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

async function handleSmmTopup(ctx) {
  if (!isAutoTopupEnabled()) {
    return respondText(ctx, {
      text: '⚠️ Isi saldo otomatis sedang nonaktif. Admin dapat mengaktifkannya lewat PAYMENT_AUTO_ENABLED dan kunci SekaliPay.',
      keyboard: backKeyboard(),
    });
  }
  let channels = [];
  try {
    channels = await listPaymentChannels({ force: true });
  } catch {
    return respondText(ctx, {
      text: '❌ Daftar channel pembayaran SekaliPay belum bisa diambil. Coba lagi nanti.',
      keyboard: backKeyboard(),
    });
  }
  if (!channels.length) {
    return respondText(ctx, {
      text: 'Belum ada channel pembayaran yang tersedia di SekaliPay.',
      keyboard: backKeyboard(),
    });
  }
  const rows = channels.map((c) => {
    const on = channelIsOn(c);
    const flat = Number(c.fee_flat) || 0;
    const pct = Number(c.fee_percentage) || 0;
    const fee = flat || pct ? ` · biaya ${flat ? rupiah(flat) : ''}${flat && pct ? ' + ' : ''}${pct ? `${pct}%` : ''}` : ' · tanpa biaya';
    return [button(`${on ? '✅' : '⏸'} ${c.name || c.service}${fee}`, `smm:tch:${c.service}`)];
  });
  rows.push([button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, {
    text: [
      '⚡ <b>Isi Saldo Otomatis Jasa sosmed</b>',
      '<blockquote>Pilih channel pembayaran dari SekaliPay. Channel bertanda ⏸ sedang sementara tidak tersedia. Saldo masuk otomatis setelah pembayaran terverifikasi, lalu bisa dipakai untuk order Jasa sosmed.</blockquote>',
      'Biaya yang tampil hanya perkiraan. Total bayar final mengikuti tagihan dari SekaliPay.',
    ].join('\n'),
    keyboard: keyboard(rows),
  });
}

async function handleSmmTopupChannel(ctx, session, service) {
  if (!service) return handleSmmTopup(ctx);
  let channels = [];
  try {
    channels = await listPaymentChannels();
  } catch {
    return respondText(ctx, {
      text: '❌ Daftar channel pembayaran SekaliPay belum bisa diambil. Coba lagi nanti.',
      keyboard: backKeyboard(),
    });
  }
  const channel = channels.find((c) => String(c.service) === String(service));
  if (!channel) {
    return respondText(ctx, {
      text: '❌ Channel pembayaran tidak ditemukan. Pilih channel lain.',
      keyboard: keyboard([[button('◀️ Isi Saldo Otomatis', 'smm:topup'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  if (!channelIsOn(channel)) {
    return respondText(ctx, {
      text: `⏸ ${escapeHtml(channel.name || channel.service)} sedang sementara tidak tersedia. Pilih channel lain.`,
      keyboard: keyboard([[button('📱 Pilih Channel Lagi', 'smm:topup'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  session.topupChannel = String(service);
  session.awaiting = 'topup_auto_amount';
  const min = Number(channel.minimum) || 0;
  const max = Number(channel.maximum) || 0;
  const lines = [
    `⚡ <b>Isi Saldo Otomatis Jasa sosmed · ${escapeHtml(channel.name || channel.service)}</b>`,
    `<blockquote>Channel: ${escapeHtml(channel.name || channel.service)} (${escapeHtml(channel.type || '-')})\nMinimal: ${rupiah(min)}\nMaksimal: ${rupiah(max)}</blockquote>`,
    'Ketik nominal yang ingin diisi (angka bulat rupiah). Saldo masuk otomatis setelah pembayaran terverifikasi, lalu bisa dipakai untuk order Jasa sosmed.',
  ];
  return respondText(ctx, {
    text: lines.join('\n'),
    keyboard: keyboard([[button('❌ Batal', 'smm:menu')]]),
  });
}

async function handleSmmDeposit(ctx, session) {
  const wizard = session?.smm;
  const d = wizard?.data;
  if (!wizard || wizard.step !== 'confirm' || !d?.order) {
    return respondText(ctx, {
      text: '⌛ Sesi order sudah berakhir. Mulai order lagi dari katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  const userId = actorId(ctx);
  if (String(wizard.userId) !== String(userId)) {
    return respondText(ctx, { text: '❌ Sesi order ini bukan milik Anda.' });
  }
  if (!paymentEnabled()) {
    return respondText(ctx, { text: 'Pembayaran saldo nonaktif. Order tidak memotong saldo.' });
  }
  const user = getUserByTelegramId(userId);
  if (!user) {
    return respondText(ctx, { text: '❌ Data akun belum siap. Kirim /start lalu coba lagi.' });
  }
  const total = Number(d.total) || 0;
  const balance = getBalance(user.id);
  if (balance >= total) {
    return respondText(ctx, {
      text: `✅ Saldo Anda cukup (${rupiah(balance)}). Tekan ✅ Bayar & Order untuk memproses.`,
      keyboard: smmConfirmKeyboard({ pay: true, enough: true, autoPay: isSmmAutoPayAvailable() }),
    });
  }

  const created = createSmmPendingDepositOrder({
    telegramId: userId,
    userId: user.id,
    order: d.order,
    serviceName: d.serviceName,
    quantity: d.quantity,
    amount: total,
    type: d.order.komen !== undefined ? 'comments' : 'default',
  });
  if (!created.ok) {
    const active = activeSmmPendingDeposit(userId);
    const rows = [];
    if (active) rows.push([button('❌ Batalkan Order Menunggu', 'smm:depx')]);
    rows.push([button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]);
    return respondText(ctx, { text: `❌ ${escapeHtml(created.reason)}`, keyboard: keyboard(rows) });
  }
  clearWizard(session);
  const pending = created.pending;
  const shortfall = total - balance;
  const suggest = clampDeposit(shortfall, config.topupMin, config.topupMax);
  const canAuto = isAutoTopupEnabled();
  const lines = [
    '💰 <b>Deposit Saldo untuk Order Jasa sosmed</b>',
    '<blockquote>',
    `Order menunggu: #${pending.id}`,
    `Layanan: ${textValue(d.serviceName)} (ID ${textValue(d.order.service)})`,
    `Target: ${textValue(d.order.data)}`,
    `Jumlah: ${escapeHtml(String(d.quantity))}`,
    `Total order: ${rupiah(total)}`,
    `Saldo Anda: ${rupiah(balance)}`,
    `Kurang: ${rupiah(shortfall)}`,
    `Saran deposit: ${rupiah(suggest)}`,
    '</blockquote>',
    'Pilih metode deposit. Setelah saldo masuk, order Jasa sosmed diproses otomatis dari saldo Anda.',
  ];
  if (!canAuto) lines.push('Deposit otomatis (QRIS) sedang nonaktif. Gunakan Deposit Manual.');
  return respondText(ctx, { text: lines.join('\n'), keyboard: depositMethodKeyboard({ auto: canAuto }) });
}

async function handleSmmDepositAuto(ctx) {
  const userId = actorId(ctx);
  const pending = activeSmmPendingDeposit(userId);
  if (!pending || pending.status !== 'pending') {
    return respondText(ctx, {
      text: '⌛ Tidak ada order Jasa sosmed yang menunggu deposit. Mulai order lagi dari katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  if (!isAutoTopupEnabled()) {
    return respondText(ctx, {
      text: '⚠️ Deposit otomatis (QRIS) sedang nonaktif. Gunakan Deposit Manual.',
      keyboard: depositMethodKeyboard({ auto: false }),
    });
  }
  const user = getUserByTelegramId(userId);
  if (!user) {
    return respondText(ctx, { text: '❌ Data akun belum siap. Kirim /start lalu coba lagi.' });
  }
  const balance = getBalance(user.id);
  const shortfall = Number(pending.amount) - balance;
  if (shortfall <= 0) {
    const result = await processSmmPendingDeposit(pending.id, 'Deposit saldo');
    return respondText(ctx, {
      text: result?.ok
        ? '✅ Saldo Anda cukup. Order Jasa sosmed sedang atau sudah diproses otomatis.'
        : `⏳ ${escapeHtml(result?.reason || 'Order belum bisa diproses.')}`,
      keyboard: keyboard([[button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }

  let channels = [];
  try {
    channels = await listPaymentChannels({ force: true });
  } catch {
    return respondText(ctx, {
      text: '❌ Daftar channel pembayaran SekaliPay belum bisa diambil. Coba lagi nanti.',
      keyboard: depositMethodKeyboard({ auto: true }),
    });
  }
  const active = channels.filter(channelIsOn);
  const channel =
    active.find((c) => /qris/i.test(String(c.type || ''))) ||
    active.find((c) => /qris|qr/i.test(`${c.name || ''} ${c.service || ''}`)) ||
    null;
  if (!channel?.service) {
    return respondText(ctx, {
      text: '❌ Channel QRIS otomatis belum tersedia di SekaliPay. Gunakan Deposit Manual.',
      keyboard: depositMethodKeyboard({ auto: false }),
    });
  }
  const chMin = Number(channel.minimum) || 0;
  const chMax = Number(channel.maximum) || 0;
  const tpMin = Number(config.topupMin) || 1;
  const tpMax = Number(config.topupMax) || 0;
  const min = Math.max(tpMin, chMin);
  const max = chMax > 0 && tpMax > 0 ? Math.min(chMax, tpMax) : chMax || tpMax || 0;
  const amount = clampDeposit(shortfall, min, max);
  let result;
  try {
    result = await createTopupInvoice(user, amount, channel.service);
  } catch (error) {
    console.error('[smm-deposit] gagal buat tagihan otomatis:', error?.code || error?.name || 'unknown');
    result = { ok: false, reason: 'Gagal membuat tagihan pembayaran. Coba lagi nanti.' };
  }
  if (!result?.ok) {
    return respondText(ctx, {
      text: `❌ ${escapeHtml(result?.reason || 'Gagal membuat tagihan pembayaran.')}`,
      keyboard: depositMethodKeyboard({ auto: true }),
    });
  }
  const topup = result.topup;
  const totalBill = Number(topup.unique_amount) || Number(topup.amount) || 0;
  const creditAmount = Number(result.price) || Number(topup.price) || Number(topup.amount) || 0;
  const adminFee = Math.max(0, totalBill - creditAmount);
  const feeInfo = adminFee > 0 ? `Biaya admin: ${rupiah(adminFee)}` : 'Biaya admin: Rp0';
  const payLinks = Array.isArray(result.paymentLinks) && result.paymentLinks.length
    ? result.paymentLinks
    : result.checkoutUrl || result.paymentLink
      ? [{ key: 'payment_link', label: 'Link Pembayaran', url: result.checkoutUrl || result.paymentLink }]
      : [];
  const linkLines = payLinks.map((l) => `🔗 <b>${escapeHtml(l.label)}</b>: <a href="${escapeHtml(l.url)}">${escapeHtml(l.url)}</a>`);
  const lines = [
    `⚡ <b>Deposit Otomatis (QRIS) — Order Jasa sosmed #${pending.id}</b>`,
    `<blockquote>Saldo yang masuk: <b>${rupiah(creditAmount)}</b>\nTotal bayar: <b>${rupiah(totalBill)}</b>\nMetode: ${escapeHtml(result.channelName || topup.channel || 'SekaliPay')}\n${feeInfo}${result.virtualAccount ? `\nNomor Virtual Account: <code>${escapeHtml(result.virtualAccount)}</code>` : ''}\nBatas waktu: ${formatDate(topup.expires_at)}</blockquote>`,
    result.reused ? 'Anda masih punya tagihan berjalan. Selesaikan tagihan ini dulu; bot tidak membuat invoice baru.' : '',
    result.qrLink || result.qrString
      ? 'Buka gambar QRIS di atas (ketuk file gambar), lalu scan. Atau bayar lewat link pembayaran di bawah. Nominal QR harus sama dengan Total bayar di atas.'
      : result.virtualAccount
        ? 'Bayar ke nomor Virtual Account di atas.'
        : linkLines.length
          ? 'Buka tautan pembayaran di bawah, lalu selesaikan pembayaran.'
          : 'Tagihan masih disiapkan oleh SekaliPay. Tekan Cek Status Bayar beberapa saat lagi.',
    'Saldo masuk otomatis setelah pembayaran terverifikasi, lalu order Jasa sosmed diproses otomatis dari saldo Anda.',
    ...(linkLines.length ? ['', '<b>Link Pembayaran:</b>', ...linkLines] : []),
  ].filter(Boolean).join('\n');
  const kbRows = [];
  for (const l of payLinks) kbRows.push([{ text: `🔗 ${l.label}`, url: l.url }]);
  kbRows.push([button('🔄 Cek Status Bayar', `bal:check:${topup.id}`)]);
  kbRows.push([button('❌ Batalkan Order Jasa sosmed', 'smm:depx')]);
  kbRows.push([button('🏠 Menu Utama', 'm:main')]);
  const kb = { reply_markup: { inline_keyboard: kbRows } };
  if (result.qrLink || result.qrString) {
    try {
      const chatId = ctx.chat?.id ?? ctx.callbackQuery?.message?.chat?.id;
      return await sendQrImage(chatId, result.qrLink || null, result.data, {
        caption: lines,
        parse_mode: 'HTML',
        reply_markup: kb.reply_markup,
      });
    } catch {
      /* kirim teks dengan link */
    }
  }
  return respondText(ctx, { text: lines, keyboard: kb });
}

async function handleSmmDepositManual(ctx) {
  const userId = actorId(ctx);
  const pending = activeSmmPendingDeposit(userId);
  if (!pending || pending.status !== 'pending') {
    return respondText(ctx, {
      text: '⌛ Tidak ada order Jasa sosmed yang menunggu deposit. Mulai order lagi dari katalog.',
      keyboard: NOT_FOUND_KEYBOARD,
    });
  }
  const user = getUserByTelegramId(userId);
  if (!user) {
    return respondText(ctx, { text: '❌ Data akun belum siap. Kirim /start lalu coba lagi.' });
  }
  const balance = getBalance(user.id);
  const shortfall = Number(pending.amount) - balance;
  if (shortfall <= 0) {
    const result = await processSmmPendingDeposit(pending.id, 'Deposit saldo');
    return respondText(ctx, {
      text: result?.ok
        ? '✅ Saldo Anda cukup. Order Jasa sosmed sedang atau sudah diproses otomatis.'
        : `⏳ ${escapeHtml(result?.reason || 'Order belum bisa diproses.')}`,
      keyboard: keyboard([[button('◀️ Jasa sosmed', 'smm:menu'), button('🏠 Menu Utama', 'm:main')]]),
    });
  }
  const amount = clampDeposit(shortfall, config.topupMin, config.topupMax);
  const created = createManualTopup(user, amount);
  if (!created.ok) {
    return respondText(ctx, {
      text: `❌ ${escapeHtml(created.reason)}`,
      keyboard: depositMethodKeyboard({ auto: isAutoTopupEnabled() }),
    });
  }
  const topup = created.topup;
  const text = [
    manualTopupText(topup),
    '',
    `🧾 Order Jasa sosmed #${pending.id} menunggu deposit. Setelah admin mengonfirmasi saldo masuk, order diproses otomatis dari saldo Anda.`,
  ].join('\n');
  return respondText(ctx, {
    text,
    keyboard: keyboard([
      [button('✅ Saya Sudah Transfer', `bal:sent:${topup.id}`), button('📎 Bukti', `bal:proof:${topup.id}`)],
      [button('❌ Batal Isi Saldo', `bal:cancel:${topup.id}`), button('❌ Batalkan Order', 'smm:depx')],
      [button('🏠 Menu Utama', 'm:main')],
    ]),
  });
}

async function handleSmmDepositCancel(ctx, session) {
  const userId = actorId(ctx);
  const removed = cancelSmmPendingDeposit(userId);
  clearWizard(session);
  return respondText(ctx, {
    text: removed
      ? '❌ Order Jasa sosmed yang menunggu deposit dibatalkan.'
      : 'Tidak ada order Jasa sosmed yang menunggu deposit.',
    keyboard: backKeyboard(),
  });
}

function startWizard(ctx, session, type) {
  session.awaiting = 'smm';
  session.smm = { type, step: 'service', data: {} };
  const total = type === 'comments' ? 4 : 3;
  const label = type === 'comments' ? 'Custom Comments' : 'Default';
  return respondText(ctx, {
    text: [
      `🧩 <b>Order Jasa sosmed — ${label}</b>`,
      `<blockquote>Langkah 1/${total}: kirim ID layanan (service_id), atau pilih lewat 🛍️ Katalog di /panel.\nKetik /batal untuk membatalkan.</blockquote>`,
    ].join('\n'),
    keyboard: keyboard([[button('🛍️ Katalog', 'smm:cat'), button('🏠 Menu Utama', 'm:main')]]),
  });
}

async function performStatus(ctx, orderId) {
  const data = await buildClient().status(orderId);
  const item = Array.isArray(data) ? data[0] : data;
  if (item && typeof item === 'object' && item.status !== undefined) {
    try {
      updateSmmPanelOrderStatus(orderId, String(item.status));
    } catch (err) {
      console.warn('[smm-panel] gagal memperbarui status lokal:', err?.code || err?.name || 'db');
    }
  }
  return respondText(ctx, {
    text: formatOrderStatus(data, orderId),
    keyboard: backKeyboard([[button('🔁 Refill', 'smm:refill'), button('❌ Cancel', 'smm:cancel')]]),
  });
}

async function performRefill(ctx, orderId) {
  const data = await buildClient().refill(orderId);
  return respondText(ctx, {
    text: formatSingleDetail(data, {
      title: 'Permintaan Refill Terkirim',
      idLabel: 'ID Order',
      fallbackId: orderId,
      idKey: 'order',
    }),
    keyboard: backKeyboard(),
  });
}

async function performCancel(ctx, orderId) {
  const data = await buildClient().cancel(orderId);
  return respondText(ctx, {
    text: formatSingleDetail(data, {
      title: 'Permintaan Cancel Terkirim',
      idLabel: 'ID Order',
      fallbackId: orderId,
      idKey: 'order',
    }),
    keyboard: backKeyboard(),
  });
}

async function performRefillStatus(ctx, refillId) {
  const data = await buildClient().refillStatus(refillId);
  return respondText(ctx, {
    text: formatSingleDetail(data, {
      icon: '📋',
      title: 'Status Refill',
      idLabel: 'ID Refill',
      fallbackId: refillId,
      idKey: 'refill',
    }),
    keyboard: backKeyboard(),
  });
}

async function handleOrderCommand(ctx, session, userId, body, type) {
  if (type === 'comments') {
    const match = body.match(/^(\S+)\s+(\S+)\s+(\S+)(?:\s+([\s\S]+))?$/);
    const komen = match ? String(match[4] ?? '').trim() : '';
    if (!match || !komen) return startWizard(ctx, session, 'comments');
    const username = match[3] === '-' ? '' : match[3];
    return prepareOrder(ctx, session, userId, {
      service: match[1],
      data: match[2],
      username,
      komen,
    });
  }

  const tokens = body.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return startWizard(ctx, session, 'default');
  const quantity = Number(tokens[2]);
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return respondText(ctx, { text: '❌ Quantity harus berupa angka positif.' });
  }
  return prepareOrder(ctx, session, userId, {
    service: tokens[0],
    data: tokens[1],
    quantity,
  });
}

export async function handleSmmCommand(ctx, session, action) {
  const userId = actorId(ctx);

  if (action === 'cancelwizard') {
    if (config.smmPanelAdminOnly && !isAdmin(userId)) {
      return respondText(ctx, { text: ADMIN_ONLY_TEXT });
    }
    clearWizard(session);
    return respondText(ctx, { text: '❌ Order dibatalkan. Tidak ada wizard aktif atau wizard sudah dibatalkan.' });
  }

  const problem = accessProblem(userId);
  if (problem) return respondText(ctx, { text: problem });
  clearWizard(session);

  if (action === 'menu') {
    return respondText(ctx, { text: smmMenuText(), keyboard: smmMenuKeyboard() });
  }

  if (!checkRate(`smm:${userId}`, { max: 8, windowMs: 10_000 })) {
    return respondText(ctx, { text: '⏳ Terlalu cepat. Tunggu beberapa detik lalu coba lagi.' });
  }

  const body = commandBody(ctx.message?.text);

  try {
    switch (action) {
      case 'profile': {
        const data = await buildClient().profile();
        return respondText(ctx, { text: formatProfile(data), keyboard: backKeyboard() });
      }
      case 'services': {
        const data = await buildClient().services();
        return respondText(ctx, { text: formatServices(data, body), keyboard: backKeyboard() });
      }
      case 'order':
        return handleOrderCommand(ctx, session, userId, body, 'default');
      case 'ordercomments':
        return handleOrderCommand(ctx, session, userId, body, 'comments');
      case 'status': {
        const orderId = firstArg(body);
        if (!orderId) {
          return respondText(ctx, {
            text: 'Gunakan: /status &lt;order_id&gt;',
            keyboard: backKeyboard(),
          });
        }
        return performStatus(ctx, orderId);
      }
      case 'refill': {
        const orderId = firstArg(body);
        if (!orderId) {
          return respondText(ctx, {
            text: 'Gunakan: /refill &lt;order_id&gt;',
            keyboard: backKeyboard(),
          });
        }
        return performRefill(ctx, orderId);
      }
      case 'refillmass': {
        if (!body) {
          return respondText(ctx, {
            text: 'Gunakan: /refillmassal &lt;id1,id2,...&gt;',
            keyboard: backKeyboard(),
          });
        }
        const ids = normalizeIds(body);
        const data = await buildClient().refillMass(ids);
        return respondText(ctx, {
          text: formatMassResult(data, 'order', 'Refill Massal'),
          keyboard: backKeyboard(),
        });
      }
      case 'cancel': {
        const orderId = firstArg(body);
        if (!orderId) {
          return respondText(ctx, {
            text: 'Gunakan: /smmcancel &lt;order_id&gt;',
            keyboard: backKeyboard(),
          });
        }
        return performCancel(ctx, orderId);
      }
      case 'cancelmass': {
        if (!body) {
          return respondText(ctx, {
            text: 'Gunakan: /cancelmassal &lt;id1,id2,...&gt;',
            keyboard: backKeyboard(),
          });
        }
        const ids = normalizeIds(body);
        const data = await buildClient().cancelMass(ids);
        return respondText(ctx, {
          text: formatMassResult(data, 'order', 'Cancel Massal'),
          keyboard: backKeyboard(),
        });
      }
      case 'refillstatus': {
        const refillId = firstArg(body);
        if (!refillId) {
          return respondText(ctx, {
            text: 'Gunakan: /refillstatus &lt;refill_id&gt;',
            keyboard: backKeyboard(),
          });
        }
        return performRefillStatus(ctx, refillId);
      }
      case 'refillstatusmass': {
        if (!body) {
          return respondText(ctx, {
            text: 'Gunakan: /refillstatusmassal &lt;id1,id2,...&gt;',
            keyboard: backKeyboard(),
          });
        }
        const ids = normalizeIds(body);
        const data = await buildClient().refillStatusMass(ids);
        return respondText(ctx, {
          text: formatMassResult(data, 'refill', 'Status Refill Massal'),
          keyboard: backKeyboard(),
        });
      }
      default:
        return respondText(ctx, { text: 'Perintah panel tidak dikenal.' });
    }
  } catch (error) {
    return replyError(ctx, error);
  }
}

export async function handleSmmCallback(ctx, session, parts = []) {
  await answerCb(ctx);
  const action = parts[1] || 'menu';
  if (action === 'menu') return handleSmmCommand(ctx, session, 'menu');
  const userId = actorId(ctx);
  if (await needAccess(ctx, userId)) return;
  const arg = parts.slice(2).join(':');

  try {
    switch (action) {
      case 'cat':
        return await showServicesCatalog(ctx, Number(parts[2]) || 1);
      case 'catc':
        return await showServicesCatalog(ctx);
      case 'plat':
        return await showServicePlatform(ctx, Number(parts[2]), Number(parts[3]) || 1);
      case 'kind':
        return await showServiceKind(ctx, Number(parts[2]), Number(parts[3]), Number(parts[4]) || 1);
      case 'svc':
        return await showServiceDetail(ctx, arg);
      case 'order':
        return await startOrderFromCatalog(ctx, session, arg);
      case 'pay':
        return await handleSmmPay(ctx, session);
      case 'qris':
        return await handleSmmQris(ctx, session);
      case 'qchk':
        return await handleSmmQcheck(ctx, arg);
      case 'topup': {
        if (!checkRate(`smm:${userId}`, { max: 8, windowMs: 10_000 })) return rateLimited(ctx);
        return await handleSmmTopup(ctx);
      }
      case 'tch':
        return await handleSmmTopupChannel(ctx, session, arg);
      case 'dep':
        return await handleSmmDeposit(ctx, session);
      case 'depa':
        return await handleSmmDepositAuto(ctx);
      case 'depm':
        return await handleSmmDepositManual(ctx);
      case 'depx':
        return await handleSmmDepositCancel(ctx, session);
      case 'pc':
        clearWizard(session);
        return respondText(ctx, { text: '❌ Order dibatalkan.', keyboard: backKeyboard() });
      case 'comments':
        return await startWizard(ctx, session, 'comments');
      case 'profile': {
        if (!checkRate(`smm:${userId}`, { max: 8, windowMs: 10_000 })) return rateLimited(ctx);
        const data = await buildClient().profile();
        return respondText(ctx, { text: formatProfile(data), keyboard: backKeyboard() });
      }
      case 'status':
        return startPrompt(ctx, session, 'status', '📋 Kirim ID order yang ingin dicek.');
      case 'st': {
        if (!arg) return startPrompt(ctx, session, 'status', '📋 Kirim ID order yang ingin dicek.');
        if (!checkRate(`smm:${userId}`, { max: 8, windowMs: 10_000 })) return rateLimited(ctx);
        return await performStatus(ctx, arg);
      }
      case 'refill':
        return startPrompt(ctx, session, 'refill', '🔁 Kirim ID order yang ingin di-refill.');
      case 'cancel':
        return startPrompt(ctx, session, 'cancel', '❌ Kirim ID order yang ingin di-cancel.');
      case 'refstatus':
        return startPrompt(ctx, session, 'refstatus', '📦 Kirim ID refill yang ingin dicek statusnya.');
      default:
        return respondText(ctx, { text: 'Menu Jasa sosmed tidak dikenal.', keyboard: backKeyboard() });
    }
  } catch (error) {
    return replyError(ctx, error);
  }
}

export async function handleSmmText(ctx, session, user, text) {
  if (session?.awaiting !== 'smm' || !session.smm) return false;
  const problem = accessProblem(actorId(ctx));
  if (problem) {
    clearWizard(session);
    return respondText(ctx, { text: problem });
  }

  const wizard = session.smm;
  const data = wizard.data || (wizard.data = {});
  const say = (textOut) => respondText(ctx, { text: textOut });
  const input = String(text ?? '').trim();

  if (PROMPT_REASKS[wizard.type]) {
    const id = firstArg(input);
    if (!id) return say(`❌ ID tidak boleh kosong. ${PROMPT_REASKS[wizard.type]}`);
    if (!checkRate(`smm:${actorId(ctx)}`, { max: 8, windowMs: 10_000 })) {
      clearWizard(session);
      return rateLimited(ctx);
    }
    clearWizard(session);
    try {
      if (wizard.type === 'status') return await performStatus(ctx, id);
      if (wizard.type === 'refill') return await performRefill(ctx, id);
      if (wizard.type === 'cancel') return await performCancel(ctx, id);
      return await performRefillStatus(ctx, id);
    } catch (error) {
      return replyError(ctx, error);
    }
  }

  const total = wizard.type === 'comments' ? (data.service ? 3 : 4) : data.service ? 2 : 3;

  if (wizard.step === 'confirm') {
    const pay = paymentEnabled() && Number(data.total) > 0;
    const tgUser = getUserByTelegramId(actorId(ctx));
    const balance = pay && tgUser ? getBalance(tgUser.id) : 0;
    const autoPay = pay && isSmmAutoPayAvailable();
    return respondText(ctx, {
      text: '🧾 Tekan tombol di pesan konfirmasi untuk membayar atau membatalkan.',
      keyboard: smmConfirmKeyboard({ pay, enough: pay && balance >= Number(data.total), autoPay }),
    });
  }

  if (wizard.step === 'service') {
    if (!input) return say('Kirim ID layanan (service_id), contoh: 123.');
    const { service } = await findService(input);
    if (!service) return say('❌ Layanan tidak ditemukan. Kirim ID layanan lain.');
    Object.assign(data, serviceSnapshot(service));
    wizard.step = 'target';
    return say(`Langkah 2/${wizard.type === 'comments' ? 3 : 2}: kirim URL atau username target.`);
  }

  if (wizard.step === 'target') {
    if (!input) return say('Kirim URL atau username target.');
    data.data = input;
    if (wizard.type === 'comments') {
      wizard.step = 'username';
      return say(`Langkah ${total - 1}/${total}: kirim username pemilik komentar. Kirim <code>-</code> jika tidak ada.`);
    }
    wizard.step = 'quantity';
    return say(`Langkah ${total}/${total}: kirim jumlah order (angka positif).`);
  }

  if (wizard.step === 'username') {
    if (!input) return say('Kirim username pemilik komentar. Kirim <code>-</code> jika tidak ada.');
    data.username = input === '-' ? '' : input;
    wizard.step = 'comments';
    return say(`Langkah ${total}/${total}: kirim komentar. Boleh lebih dari satu baris.`);
  }

  if (wizard.step === 'comments') {
    if (!input) return say('Komentar tidak boleh kosong. Kirim komentar untuk order ini.');
    data.komen = input;
    return prepareOrder(ctx, session, actorId(ctx), data);
  }

  if (wizard.step === 'quantity') {
    const quantity = Number(input);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return say('❌ Quantity harus berupa angka positif. Kirim jumlah order.');
    }
    data.quantity = quantity;
    return prepareOrder(ctx, session, actorId(ctx), data);
  }

  clearWizard(session);
  return say('Sesi order tidak valid. Silakan mulai lagi dengan /smmorder.');
}
