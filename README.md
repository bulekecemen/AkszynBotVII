# Topup Store Bot — Telegraf v4 ESM · SQLite · Deposit SekaliPay · Struk Gambar

Bot Telegram reseller/top-up (game, aplikasi premium, SMM, voucher, nomor virtual, tagihan)
berbasis **Node.js 22.13+ + Telegraf v4 ES Modules** dengan penyimpanan **SQLite**, backup
terjadwal ke channel Telegram privat, model **deposit modal SekaliPay + markup**, saldo user
opsional, struk digital bergambar gaya Canva (fallback teks), serta fitur opsional yang
**default mati**.

Bot ini adalah hasil refactor dari bot lama (JSON store): command dan logika yang masih jalan
dipertahankan dan dipindahkan ke struktur baru.

Versi saat ini: **2.3.0** (`package.json`). Daftar fitur per versi ada di [CHANGELOG.md](CHANGELOG.md).

---

## 1. Peta folder

```
.
├── package.json                 # "type": "module"; engines.node >=22.13
├── package-lock.json
├── .env.example                 # daftar env contoh; .env asli di-.gitignore
├── .gitignore                   # .env, node_modules/, data/*.db, backup/, preview/
├── ecosystem.config.cjs         # pm2 (bot + contoh worker opsional)
├── systemd/
│   ├── bot.service
│   └── rust-worker.service
├── egg-telgaram-store.json      # Egg Pterodactyl khusus AkszynBotVII (Node.js 22, auto update)
├── scripts/
│   ├── preview-receipt.js       # render contoh struk gambar -> preview/struk-contoh.png
│   ├── migrate-legacy.js        # migrasi data bot lama (JSON) ke SQLite
│   └── smoke.js                 # uji asap alur inti (DB, order, saldo, refund)
├── data/                        # bot.db (SQLite) + backups/ (sementara)
├── preview/struk-contoh.png     # contoh hasil render struk gambar
├── src/
│   ├── bot.js                   # entry point: bot, router, cron sweep, shutdown rapi
│   ├── index.js                 # alias lama -> memuat bot.js
│   ├── config.js                # semua env + validasi + masker secret
│   ├── webhook.js               # server Express: /health, webhook SekaliPay, callback QRIS, webhook Telegram
│   ├── api/
│   │   ├── client.js            # klien HTTP SekaliPay (X-APIKEY)
│   │   └── errors.js            # pemetaan error provider -> pesan ramah
│   ├── db/
│   │   ├── index.js             # buka SQLite (WAL, foreign_keys, busy_timeout), runner migrasi, backup
│   │   ├── migrate.js           # CLI migrasi: node src/db/migrate.js
│   │   ├── migrations/
│   │   │   ├── 001_init.sql     # users, categories, services, orders, topups, balance_transactions, admin_logs, deposit_*
│   │   │   ├── 002_provider.sql # provider_jobs, provider_events, deposit_snapshots, worker_heartbeat
│   │   │   └── 003_optional.sql # broadcasts, vouchers, referrals, faq_entries, ai_chat_logs, receipts, verify_passes...
│   │   ├── users.js  balance.js  catalog.js  orders.js  deposit.js  provider.js  settings.js  adminLog.js
│   ├── services/
│   │   ├── resellerApi.js       # retry exponential backoff + timeout + idempotency key
│   │   ├── catalog.js           # sync katalog -> SQLite, markup persen, filter & pencarian
│   │   ├── orders.js            # checkout, bayar saldo, transfer manual, proses provider, complete/fail/refund/retry, refund_balance
│   │   ├── deposit.js           # snapshot deposit, hold/commit/release modal, alert DEPOSIT_MIN_ALERT
│   │   ├── topup.js             # isi saldo manual (nominal unik, TTL, konfirmasi admin, bonus)
│   │   ├── receipt.js           # STRUK GAMBAR (canvas) + fallback teks blockquote + tombol URL + arsip channel
│   │   ├── backup.js            # backup SQLite -> integrity_check -> (zip berpassword) -> channel -> rotasi
│   │   ├── notify.js            # notifikasi grup admin & user
│   │   ├── broadcast.js         # broadcast anti-flood (±30 dtk / 20 pesan) + terjadwal
│   │   ├── voucher.js  referral.js  leaderboard.js  theme.js  verify.js
│   │   ├── faq.js  assistant.js # asisten AI opsional + fallback FAQ keyword (nol biaya)
│   │   ├── settings.js          # pengaturan toko/tampilan yang bisa diubah dari panel
│   │   ├── qris.js              # helper gambar QRIS
│   │   └── gateway/qris.js      # isi saldo otomatis QRIS (opsional) + verifikasi callback
│   ├── keyboards/               # mainMenu, catalog, order, balance, admin, referral, aiChat, leaderboard, verify, lang
│   ├── scenes/                  # buyWizard, topupSaldo, adminBalance, adminConfirmTopup
│   ├── handlers/                # start, menu, search, catalog, order, balance, nokos, panduan, id, cancel,
│   │                            # referral, review, aiChat, leaderboard, lang, verify
│   │   └── admin/               # dashboard, catalogAdmin, lookAdmin, connectionAdmin, usersAdmin, reportAdmin,
│   │                            # broadcastAdmin, assistantAdmin, receiptAdmin, verifyAdmin
│   ├── ui/                      # format.js (rupiah/HTML/status), messages.js (ID/EN), respond.js
│   └── middlewares/             # session.js, adminGuard.js, rateLimit.js
└── rust-worker/                 # OPSIONAL (default mati): Cargo.toml, src/*.rs, README.md
```

---

## 2. Mulai cepat

