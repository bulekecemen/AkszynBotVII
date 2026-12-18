import { config } from '../../config.js';
import { api } from '../../api/client.js';
import { getDb } from '../../db/index.js';
import { getServiceRow, listServices, deleteService, updateService, ensureCategory, listCategories, catalogInfo } from '../../db/catalog.js';
import { logAdmin } from '../../db/adminLog.js';
import { getSetting } from '../../db/settings.js';
import { catalogStatus, hiddenSmmItems, markupSettings, recomputeSellAmounts, saveMarkup, syncCatalog } from '../../services/catalog.js';
import { depositSummary, refreshDeposit } from '../../services/deposit.js';
import { catalogAdminKeyboard } from '../../keyboards/admin.js';
import { button, keyboard } from '../../keyboards/mainMenu.js';
import { isAdminCtx, isOwnerCtx } from '../../middlewares/adminGuard.js';
import { answerCb, respondText } from '../../ui/respond.js';
import { escapeHtml, formatDate, rupiah, truncate } from '../../ui/format.js';

function statusText() {
  const status = catalogStatus();
  const markup = markupSettings();
  const deposit = depositSummary();
  const info = catalogInfo();
  return [
    '🛒 <b>Katalog & Harga</b>',
    `<blockquote>Sync terakhir: ${status.syncedAt ? formatDate(status.syncedAt) : '-'}\nLayanan aktif: ${info.active} · nonaktif: ${info.inactive}\nMarkup: ${markup.value}%\nDeposit tersedia: ${deposit.available === null ? 'belum ada snapshot' : rupiah(deposit.available)}${deposit.stale ? ' (stale)' : ''}\nFailover provider: ${config.providerFailoverEnabled ? 'AKTIF (fallbackProviderCode)' : 'nonaktif'}\nError terakhir: ${escapeHtml(status.lastError || '-')}</blockquote>`,
  ].join('\n');
}

export async function viewCatalogAdmin(ctx) {
  return respondText(ctx, { text: statusText(), keyboard: catalogAdminKeyboard({ owner: isOwnerCtx(ctx) }) });
}

async function showItemList(ctx, page = 1) {
  const db = getDb();
  const size = 8;
  const total = db.prepare('SELECT COUNT(*) AS n FROM services').get().n;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, page), pages);
  const rowsDb = db
    .prepare('SELECT id, name, product_name, sell_amount, cost_amount, active, manual FROM services ORDER BY active DESC, id LIMIT ? OFFSET ?')
    .all(size, (current - 1) * size);
  const lines = ['📄 <b>Daftar Item Katalog</b>', `<blockquote>Total ${total} layanan · halaman ${current}/${pages}</blockquote>`];
  const rows = rowsDb.map((row) => [
    button(
      truncate(`${row.active ? '🟢' : '⚪'} ${row.name || row.product_name} — ${rupiah(row.sell_amount)}`, 45),
      `adm:cat:item:${row.id}`,
    ),
  ]);
  const nav = [];
  if (current > 1) nav.push(button('⬅️', `adm:cat:list:${current - 1}`));
  if (current < pages) nav.push(button('➡️', `adm:cat:list:${current + 1}`));
  if (nav.length) rows.push(nav);
  rows.push([button('◀️ Kembali', 'adm:cat'), button('🏠 Menu Utama', 'm:main')]);
  return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard(rows) });
}

async function showItem(ctx, id) {
  const row = getServiceRow(id);
  if (!row) return answerCb(ctx, 'Item tidak ditemukan.', true);
  const markup = markupSettings();
  const lines = [
    `📦 <b>Item #${row.id}</b>`,
    `<blockquote>Nama: ${escapeHtml(row.name)}\nProduk: ${escapeHtml(row.product_name || '-')}\nHarga Jual: ${rupiah(row.sell_amount)}\nModal: ${isOwnerCtx(ctx) ? rupiah(row.cost_amount) : '(khusus owner)'}\nMarkup: ${row.markup_mode === 'percent' ? `${row.markup_value}%` : `${row.markup_value} (lama, atur ulang ke %)`}\nStatus: ${row.active ? 'aktif' : 'nonaktif'} · ${escapeHtml(row.stock_status || '-')}\nManual: ${row.manual ? 'ya' : 'tidak'}\nProvider: ${escapeHtml(row.provider_code || '-')}\nFallback: ${escapeHtml(row.fallback_provider_code || '-')}${row.fallback_cost_amount ? ` · modal ${rupiah(row.fallback_cost_amount)}` : ''}\nFailover: ${config.providerFailoverEnabled ? (row.fallback_provider_code ? 'AKTIF untuk item ini' : 'aktif, belum ada kode fallback') : 'nonaktif di .env'}</blockquote>`,
  ];
  const rows = [
    [button(row.active ? '⚪ Nonaktifkan' : '🟢 Aktifkan', `adm:cat:tgl:${row.id}`)],
  ];
  if (isOwnerCtx(ctx)) rows.push([button('🔁 Atur Fallback', `adm:cat:fb:${row.id}`)]);
  if (row.manual === 1 && isOwnerCtx(ctx)) rows.push([button('🗑️ Hapus Item', `adm:cat:del:${row.id}`)]);
  rows.push([button('◀️ Daftar Item', 'adm:cat:list:1'), button('🏠 Katalog', 'adm:cat')]);
  return respondText(ctx, { text: lines.join('\n'), keyboard: keyboard(rows) });
}

