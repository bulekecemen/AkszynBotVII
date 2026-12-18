# SekaliPay Telegram Bot

Bot isi saldo via QRIS/VA dan beli produk memakai saldo lokal, sesuai prompt `prompt(1).md`.

## Jalankan

```bash
cd sekalipay-bot
npm install
cp .env.example .env
# isi TELEGRAM_BOT_TOKEN dan SEKALIPAY_API_KEY di .env
npm start
```

Ubah daftar produk di `src/config.js` (`ITEMS`). Token, API key, dan daftar item adalah konfigurasi yang diubah; logika pembayaran mengikuti prompt.

## Perintah

- `/start` — menu utama
- `/saldo` — saldo lokal Anda
- `/isi` — pilih channel dan buat tagihan isi saldo
- `/beli` — katalog produk
- `/admin` — saldo provider SekaliPay (khusus `ADMIN_IDS`)
- `/mutasi` — 10 mutasi terakhir provider (khusus `ADMIN_IDS`)
