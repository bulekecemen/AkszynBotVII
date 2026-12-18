import { button, keyboard } from './mainMenu.js';

export function adminHomeKeyboard() {
  return keyboard([
    [button('🛒 Katalog & Harga', 'adm:cat'), button('👥 Pengguna & Saldo', 'adm:usr')],
    [button('🎨 Tampilan Toko', 'adm:look'), button('🔌 Koneksi API', 'adm:conn')],
    [button('📊 Laporan', 'adm:rep'), button('🎟️ Voucher', 'adm:vcr:list')],
    [button('✨ Aktivasi Fitur', 'adm:feat'), button('⚙️ Pengaturan .env', 'adm:env')],
    [button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function adminBackKeyboard(target = 'adm:home') {
  return keyboard([[button('◀️ Kembali', target), button('🏠 Menu Utama', 'm:main')]]);
}

export function catalogAdminKeyboard({ owner = false } = {}) {
  const rows = [
    [button('🔄 Sync Katalog', 'adm:cat:sync'), button('🧪 Tes API', 'adm:cat:test')],
    [button('⛔ Stok Habis', 'adm:cat:out'), button('📄 Daftar Item', 'adm:cat:list:1')],
  ];
  rows.push([button('💲 Markup Harga (%)', 'adm:cat:markup')]);
  if (owner) rows.push([button('➕ Tambah Manual', 'adm:cat:add')]);
  rows.push([button('◀️ Kembali', 'adm:home'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function lookAdminKeyboard() {
  return keyboard([
    [button('🖼️ Foto Menu', 'adm:look:menu_photo'), button('👁️ Tes Foto Menu', 'adm:look:menu_photo_test')],
    [button('🔁 Banner On/Off', 'adm:look:banner_toggle'), button('📢 Pengumuman', 'adm:look:announcement')],
    [button('ℹ️ Tentang Toko', 'adm:look:about'), button('☎️ Kontak Bantuan', 'adm:look:contact')],
    [button('💸 Info Transfer', 'adm:look:manual_info'), button('🧾 Struk Digital', 'adm:rcpt')],
    [button('🧠 Asisten & FAQ', 'adm:ai')],
    [button('◀️ Kembali', 'adm:home'), button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function receiptAdminKeyboard() {
  return keyboard([
    [button('🖼️ Logo Struk', 'adm:rcpt:logo'), button('🎨 Warna Tema', 'adm:rcpt:color')],
    [button('✍️ Teks Footer', 'adm:rcpt:footer'), button('🏷️ Tagline Toko', 'adm:rcpt:tagline')],
    [button('🔄 Pratinjau Struk', 'adm:rcpt:preview'), button('🔕 Tombol Beli di Arsip', 'adm:rcpt:archive')],
    [button('◀️ Kembali', 'adm:look'), button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function connectionAdminKeyboard() {
  return keyboard([
    [button('✏️ URL Publik', 'adm:conn:public_url'), button('🛡️ Verifikasi User', 'adm:v:menu')],
    [button('⚙️ Pengaturan .env', 'adm:env'), button('🔄 Cek Deposit', 'adm:conn:deposit')],
    [button('♻️ Kembalikan ke .env', 'adm:conn:reset')],
    [button('◀️ Kembali', 'adm:home'), button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function usersAdminKeyboard({ pendingTopups = 0, failedOrders = 0, waitingBalance = 0 } = {}) {
  return keyboard([
    [button('🔍 Cari User', 'adm:usr:find'), button('➕ Tambah/Kurangi Saldo', 'adm:usr:add')],
    [button('📄 Mutasi User', 'adm:usr:tx'), button('📋 Daftar User', 'adm:usr:list')],
    [button(`🕓 Antrean Isi Saldo (${pendingTopups})`, 'adm:usr:topups'), button(`⚠️ Order Gagal (${failedOrders})`, 'adm:usr:failed')],
    [button(`⏳ Menunggu Saldo (${waitingBalance})`, 'adm:usr:waiting')],
    [button('📢 Broadcast', 'adm:bcast')],
    [button('◀️ Kembali', 'adm:home'), button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function reportAdminKeyboard({ owner = false } = {}) {
  const rows = [
    [button('📅 Hari Ini', 'adm:rep:day'), button('🗓️ 7 Hari', 'adm:rep:week')],
    [button('📆 30 Hari', 'adm:rep:month'), button('🏆 Produk Terlaris', 'adm:rep:top')],
    [button('📋 Audit Log', 'adm:rep:log')],
  ];
  if (owner) rows.push([button('📤 Ekspor CSV', 'adm:rep:csv')]);
  rows.push([button('◀️ Kembali', 'adm:home'), button('🏠 Menu Utama', 'm:main')]);
  return keyboard(rows);
}

export function aiAdminKeyboard() {
  return keyboard([
    [button('➕ Tambah FAQ', 'adm:ai:add'), button('📋 Daftar FAQ', 'adm:ai:list')],
    [button('💬 Log Chat', 'adm:ai:logs'), button('❓ Belum Terjawab', 'adm:ai:unanswered')],
    [button('◀️ Kembali', 'adm:look'), button('🏠 Menu Utama', 'm:main')],
  ]);
}

export function verifyAdminKeyboard() {
  return keyboard([
    [button('1️⃣ Channel/Grup 1', 'adm:v:edit:join1'), button('2️⃣ Channel/Grup 2', 'adm:v:edit:join2')],
    [button('✅ Whitelist User', 'adm:v:whitelist'), button('🔄 Refresh', 'adm:v:menu')],
    [button('◀️ Kembali', 'adm:conn'), button('🏠 Menu Utama', 'm:main')],
  ]);
}
