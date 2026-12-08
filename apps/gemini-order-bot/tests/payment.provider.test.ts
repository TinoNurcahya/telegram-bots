import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { MidtransPaymentProvider } from '../src/services/payment/midtrans.provider.js';
import { MockPaymentProvider } from '../src/services/payment/mock.provider.js';
import { TripayPaymentProvider } from '../src/services/payment/tripay.provider.js';

describe('Payment Providers & Webhook Verification', () => {
  it('Midtrans verifies valid SHA-512 signature_key and rejects tampered payloads', () => {
    const serverKey = 'SB-Mid-server-TESTKEY123';
    const provider = new MidtransPaymentProvider(serverKey, false);

    const orderId = 'GPRO-261208-ABC123';
    const statusCode = '200';
    const grossAmount = '45000.00';
    const signatureKey = crypto
      .createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}${serverKey}`)
      .digest('hex');

    const validBody = JSON.stringify({
      order_id: orderId,
      status_code: statusCode,
      gross_amount: grossAmount,
      transaction_status: 'settlement',
      transaction_id: 'txn-mid-01',
      signature_key: signatureKey,
    });

    const parsed = provider.verifyAndParseWebhook({}, validBody);
    expect(parsed.valid).toBe(true);
    expect(parsed.orderId).toBe(orderId);
    expect(parsed.status).toBe('PAID');
    expect(parsed.amount).toBe(45000);

    const tamperedBody = JSON.stringify({
      order_id: orderId,
      status_code: statusCode,
      gross_amount: '1000.00',
      transaction_status: 'settlement',
      signature_key: signatureKey,
    });

    expect(provider.verifyAndParseWebhook({}, tamperedBody).valid).toBe(false);
  });

  it('TriPay verifies valid HMAC-SHA256 X-Callback-Signature and rejects invalid signatures', () => {
    const privateKey = 'tripay-private-secret';
    const provider = new TripayPaymentProvider('api-key', privateKey, 'T1234', false);

    const rawBody = JSON.stringify({
      reference: 'DEV-T1234-001',
      merchant_ref: 'GPRO-261208-TRIPAY',
      status: 'PAID',
      total_amount: 55000,
    });

    const sig = crypto.createHmac('sha256', privateKey).update(rawBody).digest('hex');

    const parsed = provider.verifyAndParseWebhook(
      {
        'x-callback-event': 'payment_status',
        'x-callback-signature': sig,
      },
      rawBody
    );

    expect(parsed.valid).toBe(true);
    expect(parsed.orderId).toBe('GPRO-261208-TRIPAY');
    expect(parsed.status).toBe('PAID');
    expect(parsed.amount).toBe(55000);

    const wrongSig = provider.verifyAndParseWebhook(
      {
        'x-callback-event': 'payment_status',
        'x-callback-signature': 'deadbeef',
      },
      rawBody
    );
    expect(wrongSig.valid).toBe(false);
  });

  it('MockPaymentProvider generates QRIS string and verifies x-mock-secret', async () => {
    const provider = new MockPaymentProvider('my_mock_secret');
    const qris = await provider.createQris({
      orderId: 'GPRO-261208-MOCK01',
      amount: 45000,
      productName: 'Gemini Pro 1 Bulan',
      customerName: 'Tino',
      expiryMinutes: 15,
    });

    expect(qris.provider).toBe('mock');
    expect(qris.qrString).toContain('GPRO-261208-MOCK01');

    const ok = provider.verifyAndParseWebhook(
      { 'x-mock-secret': 'my_mock_secret' },
      JSON.stringify({ order_id: 'GPRO-261208-MOCK01', status: 'PAID', amount: 45000 })
    );
    expect(ok.valid).toBe(true);
    expect(ok.status).toBe('PAID');

    const bad = provider.verifyAndParseWebhook(
      { 'x-mock-secret': 'wrong' },
      JSON.stringify({ order_id: 'GPRO-261208-MOCK01', status: 'PAID' })
    );
    expect(bad.valid).toBe(false);
  });
});
