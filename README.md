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

## Kurulum (bir kez)

1. **Supabase:** yeni proje açın (bölge: *Frankfurt / eu-central-1*). *SQL Editor*'da [`supabase/schema.sql`](supabase/schema.sql) dosyasını çalıştırın.
2. **Vercel:** *Add New → Project → Emlak-Veritabani*. Ortam değişkenlerini girin:

   | Değişken | Nereden |
   | --- | --- |
   | `SUPABASE_URL` | Supabase → Project Settings → API → Project URL |
   | `SUPABASE_SECRET_KEY` | Supabase → API Keys → **Secret key** (veya eski `service_role`) |
   | `MASTER_KEY` | Kendiniz üretin: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` |

3. Deploy edin. `https://<proje>.vercel.app/v1/health` adresi `{"ok":true}` dönmeli.

Fonksiyonlar `fra1` (Frankfurt) bölgesinde çalışır. Supabase'i de Frankfurt'ta açarsanız site → API → veritabanı arası gecikme en düşük olur.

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
| GET | `/v1/health` | Sağlık kontrolü |

## Klasör yapısı

| Yol | İçerik |
| --- | --- |
| `src/app.js` | Uç noktalar |
| `src/auth.js` | Site anahtarı ve MASTER_KEY doğrulaması |
| `src/supabase.js` | Supabase istemcisi |
| `supabase/schema.sql` | Tablolar, RLS, görsel kovası |
| `scripts/create-site.mjs` | Müşteri ekleme aracı |
| `api/index.js` · `server.js` | Vercel / yerel giriş noktaları |
