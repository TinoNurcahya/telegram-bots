export type PaymentGatewayStatus = 'PENDING' | 'PAID' | 'EXPIRED' | 'FAILED';

export interface CreateQrisRequest {
  orderId: string;
  amount: number;
  productName: string;
  customerName: string;
  expiryMinutes: number;
}

export interface CreateQrisResult {
  provider: string;
  paymentRef: string;
  qrString: string;
  qrUrl: string;
  expiresAt: string;
}

export interface PaymentStatusResult {
  status: PaymentGatewayStatus;
  paymentRef?: string;
  rawStatus?: string;
}

export interface WebhookParseResult {
  valid: boolean;
  orderId?: string;
  paymentRef?: string;
  status?: PaymentGatewayStatus;
  amount?: number;
  reason?: string;
}

export interface IPaymentProvider {
  readonly name: string;
  createQris(req: CreateQrisRequest): Promise<CreateQrisResult>;
  checkStatus(orderId: string, paymentRef: string): Promise<PaymentStatusResult>;
  verifyAndParseWebhook(
    headers: Record<string, string | string[] | undefined>,
    rawBody: string
  ): WebhookParseResult;
}
