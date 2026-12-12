# Emlak-Veritabani

**[Emlak Ajans](https://github.com/semodevgit/Emlak-Ajans)** siteleri ile Supabase arasındaki aracı veri API'si. Sayfa değil, yalnızca API. Tüm müşteri siteleri tek bir Supabase projesini paylaşır, ama her site yalnızca kendi verisini görür.

## Nasıl yalıtılıyor?

| Katman | Önlem |
| --- | --- |
| Kimlik | Her sitenin kendi anahtarı (`ek_…`) vardır. Veritabanında yalnızca SHA-256 özeti durur. |
| Sorgu | Tüm sorgular, **anahtardan çözülen** `site_id` ile sınırlanır. Site kimliği istekten okunmaz. |
| Veritabanı | RLS açık ve hiç politika yok: tarayıcı anahtarlarıyla (anon) hiçbir satır okunamaz. Yalnızca bu API'nin gizli anahtarı erişir. |
| Görseller | Her site `media/<site_id>/` klasörüne yükleyebilir. Silme işlemi yalnızca sitenin kendi klasöründe çalışır. |

## Görseller neden hızlı?

Görsel bu API'nin içinden **geçmez**:

1. Site paneli `POST /v1/media/sign` ile imzalı yükleme adresi ister.
2. Tarayıcı dosyayı doğrudan Supabase Storage'a yükler. Panel büyük fotoğrafları yüklemeden önce 2200 px'e küçültür ve aynı anda 4 dosya gönderir.
3. Ziyaretçiler görseli doğrudan Storage CDN'inden alır (`cache-control: 1 yıl`, benzersiz dosya adları).

Bu yüzden aynı anda 15 site çalışsa da görseller hiçbir sunucu fonksiyonunu beklemez. Vercel'in 4,5 MB istek sınırı da görselleri etkilemez.

## Kurulum: kendiliğinden, tek seferlik

Şema, güvenlik ayarları ve görsel kovası **kendiliğinden kurulur**. SQL çalıştırmanız gerekmez.

1. **Vercel'de projeyi açın:** *Add New → Project → Emlak-Veritabani*.
2. **Supabase'i bağlayın:** projede *Storage → Create Database → Supabase* (bölge: **Frankfurt**). Vercel `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` ve `POSTGRES_URL…` değişkenlerini kendisi ekler.
3. **Tek bir değişken ekleyin:** `MASTER_KEY` (site ekleme anahtarınız). Üretmek için:
   `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
4. **Deploy edin.** Deploy sırasında kurulum çalışır, build kaydında şunu görürsünüz:
   ```
   → 001_baslangic.sql uygulanıyor
   → "media" görsel kovası kuruluyor
   ✔ Kuruldu: 001_baslangic.sql, storage
   ```
   Sonraki deploy'larda `✔ Zaten kurulu, bir şey yapılmadı.` yazar.
5. Kontrol: `https://<proje>.vercel.app/v1/health` adresi `{"ok":true,"schema":1,"storage":1,…}` dönmeli.

### Nasıl tek seferlik oluyor?

- Kurulan sürümler veritabanındaki `emlak_meta` tablosuna yazılır. Aynı sürüm bir daha çalışmaz.
- Deploy sırasında değişkenler henüz yoksa deploy bozulmaz. API ilk istekte sürüme bakar ve eksiği tamamlar; bu kontrol her sunucu örneğinde yalnızca bir kez yapılır.
- Aynı anda birden fazla örnek açılsa bile Postgres kilidi (advisory lock) sayesinde kurulumu yalnızca biri yapar. Her şey tek bir işlem içinde uygulanır: yarıda kalırsa hiçbir değişiklik kalmaz.
- İleride şema değişirse `supabase/migrations/002_….sql` eklemeniz yeterli. Bir sonraki deploy'da yalnızca o dosya uygulanır.

### Supabase'i Vercel dışında açtıysanız

`SUPABASE_URL`, `SUPABASE_SECRET_KEY` ve `MASTER_KEY` değişkenlerine ek olarak `SUPABASE_DB_URL` girin. Değeri Supabase'de *Connect → Session pooler* bağlantı adresidir. Vercel IPv6 desteklemediği için "Direct connection" adresini değil, **pooler** adresini kullanın. Yerelde aynı değerleri `.env` dosyasına yazıp `npm run setup` da çalıştırabilirsiniz.

Postgres adresi vermek istemezseniz `supabase/migrations/001_baslangic.sql` dosyasını SQL Editor'da bir kez çalıştırın. Görsel kovası yine API tarafından kendiliğinden kurulur.

## Yeni müşteri sitesi

Bu klasörde bir `.env` dosyası oluşturun:

```bash
API_URL=https://<emlak-veritabani>.vercel.app
MASTER_KEY=<Vercel'e girdiğiniz değer>
```

```bash
npm install
npm run create-site -- yildiz-emlak "Yıldız Emlak"   # anahtarı verir (yalnızca bir kez)
npm run create-site -- --list                        # tüm siteler
npm run create-site -- --rotate yildiz-emlak         # anahtar sızdıysa yenile
```

Çıkan `DATA_API_URL` ve `DATA_API_KEY` değerleri, müşterinin Emlak-Ajans Vercel projesine girilir. Devamı Emlak-Ajans README'sinde.

Bir siteyi geçici kapatmak için:

```bash
curl -X PATCH -H "authorization: Bearer $MASTER_KEY" -H "content-type: application/json" -d '{"active":false}' $API_URL/v1/admin/sites/yildiz-emlak
```

## API

Site uçları `Authorization: Bearer <site anahtarı>`, yönetim uçları `Authorization: Bearer <MASTER_KEY>` ister.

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
| `src/auth.js` | Site anahtarı ve MASTER_KEY doğrulaması |
| `src/supabase.js` | Supabase istemcisi |
| `supabase/migrations/` | Sürümlü şema dosyaları (otomatik uygulanır) |
| `src/setup.js` · `scripts/setup.mjs` | Tek seferlik otomatik kurulum |
| `scripts/create-site.mjs` | Müşteri ekleme aracı |
| `api/index.js` · `server.js` | Vercel / yerel giriş noktaları |
