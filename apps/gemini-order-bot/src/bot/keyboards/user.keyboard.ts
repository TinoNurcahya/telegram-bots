import { InlineKeyboard, Keyboard } from 'grammy';
import type { OrderRecord, ProductRecord } from '../../types/index.js';
import { formatRupiah } from '../../utils/format.js';

export const REPLY_BTN = {
  CATALOG: '🛒 Katalog Produk',
  HISTORY: '📜 History Transaksi',
  GUIDE: '📖 Panduan & Syarat',
  CONTACT: '💬 Hubungi Admin',
  ADMIN: '👑 Panel Admin',
  STOP: '🚨 Stop Darurat',
  RESUME: '▶️ Aktifkan Bot',
} as const;

/**
 * Persistent colored bottom Reply Keyboard (Telegram Bot API style: success / primary / danger).
 * User layout (4 buttons):
 *   Row 1 (Green):  [ 🛒 Katalog Produk ]
 *   Row 2 (Blue):   [ 📜 History Transaksi ] [ 📖 Panduan & Syarat ]
 *   Row 3 (Red):    [ 💬 Hubungi Admin ]
 * Admin extra row (dynamic based on emergencyStop state):
 *   Row 4:          [ 👑 Panel Admin (Blue) ] [ 🚨 Stop Darurat (Red) OR ▶️ Aktifkan Bot (Green) ]
 */
export function buildMainReplyKeyboard(isAdmin = false, isEmergencyStopped = false): Keyboard {
  const kb = new Keyboard()
    .add({ text: REPLY_BTN.CATALOG, style: 'success' })
    .row()
    .add(
      { text: REPLY_BTN.HISTORY, style: 'primary' },
      { text: REPLY_BTN.GUIDE, style: 'primary' }
    )
    .row()
    .add({ text: REPLY_BTN.CONTACT, style: 'danger' });

  if (isAdmin) {
    kb.row().add({ text: REPLY_BTN.ADMIN, style: 'primary' });
  }

  return kb.resized().persistent();
}

export function buildMainMenuKeyboard(isAdmin = false): InlineKeyboard {
  const kb = new InlineKeyboard()
    .add({ text: REPLY_BTN.CATALOG, callback_data: 'menu:catalog', style: 'success' })
    .row()
    .add(
      { text: REPLY_BTN.HISTORY, callback_data: 'menu:orders', style: 'primary' },
      { text: REPLY_BTN.GUIDE, callback_data: 'menu:help', style: 'primary' }
    )
    .row()
    .add({ text: REPLY_BTN.CONTACT, callback_data: 'menu:contact', style: 'danger' });

  if (isAdmin) {
    kb.row().add({ text: REPLY_BTN.ADMIN, callback_data: 'adm:home', style: 'primary' });
  }
  return kb;
}

export function buildCatalogKeyboard(products: ProductRecord[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const p of products) {
    const stockBadge = p.inStock ? '' : ' [HABIS]';
    kb.add({
      text: `${p.name} — ${formatRupiah(p.price)}${stockBadge}`,
      callback_data: `prod:view:${p.id}`,
      style: p.inStock ? 'primary' : undefined,
    }).row();
  }
  kb.add({ text: '🏠 Menu Utama', callback_data: 'menu:home' });
  return kb;
}

export function buildProductDetailKeyboard(product: ProductRecord, showBackToCatalog = true): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (product.inStock && product.isActive) {
    kb.add({
      text: `💳 Bayar QRIS (${formatRupiah(product.price)})`,
      callback_data: `prod:buy:${product.id}`,
      style: 'success',
    }).row();
  }
  if (showBackToCatalog) {
    kb.add({ text: '⬅️ Kembali ke Katalog', callback_data: 'menu:catalog', style: 'primary' });
  }
  kb.add({ text: '💬 Hubungi Admin', callback_data: 'menu:contact', style: 'danger' });
  return kb;
}

export function buildQrisPaymentKeyboard(orderId: string, providerName: string): InlineKeyboard {
  const kb = new InlineKeyboard();

  if (providerName !== 'static_qris') {
    kb.add({
      text: '🔄 Cek Status Pembayaran',
      callback_data: `pay:check:${orderId}`,
      style: 'primary',
    }).row();
    if (providerName === 'mock') {
      kb.add({
        text: '🧪 [TEST] Simulasi Bayar Lunas',
        callback_data: `pay:mock:${orderId}`,
        style: 'success',
      }).row();
    }
  }

  kb.add({
    text: '❌ Batalkan Pesanan',
    callback_data: `pay:cancel:${orderId}`,
    style: 'danger',
  });
  return kb;
}

export function buildFormConfirmKeyboard(orderId: string): InlineKeyboard {
  return new InlineKeyboard()
    .add({
      text: '✅ Kirim Data ke Admin',
      callback_data: `form:confirm:${orderId}`,
      style: 'success',
    })
    .row()
    .add({
      text: '🔄 Ulangi Pengisian',
      callback_data: `form:restart:${orderId}`,
      style: 'primary',
    });
}

export function buildUserOrdersKeyboard(orders: OrderRecord[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const order of orders) {
    if (order.status === 'PAID_AWAITING_DATA') {
      kb.add({
        text: `📝 Lengkapi Data #${order.orderId}`,
        callback_data: `form:resume:${order.orderId}`,
        style: 'primary',
      }).row();
    } else if (order.status === 'AWAITING_RESUBMIT') {
      kb.add({
        text: `📝 Isi Ulang Data #${order.orderId}`,
        callback_data: `form:refill:${order.orderId}`,
        style: 'success',
      }).row();
    } else if (order.status === 'PENDING_PAYMENT') {
      if (order.paymentProvider === 'static_qris') {
        kb.add({
          text: `📤 Kirim Bukti #${order.orderId}`,
          callback_data: `pay:proof:${order.orderId}`,
          style: 'primary',
        }).row();
      } else {
        kb.add({
          text: `🔄 Cek Bayar #${order.orderId}`,
          callback_data: `pay:check:${order.orderId}`,
          style: 'primary',
        }).row();
      }
    }
  }
  kb.add(
    { text: '🛒 Order Baru', callback_data: 'menu:catalog', style: 'success' },
    { text: '🏠 Menu', callback_data: 'menu:home' }
  );
  return kb;
}

export function buildResubmitChoiceKeyboard(orderId: string): InlineKeyboard {
  return new InlineKeyboard()
    .add({
      text: '📝 Isi Ulang Email, Password & 2FA',
      callback_data: `form:refill:${orderId}`,
      style: 'success',
    })
    .row()
    .add({
      text: '💬 Balas Teks Langsung',
      callback_data: `form:resume:${orderId}`,
      style: 'primary',
    });
}

export function buildContactAdminKeyboard(adminContactUsername: string, adminId: number): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (adminContactUsername) {
    kb.add({
      text: '💬 Chat Admin di Telegram',
      url: `https://t.me/${adminContactUsername}`,
      style: 'success',
    }).row();
  } else if (adminId > 0) {
    kb.add({
      text: '💬 Chat Admin di Telegram',
      url: `tg://user?id=${adminId}`,
      style: 'success',
    }).row();
  }
  kb.add({ text: '🛒 Katalog Produk', callback_data: 'menu:catalog', style: 'primary' });
  return kb;
}
