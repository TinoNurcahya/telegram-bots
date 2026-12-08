import type { IncomingMessage, ServerResponse } from 'http';
import { createBot, type BotContainer } from '../src/bot/bot.js';
import { loadConfig } from '../src/config/env.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

type RawBodyRequest = IncomingMessage & {
  body?: unknown;
  rawBody?: string | Buffer;
};

async function readRawBody(req: RawBodyRequest): Promise<string> {
  if (typeof req.rawBody === 'string') return req.rawBody;
  if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString('utf8');

  if (!req.readableEnded) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    }
    if (chunks.length > 0) {
      return Buffer.concat(chunks).toString('utf8');
    }
  }

  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  return '';
}

export function createPaymentWebhookHandler(containerFactory: () => BotContainer) {
  return async function paymentWebhookHandler(
    req: RawBodyRequest,
    res: ServerResponse
  ): Promise<void> {
    if (req.method === 'GET') {
      const container = containerFactory();
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          status: 'ok',
          endpoint: 'payment-webhook',
          provider: container.paymentProvider.name,
        })
      );
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, message: 'Method Not Allowed' }));
      return;
    }

    const container = containerFactory();
    const rawBody = await readRawBody(req);
    const verified = container.paymentProvider.verifyAndParseWebhook(req.headers, rawBody);

    if (!verified.valid || !verified.orderId) {
      res.statusCode = 403;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: false,
          message: verified.reason || 'Invalid webhook signature',
        })
      );
      return;
    }

    const order = await container.repo.getOrderById(verified.orderId);
    if (!order) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, message: 'Order not found' }));
      return;
    }

    // Amount tamper check
    if (verified.amount !== undefined && Math.round(verified.amount) < order.amount) {
      res.statusCode = 400;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ success: false, message: 'Amount mismatch' }));
      return;
    }

    if (verified.status === 'PAID') {
      const result = await container.orderService.handlePaymentConfirmed(order.orderId, container.bot.api);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          success: true,
          orderId: order.orderId,
          transitioned: result.transitioned,
          status: result.order?.status || order.status,
        })
      );
      return;
    }

    if (verified.status === 'EXPIRED' && order.status === 'PENDING_PAYMENT') {
      await container.repo.updateOrderStatus(order.orderId, 'EXPIRED');
    } else if (verified.status === 'FAILED' && order.status === 'PENDING_PAYMENT') {
      await container.repo.updateOrderStatus(order.orderId, 'CANCELLED');
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        success: true,
        orderId: order.orderId,
        status: verified.status,
      })
    );
  };
}

let cachedContainer: BotContainer | null = null;
function getDefaultContainer(): BotContainer {
  if (!cachedContainer) {
    cachedContainer = createBot(loadConfig());
  }
  return cachedContainer;
}

export default createPaymentWebhookHandler(getDefaultContainer);
