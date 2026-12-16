import { config } from '../config.js';
import { escapeHtml } from './format.js';

// Kamus teks utama user (ID/EN). Bila LANG_TOGGLE_ENABLED=false selalu pakai ID.
const STR = {
  id: {
    welcome: 'Selamat datang di {store}!',
    subtitle: 'Top-up game, puluhan aplikasi premium, SMM, voucher, dan nomor virtual.',
    chooseCategory: 'Pilih kategori di bawah untuk mulai belanja.',
    balance: 'Saldo Anda',
    topup: '💰 Isi Saldo',
    orders: '🧾 Riwayat',
    search: '🔎 Cari',
    guide: '📖 Panduan',
    ai: '💬 Tanya Asisten',
    leaderboard: '🏆 Leaderboard',
    referral: '👤 Referral',
    admin: '⚙️ Panel Admin',
    mainMenu: '🏠 Menu Utama',
    back: '◀️ Kembali',
    cancel: '❌ Batal',
    notFound: 'Layanan tidak ditemukan.',
    noResult: 'Produk tidak ditemukan. Coba kata kunci lain.',
    maintenance: 'Sistem sedang dalam perbaikan maintenance sampai waktu yang tidak ditentukan.',
    buy: '🛒 Beli Sekarang',
    unavailable: '⛔ Layanan sedang tidak tersedia.',
    confirmOrder: '🧾 Ringkasan Pesanan',
    payBalance: '💳 Bayar dengan Saldo',
    payManual: '💸 Transfer Manual',
    paidButton: '✅ Saya Sudah Bayar',
    cancelOrder: '❌ Batalkan Order',
    waitingConfirm: 'Pembayaran Anda sedang menunggu konfirmasi admin.',
    insufficient: 'Saldo tidak cukup untuk order ini.',
    topupHint: 'Isi saldo dulu atau pilih Transfer Manual.',
    historyEmpty: 'Belum ada pesanan.',
    historyTitle: '🧾 Riwayat Pesanan',
    buyAgain: '🔁 Beli Lagi',
    orderDetail: '📄 Detail Order',
    verifying: 'Verifikasi dulu',
    verifyTitle: '🔐 Verifikasi User Baru',
    verifyDone: '✅ Verifikasi berhasil. Selamat berbelanja!',
    verifyFailed: 'Verifikasi belum lengkap.',
    choose: 'Pilih salah satu menu.',
    askAssistant: '💬 Ketik pertanyaan Anda seputar toko, order, saldo, atau cara beli.',
    referralTitle: '👤 Referral',
    leaderboardTitle: '🏆 Leaderboard',
    langChanged: 'Bahasa diubah ke Bahasa Indonesia.',
    cancelled: 'Dibatalkan.',
    orderNotFound: 'Order tidak ditemukan.',
  },
  en: {
    welcome: 'Welcome to {store}!',
    subtitle: 'Game top-ups, premium apps, SMM, vouchers, and virtual numbers.',
    chooseCategory: 'Choose a category below to start shopping.',
    balance: 'Your balance',
    topup: '💰 Top Up',
    orders: '🧾 History',
    search: '🔎 Search',
    guide: '📖 Guide',
    ai: '💬 Ask Assistant',
    leaderboard: '🏆 Leaderboard',
    referral: '👤 Referral',
    admin: '⚙️ Admin Panel',
    mainMenu: '🏠 Main Menu',
    back: '◀️ Back',
    cancel: '❌ Cancel',
    notFound: 'Service not found.',
    noResult: 'Product not found. Try another keyword.',
    maintenance: 'The system is under maintenance and will be back at an undetermined time.',
    buy: '🛒 Buy Now',
    unavailable: '⛔ Service is unavailable.',
    confirmOrder: '🧾 Order Summary',
    payBalance: '💳 Pay with Balance',
    payManual: '💸 Manual Transfer',
    paidButton: '✅ I Have Paid',
    cancelOrder: '❌ Cancel Order',
    waitingConfirm: 'Your payment is waiting for admin confirmation.',
    insufficient: 'Balance is not enough for this order.',
    topupHint: 'Top up first or choose Manual Transfer.',
    historyEmpty: 'No orders yet.',
    historyTitle: '🧾 Order History',
    buyAgain: '🔁 Buy Again',
    orderDetail: '📄 Order Detail',
    verifying: 'Verify first',
    verifyTitle: '🔐 New User Verification',
    verifyDone: '✅ Verification passed. Happy shopping!',
    verifyFailed: 'Verification is not complete yet.',
    choose: 'Choose one of the menus.',
    askAssistant: '💬 Type your question about the store, orders, balance, or how to buy.',
    referralTitle: '👤 Referral',
    leaderboardTitle: '🏆 Leaderboard',
    langChanged: 'Language changed to English.',
    cancelled: 'Cancelled.',
    orderNotFound: 'Order not found.',
  },
};

export function langOf(user) {
  if (!config.langToggleEnabled) return 'id';
  return user?.lang === 'en' ? 'en' : 'id';
}

export function t(lang, key, vars = {}) {
  const dict = lang === 'en' ? STR.en : STR.id;
  let text = dict[key] ?? STR.id[key] ?? key;
  for (const [k, v] of Object.entries(vars)) text = text.replaceAll(`{${k}}`, String(v));
  return text;
}

export function blockquote(lines) {
  return `<blockquote>${lines.filter((l) => l !== undefined && l !== null && l !== '').join('\n')}</blockquote>`;
}

export function menuHeading(store, lang) {
  return [`🏪 <b>${escapeHtml(store)}</b>`, escapeHtml(t(lang, 'subtitle'))].join('\n');
}