```bash
npm install                 # pasang dependensi dari lockfile
cp .env.example .env        # isi BOT_TOKEN, SEKALIPAY_API_KEY, ADMIN_IDS, OWNER_IDS, ADMIN_GROUP_ID
node src/db/migrate.js      # opsional: jalankan migrasi saja (bot juga menjalankannya saat start)
npm start                   # node src/bot.js
curl http://127.0.0.1:3000/health
```

`.env` wajib diisi minimal:

| Env | Keterangan |
|---|---|
| `BOT_TOKEN` | token dari @BotFather |
| `SEKALIPAY_API_KEY` | API key reseller SekaliPay (whitelist IP server di dashboard SekaliPay) |
| `ADMIN_IDS` / `OWNER_IDS` | Telegram user ID admin (owner = hak penuh) |
| `ADMIN_GROUP_ID` | grup privat untuk notifikasi order, konfirmasi saldo, alert deposit/backup |
| `BACKUP_CHANNEL_ID` | channel privat arsip backup `.db` (disarankan) |
| `SEKALIPAY_WEBHOOK_SECRET` | untuk verifikasi webhook SekaliPay |

Bila env wajib kosong, `config.js` menampilkan pesan jelas dan proses berhenti saat boot.
`DRY_RUN=true` membuat order tidak dikirim ke provider (ditandai processing lalu completed)
untuk uji alur tanpa transaksi asli.

Perintah bot (menu Telegram): `/start`, `/menu`, `/search`, `/nokos`, `/panduan`, `/saldo`,
`/riwayat`, `/id`, `/cancel`. `/addsaldo` **tidak** muncul di menu; hanya jalan bila admin
mengetik manual: `/addsaldo <userId|username> <nominal> [catatan]`.

---

## 3. Model deposit SekaliPay + markup

- SekaliPay adalah **sumber barang** dengan deposit modal milik owner. Harga modal
  (`cost_amount`) **tidak pernah** ditampilkan ke user maupun dikirim ke LLM.
- Tiap layanan menyimpan `provider_code`, `cost_amount`, `markup_mode` (`percent`),
  `markup_value` (persen), dan `sell_amount`:
  - `percent` → `cost_amount × (1 + markup_value/100)`, dibulatkan ke rupiah terdekat
    (contoh modal Rp7.000, markup 10% → jual Rp7.700). Markup diatur admin dari menu
    Katalog & Harga atau pengaturan `.env` (`MARKUP_VALUE`).
- `orders` menyimpan `sell_amount`, `cost_amount`, dan `profit = sell_amount − cost_amount`.
  **Profit dihitung hanya saat order `completed`.**
- **HOLD modal**: saat order dikirim, `cost_amount` direservasi (`deposit_holds` status
  `reserved`). Saat `completed` → `committed` (menjadi modal). Saat `failed` / direfund /
  dibatalkan / kedaluwarsa → `released`. Modal tidak pernah dipotong permanen sebelum
  provider mengonfirmasi selesai.
- Sebelum submit dicek saldo deposit tersedia (`snapshot − reserved`). Bila tidak cukup,
  layanan ditandai `deposit_low` (tidak tersedia) dan admin diberi tahu. Snapshot deposit
  masuk `deposit_logs` (dan `deposit_snapshots`) juga di mode Node.
- `DEPOSIT_MIN_ALERT`: alert otomatis ke `ADMIN_GROUP_ID` sekali per penurunan saat
  snapshot < ambang (tidak spam).
- Jalur Node memakai `PROVIDER_TIMEOUT_SECS`, `MAX_RETRIES` dengan exponential backoff,
  idempotency key (`ref_id = kode order`) yang sama dengan jalur Rust.
- Laporan admin: omzet, modal, laba, total user, order terbaru, sisa deposit provider.

---

## 4. Saldo user opsional + refund

- Saldo **bukan syarat belanja**. Tombol `💳 Bayar dengan Saldo` hanya tampil bila saldo
  cukup; di sampingnya selalu ada `💸 Transfer Manual`.
- Setiap perubahan saldo tercatat di `balance_transactions` dengan tipe: `topup`,
  `topup_manual`, `topup_auto`, `deduct`, `admin_add`, `admin_reduce`, `refund_balance`,
  `refund_manual`, `bonus`, `referral_commission`, `voucher_credit`.
- Potong/tambah saldo selalu atomik dalam satu transaksi DB (`users.balance CHECK >= 0`,
  cek + potong sekaligus) dan idempoten per order/topup.
- **Isi saldo manual**: pilih/preset nominal atau ketik nominal → instruksi transfer dengan
  **nominal unik** (mis. Rp52.127 dari Rp52.000) → `✅ Saya Sudah Transfer` / `📎 Bukti` /
  `❌ Batal` → status `waiting_manual` → admin `✅ Konfirmasi Masuk` / `❌ Tolak` → saldo
  bertambah hanya setelah konfirmasi admin. Kedaluwarsa setelah `TOPUP_TTL_HOURS`.
- **Isi saldo otomatis** (opsional): hanya aktif bila `PAYMENT_AUTO_ENABLED=true` dan
  `SEKALIPAY_API_KEY` terisi (QRIS memakai API key SekaliPay yang sama, tanpa key tambahan);
  selain itu tombol disembunyikan. Callback `POST /payment/qris/callback` wajib signature
  HMAC-SHA256 valid (`X-Signature`).
- **Order gagal** dari provider: admin melihat `💼 Mutasi ke Saldo`, `🔁 Coba Ulang`,
  `❌ Tutup Order`, dan di detail order juga `↩️ Refund Manual`.
  - Mutasi ke saldo: `users.balance += sell_amount`, tipe `refund_balance`, status
    `refunded_to_balance`; tidak menambah laba.
  - Refund manual: status `refunded_manual`; tidak menambah laba dan tidak mengubah modal.
  - Coba ulang tidak memotong saldo user kedua kali.
