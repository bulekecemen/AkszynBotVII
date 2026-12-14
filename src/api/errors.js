import { ApiError } from './client.js';

const MESSAGES = {
  // Autentikasi
  MISSING_API_KEY: 'Layanan toko belum siap. Hubungi admin.',
  INVALID_API_KEY: 'Layanan sedang diperbaiki. Coba lagi nanti.',
  ACCOUNT_MUST_BE_RESELLER: 'Akun toko belum diaktifkan sebagai reseller. Hubungi admin.',
  INVALID_IP: 'Layanan toko menolak koneksi. Hubungi admin.',
  THE_ACCOUNT_HAS_BEEN_SUSPENDED: 'Layanan toko sedang dinonaktifkan. Hubungi admin.',
  UNAUTHORIZED: 'Layanan sedang diperbaiki. Coba lagi nanti.',

  // Saldo
  REF_ID_ALREADY_EXIST: 'Tagihan ini sudah tercatat. Buka <b>Pesanan Saya</b> untuk melihat detailnya.',
  CODE_NOT_FOUND_OR_INACTIVE: 'Metode pembayaran tidak aktif. Pilih metode lain.',
  TOPUP_DAILY_LIMIT: 'Batas isi saldo harian sudah tercapai. Coba lagi besok.',
  TRX_DAILY_LIMIT: 'Batas transaksi harian sudah tercapai. Coba lagi besok.',

  // Katalog & purchase check
  BALANCE_IS_INSUFFICIENT: 'Saldo toko tidak cukup. Isi saldo dulu, lalu coba lagi.',
  PRODUCT_TEMPORARILY_UNAVAILABLE: 'Produk sedang tidak tersedia. Coba lagi nanti.',
  ITEM_ID_NOT_VALID: 'Produk sudah tidak aktif di katalog.',
  ITEM_NOT_FOUND: 'Produk tidak ditemukan atau sudah tidak aktif.',
  PROVIDER_QTY_NOT_ALLOWED: 'Nominal tidak sesuai batas produk. Cek nilai min/max/kelipatan.',
  BELOW_MIN_ORDER: 'Jumlah di bawah minimum order produk ini.',
  ABOVE_MAX_ORDER: 'Jumlah melebihi maksimum order produk ini.',
  PURCHASE_CHECK_UNAVAILABLE: 'Ketersediaan produk belum bisa dipastikan. Coba lagi nanti.',
  PURCHASE_CHECK_UNSUPPORTED: 'Produk pascabayar memakai alur cek tagihan, bukan cek pembelian.',
  PURCHASE_CHECK_RATE_LIMITED: 'Terlalu banyak cek produk. Tunggu sebentar lalu coba lagi.',
  PURCHASE_CHECK_INVALID_PARAMS: 'Jumlah atau nominal tidak valid.',
  RATE_LIMIT_EXCEEDED: 'Terlalu banyak permintaan. Tunggu beberapa detik lalu coba lagi.',

  // Validasi akun
  NOT_FOUND: 'Akun atau nomor tujuan tidak ditemukan. Cek lagi input Anda.',
  VALIDATION_SERVICE_UNAVAILABLE: 'Layanan cek akun sedang gangguan. Coba lagi sebentar lagi.',
  VALIDATION_NOT_AVAILABLE: 'Produk ini tidak mendukung cek akun.',
  ZONE_ID_REQUIRED: 'Server ID / Zone ID wajib diisi untuk produk ini.',

  // Stock lock
  INSUFFICIENT_STOCK: 'Stok tidak mencukupi untuk jumlah yang diminta.',
  MINIMUM_ORDER_NOT_MET: 'Jumlah di bawah minimum order produk ini.',
  LOCK_NOT_REQUIRED: 'Produk ini tidak perlu lock stok.',
  MAX_ACTIVE_LOCKS_REACHED: 'Terlalu banyak pesanan tertahan. Selesaikan atau batalkan pesanan lain dulu.',
  LOCK_NOT_FOUND: 'Reservasi stok tidak ditemukan. Ulangi pesanan.',
  LOCK_ALREADY_USED: 'Reservasi stok sudah dipakai. Ulangi pesanan.',
  LOCK_EXPIRED: 'Reservasi stok kedaluwarsa. Ulangi pesanan.',
  LOCK_RELEASED: 'Reservasi stok sudah dilepas. Ulangi pesanan.',
  LOCK_MISMATCH: 'Data pesanan tidak cocok dengan reservasi stok. Ulangi pesanan.',

  // Transaksi
  SMM_ORDER_REQUIRES_JSON_NOTE: 'Data pesanan SMM tidak valid. Ulangi pesanan.',
  REQUIRED_FIELD_MISSING: 'Ada data pesanan yang belum diisi. Lengkapi lalu coba lagi.',
  POSTPAID_INQUIRY_EXPIRED: 'Cek tagihan kedaluwarsa. Ulangi cek tagihan.',
  POSTPAID_REQUIRES_TARGET_AND_INQUIRY_TOKEN: 'Nomor pelanggan dan cek tagihan wajib. Ulangi cek tagihan.',
  OUT_OF_STOCK: 'Stok produk habis.',
  TRANSACTION_NOT_FOUND: 'Transaksi tidak ditemukan.',
  TRX_NOT_FOUND: 'Transaksi tidak ditemukan.',

  // Umum
  INTERNAL_SERVER_ERROR: 'Terjadi gangguan di server pembayaran. Coba lagi nanti.',
  NETWORK_ERROR: 'Koneksi ke server gagal. Coba lagi.',
};

function prefixMessage(code) {
  if (!code) return null;
  if (code.startsWith('AMOUNT_MINIMUM_IS_')) {
    return `Nominal di bawah batas minimum channel (${code.replace('AMOUNT_MINIMUM_IS_', '')}).`;
  }
  if (code.startsWith('AMOUNT_MAXIMUM_IS_')) {
    return `Nominal melebihi batas maksimum channel (${code.replace('AMOUNT_MAXIMUM_IS_', '')}).`;
  }
  return null;
}

/**
 * Ubah error API menjadi pesan ramah untuk pembeli.
 * Kode teknis tetap dikirim ke admin lewat log.
 */
export function friendlyError(err) {
  if (!(err instanceof ApiError)) {
    return { code: 'UNKNOWN', text: 'Terjadi kesalahan. Coba lagi atau hubungi admin.' };
  }

  const code = String(err.code || 'UNKNOWN');
  let text =
    MESSAGES[code] ||
    prefixMessage(code) ||
    (err.code === 'NETWORK_ERROR'
      ? MESSAGES.NETWORK_ERROR
      : 'Pesanan gagal diproses. Coba lagi atau hubungi admin.');

  // API mengirim penjelasan manusia di field error untuk REQUIRED_FIELD_MISSING.
  if (code === 'REQUIRED_FIELD_MISSING' && err.payload?.error) {
    const detail = String(err.payload.error).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    text = `Data pesanan belum lengkap: ${detail}`;
  }

  return { code, text, detail: err.message, status: err.status };
}
