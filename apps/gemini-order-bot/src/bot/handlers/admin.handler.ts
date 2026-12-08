import { Bot, Context, InlineKeyboard } from 'grammy';
import type { BotConfig } from '../../config/env.js';
import type { IStoreRepository } from '../../repositories/store.repository.js';
import { buildAdminOrderKeyboard } from '../../services/order.service.js';
import type { CryptoService } from '../../services/crypto.service.js';
import type { FormFieldKey, ProductRecord } from '../../types/index.js';
import {
  escapeHtml,
  formatDateWib,
  formatFieldsLabel,
  formatOrderStatus,
  formatRupiah,
  slugify,
} from '../../utils/format.js';
import {
  buildAddProductFieldPresetKeyboard,
  buildAdminActiveOrdersKeyboard,
  buildAdminPanelKeyboard,
  buildAdminProductManageKeyboard,
  buildAdminProductsKeyboard,
  buildCancelAdminInputKeyboard,
  buildCancelOrderPromptKeyboard,
  buildCompleteOrderPromptKeyboard,
} from '../keyboards/admin.keyboard.js';
import { buildMainReplyKeyboard, buildResubmitChoiceKeyboard, REPLY_BTN } from '../keyboards/user.keyboard.js';
import { isAdminUser } from '../middlewares/maintenance.middleware.js';

export interface AdminHandlerDeps {
  repo: IStoreRepository;
  cryptoService: CryptoService;
  config: BotConfig;
}

const ADMIN_SESSION_TTL_MS = 15 * 60_000;
const RESUBMIT_SESSION_TTL_MS = 24 * 60 * 60_000;

function isFinalOrderStatus(status: string): boolean {
  return status === 'COMPLETED' || status === 'CANCELLED';
}

function presetToFields(preset: string): FormFieldKey[] {
  if (preset === 'own') return ['email', 'password', '2fa'];
  if (preset === 'notes') return ['notes'];
  return [];
}

async function editOrReplyAdmin(ctx: Context, text: string, replyMarkup?: InlineKeyboard): Promise<void> {
  try {
    if (ctx.callbackQuery?.message && 'text' in ctx.callbackQuery.message) {
      await ctx.editMessageText(text, {
        parse_mode: 'HTML',
        reply_markup: replyMarkup,
      });
      return;
    }
  } catch {
    // ignore and send new reply
  }
  await ctx.reply(text, {
    parse_mode: 'HTML',
    reply_markup: replyMarkup,
  });
}

function buildProductSummaryText(product: ProductRecord): string {
  return [
    `📦 <b>Kelola Produk #${product.id}</b>`,
    '━━━━━━━━━━━━━━━━━━━━━━',
    `🏷️ Nama      : <b>${escapeHtml(product.name)}</b>`,
    `💰 Harga     : <b>${formatRupiah(product.price)}</b>`,
    `📊 Stok      : ${product.inStock ? '🟢 Tersedia' : '🟡 Habis'}`,
    `👁️ Tampil    : ${product.isActive ? '✅ Aktif di Katalog' : '🚫 Disembunyikan'}`,
    `🔐 Input     : <i>${escapeHtml(formatFieldsLabel(product.requiredFields))}</i>`,
    '',
    `📝 Deskripsi:\n${escapeHtml(product.description || '-')}`,
  ].join('\n');
}

