import { createBot } from './bot/bot.js';
import { setupBotCommands } from './bot/commands.js';
import { loadConfig } from './config/env.js';

const config = loadConfig();

if (!config.botToken) {
  console.error('⚠️ [ERROR] BOT_TOKEN belum diset di file .env!');
  console.error('Silakan salin .env.example menjadi .env dan isi BOT_TOKEN serta ADMIN_ID.');
  process.exit(1);
}

const { bot, repo } = createBot(config);

async function bootstrap() {
  await repo.initSchema();
  console.log(`🚀 Memulai ${config.storeName} (mode Long Polling lokal, payment=${config.paymentProvider})...`);
  bot.start({
    onStart: async (botInfo) => {
      console.log(`✅ Bot @${botInfo.username} aktif dan siap menerima order!`);
      try {
        await setupBotCommands(bot.api, config.adminId);
        console.log('✅ Menu perintah Telegram berhasil didaftarkan.');
      } catch (err) {
        console.warn('⚠️ Gagal mendaftarkan menu perintah:', err);
      }
    },
  });
}

bootstrap().catch((err) => {
  console.error('❌ Gagal menjalankan bot:', err);
  process.exit(1);
});
