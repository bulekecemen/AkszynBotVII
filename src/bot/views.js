import { Markup } from 'telegraf';
import { CATEGORIES, CATEGORY_MAP, activeFiltersText } from '../services/catalog.js';
import { config } from '../config.js';
import {
  chunk,
  escapeHtml,
  formatDate,
  formatDateShort,
  formatUptime,
  rupiah,
  statusLabel,
  truncate,
  truncateButton,
} from '../utils/format.js';

// Telegram hanya mendukung tiga warna tombol: merah, biru, dan hijau.
// Warna berganti otomatis per tombol: merah -> biru -> hijau.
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

export function sendOptions(kb) {
  return { parse_mode: 'HTML', ...(kb ? kb : {}) };
}

export function itemName(variant) {
  const variantName = variant.name || '';
  const productName = variant.productName || '';
  if (!productName) return variantName;
  if (!variantName) return productName;
  if (variantName.toLowerCase().includes(productName.toLowerCase())) return variantName;
  return `${productName} · ${variantName}`;
}

export function itemEmoji(variant) {
  if (variant.categoryKey === 'game') return variant.gameType === 'membership' ? '🎫' : '💎';
  const cat = CATEGORY_MAP.get(variant.categoryKey);
  return cat?.emoji || '🛒';
}

export function memberBlock(member) {
  const lines = [
    `👤 Member: <b>${escapeHtml(member.name || '-')}</b>`,
    `🆔 User ID: ${escapeHtml(member.userId ?? '-')}`,
    `🧾 Total Pesanan: ${member.orderCount ?? 0}`,
    `💸 Total Transaksi: ${rupiah(member.totalSpend)}`,
    `📅 Bergabung: ${formatDateShort(member.joinedAt)}`,
  ];
  if (member.botRevenue !== null && member.botRevenue !== undefined) {
    lines.push(`💰 Total Pendapatan Bot: ${rupiah(member.botRevenue)}`);
  }
  lines.push(
    `👥 Total Member: ${member.totalMembers ?? 0}`,
    `⌛ Runtime: ${formatUptime(member.uptime)}`,
  );

  return [
    '📊 <b>Info Member (tap buat detail)</b>',
    '<blockquote expandable>' + lines.join('\n') + '</blockquote>',
  ].join('\n');
}

