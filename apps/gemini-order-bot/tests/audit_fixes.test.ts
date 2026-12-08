import { describe, expect, it } from 'vitest';
import type { Update } from 'grammy/types';
import { createBot } from '../src/bot/bot.js';
import type { BotConfig } from '../src/config/env.js';
import { MemoryStoreRepository } from '../src/repositories/store.repository.js';

const SAMPLE_QRIS =
  '00020101021126570011ID.DANA.WWW011893600915302259148102090225914810303UMI51440014ID.CO.QRIS.WWW0215ID10200000000010303UMI5204549953033605802ID5913GEMINI PRO ID6007JAKARTA6105123456304ABCD';

const VALID_2FA = 'JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP';

function makeConfig(): BotConfig {
  return {
    botToken: '12345:AUDIT_TEST',
    adminId: 777001,
    databaseUrl: '',
    encryptionKey: 'audit-test-encryption-key',
    webhookSecret: 'sec',
    webhookUrl: '',
    storeName: 'Demo Digital Store',
    adminContactUsername: 'admin_demo',
    operatingHours: '08.00 – 22.00 WIB',
    qrisExpiryMinutes: 15,
    emergencyStopEnv: false,
    paymentProvider: 'static_qris',
    staticQrisPayload: SAMPLE_QRIS,
    staticQrisUseUniqueCode: true,
    staticQrisInjectAmount: true,
    midtransServerKey: '',
    midtransIsProduction: false,
    tripayApiKey: '',
    tripayPrivateKey: '',
    tripayMerchantCode: '',
    tripayIsProduction: false,
    mockWebhookSecret: 'mock_secret',
    isProduction: false,
  };
}

function makeText(userId: number, text: string, id: number): Update {
  return {
    update_id: id,
    message: {
      message_id: id,
      date: Math.floor(Date.now() / 1000),
      chat: { id: userId, type: 'private', first_name: 'User' },
      from: { id: userId, is_bot: false, first_name: 'User', username: 'user_test' },
      text,
      entities: text.startsWith('/') ? [{ offset: 0, length: text.split(' ')[0].length, type: 'bot_command' }] : undefined,
    },
  };
}

function makeCb(userId: number, data: string, id: number): Update {
  return {
    update_id: id,
    callback_query: {
      id: `cb_${id}`,
      from: { id: userId, is_bot: false, first_name: 'User', username: 'user_test' },
      chat_instance: 'ci_audit',
      data,
      message: {
        message_id: id,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: 'private', first_name: 'User' },
        text: 'msg',
      },
    },
  };
}

function makePhoto(userId: number, fileId: string, id: number): Update {
  return {
    update_id: id,
    message: {
      message_id: id,
      date: Math.floor(Date.now() / 1000),
      chat: { id: userId, type: 'private', first_name: 'User' },
      from: { id: userId, is_bot: false, first_name: 'User', username: 'user_test' },
      photo: [{ file_id: fileId, file_unique_id: 'u_audit', width: 600, height: 800 }],
    },
  };
}

function setupTestBot() {
  const repo = new MemoryStoreRepository();
  const config = makeConfig();
  const container = createBot(config, {
    repo,
    botInfo: {
      id: 1,
      is_bot: true,
      first_name: 'DemoOrderBot',
      username: 'demo_order_test_bot',
      can_join_groups: false,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
      can_connect_to_business: false,
      has_main_web_app: false,
    },
  });

  const apiCalls: Array<{ method: string; payload: Record<string, unknown> }> = [];
  container.bot.api.config.use(async (_prev, method, payload) => {
    apiCalls.push({ method, payload: payload as Record<string, unknown> });
    if (method === 'sendMessage' || method === 'sendPhoto' || method === 'editMessageText') {
      return {
        ok: true,
        result: {
          message_id: apiCalls.length,
          date: Math.floor(Date.now() / 1000),
          chat: { id: (payload as { chat_id?: number }).chat_id || 0, type: 'private' },
          text: (payload as { text?: string }).text || '',
        },
      } as never;
    }
    return { ok: true, result: true } as never;
  });

  return { repo, config, container, apiCalls };
}

