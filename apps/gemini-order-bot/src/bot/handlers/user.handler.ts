import { Bot, Context, InputFile } from 'grammy';
import type { BotConfig } from '../../config/env.js';
import type { IStoreRepository } from '../../repositories/store.repository.js';
import type { CryptoService } from '../../services/crypto.service.js';
import { buildFormStepKeyboard, type OrderService } from '../../services/order.service.js';
import type { IPaymentProvider } from '../../services/payment/payment.interface.js';
import { generateQrisPngBuffer } from '../../services/qr.service.js';
import type { FormFieldKey, OrderRecord } from '../../types/index.js';
import {
  escapeHtml,
  formatDateWib,
  formatFieldsLabel,
  formatOrderStatus,
  formatRupiah,
  formatStepAck,
  formatStepPrompt,
  getFieldDefinition,
  getFieldIcon,
  isValid2faKey,
  isValidEmail,
  normalize2faKey,
} from '../../utils/format.js';
import {
  buildCatalogKeyboard,
  buildContactAdminKeyboard,
  buildFormConfirmKeyboard,
  buildMainMenuKeyboard,
  buildMainReplyKeyboard,
  buildProductDetailKeyboard,
  buildQrisPaymentKeyboard,
  buildUserOrdersKeyboard,
  REPLY_BTN,
} from '../keyboards/user.keyboard.js';
import { isAdminUser } from '../middlewares/maintenance.middleware.js';

export interface UserHandlerDeps {
  repo: IStoreRepository;
  paymentProvider: IPaymentProvider;
  cryptoService: CryptoService;
  orderService: OrderService;
  config: BotConfig;
}

async function safeEditOrReply(
  ctx: Context,
  text: string,
  replyMarkup?: ReturnType<typeof buildMainMenuKeyboard>
): Promise<void> {
  try {
    if (ctx.callbackQuery?.message && 'text' in ctx.callbackQuery.message) {
      await ctx.editMessageText(text, {
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        reply_markup: replyMarkup,
      });
      return;
    }
  } catch {
    // Fallback to new message if original was a photo or unmodified
  }
  await ctx.reply(text, {
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_markup: replyMarkup,
  });
}

function buildHomeText(
  storeName: string,
  storeOpen: boolean,
  isAdmin: boolean,
  isEmergencyStopped: boolean,
  firstName = 'Kak',
  userId = 0
): string {
  const roleBadge = isAdmin ? ' | Admin' : '';
  const lines = [
    `⚡ <b>${escapeHtml(storeName.toUpperCase())}</b> ⚡`,
    '━━━━━━━━━━━━━━━━━━━',
    '🤖 Order Gemini Pro • Pembayaran QRIS',
    `👤 Hi, <b>${escapeHtml(firstName)}${roleBadge}</b>!`,
    `🆔 ID: <code>${userId}</code>`,
    '━━━━━━━━━━━━━━━━━━━',
    'Silakan gunakan menu keyboard di bawah untuk bernavigasi:',
  ];

  if (isEmergencyStopped) {
    lines.push(
      '',
      isAdmin
        ? '🚨 <b>[ADMIN] Mode Stop Darurat sedang AKTIF (order baru diblokir).</b>'
        : '⚠️ <i>Status: Order sedang maintenance sementara. Menu lain tetap dapat diakses.</i>'
    );
  } else if (!storeOpen) {
    lines.push('', '🌙 <i>Status Toko: Sedang Tutup Sementara (order baru dijeda).</i>');
  }

  return lines.join('\n');
}

function buildSummaryText(order: OrderRecord, fields: FormFieldKey[], answers: Record<string, string>): string {
  const lines = [
    '📋 <b>Konfirmasi Data Pesanan</b>',
    '━━━━━━━━━━━━━━━━━━━',
    `🆔 Order: <code>${escapeHtml(order.orderId)}</code>`,
    `📦 Paket: <b>${escapeHtml(order.productName)}</b>`,
  ];

  for (const key of fields) {
    const def = getFieldDefinition(key);
    const icon = getFieldIcon(key);
    const val = answers[key] || '';
    const shown = val ? `<code>${escapeHtml(val)}</code>` : '<i>(dilewati)</i>';
    lines.push(`${icon} <b>${escapeHtml(def.label)}:</b> ${shown}`);
  }

  lines.push('━━━━━━━━━━━━━━━━━━━', 'Pastikan data sudah benar:');
  return lines.join('\n');
}

const STATIC_QRIS_PROOF_GRACE_MS = 45 * 60_000;
const RESUBMIT_SESSION_TTL_MS = 24 * 60 * 60_000;

function getProofDeadlineMs(order: OrderRecord): number {
  const base = new Date(order.paymentExpiresAt).getTime();
  return order.paymentProvider === 'static_qris' ? base + STATIC_QRIS_PROOF_GRACE_MS : base;
}