export async function handleCatalogAdmin(ctx, session, rest) {
  const action = rest[0];
  const owner = isOwnerCtx(ctx);
  if (!action) {
    await answerCb(ctx);
    return viewCatalogAdmin(ctx);
  }
  if (action === 'sync') {
    await answerCb(ctx, 'Sync katalog...');
    try {
      const res = await syncCatalog({ delta: false });
      logAdmin(ctx.from.id, 'catalog_sync', 'catalog', null, `${res.inserted} baru, ${res.updated} update`);
      return respondText(ctx, { text: `✅ <b>Sync selesai</b>\n<blockquote>Baru: ${res.inserted}\nUpdate: ${res.updated}\nTotal dari provider: ${res.total}</blockquote>`, keyboard: catalogAdminKeyboard({ owner }) });
    } catch (err) {
      return respondText(ctx, { text: `❌ Sync gagal: ${escapeHtml(err?.code || err?.message || '')}`, keyboard: catalogAdminKeyboard({ owner }) });
    }
  }
  if (action === 'test') {
    await answerCb(ctx, 'Tes API...');
    const started = Date.now();
    try {
      const res = await api.items({ per_page: 1 });
      const ms = Date.now() - started;
      const count = (res?.data || []).reduce((n, c) => n + (c.products || []).reduce((m, p) => m + (p.variants || []).length, 0), 0);
      return respondText(ctx, { text: `🧪 <b>Tes API berhasil</b>\n<blockquote>Respons: ${ms} ms\nContoh varian terbaca: ${count}</blockquote>`, keyboard: catalogAdminKeyboard({ owner }) });
    } catch (err) {
      return respondText(ctx, { text: `❌ <b>Tes API gagal</b>\n${escapeHtml(err?.code || err?.message || '')}`, keyboard: catalogAdminKeyboard({ owner }) });
    }
  }
  if (action === 'out') {
    await answerCb(ctx);
    const db = getDb();
    const out = db
      .prepare("SELECT id, name, product_name, stock_status, stock, active FROM services WHERE active = 0 OR stock_status IN ('sold_out','off','inactive','deposit_low','removed') ORDER BY id LIMIT 20")
      .all();
    const smm = hiddenSmmItems();
    const lines = [
      '⛔ <b>Stok Habis / Nonaktif</b>',
      `<blockquote>${out.length ? out.map((r) => `${r.active ? '🟠' : '⚪'} #${r.id} ${escapeHtml(r.name)} — ${escapeHtml(r.stock_status || '-')}${r.stock !== null ? ` (stok ${r.stock})` : ''}`).join('\n') : 'Tidak ada item bermasalah.'}</blockquote>`,
    ];
    if (smm.length) lines.push(`📈 SMM tersembunyi: ${smm.length} item.`);
    return respondText(ctx, { text: truncate(lines.join('\n'), 3800), keyboard: catalogAdminKeyboard({ owner }) });
  }
  if (action === 'markup') {
    if (!isAdminCtx(ctx)) return answerCb(ctx, 'Hanya admin yang bisa mengubah markup.', true);
    await answerCb(ctx);
    session.admin = { action: 'cat:markup' };
    const current = markupSettings();
    return respondText(ctx, {
      text: `💲 <b>Ubah Markup Harga (persen)</b>\nMarkup sekarang: <b>${current.value}%</b>\nKirim angka persen, contoh: <code>10</code> atau <code>10%</code>.\nHarga jual = modal + persen, dibulatkan ke rupiah terdekat.\n\nContoh: modal Rp7.000, markup 10% → jual Rp7.700.`,
      keyboard: keyboard([[button('❌ Batal', 'adm:cat')]]),
    });
  }
  if (action === 'add') {
    if (!owner) return answerCb(ctx, 'Hanya OWNER yang bisa menambah katalog manual.', true);
    await answerCb(ctx);
    session.admin = { action: 'cat:add', step: 'name' };
    return respondText(ctx, {
      text: '➕ <b>Tambah Layanan Manual</b>\nKirim nama layanan (harga jual langsung, tanpa modal provider).',
      keyboard: keyboard([[button('❌ Batal', 'adm:cat')]]),
    });
  }
  if (action === 'list') {
    await answerCb(ctx);
    return showItemList(ctx, Number(rest[1]) || 1);
  }
  if (action === 'item') {
    await answerCb(ctx);
    return showItem(ctx, Number(rest[1]));
  }
  if (action === 'fb') {
    if (!owner) return answerCb(ctx, 'Hanya OWNER yang bisa mengatur fallback provider.', true);
    const row = getServiceRow(Number(rest[1]));
    if (!row) return answerCb(ctx, 'Item tidak ditemukan.', true);
    await answerCb(ctx);
    session.admin = { action: 'cat:fb', serviceId: row.id };
    return respondText(ctx, {
      text: `🔁 <b>Atur Fallback Provider — Item #${row.id}</b>\n<blockquote>Provider utama: ${escapeHtml(row.provider_code || '-')}\nFallback sekarang: ${escapeHtml(row.fallback_provider_code || '-')}${row.fallback_cost_amount ? ` · modal ${rupiah(row.fallback_cost_amount)}` : ''}</blockquote>Kirim <code>kode modal</code> untuk item provider cadangan.\nContoh: <code>12345 7500</code> artinya kode item 12345 dengan modal Rp7.500 per item.\nKirim <code>off</code> untuk menghapus fallback.`,
      keyboard: keyboard([[button('❌ Batal', `adm:cat:item:${row.id}`)]]),
    });
  }
  if (action === 'tgl') {
    const row = getServiceRow(Number(rest[1]));
    if (!row) return answerCb(ctx, 'Item tidak ditemukan.', true);
    const next = row.active ? 0 : 1;
    if (next) {
      let meta = {};
      try {
        meta = JSON.parse(row.meta || '{}');
      } catch {
        meta = {};
      }
      meta.listed = true;
      meta.hiddenReason = null;
      updateService(row.id, { active: 1, stock_status: 'ready', meta });
    } else {
      updateService(row.id, { active: 0 });
    }
    logAdmin(ctx.from.id, 'service_toggle', 'service', row.id, next ? 'aktif' : 'nonaktif');
    await answerCb(ctx, next ? 'Item diaktifkan.' : 'Item dinonaktifkan.');
    return showItem(ctx, row.id);
  }
  if (action === 'del') {
    if (!owner) return answerCb(ctx, 'Hanya OWNER yang bisa menghapus item.', true);
    const row = getServiceRow(Number(rest[1]));
    if (!row) return answerCb(ctx, 'Item tidak ditemukan.', true);
    if (row.manual !== 1) return answerCb(ctx, 'Item provider tidak bisa dihapus; gunakan Nonaktifkan.', true);
    deleteService(row.id);
    logAdmin(ctx.from.id, 'service_delete', 'service', row.id, row.name);
    await answerCb(ctx, 'Item manual dihapus.');
    return showItemList(ctx, 1);
  }
  return answerCb(ctx);
}

