import type { BotConfig } from '../../config/env.js';
import type { IPaymentProvider } from './payment.interface.js';
import { MidtransPaymentProvider } from './midtrans.provider.js';
import { MockPaymentProvider } from './mock.provider.js';
import { StaticQrisPaymentProvider } from './static-qris.provider.js';
import { TripayPaymentProvider } from './tripay.provider.js';

export function createPaymentProvider(config: BotConfig): IPaymentProvider {
  switch (config.paymentProvider) {
    case 'static_qris':
      return new StaticQrisPaymentProvider(config.staticQrisPayload, config.staticQrisInjectAmount);
    case 'midtrans':
      return new MidtransPaymentProvider(config.midtransServerKey, config.midtransIsProduction);
    case 'tripay':
      return new TripayPaymentProvider(
        config.tripayApiKey,
        config.tripayPrivateKey,
        config.tripayMerchantCode,
        config.tripayIsProduction
      );
    case 'mock':
    default:
      return new MockPaymentProvider(config.mockWebhookSecret);
  }
}
