import { webhookCallback } from 'grammy';
import type { IncomingMessage, ServerResponse } from 'http';
import { createBot, type BotContainer } from '../src/bot/bot.js';
import { loadConfig } from '../src/config/env.js';

let cachedContainer: BotContainer | null = null;
let cachedHandleUpdate: ((req: IncomingMessage, res: ServerResponse) => Promise<void>) | null = null;

function getRuntime() {
  if (!cachedContainer || !cachedHandleUpdate) {
    const config = loadConfig();
    cachedContainer = createBot(config);
    cachedHandleUpdate = webhookCallback(cachedContainer.bot, 'http');
  }
  return {
    container: cachedContainer,
    handleUpdate: cachedHandleUpdate,
  };
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { container, handleUpdate } = getRuntime();
  const { config } = container;

  // 1. Health check endpoint
  if (req.method === 'GET') {
    let emergencyStop = config.emergencyStopEnv;
    try {
      const settings = await container.repo.getSettings();
      emergencyStop = emergencyStop || settings.emergencyStop;
    } catch {
      // keep env fallback if DB check fails during cold probe
    }

    const warnings: string[] = [];
    if (config.isProduction) {
      if (!config.databaseUrl) warnings.push('DATABASE_URL is not set (using ephemeral in-memory store)');
      if (!config.encryptionKey) warnings.push('ENCRYPTION_KEY is not set (using dev fallback key)');
      if (config.paymentProvider === 'static_qris' && !config.staticQrisPayload) {
        warnings.push('STATIC_QRIS_PAYLOAD is empty');
      }
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        status: warnings.length > 0 ? 'degraded' : 'ok',
        service: 'GeminiOrderBot',
        storeName: config.storeName,
        mode: 'vercel-serverless',
        runtime: 'Node.js 22 (TypeScript)',
        framework: 'grammY',
        paymentProvider: config.paymentProvider,
        emergencyStop,
        ...(warnings.length > 0 ? { warnings } : {}),
      })
    );
    return;
  }

  // 2. Telegram Webhook receiver
  if (req.method === 'POST') {
    if (config.webhookSecret) {
      const secretHeader = req.headers['x-telegram-bot-api-secret-token'];
      if (secretHeader !== config.webhookSecret) {
        res.statusCode = 403;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: false, error: 'Forbidden: invalid secret token' }));
        return;
      }
    }

    try {
      await handleUpdate(req, res);
    } catch (err) {
      console.error('Telegram webhook execution error:', err);
      if (!res.writableEnded) {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, error: String(err) }));
      }
    }
    return;
  }

  res.statusCode = 405;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
}