- `/saldo` menampilkan saldo + 5 mutasi terakhir dalam blockquote.

---

## 5. Struk digital bergambar (gaya Canva)

`RECEIPT_IMAGE_ENABLED=true` mengaktifkan struk **gambar PNG 1080×1350** yang dirender
terpusat dari templat di `src/services/receipt.js` memakai `@napi-rs/canvas` + font Inter:

- Latar ungu/biru gelap dengan glow, kartu putih membulat.
- Header: logo (default koin emas petir, atau logo unggahan admin), nama toko, tagline.
- Judul **BUKTI PEMESANAN**, nomor & tanggal (`No. #1024 · 15 Des 2026 · 14.32 WIB`).
- Baris: Layanan, Tujuan, Qty, Metode Bayar + badge status hijau (`✓ SELESAI`).
- **Total Dibayar** (harga jual) dan footer: teks terima kasih, `Bot: @username`,
  `Channel: @namachannel` (dan grup kedua bila diatur).
- Diatur admin dari **Panel → Tampilan Toko → 🧾 Struk Digital**: logo, warna tema,
  teks footer, tagline, pratinjau, sembunyikan tombol Beli di arsip.
- Setelah order `completed`: foto struk dikirim ke user dan satu salinan diarsipkan ke
  `BACKUP_CHANNEL_ID`; `orders.receipt_file_id` + tabel `receipts` menyimpan `file_id`.
- Tombol URL di bawah struk (aktif bila `RECEIPT_BUTTONS_ENABLED=true`):
  `🛒 Beli di Sini` → `https://t.me/<BOT_USERNAME>?start=buy_<serviceId>`,
  `📢 Join Channel` → `JOIN_1_URL`, `👥 Join Kedua` → `JOIN_2_URL`. Memakai URL button
  (bukan callback) agar aman saat struk diteruskan.
- Bila render gagal/library tidak tersedia → otomatis **fallback struk teks blockquote**.
- Pratinjau lokal tanpa bot: `npm run receipt:preview` → `preview/struk-contoh.png`.

Untuk memakai struk gambar di Telegram, `@napi-rs/canvas` butuh font; paket
`@fontsource/inter` sudah menjadi dependensi sehingga font selalu tersedia.

---

## 6. Panel admin & hak berlapis

Buka `/admin` atau tombol `⚙️ Panel Admin` (hanya untuk `ADMIN_IDS`/`OWNER_IDS`/`OPERATOR_IDS`).

- **Owner** (`OWNER_IDS`): markup, API, hapus data, lihat modal/laba, ekspor CSV.
- **Operator** (`OPERATOR_IDS`): konfirmasi saldo, kelola order, broadcast. Tombol owner
  disembunyikan dari operator.
- **ADMIN_IDS** gabungan untuk masuk panel dasar.

Dashboard: `🛒 Katalog & Harga`, `👥 Pengguna & Saldo`, `🎨 Tampilan Toko`,
`🔌 Koneksi API`, `📊 Laporan`, `🏠 Menu Utama` (maks 2 tombol per baris; tiap submenu
punya `◀️ Kembali`; tiap layar diawali ringkasan blockquote).

- **Katalog & Harga**: Sync Katalog, Tes API, Stok Habis, Daftar Item (aktif/nonaktif),
  Markup harga dalam persen, Tambah/Hapus katalog manual. Info sync terakhir & jumlah aktif/nonaktif.
- **Pengguna & Saldo**: Cari user, Tambah/Kurangi saldo (visual + `/addsaldo`), Mutasi,
  Daftar user, Antrean isi saldo manual (konfirmasi/tolak + lihat bukti), Antrean order gagal
  (mutasi saldo / retry / tutup / detail), Broadcast (target semua / aktif 30 hari / pemilik
  saldo / channel, header `📢 Broadcast dari @username`, tambah channel di pratinjau, jeda
  anti-flood, terjadwal, riwayat; bot harus jadi admin di channel).
- **Tampilan Toko**: nama toko, teks banner, on/off banner, foto menu, tentang, pengumuman,
  kontak bantuan, info transfer, Struk Digital, Asisten & FAQ.
- **Koneksi API**: status API key/secret (dimasker, hanya dari `.env`), URL publik, mode
  polling/webhook, DRY_RUN, deposit, status heartbeat worker, info backup, verifikasi user,
  `♻️ Kembalikan ke .env`.
- **Laporan**: Omzet, Modal, Laba (owner), total user, order terbaru, sisa deposit, filter
  hari/7 hari/30 hari, produk terlaris, ringkasan order gagal, ekspor CSV (owner), audit log.
  Laporan harian otomatis ke grup admin pada `JAM_LAPORAN` (TZ `Asia/Jakarta`).
- **Audit**: semua aksi admin (konfirmasi/tolak saldo, ubah markup, refund, broadcast,
  retry, ubah pengaturan) tercatat di `admin_logs` (adminId, aksi, target, catatan, waktu).
- Tombol admin diproses sekali (answerCbQuery lalu diedit/dinonaktifkan); idempoten.

Command admin manual: `/addsaldo`, `/admin`.

---

## 7. Backup SQLite & restore

`.env` terkait: `ADMIN_GROUP_ID`, `BACKUP_CHANNEL_ID`, `BACKUP_ENABLED=true`,
`BACKUP_CRON=0 3 * * *`, `BACKUP_KEEP_LAST=14`, `DB_PATH=data/bot.db`,
`BACKUP_ENCRYPT_PASSWORD` (opsional).

`services/backup.js`:

1. `db.backup()` ke file sementara di `data/backups/`.
2. Cek `PRAGMA integrity_check` (DB asli + file backup). Bila gagal: **tidak upload**,
   kirim alert ke grup admin.
