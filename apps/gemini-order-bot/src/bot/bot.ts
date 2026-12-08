import { Bot, type BotConfig as GrammyBotConfig, type Context } from 'grammy';
import type { BotConfig } from '../config/env.js';
import { createStoreRepository, type IStoreRepository } from '../repositories/store.repository.js';
import { CryptoService } from '../services/crypto.service.js';
import { OrderService } from '../services/order.service.js';
import { createPaymentProvider } from '../services/payment/payment.factory.js';
import type { IPaymentProvider } from '../services/payment/payment.interface.js';
import { handleAdminTextInput, registerAdminHandlers } from './handlers/admin.handler.js';
import { handleUserPhotoInput, handleUserTextInput, registerUserHandlers } from './handlers/user.handler.js';
import { buildMainMenuKeyboard } from './keyboards/user.keyboard.js';
import { createMaintenanceMiddleware, isAdminUser } from './middlewares/maintenance.middleware.js';

export interface CreateBotOverrides {
  repo?: IStoreRepository;
  paymentProvider?: IPaymentProvider;
  cryptoService?: CryptoService;
  botInfo?: GrammyBotConfig<Context>['botInfo'];
}

export interface BotContainer {
  bot: Bot;
  repo: IStoreRepository;
  paymentProvider: IPaymentProvider;
  cryptoService: CryptoService;
  orderService: OrderService;
  config: BotConfig;
}

export function createBot(config: BotConfig, overrides?: CreateBotOverrides): BotContainer {
  const token = config.botToken || '000000000:dummy_token_for_cold_boot';
  const bot = new Bot(token, overrides?.botInfo ? { botInfo: overrides.botInfo } : undefined);

  const repo = overrides?.repo ?? createStoreRepository(config.databaseUrl);
  const paymentProvider = overrides?.paymentProvider ?? createPaymentProvider(config);
  const cryptoService = overrides?.cryptoService ?? new CryptoService(config.encryptionKey);
  const orderService = new OrderService(repo, paymentProvider, cryptoService, config);

  // 1. Global Emergency Stop / Maintenance Middleware (blocks all non-admins when active)
  bot.use(createMaintenanceMiddleware(repo, config));

  // 2. Register Admin & User command/callback handlers
  const adminDeps = { repo, cryptoService, config };
  const userDeps = { repo, paymentProvider, cryptoService, orderService, config };

  registerAdminHandlers(bot, adminDeps);
  registerUserHandlers(bot, userDeps);

  // 3. Payment proof photo/image handler (static_qris mode)
  bot.on(['message:photo', 'message:document'], async (ctx) => {
    const handled = await handleUserPhotoInput(ctx, userDeps);
    if (handled) return;

    const isAdmin = isAdminUser(ctx.from?.id, config.adminId);
    await ctx.reply(
      'ℹ️ Tidak ada pesanan yang sedang menunggu bukti transfer. Gunakan /start untuk melihat menu.',
      { reply_markup: buildMainMenuKeyboard(isAdmin) }
    );
  });

  // 4. Unified text message dispatcher (Admin session takes priority over User form session)
  bot.on('message:text', async (ctx) => {
    const handledByAdmin = await handleAdminTextInput(ctx, adminDeps);
    if (handledByAdmin) return;

    const handledByUser = await handleUserTextInput(ctx, userDeps);
    if (handledByUser) return;

    const isAdmin = isAdminUser(ctx.from?.id, config.adminId);
    await ctx.reply(
      'ℹ️ Gunakan tombol menu di bawah atau ketik /start untuk melihat daftar produk Gemini Pro.',
      { reply_markup: buildMainMenuKeyboard(isAdmin) }
    );
  });

  // 4. Global error boundary (prevents unhandled rejections on Vercel Serverless)
  bot.catch((err) => {
    console.error('Bot middleware error:', err.error);
  });

  return {
    bot,
    repo,
    paymentProvider,
    cryptoService,
    orderService,
    config,
  };
}