describe('Audit Fixes Regression Suite', () => {
  it('supports structured form refill after Admin requests resubmit without paying again, and prevents double-tap duplicate admin cards', async () => {
    const { repo, config, container, apiCalls } = setupTestBot();
    await repo.initSchema();
    const buyerId = 50001;
    const prod = (await repo.listProducts(true))[0];

    // Seed check: no seller-account product exists
    expect((await repo.listProducts(false)).every((p) => p.requiredFields.includes('email'))).toBe(true);

    // 1. Order -> proof -> fill form
    await container.bot.handleUpdate(makeCb(buyerId, `prod:buy:${prod.id}`, 1));
    const order = (await repo.listOrdersByUser(buyerId))[0];
    await container.bot.handleUpdate(makePhoto(buyerId, 'PROOF_001', 2));
    await container.bot.handleUpdate(makeText(buyerId, 'first@gmail.com', 3));

    // Mid-form navigation notice check (Audit Fix #6)
    await container.bot.handleUpdate(makeText(buyerId, '📖 Panduan & Syarat', 4));
    expect(apiCalls.some((c) => String(c.payload.text || '').includes('Sesi aktif'))).toBe(true);

    await container.bot.handleUpdate(makeText(buyerId, 'FirstPass123', 5));
    await container.bot.handleUpdate(makeText(buyerId, VALID_2FA, 6));

    // 2. Rapid double-tap on Confirm (Audit Fix #3) -> Admin must receive ONLY ONE order card!
    apiCalls.length = 0;
    await Promise.all([
      container.bot.handleUpdate(makeCb(buyerId, `form:confirm:${order.orderId}`, 7)),
      container.bot.handleUpdate(makeCb(buyerId, `form:confirm:${order.orderId}`, 8)),
    ]);
    const adminCards = apiCalls.filter(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload.chat_id === config.adminId &&
        String(c.payload.text).includes(order.orderId)
    );
    expect(adminCards.length).toBe(1);

    // 3. Admin requests resubmit BEFORE verifying payment (Audit Fix #1 & #5)
    await container.bot.handleUpdate(makeCb(config.adminId, `adm:ord:resub:${order.orderId}`, 9));
    await container.bot.handleUpdate(makeText(config.adminId, 'Akun gagal, ganti akun Google lain ya', 10));

    expect((await repo.getOrderById(order.orderId))?.status).toBe('AWAITING_RESUBMIT');
    // Buyer receives structured refill button
    expect(
      apiCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          c.payload.chat_id === buyerId &&
          JSON.stringify(c.payload.reply_markup || {}).includes(`form:refill:${order.orderId}`)
      )
    ).toBe(true);

    // 4. Buyer clicks Refill Full Form (same order, NO re-payment!) and submits new account
    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCb(buyerId, `form:refill:${order.orderId}`, 11));
    await container.bot.handleUpdate(makeText(buyerId, 'second@gmail.com', 12));
    await container.bot.handleUpdate(makeText(buyerId, 'NewPass456!', 13));
    await container.bot.handleUpdate(makeText(buyerId, VALID_2FA, 14));
    await container.bot.handleUpdate(makeCb(buyerId, `form:confirm:${order.orderId}`, 15));

    // Admin receives updated full credentials card AND revenue is STILL 0 because mutation not verified yet!
    expect(
      apiCalls.some(
        (c) =>
          c.method === 'sendMessage' &&
          c.payload.chat_id === config.adminId &&
          String(c.payload.text).includes('second@gmail.com') &&
          String(c.payload.text).includes('DATA ULANG (FORM LENGKAP)')
      )
    ).toBe(true);
    expect((await repo.getOrderById(order.orderId))?.status).toBe('PENDING_VERIFICATION');
    expect((await repo.getSalesSummary()).totalRevenue).toBe(0);

    // 5. Admin clicks Proses -> revenue counted; then clicks Selesai -> finalized
    await container.bot.handleUpdate(makeCb(config.adminId, `adm:ord:proc:${order.orderId}`, 16));
    expect((await repo.getSalesSummary()).totalRevenue).toBe(order.amount);

    await container.bot.handleUpdate(makeCb(config.adminId, `adm:ord:done:${order.orderId}`, 17));
    expect((await repo.getOrderById(order.orderId))?.status).toBe('COMPLETED');

    // 6. State Guard (Audit Fix #4): clicking Proses or Cancel on already COMPLETED order MUST be rejected!
    await container.bot.handleUpdate(makeCb(config.adminId, `adm:ord:proc:${order.orderId}`, 18));
    expect((await repo.getOrderById(order.orderId))?.status).toBe('COMPLETED');
    await container.bot.handleUpdate(makeCb(config.adminId, `adm:ord:cancel:${order.orderId}`, 19));
    expect((await repo.getOrderById(order.orderId))?.status).toBe('COMPLETED');
  });

  it('accepts static_qris proof upload during +45m grace period after displayed 15m expiry (Audit Fix #2)', async () => {
    const { repo, container } = setupTestBot();
    await repo.initSchema();
    const buyerId = 50002;
    const prod = (await repo.listProducts(true))[0];

    // Create an order whose displayed 15m expiry passed 5 minutes ago (still well inside +45m grace window)
    const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
    const order = await repo.createOrder({
      orderId: 'ORD-55123',
      userId: buyerId,
      username: 'late_buyer',
      firstName: 'Late',
      productId: prod.id,
      productName: prod.name,
      amount: prod.price + 111,
      paymentProvider: 'static_qris',
      paymentRef: 'SQRIS-ORD-55123',
      qrString: SAMPLE_QRIS,
      qrUrl: '',
      paymentExpiresAt: fiveMinAgo,
    });

    await repo.saveUserSession({
      telegramId: buyerId,
      mode: 'UPLOAD_PROOF',
      orderId: order.orderId,
      fields: [],
      stepIndex: 0,
      encryptedPayload: container.cryptoService.encryptJson({}),
      expiresAt: new Date(Date.now() + 40 * 60_000).toISOString(),
    });

    await container.bot.handleUpdate(makePhoto(buyerId, 'LATE_PROOF_FILE', 20));
    expect((await repo.getOrderById(order.orderId))?.status).toBe('PAID_AWAITING_DATA');
    expect((await repo.getOrderById(order.orderId))?.proofFileId).toBe('LATE_PROOF_FILE');
  });
});