3. Bila `BACKUP_ENCRYPT_PASSWORD` terisi: arsipkan dengan `zip -P` (atau `7z` berpassword)
   sebelum dikirim. Bila alat zip tidak ada, backup dibatalkan (tidak pernah upload polos).
4. Kirim `sendDocument` ke `BACKUP_CHANNEL_ID`; caption memuat tanggal + jumlah user/order.
   **Hanya file DB** — `.env` dan secret tidak pernah ikut.
5. Rotasi: simpan `BACKUP_KEEP_LAST` backup terbaru, hapus pesan lama.

**Restore**:

1. Unduh file backup terbaru dari channel arsip (`.db` atau `.zip`).
2. Bila `.zip` berpassword: `unzip -P 'PASSWORD' bot-YYYYMMDD-HHMM.zip -d restore/`
   (atau `7z x -pPASSWORD file.zip`).
3. Hentikan bot (`pm2 stop bot` / `systemctl stop bot`).
4. Ganti `DB_PATH` (default `data/bot.db`) dengan file hasil restore; hapus
   `data/bot.db-wal` dan `data/bot.db-shm` lama bila ada.
5. Jalankan ulang bot. Migrasi pending berjalan otomatis saat start.

Cron memakai timezone eksplisit `Asia/Jakarta`.

---

## 8. Deployment

| Lingkungan | Kegunaan | Perintah inti |
|---|---|---|
| **Termux** (Android) | Uji coba di HP | `pkg install nodejs git sqlite` → `npm install` → `node src/bot.js` (tmux) |
| **VPS Ubuntu/Debian** | Produksi 24 jam | `pm2 start ecosystem.config.cjs` / `systemd/bot.service`; cron backup |
| **Pterodactyl** | Hosting panel, restart otomatis | Egg `egg-telgaram-store.json`, startup `node src/bot.js` |

Catatan umum:
- `better-sqlite3` adalah **modul native** (opsional) dan dipasang lewat
  `optionalDependencies`. Di VPS pasang `build-essential python3 make g++` sebelum
  `npm install`. Bila modul native gagal dimuat (mis. Termux/Android ARM64), bot otomatis
  memakai `node:sqlite` bawaan Node 22.13+ (tanpa flag; backup butuh Node 22.16+) tanpa perlu
  kompilasi. Pada Node lebih lama bot tetap butuh `better-sqlite3`.
- Long polling tidak memerlukan port terbuka. Webhook hanya dipakai bila `WEBHOOK_URL` diisi
  dan reverse proxy TLS siap.
- Semua cron memakai `TZ=Asia/Jakarta`.

### A. Termux (uji coba)

```bash
pkg update && pkg upgrade
pkg install nodejs git sqlite python make clang tmux
git clone <repo> telgaram && cd telgaram
# atau ekstrak zip ke folder home Termux (JANGAN di /sdcard atau /storage/emulated/0)
# contoh: cp -r /storage/emulated/0/Download/AkszynBotVII-main ~/Bott && cd ~/Bott
npm install
cp .env.example .env && nano .env
node src/bot.js
```

Agar tetap jalan: `tmux new -s bot` → jalankan bot → detach `Ctrl+B D` → kembali dengan
`tmux attach -t bot`. Backup cron ke channel tetap berfungsi selama proses hidup. Matikan
optimasi baterai untuk Termux. **Termux bukan host produksi utama** karena HP bisa mati/offline.

### B. VPS Ubuntu/Debian

```bash
sudo apt update && sudo apt install -y git curl build-essential python3 make g++
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
sudo mkdir -p /opt/telgaram && sudo chown $USER /opt/telgaram
git clone <repo> /opt/telgaram && cd /opt/telgaram
npm ci --omit=dev
cp .env.example .env && nano .env      # DB_PATH=/opt/telgaram/data/bot.db (absolut)
node src/db/migrate.js
```

PM2:

```bash
sudo npm i -g pm2
pm2 start ecosystem.config.cjs
pm2 save && pm2 startup
```

Systemd: salin `systemd/bot.service` ke `/etc/systemd/system/`, sesuaikan
`WorkingDirectory`/`ExecStart`, lalu `sudo systemctl enable --now bot`.

Rust worker opsional: `cd rust-worker && cargo build --release`, lalu pakai
`systemd/rust-worker.service` (memakai `DB_PATH` yang sama).

### C. Pterodactyl

1. Admin panel → Nests → Import Egg → pilih `egg-telgaram-store.json`.
2. Buat server dengan egg **AkszynBotVII - Telgaram Store**, image Node.js 22.
3. Isi variabel egg (`BOT_TOKEN`, `SEKALIPAY_API_KEY`, `ADMIN_IDS`, `OWNER_IDS`,
   `ADMIN_GROUP_ID`, `BACKUP_CHANNEL_ID`, `DB_PATH`, `DRY_RUN`, ...). Variabel ini langsung
   menjadi environment variable, `.env` tidak wajib.
4. Biarkan `AUTO_UPDATE=1` (default; `true` juga diterima) dan `BRANCH=main`. Setiap server start, egg menarik
   kode terbaru dari `GIT_ADDRESS` (`git fetch` lalu reset ke branch), lalu memasang ulang
   dependensi bila `package-lock.json` berubah. Folder `data/` dan file `.env` tidak disentuh.
   Bila Git gagal dihubungi, bot tetap start dengan versi yang ada. Bila folder `.git` tidak
   ada (upload manual), pembaruan dilewati. Bila pemasangan dependensi gagal, bot tetap
   mencoba start dan pemasangan diulang otomatis saat server restart berikutnya.
