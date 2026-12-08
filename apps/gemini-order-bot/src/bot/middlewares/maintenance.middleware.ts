import type { Context, MiddlewareFn } from 'grammy';
import type { BotConfig } from '../../config/env.js';
import type { IStoreRepository } from '../../repositories/store.repository.js';
import { REPLY_BTN } from '../keyboards/user.keyboard.js';

export function isAdminUser(userId: number | undefined, adminId: number): boolean {
  if (!userId || adminId <= 0) return false;
  return userId === adminId;
}

function isOrderInteraction(ctx: Context): boolean {
  const text = ctx.message?.text?.trim();
  if (text && (text === REPLY_BTN.CATALOG || text === '/catalog' || text.startsWith('/catalog '))) {
    return true;
  }
  const cb = ctx.callbackQuery?.data;
  if (cb && (cb === 'menu:catalog' || cb.startsWith('prod:view:') || cb.startsWith('prod:buy:'))) {
    return true;
  }
  return false;
}

/**
 * Global Emergency Stop & Blocklist Middleware.
 * - Blocked users are denied all interactions.
 * - When Emergency Stop is active (via /admin Stop Darurat, /stop, or BOT_EMERGENCY_STOP=true),
 *   all ORDER actions (catalog, product view, checkout) are blocked with the maintenance message,
 *   while buyers can still open /start, check History Transaksi, read Panduan & Syarat, and Hubungi Admin.
 * - Admin always retains full access.
 */
export function createMaintenanceMiddleware(
  repo: IStoreRepository,
  config: BotConfig
): MiddlewareFn<Context> {
  return async (ctx, next) => {
    const userId = ctx.from?.id;

    // Admin always bypasses emergency stop & blocklist so they can operate /admin and /resume
    if (isAdminUser(userId, config.adminId)) {
      return next();
    }

    // Anti-spam blocklist check (global)
    if (userId && (await repo.isUserBlocked(userId))) {
      if (ctx.callbackQuery) {
        await ctx
          .answerCallbackQuery({ text: '⛔ Akun Anda dibatasi oleh admin.', show_alert: true })
          .catch(() => {});
      } else if (ctx.chat) {
        await ctx
          .reply('⛔ Maaf, akun Anda dibatasi oleh admin dan tidak dapat membuat pesanan.')
          .catch(() => {});
      }
      return;
    }

    const settings = await repo.getSettings();
    const isStopped = config.emergencyStopEnv || settings.emergencyStop;

    if (!isStopped || !isOrderInteraction(ctx)) {
      return next();
    }

    if (ctx.callbackQuery) {
      await ctx
        .answerCallbackQuery({
          text: '⚠️ Order sedang maintenance sementara.',
          show_alert: true,
        })
        .catch(() => {});
    }

    if (ctx.chat) {
      await ctx
        .reply(settings.maintenanceMessage, {
          parse_mode: 'HTML',
        })
        .catch(() => {});
    }
  };
}
