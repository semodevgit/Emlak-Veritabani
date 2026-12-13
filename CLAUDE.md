# CLAUDE.md — Emlak-Veritabani (aracı veri API'si)

Bu repo, **Emlak-Ajans** sitelerinin (https://github.com/semodevgit/Emlak-Ajans) tek veri kapısıdır: siteler ile Supabase (Postgres + Storage) arasında duran, Vercel'de çalışan bir **API**. Sayfa sunmaz (`/` yalnızca `{"service":"emlak-veritabani","ok":true}` döner; `robots.txt` her şeyi engeller).

Canlı adres: `https://emlak-veritabani.vercel.app`. Bu adres Emlak-Ajans'ta **koda gömülüdür** (`lib/store/index.js` → `DEFAULT_DATA_API`). Taşınırsa orayı da güncelleyin.

---

## 1. Değişmez ilkeler

1. **Yalıtım:** Bir site başka bir sitenin belgesine, mesajına ya da görseline hiçbir koşulda erişemez. `site_id` **yalnızca** doğrulanmış kimlikten (`req.site`) gelir; istek gövdesinden, sorgu dizgesinden ya da yoldan asla okunmaz. Her sorgu `.eq('site_id', req.site.id)` ile, her Storage yolu `<site_id>/` önekiyle sınırlanır.
2. **Sıfır ayar:** Müşteri sitesi açmak için burada hiçbir şey yapılmaz. Vercel'de yeni bir Emlak-Ajans projesi ilk istekte kendi sitesini kendisi açar. Bunu bozan (zorunlu anahtar, elle kayıt, yeni zorunlu env) değişiklik yapmayın.
3. **Kendiliğinden kurulum:** Şema, güvenlik ayarları ve görsel kovası deploy sırasında (ve güvenlik ağı olarak ilk istekte) **tek seferlik ve sürümlü** kurulur. Kimse SQL Editor'a gitmek zorunda kalmamalı.
4. **Görseller bu API'den geçmez.** API yalnızca imzalı yükleme adresi üretir; yükleme tarayıcı → depo (Cloudflare R2, yoksa Supabase Storage), okuma ziyaretçi → deponun CDN'idir.
5. Gizli Supabase anahtarı (`SUPABASE_SECRET_KEY` / `SUPABASE_SERVICE_ROLE_KEY`) yalnızca bu sunucudadır; sitelere ya da tarayıcıya asla gitmez.

---

## 2. Klasör yapısı

| Yol | Ne işe yarar |
| --- | --- |
| `src/app.js` | Tüm uç noktalar (Express 5). `module.exports = app`. |
| `src/auth.js` | `siteAuth` (Vercel OIDC JWT **ya da** `ek_…` anahtar → `req.site`), `masterAuth` (MASTER_KEY), anahtar üretme/özetleme, önbellekler. |
| `src/setup.js` | Otomatik kurulum: sürümlü migration'lar, Storage kovası, `emlak_meta`, advisory lock, Vercel hesabı sabitleme. |
| `src/supabase.js` | Tembel Supabase istemcisi `sb()`, `BUCKET`, `publicBase()`, `check()` yardımcı. |
| `src/media.js` | Görsel depoları: R2 (birincil, `R2_*` tanımlıysa) + Supabase Storage (eski görseller / R2 yoksa). İmzalama, listeleme, silme, R2 CORS kurulumu. |
| `src/s3.js` | Bağımlılıksız S3 (SigV4) istemcisi: presign, başlıkla imzalı istek. AWS'nin resmî test vektörleriyle doğrulandı; değiştirirseniz yeniden doğrulayın. |
| `supabase/migrations/NNN_ad.sql` | Sürümlü şema. Dosya adındaki sayı = sürüm. |
| `scripts/setup.mjs` | Kurulumu çalıştırır. `npm run vercel-build` (deploy) / `npm run setup` (elle). |
| `scripts/create-site.mjs` | İsteğe bağlı MASTER_KEY aracı: listeleme, Vercel dışı site için anahtar, anahtar yenileme. |
| `api/index.js` · `server.js` | Vercel / yerel (port 4000) giriş noktaları. |
| `vercel.json` | `framework: null`, `outputDirectory: public`, `fra1`, `supabase/migrations/**` fonksiyona dahil, `maxDuration: 30`, her şey `/api`'ye. |

---

## 3. Veritabanı şeması (Supabase Postgres)

| Tablo | Sütunlar | Not |
| --- | --- | --- |
| `emlak_meta` | `key` PK, `value`, `updated_at` | Kurulum durumu: `schema_version`, `storage_version`, `vercel_owner_id`. |
| `sites` | `id` uuid, `slug` (benzersiz, `^[a-z0-9][a-z0-9-]{1,39}$`), `name`, `key_hash` (benzersiz, **null olabilir**), `vercel_project_id` (benzersiz), `active`, `created_at` | Bir müşteri sitesi = bir satır. |
| `site_docs` | `(site_id, name)` PK, `data` jsonb (< 4 MB), `updated_at` | Site belgeleri: settings, content, listings… |
| `site_messages` | `id` uuid, `site_id`, `type`, `name`, `phone`, `email`, `message`, `listing_id`, `listing_title`, `extra`, `note`, `read`, `created_at` | İndeks: `(site_id, created_at desc)`. |

- **RLS dört tabloda da açık ve hiç politika yok**; `anon`/`authenticated` rollerinden tüm yetkiler geri alınmış. Yani Supabase'in tarayıcı anahtarlarıyla hiçbir satır okunamaz; yalnızca bu API'nin gizli anahtarı (RLS'i aşan service role) erişir. **Politika eklemeyin, yetki vermeyin.**
- Storage kovası `media` (env `STORAGE_BUCKET` ile değişir): herkese açık okuma, 15 MB sınır, yalnız görsel MIME türleri (SVG yok). Yol: `<site_id>/<yyyy-mm>/<ad>-<zaman><rastgele>.<uzantı>`; boyut sürümlerinde `…<rastgele>~1920.webp`, `~1024`, `~512` (Emlak-Ajans paneli üretir, site srcset kurar).
- **Cloudflare R2** (indirme trafiği ücretsiz). Hesap kimliği, kova (`emlak`), herkese açık adres ve erişim anahtarı **koda gömülü** (`src/media.js` → `R2_DEFAULTS`). Anahtarın gömülmesi proje sahibinin açık kararıdır (sıfır ayar); repo herkese açıksa anahtar da açıktır. Her değer env ile ezilir (anahtar yenilenince Vercel'e `R2_ACCESS_KEY_ID`/`R2_SECRET_ACCESS_KEY`). Yeni yüklemeler R2'ye gider, aynı yol yapısıyla (`<site_id>/…`). Bu dosyadaki "anahtarlar commit edilmez" kuralının tek istisnasıdır; başka sır eklemeyin. Herkese açık erişim (r2.dev) Cloudflare panelinden açılır. CORS kuralını API yazmayı dener (`emlak_meta.r2_setup`, `ensureR2`); anahtar yalnızca nesne yetkiliyse `AccessDenied` arıza sayılmaz (kural panelden eklenir, health: `hazır (CORS panelden)`). Diğer R2 kurulum hataları API'yi kilitlemez, `/v1/health` → `media.r2`'de görünür, dakikada bir yeniden denenir.
- R2 imzalı adresinde `content-type` (uzantıdan) ve `cache-control: public, max-age=31536000, immutable` imzaya dahildir: tarayıcı başka türde dosya koyamaz, yol değiştirilemez. Boyut (15 MB) imzalamada beyan üzerinden denetlenir.
- `caps`: R2 öğeleri yalnızca isteği `caps: ['put']` bildiren (yeni) panellere verilir; eski Emlak-Ajans sürümleri Supabase FormData yüklemesiyle çalışmaya devam eder.

---

## 4. Otomatik kurulum (`src/setup.js`)

- **Ne zaman:** (1) Deploy'da `npm run vercel-build` → `scripts/setup.mjs --build`. (2) Her sunucu örneğinin ilk `/v1` isteğinde `ensureReady()` (bellekte bir kez; başarısızsa sonraki istekte yeniden dener).
- **Nasıl:**
  1. `status()`: `emlak_meta`'yı Supabase HTTP API'siyle okur (Postgres bağlantısı açmadan). Tablo yoksa sürüm 0.
  2. Şema eksikse Postgres'e bağlanır (`SUPABASE_DB_URL` → `POSTGRES_URL_NON_POOLING` → `POSTGRES_URL`; Vercel'in Supabase entegrasyonu sonuncuları kendisi ekler), **tek transaction** + `pg_advisory_xact_lock(724501)` altında eksik migration'ları sırayla uygular, her birinden sonra `schema_version` yazar, en sonda `notify pgrst, 'reload schema'`.
  3. Kova eksikse Storage API ile `createBucket`/`updateBucket`, sonra `storage_version`.
  4. Şema elle kurulmuş ama Postgres adresi yoksa yalnızca kova HTTP üzerinden tamamlanır.
- Build sırasında Supabase değişkenleri yoksa build **bozulmaz** (uyarı verir); kurulum ilk istekte tamamlanır. Kurulum hatası da build'i bozmaz; `/v1/health` hatayı gösterir.
- `pgConfig()`: uzak adreslerde SSL açık (`rejectUnauthorized: false`; `sslmode` parametresi silinir), yerelde kapalı. Vercel IPv6 desteklemez → **pooler** adresi kullanılır.

### Yeni migration eklemek
1. `supabase/migrations/003_kisa_ad.sql` oluşturun (sayı bir öncekinden büyük).
2. **İdempotent** yazın: `create table if not exists`, `add column if not exists`, kısıt için `do $$ … if not exists (select 1 from pg_constraint …) … $$`, rol yoksa (`pg_roles`) geç.
3. Dosyanın sonunda `insert into public.emlak_meta … ('schema_version','3') on conflict do update …` satırını ekleyin (elle çalıştırılırsa da sürüm yazılsın).
4. Eski migration dosyalarını **değiştirmeyin**; canlıda uygulanmış kabul edilir.
5. Yeni tablo eklerseniz: RLS açın ve `anon, authenticated` yetkilerini geri alın.
6. Gerçek Postgres'te test edin (bkz. §8), sonra push. Deploy kaydında `→ 003_… uygulanıyor` ve `✔ Kuruldu` görünmeli; `/v1/health` → `schema: 3`.
- Storage ayarı değişirse `STORAGE_VERSION`'ı artırın.

---

## 5. Kimlik doğrulama (`src/auth.js`)

### Vercel OIDC (varsayılan yol)
- Site, Vercel'in her isteğe verdiği `x-vercel-oidc-token` JWT'sini `Authorization: Bearer` ile gönderir.
- Doğrulama: `iss` ya `https://oidc.vercel.com` ya da `https://oidc.vercel.com/<takım>` olmalı (önek `VERCEL_OIDC_ISSUER_PREFIX` ile yalnızca testte değiştirilir); imza o yayıncının `/.well-known/jwks` anahtarlarıyla (jose `createRemoteJWKSet`, yayıncı başına önbellek); `exp` kontrolü (30 sn tolerans); `project_id` ve `owner_id` zorunlu.
- **Hesap kısıtı:** `owner_id` izinli hesapla eşleşmeli. İzinli hesap = `VERCEL_OWNER_ID` env, yoksa `emlak_meta.vercel_owner_id`. Bu değer deploy sırasında bu API'nin **kendi** `VERCEL_OIDC_TOKEN`'ından okunup yazılır (`pinOwnerFromEnv`, yalnızca boşsa). Hiçbiri yoksa ilk bağlanan hesap sabitlenir. Canlıda kayıtlıdır.
- **Site açma:** `vercel_project_id` ile site aranır; yoksa `project` adından slug üretilip eklenir (çakışırsa `-<id sonu>` eklenir; eşzamanlı eklemede 23505 sonrası yeniden okunur).
- Önbellek: jeton → site, 60 sn ya da jeton süresi (hangisi önceyse); en fazla 1000 kayıt.

### Site anahtarı (`ek_…`): Vercel dışı kurulumlar
- Biçim `^ek_[A-Za-z0-9_-]{32,64}$`; veritabanında yalnızca SHA-256 özeti (`key_hash`). Anahtar yalnızca üretimde bir kez gösterilir. Önbellek 60 sn; yenilemede `invalidate`.

### MASTER_KEY (isteğe bağlı)
- `/v1/admin/*` için; ≥ 24 karakter, `timingSafeEqual`. Tanımlı değilse bu uçlar 503 döner; müşteri akışı etkilenmez.

Pasif site (`active=false`) → 403. Kimlik yok/geçersiz → 401. Hesap uyuşmazlığı → 403.

---

## 6. Uç noktalar (`src/app.js`)

Tüm yanıtlar `Cache-Control: no-store`. Gövde sınırı 4 MB (Vercel 4,5 MB).

| Yöntem | Yol | Kimlik | Açıklama |
| --- | --- | --- | --- |
| GET | `/` | – | Servis bilgisi. |
| GET | `/v1/health` | – | `ensureReady` + `{ ok, schema, storage, target, media: { store, r2 } }`; hata → 503 + mesaj. |
| GET | `/v1/docs?names=a,b` | site | Belgeler (`DOC_RE = ^[a-z][a-z0-9_]{1,30}$`, en fazla 30 ad) + `meta.publicBase`. |
| PUT | `/v1/docs/:name` · `/v1/docs` | site | Tek / toplu belge (belge başına ≤ 3,5 MB). |
| GET | `/v1/messages?limit=` | site | En yeni önce, 1–5000 (varsayılan 500). |
| POST | `/v1/messages` | site | Mesaj ekle (alanlar kırpılır/sınırlanır). |
| POST | `/v1/messages/read-all` | site | Tümü okundu. |
| PATCH · DELETE | `/v1/messages/:id` | site | `read`/`note` · sil (uuid doğrulanır, site_id ile sınırlı). |
| PUT | `/v1/messages` | site | Yedekten geri yükleme: sitenin tüm mesajlarını değiştirir (500'lük partiler). |
| POST | `/v1/media/sign` | site | ≤ 40 dosya; uzantı + `image/*` + ≤ 15 MB kontrolü. `caps` içinde `put` varsa ve R2 açıksa R2 presign (`{ uploadUrl, method: 'PUT', headers }`), yoksa Supabase `createSignedUploadUrl`. Adı `<ad>~(1920\|1024\|512).<uzantı>` olan dosyalar aynı istekte aynı `<ad>` için **tek kök** alır (`<kök>~<boyut>.<uzantı>`); site bu sözleşmeye dayanır, bozmayın. |
| GET | `/v1/media` | site | Sitenin klasörünü her iki depoda listeler (`url, size, mtime`). |
| DELETE | `/v1/media?url=` | site | Yalnızca bir deponun `<kök>/<site_id>/` ile başlayan adresi silinir (`..` reddedilir). |
| GET · POST | `/v1/admin/sites` | master | Listele / anahtarlı site oluştur (slug çakışması 409). |
| PATCH | `/v1/admin/sites/:slug` | master | `active`, `name`. |
| POST | `/v1/admin/sites/:slug/rotate-key` | master | Yeni anahtar (eski önbellekten düşer). |

Sıra önemlidir: `/v1/admin` yönlendiricisi site yönlendiricisinden **önce** bağlanır (admin yolları site kimliğine düşmesin). `ensureReady` ara katmanı bunların hepsinden öncedir.

Hata işleyici: 5xx'te ayrıntıyı loglar, istemciye yalnızca bilinçli (`err.status` atanmış) mesajları gösterir, diğerlerinde "Sunucu hatası.". Supabase hatalarını `check({data,error}, 'Türkçe mesaj')` ile sarın; ham Postgres hatasını istemciye sızdırmayın.

---

## 7. Ortam değişkenleri

| Değişken | Durum | Açıklama |
| --- | --- | --- |
| `SUPABASE_URL` (ya da `NEXT_PUBLIC_SUPABASE_URL`) | zorunlu | Vercel Supabase entegrasyonu ekler. |
| `SUPABASE_SECRET_KEY` ya da `SUPABASE_SERVICE_ROLE_KEY` | zorunlu | Gizli anahtar. |
| `POSTGRES_URL_NON_POOLING` / `POSTGRES_URL` / `SUPABASE_DB_URL` | kurulum için | Entegrasyon ilk ikisini ekler; Vercel dışında üçüncüsü (Session pooler). |
| `MASTER_KEY` | isteğe bağlı | Yönetim uçları. |
| `VERCEL_OWNER_ID` | isteğe bağlı | İzinli Vercel hesabını elle sabitler. |
| `VERCEL_OIDC_ISSUER_PREFIX` | yalnız test | Sahte OIDC sağlayıcısı için. |
| `STORAGE_BUCKET` | isteğe bağlı | Varsayılan `media`. |
| `R2_ACCESS_KEY_ID` · `R2_SECRET_ACCESS_KEY` | hayır | Gömülü R2 anahtarını ezer (anahtar yenilenince). |
| `R2_ACCOUNT_ID` · `R2_BUCKET` · `R2_PUBLIC_URL` · `R2_ENDPOINT` | hayır | Gömülü R2 değerlerini değiştirmek için (`R2_ENDPOINT`: testte sahte R2). |
| `PORT` | yerel | Varsayılan 4000. |

Vercel'in verdiği: `VERCEL_OIDC_TOKEN` (build sırasında; hesap sabitleme için).

---

## 8. Yerelde çalıştırma ve test

```bash
npm install
npm start                 # http://localhost:4000  (.env: SUPABASE_URL, SUPABASE_SECRET_KEY, …)
npm run setup             # kurulumu elle çalıştır (Postgres adresi gerekir)
npm run create-site -- --list   # .env: API_URL, MASTER_KEY
```

Otomatik test paketi yok; gerçek Supabase'e dokunmadan şu yöntemler kullanıldı ve önerilir:

- **Şema/kurulum:** `@electric-sql/pglite` + `@electric-sql/pglite-socket` ile gerçek bir Postgres'i geçici klasörde (repoya eklemeden) ayağa kaldırın; `anon`/`authenticated` rollerini ve Supabase'in varsayılan yetkilerini taklit edin; `POSTGRES_URL`'i ona yönlendirip `ensureSetup()` çalıştırın. Kontrol edin: tablolar, RLS açık, anon erişemiyor, sürümler, ikinci çalıştırmada hiçbir şey olmuyor, SQL'in elle tekrar çalıştırılması veriyi bozmuyor.
- **Uçlar ve yalıtım:** `require.cache` ile `@supabase/supabase-js` yerine bellek içi sahte istemci enjekte edin (`from(t)` zincirleri: `select/eq/in/order/limit/insert/upsert/update/delete/single/maybeSingle`; 23505 çakışmaları; Storage `createSignedUploadUrl/list/remove`). Sahte OIDC için jose ile RS256 anahtar üretip JWKS'i yerel bir HTTP sunucusunda yayınlayın ve `VERCEL_OIDC_ISSUER_PREFIX`'i ona verin. İki Emlak-Ajans örneğini `VERCEL=1` ve `x-vercel-oidc-token` başlığıyla çalıştırıp: site kendiliğinden açılıyor mu, veriler karışıyor mu, yabancı hesap / sahte imza / yanlış yayıncı / süresi dolmuş jeton reddediliyor mu, eşzamanlı sahte istekler gerçekleri bozuyor mu, test edin.
- **R2:** sahte bir S3 sunucusu kurup imzaları `src/s3.js` ile yeniden hesaplayarak doğrulayın (presign: `X-Amz-SignedHeaders`'taki başlıklar isteğin gerçek başlıklarından), `R2_ENDPOINT`'i ona verin. Gerçek Chrome'da (görünmez + CDP) panelden yükleme yapın; tür/yol oynanmış PUT 403, başka sitenin adresini silme 400 olmalı.
- **Canlı kontrol (push sonrası):** `curl https://emlak-veritabani.vercel.app/v1/health` → beklenen `schema`; build kaydında kurulum satırları; sahte jetonla `/v1/docs` → 401.

---

## 9. Deploy

- GitHub `main`'e push → Vercel otomatik deploy (proje `emlak-veritabani`, takım `semos-projects`). Build `npm run vercel-build` ile kurulumu çalıştırır; fonksiyon bölgesi `fra1` (Supabase Frankfurt ile aynı bölge, değiştirmeyin).
- Müşteri siteleri **aynı Vercel hesabında** olmalı (hesap kısıtı, §5).
- Bu API bozulursa **tüm müşteri siteleri** etkilenir: push etmeden önce §8'i çalıştırın; şema değişikliklerinde geriye uyumlu kalın (sütun silmek/yeniden adlandırmak yerine ekleyin; eski Emlak-Ajans sürümleri hâlâ çalışıyor olabilir).

---

## 10. Çalışma kuralları (Claude için)

1. Kullanıcıyla **Türkçe**, sade ve kısa konuşun; sorunları çözülmüş teslim edin, seçenek listesi sunmayın.
2. Yalıtım (§1) ve kimlik (§5) kodunda yapılan her değişiklik uçtan uca yalıtım testiyle doğrulanır.
3. `.env`, anahtarlar, bağlantı adresleri asla commit edilmez; loglara gizli değer yazılmaz.
4. Kullanıcıya dönük `README.md` ile bu dosya birlikte güncel tutulur.
5. Commit mesajı Türkçe, özet + madde işaretli ayrıntı, sonunda `Co-Authored-By` satırı.
6. Bitirince kullanıcıya: ne değişti, nasıl doğrulandı, canlıda neyin denenmediği.
