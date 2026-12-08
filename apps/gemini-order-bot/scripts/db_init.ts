import { loadConfig } from '../src/config/env.js';
import { createStoreRepository } from '../src/repositories/store.repository.js';

async function main() {
  const config = loadConfig();
  if (!config.databaseUrl) {
    console.log('ℹ️ DATABASE_URL kosong — akan menguji inisialisasi In-Memory Repository.');
  } else {
    console.log('🗄️ Menghubungkan ke Neon PostgreSQL dan menginisialisasi skema tabel...');
  }

  const repo = createStoreRepository(config.databaseUrl);
  await repo.initSchema();

  const [settings, products, stats] = await Promise.all([
    repo.getSettings(),
    repo.listProducts(false),
    repo.getSalesSummary(),
  ]);

  console.log('✅ Database siap!');
  console.log(`   • Emergency Stop : ${settings.emergencyStop ? 'AKTIF' : 'Nonaktif'}`);
  console.log(`   • Status Toko    : ${settings.storeOpen ? 'Buka' : 'Tutup'}`);
  console.log(`   • Jumlah Produk  : ${products.length}`);
  console.log(`   • Order Aktif    : ${stats.activeOrdersCount}`);
}

main().catch((err) => {
  console.error('❌ Gagal menginisialisasi database:', err);
  process.exit(1);
});
