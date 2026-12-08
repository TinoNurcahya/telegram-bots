import { Bot } from 'grammy';
import { ADMIN_COMMANDS, PUBLIC_COMMANDS, setupBotCommands } from '../src/bot/commands.js';
import { loadConfig } from '../src/config/env.js';

const config = loadConfig();

if (!config.botToken) {
  console.error('❌ [ERROR] BOT_TOKEN belum diset di file .env!');
  process.exit(1);
}

const bot = new Bot(config.botToken);
const command = process.argv[2] || 'info';

async function main() {
  switch (command) {
    case 'info':
    case '--info': {
      console.log('📡 Mengambil informasi webhook saat ini dari Telegram API...');
      const info = await bot.api.getWebhookInfo();
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      console.log(`🌐 Webhook URL       : ${info.url || '(Tidak ada webhook aktif - Mode Polling)'}`);
      console.log(`⏳ Pending Updates   : ${info.pending_update_count}`);
      console.log(`⚡ Max Connections   : ${info.max_connections || 'Default (40)'}`);
      if (info.last_error_date) {
        const errDate = new Date(info.last_error_date * 1000).toLocaleString('id-ID');
        console.log(`⚠️ Last Error Date   : ${errDate}`);
        console.log(`⚠️ Last Error Message: ${info.last_error_message}`);
      } else {
        console.log('✅ Webhook Health    : Sehat (Tidak ada riwayat error)');
      }
      console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
      break;
    }

    case 'set':
    case '--set': {
      const targetUrl = process.argv[3] || config.webhookUrl;
      if (!targetUrl || targetUrl.includes('your-gemini-order-bot.vercel.app')) {
        console.error('❌ [ERROR] URL Webhook tidak valid!');
        console.error('Contoh: npm run webhook:set https://gemini-order-bot.vercel.app/api/index');
        process.exit(1);
      }

      console.log(`🚀 Mendaftarkan Webhook Telegram ke: ${targetUrl}`);
      await bot.api.setWebhook(targetUrl, {
        secret_token: config.webhookSecret || undefined,
        drop_pending_updates: false,
        allowed_updates: ['message', 'callback_query'],
      });
      console.log('✅ Webhook berhasil diaktifkan di Telegram!');
      if (config.webhookSecret) {
        console.log('🛡️ Secret token otentikasi webhook berhasil dipasang.');
      }

      await setupBotCommands(bot.api, config.adminId);
      console.log('✅ Menu perintah Telegram berhasil didaftarkan.');
      break;
    }

    case 'delete':
    case '--delete': {
      console.log('🗑️ Menghapus webhook Telegram...');
      await bot.api.deleteWebhook({ drop_pending_updates: false });
      console.log('✅ Webhook berhasil dihapus.');
      break;
    }

    case 'commands':
    case '--commands': {
      await setupBotCommands(bot.api, config.adminId);
      console.log('✅ Perintah publik didaftarkan:');
      PUBLIC_COMMANDS.forEach((c) => console.log(`   /${c.command.padEnd(10)} - ${c.description}`));
      if (config.adminId > 0) {
        console.log(`👑 Perintah khusus Admin (${config.adminId}):`);
        ADMIN_COMMANDS.slice(PUBLIC_COMMANDS.length).forEach((c) =>
          console.log(`   /${c.command.padEnd(10)} - ${c.description}`)
        );
      }
      break;
    }

    case 'health':
    case '--health': {
      const targetUrl = process.argv[3] || config.webhookUrl;
      console.log(`🩺 Memeriksa GET ${targetUrl}`);
      const res = await fetch(targetUrl);
      const data = await res.json();
      console.log(`HTTP Status : ${res.status} ${res.statusText}`);
      console.log('Response    :', data);
      break;
    }

    default: {
      console.log('📖 Webhook Manager:');
      console.log('   npm run webhook:info      - Cek status webhook');
      console.log('   npm run webhook:set <url> - Pasang webhook Vercel');
      console.log('   npm run webhook:delete    - Hapus webhook');
      console.log('   npm run webhook:commands  - Daftarkan menu command');
      console.log('   npm run webhook:health    - Cek health endpoint');
    }
  }
}

main().catch((err) => {
  console.error('❌ Error:', err);
  process.exit(1);
});
