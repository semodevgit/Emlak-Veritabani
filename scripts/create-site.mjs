#!/usr/bin/env node
/* ============================================================
   Yeni müşteri sitesi oluşturur ve site anahtarını (DATA_API_KEY) verir.

   Kullanım:
     npm run create-site -- <slug> "<Firma Adı>"
     npm run create-site -- --list
     npm run create-site -- --rotate <slug>

   Gerekenler (.env veya ortam değişkeni):
     API_URL     Emlak-Veritabani adresi (ör. https://emlak-veritabani.vercel.app)
     MASTER_KEY  API'deki MASTER_KEY ile aynı değer
   ============================================================ */
try { process.loadEnvFile('.env'); } catch {}

const API = (process.env.API_URL || 'http://localhost:4000').replace(/\/+$/, '');
const KEY = process.env.MASTER_KEY;
if (!KEY) { console.error('MASTER_KEY tanımlı değil (.env dosyasına ekleyin).'); process.exit(1); }

const call = async (method, path, body) => {
  const r = await fetch(API + path, { method, headers: { authorization: 'Bearer ' + KEY, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error(`Hata (${r.status}): ${j.error || r.statusText}`); process.exit(1); }
  return j;
};

const [a, b] = process.argv.slice(2);
if (a === '--list') {
  const { sites } = await call('GET', '/v1/admin/sites');
  console.table(sites.map(s => ({ slug: s.slug, ad: s.name, aktif: s.active, olusturma: s.created_at.slice(0, 10) })));
} else if (a === '--rotate' && b) {
  const r = await call('POST', `/v1/admin/sites/${encodeURIComponent(b)}/rotate-key`);
  console.log(`\n  ${r.site.name} için yeni anahtar:\n\n  DATA_API_KEY=${r.key}\n\n  ${r.note}\n`);
} else if (a && b) {
  const r = await call('POST', '/v1/admin/sites', { slug: a, name: b });
  console.log(`\n  ✔ ${r.site.name} oluşturuldu (${r.site.slug})\n`);
  console.log('  Sitenin Vercel projesine şu ortam değişkenlerini girin:\n');
  console.log(`  DATA_API_URL=${API}`);
  console.log(`  DATA_API_KEY=${r.key}\n`);
  console.log(`  ${r.note}\n`);
} else {
  console.log('Kullanım:\n  npm run create-site -- <slug> "<Firma Adı>"\n  npm run create-site -- --list\n  npm run create-site -- --rotate <slug>');
}