export async function handleCatalogAdminText(ctx, session, admin, text) {
  const owner = isOwnerCtx(ctx);
  if (admin.action === 'cat:markup') {
    if (!isAdminCtx(ctx)) {
      session.admin = null;
      return ctx.reply('Hanya admin yang bisa mengubah markup.');
    }
    const raw = String(text).trim();
    const match = raw.match(/^(?:percent\s+)?([\d.,]+)\s*%?$/i);
    if (!match) {
      return ctx.reply('Format salah. Kirim angka persen, contoh: <code>10</code> atau <code>10%</code>.', { parse_mode: 'HTML' });
    }
    const numberText = match[1].includes(',') ? match[1].replace(/\./g, '').replace(',', '.') : match[1];
    const value = Number(numberText);
    if (!Number.isFinite(value) || value < 0) return ctx.reply('Nilai markup tidak valid.');
    session.admin = null;
    saveMarkup(value);
    const changed = recomputeSellAmounts(value);
    logAdmin(ctx.from.id, 'markup_change', 'settings', 'markup', `percent ${value}`);
    return respondText(ctx, {
      text: `✅ Markup disimpan: <b>${value}%</b>\n<blockquote>${changed} layanan dihitung ulang harga jualnya.</blockquote>`,
      keyboard: catalogAdminKeyboard({ owner }),
    });
  }
  if (admin.action === 'cat:add') {
    const value = String(text).trim();
    if (admin.step === 'name') {
      if (value.length < 2) return ctx.reply('Nama layanan terlalu pendek.');
      admin.data = { name: value.slice(0, 100) };
      admin.step = 'price';
      return ctx.reply('Sekarang kirim harga jual (angka rupiah, contoh: 15000).');
    }
    if (admin.step === 'price') {
      const price = Number(value.replace(/[^\d]/g, ''));
      if (!price || price < 1) return ctx.reply('Harga tidak valid. Kirim angka rupiah.');
      admin.data.price = price;
      admin.step = 'category';
      const cats = listCategories(true).filter((c) => c.key !== 'semua').map((c) => c.key).join(', ');
      return ctx.reply(`Kirim kategori layanan (key): ${cats}\nContoh: aplikasi`);
    }
    if (admin.step === 'category') {
      const key = value.toLowerCase();
      if (!listCategories(true).some((c) => c.key === key)) return ctx.reply('Kategori tidak dikenal. Pilih salah satu key yang tersedia.');
      const categoryId = ensureCategory({ key, name: key, sortOrder: 50 });
      const db = getDb();
      const info = db
        .prepare(
          `INSERT INTO services (category_id, provider_code, name, product_name, unit, cost_amount, sell_amount, min_qty, max_qty, stock_status, active, manual, meta, updated_at)
           VALUES (?, NULL, ?, ?, 'item', 0, ?, 1, 100000, 'ready', 1, 1, ?, CURRENT_TIMESTAMP)`,
        )
        .run(categoryId, admin.data.name, admin.data.name, admin.data.price, JSON.stringify({ categoryKey: key, orderProcess: 'manual', listed: true }));
      logAdmin(ctx.from.id, 'service_add_manual', 'service', info.lastInsertRowid, `${admin.data.name} ${admin.data.price}`);
      session.admin = null;
      return respondText(ctx, {
        text: `✅ Layanan manual ditambahkan: <b>${escapeHtml(admin.data.name)}</b> — ${rupiah(admin.data.price)}`,
        keyboard: catalogAdminKeyboard({ owner }),
      });
    }
  }
  if (admin.action === 'cat:fb') {
    const value = String(text).trim();
    const row = getServiceRow(Number(admin.serviceId));
    if (!row) {
      session.admin = null;
      return ctx.reply('Item katalog tidak ditemukan.');
    }
    if (/^(off|hapus|-)$/i.test(value)) {
      updateService(row.id, { fallback_provider_code: null, fallback_cost_amount: 0 });
      logAdmin(ctx.from.id, 'service_fallback_clear', 'service', row.id, 'off');
      session.admin = null;
      return respondText(ctx, { text: `✅ Fallback provider item #${row.id} dihapus.`, keyboard: catalogAdminKeyboard({ owner }) });
    }
    const match = value.match(/^(\S+)(?:\s+([\d.,]+))?$/);
    if (!match) return ctx.reply('Format salah. Contoh: <code>12345 7500</code> atau <code>off</code>.', { parse_mode: 'HTML' });
    const code = match[1];
    if (!/^[1-9]\d*$/.test(code)) return ctx.reply('Kode fallback harus angka bulat positif. Contoh: <code>12345 7500</code>.', { parse_mode: 'HTML' });
    const fallbackId = Number(code);
    const primaryCode = String(row.provider_code || row.id);
    if (Number.isFinite(Number(primaryCode)) && Number(primaryCode) === fallbackId) {
      return ctx.reply('Kode fallback tidak boleh sama dengan provider utama.');
    }
    const fallbackRow = getServiceRow(fallbackId);
    if (!fallbackRow) return ctx.reply(`Kode ${escapeHtml(code)} tidak ada di katalog. Jalankan Sync Katalog lalu coba lagi.`, { parse_mode: 'HTML' });
    if (fallbackRow.manual === 1) return ctx.reply(`Item #${fallbackId} adalah layanan manual, bukan item provider. Pilih kode item provider lain.`);
    const costRaw = match[2] ? Number(match[2].replace(/\./g, '').replace(',', '.')) : 0;
    if (!Number.isFinite(costRaw) || costRaw < 0) return ctx.reply('Modal tidak valid. Kirim angka rupiah, contoh: 7500.');
    const cost = Math.round(costRaw);
    updateService(row.id, { fallback_provider_code: code, fallback_cost_amount: cost });
    logAdmin(ctx.from.id, 'service_fallback_set', 'service', row.id, `${code} modal ${cost}`);
    session.admin = null;
    return respondText(ctx, {
      text: `✅ Fallback provider disimpan untuk item #${row.id}\n<blockquote>Provider utama: ${escapeHtml(primaryCode)}\nProvider cadangan: ${escapeHtml(code)}\nModal cadangan: ${cost > 0 ? `${rupiah(cost)} per item` : 'belum diisi (pakai modal utama)'}\nStatus failover: ${config.providerFailoverEnabled ? 'AKTIF' : 'nonaktif — isi PROVIDER_FAILOVER_ENABLED=true di .env'}</blockquote>`,
      keyboard: catalogAdminKeyboard({ owner }),
    });
  }
  return false;
}

export { getSetting };