5. Start server; panel menganggap siap saat log memuat `[server]`.
6. Ingin update terpasang tanpa restart manual? Tambahkan scheduled task **Restart Server**
   di panel (mis. tiap hari). Auto update berjalan setiap server start.
7. Bila tidak memakai Git, unggah file bot lewat File Manager/FTP ke folder server.
8. Simpan SQLite di volume persisten (`DB_PATH`, default `data/bot.db`). Pakai long polling.
9. Backup tetap lewat node-cron ke channel. Worker Rust opsional hanya bila panel mendukung
   egg yang sesuai; jika tidak, jalankan di VPS.
10. Bila status server **Unavailable** (panel Pterodactyl v2) atau gagal install di panel
    lama: skrip instalasi egg gagal. Cek log di node
    `/var/log/pterodactyl/install/<uuid-server>.log`. Di panel v2, server dengan status
    install gagal tidak bisa diperbaiki; hapus server itu lalu buat ulang dengan egg terbaru
    dari `main`. Egg memakai container instalasi `ghcr.io/pterodactyl/installers:debian`
    (entrypoint `bash`); image `:alpine` tidak punya `bash`.

### Webhook Telegram + Nginx + TLS (opsional)

Bila `WEBHOOK_URL=https://bot.domain.com` diisi, bot memanggil `setWebhook` dengan path
rahasia (`/telegram/webhook/<hash secret>`) dan header `secret_token` bila `WEBHOOK_SECRET`
diisi; long polling dimatikan otomatis. Server menutup koneksi dengan rapi saat SIGTERM.

```nginx
server {
  listen 443 ssl;
  server_name bot.domain.com;
  ssl_certificate     /etc/letsencrypt/live/bot.domain.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/bot.domain.com/privkey.pem;
  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto https;
  }
}
```

Daftarkan callback SekaliPay ke `https://bot.domain.com/sekalipay/webhook` dan QRIS ke
`https://bot.domain.com/payment/qris/callback`. Callback ini opsional untuk topup saldo QRIS:
status topup tetap dicek otomatis tiap 60 detik lewat `GET /v1/trx/:ref`.

---

## 9. Troubleshooting

| Masalah | Penyebab & solusi |
|---|---|
| `401 Unauthorized` saat polling | `BOT_TOKEN` salah/kedaluwarsa. Ambil ulang dari @BotFather, restart. |
| `409 Conflict` / `terminated by other getUpdates request` | Bot lain memakai token yang sama, atau webhook aktif saat polling. Hentikan instance lain; bila `WEBHOOK_URL` kosong jalankan `deleteWebhook` (`https://api.telegram.org/bot<TOKEN>/deleteWebhook`). |
| `setWebhook` gagal / webhook tidak masuk | `WEBHOOK_URL` harus HTTPS, reverse proxy benar, `PUBLIC_URL`/domain bisa diakses. Konflik `getUpdates` vs `setWebhook`: pilih salah satu (`WEBHOOK_URL` kosong = polling). |
| `429 Too Many Requests` / `flood control` | Bot terlalu cepat. Rate limit klik/pesan aktif; broadcast memakai jeda ±30 dtk per 20 pesan. Kurangi broadcast atau tunggu. |
| `SQLITE_BUSY` / `database is locked` | Pastikan hanya satu proses bot + worker memakai `DB_PATH` sama; WAL + `busy_timeout=5000` sudah aktif. Jangan edit DB dengan alat lain saat bot berjalan. |
| `better-sqlite3` gagal build / `Cannot find module ... better_sqlite3.node` | Bot otomatis memakai `node:sqlite` bila Node >= 22.13 (backup butuh Node 22.16+); pastikan `node -v` lalu jalankan ulang. Bila ingin tetap memakai modul native: `pkg install python make clang && npm rebuild better-sqlite3`. Di VPS: `apt install build-essential python3 make g++` lalu `npm rebuild better-sqlite3`. Paksa mode bawaan dengan `SQLITE_DRIVER=node`. |
| `EACCES: permission denied, symlink` saat `npm install` | Proyek berada di penyimpanan bersama (`/sdcard`, `/storage/emulated/0`). Salin proyek ke home Termux (`~/`) lalu `npm install` di sana. |
| `INVALID_IP=...` di log | IP publik belum di-whitelist di dashboard SekaliPay. Tambahkan IP yang tertulis di log (menu Whitelist IP). IP seluler bisa berubah; bila sering berubah, pakai VPS dengan IP tetap. |
| Katalog kosong / `INVALID_API_KEY` / `INVALID_IP` | Isi `SEKALIPAY_API_KEY`, whitelist IP publik server di dashboard SekaliPay, lalu Panel → Katalog → Sync Katalog. Cek `/health` (`catalog.variants` > 0). |
| Order gagal "Deposit tidak cukup" | Isi deposit SekaliPay, lalu Sync Katalog (layanan `deposit_low` kembali aktif). |
| Struk gambar tidak terkirim | Cek `RECEIPT_IMAGE_ENABLED=true`; bila render gagal bot otomatis kirim struk teks. Pratinjau dari Panel → Tampilan → Struk Digital. |
| Restore database | Lihat bagian 7 (Backup & restore). |

---

## 10. Fitur opsional (default mati)

Aktifkan lewat env; bila kosong/nonaktif, tombol, menu, dan fitur disembunyikan tanpa
mengubah alur inti.

- `REFERRAL_ENABLED`: deep link `/start ref_<telegramId>`, tabel `referrals`, komisi
  `REFERRAL_COMMISSION_PERCENT` dari omzet order selesai (`referral_commission`), menu `👤 Referral`.
- `VOUCHER_ENABLED`: kode diskon flat/percent dengan batas pemakaian & kedaluwarsa
  (`vouchers`, `voucher_redemptions`), diterapkan di checkout (`🎟️ Pakai Voucher`).