async function getActiveSessionNotice(userId: number | undefined, repo: IStoreRepository): Promise<string> {
  if (!userId) return '';
  const session = await repo.getUserSession(userId);
  if (!session) return '';
  if (session.mode === 'UPLOAD_PROOF') {
    return `\n\nℹ️ <i>Sesi aktif: Order <code>${escapeHtml(session.orderId)}</code> sedang menunggu foto bukti transfer Anda.</i>`;
  }
  if (session.mode === 'RESUBMIT_DATA') {
    return `\n\nℹ️ <i>Sesi aktif: Order <code>${escapeHtml(session.orderId)}</code> sedang menunggu balasan data ulang Anda.</i>`;
  }
  if (session.mode === 'ORDER_FORM') {
    const field = session.fields[session.stepIndex];
    const waiting = field ? getFieldDefinition(field).label : 'Konfirmasi Kirim';
    return `\n\nℹ️ <i>Sesi aktif: Order <code>${escapeHtml(session.orderId)}</code> sedang menunggu input <b>${escapeHtml(waiting)}</b>.</i>`;
  }
  return '';
}

export function registerUserHandlers(bot: Bot, deps: UserHandlerDeps): void {
  const { repo, paymentProvider, cryptoService, orderService, config } = deps;

  const showHome = async (ctx: Context) => {
    const settings = await repo.getSettings();
    const userId = ctx.from?.id || 0;
    const firstName = ctx.from?.first_name || 'Kak';
    const isAdmin = isAdminUser(userId, config.adminId);
    const isStopped = config.emergencyStopEnv || settings.emergencyStop;
    const text = buildHomeText(config.storeName, settings.storeOpen, isAdmin, isStopped, firstName, userId);

    // Send bottom persistent Reply Keyboard on /start or fresh reply; inline menu when editing callback
    if (ctx.callbackQuery) {
      await safeEditOrReply(ctx, text, buildMainMenuKeyboard(isAdmin));
    } else {
      await ctx.reply(text, {
        parse_mode: 'HTML',
        reply_markup: buildMainReplyKeyboard(isAdmin, isStopped),
      });
    }
  };

  const renderProductDetail = async (ctx: Context, product: Awaited<ReturnType<typeof repo.getProductById>>, showBackToCatalog = true) => {
    if (!product || !product.isActive) {
      await safeEditOrReply(ctx, '❌ Produk tidak ditemukan atau sedang tidak aktif.', buildMainMenuKeyboard());
      return;
    }

    const stockText = product.inStock ? '🟢 Tersedia' : '🔴 Stok Habis';
    const contactLine = config.adminContactUsername
      ? `💬 Kendala order/bot? Hubungi admin: @${escapeHtml(config.adminContactUsername)}`
      : '💬 Kendala order/bot? Klik menu <b>💬 Hubungi Admin</b>.';

    const text = [
      `✨ <b>${escapeHtml(product.name.toUpperCase())}</b>`,
      '━━━━━━━━━━━━━━━━━━━',
      `💰 Harga: <b>${formatRupiah(product.price)} (Nett)</b> | 📊 Stok: ${stockText}`,
      '━━━━━━━━━━━━━━━━━━━',
      escapeHtml(product.description || 'Tidak ada deskripsi tambahan.'),
      '',
      contactLine,
    ].join('\n');

    await safeEditOrReply(ctx, text, buildProductDetailKeyboard(product, showBackToCatalog));
  };

  const showCatalog = async (ctx: Context) => {
    const settings = await repo.getSettings();
    if (!settings.storeOpen && !isAdminUser(ctx.from?.id, config.adminId)) {
      await safeEditOrReply(ctx, settings.closedMessage, buildMainMenuKeyboard(false));
      return;
    }

    const products = await repo.listProducts(true);
    if (products.length === 0) {
      await safeEditOrReply(
        ctx,
        '📦 <b>Katalog Produk</b>\n\nBelum ada produk yang tersedia saat ini. Silakan cek kembali nanti.',
        buildMainMenuKeyboard(isAdminUser(ctx.from?.id, config.adminId))
      );
      return;
    }

    // If store has only 1 active product, jump straight to its full detail + Buy QRIS button
    if (products.length === 1) {
      await renderProductDetail(ctx, products[0], false);
      return;
    }

    const text = [
      '🛒 <b>Pilih Paket Gemini Pro</b>',
      '',
      'Klik salah satu paket di bawah untuk melihat detail & harga:',
    ].join('\n');

    await safeEditOrReply(ctx, text, buildCatalogKeyboard(products));
  };

  const showUserOrders = async (ctx: Context) => {
    const userId = ctx.from?.id;
    if (!userId) return;

    const orders = await repo.listOrdersByUser(userId, 8);
    if (orders.length === 0) {
      await safeEditOrReply(
        ctx,
        '📦 <b>Pesanan Saya</b>\n\nAnda belum memiliki riwayat pesanan. Yuk mulai order sekarang!',
        buildMainMenuKeyboard(isAdminUser(userId, config.adminId))
      );
      return;
    }

    const lines = ['📦 <b>Riwayat Pesanan Anda (Terbaru)</b>', ''];
    for (const o of orders) {
      lines.push(
        `🆔 <code>${escapeHtml(o.orderId)}</code>`,
        `📦 ${escapeHtml(o.productName)} — <b>${formatRupiah(o.amount)}</b>`,
        `📌 ${formatOrderStatus(o.status)}`,
        `🕒 ${formatDateWib(o.createdAt)}`,
        ''
      );
    }

    const notice = await getActiveSessionNotice(userId, repo);
    await safeEditOrReply(ctx, lines.join('\n') + notice, buildUserOrdersKeyboard(orders));
  };

  const showHelp = async (ctx: Context) => {
    const notice = await getActiveSessionNotice(ctx.from?.id, repo);
    const text = [
      '📖 <b>PANDUAN &amp; SYARAT KETENTUAN</b>',
      '━━━━━━━━━━━━━━━━━━━',
      '',
      '⚡ <b>PANDUAN UPGRADE:</b>',
      '1️⃣ <b>Kredensial Akun:</b> Pastikan email &amp; password akun Google Anda benar (disarankan memakai email kedua, bukan email utama).',
      '2️⃣ <b>Wajib 2FA Secret Key (32 karakter):</b> Aktifkan 2FA pada akun Google Anda dan salin 2FA Secret Key untuk proses upgrade.',
      '👉 <a href="https://myaccount.google.com/signinoptions/two-step-verification">Aktifkan 2FA Google</a> | <a href="https://setup2fa.com/">Panduan Setup 2FA</a>',
      '3️⃣ <b>Pembayaran QRIS:</b> Pilih paket di <b>🛒 Katalog Produk</b>, bayar via QRIS, kirim foto bukti transfer, lalu lengkapi data akun.',
      '',
      '⚠️ <b>SYARAT &amp; KETENTUAN:</b>',
      '1️⃣ <b>Hapus Payment Profile:</b> Sebelum upgrade, Anda wajib menghapus profil pembayaran Google terlebih dahulu.',
      '👉 <a href="https://pay.google.com/payments/home#settings">Buka Pengaturan Payment Profile</a>',
      '2️⃣ <b>Keluar Grup Keluarga:</b> Akun Google harus tanpa keluarga atau sudah keluar dari grup Family.',
      '👉 <a href="https://myaccount.google.com/family/details">Cek / Keluar Grup Keluarga</a>',
      '',
      '📌 <b>Catatan Penting:</b>',
      '🔒 Keamanan data terjaga — pesan kredensial otomatis dihapus dari chat bot setelah diproses.',
      '🚫 <b>No Garansi / No Refund</b> setelah akun berhasil ter-upgrade ke Gemini Pro (membeli berarti setuju).',
      '⚠️ Setelah upgrade berhasil, segera ganti password/2FA dan tidak disarankan menghapus payment profile.',
      `🕒 <b>Jam Operasional:</b> ${escapeHtml(config.operatingHours)}`,
    ].join('\n');

    await safeEditOrReply(ctx, text + notice, buildMainMenuKeyboard(isAdminUser(ctx.from?.id, config.adminId)));
  };

  const showContactAdmin = async (ctx: Context) => {
    const notice = await getActiveSessionNotice(ctx.from?.id, repo);
    const usernameLine = config.adminContactUsername
      ? `👤 Admin: @${escapeHtml(config.adminContactUsername)}`
      : '👤 Admin siap membantu melalui tombol chat langsung di bawah.';

    const text = [
      '💬 <b>HUBUNGI ADMIN</b>',
      '━━━━━━━━━━━━━━━━━━━',
      usernameLine,
      `🕒 Jam Operasional: <b>${escapeHtml(config.operatingHours)}</b>`,
      '━━━━━━━━━━━━━━━━━━━',
      'Ada kendala pembayaran, pertanyaan produk, atau butuh bantuan order?',
      'Klik tombol di bawah untuk langsung chat pribadi dengan Admin di Telegram:',
    ].join('\n');

    await safeEditOrReply(ctx, text + notice, buildContactAdminKeyboard(config.adminContactUsername, config.adminId));
  };

  // Commands
  bot.command('start', showHome);
  bot.command('catalog', showCatalog);
  bot.command('orders', showUserOrders);
  bot.command('help', showHelp);

  // Persistent Reply Keyboard navigation
  bot.hears(REPLY_BTN.CATALOG, showCatalog);
  bot.hears(REPLY_BTN.HISTORY, showUserOrders);
  bot.hears(REPLY_BTN.GUIDE, showHelp);
  bot.hears(REPLY_BTN.CONTACT, showContactAdmin);

  // Main menu callbacks
  bot.callbackQuery('menu:home', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showHome(ctx);
  });

  bot.callbackQuery('menu:catalog', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showCatalog(ctx);
  });

  bot.callbackQuery('menu:orders', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showUserOrders(ctx);
  });

  bot.callbackQuery('menu:help', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showHelp(ctx);
  });

  bot.callbackQuery('menu:contact', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showContactAdmin(ctx);
  });

  // View Product Detail
  bot.callbackQuery(/^prod:view:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const productId = parseInt(ctx.match[1], 10);
    const product = await repo.getProductById(productId);
    const allActive = await repo.listProducts(true);
    await renderProductDetail(ctx, product, allActive.length > 1);
  });

  // Checkout -> Generate Dynamic QRIS
  bot.callbackQuery(/^prod:buy:(\d+)$/, async (ctx) => {
    const user = ctx.from;
    if (!user) return;

    const settings = await repo.getSettings();
    if (!settings.storeOpen && !isAdminUser(user.id, config.adminId)) {
      await ctx.answerCallbackQuery({ text: '🌙 Toko sedang tutup sementara.', show_alert: true });
      await safeEditOrReply(ctx, settings.closedMessage, buildMainMenuKeyboard(false));
      return;
    }

    const productId = parseInt(ctx.match[1], 10);
    const product = await repo.getProductById(productId);
    if (!product || !product.isActive || !product.inStock) {
      await ctx.answerCallbackQuery({ text: 'Produk sedang tidak tersedia/habis.', show_alert: true });
      return;
    }

    // Anti-spam protection for static_qris: max 1 unverified order at a time per non-admin buyer
    if (paymentProvider.name === 'static_qris' && !isAdminUser(user.id, config.adminId)) {
      const unverifiedCount = await repo.countUserUnverifiedOrders(user.id);
      if (unverifiedCount >= 1) {
        await ctx.answerCallbackQuery({
          text: '⚠️ Anda masih punya pesanan aktif yang belum selesai/menunggu verifikasi.',
          show_alert: true,
        });
        await ctx.reply(
          '⚠️ <b>Anda Masih Memiliki Pesanan Aktif</b>\n\nSelesaikan pembayaran/verifikasi pesanan sebelumnya (atau batalkan di menu <b>📜 History Transaksi</b>) sebelum membuat pesanan baru.',
          { parse_mode: 'HTML', reply_markup: buildMainMenuKeyboard(false) }
        );
        return;
      }
    }

    await ctx.answerCallbackQuery({ text: '⏳ Membuat kode QRIS...' });

    try {
      const order = await orderService.createOrderWithQris(
        { id: user.id, username: user.username, firstName: user.first_name },
        product
      );

      const isStaticQris = paymentProvider.name === 'static_qris';
      const caption = isStaticQris
        ? [
            '💳 <b>PEMBAYARAN QRIS</b>',
            '━━━━━━━━━━━━━━━━━━━━━━',
            `🆔 Order ID : <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk   : <b>${escapeHtml(order.productName)}</b>`,
            `💰 Total    : <b>${formatRupiah(order.amount)}</b>`,
            `⏳ Batas    : ${formatDateWib(order.paymentExpiresAt)}`,
            '━━━━━━━━━━━━━━━━━━━━━━',
            ...(config.staticQrisInjectAmount
              ? []
              : [`Masukkan nominal: <code>${order.amount}</code> (tap untuk copy).`]),
            '📸 Setelah bayar, kirim <b>foto bukti transfer</b> di chat ini.',
          ].join('\n')
        : [
            '💳 <b>PEMBAYARAN QRIS DINAMIS</b>',
            '━━━━━━━━━━━━━━━━━━━━━━',
            `🆔 Order ID : <code>${escapeHtml(order.orderId)}</code>`,
            `📦 Produk   : <b>${escapeHtml(order.productName)}</b>`,
            `💰 Total    : <b>${formatRupiah(order.amount)}</b>`,
            `⏳ Batas    : ${formatDateWib(order.paymentExpiresAt)}`,
            '━━━━━━━━━━━━━━━━━━━━━━',
            'Scan QRIS di atas lewat e-wallet atau mobile banking (GoPay, OVO, DANA, ShopeePay, BCA, Mandiri, BRI, dll).',
            '',
            '<i>⚡ Pembayaran terverifikasi otomatis. Jika sudah bayar tapi belum masuk dalam 10 detik, klik <b>🔄 Cek Status Pembayaran</b>.</i>',
          ].join('\n');

      const keyboard = buildQrisPaymentKeyboard(order.orderId, paymentProvider.name);

      if (order.qrString) {
        const pngBuffer = await generateQrisPngBuffer(order.qrString);
        await ctx.replyWithPhoto(new InputFile(pngBuffer, `qris-${order.orderId}.png`), {
          caption,
          parse_mode: 'HTML',
          reply_markup: keyboard,
        });
      } else if (order.qrUrl) {
        await ctx.replyWithPhoto(order.qrUrl, {
          caption,
          parse_mode: 'HTML',
          reply_markup: keyboard,
        });
      } else {
        await ctx.reply(caption, {
          parse_mode: 'HTML',
          reply_markup: keyboard,
        });
      }

      // For static_qris, immediately arm UPLOAD_PROOF session (includes +45m grace period so late transfers aren't rejected)
      if (isStaticQris) {
        const proofDeadlineIso = new Date(getProofDeadlineMs(order)).toISOString();
        await repo.saveUserSession({
          telegramId: user.id,
          mode: 'UPLOAD_PROOF',
          orderId: order.orderId,
          fields: [],
          stepIndex: 0,
          encryptedPayload: cryptoService.encryptJson({}),
          expiresAt: proofDeadlineIso,
        });
      }
    } catch (err) {
      console.error('Failed to create QRIS order:', err);
      await ctx.reply(
        '❌ Maaf, gagal membuat kode QRIS saat ini. Silakan coba beberapa saat lagi atau hubungi admin.',
        { parse_mode: 'HTML' }
      );
    }
  });

  // Fallback Manual Check Payment Status
  bot.callbackQuery(/^pay:check:([A-Z0-9-]+)$/, async (ctx) => {
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order || order.userId !== ctx.from?.id) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }

    if (order.status !== 'PENDING_PAYMENT') {
      await ctx.answerCallbackQuery({ text: `Status saat ini: ${formatOrderStatus(order.status)}`, show_alert: true });
      return;
    }

    if (new Date(order.paymentExpiresAt).getTime() <= Date.now()) {
      await repo.updateOrderStatus(order.orderId, 'EXPIRED');
      await ctx.answerCallbackQuery({ text: '⌛ Pembayaran QRIS sudah kedaluwarsa.', show_alert: true });
      await ctx.reply(
        `⌛ Order <code>${escapeHtml(order.orderId)}</code> sudah melewati batas waktu pembayaran. Silakan buat pesanan baru jika ingin melanjutkan.`,
        { parse_mode: 'HTML', reply_markup: buildMainMenuKeyboard(isAdminUser(ctx.from?.id, config.adminId)) }
      );
      return;
    }

    try {
      const check = await paymentProvider.checkStatus(order.orderId, order.paymentRef);
      if (check.status === 'PAID') {
        await ctx.answerCallbackQuery({ text: '✅ Pembayaran terkonfirmasi!' });
        await orderService.handlePaymentConfirmed(order.orderId, bot.api);
      } else if (check.status === 'EXPIRED' || check.status === 'FAILED') {
        await repo.updateOrderStatus(order.orderId, check.status === 'EXPIRED' ? 'EXPIRED' : 'CANCELLED');
        await ctx.answerCallbackQuery({ text: 'Pembayaran kedaluwarsa/gagal.', show_alert: true });
      } else {
        await ctx.answerCallbackQuery({
          text: '⏳ Pembayaran belum terdeteksi. Pastikan transfer QRIS sudah berhasil lalu coba cek lagi.',
          show_alert: true,
        });
      }
    } catch (err) {
      console.error('Check payment error:', err);
      await ctx.answerCallbackQuery({ text: 'Gagal memeriksa status ke gateway. Coba lagi sebentar.', show_alert: true });
    }
  });

  // Mock Payment Simulation Button (ONLY works when PAYMENT_PROVIDER=mock)
  bot.callbackQuery(/^pay:mock:([A-Z0-9-]+)$/, async (ctx) => {
    if (paymentProvider.name !== 'mock') {
      await ctx.answerCallbackQuery({ text: 'Mode simulasi tidak aktif.', show_alert: true });
      return;
    }
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order || order.userId !== ctx.from?.id) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }
    if (order.status !== 'PENDING_PAYMENT') {
      await ctx.answerCallbackQuery({ text: 'Order ini sudah diproses sebelumnya.', show_alert: true });
      return;
    }

    await ctx.answerCallbackQuery({ text: '🧪 Simulasi pembayaran berhasil!' });
    await orderService.handlePaymentConfirmed(order.orderId, bot.api);
  });

  // Static QRIS: Prompt buyer to send transfer proof photo
  bot.callbackQuery(/^pay:proof:([A-Z0-9-]+)$/, async (ctx) => {
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order || order.userId !== ctx.from?.id) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }

    if (order.status !== 'PENDING_PAYMENT') {
      await ctx.answerCallbackQuery({ text: `Status saat ini: ${formatOrderStatus(order.status)}`, show_alert: true });
      return;
    }

    const proofDeadlineMs = getProofDeadlineMs(order);
    if (proofDeadlineMs <= Date.now()) {
      await repo.updateOrderStatus(order.orderId, 'EXPIRED');
      await repo.deleteUserSession(order.userId);
      await ctx.answerCallbackQuery({ text: '⌛ Batas waktu pembayaran sudah habis.', show_alert: true });
      await ctx.reply(
        `⌛ Order <code>${escapeHtml(order.orderId)}</code> sudah melewati batas waktu.\nJika Anda sudah terlanjur transfer, klik tombol di bawah untuk menghubungi Admin dengan bukti transfer Anda:`,
        { parse_mode: 'HTML', reply_markup: buildContactAdminKeyboard(config.adminContactUsername, config.adminId) }
      );
      return;
    }

    await repo.saveUserSession({
      telegramId: order.userId,
      mode: 'UPLOAD_PROOF',
      orderId: order.orderId,
      fields: [],
      stepIndex: 0,
      encryptedPayload: cryptoService.encryptJson({}),
      expiresAt: new Date(proofDeadlineMs).toISOString(),
    });

    await ctx.answerCallbackQuery();
    await ctx.reply(
      `📸 Silakan kirim <b>foto bukti transfer</b> untuk Order <code>${escapeHtml(order.orderId)}</code> (<b>${formatRupiah(order.amount)}</b>) di chat ini.`,
      { parse_mode: 'HTML' }
    );
  });

  // Cancel Unpaid Order
  bot.callbackQuery(/^pay:cancel:([A-Z0-9-]+)$/, async (ctx) => {
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order || order.userId !== ctx.from?.id) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }
    if (order.status !== 'PENDING_PAYMENT') {
      await ctx.answerCallbackQuery({ text: 'Order tidak dapat dibatalkan karena sudah dibayar/selesai.', show_alert: true });
      return;
    }

    await repo.updateOrderStatus(order.orderId, 'CANCELLED');
    await repo.deleteUserSession(order.userId);
    await ctx.answerCallbackQuery({ text: 'Pesanan dibatalkan.' });
    await ctx.reply(`❌ Pesanan <code>${escapeHtml(order.orderId)}</code> berhasil dibatalkan.`, {
      parse_mode: 'HTML',
      reply_markup: buildMainMenuKeyboard(isAdminUser(ctx.from?.id, config.adminId)),
    });
  });

  // Resume Form for PAID_AWAITING_DATA / AWAITING_RESUBMIT orders
  bot.callbackQuery(/^form:resume:([A-Z0-9-]+)$/, async (ctx) => {
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order || order.userId !== ctx.from?.id) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }

    if (order.status === 'PAID_AWAITING_DATA') {
      await ctx.answerCallbackQuery();
      const product = await repo.getProductById(order.productId);
      const fields = product?.requiredFields?.length ? product.requiredFields : (['email', 'password', '2fa'] as FormFieldKey[]);
      await orderService.startUserFormSession(order, fields, bot.api);
      return;
    }

    if (order.status === 'AWAITING_RESUBMIT') {
      await ctx.answerCallbackQuery();
      await repo.saveUserSession({
        telegramId: order.userId,
        mode: 'RESUBMIT_DATA',
        orderId: order.orderId,
        fields: [],
        stepIndex: 0,
        encryptedPayload: cryptoService.encryptJson({}),
        expiresAt: new Date(Date.now() + RESUBMIT_SESSION_TTL_MS).toISOString(),
      });
      await ctx.reply(
        `💬 Silakan ketik dan kirim balasan data ulang untuk Order <code>${escapeHtml(order.orderId)}</code> sekarang:`,
        { parse_mode: 'HTML' }
      );
      return;
    }

    await ctx.answerCallbackQuery({ text: 'Order ini tidak sedang menunggu data.', show_alert: true });
  });

  // Refill Full Validated Form (Email -> Password -> 2FA) for AWAITING_RESUBMIT without re-paying
  bot.callbackQuery(/^form:refill:([A-Z0-9-]+)$/, async (ctx) => {
    const orderId = ctx.match[1];
    const order = await repo.getOrderById(orderId);
    if (!order || order.userId !== ctx.from?.id) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }

    if (order.status !== 'AWAITING_RESUBMIT' && order.status !== 'PAID_AWAITING_DATA') {
      await ctx.answerCallbackQuery({ text: 'Order ini tidak sedang menunggu isi ulang data.', show_alert: true });
      return;
    }

    await ctx.answerCallbackQuery({ text: '📝 Memulai pengisian ulang data...' });
    const product = await repo.getProductById(order.productId);
    const fields = product?.requiredFields?.length ? product.requiredFields : (['email', 'password', '2fa'] as FormFieldKey[]);
    await orderService.startUserFormSession(
      order,
      fields,
      bot.api,
      '🔁 <b>Pengisian Ulang Data (Tanpa Bayar Lagi)</b>'
    );
  });

  // Form Step: Skip optional field
  bot.callbackQuery(/^form:skip:([A-Z0-9-]+)$/, async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;

    const session = await repo.getUserSession(userId);
    if (!session || session.mode !== 'ORDER_FORM' || session.orderId !== ctx.match[1]) {
      await ctx.answerCallbackQuery({ text: 'Sesi pengisian sudah berakhir. Cek /orders untuk melanjutkan.', show_alert: true });
      return;
    }

    const currentKey = session.fields[session.stepIndex];
    if (!currentKey || !getFieldDefinition(currentKey).skippable) {
      await ctx.answerCallbackQuery({ text: 'Langkah ini wajib diisi.', show_alert: true });
      return;
    }

    await ctx.answerCallbackQuery({ text: 'Langkah dilewati.' });
    const answers = cryptoService.decryptJson(session.encryptedPayload);
    answers[currentKey] = '';
    await advanceOrderForm(ctx, session.orderId, session.fields, session.stepIndex + 1, answers, deps, currentKey, '');
  });

  // Form Step: Restart form from step 1
  bot.callbackQuery(/^form:restart:([A-Z0-9-]+)$/, async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;
    const order = await repo.getOrderById(ctx.match[1]);
    if (
      !order ||
      order.userId !== userId ||
      (order.status !== 'PAID_AWAITING_DATA' && order.status !== 'AWAITING_RESUBMIT')
    ) {
      await ctx.answerCallbackQuery({ text: 'Order tidak valid untuk diulang.', show_alert: true });
      return;
    }

    await ctx.answerCallbackQuery({ text: '🔄 Mengulang pengisian dari awal...' });
    await ctx.deleteMessage().catch(() => {});
    const product = await repo.getProductById(order.productId);
    const fields = product?.requiredFields?.length ? product.requiredFields : (['email', 'password', '2fa'] as FormFieldKey[]);
    await orderService.startUserFormSession(
      order,
      fields,
      bot.api,
      order.status === 'AWAITING_RESUBMIT'
        ? '🔁 <b>Mengulang Pengisian Data (Tanpa Bayar Lagi)</b>'
        : '🔄 <b>Mengulang Pengisian Data</b>'
    );
  });

  // Form Confirm -> Atomically Claim, Forward to Admin & Hard-Delete Draft (Double-Tap Safe)
  bot.callbackQuery(/^form:confirm:([A-Z0-9-]+)$/, async (ctx) => {
    const userId = ctx.from?.id;
    if (!userId) return;

    const session = await repo.getUserSession(userId);
    if (!session || session.mode !== 'ORDER_FORM' || session.orderId !== ctx.match[1]) {
      await ctx.answerCallbackQuery({ text: 'Data sudah terkirim atau sesi berakhir.', show_alert: true });
      return;
    }

    const order = await repo.getOrderById(session.orderId);
    if (!order || order.userId !== userId) {
      await ctx.answerCallbackQuery({ text: 'Order tidak ditemukan.', show_alert: true });
      return;
    }

    try {
      const credentials = cryptoService.decryptJson(session.encryptedPayload);
      const { delivered, order: updatedOrder } = await orderService.submitConfirmedOrderForm(
        order,
        credentials,
        bot.api
      );

      if (!delivered) {
        await ctx.answerCallbackQuery({ text: 'Data pesanan ini sudah terkirim sebelumnya.', show_alert: true });
        return;
      }

      await ctx.answerCallbackQuery({ text: '📨 Mengirim data ke Admin...' });

      const statusLabel = formatOrderStatus(updatedOrder?.status || 'SUBMITTED');
      const doneLines = [
        '✅ <b>Pesanan Berhasil Dikirim!</b>',
        '━━━━━━━━━━━━━━━━━━━',
        '',
        `📋 Order: <code>${escapeHtml(order.orderId)}</code>`,
        ...(credentials.email ? [`📧 Email: <code>${escapeHtml(credentials.email)}</code>`] : []),
        `📦 Paket: <b>${escapeHtml(order.productName)}</b>`,
        `💎 Total: <b>${formatRupiah(order.amount)}</b>`,
        `Status: ${statusLabel}`,
        '',
        '⏳ Pesanan masuk antrean admin.',
        'Update status akan dikirim otomatis ke chat ini!',
      ];
      await safeEditOrReply(ctx, doneLines.join('\n'));
    } catch (err) {
      console.error('Failed delivering order to admin:', err);
      await ctx.answerCallbackQuery({ text: 'Gagal mengirim data. Coba lagi.', show_alert: true }).catch(() => {});
      await ctx.reply('❌ Gagal meneruskan data ke Admin. Silakan klik tombol Kirim Data lagi.');
    }
  });
}

