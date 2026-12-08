import { describe, expect, it, vi } from 'vitest';
import type { Update } from 'grammy/types';
import { createBot } from '../src/bot/bot.js';
import type { BotConfig } from '../src/config/env.js';
import { MemoryStoreRepository } from '../src/repositories/store.repository.js';

function createTestConfig(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    botToken: '12345:TEST_TOKEN',
    adminId: 777777,
    databaseUrl: '',
    encryptionKey: 'test-key-emergency',
    webhookSecret: 'secret',
    webhookUrl: '',
    storeName: 'Gemini Pro Store',
    adminContactUsername: '',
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
    ...overrides,
  };
}

function makeCommandUpdate(userId: number, command: string, updateId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: userId, type: 'private', first_name: 'Tester' },
      from: { id: userId, is_bot: false, first_name: 'Tester', username: 'tester' },
      text: command,
      entities: [{ offset: 0, length: command.length, type: 'bot_command' }],
    },
  };
}

function makeCallbackUpdate(userId: number, data: string, updateId: number): Update {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb_${updateId}`,
      from: { id: userId, is_bot: false, first_name: 'Tester', username: 'tester' },
      chat_instance: 'ci_1',
      data,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: 'private', first_name: 'Tester' },
        text: 'previous',
      },
    },
  };
}

describe('Emergency Stop (Stop Darurat / Maintenance Mode)', () => {
  it('blocks all non-admin users with maintenance message when Admin activates Stop Darurat, and allows Admin to resume', async () => {
    const repo = new MemoryStoreRepository();
    const config = createTestConfig();
    const container = createBot(config, {
      repo,
      botInfo: {
        id: 1,
        is_bot: true,
        first_name: 'GeminiOrderBot',
        username: 'gemini_order_test_bot',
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
      if (method === 'sendMessage') {
        return {
          ok: true,
          result: {
            message_id: apiCalls.length,
            date: Math.floor(Date.now() / 1000),
            chat: { id: (payload as { chat_id: number }).chat_id, type: 'private' },
            text: (payload as { text: string }).text,
          },
        } as never;
      }
      return { ok: true, result: true } as never;
    });

    // 1. Admin triggers /stop
    await container.bot.handleUpdate(makeCommandUpdate(config.adminId, '/stop', 1));
    expect((await repo.getSettings()).emergencyStop).toBe(true);

    // 2. Non-admin user CAN still open /start (sees menu + maintenance status note)
    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCommandUpdate(55555, '/start', 2));
    expect(apiCalls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('menu keyboard di bawah'))).toBe(true);

    // 3. Non-admin user tries to ORDER (catalog callback or /catalog) -> MUST be blocked with maintenance message
    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCallbackUpdate(55555, 'menu:catalog', 3));
    expect(apiCalls.some((c) => c.method === 'answerCallbackQuery')).toBe(true);
    expect(apiCalls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('Maintenance'))).toBe(true);

    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCallbackUpdate(55555, 'prod:buy:1', 30));
    expect(apiCalls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('Maintenance'))).toBe(true);

    // 4. Non-admin user CAN still check /orders and /help during Stop Darurat
    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCommandUpdate(55555, '/orders', 31));
    expect(apiCalls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('Pesanan Saya'))).toBe(true);

    // 5. Admin can STILL access /admin during Stop Darurat
    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCommandUpdate(config.adminId, '/admin', 4));
    expect(apiCalls.some((c) => c.method === 'sendMessage' && String(c.payload.text).includes('PANEL ADMIN'))).toBe(true);

    // 6. Admin triggers /resume -> ordering opens again for users
    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCommandUpdate(config.adminId, '/resume', 5));
    expect((await repo.getSettings()).emergencyStop).toBe(false);

    apiCalls.length = 0;
    await container.bot.handleUpdate(makeCallbackUpdate(55555, 'menu:catalog', 6));
    expect(apiCalls.some((c) => String(c.payload.text || '').includes('GEMINI PRO 3 BULAN'))).toBe(true);
  });

  it('safely records late QRIS payment webhook during Emergency Stop and alerts Admin', async () => {
    const repo = new MemoryStoreRepository();
    await repo.initSchema();
    const config = createTestConfig();
    const container = createBot(config, { repo });
    const products = await repo.listProducts(true);

    const order = await container.orderService.createOrderWithQris(
      { id: 44444, username: 'siti', firstName: 'Siti' },
      products[0]
    );

    // Admin activates Stop Darurat right after user generated QRIS
    await repo.updateSettings({ emergencyStop: true });

    const sent: Array<{ chatId: number | string; text: string }> = [];
    const mockApi = {
      sendMessage: vi.fn(async (chatId: number | string, text: string) => {
        sent.push({ chatId, text });
        return { message_id: 101 } as never;
      }),
    };

    const res = await container.orderService.handlePaymentConfirmed(order.orderId, mockApi);
    expect(res.transitioned).toBe(true);
    expect(res.order?.status).toBe('PAID_AWAITING_DATA');

    // Admin gets emergency payment alert AND buyer gets reassurance message
    expect(sent.some((m) => m.chatId === config.adminId && m.text.includes('STOP DARURAT'))).toBe(true);
    expect(sent.some((m) => m.chatId === 44444 && m.text.includes('Pembayaran Anda Sudah Diterima'))).toBe(true);
  });
});
