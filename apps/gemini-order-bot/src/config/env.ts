import dotenv from 'dotenv';
dotenv.config();

export type PaymentProviderName = 'static_qris' | 'midtrans' | 'tripay' | 'mock';

export interface BotConfig {
  botToken: string;
  adminId: number;
  databaseUrl: string;
  encryptionKey: string;
  webhookSecret: string;
  webhookUrl: string;
  storeName: string;
  adminContactUsername: string;
  operatingHours: string;
  qrisExpiryMinutes: number;
  emergencyStopEnv: boolean;
  paymentProvider: PaymentProviderName;
  staticQrisPayload: string;
  staticQrisUseUniqueCode: boolean;
  staticQrisInjectAmount: boolean;
  midtransServerKey: string;
  midtransIsProduction: boolean;
  tripayApiKey: string;
  tripayPrivateKey: string;
  tripayMerchantCode: string;
  tripayIsProduction: boolean;
  mockWebhookSecret: string;
  isProduction: boolean;
}

function parsePaymentProvider(raw?: string): PaymentProviderName {
  const normalized = (raw || 'static_qris').trim().toLowerCase();
  if (
    normalized === 'static_qris' ||
    normalized === 'midtrans' ||
    normalized === 'tripay' ||
    normalized === 'mock'
  ) {
    return normalized;
  }
  return 'static_qris';
}

export function loadConfig(): BotConfig {
  const expiryParsed = parseInt(process.env.QRIS_EXPIRY_MINUTES || '15', 10);
  const qrisExpiryMinutes = Number.isFinite(expiryParsed) && expiryParsed > 0 ? expiryParsed : 15;

  return {
    botToken: (process.env.BOT_TOKEN || '').trim(),
    adminId: parseInt(process.env.ADMIN_ID || '0', 10) || 0,
    databaseUrl: (process.env.DATABASE_URL || '').trim(),
    encryptionKey: (process.env.ENCRYPTION_KEY || '').trim(),
    webhookSecret: (process.env.WEBHOOK_SECRET || '').trim(),
    webhookUrl: (process.env.WEBHOOK_URL || '').trim(),
    storeName: (process.env.STORE_NAME || 'Gemini Pro Store').trim(),
    adminContactUsername: (process.env.ADMIN_CONTACT_USERNAME || '').replace(/^@/, '').trim(),
    operatingHours: (process.env.OPERATING_HOURS || '08.00 – 22.00 WIB').trim(),
    qrisExpiryMinutes,
    emergencyStopEnv: (process.env.BOT_EMERGENCY_STOP || 'false').trim().toLowerCase() === 'true',
    paymentProvider: parsePaymentProvider(process.env.PAYMENT_PROVIDER),
    staticQrisPayload: (process.env.STATIC_QRIS_PAYLOAD || '').trim(),
    staticQrisUseUniqueCode: (process.env.STATIC_QRIS_USE_UNIQUE_CODE || 'true').trim().toLowerCase() !== 'false',
    staticQrisInjectAmount: (process.env.STATIC_QRIS_INJECT_AMOUNT || 'true').trim().toLowerCase() !== 'false',
    midtransServerKey: (process.env.MIDTRANS_SERVER_KEY || '').trim(),
    midtransIsProduction: (process.env.MIDTRANS_IS_PRODUCTION || 'false').trim().toLowerCase() === 'true',
    tripayApiKey: (process.env.TRIPAY_API_KEY || '').trim(),
    tripayPrivateKey: (process.env.TRIPAY_PRIVATE_KEY || '').trim(),
    tripayMerchantCode: (process.env.TRIPAY_MERCHANT_CODE || '').trim(),
    tripayIsProduction: (process.env.TRIPAY_IS_PRODUCTION || 'false').trim().toLowerCase() === 'true',
    mockWebhookSecret: (process.env.MOCK_WEBHOOK_SECRET || 'mock_secret_key').trim(),
    isProduction: (process.env.NODE_ENV || '').trim().toLowerCase() === 'production',
  };
}
