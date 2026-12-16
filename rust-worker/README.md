# Rust Worker (OPSIONAL — default mati)

Worker ini **tidak wajib**. Dengan `USE_RUST_WORKER=false` (default), bot Node memanggil
provider SekaliPay langsung dan semua fitur berjalan normal.

## Tugas worker

- Cek saldo deposit SekaliPay berkala -> tulis `deposit_logs` + `deposit_snapshots`, alert ke
  `ADMIN_GROUP_ID` saat di bawah `DEPOSIT_MIN_ALERT`.
- Klaim `provider_jobs` pending secara atomik (transaksi DB), submit order ke
  `POST /v1/trx` dengan `ref_id` = kode order (idempoten), simpan `provider_ref`.
- Menandai job `done` / `failed`; bot Node membaca hasil itu untuk memfinalkan order,
  menghitung laba, dan mengirim struk.
- Memperbarui `worker_heartbeat`; `GET http://RUST_BIND_ADDR/health` untuk cek lokal.
- **Tidak** mengubah saldo user. Semua mutasi saldo tetap di Node.

## Menjalankan

```bash
cd rust-worker
cargo build --release
./target/release/rust-worker      # atau: cargo run
```

Worker membaca `.env` yang sama dengan bot (`DB_PATH`, `SEKALIPAY_API_URL`,
`SEKALIPAY_API_KEY`, `BOT_TOKEN`, `ADMIN_GROUP_ID`, `DEPOSIT_MIN_ALERT`,
`PROVIDER_TIMEOUT_SECS`, `MAX_RETRIES`, `RUST_BIND_ADDR`).

Lalu di `.env` bot: `USE_RUST_WORKER=true`, dan jalankan worker sebagai service
terpisah (lihat `systemd/rust-worker.service` atau `ecosystem.config.cjs`).

Node dan worker memakai `DB_PATH` yang sama (SQLite WAL). Bila heartbeat worker mati,
panel **Koneksi API** menampilkan peringatan dan Node tidak lagi mengirim job baru
sampai worker hidup kembali.