- `TOPUP_BONUS_ENABLED`: bonus persen isi saldo (`topup_bonus_percent`, `topup_bonus_min`,
  `topup_bonus_max` di settings), dicatat tipe `bonus`.
- `REVIEW_ENABLED`: tombol rating bintang setelah order completed (`reviews`).
- `MAINTENANCE_MODE`: banner global, checkout dinonaktifkan, panel admin tetap jalan.
- `LEADERBOARD_ENABLED`: 10 pembeli & 10 referrer teratas, cache harian di settings,
  privasi nama bisa diatur (`leaderboard_privacy=1`).
- `PROVIDER_FAILOVER_ENABLED`: bila `true` dan provider utama gagal setelah `MAX_RETRIES`
  (error jaringan/5xx/rate limit, atau penolakan provider seperti stok habis/item tidak
  ditemukan), order otomatis dikirim ke `fallback_provider_code` item tersebut memakai
  ref `\<kode\>-F`. Bot mencatat `orders.fallback_used = 1`, mengganti `cost_amount` ke
  `fallback_cost_amount × qty` (dipakai untuk hitung laba dan hold modal), menulis
  `provider_jobs` kedua, mencatat `admin_logs` (`order_failover`), dan mengirim notifikasi
  ke admin (modal utama vs cadangan, laba). Error input user (mis. `REQUIRED_FIELD_MISSING`)
  tidak di-failover. Harga jual tetap dari katalog. Atur kode & modal fallback per item di
  Panel → Katalog → Daftar Item → 🔁 Atur Fallback (`kode modal`, atau `off`). Pada mode
  `USE_RUST_WORKER=true`, failover belum dijalankan worker Rust (jalur Node nonaktif).
- `MENU_THEME_ENABLED`: banner foto menu, ikon kategori dari DB.
- `LANG_TOGGLE_ENABLED`: command `/lang` + tombol `🌏 Bahasa` (Indonesia, English, Basa Jawa, Basa Sunda, Bahasa Ambon/Maluku, Melayu Maluku Utara; default `id`). Terjemahan daerah bersifat awal dan perlu diperiksa penutur asli.
- `VERIFY_ENABLED`: user baru wajib captcha angka sederhana + join 2 channel/grup
  (`JOIN_1_ID/URL`, `JOIN_2_ID/URL`, bisa diubah admin di Panel → Koneksi API → Verifikasi
  User), cek `getChatMember`, whitelist admin, tercatat di `verify_passes`.

### Chat AI asisten — Google AI Studio (`AI_ASSISTANT_ENABLED=true` default)

- Provider default `AI_PROVIDER=gemini` memakai Google AI Studio (Gemini API,
  `generativelanguage.googleapis.com`; API key dikirim lewat header `x-goog-api-key`).
- Ambil API key gratis di https://aistudio.google.com/api-keys lalu isi `AI_API_KEY` di `.env`
  atau panel admin (Asisten AI → API key AI). Tanpa API key, tidak ada panggilan LLM: tombol/menu
  asisten disembunyikan dan bot memakai FAQ rule-based (`faq_entries`) di `/panduan`.
- `AI_MODEL` kosong = model default mengikuti `AI_PROVIDER` (`gemini` →
  `gemini-3.5-flash-lite`, `groq` → `llama-3.3-70b-versatile`, `openrouter` →
  `meta-llama/llama-3.3-70b-instruct:free`, `openai` → `gpt-4o-mini`, `anthropic` →
  `claude-3-5-haiku-latest`). Model Gemini lain yang didukung Google bisa dipakai, contoh
  `gemini-3.8-flash` atau `gemini-3.1-flash-lite`. Nama model Gemini 2.0 yang sudah dimatikan
  (`gemini-2.0-flash`, `gemini-2.0-flash-lite`) otomatis dipetakan ke `gemini-3.5-flash-lite`.
- `AI_THINKING_LEVEL` (default `auto`): mengatur `thinkingConfig.thinkingLevel` untuk model
  Gemini 3 ke atas, karena token thinking ikut dihitung dalam `AI_MAX_TOKENS` sehingga model
  selain `gemini-3.5-flash-lite` bisa mengembalikan jawaban kosong. `auto` memilih level paling
  hemat yang didukung model (`minimal` bila didukung, `low` untuk model yang tidak menerima
  `minimal` seperti `gemini-3.8-flash`, lalu `high` untuk model image). Pilihan manual:
  `minimal`, `low`, `medium`, `high`; bila level itu tidak didukung model, bot memakai level
  yang didukung agar tidak error. Model Gemini 2.x tidak dikirimi `thinkingConfig`.
- Kuota free tier berbeda per model dan proyek; cek batas aktif di Google AI Studio. Bila kuota
  habis atau API error, bot kembali ke FAQ. Di tier gratis, data yang dikirim dapat dipakai
  Google untuk memperbaiki produk; pakai tier berbayar bila tidak diinginkan.
- Context yang boleh dikirim ke LLM: daftar layanan aktif + **harga jual**, status order
  terakhir milik user, saldo user, pengumuman, kontak bantuan, FAQ, dan `panduan_bot`
  (menu utama, perintah `/start /menu /panduan /saldo /riwayat /order /search /nokos /cancel /id`,
  langkah beli, isi saldo manual/otomatis, cek order, serta fitur aktif saja seperti `/lang`,
  referral `/ref`, voucher, `/spin`, leaderboard, verifikasi user baru). Asisten menjawab
  pertanyaan tentang cara memakai bot memakai panduan ini dan tidak mengarang fitur.
  **Modal, profit, deposit, API key, secret tidak pernah disertakan.**
- Batas topik toko; di luar topik diarahkan ke kontak bantuan. AI tidak memutuskan refund,
  tidak mengubah saldo/harga, tidak meminta OTP/password.
