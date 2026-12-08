import type { Api } from 'grammy';

export const PUBLIC_COMMANDS = [
  { command: 'start', description: 'Menu utama' },
  { command: 'catalog', description: 'Daftar produk' },
  { command: 'orders', description: 'Pesanan saya' },
  { command: 'help', description: 'Bantuan' },
];

export const ADMIN_COMMANDS = [
  ...PUBLIC_COMMANDS,
  { command: 'admin', description: 'Panel admin' },
];

export async function setupBotCommands(api: Api, adminId?: number): Promise<void> {
  await api.setMyCommands(PUBLIC_COMMANDS);
  if (adminId && adminId > 0) {
    await api.setMyCommands(ADMIN_COMMANDS, {
      scope: { type: 'chat', chat_id: adminId },
    });
  }
}
