import type { IncomingMessage, ServerResponse } from 'http';
import { describe, expect, it, vi } from 'vitest';
import telegramHandler from '../api/index.js';
import { createPaymentWebhookHandler } from '../api/payment-webhook.js';
import { createBot } from '../src/bot/bot.js';
import type { BotConfig } from '../src/config/env.js';
import { MemoryStoreRepository } from '../src/repositories/store.repository.js';

function createMockRes() {
  let statusCode = 200;
  let body = '';
  const headers: Record<string, string> = {};

  const res = {
    writableEnded: false,
    set statusCode(code: number) {
      statusCode = code;
    },
    get statusCode() {
      return statusCode;
    },
    setHeader(k: string, v: string) {
      headers[k.toLowerCase()] = v;
    },
    end(chunk?: string) {
      if (chunk) body += chunk;
      this.writableEnded = true;
    },
  } as unknown as ServerResponse;

  return {
    res,
    getStatus: () => statusCode,
    getBody: () => body,
    getJson: () => JSON.parse(body),
  };
}

function makeBaseConfig(): BotConfig {
  return {
    botToken: '12345:TEST',
    adminId: 888888,
    databaseUrl: '',
    encryptionKey: 'webhook-test-key',
    webhookSecret: 'tg_secret',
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
    mockWebhookSecret: 'my_pay_secret',
    isProduction: false,
  };
}

describe('Vercel Serverless Endpoints (/api/index & /api/payment-webhook)', () => {
  it('GET /api/index returns healthy JSON status', async () => {
    const req = { method: 'GET', headers: {} } as IncomingMessage;
    const mock = createMockRes();
    await telegramHandler(req, mock.res);

    expect(mock.getStatus()).toBe(200);
    const json = mock.getJson();
    expect(json.status).toBe('ok');
    expect(json.service).toBe('GeminiOrderBot');
    expect(json.mode).toBe('vercel-serverless');
  });

  it('PUT /api/index returns 405 Method Not Allowed', async () => {
    const req = { method: 'PUT', headers: {} } as IncomingMessage;
    const mock = createMockRes();
    await telegramHandler(req, mock.res);
    expect(mock.getStatus()).toBe(405);
  });

  it('POST /api/payment-webhook validates secret, rejects underpayment, and transitions paid orders', async () => {
    const repo = new MemoryStoreRepository();
    await repo.initSchema();
    const config = makeBaseConfig();
    const container = createBot(config, { repo });

    // Stub Telegram sendMessage so no real HTTP call is made
    vi.spyOn(container.bot.api, 'sendMessage').mockResolvedValue({ message_id: 55 } as never);

    const products = await repo.listProducts(true);
    const order = await container.orderService.createOrderWithQris(
      { id: 10101, username: 'rina', firstName: 'Rina' },
      products[0]
    );

    const handler = createPaymentWebhookHandler(() => container);

    // 1. Invalid secret -> 403
    const badReq = {
      method: 'POST',
      headers: { 'x-mock-secret': 'wrong_secret' },
      rawBody: JSON.stringify({ order_id: order.orderId, status: 'PAID', amount: order.amount }),
    } as unknown as IncomingMessage;
    const badRes = createMockRes();
    await handler(badReq, badRes.res);
    expect(badRes.getStatus()).toBe(403);

    // 2. Amount mismatch (underpayment) -> 400
    const underpayReq = {
      method: 'POST',
      headers: { 'x-mock-secret': 'my_pay_secret' },
      rawBody: JSON.stringify({ order_id: order.orderId, status: 'PAID', amount: 100 }),
    } as unknown as IncomingMessage;
    const underpayRes = createMockRes();
    await handler(underpayReq, underpayRes.res);
    expect(underpayRes.getStatus()).toBe(400);

    // 3. Valid payment webhook -> 200 & transitions to PAID_AWAITING_DATA
    const okReq = {
      method: 'POST',
      headers: { 'x-mock-secret': 'my_pay_secret' },
      rawBody: JSON.stringify({ order_id: order.orderId, status: 'PAID', amount: order.amount }),
    } as unknown as IncomingMessage;
    const okRes = createMockRes();
    await handler(okReq, okRes.res);
    expect(okRes.getStatus()).toBe(200);
    expect(okRes.getJson().transitioned).toBe(true);
    expect((await repo.getOrderById(order.orderId))?.status).toBe('PAID_AWAITING_DATA');
  });
});