async function advanceOrderForm(
  ctx: Context,
  orderId: string,
  fields: FormFieldKey[],
  nextIndex: number,
  answers: Record<string, string>,
  deps: UserHandlerDeps,
  prevField?: FormFieldKey,
  prevValue?: string
): Promise<void> {
  const userId = ctx.from?.id;
  if (!userId) return;

  const encryptedPayload = deps.cryptoService.encryptJson(answers);
  const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();

  await deps.repo.saveUserSession({
    telegramId: userId,
    mode: 'ORDER_FORM',
    orderId,
    fields,
    stepIndex: nextIndex,
    encryptedPayload,
    expiresAt,
  });

  if (nextIndex < fields.length) {
    const nextField = fields[nextIndex];
    const ackLine = prevField ? `${formatStepAck(prevField, prevValue || '')}\n\n` : '';
    await ctx.reply(
      `${ackLine}${formatStepPrompt(nextField, nextIndex + 1, fields.length)}`,
      {
        parse_mode: 'HTML',
        reply_markup: buildFormStepKeyboard(nextField, orderId),
      }
    );
    return;
  }

  const order = await deps.repo.getOrderById(orderId);
  if (!order) return;

  await ctx.reply(buildSummaryText(order, fields, answers), {
    parse_mode: 'HTML',
    reply_markup: buildFormConfirmKeyboard(orderId),
  });
}

