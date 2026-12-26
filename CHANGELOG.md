# Riwayat Versi — AkszynBotVII / Telgaram Store

Format: versi mengikuti `package.json` (`major.minor.patch`).

## 2.3.0 — 26 Desember 2026

### Broadcast

- Header pengirim di setiap broadcast: `📢 Broadcast dari @username` (atau nama admin bila
  username kosong). Berlaku untuk broadcast langsung dan terjadwal.
- Target baru `📡 Kirim ke Channel`: admin mengisi `@username` atau ID `-100...` (beberapa
  channel dipisah koma, maks 20). Bot harus sudah menjadi admin di channel. Channel yang
  gagal dikirim dicatat di hasil dan riwayat.
- Tombol `📡 Tambah Channel` di pratinjau broadcast user: satu broadcast bisa dikirim ke
  user bot sekaligus ke channel. Kolom `channel_target`, `sender`, `channel_sent`,
  `channel_failed` ditambah lewat migrasi `012`.

## 2.2.0 — 26 Desember 2026

### Jasa sosmed

- Tombol `⚡ Isi Saldo Otomatis` di menu Jasa sosmed (`smm:topup`). Tampil bila
  `PAYMENT_AUTO_ENABLED=true` dan `SEKALIPAY_API_KEY` terisi. User memilih channel SekaliPay,
  mengetik nominal, lalu membayar tagihan QRIS/VA. Saldo masuk otomatis dan dipakai untuk
  order Jasa sosmed. Tagihan memakai alur isi saldo otomatis yang sama (`topups`).

## 2.1.0 — 26 Desember 2026

Rilis fitur Jasa sosmed (Panel SMM), asisten AI, bahasa daerah, dan perbaikan bot.

### Jasa sosmed (Panel SMM)

- Integrasi API Pusat Panel SMM: perintah `/panel` (alias `/smm`), `/panelsaldo`, `/layanan`,
  `/smmorder`, `/orderkomentar`, `/status`, `/refill`, `/refillmassal`, `/smmcancel`,
  `/cancelmassal`, `/refillstatus`, `/refillstatusmassal`, `/batal`, ditambah wizard
  interaktif bila argumen order kurang.
- API key dan secret key diatur dari Panel Admin → Pengaturan .env → Jasa Sosmed (nilai
  disamarkan, hanya OWNER yang bisa mengubah). Tidak ada retry otomatis untuk order.
- Nama tampilan "Jasa sosmed" dan tombol `📈 Jasa sosmed` di baris pertama menu utama.
- Katalog tombol bertingkat: pilih platform → pilih jenis layanan → daftar layanan (dengan
  halaman dan tombol kembali).
- Pembayaran saldo user: validasi min/max layanan, ringkasan order, potong saldo atomik,
  refund otomatis (`refund_balance`) bila panel menolak atau gagal. Admin juga membayar
  dengan saldo.
- Harga jual memakai unit harga panel, kurs, dan markup persen
  (`SMM_PANEL_PRICE_UNIT`, `SMM_PANEL_CURRENCY_RATE`, `SMM_PANEL_MARKUP_PERCENT`),
  dibulatkan ke atas ke Rupiah.
- Pembayaran otomatis QRIS SekaliPay: tagihan `SMM-...` di tabel `smm_auto_payments`
  (migrasi `010`), dicek lewat webhook, callback QRIS, dan polling 25 detik. Order
  dijalankan otomatis sekali (klaim atomik); gagal → refund saldo + notifikasi admin.
- Deposit saldo untuk order Jasa sosmed: saat saldo kurang, tombol
  `💰 Deposit Saldo & Bayar` menyimpan order di tabel `smm_pending_deposits`
  (migrasi `011`). User memilih deposit QRIS otomatis atau transfer manual. Setelah saldo
  masuk (topup QRIS, konfirmasi topup manual, atau tambah saldo admin), saldo dipotong
  dan order dikirim otomatis. Gagal → refund saldo. Order bisa dibatalkan (`smm:depx`),
  dan satu user hanya boleh punya satu order menunggu.
- Rate limit per user untuk perintah panel dan pembuatan order.

### Asisten AI

- Provider default Google AI Studio (Gemini API, header `x-goog-api-key`), model default
  `gemini-3.5-flash-lite` saat `AI_MODEL` kosong.
- `AI_THINKING_LEVEL` (default `auto`) memilih level thinking paling hemat yang didukung
  model Gemini 3.
- Asisten menjawab cara memakai bot lewat `panduan_bot` sesuai fitur yang aktif.
  Modal, profit, deposit, API key, dan secret tidak pernah dikirim ke LLM.

### Bahasa

- Pilihan bahasa `/lang`: Indonesia, English, Basa Jawa, Basa Sunda, Bahasa Ambon/Maluku,
  dan Melayu Maluku Utara untuk 43 kunci pesan utama.

### Perbaikan

- Menu utama: foto banner/menu dikirim sebagai foto dengan caption, kembali ke pesan teks
  bila tanpa foto.
- Verifikasi user: cek keanggotaan memakai `@username` dari URL join; error API tidak
  memblokir user; URL join tidak valid ditolak.
- Struk: tombol URL tidak valid diabaikan agar struk tetap terkirim.
- Egg Pterodactyl: `AUTO_UPDATE` menerima `1/true/yes/on`, container instalasi memakai
  Debian, konfigurasi lolos importer v2.
- Impor `getSmmAutoPaymentByRef` diperbaiki agar bot bisa start.

## 2.0.0

Versi awal hasil refactor bot lama (JSON store) ke Telegraf v4 ESM + SQLite: katalog,
order, saldo, topup manual/QRIS, struk gambar, backup, panel admin, dan fitur opsional
default mati.