function memberTableHtml(member) {
  const rows = [
    ['👥 Member', member.name || '-'],
    ['🆔 User ID', member.userId ?? '-'],
    ['🧾 Total Pesanan', member.orderCount ?? 0],
    ['💸 Total Transaksi', rupiah(member.totalSpend)],
    ['📅 Bergabung', formatDateShort(member.joinedAt)],
  ];
  if (member.botRevenue !== null && member.botRevenue !== undefined) {
    rows.push(['💰 Total Pendapatan Bot', rupiah(member.botRevenue)]);
  }
  rows.push(
    ['👥 Total Member', member.totalMembers ?? 0],
    ['⌛ Runtime', formatUptime(member.uptime)],
  );
  const body = rows
    .map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`)
    .join('');
  return (
    '<table bordered striped>' +
    '<tr><th align="center">Info</th><th align="center">Detail</th></tr>' +
    body +
    '</table>'
  );
}

export function mainMenuView(
  counts,
  { balance = null, banner = null, admin = false, member = null, description = '' } = {},
) {
  const store = config.storeName;
  const about =
    String(description || '').trim() ||
    `${store} adalah layanan auto order untuk produk digital, game, voucher, dan layanan SMM.`;

  // Teks biasa: dipakai bila rich message belum didukung.
  const lines = [
    `<b>${escapeHtml(store)}</b>`,
    `👤 AUTO ORDER ${escapeHtml(store)}`,
    escapeHtml('⭐ Trusted & High Quality Product'),
  ];
  if (banner?.text) lines.push('', escapeHtml(banner.text));
  if (member) lines.push('', memberBlock(member));
  lines.push(
    '',
    `<b>📄 Tentang ${escapeHtml(store)}</b>`,
    `<blockquote expandable>${escapeHtml(about)}</blockquote>`,
  );
  if (balance !== null) lines.push('', `💼 Saldo toko: <b>${rupiah(balance)}</b>`);
  if (banner?.announcement) lines.push('', `📢 ${escapeHtml(banner.announcement)}`);
  if (banner?.supportContact) lines.push(`☎️ Bantuan: ${escapeHtml(banner.supportContact)}`);

  // Rich message: tabel info member dan bagian Tentang bisa dibuka-tutup.
  const richLines = [
    `<b>${escapeHtml(store)}</b>`,
    `👤 AUTO ORDER ${escapeHtml(store)}`,
    escapeHtml('⭐ Trusted & High Quality Product'),
  ];
  if (banner?.text) richLines.push('', escapeHtml(banner.text));
  if (member) {
    richLines.push(
      '',
      '<details open><summary>📊 Tap untuk melihat Info Member</summary>',
      `<blockquote>${memberTableHtml(member)}</blockquote>`,
      '</details>',
    );
  }
  richLines.push(
    '',
    `<details open><summary>📄 Tentang ${escapeHtml(store)}</summary>`,
    `<blockquote>${escapeHtml(about)}</blockquote>`,
    '</details>',
  );
  if (balance !== null) richLines.push('', `<blockquote>💼 Saldo toko: <b>${rupiah(balance)}</b></blockquote>`);
  if (banner?.announcement) richLines.push('', `<blockquote>📢 ${escapeHtml(banner.announcement)}</blockquote>`);
  if (banner?.supportContact) richLines.push('', `☎️ Bantuan: ${escapeHtml(banner.supportContact)}`);

  const rows = [];
  const categoryButtons = CATEGORIES.map((category) =>
    Markup.button.callback(
      truncateButton(`${category.title} (${counts[category.key] || 0})`, 30),
      `cat:${category.key}:1`,
    ),
  );
  for (let i = 0; i < categoryButtons.length; i += 2) rows.push(categoryButtons.slice(i, i + 2));
  rows.push([
    Markup.button.callback('💰 Isi Saldo', 'saldo:channels'),
    Markup.button.callback('🧾 Pesanan Saya', 'trx:list:1'),
  ]);
  rows.push([
    Markup.button.callback('🏆 Leaderboard', 'lb:top'),
    Markup.button.callback('🏠 Menu Utama', 'menu:utama'),
  ]);
  // Tombol panel hanya muncul untuk chat admin.
  if (admin) rows.push([Markup.button.callback('⚙️ Panel Admin', 'adm:menu')]);

  return {
    text: lines.join('\n'),
    rich: richLines.join('\n'),
    keyboard: keyboard(rows),
    photo: banner?.photo || null,
  };
}

export function chipsKeyboard(catKey, defs, filters, page) {
  const rows = [];
  for (const def of defs) {
    const active = filters[def.key] || 'all';
    const chips = def.options.map((opt) =>
      Markup.button.callback(
        truncateButton(opt.value === active ? `✅ ${opt.label}` : opt.label, 40),
        `f:${catKey}:${def.key}:${opt.value}:p:${page}`,
      ),
    );
    rows.push(...chunk(chips, 3));
  }
  return rows;
}

export function listView({ catKey, title, total, page, pages, items, defs, filters }) {
  const category = CATEGORY_MAP.get(catKey);
  let hint = category?.hint;
  // Game: daftar game dulu, negara dipilih setelah game dipilih.
  if (catKey === 'game' && (!filters?.game || filters.game === 'all')) hint = 'Pilih game dulu';
  const headerTitle = title || (category ? `${category.title} — ${hint}` : 'Produk');
  const lines = [`<b>${escapeHtml(headerTitle)}</b>`, `${total} varian`];

  const filterText = defs?.length ? activeFiltersText(catKey, filters) : '';
  if (filterText) lines.push(`Filter: ${escapeHtml(filterText)}`);
  lines.push(`Halaman ${page} / ${pages}`);

  const rows = [];
  if (Array.isArray(items)) {
    for (const variant of items) {
      const stockMark = variant.stock !== null && variant.stock <= 0 ? ' ⛔' : '';
      rows.push([itemButton(variant, stockMark)]);
    }
  }

  return { text: lines.join('\n'), rows };
}

export function itemButton(variant, stockSuffix = '') {
  const price = ` — ${rupiah(variant.sellPrice)}${stockSuffix}`;
  const prefix = `${itemEmoji(variant)} `;
  const name = truncateButton(itemName(variant), Math.max(10, 62 - prefix.length - price.length));
  return Markup.button.callback(truncateButton(`${prefix}${name}${price}`, 62), `prod:${variant.id}`);
}

export function listNavKeyboard(catKey, page, pages) {
  const rows = [];
  if (page < pages) rows.push([Markup.button.callback('➡️', `cat:${catKey}:${page + 1}`)]);
  rows.push([
    Markup.button.callback('⬅️ Kembali', 'nav:back'),
    Markup.button.callback('🔎 Cari', `cari:${catKey}`),
  ]);
  rows.push([Markup.button.callback('🏠 Menu Utama', 'menu:utama')]);
  return rows;
}

export function detailView(variant) {
  const hidden = variant.listed === false;
  const available = !hidden && (variant.stock === null || variant.stock > 0);
  let badge = '⚡ Pengiriman Instan';
  if (variant.orderProcess === 'manual') badge = '🛠️ Diproses Admin';
  else if (variant.orderProcess === 'smm') badge = '📈 Proses Bertahap';
  else if (variant.orderProcess === 'vip') badge = '🛠️ Konfirmasi Admin';

  const lines = [
    `🛍️ <b>${escapeHtml(config.storeName)}</b>`,
    '',
    `<b>${escapeHtml(variant.productName || variant.name)}</b>`,
  ];
  if (variant.productName && variant.name) lines.push(escapeHtml(variant.name));
  lines.push('');

  if (variant.comparePrice && variant.comparePrice > variant.sellPrice) {
    lines.push(`Harga: <b>${rupiah(variant.sellPrice)}</b>  <s>${rupiah(variant.comparePrice)}</s>`);
  } else {
    lines.push(`Harga: <b>${rupiah(variant.sellPrice)}</b>`);
  }

  lines.push(
    `Status: ${available ? '● Tersedia' : '⛔ Habis'}`,
    `${badge}`,
  );

  if (variant.stock !== null) lines.push(`Stok: ${variant.stock}`);
  if (variant.sku) lines.push(`SKU: <code>${escapeHtml(variant.sku)}</code>`);
  if (variant.providerMeta.openDenom) {
    lines.push(
      `Nominal: ${rupiah(variant.providerMeta.minQty)} – ${rupiah(variant.providerMeta.maxQty)}${
        variant.providerMeta.qtyLabel ? ` · ${escapeHtml(variant.providerMeta.qtyLabel)}` : ''
      }`,
    );
  }
  if (variant.validation.available) {
    lines.push(`Validasi akun: tersedia${variant.validation.requiresZoneId ? ' (butuh Server ID)' : ''}`);
  }
  if (hidden) {
    lines.push('', '⛔ Layanan ini sedang habis. Katalog menampilkannya lagi otomatis saat statusnya siap.');
  }
  if (variant.description) lines.push('', escapeHtml(variant.description.slice(0, 400)));

  const rows = [];
  if (variant.validation.available) rows.push([Markup.button.callback('🛡️ Cek Akun', `cek:${variant.id}`)]);
  // Tombol tetap aktif; purchase_check saat checkout yang menentukan bisa dibeli atau tidak.
  // Item SMM yang habis tidak diberi tombol beli karena belum siap dipesan.
  if (!hidden) rows.push([Markup.button.callback('✅ Beli Sekarang', `order:${variant.id}`)]);
  rows.push([Markup.button.callback('⬅️ Kembali', 'nav:back'), Markup.button.callback('🏠 Menu Utama', 'menu:utama')]);

  return { text: truncate(lines.join('\n'), 3800), keyboard: keyboard(rows) };
}

export function confirmKeyboard() {
  return keyboard([
    [Markup.button.callback('✅ Bayar Sekarang', 'flow:confirm')],
    [Markup.button.callback('❌ Batal', 'flow:cancel')],
  ]);
}

export function trxListView(transactions, pagination) {
  const lines = ['📋 <b>Pesanan Saya</b>', ''];
  const rows = [];

  if (!transactions.length) {
    lines.push('Belum ada pesanan.');
  }

  for (const trx of transactions) {
    lines.push(
      `<b>${escapeHtml(trx.invoice || '-')}</b>`,
      `Ref: <code>${escapeHtml(trx.ref_id || '-')}</code>`,
      `${statusLabel(trx.status)} · ${rupiah(trx.amount)}`,
      '',
    );
    rows.push([
      Markup.button.callback(
        truncateButton(`🔎 ${trx.invoice || trx.ref_id} — ${rupiah(trx.amount)}`, 60),
        `trx:detail:${trx.ref_id || trx.invoice}`,
      ),
    ]);
  }

  const page = Number(pagination?.current_page) || 1;
  const lastPage = Number(pagination?.last_page) || 1;
  lines.push(`Halaman ${page} / ${lastPage}`);

  const nav = [];
  if (page > 1) nav.push(Markup.button.callback('⬅️', `trx:list:${page - 1}`));
  if (page < lastPage) nav.push(Markup.button.callback('➡️', `trx:list:${page + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([Markup.button.callback('🏠 Menu Utama', 'menu:utama')]);

  return { text: truncate(lines.join('\n'), 3800), keyboard: keyboard(rows) };
}

export function activeChannels(channels) {
  // Metode yang belum aktif (status selain "on") tidak ditampilkan.
  return (Array.isArray(channels) ? channels : []).filter((ch) => ch.status === 'on');
}

export function saldoChannelsView(channels) {
  const active = activeChannels(channels);
  const lines = ['➕ <b>Isi Saldo</b>', '', 'Pilih metode pembayaran:', ''];
  const rows = [];

  if (!active.length) {
    lines.push('Belum ada metode pembayaran yang aktif. Coba lagi nanti.');
  }

  for (const ch of active) {
    lines.push(
      `✅ <b>${escapeHtml(ch.name)}</b> · ${escapeHtml(ch.type || '')}`,
      `Min ${rupiah(ch.minimum)} – maks ${rupiah(ch.maximum)}`,
      `Biaya: ${rupiah(ch.fee_flat)}${Number(ch.fee_percentage) ? ` + ${ch.fee_percentage}%` : ''}`,
      '',
    );
    rows.push([
      Markup.button.callback(truncateButton(`💳 ${ch.name}`, 58), `saldo:ch:${ch.service}`),
    ]);
  }

  rows.push([Markup.button.callback('🏠 Menu Utama', 'menu:utama')]);
  return { text: truncate(lines.join('\n'), 3800), keyboard: keyboard(rows) };
}

export function saldoPendingView(data) {
  const lines = [
    '🧾 <b>Tagihan Isi Saldo</b>',
    '',
    `Invoice: <code>${escapeHtml(data.invoice || '-')}</code>`,
    `Ref: <code>${escapeHtml(data.ref_id || '-')}</code>`,
    `Masuk saldo: ${rupiah(data.price)}`,
    `Biaya: ${rupiah(data.fees)}`,
    `Total bayar: <b>${rupiah(data.amount)}</b>`,
    `Status: ${statusLabel(data.status)}`,
  ];
  if (data.expired_at) lines.push(`Kedaluwarsa: ${formatDate(data.expired_at)}`);
  const payUrl = data.payment_link || data.payment_url;
  if (payUrl) lines.push('', `Bayar: ${escapeHtml(payUrl)}`);
  if (data.qr_link) lines.push(`QR: ${escapeHtml(data.qr_link)}`);
  if (!payUrl && !data.qr_link) {
    lines.push('', 'Link pembayaran belum tersedia. Tagihan tetap pending — cek lagi beberapa saat.');
  }

  return {
    text: truncate(lines.join('\n'), 3800),
    keyboard: keyboard([[Markup.button.callback('🏠 Menu Utama', 'menu:utama')]]),
  };
}

// Keterangan singkat di bawah gambar QRIS (batas caption Telegram 1024).
export function saldoQrCaption(data, minutes = null) {
  const lines = [
    '🧾 <b>Tagihan Isi Saldo</b>',
    '',
    `Invoice: <code>${escapeHtml(data.invoice || '-')}</code>`,
    `Ref: <code>${escapeHtml(data.ref_id || '-')}</code>`,
    `Masuk saldo: ${rupiah(data.price)}`,
    `Biaya: ${rupiah(data.fees)}`,
    `Total bayar: <b>${rupiah(data.amount)}</b>`,
    `Status: ${statusLabel(data.status)}`,
  ];
  if (data.expired_at) lines.push(`Kedaluwarsa: ${formatDate(data.expired_at)}`);
  if (minutes !== null && minutes !== undefined) lines.push(`Sisa waktu: ± ${minutes} menit`);
  lines.push('', 'Scan QRIS di atas untuk membayar. Saldo masuk otomatis setelah pembayaran berhasil.');
  return truncate(lines.join('\n'), 1024);
}