/**
 * Handles plain text messages sent by a buyer when they have an active ORDER_FORM or RESUBMIT_DATA session.
 * Returns true if the message was consumed by a user session.
 */
export async function handleUserTextInput(ctx: Context, deps: UserHandlerDeps): Promise<boolean> {
  const userId = ctx.from?.id;
  const text = ctx.message?.text?.trim();
  if (!userId || !text || text.startsWith('/')) return false;

  const session = await deps.repo.getUserSession(userId);
  if (!session) return false;

  if (session.mode === 'UPLOAD_PROOF') {
    await ctx.reply(
      `📸 Untuk melanjutkan Order <code>${escapeHtml(session.orderId)}</code>, silakan kirimkan <b>foto / screenshot bukti transfer</b> ya (bukan teks).`,
      { parse_mode: 'HTML' }
    );
    return true;
  }

  // Always auto-delete user's sensitive input message from Telegram chat immediately
  await ctx.deleteMessage().catch(() => {});

  if (session.mode === 'RESUBMIT_DATA') {
    const order = await deps.repo.getOrderById(session.orderId);
    if (!order) {
      await deps.repo.deleteUserSession(userId);
      return true;
    }

    await deps.orderService.deliverResubmissionToAdmin(order, text, ctx.api);
    await ctx.reply(
      [
        '✅ <b>Data Ulang / OTP Berhasil Diteruskan ke Admin!</b>',
        `🆔 Order: <code>${escapeHtml(order.orderId)}</code>`,
        '',
        'Admin akan segera melanjutkan proses pesanan Anda.',
      ].join('\n'),
      { parse_mode: 'HTML' }
    );
    return true;
  }

  if (session.mode === 'ORDER_FORM') {
    if (session.stepIndex >= session.fields.length) {
      await ctx.reply(
        'ℹ️ Semua data sudah terisi. Silakan klik tombol <b>✅ Kirim Data ke Admin</b> atau <b>🔄 Ulangi Pengisian</b> pada pesan konfirmasi di atas.',
        { parse_mode: 'HTML' }
      );
      return true;
    }

    const currentField = session.fields[session.stepIndex];
    if (currentField === 'email' && !isValidEmail(text)) {
      await ctx.reply(
        '⚠️ Format email tidak valid. Contoh: <code>myaccount@gmail.com</code>\nSilakan kirim ulang email Anda:',
        { parse_mode: 'HTML', reply_markup: buildFormStepKeyboard(currentField, session.orderId) }
      );
      return true;
    }

    if (currentField === '2fa' && !isValid2faKey(text)) {
      const cleanedLen = normalize2faKey(text).length;
      await ctx.reply(
        `⚠️ 2FA Secret Key tidak valid (terbaca <b>${cleanedLen}</b> karakter).\nWajib tepat <b>32 karakter</b> (huruf A-Z &amp; angka 2-7, spasi boleh).\n\nContoh: <code>JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP</code>\nSilakan kirim ulang:`,
        { parse_mode: 'HTML', reply_markup: buildFormStepKeyboard(currentField, session.orderId) }
      );
      return true;
    }

    const savedValue = currentField === '2fa' ? normalize2faKey(text) : text;
    const answers = deps.cryptoService.decryptJson(session.encryptedPayload);
    answers[currentField] = savedValue;

    await advanceOrderForm(ctx, session.orderId, session.fields, session.stepIndex + 1, answers, deps, currentField, savedValue);
    return true;
  }

  return false;
}

