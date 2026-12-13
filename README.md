# Emlak-Veritabani

**[Emlak Ajans](https://github.com/semodevgit/Emlak-Ajans)** siteleri ile Supabase arasındaki aracı veri API'si. Sayfa değil, yalnızca API. Tüm müşteri siteleri tek bir Supabase projesini paylaşır, ama her site yalnızca kendi verisini görür.

## Nasıl yalıtılıyor?

| Katman | Önlem |
| --- | --- |
| Kimlik | Site, Vercel'in her projeye verdiği **imzalı kimlikle** (OIDC) gelir. İmza Vercel'in açık anahtarlarıyla doğrulanır. Yalnızca bu API ile **aynı Vercel hesabındaki** projeler kabul edilir. Hesap, ilk deploy'da kendiliğinden kaydedilir. |
| Site açma | Kimliği doğrulanan bir proje ilk kez gelince ona ait site kendiliğinden açılır (`vercel_project_id`). |
| Sorgu | Tüm sorgular, **kimlikten çözülen** `site_id` ile sınırlanır. Site kimliği istekten okunmaz. |
| Veritabanı | RLS açık ve hiç politika yok: tarayıcı anahtarlarıyla (anon) hiçbir satır okunamaz. Yalnızca bu API'nin gizli anahtarı erişir. |
| Görseller | Her site `media/<site_id>/` klasörüne yükleyebilir. Silme işlemi yalnızca sitenin kendi klasöründe çalışır. |

## Görseller neden hızlı?

Görsel bu API'nin içinden **geçmez**:

1. Site paneli `POST /v1/media/sign` ile imzalı yükleme adresi ister.
2. Tarayıcı dosyayı doğrudan depoya yükler: **Cloudflare R2** (kuruluysa), yoksa Supabase Storage. Panel fotoğrafı yüklemeden önce sıkıştırıp 3 boyut (1920 / 1024 / 512 WebP) üretir, aynı anda 4 dosya gönderir.
3. Ziyaretçiler görseli doğrudan deponun CDN'inden alır (`cache-control: 1 yıl`, benzersiz dosya adları).

Bu yüzden aynı anda 15 site çalışsa da görseller hiçbir sunucu fonksiyonunu beklemez. Vercel'in 4,5 MB istek sınırı da görselleri etkilemez.

## Görselleri Cloudflare R2'ye almak (önerilir: indirme trafiği ücretsiz)

Supabase'in ücretsiz planında görsel indirme trafiği ayda 5 GB ile sınırlı; asıl maliyet buradan çıkar. R2'de indirme trafiği ücretsizdir, 10 GB depolama da ücretsizdir. Bir kez yapılır, müşteri sitelerinde hiçbir şey değişmez.

Kova (`emlak`), hesap kimliği ve herkese açık adres (`https://pub-2f80…r2.dev`) **koda gömülüdür** (`src/media.js` → `R2_DEFAULTS`; gizli değildir). Gizli anahtarlar koda yazılmaz.

1. Cloudflare → R2 → `emlak` kovası → *Settings*: **Public Development URL** açık, **CORS Policy**'de şu kural olmalı:
   ```json
   [{ "AllowedOrigins": ["*"], "AllowedMethods": ["GET", "HEAD", "PUT"], "AllowedHeaders": ["content-type", "cache-control"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 86400 }]
   ```
   (Anahtarın kova ayarı yetkisi varsa API bu kuralı kendisi de yazar.)
2. R2 → *API Tokens → Manage* → *Create Account API token* → izin **Object Read & Write**, yalnızca `emlak` kovası. *Access Key ID* ve *Secret Access Key*'i kopyalayın.
3. Vercel → **emlak-veritabani** → *Settings → Environment Variables*: yalnızca iki değer: `R2_ACCESS_KEY_ID` ve `R2_SECRET_ACCESS_KEY` → *Redeploy*. (Müşteri sitelerinin projelerine hiçbir şey girilmez.)
4. Kontrol: `/v1/health` → `"media":{"store":"r2","r2":"hazır"}` (kural panelden eklendiyse `"hazır (CORS panelden)"`).
5. Her sitenin panelinde **Medya → "N görseli yeni depoya taşı"** ile eski görselleri tek tıkla R2'ye taşıyın (görseller yeniden sıkıştırılmaz, sitedeki adresler kendiliğinden güncellenir). Taşınmayanlar Supabase'den sunulmaya devam eder; hiçbir şey bozulmaz.

## Kurulum: kendiliğinden, tek seferlik

Şema, güvenlik ayarları ve görsel kovası **kendiliğinden kurulur**. SQL çalıştırmanız gerekmez.

1. **Vercel'de projeyi açın:** *Add New → Project → Emlak-Veritabani*.
2. **Supabase'i bağlayın:** projede *Storage → Create Database → Supabase* (bölge: **Frankfurt**). Vercel `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` ve `POSTGRES_URL…` değişkenlerini kendisi ekler.
3. **Deploy edin.** Deploy sırasında kurulum çalışır, build kaydında şunu görürsünüz:
   ```
   → 001_baslangic.sql uygulanıyor
   → "media" görsel kovası kuruluyor
   ✔ Kuruldu: 001_baslangic.sql, 002_vercel_kimlik.sql, storage
   ✔ Vercel hesabı kaydedildi: yalnızca bu hesabın siteleri bağlanabilir.
   ```
   Sonraki deploy'larda `✔ Zaten kurulu, bir şey yapılmadı.` yazar.
4. Kontrol: `https://<proje>.vercel.app/v1/health` adresi `{"ok":true,"schema":2,"storage":1,…}` dönmeli.

### Nasıl tek seferlik oluyor?

- Kurulan sürümler veritabanındaki `emlak_meta` tablosuna yazılır. Aynı sürüm bir daha çalışmaz.
- Deploy sırasında değişkenler henüz yoksa deploy bozulmaz. API ilk istekte sürüme bakar ve eksiği tamamlar; bu kontrol her sunucu örneğinde yalnızca bir kez yapılır.
- Aynı anda birden fazla örnek açılsa bile Postgres kilidi (advisory lock) sayesinde kurulumu yalnızca biri yapar. Her şey tek bir işlem içinde uygulanır: yarıda kalırsa hiçbir değişiklik kalmaz.
- İleride şema değişirse `supabase/migrations/002_….sql` eklemeniz yeterli. Bir sonraki deploy'da yalnızca o dosya uygulanır.

### Supabase'i Vercel dışında açtıysanız

`SUPABASE_URL` ve `SUPABASE_SECRET_KEY` değişkenlerine ek olarak `SUPABASE_DB_URL` girin. Değeri Supabase'de *Connect → Session pooler* bağlantı adresidir. Vercel IPv6 desteklemediği için "Direct connection" adresini değil, **pooler** adresini kullanın. Yerelde aynı değerleri `.env` dosyasına yazıp `npm run setup` da çalıştırabilirsiniz.

Postgres adresi vermek istemezseniz `supabase/migrations/001_baslangic.sql` dosyasını SQL Editor'da bir kez çalıştırın. Görsel kovası yine API tarafından kendiliğinden kurulur.

## Yeni müşteri sitesi

Burada yapılacak bir şey yok. Müşterinin Emlak-Ajans projesi Vercel'de ilk açıldığında site burada kendiliğinden oluşur. Ayrıntılar Emlak-Ajans README'sinde.

### İsteğe bağlı: elle yönetim (MASTER_KEY)

Siteleri listelemek, bir siteyi kapatmak ya da Vercel dışı bir sunucu için anahtar üretmek isterseniz Vercel'e `MASTER_KEY` (en az 24 karakter) ekleyin. Bu klasörde `.env` dosyasına `API_URL` ve `MASTER_KEY` yazıp şunları çalıştırabilirsiniz:

```bash
npm run create-site -- --list                        # tüm siteler
npm run create-site -- yildiz-emlak "Yıldız Emlak"   # Vercel dışı sunucu için anahtar
npm run create-site -- --rotate yildiz-emlak         # anahtar sızdıysa yenile
curl -X PATCH -H "authorization: Bearer $MASTER_KEY" -H "content-type: application/json" -d '{"active":false}' $API_URL/v1/admin/sites/yildiz-emlak   # siteyi kapat
```

## API

Site uçları `Authorization: Bearer <Vercel OIDC kimliği ya da site anahtarı>`, yönetim uçları `Authorization: Bearer <MASTER_KEY>` ister.

| Yöntem | Yol | Açıklama |
| --- | --- | --- |
| GET | `/v1/docs?names=a,b` | Site belgeleri (ayarlar, içerik, ilanlar…) |
| PUT | `/v1/docs/:name` · `/v1/docs` | Tek / toplu belge kaydı |
| GET · POST | `/v1/messages` | Mesajları listele / ekle |
| PATCH · DELETE | `/v1/messages/:id` | Okundu, not / sil |
| POST | `/v1/messages/read-all` | Tümünü okundu yap |
| PUT | `/v1/messages` | Yedekten geri yükleme |
| POST | `/v1/media/sign` | İmzalı yükleme adresleri |
| GET · DELETE | `/v1/media` | Görselleri listele / sil |
| GET · POST | `/v1/admin/sites` | Siteleri listele / oluştur |
| PATCH | `/v1/admin/sites/:slug` | Aktif/pasif, ad |
| POST | `/v1/admin/sites/:slug/rotate-key` | Yeni anahtar |
| GET | `/v1/health` | Sağlık + kurulum durumu (eksikse tamamlar) |

## Klasör yapısı

| Yol | İçerik |
| --- | --- |
| `src/app.js` | Uç noktalar |
| `src/auth.js` | Vercel kimliği, site anahtarı ve MASTER_KEY doğrulaması |
| `src/supabase.js` | Supabase istemcisi |
| `src/media.js` · `src/s3.js` | Görsel depoları (R2 + Supabase Storage), bağımlılıksız S3 imzalama |
| `supabase/migrations/` | Sürümlü şema dosyaları (otomatik uygulanır) |
| `src/setup.js` · `scripts/setup.mjs` | Tek seferlik otomatik kurulum |
| `scripts/create-site.mjs` | Müşteri ekleme aracı |
| `api/index.js` · `server.js` | Vercel / yerel giriş noktaları |
