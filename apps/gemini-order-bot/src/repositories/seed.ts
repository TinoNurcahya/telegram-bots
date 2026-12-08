import type { CreateProductInput } from '../types/index.js';

export const DEFAULT_SEED_PRODUCTS: CreateProductInput[] = [
  {
    slug: 'gemini-pro-3m-head',
    name: 'Gemini Pro 3 Bulan',
    description: [
      '🚀 Yang Kamu Dapat:',
      '✅ Upgrade Akun Private / Head — Masa Aktif 3 Bulan',
      '👥 Bisa undang hingga 5 anggota Family',
      '⚡ Akses penuh semua model Gemini Pro, termasuk Carbon',
      '',
      '💡 Info Patungan:',
      'Kalau dipakai patungan ber-6 (1 Head + 5 anggota), jatuhnya cuma ~Rp13.300/orang untuk 3 bulan!',
      '',
      '🔐 Cara Order & Keamanan:',
      '1️⃣ Bayar via QRIS sesuai nominal, lalu kirim foto bukti transfer',
      '2️⃣ Isi Email + Password + 2FA Secret Key (32 karakter) untuk diproses admin',
      '🛡️ Disarankan memakai email kedua (bukan email utama) & hindari profil pembayaran bermasalah',
      '🔑 Setelah aktif, segera amankan kembali password / 2FA akun Anda',
      '',
      '⚠️ Ketentuan Penting:',
      '🚫 No Garansi / No Refund apabila terjadi revoke atau kendala pihak ketiga setelah aktivasi (membeli berarti setuju).',
    ].join('\n'),
    price: 80000,
    requiredFields: ['email', 'password', '2fa'],
    isActive: true,
    inStock: true,
  },
];