/**
 * Handles payment proof photo/image uploads in static_qris mode.
 * Immediately advances the buyer to the step-by-step credential form without waiting for Admin approval.
 */
export async function handleUserPhotoInput(ctx: Context, deps: UserHandlerDeps): Promise<boolean> {
  const userId = ctx.from?.id;
  if (!userId) return false;

  const session = await deps.repo.getUserSession(userId);
  if (!session || session.mode !== 'UPLOAD_PROOF') return false;

  const order = await deps.repo.getOrderById(session.orderId);
  if (!order || order.userId !== userId || order.status !== 'PENDING_PAYMENT') {
    await deps.repo.deleteUserSession(userId);
    return false;
  }

  if (getProofDeadlineMs(order) <= Date.now()) {
    await deps.repo.updateOrderStatus(order.orderId, 'EXPIRED');
    await deps.repo.deleteUserSession(userId);
    await ctx.reply(
      `⌛ Batas waktu pembayaran Order <code>${escapeHtml(order.orderId)}</code> sudah habis.\nJika Anda sudah terlanjur transfer, silakan hubungi Admin dengan membawa bukti transfer Anda:`,
      {
        parse_mode: 'HTML',
        reply_markup: buildContactAdminKeyboard(deps.config.adminContactUsername, deps.config.adminId),
      }
    );
    return true;
  }

  let fileId = '';
  const photos = ctx.message?.photo;
  if (photos && photos.length > 0) {
    fileId = photos[photos.length - 1].file_id;
  } else if (ctx.message?.document?.mime_type?.startsWith('image/')) {
    fileId = ctx.message.document.file_id;
  }

  if (!fileId) {
    await ctx.reply('⚠️ Mohon kirim bukti transfer berupa <b>foto / gambar screenshot</b>.', {
      parse_mode: 'HTML',
    });
    return true;
  }

  await deps.orderService.handleProofUploaded(order.orderId, fileId, ctx.api);
  return true;
}
