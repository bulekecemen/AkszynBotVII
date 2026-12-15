import { Markup } from 'telegraf';
import { api } from '../api/client.js';
import { friendlyError } from '../api/errors.js';
import { catalogStatus, hiddenSmmItems, syncCatalog } from '../services/catalog.js';
import {
  currentSettings,
  maskValue,
  resetSettings,
  secretSources,
  SECRET_KEYS,
  updateSetting,
} from '../services/settings.js';
import { escapeHtml, rupiah, truncate, truncateButton } from '../utils/format.js';
import { keyboard } from './views.js';

/* ------------------------------------------------------------------ */
/* Daftar kolom yang bisa diubah dari bot                              */
/* ------------------------------------------------------------------ */

export const ADMIN_FIELDS = {
  storeName: {
    label: 'Nama toko',
    hint: 'Tampil di judul katalog. Maksimal 40 karakter.',
    max: 40,
  },
  bannerText: {
    label: 'Teks banner',
    hint: 'Tampil di atas menu utama. Ketik <b>kosong</b> untuk menghapus.',
    max: 300,
  },
  storeDescription: {
    label: 'Tentang toko',
    hint: 'Tampil di bagian "Tentang" pada menu utama. Ketik <b>kosong</b> untuk memakai teks bawaan.',
    max: 500,
  },
  announcement: {
    label: 'Pengumuman',
    hint: 'Baris tambahan di bawah menu. Ketik <b>kosong</b> untuk menghapus.',
    max: 300,
  },
  supportContact: {
    label: 'Kontak bantuan',
    hint: 'Contoh: @admin atau 08xx. Ketik <b>kosong</b> untuk menghapus.',
    max: 100,
  },
  apiKey: {
    label: 'API key reseller',
    hint: 'Header X-APIKEY. Ketik <b>kosong</b> untuk kembali ke nilai .env.',
    secret: true,
  },
  webhookSecret: {
    label: 'Secret webhook reseller',
    hint: 'Untuk verifikasi tanda tangan. Ketik <b>kosong</b> untuk kembali ke .env.',
    secret: true,
  },
  merchantApiKey: {
    label: 'API key merchant',
    hint: 'Untuk payment gateway. Ketik <b>kosong</b> untuk kembali ke .env.',
    secret: true,
  },
  merchantSecretKey: {
    label: 'Secret key merchant',
    hint: 'Untuk verifikasi webhook pembayaran. Ketik <b>kosong</b> untuk kembali ke .env.',
    secret: true,
  },
  markupPercent: {
    label: 'Markup harga (%)',
    hint: 'Harga jual = harga API + persen ini. Angka 0 – 1000.',
    number: { min: 0, max: 1000, integer: false },
  },
  pageSize: {
    label: 'Item per halaman',
    hint: 'Angka 1 – 10.',
    number: { min: 1, max: 10, integer: true },
  },
  publicUrl: {
    label: 'URL publik server',
    hint: 'Contoh https://toko.example.com. Dipakai untuk callback webhook.',
    url: true,
  },
};

const CLEAR_WORDS = new Set(['kosong', 'hapus', '-']);
const SECRET_SET = new Set(SECRET_KEYS);

/* ------------------------------------------------------------------ */
/* Tampilan                                                            */
/* ------------------------------------------------------------------ */

function send(ctx, view) {
  const extra = { parse_mode: 'HTML', disable_web_page_preview: true, ...(view.keyboard || {}) };
  if (ctx.callbackQuery) {
    return ctx.editMessageText(view.text, extra).catch((err) => {
      if (/message is not modified/i.test(err?.description || '')) return null;
      return ctx.reply(view.text, extra);
    });
  }
  return ctx.reply(view.text, extra);
}

function shortValue(value, max = 26) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return 'belum diisi';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function fieldRow(key) {
  return Markup.button.callback(
    truncateButton(`✏️ ${ADMIN_FIELDS[key].label}`, 60),
    `adm:edit:${key}`,
  );
}

