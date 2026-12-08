import { describe, expect, it, vi } from 'vitest';
import type { BotConfig } from '../src/config/env.js';
import { MemoryStoreRepository } from '../src/repositories/store.repository.js';
import { CryptoService } from '../src/services/crypto.service.js';
import { OrderService } from '../src/services/order.service.js';
import { MockPaymentProvider } from '../src/services/payment/mock.provider.js';

function makeTestConfig(): BotConfig {
  return {
    botToken: '12345:TEST',
    adminId: 999999,
    databaseUrl: '',
    encryptionKey: 'test-encryption-key-for-unit-tests',
    webhookSecret: 'sec',
    webhookUrl: '',
    storeName: 'Gemini Pro Store',
    adminContactUsername: 'admin_test',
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

describe('OrderService Lifecycle & Zero-Retention Policy', () => {
  it('handles QRIS creation, idempotent payment confirmation, and zero-retention credential delivery', async () => {
    const repo = new MemoryStoreRepository();
    await repo.initSchema();
    const products = await repo.listProducts(true);
    const ownAccountProduct = products.find((p) => p.requiredFields.includes('email'))!;

    const cryptoService = new CryptoService('secret-test-key');
    const paymentProvider = new MockPaymentProvider('mock_secret');
    const config = makeTestConfig();
    const orderService = new OrderService(repo, paymentProvider, cryptoService, config);

    const sentMessages: Array<{ chatId: number | string; text: string }> = [];
    const mockApi = {
      sendMessage: vi.fn(async (chatId: number | string, text: string) => {
        sentMessages.push({ chatId, text });
        return { message_id: 777 } as never;
      }),
    };

    // 1. Create order with QRIS
    const order = await orderService.createOrderWithQris(
      { id: 12345, username: 'budi', firstName: 'Budi' },
      ownAccountProduct
    );
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(order.qrString).toBeTruthy();

    // 2. Confirm payment (first time transitions & starts user form session)
    const firstConfirm = await orderService.handlePaymentConfirmed(order.orderId, mockApi);
    expect(firstConfirm.transitioned).toBe(true);
    expect(firstConfirm.order?.status).toBe('PAID_AWAITING_DATA');

    const activeSession = await repo.getUserSession(12345);
    expect(activeSession).not.toBeNull();
    expect(activeSession?.orderId).toBe(order.orderId);

    // 3. Duplicate webhook confirmation MUST be idempotent (no duplicate messages)
    const countBeforeDuplicate = sentMessages.length;
    const secondConfirm = await orderService.handlePaymentConfirmed(order.orderId, mockApi);
    expect(secondConfirm.transitioned).toBe(false);
    expect(sentMessages.length).toBe(countBeforeDuplicate);

    // 4. Deliver credentials to Admin -> must send to ADMIN_ID and HARD DELETE user session
    const submittedOrder = await orderService.deliverOrderToAdmin(
      firstConfirm.order!,
      {
        email: 'budi@gmail.com',
        password: 'MyPassword!99',
        '2fa': 'ABCD-EFGH-1234',
      },
      mockApi
    );

    expect(submittedOrder?.status).toBe('SUBMITTED');
    expect(submittedOrder?.adminMessageId).toBe(777);

    // Verify Admin received credentials
    const adminMsg = sentMessages.find((m) => m.chatId === config.adminId);
    expect(adminMsg).toBeDefined();
    expect(adminMsg?.text).toContain('budi@gmail.com');
    expect(adminMsg?.text).toContain('MyPassword!99');
    expect(adminMsg?.text).toContain('ABCD-EFGH-1234');

    // Verify ZERO-RETENTION: session hard-deleted & DB OrderRecord contains no credential fields
    expect(await repo.getUserSession(12345)).toBeNull();
    const persistedOrder = await repo.getOrderById(order.orderId);
    expect(JSON.stringify(persistedOrder)).not.toContain('MyPassword!99');
    expect(JSON.stringify(persistedOrder)).not.toContain('ABCD-EFGH-1234');

    // Verify Sales Summary includes this paid order
    const summary = await repo.getSalesSummary();
    expect(summary.totalPaidCount).toBe(1);
    expect(summary.totalRevenue).toBe(ownAccountProduct.price);
    expect(summary.activeOrdersCount).toBe(1);
  });
});
