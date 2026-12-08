import type { FormFieldDefinition, FormFieldKey, OrderStatus } from '../types/index.js';

export function escapeHtml(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatRupiah(amount: number): string {
  const safe = Math.max(0, Math.round(amount));
  return 'Rp ' + safe.toLocaleString('id-ID');
}

export function formatDateWib(isoString: string): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return (
    new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(date) + ' WIB'
  );
}

/**
 * Masks sensitive strings (password / 2FA key) for the user confirmation summary.
 */
export function maskSecret(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return '-';
  if (trimmed.length <= 2) return '••';
  if (trimmed.length <= 5) return `${trimmed[0]}${'•'.repeat(trimmed.length - 1)}`;
  return `${trimmed.slice(0, 2)}${'•'.repeat(Math.min(10, trimmed.length - 3))}${trimmed.slice(-1)}`;
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function normalize2faKey(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

export function isValid2faKey(raw: string): boolean {
  const cleaned = normalize2faKey(raw);
  return /^[A-Z2-7]{32}$/.test(cleaned);
}

export const FORM_FIELDS: Record<FormFieldKey, FormFieldDefinition> = {
  email: {
    key: 'email',
    label: 'Email',
    prompt: 'Kirim email Google akun yang ingin di-upgrade:\n\nContoh: <code>myaccount@gmail.com</code>',
    required: true,
    sensitive: true,
    skippable: false,
  },
  password: {
    key: 'password',
    label: 'Password',
    prompt: 'Kirim password akun Google:',
    required: true,
    sensitive: true,
    skippable: false,
  },
  '2fa': {
    key: '2fa',
    label: '2FA Secret Key',
    prompt:
      'Kirim 2FA Secret Key (32 karakter):\n\nContoh: <code>JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP</code>',
    required: true,
    sensitive: true,
    skippable: false,
  },
  notes: {
    key: 'notes',
    label: 'Catatan',
    prompt: 'Kirim catatan untuk admin (atau klik Lewati):',
    required: false,
    sensitive: false,
    skippable: true,
  },
};

const FIELD_ICONS: Record<FormFieldKey, string> = {
  email: '📧',
  password: '🔑',
  '2fa': '🔐',
  notes: '📝',
};

export function getFieldIcon(key: FormFieldKey): string {
  return FIELD_ICONS[key] || '📝';
}

export function formatStepPrompt(key: FormFieldKey, stepNumber: number, totalSteps: number): string {
  const icon = FIELD_ICONS[key] || '📝';
  const def = FORM_FIELDS[key];
  return `${icon} <b>Langkah ${stepNumber}/${totalSteps}</b>\n${def.prompt}`;
}

export function formatStepAck(key: FormFieldKey, value: string): string {
  if (!value) return '⏭️ Langkah dilewati.';
  switch (key) {
    case 'email':
      return `📧 Email: <code>${escapeHtml(value)}</code> (tercatat)`;
    case 'password':
      return '🔑 Password diterima.';
    case '2fa':
      return '🔐 2FA diterima.';
    case 'notes':
      return '📝 Catatan diterima.';
  }
}

export function getFieldDefinition(key: FormFieldKey): FormFieldDefinition {
  return FORM_FIELDS[key];
}

export function formatFieldsLabel(fields: FormFieldKey[]): string {
  if (!fields.length) return 'Tanpa data tambahan (langsung diproses)';
  return fields.map((f) => FORM_FIELDS[f]?.label || f).join(', ');
}

export function formatOrderStatus(status: OrderStatus): string {
  const map: Record<OrderStatus, string> = {
    PENDING_PAYMENT: '⏳ Menunggu Pembayaran QRIS',
    EXPIRED: '⌛ Pembayaran Kedaluwarsa',
    PAID_AWAITING_DATA: '💳 Bukti/Bayar Masuk — Menunggu Input Data',
    PENDING_VERIFICATION: '🔍 Menunggu Verifikasi Admin',
    SUBMITTED: '📨 Menunggu Proses Admin',
    PROCESSING: '⚙️ Sedang Diproses Admin',
    AWAITING_RESUBMIT: '🔁 Menunggu Data Ulang / OTP',
    COMPLETED: '✅ Selesai',
    CANCELLED: '❌ Dibatalkan',
  };
  return map[status] || status;
}

export function generateOrderId(): string {
  const num = Math.floor(10000 + Math.random() * 90000);
  return `ORD-${num}`;
}

export function slugify(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  const suffix = Math.random().toString(36).substring(2, 6);
  return `${base || 'produk'}-${suffix}`;
}
