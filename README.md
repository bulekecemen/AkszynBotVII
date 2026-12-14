# Telgaram Store Bot

Bot Telegram katalog + order untuk API Reseller SekaliPay.

Fitur: katalog 8 kategori, filter, pencarian, cek akun, isi saldo, pesanan, leaderboard,
alur auto/manual/h2h/SMM, tagihan pascabayar, lock stok, dan webhook bertanda tangan.

## Isi folder

```
src/api/          klien API + pesan error
src/services/     katalog, order, sesi, penyimpanan pesanan, notifikasi admin
src/bot/          menu, tampilan, alur percakapan, router
src/webhook.js    penerima callback SekaliPay
src/index.js      server Express + bot
egg-telgaram-store.json   egg Pterodactyl
```

## 1. Siapkan bot Telegram

1. Buka `@BotFather` → `/newbot` → salin token.
2. Kirim satu pesan ke bot Anda, lalu buka `https://api.telegram.org/bot<TOKEN>/getUpdates`
   untuk melihat `chat.id`. Simpan angka itu untuk `ADMIN_CHAT_ID`.

## 2. Isi `.env`

```bash
cp .env.example .env
```

| Variabel | Wajib | Keterangan |
|---|---|---|
| `BOT_TOKEN` | ya | Token dari BotFather |
| `SEKALIPAY_API_KEY` | ya | API key reseller (Dashboard SekaliPay → Settings/API) |
| `SEKALIPAY_WEBHOOK_SECRET` | ya | Secret dari `POST /v1/webhook/secret` |
| `ADMIN_CHAT_ID` | disarankan | Chat admin untuk notifikasi pesanan dan error |
| `PUBLIC_URL` | untuk webhook | URL publik server, mis. `https://toko.example.com` |
| `STORE_NAME` | tidak | Nama toko di pesan (default `Telgaram Store`) |
| `SEKALIPAY_BASE_URL` | tidak | Default `https://sekalipay.com/api` |
| `MARKUP_PERCENT` | tidak | Harga jual = harga API + persen ini (default `0`) |
| `PAGE_SIZE` | tidak | Item per halaman (default `8`, maks `10`) |
| `PORT` | tidak | Port server (default `3000`) |
| `CATALOG_SYNC_INTERVAL_MS` | tidak | Interval delta sync katalog (default `600000`) |
| `MERCHANT_API_KEY` | tidak | API key SekaliPay Merchant (payment gateway per order) |
| `MERCHANT_SECRET_KEY` | tidak | Secret key SekaliPay Merchant untuk verifikasi webhook |
| `MERCHANT_BASE_URL` | tidak | Default `https://sekalipay.com/api/v1/gateway` |

Jangan commit `.env`. File itu sudah ada di `.gitignore`.

## 3. Jalankan

```bash
npm install
npm start
```

Cek server: `curl http://127.0.0.1:3000/health`.
Bot memakai polling, jadi token saja sudah cukup untuk mencoba katalog.

## 4. Whitelist IP

SekaliPay menolak IP loopback, IP privat, dan CGNAT.

1. Cari IP publik server: `curl -s https://api.ipify.org`
2. Buka Dashboard SekaliPay → Settings/API → tambahkan IP itu.
3. Jalankan ulang bot, lalu cek `/health`: `catalog.variants` harus lebih dari 0.

Jika kosong, lihat log: `[catalog] sync gagal: INVALID_IP` berarti IP belum terdaftar.

## 5. Set webhook

Webhook butuh HTTPS. Untuk lokal, pakai tunnel (mis. Cloudflare Tunnel atau ngrok),
lalu isi `PUBLIC_URL` dengan URL HTTPS itu.

1. Ambil secret (hanya tampil sekali):
   ```bash
   curl -X POST https://sekalipay.com/api/v1/webhook/secret -H "X-APIKEY: API_KEY_ANDA"
   ```
   Simpan hasilnya ke `SEKALIPAY_WEBHOOK_SECRET`, lalu restart bot.
2. Daftarkan URL callback dari chat admin:
   ```
   /setwebhook https://domain-anda.com/sekalipay/webhook
   ```
   Atau lewat dashboard: callback URL `https://domain-anda.com/sekalipay/webhook`, webhook aktif.