async function panelText() {
  const s = currentSettings();
  const sources = secretSources();
  const status = catalogStatus();

  let balance = null;
  try {
    const res = await api.balance();
    balance = res?.data?.balance ?? null;
  } catch {
    balance = null;
  }

  const secretLine = (key) => {
    const value = s[key];
    if (!value) return 'belum diisi';
    return `${maskValue(value)} (${sources[key] === 'file' ? 'dari panel' : 'dari .env'})`;
  };

  const synced = status.syncedAt ? new Date(status.syncedAt).toLocaleString('id-ID') : '-';
  const lines = [
    '🛠️ <b>Panel Admin</b>',
    '',
    `Katalog: <b>${status.count}</b> varian · sync ${escapeHtml(synced)}`,
    `Saldo toko: <b>${balance === null ? '-' : rupiah(balance)}</b>`,
    `Markup: ${s.markupPercent}% · ${s.pageSize} item/halaman`,
    `Banner: ${s.bannerEnabled ? 'aktif' : 'nonaktif'}`,
    `Foto menu: ${s.bannerPhoto ? 'terpasang' : 'belum ada'}`,
    '',
    '<b>API &amp; secret</b>',
    `API key reseller: ${escapeHtml(secretLine('apiKey'))}`,
    `Secret webhook: ${escapeHtml(secretLine('webhookSecret'))}`,
    `API key merchant: ${escapeHtml(secretLine('merchantApiKey'))}`,
    `Secret merchant: ${escapeHtml(secretLine('merchantSecretKey'))}`,
    '',
    '<b>Tampilan</b>',
    `Nama toko: ${escapeHtml(shortValue(s.storeName))}`,
    `Banner: ${escapeHtml(shortValue(s.bannerText))}`,
    `Tentang: ${escapeHtml(shortValue(s.storeDescription))}`,
    `Pengumuman: ${escapeHtml(shortValue(s.announcement))}`,
    `Kontak: ${escapeHtml(shortValue(s.supportContact))}`,
    `URL publik: ${escapeHtml(shortValue(s.publicUrl))}`,
    '',
    'Pilih kolom yang ingin diubah. Nilai rahasia tidak ditampilkan.',
  ];

  const rows = [
    [fieldRow('storeName'), fieldRow('markupPercent')],
    [fieldRow('bannerText'), fieldRow('pageSize')],
    [fieldRow('storeDescription')],
    [fieldRow('announcement'), fieldRow('supportContact')],
    [fieldRow('apiKey'), fieldRow('webhookSecret')],
    [fieldRow('merchantApiKey'), fieldRow('merchantSecretKey')],
    [fieldRow('publicUrl')],
    [
      Markup.button.callback(`🔍 SMM Habis (${hiddenSmmItems().length})`, 'adm:hidden'),
    ],
    [
      Markup.button.callback(s.bannerEnabled ? '📢 Matikan Banner' : '📢 Aktifkan Banner', 'adm:banner'),
    ],
    [
      Markup.button.callback(
        s.bannerPhoto ? '🖼️ Ganti Foto Menu' : '🖼️ Tambah Foto Menu',
        'adm:photo',
      ),
      ...(s.bannerPhoto ? [Markup.button.callback('🗑️ Hapus Foto Menu', 'adm:photo:del')] : []),
    ],
    [
      Markup.button.callback('🔄 Sync Katalog', 'adm:sync'),
      Markup.button.callback('🧪 Tes API', 'adm:test'),
    ],
    [Markup.button.callback('♻️ Kembalikan ke .env', 'adm:reset')],
    [Markup.button.callback('🏠 Menu Utama', 'adm:close')],
  ];

  return { text: truncate(lines.join('\n'), 3900), keyboard: keyboard(rows) };
}

export async function showAdminPanel(ctx, session) {
  session.admin = null;
  return send(ctx, await panelText());
}

function fieldPrompt(ctx, key, session) {
  const s = currentSettings();
  const field = ADMIN_FIELDS[key];
  const current = field.secret
    ? s[key]
      ? `${maskValue(s[key])} (${secretSources()[key] === 'file' ? 'dari panel' : 'dari .env'})`
      : 'belum diisi'
    : shortValue(s[key], 60);

  const lines = [
    `✏️ <b>${escapeHtml(field.label)}</b>`,
    '',
    `Sekarang: ${escapeHtml(current)}`,
    field.hint || '',
    '',
    'Kirim nilai baru sebagai pesan teks.',
  ];
  if (field.secret) lines.push('Pesan berisi secret akan dihapus otomatis dari chat.');

  session.admin = { key, awaiting: true };

  return send(ctx, {
    text: lines.filter((line) => line !== undefined && line !== null).join('\n'),
    keyboard: keyboard([[Markup.button.callback('❌ Batal', 'adm:menu')]]),
  });
}

function photoPrompt(ctx, session) {
  session.admin = { key: 'bannerPhoto', awaiting: true };
  return send(ctx, {
    text:
      '🖼️ <b>Foto Menu</b>\n\n' +
      'Kirim satu foto untuk ditampilkan di menu utama.\n' +
      'Ketik <b>kosong</b> untuk menghapus foto.',
    keyboard: keyboard([[Markup.button.callback('❌ Batal', 'adm:menu')]]),
  });
}

async function removePhoto(ctx) {
  updateSetting('bannerPhoto', '');
  const s = await panelText();
  return send(ctx, { ...s, text: `✅ Foto menu dihapus.\n\n${s.text}` });
}

/* ------------------------------------------------------------------ */
/* Aksi                                                               */
/* ------------------------------------------------------------------ */

