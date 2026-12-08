import crypto from 'crypto';
import type {
  CreateQrisRequest,
  CreateQrisResult,
  IPaymentProvider,
  PaymentStatusResult,
  WebhookParseResult,
} from './payment.interface.js';

function getHeader(
  headers: Record<string, string | string[] | undefined>,
  name: string
): string {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) {
      return Array.isArray(v) ? v[0] || '' : v || '';
    }
  }
  return '';
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Built-in Mock QRIS Provider for zero-cost testing before connecting Midtrans/TriPay.
 * Generates a real scannable demo QR string and supports both in-bot simulation and HTTP webhook tests.
 */
export class MockPaymentProvider implements IPaymentProvider {
  public readonly name = 'mock';
  private readonly webhookSecret: string;

  constructor(webhookSecret = 'mock_secret_key') {
    this.webhookSecret = webhookSecret;
  }

  public async createQris(req: CreateQrisRequest): Promise<CreateQrisResult> {
    const expiresAt = new Date(Date.now() + req.expiryMinutes * 60_000).toISOString();
    const paymentRef = `MOCK-${req.orderId}`;
    const qrString = `00020101021226DEMO0016ID.GEMINI.ORDER0115${req.orderId}5405${req.amount}5802ID5916GEMINI PRO STORE6304MOCK`;

    return {
      provider: this.name,
      paymentRef,
      qrString,
      qrUrl: '',
      expiresAt,
    };
  }

  public async checkStatus(_orderId: string, paymentRef: string): Promise<PaymentStatusResult> {
    return {
      status: 'PENDING',
      paymentRef,
      rawStatus: 'mock_pending',
    };
  }

  public verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string
  ): WebhookParseResult {
    const incomingSecret = getHeader(headers, 'x-mock-secret');
    if (this.webhookSecret && !safeEqual(incomingSecret, this.webhookSecret)) {
      return { valid: false, reason: 'Invalid x-mock-secret header' };
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return { valid: false, reason: 'Invalid JSON payload' };
    }

    const orderId = String(parsed.order_id || '').trim();
    if (!orderId) {
      return { valid: false, reason: 'Missing order_id' };
    }

    const rawStatus = String(parsed.status || 'PAID').toUpperCase();
    const status =
      rawStatus === 'PAID' || rawStatus === 'COMPLETED' || rawStatus === 'SETTLEMENT'
        ? 'PAID'
        : rawStatus === 'EXPIRED'
          ? 'EXPIRED'
          : rawStatus === 'FAILED'
            ? 'FAILED'
            : 'PENDING';

    return {
      valid: true,
      orderId,
      paymentRef: String(parsed.payment_ref || `MOCK-${orderId}`),
      status,
      amount: parsed.amount !== undefined ? Number(parsed.amount) : undefined,
    };
  }
}
