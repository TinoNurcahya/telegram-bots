import crypto from 'crypto';
import type {
  CreateQrisRequest,
  CreateQrisResult,
  IPaymentProvider,
  PaymentGatewayStatus,
  PaymentStatusResult,
  WebhookParseResult,
} from './payment.interface.js';

function mapMidtransStatus(status?: string): PaymentGatewayStatus {
  switch ((status || '').toLowerCase()) {
    case 'settlement':
    case 'capture':
      return 'PAID';
    case 'expire':
      return 'EXPIRED';
    case 'cancel':
    case 'deny':
    case 'failure':
      return 'FAILED';
    default:
      return 'PENDING';
  }
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Midtrans Core API QRIS Provider (Sandbox & Production).
 * Supports Indonesian individual (perorangan) merchant accounts via Midtrans Core API.
 */
export class MidtransPaymentProvider implements IPaymentProvider {
  public readonly name = 'midtrans';
  private readonly serverKey: string;
  private readonly baseUrl: string;

  constructor(serverKey: string, isProduction = false) {
    this.serverKey = serverKey;
    this.baseUrl = isProduction ? 'https://api.midtrans.com' : 'https://api.sandbox.midtrans.com';
  }

  private getAuthHeader(): string {
    return `Basic ${Buffer.from(`${this.serverKey}:`).toString('base64')}`;
  }

  public async createQris(req: CreateQrisRequest): Promise<CreateQrisResult> {
    if (!this.serverKey) {
      throw new Error('MIDTRANS_SERVER_KEY belum dikonfigurasi.');
    }

    const res = await fetch(`${this.baseUrl}/v2/charge`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: this.getAuthHeader(),
      },
      body: JSON.stringify({
        payment_type: 'qris',
        transaction_details: {
          order_id: req.orderId,
          gross_amount: Math.round(req.amount),
        },
        item_details: [
          {
            id: req.orderId,
            price: Math.round(req.amount),
            quantity: 1,
            name: req.productName.slice(0, 50),
          },
        ],
        customer_details: {
          first_name: req.customerName.slice(0, 50) || 'Customer',
        },
        qris: {
          acquirer: 'gopay',
        },
        custom_expiry: {
          expiry_duration: req.expiryMinutes,
          unit: 'minute',
        },
      }),
    });

    const data = (await res.json()) as Record<string, unknown>;
    if (!res.ok || (data.status_code && !String(data.status_code).startsWith('2'))) {
      throw new Error(`Midtrans QRIS gagal: ${String(data.status_message || res.statusText)}`);
    }

    const actions = Array.isArray(data.actions) ? (data.actions as Array<{ name?: string; url?: string }>) : [];
    const qrAction = actions.find((a) => a.name === 'generate-qr-code' || a.name === 'generate-qr-code-v2');
    const qrString = String(data.qr_string || '');
    const qrUrl = String(qrAction?.url || '');
    const expiresAt = data.expiry_time
      ? new Date(String(data.expiry_time).replace(' ', 'T') + '+07:00').toISOString()
      : new Date(Date.now() + req.expiryMinutes * 60_000).toISOString();

    return {
      provider: this.name,
      paymentRef: String(data.transaction_id || req.orderId),
      qrString,
      qrUrl,
      expiresAt,
    };
  }

  public async checkStatus(orderId: string, _paymentRef: string): Promise<PaymentStatusResult> {
    if (!this.serverKey) {
      throw new Error('MIDTRANS_SERVER_KEY belum dikonfigurasi.');
    }

    const res = await fetch(`${this.baseUrl}/v2/${encodeURIComponent(orderId)}/status`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: this.getAuthHeader(),
      },
    });

    const data = (await res.json()) as Record<string, unknown>;
    const rawStatus = String(data.transaction_status || 'pending');
    return {
      status: mapMidtransStatus(rawStatus),
      paymentRef: String(data.transaction_id || orderId),
      rawStatus,
    };
  }

  public verifyAndParseWebhook(
    _headers: Record<string, string | string[] | undefined>,
    rawBody: string
  ): WebhookParseResult {
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return { valid: false, reason: 'Invalid JSON payload' };
    }

    const orderId = String(body.order_id || '');
    const statusCode = String(body.status_code || '');
    const grossAmount = String(body.gross_amount || '');
    const signatureKey = String(body.signature_key || '');

    if (!orderId || !statusCode || !grossAmount || !signatureKey) {
      return { valid: false, reason: 'Missing Midtrans required webhook fields' };
    }

    const expectedSig = crypto
      .createHash('sha512')
      .update(`${orderId}${statusCode}${grossAmount}${this.serverKey}`, 'utf8')
      .digest('hex');

    if (!safeEqual(expectedSig.toLowerCase(), signatureKey.toLowerCase())) {
      return { valid: false, reason: 'Invalid Midtrans SHA-512 signature_key' };
    }

    return {
      valid: true,
      orderId,
      paymentRef: String(body.transaction_id || orderId),
      status: mapMidtransStatus(String(body.transaction_status || '')),
      amount: Math.round(Number(grossAmount)),
    };
  }
}
