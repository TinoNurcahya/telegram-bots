import { describe, expect, it } from 'vitest';
import type { Update } from 'grammy/types';
import { createBot } from '../src/bot/bot.js';
import type { BotConfig } from '../src/config/env.js';
import { MemoryStoreRepository } from '../src/repositories/store.repository.js';
import { allocateUniqueAmount } from '../src/services/order.service.js';
import { convertStaticQrisToDynamic, crc16CcittFalse } from '../src/services/qris-converter.js';

const SAMPLE_STATIC_QRIS =
  '00020101021126570011ID.DANA.WWW011893600915302259148102090225914810303UMI51440014ID.CO.QRIS.WWW0215ID10200000000010303UMI5204549953033605802ID5913GEMINI PRO ID6007JAKARTA6105123456304ABCD';

function makeStaticQrisConfig(): BotConfig {
  return {
    botToken: '12345:TEST_STATIC',
    adminId: 999001,
    databaseUrl: '',
    encryptionKey: 'static-qris-test-encryption-key',
    webhookSecret: 'sec',
    webhookUrl: '',
    storeName: 'Gemini Pro Store',
    adminContactUsername: 'admin',
    operatingHours: '08.00 – 22.00 WIB',
    qrisExpiryMinutes: 15,
    emergencyStopEnv: false,
    paymentProvider: 'static_qris',
    staticQrisPayload: SAMPLE_STATIC_QRIS,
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

function makeCallback(userId: number, data: string, updateId: number): Update {
  return {
    update_id: updateId,
    callback_query: {
      id: `cb_${updateId}`,
      from: { id: userId, is_bot: false, first_name: 'Buyer', username: 'buyer_qris' },
      chat_instance: 'ci_qris',
      data,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: userId, type: 'private', first_name: 'Buyer' },
        text: 'msg',
      },
    },
  };
}

function makePhotoUpdate(userId: number, fileId: string, updateId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: userId, type: 'private', first_name: 'Buyer' },
      from: { id: userId, is_bot: false, first_name: 'Buyer', username: 'buyer_qris' },
      photo: [
        { file_id: `${fileId}_small`, file_unique_id: 'u1', width: 100, height: 100 },
        { file_id: fileId, file_unique_id: 'u2', width: 800, height: 1200 },
      ],
    },
  };
}

function makeTextUpdate(userId: number, text: string, updateId: number): Update {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: userId, type: 'private', first_name: 'Buyer' },
      from: { id: userId, is_bot: false, first_name: 'Buyer', username: 'buyer_qris' },
      text,
      entities: text.startsWith('/') ? [{ offset: 0, length: text.split(' ')[0].length, type: 'bot_command' }] : undefined,
    },
  };
}

