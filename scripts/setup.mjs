#!/usr/bin/env node
/* ============================================================
   Tek seferlik kurulum: şema + görsel kovası.
   - Vercel her deploy'da çalıştırır (npm run vercel-build). Zaten kuruluysa
     hiçbir şey yapmadan geçer.
   - Elle: npm run setup  (.env içinde SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_DB_URL)
   Deploy sırasında ortam değişkenleri henüz yoksa build'i bozmaz; kurulum,
   API'nin ilk isteğinde tamamlanır.
   ============================================================ */
import { createRequire } from 'module';
try { process.loadEnvFile('.env'); } catch {}
const require = createRequire(import.meta.url);
const build = process.argv.includes('--build');

const hasSupabase = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL) && (process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY);
if (!hasSupabase) {
  const msg = 'Supabase ortam değişkenleri yok; kurulum atlandı.';
  if (build) { console.log(`\n  ⚠ ${msg} API'nin ilk isteğinde tekrar denenecek.\n`); process.exit(0); }
  console.error(`\n  ✘ ${msg} .env dosyasına SUPABASE_URL ve SUPABASE_SECRET_KEY ekleyin.\n`); process.exit(1);
}

const { ensureSetup, ensureR2, pinOwnerFromEnv } = require('../src/setup.js');
console.log('\n  Emlak-Veritabani kurulum kontrolü…');
try {
  const r = await ensureSetup({ log: m => console.log(m) });
  console.log(r.applied.length ? `  ✔ Kuruldu: ${r.applied.join(', ')}` : '  ✔ Zaten kurulu, bir şey yapılmadı.');
  console.log(`    şema sürümü ${r.schema} · depo sürümü ${r.storage}`);
  try {
    const r2 = await ensureR2({ log: m => console.log(m) });
    if (r2 !== null) console.log(r2 ? '  ✔ R2 görsel deposu hazır (CORS yazıldı).' : '  ✔ R2 görsel deposu zaten hazır.');
  } catch (e) { console.error(`  ⚠ R2 kurulumu tamamlanamadı: ${e.message}${e.cause ? ` (${e.cause.message})` : ''}. API ilk istekte yeniden dener.`); }
  const owner = await pinOwnerFromEnv().catch(() => null);
  if (owner) console.log('  ✔ Vercel hesabı kaydedildi: yalnızca bu hesabın siteleri bağlanabilir.');
  console.log('');
} catch (e) {
  console.error(`  ✘ Kurulum tamamlanamadı: ${e.message}`);
  // Deploy'u bozma: API ilk istekte yeniden dener ve /v1/health hatayı gösterir
  process.exit(build ? 0 : 1);
}