async function toggleBanner(ctx, session) {
  const next = !currentSettings().bannerEnabled;
  updateSetting('bannerEnabled', next);
  const s = await panelText();
  await send(ctx, { ...s, text: `${next ? '✅ Banner diaktifkan.' : '✅ Banner dimatikan.'}\n\n${s.text}` });
  return session;
}

async function runSync(ctx) {
  const note = ctx.callbackQuery ? '⏳ Menyinkronkan katalog...' : null;
  if (note) await ctx.editMessageText(note).catch(() => {});
  try {
    const total = await syncCatalog({ delta: false });
    const s = await panelText();
    return send(ctx, { ...s, text: `✅ Katalog disinkronkan: ${total} varian.\n\n${s.text}` });
  } catch (err) {
    const friendly = friendlyError(err);
    return send(ctx, {
      text: `❌ Sync gagal. ${escapeHtml(friendly.text)}`,
      keyboard: keyboard([[Markup.button.callback('⬅️ Kembali', 'adm:menu')]]),
    });
  }
}

async function testApi(ctx) {
  try {
    const res = await api.balance();
    const balance = Number(res?.data?.balance);
    const text = Number.isFinite(balance)
      ? `✅ Koneksi API berhasil.\nSaldo toko: <b>${rupiah(balance)}</b>`
      : '✅ Koneksi API berhasil.';
    return send(ctx, { text, keyboard: keyboard([[Markup.button.callback('⬅️ Kembali', 'adm:menu')]]) });
  } catch (err) {
    const friendly = friendlyError(err);
    return send(ctx, {
      text: `❌ Koneksi API gagal.\n${escapeHtml(friendly.text)}`,
      keyboard: keyboard([[Markup.button.callback('⬅️ Kembali', 'adm:menu')]]),
    });
  }
}

function raw(value) {
  if (value === null || value === undefined) return 'null';
  return typeof value === 'string' ? `"${value}"` : String(value);
}

async function showHiddenSmm(ctx) {
  const rows = hiddenSmmItems();
  const synced = catalogStatus().syncedAt;
  const lines = ['🔍 <b>SMM yang Disembunyikan</b>', ''];

  lines.push(`Total: <b>${rows.length}</b> item`);
  if (synced) lines.push(`Sync terakhir: ${escapeHtml(new Date(synced).toLocaleString('id-ID'))}`);
  lines.push('');

  if (!rows.length) {
    lines.push('Tidak ada item SMM yang sedang disembunyikan.');
  } else {
    rows.slice(0, 20).forEach((v) => {
      lines.push(`<b>${escapeHtml(v.productName || v.name)}</b> — ${escapeHtml(v.name)}`);
      lines.push(`ID: <code>${v.id}</code> · SKU: <code>${escapeHtml(v.sku || '-')}</code>`);
      lines.push(`Status API: <code>${escapeHtml(raw(v.rawStatus))}</code>`);
      lines.push(`Stok API: <code>${escapeHtml(raw(v.rawStock))}</code>`);
      lines.push(`Disembunyikan karena: ${escapeHtml(v.hiddenReason || '-')}`);
      if (v.updatedAt) lines.push(`Update API: ${escapeHtml(v.updatedAt)}`);
      lines.push('');
    });
    if (rows.length > 20) lines.push(`… dan ${rows.length - 20} item lain.`);
  }

  lines.push('Item muncul lagi otomatis saat sync membawa status siap dan stok lebih dari 0.');

  return send(ctx, {
    text: truncate(lines.join('\n'), 3900),
    keyboard: keyboard([[Markup.button.callback('⬅️ Kembali', 'adm:menu')]]),
  });
}

async function confirmReset(ctx) {
  return send(ctx, {
    text:
      '♻️ <b>Kembalikan ke .env</b>\n\n' +
      'Semua pengaturan yang disimpan lewat panel akan dihapus. Bot memakai nilai .env lagi.\n' +
      'API key dan secret yang Anda isi lewat panel juga akan hilang.',
    keyboard: keyboard([
      [Markup.button.callback('✅ Ya, kembalikan', 'adm:reset:yes')],
      [Markup.button.callback('❌ Batal', 'adm:menu')],
    ]),
  });
}

async function doReset(ctx, session) {
  resetSettings();
  session.admin = null;
  syncCatalog({ delta: false }).catch(() => {});
  const s = await panelText();
  return send(ctx, { ...s, text: `✅ Pengaturan dihapus. Nilai .env dipakai lagi.\n\n${s.text}` });
}