- Alur: tombol `💬 Tanya Asisten` + `/ai` → pertanyaan → jawaban HTML ringkas + tombol
  `✏️ Tanya Lagi`, `👍/👎` rating, `🏠 Menu Utama`. `TEXT_AI_FALLBACK=true` membuat pesan
  bebas non-command juga dijawab asisten (default false).
- Fallback: API error/timeout/kuota habis → FAQ keyword; jika tidak cocok → templat standar
  + kontak admin. Error mentah tidak ditampilkan ke user.
- Rate limit `AI_RATE_LIMIT_SECS`, riwayat `AI_HISTORY_MESSAGES`, output `AI_MAX_TOKENS`,
  semua percakapan tercatat di `ai_chat_logs` beserta rating.
- Panel admin: kelola `faq_entries`, lihat log chat & rating, balas manual, lihat pertanyaan
  belum terjawab. API key hanya di `.env`.
- **Mode gratis** (`AI_FREE_MODE=true`): `AI_PROVIDER=gemini|groq|openrouter|openai|anthropic`.
  Default `gemini` = Google AI Studio (free tier). Alternatif gratis: console.groq.com,
  openrouter.ai (model `:free`). Kuota gratis bervariasi; bila habis bot otomatis kembali ke
  FAQ tanpa biaya. Tidak ada biaya wajib.

### Panel SMM Pusat Panel (`SMM_PANEL_ENABLED=false` default)

Integrasi API Pusat Panel SMM (`POST SMM_PANEL_API_URL`, `application/x-www-form-urlencoded`,
wajib `api_key` dan `secret_key`). Kunci API bisa diisi di `.env` atau di Panel Admin →
Pengaturan .env → Panel SMM (nilai rahasia hanya bisa diubah OWNER; selalu disamarkan).
Tidak ada retry otomatis untuk order agar order tidak ganda. Respons mentah, API key, dan
secret key tidak pernah ditampilkan ke chat.

- Perintah panel: `/panel` (menu), `/panelsaldo` (profil & saldo panel), `/layanan [kategori]`,
  `/smmorder <service_id> <target> <quantity>`, `/orderkomentar <service_id> <target> <username> <komentar>`,
  `/status <order_id>`, `/refill <order_id>`, `/refillmassal <id1,id2,...>`, `/smmcancel <order_id>`,
  `/cancelmassal <id1,id2,...>`, `/refillstatus <refill_id>`, `/refillstatusmassal <id1,id2,...>`,
  `/batal` (batalkan wizard). Alias `smm*` dan `saldopanel` juga tersedia.
- Perintah yang sudah dipakai bot toko tidak diubah: `/menu` (menu utama), `/saldo` (saldo user),
  `/order` (detail order), `/cancel` (batalkan alur). Perintah panel memakai nama terpisah di atas.
- Jika argumen order kurang, bot menjalankan wizard interaktif (`/smmorder` atau `/orderkomentar`).
  Wizard disimpan di session in-memory dan dibatalkan dengan `/batal` atau `/cancel`.
- ID massal dipisahkan koma, spasi dan ID kosong dibuang, maksimal 100 ID unik; lebih dari itu
  ditolak sebelum memanggil API. Quantity harus angka positif. Komentar custom boleh berisi baris baru.
- Setiap order panel yang berhasil disimpan ke tabel `smm_panel_orders` (`panel_order_id`, layanan,
  target, jumlah, komentar, charge, status panel terakhir, `service_name`, `total_paid`,
  `payment_status`) untuk pelacakan.
- **Pembayaran saldo user** (`SMM_PANEL_PAYMENT_ENABLED=true` default): sebelum order dikirim, bot
  menampilkan ringkasan dan tombol `✅ Bayar & Order`. Saldo dipotong atomik saat tombol ditekan.
  Bila saldo kurang, order tidak dikirim. Bila panel menolak atau gagal, saldo otomatis dikembalikan
  (`refund_balance`). Untuk mode uji admin tanpa potong saldo, set `SMM_PANEL_PAYMENT_ENABLED=false`.
- **Pembayaran otomatis QRIS** (tampil bila `PAYMENT_AUTO_ENABLED=true` dan `SEKALIPAY_API_KEY` terisi):
  tombol `💳 Bayar Otomatis (QRIS)` membuat tagihan QRIS SekaliPay sebesar total order lewat
  `POST /v1/balance` (ref `SMM-...`, disimpan di tabel `smm_auto_payments`). Setelah pembayaran
  terverifikasi (webhook, callback QRIS, atau polling 25 detik), order Jasa sosmed dijalankan
  otomatis (klaim atomik, tanpa order ganda) dan hasilnya dikirim ke chat user. Bila panel
  menolak atau gagal, dana dikembalikan ke saldo user (`refund_balance`) dan admin diberi tahu.
  Tombol ini juga tampil saat saldo kurang, sehingga user bisa membayar order tanpa isi saldo dulu.
- **Isi saldo otomatis dari menu Jasa sosmed**: tombol `⚡ Isi Saldo Otomatis` tampil di menu
  Jasa sosmed bila `PAYMENT_AUTO_ENABLED=true` dan `SEKALIPAY_API_KEY` terisi. User memilih channel
  SekaliPay, mengetik nominal, lalu membayar tagihan QRIS/VA. Saldo masuk otomatis dan bisa dipakai
  untuk order Jasa sosmed (termasuk order yang menunggu deposit).
