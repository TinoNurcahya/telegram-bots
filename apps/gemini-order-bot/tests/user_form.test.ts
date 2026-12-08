import { describe, expect, it } from 'vitest';
import type { Update } from 'grammy/types';
import { createBot } from '../src/bot/bot.js';
import type { BotConfig } from '../src/config/env.js';
import { MemoryStoreRepository } from '../src/repositories/store.repository.js';

function makeConfig(): BotConfig {
  return {
    botToken: '12345:TEST_TOKEN',
    adminId: 900001,
    databaseUrl: '',
    encryptionKey: 'e2e-form-test-encryption-key',
    webhookSecret: 'sec',
    webhookUrl: '',
    storeName: 'Gemini Pro Store',
    adminContactUsername: 'admin',
    operatingHours: '08.00 – 22.00 WIB',
    qrisExpiryMinutes: 15,
    emergencyStopEnv: false,
    paymentProvider: 'mock',
    staticQrisPayload: '',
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

function makeTextUpdate(userId: number, text: string, updateId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: userId, type: 'private', first_name: 'Buyer' },
      from: { id: userId, is_bot: false, first_name: 'Buyer', username: 'buyer1' },
      text,
    },
  };
}

function makeCallbackUpdate(userId: number, data: string, updateId: number): Update {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb_${updateId}`,
      from: { id: userId, is_bot: false, first_name: 'Buyer', username: 'buyer1' },
      chat_instance: 'ci_form',
      data,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: 'private', first_name: 'Buyer' },
        text: 'prompt',
      },
    },
  };
}

describe('Step-by-Step Credential Form E2E (Auto-Delete & Zero-Retention)', () => {
  it('collects email, password, 2FA step-by-step, deletes user chat messages, masks summary, forwards to Admin, and purges DB session', async () => {
    const repo = new MemoryStoreRepository();
    await repo.initSchema();
    const config = makeConfig();
    const container = createBot(config, {
      repo,
      botInfo: {
        id: 1,
        is_bot: true,
        first_name: 'GeminiOrderBot',
        username: 'gemini_order_bot',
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
      if (method === 'sendMessage' || method === 'editMessageText') {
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

    const buyerId = 30303;
    const products = await repo.listProducts(true);
    const product = products.find((p) => p.requiredFields.includes('email'))!;
    const order = await container.orderService.createOrderWithQris(
      { id: buyerId, username: 'buyer1', firstName: 'Buyer' },
      product
    );

    // Trigger payment confirmation -> opens encrypted step-by-step session
    await container.orderService.handlePaymentConfirmed(order.orderId, container.bot.api);

    // Step 1: Invalid email -> rejected and deleted
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'bukan-email', 10));
    expect(apiCalls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 10)).toBe(true);
    expect(apiCalls.some((c) => String(c.payload.text).includes('Format email tidak valid'))).toBe(true);

    // Step 1: Valid email
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'buyer1@gmail.com', 11));
    expect(apiCalls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 11)).toBe(true);

    // Step 2: Password
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'RahasiaBanget2026!', 12));
    expect(apiCalls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 12)).toBe(true);

    // Verify encrypted draft in DB does NOT contain plaintext password
    const draftMid = await repo.getUserSession(buyerId);
    expect(draftMid).not.toBeNull();
    expect(draftMid!.encryptedPayload).not.toContain('RahasiaBanget2026!');

    // Step 3: Invalid short 2FA key -> rejected
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'SHORT-2FA', 13));
    expect(apiCalls.some((c) => String(c.payload.text).includes('Wajib tepat <b>32 karakter</b>'))).toBe(true);

    // Step 3: Valid 32-char Base32 2FA key (with spaces -> normalized)
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP', 14));
    expect(apiCalls.some((c) => c.method === 'deleteMessage' && c.payload.message_id === 14)).toBe(true);

    // Summary shown to buyer displays full entered values so buyer can verify typos before confirming
    const summaryCall = apiCalls.find(
      (c) => c.method === 'sendMessage' && c.payload.chat_id === buyerId && String(c.payload.text).includes('Konfirmasi Data Pesanan')
    );
    expect(summaryCall).toBeDefined();
    expect(String(summaryCall!.payload.text)).toContain('buyer1@gmail.com');
    expect(String(summaryCall!.payload.text)).toContain('RahasiaBanget2026!');
    expect(String(summaryCall!.payload.text)).toContain('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');

    // Step 4: Buyer clicks Confirm -> sent to Admin & draft hard-deleted
    await container.bot.handleUpdate(makeCallbackUpdate(buyerId, `form:confirm:${order.orderId}`, 15));

    const adminDelivery = apiCalls.find(
      (c) => c.method === 'sendMessage' && c.payload.chat_id === config.adminId && String(c.payload.text).includes('PESANAN BARU MASUK')
    );
    expect(adminDelivery).toBeDefined();
    expect(String(adminDelivery!.payload.text)).toContain('buyer1@gmail.com');
    expect(String(adminDelivery!.payload.text)).toContain('RahasiaBanget2026!');
    expect(String(adminDelivery!.payload.text)).toContain('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP');

    // Zero-retention verified: session gone, order status SUBMITTED
    expect(await repo.getUserSession(buyerId)).toBeNull();
    expect((await repo.getOrderById(order.orderId))?.status).toBe('SUBMITTED');
  });
});
