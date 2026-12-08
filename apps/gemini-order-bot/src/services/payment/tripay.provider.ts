import crypto from 'crypto';
import type {
  CreateQrisRequest,
  CreateQrisResult,
  IPaymentProvider,
  PaymentGatewayStatus,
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

function mapTripayStatus(status?: string): PaymentGatewayStatus {
  switch ((status || '').toUpperCase()) {
    case 'PAID':
      return 'PAID';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'FAILED':
    case 'REFUND':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

/**
 * TriPay Closed Payment QRIS Provider (Sandbox & Production).
 */
export class TripayPaymentProvider implements IPaymentProvider {
  public readonly name = 'tripay';
  private readonly apiKey: string;
  private readonly privateKey: string;
  private readonly merchantCode: string;
  private readonly baseUrl: string;

  constructor(apiKey: string, privateKey: string, merchantCode: string, isProduction = false) {
    this.apiKey = apiKey;
    this.privateKey = privateKey;
    this.merchantCode = merchantCode;
    this.baseUrl = isProduction ? 'https://tripay.co.id/api' : 'https://tripay.co.id/api-sandbox';
  }

  public async createQris(req: CreateQrisRequest): Promise<CreateQrisResult> {
    if (!this.apiKey || !this.privateKey || !this.merchantCode) {
      throw new Error('Kredensial TriPay (TRIPAY_API_KEY, TRIPAY_PRIVATE_KEY, TRIPAY_MERCHANT_CODE) belum lengkap.');
    }

    const amount = Math.round(req.amount);
    const expiredUnix = Math.floor(Date.now() / 1000) + req.expiryMinutes * 60;
    const signature = crypto
      .createHmac('sha256', this.privateKey)
      .update(`${this.merchantCode}${req.orderId}${amount}`)
      .digest('hex');

    const res = await fetch(`${this.baseUrl}/transaction/create`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        method: 'QRIS',
        merchant_ref: req.orderId,
        amount,
        customer_name: req.customerName || 'Telegram Buyer',
        customer_email: 'buyer@telegram.local',
        order_items: [
          {
            name: req.productName.slice(0, 60),
            price: amount,
            quantity: 1,
          },
        ],
        expired_time: expiredUnix,
        signature,
      }),
    });

    const json = (await res.json()) as { success?: boolean; message?: string; data?: Record<string, unknown> };
    if (!res.ok || !json.success || !json.data) {
      throw new Error(`TriPay QRIS gagal: ${json.message || res.statusText}`);
    }

    const d = json.data;
    const expiresAt = d.expired_time
      ? new Date(Number(d.expired_time) * 1000).toISOString()
      : new Date(expiredUnix * 1000).toISOString();

    return {
      provider: this.name,
      paymentRef: String(d.reference || req.orderId),
      qrString: String(d.qr_string || ''),
      qrUrl: String(d.qr_url || ''),
      expiresAt,
    };
  }

  public async checkStatus(_orderId: string, paymentRef: string): Promise<PaymentStatusResult> {
    if (!this.apiKey) {
      throw new Error('TRIPAY_API_KEY belum dikonfigurasi.');
    }

    const res = await fetch(
      `${this.baseUrl}/transaction/detail?reference=${encodeURIComponent(paymentRef)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
        },
      }
    );

    const json = (await res.json()) as { success?: boolean; data?: Record<string, unknown> };
    const rawStatus = String(json.data?.status || 'UNPAID');
    return {
      status: mapTripayStatus(rawStatus),
      paymentRef,
      rawStatus,
    };
  }

  public verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string
  ): WebhookParseResult {
    const event = getHeader(headers, 'x-callback-event');
    if (event && event !== 'payment_status') {
      return { valid: false, reason: `Unsupported TriPay event: ${event}` };
    }

    const incomingSig = getHeader(headers, 'x-callback-signature');
    if (!incomingSig) {
      return { valid: false, reason: 'Missing X-Callback-Signature header' };
    }

    const expectedSig = crypto
      .createHmac('sha256', this.privateKey)
      .update(rawBody, 'utf8')
      .digest('hex');

    if (!safeEqual(expectedSig.toLowerCase(), incomingSig.toLowerCase())) {
      return { valid: false, reason: 'Invalid TriPay HMAC-SHA256 signature' };
    }

    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return { valid: false, reason: 'Invalid JSON payload' };
    }

    const orderId = String(body.merchant_ref || '').trim();
    if (!orderId) {
      return { valid: false, reason: 'Missing merchant_ref' };
    }

    return {
      valid: true,
      orderId,
      paymentRef: String(body.reference || ''),
      status: mapTripayStatus(String(body.status || '')),
      amount: body.total_amount !== undefined ? Math.round(Number(body.total_amount)) : undefined,
    };
  }
}