- **Deposit saldo untuk order Jasa sosmed** (tampil saat saldo kurang, `SMM_PANEL_PAYMENT_ENABLED=true`):
  tombol `💰 Deposit Saldo & Bayar` menyimpan order di tabel `smm_pending_deposits` (`pending`), lalu
  user memilih deposit `⚡ Deposit Otomatis (QRIS)` (tagihan isi saldo SekaliPay, `bal:auto`) atau
  `➕ Deposit Manual (Transfer)` (nominal unik, konfirmasi admin). Setelah saldo masuk lewat topup
  otomatis, konfirmasi topup manual, atau tambah saldo admin, bot otomatis memotong saldo sebesar
  total order dan mengirim order ke panel (sekali saja, klaim atomik). Bila panel menolak, saldo
  dikembalikan (`refund_balance`). Order menunggu bisa dibatalkan lewat tombol `❌ Batalkan Order`
  (`smm:depx`); satu user hanya boleh punya satu order menunggu.
- Harga jual = `harga panel × jumlah ÷ SMM_PANEL_PRICE_UNIT × SMM_PANEL_CURRENCY_RATE ×
  (1 + SMM_PANEL_MARKUP_PERCENT/100)`, dibulatkan ke atas ke Rupiah. Default harga panel dianggap
  per 1000 jumlah, kurs 1 (sudah Rupiah), markup 0%. Jumlah divalidasi terhadap `min`/`max` layanan;
  untuk custom comments jumlah = banyak baris komentar.
- `SMM_PANEL_ADMIN_ONLY=true` (default): perintah panel hanya untuk admin/owner/operator. Bila
  `false`, semua user bisa memakai perintah panel dan membayar dengan saldo masing-masing.
- Nama action/field lama bisa diatur lewat `SMM_PANEL_ACTION_*` dan `SMM_PANEL_FIELD_*` (lihat
  `.env.example`), misalnya `SMM_PANEL_ACTION_REFILL=refillorder`,
  `SMM_PANEL_ACTION_REFILL_MASS=refillorders`, `SMM_PANEL_ACTION_CANCEL=cancelorder`,
  `SMM_PANEL_ACTION_CANCEL_MASS=cancelorders`, `SMM_PANEL_FIELD_ORDER_ID=orderID`.
- Rate limit: semua perintah panel dibatasi per user; pembuatan order dibatasi 3 percobaan per menit.

### Isi saldo otomatis QRIS (opsional)

`PAYMENT_AUTO_ENABLED=true` dan `SEKALIPAY_API_KEY` terisi. QRIS otomatis memakai API key
SekaliPay yang sama, jadi tidak perlu `QRIS_PROVIDER` atau `QRIS_API_KEY` lagi. Bila
`PAYMENT_AUTO_ENABLED` mati atau API key kosong, tombol `⚡ Isi Saldo Otomatis` tidak tampil.
Status topup saldo QRIS dicek otomatis tiap 60 detik lewat `GET /v1/trx/:ref` (seperti polling
order QRIS), jadi saldo tetap masuk walau webhook SekaliPay belum diatur. Webhook hanya
mempercepat proses. Syarat polling: `PAYMENT_AUTO_ENABLED=true`, `SEKALIPAY_API_KEY` terisi,
bot berjalan, dan provider melaporkan status `paid`/`completed`/`success`/`settled`.

### Rust worker opsional (`USE_RUST_WORKER=false` default)

Lihat `rust-worker/README.md`. Node memanggil provider langsung bila `false`. Bila `true`:
Node menulis `provider_jobs`, worker Rust mengklaim secara atomik, submit order, polling,
heartbeat; Node membaca hasil job untuk finalisasi order + laba + struk. **Saldo user tidak
pernah diubah Rust.** `RUST_BIND_ADDR` hanya untuk `GET /health` lokal worker. Bila
heartbeat worker mati, panel Koneksi API menampilkan peringatan.

---

## 11. Migrasi data bot lama

Bot lama menyimpan `data/users.json`, `data/orders.json`, `data/settings.json`. Sebelum bot
lama dimatikan:

```bash
node scripts/migrate-legacy.js data
```

Skrip memindahkan member → `users`, order lama → `orders` (status dipetakan, `payment_method='legacy'`,
catatan "Migrasi bot lama"), dan pengaturan (markup, nama toko, banner, tentang, pengumuman,
kontak) → `settings`. Aman diulang (user dicek per `telegram_id`, order per kode). Modal/laba
order lama tidak tersedia sehingga dicatat 0. Saldo rescue: tambahkan manual lewat panel
`➕ Tambah/Kurangi Saldo` bila perlu.

Skema memakai `src/db/migrations/NNN_*.sql` berurutan; versi yang sudah jalan dicatat di
`schema_migrations`; migrasi pending dijalankan otomatis saat bot start.

---

## 12. Keamanan & keandalan

- API key/secret hanya di `.env`; tidak dicetak penuh di log/panel (masker `••••1234`).
- Webhook provider wajib lolos verifikasi signature (sha256) sebelum diproses; log mentah
  di `provider_events`. Callback QRIS memverifikasi HMAC-SHA256.
- Idempotensi: callback (dedupe key), pembuatan order (`ref_id` unik + idempotency key),
  konfirmasi admin (status final dicek ulang), kredit saldo sekali per topup/order.
- Semua query memakai prepared statement berparameter; input user divalidasi & disanitasi
  (User ID, Zone ID, URL SMM, nominal, qty).
- Rate limit klik tombol & pesan per user; anti double-tap.
- `bot.catch` global + try/catch di handler; error tak terduga diteruskan ke `ADMIN_GROUP_ID`.
- SIGINT/SIGTERM menutup bot, server, cron, dan DB dengan rapi.
- Job sweep tiap 60 detik: order/topup unpaid lewat TTL → `expired` + lepas hold modal;
  polling status QRIS untuk topup saldo dan order `awaiting_payment`; broadcast terjadwal;
  polling status provider untuk order `processing`; finalisasi job Rust.