describe('Static QRIS Converter, Unique Code & Zero-Wait Proof Flow', () => {
  it('converts static QRIS (010211) into dynamic amount-locked QRIS (010212 + Tag 54 + valid CRC-16)', () => {
    const dynamic = convertStaticQrisToDynamic(SAMPLE_STATIC_QRIS, 45137);
    expect(dynamic).toContain('000201010212');
    expect(dynamic).toContain('5405451375802ID');

    const payloadWithoutCrc = dynamic.slice(0, -4);
    const embeddedCrc = dynamic.slice(-4);
    expect(embeddedCrc).toBe(crc16CcittFalse(payloadWithoutCrc));
  });

  it('allocates collision-free unique code between 1 and 99', () => {
    const taken = Array.from({ length: 98 }, (_, i) => 85000 + i + 1);
    const amount = allocateUniqueAmount(85000, taken);
    expect(amount).toBe(85099);
  });

  it('runs complete static_qris E2E: unique amount -> anti-spam 1 active order -> proof photo -> immediate form -> accurate revenue only after Admin verifies', async () => {
    const repo = new MemoryStoreRepository();
    await repo.initSchema();
    const config = makeStaticQrisConfig();
    const container = createBot(config, {
      repo,
      botInfo: {
        id: 1,
        is_bot: true,
        first_name: 'GeminiOrderBot',
        username: 'gemini_static_bot',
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

    const buyerId = 60606;
    const products = await repo.listProducts(true);
    const prod = products.find((p) => p.requiredFields.includes('email'))!;

    // 1. Buyer clicks Buy -> receives QRIS photo with unique code (price + 1..99) and UPLOAD_PROOF session armed
    await container.bot.handleUpdate(makeCallback(buyerId, `prod:buy:${prod.id}`, 1));
    const orders = await repo.listOrdersByUser(buyerId);
    expect(orders.length).toBe(1);
    const order = orders[0];
    expect(order.amount).toBeGreaterThan(prod.price);
    expect(order.amount).toBeLessThanOrEqual(prod.price + 99);
    expect((await repo.getUserSession(buyerId))?.mode).toBe('UPLOAD_PROOF');

    // 2. Anti-spam: Buyer tries to open a 2nd unverified order -> blocked!
    await container.bot.handleUpdate(makeCallback(buyerId, `prod:buy:${prod.id}`, 2));
    expect((await repo.listOrdersByUser(buyerId)).length).toBe(1);
    expect(apiCalls.some((c) => String(c.payload.text || '').includes('Masih Memiliki Pesanan Aktif'))).toBe(true);

    // 3. Buyer uploads screenshot proof photo -> immediately starts Email -> Password -> 2FA form (NO admin wait!)
    await container.bot.handleUpdate(makePhotoUpdate(buyerId, 'AgACAgUAAxk_PROOF_FILE_123', 3));
    expect((await repo.getOrderById(order.orderId))?.proofFileId).toBe('AgACAgUAAxk_PROOF_FILE_123');
    expect((await repo.getUserSession(buyerId))?.mode).toBe('ORDER_FORM');

    // 4. Buyer fills Email, Password, 2FA (32-char Base32) and confirms
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'pembeli@gmail.com', 4));
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'PassAman#2026', 5));
    await container.bot.handleUpdate(makeTextUpdate(buyerId, 'JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP', 6));
    await container.bot.handleUpdate(makeCallback(buyerId, `form:confirm:${order.orderId}`, 7));

    // 5. Admin receives BOTH proof photo AND credentials card with CEK MUTASI warning
    expect(
      apiCalls.some(
        (c) =>
          c.method === 'sendPhoto' &&
          c.payload.chat_id === config.adminId &&
          c.payload.photo === 'AgACAgUAAxk_PROOF_FILE_123'
      )
    ).toBe(true);
    const adminCard = apiCalls.find(
      (c) =>
        c.method === 'sendMessage' &&
        c.payload.chat_id === config.adminId &&
        String(c.payload.text).includes('CEK MUTASI')
    );
    expect(adminCard).toBeDefined();
    expect(String(adminCard!.payload.text)).toContain('pembeli@gmail.com');
    expect(String(adminCard!.payload.text)).toContain('PassAman#2026');

    // Zero-retention verified & status is PENDING_VERIFICATION
    expect(await repo.getUserSession(buyerId)).toBeNull();
    expect((await repo.getOrderById(order.orderId))?.status).toBe('PENDING_VERIFICATION');

    // CRITICAL: Revenue must still be 0 BEFORE Admin verifies mutation!
    const statsBeforeVerify = await repo.getSalesSummary();
    expect(statsBeforeVerify.activeOrdersCount).toBe(1);
    expect(statsBeforeVerify.totalRevenue).toBe(0);
    expect(statsBeforeVerify.totalPaidCount).toBe(0);

    // 6. Admin checks bank mutation and clicks Proses -> NOW revenue is accurately recorded!
    await container.bot.handleUpdate(makeCallback(config.adminId, `adm:ord:proc:${order.orderId}`, 8));
    const statsAfterVerify = await repo.getSalesSummary();
    expect(statsAfterVerify.totalPaidCount).toBe(1);
    expect(statsAfterVerify.totalRevenue).toBe(order.amount);

    // 7. Anti-spam block/unblock check
    await container.bot.handleUpdate(makeCallback(config.adminId, `adm:ord:block:${order.orderId}`, 9));
    expect(await repo.isUserBlocked(buyerId)).toBe(true);

    apiCalls.length = 0;
    await container.bot.handleUpdate(makeTextUpdate(buyerId, '/start', 10));
    expect(apiCalls.some((c) => String(c.payload.text).includes('dibatasi oleh admin'))).toBe(true);

    await container.bot.handleUpdate(makeTextUpdate(config.adminId, `/unblock ${buyerId}`, 11));
    expect(await repo.isUserBlocked(buyerId)).toBe(false);
  });
});
