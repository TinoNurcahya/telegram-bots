# 🤖 Gemini Pro Order Bot (Full Vercel Serverless)

Bot Telegram produksi untuk jualan **Gemini Pro** dengan pembayaran **QRIS Dinamis otomatis**, pengisian data akun **step-by-step zero-retention** (email, password, kunci 2FA), **workflow admin interaktif**, dan tombol **🚨 Stop Darurat (Maintenance Mode)** — dirancang 100% untuk **Vercel Serverless + Neon PostgreSQL** tanpa Docker.

---

## ✨ Fitur Utama

- **💳 QRIS Fleksibel (Default: QRIS Statis Pribadi — Nol Daftar Gateway!)**:
  - **`static_qris` (Default & Paling Simpel)**: Cukup tempel string QRIS pribadi Anda (GoPay Merchant, DANA Bisnis, SeaBank, BCA, dll). Bot otomatis menyisipkan nominal + kode unik acak (`1–999`) ke QRIS (EMV + CRC-16), pembeli upload bukti transfer lalu **langsung lanjut isi form tanpa menunggu approve**, dan semua dikirim dalam 1 paket ke Admin dengan peringatan cek mutasi + anti-spam (maks 1 order aktif per user + tombol Blokir User) + rekap omzet akurat (baru terhitung saat Admin klik Proses/Selesai).
  - Juga tetap mendukung gateway otomatis **`tripay`**, **`midtrans`**, dan **`mock`** cukup ganti env `PAYMENT_PROVIDER`.
- **🔐 Zero-Retention Credential Relay**:
  - Pembeli dipandu langkah demi langkah (`Email` → `Password` → `Kunci 2FA`) sesuai konfigurasi produk.
  - Setiap pesan sensitif yang diketik pembeli **langsung dihapus** dari chat bot.
  - Draft sementara selama pengisian dienkripsi **AES-256-GCM** (`ENCRYPTION_KEY`) dan **langsung di-hard-delete** dari Neon DB tepat setelah diteruskan ke chat pribadi Admin Telegram.
  - Database hanya menyimpan metadata transaksi (`order_id`, `user_id`, produk, nominal, status) — **tidak ada password atau kunci 2FA yang tersimpan permanen**.
- **👑 Panel Admin Lengkap (`/admin`)**:
  - **🚨 Stop Darurat (`/stop` & `/resume`)**: Sekali klik, seluruh user non-admin diblokir dan langsung menerima pesan maintenance. Admin tetap bisa mengurus order berjalan dan mengaktifkan bot kembali kapan saja. Jika ada pembayaran QRIS yang terlanjur masuk saat Stop Darurat, webhook tetap mencatat `PAID` dan langsung mengabari admin agar dana tidak tercecer.
  - **🌙 Toggle Toko Buka / Tutup**: Jeda order baru saat admin sedang istirahat, tanpa memblokir riwayat pesanan user.
  - **📦 Kelola Produk**: Tambah/edit nama, harga, deskripsi, stok, aktif/sembunyi, dan pilih preset input per produk (*Email+Password+2FA*, *Catatan Saja*, atau *Tanpa Input*).
  - **🧾 Workflow Order Interaktif**: Tiap order masuk ke chat Admin memiliki tombol `[⚙️ Proses]`, `[✅ Selesai (+ kirim catatan/akun)]`, `[🔁 Minta Data Ulang / OTP]`, dan `[❌ Batalkan]` yang otomatis mengabari pembeli.
  - **📊 Rekap Penjualan**: Omzet & jumlah transaksi lunas (Hari Ini, Bulan Ini, Total, dan Order Aktif) berbasis zona waktu WIB.

---

## 🏛️ Arsitektur Full Vercel

