import { convertStaticQrisToDynamic } from '../qris-converter.js';
import type {
  CreateQrisRequest,
  CreateQrisResult,
  IPaymentProvider,
  PaymentStatusResult,
  WebhookParseResult,
} from './payment.interface.js';

/**
 * Personal Static QRIS Provider (Zero Gateway Registration).
 * Converts your personal static QRIS string into an amount-locked QRIS (with unique code),
 * then lets buyers upload payment proof and immediately proceed to fill order credentials.
 */
export class StaticQrisPaymentProvider implements IPaymentProvider {
  public readonly name = 'static_qris';
  private readonly staticPayload: string;
  private readonly injectAmount: boolean;

  constructor(staticPayload: string, injectAmount = true) {
    this.staticPayload = staticPayload.trim();
    this.injectAmount = injectAmount;
  }

  public async createQris(req: CreateQrisRequest): Promise<CreateQrisResult> {
    if (!this.staticPayload) {
      throw new Error(
        'STATIC_QRIS_PAYLOAD belum diisi di Environment Variables. Scan QRIS statis Anda untuk mendapatkan teks 000201... lalu masukkan ke .env / Vercel.'
      );
    }

    const qrString = this.injectAmount
      ? convertStaticQrisToDynamic(this.staticPayload, req.amount)
      : this.staticPayload;

    const expiresAt = new Date(Date.now() + req.expiryMinutes * 60_000).toISOString();
    return {
      provider: this.name,
      paymentRef: `SQRIS-${req.orderId}`,
      qrString,
      qrUrl: '',
      expiresAt,
    };
  }

  public async checkStatus(_orderId: string, paymentRef: string): Promise<PaymentStatusResult> {
    return {
      status: 'PENDING',
      paymentRef,
      rawStatus: 'awaiting_proof',
    };
  }

  public verifyAndParseWebhook(): WebhookParseResult {
    return {
      valid: false,
      reason: 'static_qris mode uses buyer proof upload instead of gateway webhook',
    };
  }
}