export async function handleAdminCallback(ctx, session, action) {
  const [verb, ...rest] = action;

  if (verb === 'close') {
    session.admin = null;
    return 'menu';
  }
  if (verb === 'menu') return showAdminPanel(ctx, session);
  if (verb === 'edit') {
    const key = rest[0];
    if (!ADMIN_FIELDS[key]) return showAdminPanel(ctx, session);
    return fieldPrompt(ctx, key, session);
  }
  if (verb === 'banner') return toggleBanner(ctx, session);
  if (verb === 'photo') {
    if (rest[0] === 'del') return removePhoto(ctx);
    return photoPrompt(ctx, session);
  }
  if (verb === 'hidden') return showHiddenSmm(ctx);
  if (verb === 'sync') return runSync(ctx);
  if (verb === 'test') return testApi(ctx);
  if (verb === 'reset') {
    if (rest[0] === 'yes') return doReset(ctx, session);
    return confirmReset(ctx);
  }

  return showAdminPanel(ctx, session);
}

/* ------------------------------------------------------------------ */
/* Input teks                                                          */
/* ------------------------------------------------------------------ */

function validate(key, raw) {
  const field = ADMIN_FIELDS[key];

  if (field.secret) {
    if (CLEAR_WORDS.has(raw.toLowerCase())) return { value: '' };
    if (/\s/.test(raw)) return { error: 'Nilai tidak boleh berisi spasi.' };
    if (raw.length < 6) return { error: 'Nilai terlalu pendek. Minimal 6 karakter.' };
    return { value: raw };
  }

  if (field.number) {
    const value = Number(raw.replace(',', '.'));
    if (!Number.isFinite(value)) return { error: 'Masukkan angka.' };
    if (value < field.number.min || value > field.number.max) {
      return { error: `Angka harus ${field.number.min} – ${field.number.max}.` };
    }
    if (field.number.integer) return { value: Math.round(value) };
    return { value };
  }

  if (field.url) {
    if (!/^https?:\/\/[^\s]+$/i.test(raw)) return { error: 'URL harus dimulai dengan http:// atau https://' };
    return { value: raw.replace(/\/+$/, '') };
  }

  if (CLEAR_WORDS.has(raw.toLowerCase())) return { value: '' };
  if (!raw) return { error: 'Nilai tidak boleh kosong.' };
  if (raw.length > field.max) return { error: `Maksimal ${field.max} karakter.` };
  return { value: raw };
}

export async function handleAdminPhoto(ctx, session) {
  const pending = session.admin;
  if (!pending?.awaiting || pending.key !== 'bannerPhoto') return null;

  const photos = ctx.message?.photo || [];
  const largest = photos[photos.length - 1];
  if (!largest?.file_id) return null;

  session.admin = null;
  updateSetting('bannerPhoto', largest.file_id);
  const s = await panelText();
  return send(ctx, { ...s, text: `✅ Foto menu tersimpan.\n\n${s.text}` });
}

export async function handleAdminText(ctx, session, text) {
  const pending = session.admin;
  if (!pending?.awaiting) return null;

  const key = pending.key;
  const field = ADMIN_FIELDS[key];
  if (!field) {
    session.admin = null;
    return showAdminPanel(ctx, session);
  }

  const raw = String(text).trim();

  if (key === 'bannerPhoto') {
    if (!CLEAR_WORDS.has(raw.toLowerCase())) {
      return ctx.reply('❌ Kirim foto, bukan teks. Atau ketik kosong untuk menghapus foto.', {
        parse_mode: 'HTML',
        ...keyboard([[Markup.button.callback('❌ Batal', 'adm:menu')]]),
      });
    }
    session.admin = null;
    updateSetting('bannerPhoto', '');
    const s = await panelText();
    return send(ctx, { ...s, text: `✅ Foto menu dihapus.\n\n${s.text}` });
  }

  const check = validate(key, raw);

  if (check.error) {
    return ctx.reply(`❌ ${escapeHtml(check.error)}`, {
      parse_mode: 'HTML',
      ...keyboard([[Markup.button.callback('❌ Batal', 'adm:menu')]]),
    });
  }

  const secret = SECRET_SET.has(key);
  session.admin = null;

  // Hapus pesan berisi secret agar tidak tertinggal di riwayat chat.
  if (secret) {
    await ctx.deleteMessage().catch(() => {});
  }

  try {
    updateSetting(key, check.value);
  } catch (err) {
    return ctx.reply(`❌ Gagal menyimpan: ${escapeHtml(err.message || 'error')}`);
  }

  if (key === 'markupPercent') {
    syncCatalog({ delta: false }).catch(() => {});
  }

  const shown = secret
    ? check.value
      ? 'tersimpan (nilai tidak ditampilkan)'
      : 'dikosongkan, memakai nilai .env'
    : shortValue(check.value, 60) || '(kosong)';

  const s = await panelText();
  return send(ctx, {
    ...s,
    text: `✅ <b>${escapeHtml(field.label)}</b> ${escapeHtml(shown)}\n\n${s.text}`,
  });
}
