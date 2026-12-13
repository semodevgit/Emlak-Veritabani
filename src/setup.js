/* ============================================================
   Otomatik kurulum (tek seferlik)

   Ne yapar?
     1. Veritabanı şemasını kurar  → supabase/migrations/*.sql (sürümlü)
     2. Görsel kovasını kurar      → Storage API ile "media" (herkese açık okuma)
   Yapılanlar emlak_meta tablosuna sürüm olarak yazılır; aynı sürüm bir daha
   çalışmaz. İleride yeni bir migration dosyası (002_...sql) eklenirse yalnızca
   o uygulanır.

   Ne zaman çalışır?
     - Deploy sırasında:  npm run vercel-build → scripts/setup.mjs
     - Güvenlik ağı:      API'nin her soğuk başlangıcında tek bir hızlı sürüm
                          kontrolü yapılır; eksik varsa kurulum tamamlanır.
   Aynı anda birden fazla örnek başlasa bile Postgres advisory lock sayesinde
   kurulum yalnızca bir kez yapılır.

   Gerekenler:
     SUPABASE_URL + SUPABASE_SECRET_KEY        (zaten gerekli)
     Şema için Postgres bağlantısı: SUPABASE_DB_URL ya da Vercel'in Supabase
     entegrasyonunun kendiliğinden eklediği POSTGRES_URL_NON_POOLING / POSTGRES_URL
   ============================================================ */
'use strict';
const fs = require('fs');
const path = require('path');
const { sb, BUCKET } = require('./supabase');
const media = require('./media');

const MIGRATIONS_DIR = path.join(__dirname, '..', 'supabase', 'migrations');
const STORAGE_VERSION = 1;
const LOCK_ID = 724501; // pg_advisory_xact_lock anahtarı (bu projeye özgü sabit)
const BUCKET_OPTS = {
  public: true,
  fileSizeLimit: 15 * 1024 * 1024,
  allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/x-icon', 'image/vnd.microsoft.icon']
};

const DB_URL = () => process.env.SUPABASE_DB_URL || process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL || '';

function migrations() {
  return fs.readdirSync(MIGRATIONS_DIR)
    .map(f => ({ f, m: /^(\d+)_.+\.sql$/.exec(f) }))
    .filter(x => x.m)
    .map(x => ({ version: +x.m[1], name: x.f, sql: fs.readFileSync(path.join(MIGRATIONS_DIR, x.f), 'utf8') }))
    .sort((a, b) => a.version - b.version);
}
const target = () => ({ schema: Math.max(0, ...migrations().map(m => m.version)), storage: STORAGE_VERSION });

/* Postgres bağlantı ayarı. Supabase SSL ister; yerel adreslerde SSL kapalı.
   (Vercel IPv6 desteklemez: Supabase'in "pooler" adresini kullanın; entegrasyon zaten onu verir.) */
function pgConfig() {
  const u = new URL(DB_URL());
  const local = ['localhost', '127.0.0.1', '::1'].includes(u.hostname);
  u.searchParams.delete('sslmode'); // pg'nin katı sertifika moduna düşmesin
  return { connectionString: u.toString(), ssl: local ? false : { rejectUnauthorized: false }, connectionTimeoutMillis: 10000, statement_timeout: 60000 };
}

/* Hızlı durum kontrolü (HTTP üzerinden, bağlantı açmadan) */
async function status() {
  const { data, error } = await sb().from('emlak_meta').select('key,value');
  if (error) return { schema: 0, storage: 0 }; // tablo yok → hiç kurulmamış
  const kv = Object.fromEntries(data.map(r => [r.key, r.value]));
  return { schema: +kv.schema_version || 0, storage: +kv.storage_version || 0 };
}

async function ensureBucket() {
  const st = sb().storage;
  const { data } = await st.getBucket(BUCKET);
  const { error } = data ? await st.updateBucket(BUCKET, BUCKET_OPTS) : await st.createBucket(BUCKET, BUCKET_OPTS);
  if (error && !/already exists/i.test(error.message)) throw new Error('Görsel kovası kurulamadı: ' + error.message);
}

/* Şemayı tek bir işlem (transaction) içinde, kilitli olarak uygular */
async function migrate(log) {
  const { Client } = require('pg');
  const client = new Client(pgConfig());
  await client.connect();
  const done = [];
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock($1)', [LOCK_ID]); // aynı anda yalnızca biri
    await client.query('create table if not exists public.emlak_meta (key text primary key, value text not null, updated_at timestamptz not null default now())');
    const meta = Object.fromEntries((await client.query('select key, value from public.emlak_meta')).rows.map(r => [r.key, r.value]));
    const cur = +meta.schema_version || 0;
    for (const m of migrations().filter(m => m.version > cur)) {
      log(`  → ${m.name} uygulanıyor`);
      await client.query(m.sql);
      await client.query("insert into public.emlak_meta (key, value) values ('schema_version', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [String(m.version)]);
      done.push(m.name);
    }
    if ((+meta.storage_version || 0) < STORAGE_VERSION) {
      log(`  → "${BUCKET}" görsel kovası kuruluyor`);
      await ensureBucket();
      await client.query("insert into public.emlak_meta (key, value) values ('storage_version', $1) on conflict (key) do update set value = excluded.value, updated_at = now()", [String(STORAGE_VERSION)]);
      done.push('storage');
    }
    await client.query('commit');
    if (done.length) await client.query("notify pgrst, 'reload schema'"); // Supabase API yeni tabloları hemen görsün
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    await client.end().catch(() => {});
  }
  return done;
}