export function registerAdminHandlers(bot: Bot, deps: AdminHandlerDeps): void {
  const { repo, cryptoService, config } = deps;

  const ensureAdmin = async (ctx: Context): Promise<boolean> => {
    if (isAdminUser(ctx.from?.id, config.adminId)) return true;
    if (ctx.callbackQuery) {
      await ctx.answerCallbackQuery({ text: '⛔ Akses khusus Admin.', show_alert: true });
    } else {
      await ctx.reply('⛔ Perintah ini hanya dapat diakses oleh Admin.');
    }
    return false;
  };

  const renderAdminHome = async (ctx: Context) => {
    const [settings, stats] = await Promise.all([repo.getSettings(), repo.getSalesSummary()]);
    const isStopped = config.emergencyStopEnv || settings.emergencyStop;

    const text = [
      '👑 <b>PANEL ADMIN — ' + escapeHtml(config.storeName) + '</b>',
      '━━━━━━━━━━━━━━━━━━━━━━',
      `🚨 Stop Darurat : ${isStopped ? '🔴 <b>AKTIF (MAINTENANCE)</b>' : '🟢 Normal'}`,
      `🏪 Status Toko  : ${settings.storeOpen ? '☀️ Buka' : '🌙 Tutup Sementara'}`,
      `💳 Gateway QRIS : <code>${escapeHtml(config.paymentProvider.toUpperCase())}</code>`,
      '━━━━━━━━━━━━━━━━━━━━━━',
      `🧾 Order Aktif  : <b>${stats.activeOrdersCount}</b>`,
      `📅 Hari Ini     : <b>${stats.todayCount}</b> order (${formatRupiah(stats.todayRevenue)})`,
      `📆 Bulan Ini    : <b>${stats.monthCount}</b> order (${formatRupiah(stats.monthRevenue)})`,
    ].join('\n');

    await editOrReplyAdmin(ctx, text, buildAdminPanelKeyboard(settings, config.emergencyStopEnv));
  };

  // Commands: /admin, /stop, /resume + Reply Keyboard shortcuts
  const openAdminPanel = async (ctx: Context) => {
    if (!(await ensureAdmin(ctx))) return;
    await repo.deleteAdminSession(ctx.from!.id);
    await renderAdminHome(ctx);
  };

  const triggerEmergencyStop = async (ctx: Context) => {
    if (!(await ensureAdmin(ctx))) return;
    await repo.updateSettings({ emergencyStop: true });
    await ctx.reply(
      '🚨 <b>STOP DARURAT DIAKTIFKAN!</b>\n\nSemua order baru kini diblokir dengan pesan maintenance (pembeli tetap bisa cek History, Panduan, dan Hubungi Admin).\n\nKlik <b>▶️ Aktifkan Bot</b> di keyboard bawah atau ketik /resume untuk menyalakan kembali.',
      {
        parse_mode: 'HTML',
        reply_markup: buildMainReplyKeyboard(true, true),
      }
    );
  };

  const triggerResumeBot = async (ctx: Context) => {
    if (!(await ensureAdmin(ctx))) return;
    await repo.updateSettings({ emergencyStop: false });
    const envWarn = config.emergencyStopEnv
      ? '\n\n⚠️ <i>Catatan: BOT_EMERGENCY_STOP=true masih aktif di Environment Variable Vercel. Ubah ke false di Vercel Dashboard agar bot sepenuhnya hidup.</i>'
      : '';
    await ctx.reply(
      `▶️ <b>BOT DIAKTIFKAN KEMBALI!</b>\n\nMode Stop Darurat telah dicabut. Pembeli sekarang dapat kembali bertransaksi.${envWarn}`,
      {
        parse_mode: 'HTML',
        reply_markup: buildMainReplyKeyboard(true, config.emergencyStopEnv),
      }
    );
  };

  bot.command('admin', openAdminPanel);
  bot.hears(REPLY_BTN.ADMIN, openAdminPanel);

  bot.command(['stop', 'emergency_stop'], triggerEmergencyStop);
  bot.hears(REPLY_BTN.STOP, triggerEmergencyStop);

  bot.command('resume', triggerResumeBot);
  bot.hears(REPLY_BTN.RESUME, triggerResumeBot);

  bot.command('unblock', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const rawId = ctx.match?.trim();
    const targetId = parseInt(rawId || '', 10);
    if (!Number.isFinite(targetId) || targetId <= 0) {
      await ctx.reply('ℹ️ Format: <code>/unblock USER_ID</code>', { parse_mode: 'HTML' });
      return;
    }
    await repo.unblockUser(targetId);
    await ctx.reply(`✅ User <code>${targetId}</code> telah dibuka blokirnya.`, { parse_mode: 'HTML' });
  });

  // Admin panel navigation
  bot.callbackQuery('adm:home', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    await repo.deleteAdminSession(ctx.from!.id);
    await renderAdminHome(ctx);
  });

  bot.callbackQuery('adm:cancel_input', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery({ text: 'Input dibatalkan.' });
    await repo.deleteAdminSession(ctx.from!.id);
    await renderAdminHome(ctx);
  });

  // Emergency Stop Controls
  bot.callbackQuery('adm:emergency:on', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await repo.updateSettings({ emergencyStop: true });
    await ctx.answerCallbackQuery({ text: '🚨 Stop Darurat AKTIF! Order baru diblokir.', show_alert: true });
    await renderAdminHome(ctx);
    await ctx.reply('🚨 Mode <b>Stop Darurat</b> aktif. Keyboard menu diperbarui.', {
      parse_mode: 'HTML',
      reply_markup: buildMainReplyKeyboard(true, true),
    });
  });

  bot.callbackQuery('adm:emergency:off', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await repo.updateSettings({ emergencyStop: false });
    if (config.emergencyStopEnv) {
      await ctx.answerCallbackQuery({
        text: '⚠️ BOT_EMERGENCY_STOP=true masih diset di env Vercel!',
        show_alert: true,
      });
    } else {
      await ctx.answerCallbackQuery({ text: '▶️ Bot kembali aktif untuk pembeli!', show_alert: true });
    }
    await renderAdminHome(ctx);
    await ctx.reply('▶️ Bot <b>kembali aktif</b>. Keyboard menu diperbarui.', {
      parse_mode: 'HTML',
      reply_markup: buildMainReplyKeyboard(true, config.emergencyStopEnv),
    });
  });

  bot.callbackQuery('adm:emergency:msg', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const settings = await repo.getSettings();
    await repo.saveAdminSession({
      adminId: ctx.from!.id,
      mode: 'SET_MAINTENANCE_MSG',
      payload: {},
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
    await editOrReplyAdmin(
      ctx,
      [
        '✏️ <b>Ubah Pesan Maintenance (Stop Darurat)</b>',
        '',
        'Pesan saat ini:',
        settings.maintenanceMessage,
        '',
        'Silakan ketik & kirim pesan maintenance baru Anda:',
      ].join('\n'),
      buildCancelAdminInputKeyboard()
    );
  });

  // Store Open/Close Toggle
  bot.callbackQuery('adm:store:toggle', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const settings = await repo.getSettings();
    const nextOpen = !settings.storeOpen;
    await repo.updateSettings({ storeOpen: nextOpen });
    await ctx.answerCallbackQuery({
      text: nextOpen ? '☀️ Toko DIBUKA kembali.' : '🌙 Toko DITUTUP sementara.',
    });
    await renderAdminHome(ctx);
  });

  // Sales Stats
  bot.callbackQuery('adm:stats', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const stats = await repo.getSalesSummary();
    const text = [
      '📊 <b>REKAP PENJUALAN (WIB)</b>',
      '━━━━━━━━━━━━━━━━━━━━━━',
      '📅 <b>Hari Ini</b>',
      `✅ Transaksi Lunas : <b>${stats.todayCount}</b>`,
      `💰 Omzet           : <b>${formatRupiah(stats.todayRevenue)}</b>`,
      '',
      '📆 <b>Bulan Ini</b>',
      `✅ Transaksi Lunas : <b>${stats.monthCount}</b>`,
      `💰 Omzet           : <b>${formatRupiah(stats.monthRevenue)}</b>`,
      '',
      '🏆 <b>Keseluruhan</b>',
      `✅ Total Lunas     : <b>${stats.totalPaidCount}</b>`,
      `💰 Total Omzet     : <b>${formatRupiah(stats.totalRevenue)}</b>`,
      `🧾 Order Aktif     : <b>${stats.activeOrdersCount}</b>`,
    ].join('\n');

    await editOrReplyAdmin(
      ctx,
      text,
      new InlineKeyboard().text('🔄 Refresh', 'adm:stats').text('⬅️ Panel Admin', 'adm:home')
    );
  });

  // Products Management
  bot.callbackQuery('adm:products', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const products = await repo.listProducts(false);
    const text = [
      '📦 <b>KELOLA PRODUK</b>',
      '',
      '🟢 Aktif & Tersedia | 🟡 Stok Habis | 🚫 Disembunyikan',
      'Pilih produk untuk mengedit, atau tambah produk baru:',
    ].join('\n');
    await editOrReplyAdmin(ctx, text, buildAdminProductsKeyboard(products));
  });

  bot.callbackQuery('adm:prod:add', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    await repo.saveAdminSession({
      adminId: ctx.from!.id,
      mode: 'ADD_PRODUCT_NAME',
      payload: {},
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
    await editOrReplyAdmin(
      ctx,
      '➕ <b>Tambah Produk Baru (1/3)</b>\n\nKetik <b>Nama Produk</b> (contoh: <code>Gemini Pro 3 Bulan</code>):',
      buildCancelAdminInputKeyboard()
    );
  });

  bot.callbackQuery(/^adm:addfield:(own|notes|none)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const session = await repo.getAdminSession(ctx.from!.id);
    if (!session || session.mode !== 'ADD_PRODUCT_FIELDS') {
      await ctx.answerCallbackQuery({ text: 'Sesi tambah produk sudah berakhir.', show_alert: true });
      return;
    }

    const preset = ctx.match[1];
    const name = String(session.payload.name || 'Produk Baru');
    const price = Number(session.payload.price || 0);
    const description = String(session.payload.description || '');
    const requiredFields = presetToFields(preset);

    const created = await repo.createProduct({
      slug: slugify(name),
      name,
      description,
      price,
      requiredFields,
      isActive: true,
      inStock: true,
    });

    await repo.deleteAdminSession(ctx.from!.id);
    await ctx.answerCallbackQuery({ text: '✅ Produk berhasil ditambahkan!' });
    await editOrReplyAdmin(ctx, buildProductSummaryText(created), buildAdminProductManageKeyboard(created));
  });

  bot.callbackQuery(/^adm:prod:view:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const product = await repo.getProductById(parseInt(ctx.match[1], 10));
    if (!product) {
      await editOrReplyAdmin(ctx, '❌ Produk tidak ditemukan.', new InlineKeyboard().text('⬅️ Kembali', 'adm:products'));
      return;
    }
    await editOrReplyAdmin(ctx, buildProductSummaryText(product), buildAdminProductManageKeyboard(product));
  });

  bot.callbackQuery(/^adm:prod:stock:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const id = parseInt(ctx.match[1], 10);
    const product = await repo.getProductById(id);
    if (!product) return ctx.answerCallbackQuery({ text: 'Produk tidak ditemukan.', show_alert: true });
    const updated = await repo.updateProduct(id, { inStock: !product.inStock });
    await ctx.answerCallbackQuery({ text: updated?.inStock ? '🟢 Stok tersedia.' : '🟡 Stok ditandai habis.' });
    if (updated) {
      await editOrReplyAdmin(ctx, buildProductSummaryText(updated), buildAdminProductManageKeyboard(updated));
    }
  });

  bot.callbackQuery(/^adm:prod:active:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const id = parseInt(ctx.match[1], 10);
    const product = await repo.getProductById(id);
    if (!product) return ctx.answerCallbackQuery({ text: 'Produk tidak ditemukan.', show_alert: true });
    const updated = await repo.updateProduct(id, { isActive: !product.isActive });
    await ctx.answerCallbackQuery({ text: updated?.isActive ? '👁️ Produk ditampilkan.' : '🚫 Produk disembunyikan.' });
    if (updated) {
      await editOrReplyAdmin(ctx, buildProductSummaryText(updated), buildAdminProductManageKeyboard(updated));
    }
  });

  bot.callbackQuery(/^adm:prod:fields:(\d+):(own|notes|none)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const id = parseInt(ctx.match[1], 10);
    const updated = await repo.updateProduct(id, { requiredFields: presetToFields(ctx.match[2]) });
    if (!updated) return ctx.answerCallbackQuery({ text: 'Produk tidak ditemukan.', show_alert: true });
    await ctx.answerCallbackQuery({ text: '✅ Field input produk diperbarui!' });
    await editOrReplyAdmin(ctx, buildProductSummaryText(updated), buildAdminProductManageKeyboard(updated));
  });

  bot.callbackQuery(/^adm:prod:price:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const id = parseInt(ctx.match[1], 10);
    await repo.saveAdminSession({
      adminId: ctx.from!.id,
      mode: 'EDIT_PRODUCT_PRICE',
      payload: { productId: id },
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
    await editOrReplyAdmin(
      ctx,
      '💰 Ketik <b>harga baru</b> dalam angka Rupiah (contoh: <code>50000</code>):',
      buildCancelAdminInputKeyboard()
    );
  });

  bot.callbackQuery(/^adm:prod:name:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const id = parseInt(ctx.match[1], 10);
    await repo.saveAdminSession({
      adminId: ctx.from!.id,
      mode: 'EDIT_PRODUCT_NAME',
      payload: { productId: id },
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
    await editOrReplyAdmin(ctx, '✏️ Ketik <b>nama produk baru</b>:', buildCancelAdminInputKeyboard());
  });

  bot.callbackQuery(/^adm:prod:desc:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const id = parseInt(ctx.match[1], 10);
    await repo.saveAdminSession({
      adminId: ctx.from!.id,
      mode: 'EDIT_PRODUCT_DESC',
      payload: { productId: id },
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
    await editOrReplyAdmin(ctx, '📝 Ketik <b>deskripsi produk baru</b>:', buildCancelAdminInputKeyboard());
  });

  bot.callbackQuery(/^adm:prod:del:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const id = parseInt(ctx.match[1], 10);
    await editOrReplyAdmin(
      ctx,
      '🗑️ Yakin ingin menghapus produk ini secara permanen?',
      new InlineKeyboard()
        .text('✅ Ya, Hapus Permanen', `adm:prod:delok:${id}`)
        .row()
        .text('⬅️ Batal', `adm:prod:view:${id}`)
    );
  });

  bot.callbackQuery(/^adm:prod:delok:(\d+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const id = parseInt(ctx.match[1], 10);
    await repo.deleteProduct(id);
    await ctx.answerCallbackQuery({ text: '🗑️ Produk dihapus.' });
    const products = await repo.listProducts(false);
    await editOrReplyAdmin(ctx, '📦 <b>KELOLA PRODUK</b>\n\nProduk berhasil dihapus.', buildAdminProductsKeyboard(products));
  });

  // Active Orders List & Detail
  bot.callbackQuery('adm:orders', async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const orders = await repo.listActiveOrders(15);
    if (orders.length === 0) {
      await editOrReplyAdmin(
        ctx,
        '🧾 <b>Order Aktif</b>\n\nTidak ada pesanan aktif saat ini. Semua aman!',
        new InlineKeyboard().text('🔄 Refresh', 'adm:orders').text('⬅️ Panel Admin', 'adm:home')
      );
      return;
    }

    const lines = ['🧾 <b>DAFTAR ORDER AKTIF</b>', ''];
    for (const o of orders) {
      lines.push(
        `🧾 <code>${escapeHtml(o.orderId)}</code> — ${escapeHtml(o.productName)} (${formatRupiah(o.amount)})`,
        `   ${formatOrderStatus(o.status)}`
      );
    }
    await editOrReplyAdmin(ctx, lines.join('\n'), buildAdminActiveOrdersKeyboard(orders));
  });

  bot.callbackQuery(/^adm:ord:view:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery();
    const order = await repo.getOrderById(ctx.match[1]);
    if (!order) {
      await editOrReplyAdmin(ctx, '❌ Order tidak ditemukan.', new InlineKeyboard().text('⬅️ Kembali', 'adm:orders'));
      return;
    }

    const text = [
      `🧾 <b>Detail Order ${escapeHtml(order.orderId)}</b>`,
      '━━━━━━━━━━━━━━━━━━━━━━',
      `📦 Produk  : <b>${escapeHtml(order.productName)}</b>`,
      `💰 Nominal : <b>${formatRupiah(order.amount)}</b>`,
      `📌 Status  : ${formatOrderStatus(order.status)}`,
      `👤 Pembeli : ${escapeHtml(order.firstName)}${order.username ? ` (@${escapeHtml(order.username)})` : ''} [<code>${order.userId}</code>]`,
      `🕒 Dibuat  : ${formatDateWib(order.createdAt)}`,
      order.paidAt ? `💳 Dibayar : ${formatDateWib(order.paidAt)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    await editOrReplyAdmin(
      ctx,
      text,
      buildAdminOrderKeyboard(order.orderId, order.paymentProvider === 'static_qris', order.status)
    );
  });

  // Order Action: Mark PROCESSING
  bot.callbackQuery(/^adm:ord:proc:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const orderId = ctx.match[1];
    const current = await repo.getOrderById(orderId);
    if (!current) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }
    if (isFinalOrderStatus(current.status)) {
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await ctx.answerCallbackQuery({
        text: `⚠️ Order sudah berstatus ${formatOrderStatus(current.status)}.`,
        show_alert: true,
      });
      return;
    }

    const order = await repo.updateOrderStatus(orderId, 'PROCESSING');
    if (!order) return;

    await ctx.answerCallbackQuery({ text: '⚙️ Status diubah ke Diproses & pembeli diberi notifikasi.' });

    // Remove the "Proses" button immediately from the admin card
    const updatedKb = buildAdminOrderKeyboard(
      order.orderId,
      order.paymentProvider === 'static_qris',
      'PROCESSING'
    );
    await ctx.editMessageReplyMarkup({ reply_markup: updatedKb }).catch(() => {});

    await bot.api
      .sendMessage(
        order.userId,
        [
          '⚙️ <b>Pesanan Sedang Diproses Admin!</b>',
          '━━━━━━━━━━━━━━━━━━━',
          '',
          `📋 Order: <code>${escapeHtml(order.orderId)}</code>`,
          `📦 Paket: <b>${escapeHtml(order.productName)}</b>`,
        ].join('\n'),
        { parse_mode: 'HTML' }
      )
      .catch(() => {});
  });

  // Order Action: Complete immediately in 1 click (no note prompt)
  bot.callbackQuery(/^adm:ord:done:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order) return ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
    if (isFinalOrderStatus(order.status)) {
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await ctx.answerCallbackQuery({
        text: `⚠️ Order sudah berstatus ${formatOrderStatus(order.status)}.`,
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery({ text: '✅ Order selesai & pembeli diberi notifikasi!' });
    await repo.deleteAdminSession(ctx.from!.id);
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});
    await finalizeOrderCompletion(ctx, orderId, '', deps, true);
  });

  bot.callbackQuery(/^adm:ord:done_quick:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery({ text: '✅ Order selesai!' });
    await repo.deleteAdminSession(ctx.from!.id);
    await finalizeOrderCompletion(ctx, ctx.match[1], '', deps, false);
  });

  // Order Action: Request Resubmit / OTP
  bot.callbackQuery(/^adm:ord:resub:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order) return ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
    if (isFinalOrderStatus(order.status)) {
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await ctx.answerCallbackQuery({
        text: `⚠️ Order sudah berstatus ${formatOrderStatus(order.status)}.`,
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery();
    const promptMsg = await ctx.reply(
      [
        `🔁 <b>Minta Data Ulang untuk <code>${escapeHtml(orderId)}</code></b>`,
        '',
        'Ketik pesan alasan/instruksi ke pembeli (contoh: <i>Password salah, silakan isi ulang data</i> atau <i>Akun ini tidak memenuhi syarat, silakan ganti akun Google lain</i>):',
      ].join('\n'),
      {
        parse_mode: 'HTML',
        reply_markup: buildCancelAdminInputKeyboard(),
      }
    );

    await repo.saveAdminSession({
      adminId: ctx.from!.id,
      mode: 'ORDER_REQUEST_RESUBMIT',
      payload: { orderId, promptMessageId: promptMsg.message_id },
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
  });

  // Order Action: Cancel Order
  bot.callbackQuery(/^adm:ord:cancel:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order) return ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
    if (isFinalOrderStatus(order.status)) {
      await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await ctx.answerCallbackQuery({
        text: `⚠️ Order sudah berstatus ${formatOrderStatus(order.status)}.`,
        show_alert: true,
      });
      return;
    }

    await ctx.answerCallbackQuery();
    const promptMsg = await ctx.reply(
      `❌ <b>Batalkan Order <code>${escapeHtml(orderId)}</code></b>\n\nKetik alasan pembatalan/info refund untuk dikirim ke pembeli, atau klik tombol di bawah:`,
      {
        parse_mode: 'HTML',
        reply_markup: buildCancelOrderPromptKeyboard(orderId),
      }
    );

    await repo.saveAdminSession({
      adminId: ctx.from!.id,
      mode: 'ORDER_CANCEL_REASON',
      payload: { orderId, promptMessageId: promptMsg.message_id },
      expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
    });
  });

  bot.callbackQuery(/^adm:ord:cancel_quick:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    await ctx.answerCallbackQuery({ text: '❌ Order dibatalkan.' });
    await repo.deleteAdminSession(ctx.from!.id);
    await finalizeOrderCancellation(ctx, ctx.match[1], '', deps);
  });

  // Anti-spam: Block buyer & cancel fraudulent/spam order
  bot.callbackQuery(/^adm:ord:block:([A-Z0-9-]+)$/, async (ctx) => {
    if (!(await ensureAdmin(ctx))) return;
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }

    await repo.blockUser(order.userId, `Blocked from order ${order.orderId}`);
    await repo.updateOrderStatus(order.orderId, 'CANCELLED');
    await repo.deleteUserSession(order.userId);
    await ctx.editMessageReplyMarkup({ reply_markup: { inline_keyboard: [] } }).catch(() => {});
    await ctx.answerCallbackQuery({ text: '🚫 User diblokir & order dibatalkan.', show_alert: true });

    await ctx.reply(
      `🚫 User <code>${order.userId}</code> telah <b>DIBLOKIR</b> dan Order <code>${escapeHtml(order.orderId)}</code> dibatalkan.\n\n<i>Untuk membuka blokir nanti, kirim: <code>/unblock ${order.userId}</code></i>`,
      { parse_mode: 'HTML' }
    );
  });

  // Helper reference kept on closure
  async function finalizeOrderCompletion(
    ctx: Context,
    orderId: string,
    note: string,
    localDeps: AdminHandlerDeps,
    preserveCardText = false
  ) {
    const order = await localDeps.repo.updateOrderStatus(orderId, 'COMPLETED');
    if (!order) {
      await ctx.reply('❌ Order tidak ditemukan.');
      return;
    }
    await localDeps.repo.deleteUserSession(order.userId);
    if (order.adminMessageId && localDeps.config.adminId > 0) {
      await bot.api
        .editMessageReplyMarkup(localDeps.config.adminId, order.adminMessageId, {
          reply_markup: { inline_keyboard: [] },
        })
        .catch(() => {});
    }

    const buyerMsg = [
      '✅ <b>Upgrade Gemini Pro Berhasil!</b>',
      '━━━━━━━━━━━━━━━━━━━',
      '',
      ...(order.accountEmail ? [`📧 Akun: <code>${escapeHtml(order.accountEmail)}</code>`] : []),
      `📋 Order: <code>${escapeHtml(order.orderId)}</code>`,
      `📦 Paket: <b>${escapeHtml(order.productName)}</b>`,
      '',
      '🎉 Akun Google Anda telah berhasil di-upgrade ke <b>Gemini Pro 3 Bulan</b>!',
      note ? `\n💬 <b>Catatan dari Admin:</b>\n${escapeHtml(note)}` : '',
      '',
      '🔒 <b>Note:</b> Segera update password dan 2FA key akun Anda demi keamanan.',
      '⚠️ <b>Penting:</b> Tidak disarankan menghapus payment profile!',
      '',
      `🙏 Terima kasih telah berlangganan di <b>${escapeHtml(localDeps.config.storeName)}</b>!`,
    ]
      .filter((line, idx, arr) => !(line === '' && arr[idx - 1] === ''))
      .join('\n');

    await bot.api.sendMessage(order.userId, buyerMsg, { parse_mode: 'HTML' }).catch(() => {});
    const doneText = `✅ Order <code>${escapeHtml(order.orderId)}</code> ditandai <b>SELESAI</b> &amp; pembeli telah diberi notifikasi.`;
    if (preserveCardText) {
      await ctx.reply(doneText, { parse_mode: 'HTML' });
    } else {
      await editOrReplyAdmin(ctx, doneText);
    }
  }

  async function finalizeOrderCancellation(
    ctx: Context,
    orderId: string,
    reason: string,
    localDeps: AdminHandlerDeps
  ) {
    const order = await localDeps.repo.updateOrderStatus(orderId, 'CANCELLED');
    if (!order) {
      await ctx.reply('❌ Order tidak ditemukan.');
      return;
    }
    await localDeps.repo.deleteUserSession(order.userId);
    if (order.adminMessageId && localDeps.config.adminId > 0) {
      await bot.api
        .editMessageReplyMarkup(localDeps.config.adminId, order.adminMessageId, {
          reply_markup: { inline_keyboard: [] },
        })
        .catch(() => {});
    }

    const buyerMsg = [
      '❌ <b>PESANAN DIBATALKAN</b>',
      '━━━━━━━━━━━━━━━━━━━━━━',
      `🆔 Order  : <code>${escapeHtml(order.orderId)}</code>`,
      `📦 Produk : <b>${escapeHtml(order.productName)}</b>`,
      reason ? `\n💬 <b>Alasan dari Admin:</b>\n${escapeHtml(reason)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    await bot.api.sendMessage(order.userId, buyerMsg, { parse_mode: 'HTML' }).catch(() => {});
    await editOrReplyAdmin(
      ctx,
      `❌ Order <code>${escapeHtml(order.orderId)}</code> dibatalkan dan pembeli telah diberi notifikasi.`
    );
  }

  // Expose helper via cryptoService-backed handler function below
  void cryptoService;
}

/**
 * Handles plain text messages sent by the Admin when they have an active AdminSession.
 * Returns true if the message was consumed by an admin flow.
 */
export async function handleAdminTextInput(ctx: Context, deps: AdminHandlerDeps): Promise<boolean> {
  const userId = ctx.from?.id;
  const text = ctx.message?.text?.trim();
  if (!userId || !text || text.startsWith('/')) return false;
  if (!isAdminUser(userId, deps.config.adminId)) return false;

  const session = await deps.repo.getAdminSession(userId);
  if (!session) return false;

  const { repo, cryptoService } = deps;

  switch (session.mode) {
    case 'SET_MAINTENANCE_MSG': {
      await repo.updateSettings({ maintenanceMessage: text });
      await repo.deleteAdminSession(userId);
      await ctx.reply('✅ Pesan maintenance berhasil diperbarui!', {
        parse_mode: 'HTML',
        reply_markup: new InlineKeyboard().text('⬅️ Kembali ke Panel Admin', 'adm:home'),
      });
      return true;
    }

    case 'ADD_PRODUCT_NAME': {
      await repo.saveAdminSession({
        adminId: userId,
        mode: 'ADD_PRODUCT_PRICE',
        payload: { name: text },
        expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
      });
      await ctx.reply(
        '➕ <b>Tambah Produk Baru (2/3)</b>\n\nKetik <b>Harga Produk</b> dalam angka Rupiah (contoh: <code>45000</code>):',
        { parse_mode: 'HTML', reply_markup: buildCancelAdminInputKeyboard() }
      );
      return true;
    }

    case 'ADD_PRODUCT_PRICE': {
      const price = parseInt(text.replace(/[^0-9]/g, ''), 10);
      if (!Number.isFinite(price) || price < 1000) {
        await ctx.reply('⚠️ Harga tidak valid. Masukkan angka minimal 1000 (contoh: <code>45000</code>):', {
          parse_mode: 'HTML',
          reply_markup: buildCancelAdminInputKeyboard(),
        });
        return true;
      }
      await repo.saveAdminSession({
        adminId: userId,
        mode: 'ADD_PRODUCT_DESC',
        payload: { ...session.payload, price },
        expiresAt: new Date(Date.now() + ADMIN_SESSION_TTL_MS).toISOString(),
      });
      await ctx.reply(
        '➕ <b>Tambah Produk Baru (3/3)</b>\n\nKetik <b>Deskripsi Singkat Produk</b>:',
        { parse_mode: 'HTML', reply_markup: buildCancelAdminInputKeyboard() }
      );
      return true;
    }

    case 'ADD_PRODUCT_DESC': {
      const name = String(session.payload.name || 'Produk Baru');
      const price = Number(session.payload.price || 0);
      const created = await repo.createProduct({
        slug: slugify(name),
        name,
        description: text,
        price,
        requiredFields: ['email', 'password', '2fa'],
        isActive: true,
        inStock: true,
      });
      await repo.deleteAdminSession(userId);
      await ctx.reply(buildProductSummaryText(created), {
        parse_mode: 'HTML',
        reply_markup: buildAdminProductManageKeyboard(created),
      });
      return true;
    }

    case 'EDIT_PRODUCT_PRICE': {
      const price = parseInt(text.replace(/[^0-9]/g, ''), 10);
      if (!Number.isFinite(price) || price < 1000) {
        await ctx.reply('⚠️ Harga tidak valid. Masukkan angka minimal 1000:', {
          reply_markup: buildCancelAdminInputKeyboard(),
        });
        return true;
      }
      const id = Number(session.payload.productId);
      const updated = await repo.updateProduct(id, { price });
      await repo.deleteAdminSession(userId);
      if (updated) {
        await ctx.reply(buildProductSummaryText(updated), {
          parse_mode: 'HTML',
          reply_markup: buildAdminProductManageKeyboard(updated),
        });
      }
      return true;
    }

    case 'EDIT_PRODUCT_NAME': {
      const id = Number(session.payload.productId);
      const updated = await repo.updateProduct(id, { name: text });
      await repo.deleteAdminSession(userId);
      if (updated) {
        await ctx.reply(buildProductSummaryText(updated), {
          parse_mode: 'HTML',
          reply_markup: buildAdminProductManageKeyboard(updated),
        });
      }
      return true;
    }

    case 'EDIT_PRODUCT_DESC': {
      const id = Number(session.payload.productId);
      const updated = await repo.updateProduct(id, { description: text });
      await repo.deleteAdminSession(userId);
      if (updated) {
        await ctx.reply(buildProductSummaryText(updated), {
          parse_mode: 'HTML',
          reply_markup: buildAdminProductManageKeyboard(updated),
        });
      }
      return true;
    }

    case 'ORDER_COMPLETE_NOTE': {
      const orderId = String(session.payload.orderId || '');
      const promptMessageId = Number(session.payload.promptMessageId || 0);
      await repo.deleteAdminSession(userId);
      if (promptMessageId > 0) {
        await ctx.api
          .editMessageReplyMarkup(userId, promptMessageId, { reply_markup: { inline_keyboard: [] } })
          .catch(() => {});
      }
      const order = await repo.updateOrderStatus(orderId, 'COMPLETED');
      if (!order) {
        await ctx.reply('❌ Order tidak ditemukan.');
        return true;
      }
      await repo.deleteUserSession(order.userId);
      if (order.adminMessageId && deps.config.adminId > 0) {
        await ctx.api
          .editMessageReplyMarkup(deps.config.adminId, order.adminMessageId, {
            reply_markup: { inline_keyboard: [] },
          })
          .catch(() => {});
      }
      await ctx.api
        .sendMessage(
          order.userId,
          [
            '🎉 <b>PESANAN ANDA SELESAI!</b>',
            '━━━━━━━━━━━━━━━━━━━━━━',
            `🆔 Order  : <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk : <b>${escapeHtml(order.productName)}</b>`,
            `📌 Status : ${formatOrderStatus('COMPLETED')}`,
            '',
            `💬 <b>Catatan dari Admin:</b>\n${escapeHtml(text)}`,
            '',
            'Terima kasih sudah berbelanja! 🙏',
          ].join('\n'),
          { parse_mode: 'HTML' }
        )
        .catch(() => {});

      await ctx.reply(`✅ Order <code>${escapeHtml(order.orderId)}</code> ditandai <b>SELESAI</b> & catatan terkirim ke pembeli.`, {
        parse_mode: 'HTML',
      });
      return true;
    }

    case 'ORDER_REQUEST_RESUBMIT': {
      const orderId = String(session.payload.orderId || '');
      const promptMessageId = Number(session.payload.promptMessageId || 0);
      await repo.deleteAdminSession(userId);
      if (promptMessageId > 0) {
        await ctx.api
          .editMessageReplyMarkup(userId, promptMessageId, { reply_markup: { inline_keyboard: [] } })
          .catch(() => {});
      }
      const existing = await repo.getOrderById(orderId);
      if (!existing || isFinalOrderStatus(existing.status)) {
        await ctx.reply('⚠️ Order tidak ditemukan atau sudah selesai/dibatalkan.');
        return true;
      }
      const order = await repo.updateOrderStatus(orderId, 'AWAITING_RESUBMIT');
      if (!order) return true;

      // Open 24h RESUBMIT_DATA session + attach structured refill button so buyer NEVER needs to pay again
      await repo.saveUserSession({
        telegramId: order.userId,
        mode: 'RESUBMIT_DATA',
        orderId: order.orderId,
        fields: [],
        stepIndex: 0,
        encryptedPayload: cryptoService.encryptJson({}),
        expiresAt: new Date(Date.now() + RESUBMIT_SESSION_TTL_MS).toISOString(),
      });

      await ctx.api
        .sendMessage(
          order.userId,
          [
            '🔁 <b>ADMIN MEMINTA DATA ULANG</b>',
            '━━━━━━━━━━━━━━━━━━━━━━',
            `🆔 Order  : <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk : <b>${escapeHtml(order.productName)}</b>`,
            '',
            `💬 <b>Pesan Admin:</b>\n${escapeHtml(text)}`,
            '',
            'Anda <b>tidak perlu membayar lagi</b>. Klik tombol di bawah untuk isi ulang form (Email, Password, 2FA) atau langsung ketik balasan di chat ini:',
          ].join('\n'),
          {
            parse_mode: 'HTML',
            reply_markup: buildResubmitChoiceKeyboard(order.orderId),
          }
        )
        .catch(() => {});

      await ctx.reply(
        `🔁 Permintaan data ulang untuk <code>${escapeHtml(order.orderId)}</code> terkirim ke pembeli (tanpa perlu bayar ulang).`,
        { parse_mode: 'HTML' }
      );
      return true;
    }

    case 'ORDER_CANCEL_REASON': {
      const orderId = String(session.payload.orderId || '');
      const promptMessageId = Number(session.payload.promptMessageId || 0);
      await repo.deleteAdminSession(userId);
      if (promptMessageId > 0) {
        await ctx.api
          .editMessageReplyMarkup(userId, promptMessageId, { reply_markup: { inline_keyboard: [] } })
          .catch(() => {});
      }
      const existing = await repo.getOrderById(orderId);
      if (!existing || isFinalOrderStatus(existing.status)) {
        await ctx.reply('⚠️ Order tidak ditemukan atau sudah selesai/dibatalkan.');
        return true;
      }
      const order = await repo.updateOrderStatus(orderId, 'CANCELLED');
      if (!order) return true;
      await repo.deleteUserSession(order.userId);
      if (order.adminMessageId && deps.config.adminId > 0) {
        await ctx.api
          .editMessageReplyMarkup(deps.config.adminId, order.adminMessageId, {
            reply_markup: { inline_keyboard: [] },
          })
          .catch(() => {});
      }
      await ctx.api
        .sendMessage(
          order.userId,
          [
            '❌ <b>PESANAN DIBATALKAN</b>',
            '━━━━━━━━━━━━━━━━━━━━━━',
            `🆔 Order  : <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk : <b>${escapeHtml(order.productName)}</b>`,
            '',
            `💬 <b>Alasan dari Admin:</b>\n${escapeHtml(text)}`,
          ].join('\n'),
          { parse_mode: 'HTML' }
        )
        .catch(() => {});

      await ctx.reply(`❌ Order <code>${escapeHtml(order.orderId)}</code> dibatalkan & pembeli telah diberi notifikasi.`, {
        parse_mode: 'HTML',
      });
      return true;
    }

    default:
      return false;
  }
}