3. Uji: `/webhooktest`. Anda akan menerima pesan `webhook.test` jika konfigurasi benar.

Pastikan port server bisa diakses dari internet (buka firewall untuk 443 atau port `PORT`).

## 6. Perintah bot

Pengguna: `/start`, `/menu`, `/saldo`, `/pesanan`, `/batal`.

Admin: `/mutasi` (mutasi saldo), `/locks` (lock stok aktif), `/webhookinfo`,
`/setwebhook <url>`, `/webhooktest`.

## 7. Jalankan di Termux (Android)

```bash
pkg update && pkg install nodejs git -y
git clone https://github.com/bulekecemen/AkszynBotVII.git telgaram
cd telgaram
npm install
cp .env.example .env
nano .env        # isi BOT_TOKEN, API key, secret
termux-wake-lock
npm start
```

Biarkan terminal terbuka. Untuk melepas aplikasi dari terminal:

```bash
nohup npm start > bot.log 2>&1 &
tail -f bot.log   # lihat log
```

Hentikan dengan `Ctrl+C` di terminal, atau `kill %1` bila dijalankan dengan `&`.
Jangan pakai `pkill -f` dengan pola perintah yang sama, karena shell Anda juga bisa ikut terbunuh.
Android bisa mematikan proses saat hemat daya. Matikan optimasi baterai untuk Termux.
Webhook tidak bisa diakses dari internet tanpa tunnel. Katalog tetap jalan dengan polling.

## 8. Jalankan di VPS

```bash
sudo apt update && sudo apt install -y git curl
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
git clone https://github.com/bulekecemen/AkszynBotVII.git /opt/telgaram
cd /opt/telgaram
npm ci --omit=dev
cp .env.example .env && nano .env
npm start
```

Agar hidup terus, pakai pm2:

```bash
sudo npm i -g pm2
pm2 start src/index.js --name telgaram
pm2 save && pm2 startup
```

Atau systemd (`/etc/systemd/system/telgaram.service`):

```ini
[Unit]
Description=Telgaram Store Bot
After=network.target

[Service]
WorkingDirectory=/opt/telgaram
EnvironmentFile=/opt/telgaram/.env
ExecStart=/usr/bin/node src/index.js
Restart=always

[Install]
WantedBy=multi-user.target
```

Lalu `sudo systemctl enable --now telgaram`.

## 9. Pterodactyl

1. Admin panel → Nests → Import Egg → pilih `egg-telgaram-store.json`.
2. Buat server baru dengan egg **Telgaram Store Bot**, pilih image Node.js 22.
3. Isi variabel egg (token, API key, secret, admin id). Variabel ini langsung menjadi
   environment variable, jadi `.env` tidak perlu dibuat.
4. Alokasi port tambahan bila perlu. `PORT` diisi otomatis dari port alokasi panel.
5. Start server. Panel menganggap server siap saat log memuat `[server]`.

Catatan panel:

- Installer mengunduh kode dari `GIT_ADDRESS` (default repo ini). Push kode ke branch
  `main` dulu, atau kosongkan `GIT_ADDRESS` lalu unggah file lewat File Manager.
- Isi `PUBLIC_URL` dengan URL HTTPS. Port panel biasanya HTTP, sedangkan webhook SekaliPay
  butuh HTTPS. Taruh reverse proxy (Nginx/Caddy) atau Cloudflare Tunnel di depannya, arahkan
  ke `http://127.0.0.1:PORT`.
- Whitelist IP node panel di dashboard SekaliPay, bukan IP lokal Anda.
- Webhook tanpa secret aktif akan membalas 503. Ini normal sampai secret diisi.

## Catatan

- Bot API Telegram tidak mendukung warna tombol. Urutan tombol tetap dan emoji per jenis produk.
- Pesanan disimpan di `data/orders.json` agar pesan pembeli bisa diperbarui saat webhook masuk.
- Lock stok otomatis dilepas jika pembuatan transaksi gagal; lock kedaluwarsa dalam 10 menit.
- Kode error teknis dikirim ke admin, pembeli hanya melihat pesan ramah.
