import { InlineKeyboard } from 'grammy';
import type { OrderRecord, ProductRecord, StoreSettings } from '../../types/index.js';
import { formatRupiah } from '../../utils/format.js';

export function buildAdminPanelKeyboard(settings: StoreSettings, emergencyStopEnv: boolean): InlineKeyboard {
  const isStopped = emergencyStopEnv || settings.emergencyStop;
  const kb = new InlineKeyboard();

  if (isStopped) {
    kb.add({
      text: '▶️ Aktifkan Bot Kembali (Cabut Stop Darurat)',
      callback_data: 'adm:emergency:off',
      style: 'success',
    }).row();
  } else {
    kb.add({
      text: '🚨 STOP DARURAT (Maintenance Mode)',
      callback_data: 'adm:emergency:on',
      style: 'danger',
    }).row();
  }

  kb.add({
    text: settings.storeOpen ? '🌙 Tutup Toko Sementara' : '☀️ Buka Toko Kembali',
    callback_data: 'adm:store:toggle',
    style: settings.storeOpen ? 'danger' : 'success',
  })
    .row()
    .add(
      { text: '📦 Kelola Produk', callback_data: 'adm:products', style: 'primary' },
      { text: '🧾 Order Aktif', callback_data: 'adm:orders', style: 'primary' }
    )
    .row()
    .add(
      { text: '📊 Rekap Penjualan', callback_data: 'adm:stats', style: 'primary' },
      { text: '🏠 Menu User', callback_data: 'menu:home' }
    );

  return kb;
}

export function buildAdminProductsKeyboard(products: ProductRecord[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  kb.add({ text: '➕ Tambah Produk Baru', callback_data: 'adm:prod:add', style: 'success' }).row();

  for (const p of products) {
    const statusIcon = !p.isActive ? '🚫' : p.inStock ? '🟢' : '🟡';
    kb.add({
      text: `${statusIcon} ${p.name} (${formatRupiah(p.price)})`,
      callback_data: `adm:prod:view:${p.id}`,
      style: 'primary',
    }).row();
  }

  kb.add({ text: '⬅️ Kembali ke Panel Admin', callback_data: 'adm:home' });
  return kb;
}

export function buildAdminProductManageKeyboard(product: ProductRecord): InlineKeyboard {
  return new InlineKeyboard()
    .add(
      { text: '💰 Ubah Harga', callback_data: `adm:prod:price:${product.id}`, style: 'primary' },
      { text: '✏️ Ubah Nama', callback_data: `adm:prod:name:${product.id}`, style: 'primary' }
    )
    .row()
    .add(
      { text: '📝 Ubah Deskripsi', callback_data: `adm:prod:desc:${product.id}`, style: 'primary' },
      {
        text: product.inStock ? '🟡 Set Stok Habis' : '🟢 Set Tersedia',
        callback_data: `adm:prod:stock:${product.id}`,
        style: product.inStock ? undefined : 'success',
      }
    )
    .row()
    .add(
      {
        text: product.isActive ? '🚫 Sembunyikan' : '👁️ Tampilkan',
        callback_data: `adm:prod:active:${product.id}`,
      },
      { text: '🗑️ Hapus', callback_data: `adm:prod:del:${product.id}`, style: 'danger' }
    )
    .row()
    .add({ text: '🔐 Input: Email+Pass+2FA', callback_data: `adm:prod:fields:${product.id}:own`, style: 'primary' })
    .row()
    .add(
      { text: '📝 Input: Catatan Saja', callback_data: `adm:prod:fields:${product.id}:notes` },
      { text: '⚡ Tanpa Input', callback_data: `adm:prod:fields:${product.id}:none` }
    )
    .row()
    .add({ text: '⬅️ Daftar Produk', callback_data: 'adm:products' });
}

export function buildAddProductFieldPresetKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .add({ text: '🔐 Email + Password + 2FA (Akun Sendiri)', callback_data: 'adm:addfield:own', style: 'primary' })
    .row()
    .add({ text: '📝 Catatan Opsional Saja (Akun dari Seller)', callback_data: 'adm:addfield:notes', style: 'primary' })
    .row()
    .add({ text: '⚡ Tanpa Input Tambahan', callback_data: 'adm:addfield:none', style: 'primary' })
    .row()
    .add({ text: '❌ Batal', callback_data: 'adm:cancel_input', style: 'danger' });
}

export function buildAdminActiveOrdersKeyboard(orders: OrderRecord[]): InlineKeyboard {
  const kb = new InlineKeyboard();
  for (const order of orders) {
    kb.add({
      text: `🧾 ${order.orderId} — ${order.productName.slice(0, 22)}`,
      callback_data: `adm:ord:view:${order.orderId}`,
      style: 'primary',
    }).row();
  }
  kb.add(
    { text: '🔄 Refresh', callback_data: 'adm:orders', style: 'primary' },
    { text: '⬅️ Panel Admin', callback_data: 'adm:home' }
  );
  return kb;
}

export function buildCancelAdminInputKeyboard(): InlineKeyboard {
  return new InlineKeyboard().add({ text: '❌ Batal Input', callback_data: 'adm:cancel_input', style: 'danger' });
}

export function buildCompleteOrderPromptKeyboard(orderId: string): InlineKeyboard {
  return new InlineKeyboard()
    .add({
      text: '✅ Langsung Selesaikan (Tanpa Catatan)',
      callback_data: `adm:ord:done_quick:${orderId}`,
      style: 'success',
    })
    .row()
    .add({ text: '❌ Batal', callback_data: 'adm:cancel_input', style: 'danger' });
}

export function buildCancelOrderPromptKeyboard(orderId: string): InlineKeyboard {
  return new InlineKeyboard()
    .add({
      text: '❌ Batalkan Tanpa Alasan',
      callback_data: `adm:ord:cancel_quick:${orderId}`,
      style: 'danger',
    })
    .row()
    .add({ text: '⬅️ Kembali', callback_data: 'adm:cancel_input' });
}