```
apps/gemini-order-bot/
├── api/
│   ├── index.ts              # GET Health Check + POST Telegram Webhook
│   └── payment-webhook.ts    # POST Callback Payment Gateway (Midtrans / TriPay / Mock)
├── scripts/
│   ├── manage_webhook.ts     # CLI set/info/delete Telegram Webhook & commands
│   └── db_init.ts            # CLI verifikasi Neon DB & seed produk awal
├── src/
│   ├── bot/                  # Middleware maintenance, commands, keyboards, user & admin handlers
│   ├── config/env.ts         # Typed environment configuration
│   ├── repositories/         # Neon PostgreSQL Serverless + In-Memory repository
│   ├── services/             # AES-256-GCM Crypto, QR PNG generator, OrderService, Payment Providers
│   └── utils/format.ts       # Format Rupiah, WIB, HTML escape, credential masking
├── tests/                    # Automated Vitest test suite
└── vercel.json               # Konfigurasi routing & serverless functions
```

---

## 🚀 Panduan Deploy ke Vercel (Full Production)

### 1. Siapkan 4 Hal Ini
1. **Bot Telegram**: Buat bot di [@BotFather](https://t.me/BotFather) → ambil `BOT_TOKEN`.
2. **Admin ID**: Cek Telegram Numeric ID Anda lewat [@userinfobot](https://t.me/userinfobot) → isi `ADMIN_ID`.
3. **Database Neon PostgreSQL**: Buat project gratis di [neon.tech](https://neon.tech) → salin Connection String (`DATABASE_URL`).
4. **Encryption Key (AES-256-GCM)**: Generate 64 karakter hex acak di terminal:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

### 2. Deploy di Vercel Dashboard
1. Import repository ini ke **Vercel** dan atur **Root Directory** ke `apps/gemini-order-bot`.
2. Tambahkan Environment Variables di Vercel Project Settings (lihat [`.env.example`](.env.example)):
   - `BOT_TOKEN`
   - `ADMIN_ID`
   - `DATABASE_URL`
   - `ENCRYPTION_KEY`
   - `WEBHOOK_SECRET` (string acak rahasia)
   - `STORE_NAME` (misal `Gemini Pro Store`)
   - `PAYMENT_PROVIDER` (`static_qris` untuk QRIS pribadi nol gateway, atau `tripay` / `midtrans` / `mock`)
   - Jika memakai `static_qris`: isi `STATIC_QRIS_PAYLOAD` (hasil scan teks `000201...` dari QRIS pribadi Anda).
   - Jika memakai `tripay` / `midtrans`: isi kredensial gateway sesuai [.env.example](.env.example).
3. Klik **Deploy**.

### 3. Pasang Webhook Telegram & Payment Gateway
Setelah URL Vercel aktif (misal `https://gemini-order-bot.vercel.app`):

1. **Daftarkan Telegram Webhook** (dari komputer Anda setelah mengisi `.env` lokal):
   ```bash
   cd apps/gemini-order-bot
   npm install
   npm run db:init
   npm run webhook:set https://gemini-order-bot.vercel.app/api/index
   ```
2. **Daftarkan Payment Notification / Callback URL** di Dashboard Gateway Anda:
   - **Midtrans** (*Settings → Payment → Notification URL*):
     `https://gemini-order-bot.vercel.app/api/payment-webhook`
   - **TriPay** (*Merchant → Callback URL*):
     `https://gemini-order-bot.vercel.app/api/payment-webhook`

### 4. Cek Kesehatan & Tes
- Buka `https://gemini-order-bot.vercel.app/api/index` di browser → harus mengembalikan JSON `{"status":"ok", ...}`.
- Chat `/start` dan `/admin` ke bot Anda!

---

## 🧪 Pengembangan Lokal & Testing

```bash
cd apps/gemini-order-bot
npm install

# Jalankan seluruh automated tests
npm test

# Type-check & build TypeScript
npm run build

# Jalankan lokal (Long Polling) untuk uji cepat dengan PAYMENT_PROVIDER=mock
npm run dev
```