/* Kurulum gerekiyorsa yapar. Sonuç: { applied: [...], schema, storage } */
async function ensureSetup({ log = () => {} } = {}) {
  const want = target();
  const s = await status();
  if (s.schema >= want.schema && s.storage >= want.storage) return { applied: [], ...s };

  if (s.schema < want.schema) {
    if (!DB_URL()) {
      const e = new Error('Veritabanı şeması kurulmamış. Vercel\'de Supabase entegrasyonunu bağlayın (POSTGRES_URL otomatik gelir) ya da SUPABASE_DB_URL ekleyin.');
      e.status = 503; throw e;
    }
    const applied = await migrate(log);
    return { applied, ...want };
  }

  // Şema tamam, yalnızca görsel kovası eksik (ör. SQL elle çalıştırıldıysa): bağlantı gerekmez
  log(`  → "${BUCKET}" görsel kovası kuruluyor`);
  await ensureBucket();
  const { error } = await sb().from('emlak_meta').upsert({ key: 'storage_version', value: String(STORAGE_VERSION), updated_at: new Date().toISOString() });
  if (error) throw new Error('Kurulum bilgisi yazılamadı: ' + error.message);
  return { applied: ['storage'], ...want };
}

/* Deploy sırasında bu API'nin kendi Vercel hesabını kaydeder: yalnızca bu hesabın
   projeleri (müşteri siteleri) veritabanına bağlanabilir. Zaten kayıtlıysa dokunmaz. */
async function pinOwnerFromEnv() {
  const t = process.env.VERCEL_OIDC_TOKEN;
  if (!t || process.env.VERCEL_OWNER_ID) return null;
  let owner;
  try { owner = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString()).owner_id; } catch { return null; }
  if (!owner) return null;
  for (let i = 0; i < 5; i++) { // yeni kurulan tabloyu Supabase API'si birkaç saniyede görür
    const { error } = await sb().from('emlak_meta').upsert({ key: 'vercel_owner_id', value: owner }, { onConflict: 'key', ignoreDuplicates: true });
    if (!error) return owner;
    await new Promise(r => setTimeout(r, 1500));
  }
  return null;
}

/* Cloudflare R2 (tanımlıysa): kovaya CORS kuralı yazılır; tarayıcı görseli doğrudan R2'ye
   yükleyebilsin ve ziyaretçi önbelleği (service worker) görseli okuyabilsin. Sürümlüdür:
   emlak_meta.r2_setup = "<sürüm>|<kova>"; kova adı değişirse yeniden yazılır. */
async function ensureR2({ log = () => {} } = {}) {
  if (!media.r2On) return null;
  const { data, error } = await sb().from('emlak_meta').select('value').eq('key', 'r2_setup').maybeSingle();
  if (error) throw new Error('Kurulum bilgisi okunamadı: ' + error.message);
  if (data?.value === media.r2SetupId()) return false;
  log(`  → R2 kovası "${media.R2.bucket}" için CORS kuralı yazılıyor`);
  try { await media.setupR2(); }
  catch (e) {
    // Anahtar yalnızca dosya yetkiliyse kova ayarını değiştiremez: kural Cloudflare panelinden eklenir
    // (README). Bu bir arıza değildir; yükleme ve okuma bu anahtarla çalışır.
    if (!/AccessDenied|Unauthorized|Forbidden|^403$/i.test(e.code || '')) throw e;
    log('  ⚠ Anahtarın kova ayarı yetkisi yok: CORS kuralı Cloudflare panelinden eklenmiş olmalı (README).');
    corsManual = true;
    return false;
  }
  const w = await sb().from('emlak_meta').upsert({ key: 'r2_setup', value: media.r2SetupId(), updated_at: new Date().toISOString() });
  if (w.error) throw new Error('Kurulum bilgisi yazılamadı: ' + w.error.message);
  return true;
}

/* API için: her örnekte bir kez çalışır, sonrası bedava */
let ready = null, r2Ready = null, r2Error = '', r2At = 0, corsManual = false;
/* R2 kurulumu API'yi kilitlemez (belgeler/mesajlar çalışmaya devam eder); hata /v1/health'te görünür,
   en fazla dakikada bir yeniden denenir. */
function ensureR2Ready() {
  if (!r2Ready && Date.now() - r2At > 60000) {
    r2At = Date.now();
    r2Ready = ensureR2().then(r => { r2Error = ''; return r; }, e => {
      r2Error = e.message + (e.cause ? ` (${e.cause.message || e.cause})` : ''); r2Ready = null;
      console.error('R2 kurulumu:', r2Error);
    });
  }
  return r2Ready || Promise.resolve();
}
const ensureReady = () => (ready ??= ensureSetup().catch(e => { ready = null; throw e; })).then(r => { ensureR2Ready(); return r; });
const mediaStatus = async () => {
  await ensureR2Ready();
  return { store: media.primary().kind, r2: !media.r2On ? 'kapalı' : r2Error ? 'hata: ' + r2Error : corsManual ? 'hazır (CORS panelden)' : 'hazır' };
};

module.exports = { ensureSetup, ensureReady, ensureR2, mediaStatus, status, target, pinOwnerFromEnv };
