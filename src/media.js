/* ============================================================
   Görsel depoları
   - Cloudflare R2 (R2_* değişkenleri tanımlıysa): YENİ yüklemeler buraya gider.
     İndirme trafiği (egress) ücretsizdir; site ziyaretçileri görseli doğrudan
     R2'nin herkese açık adresinden (R2_PUBLIC_URL) alır.
   - Supabase Storage: R2 yoksa varsayılan; R2 açıldıktan sonra da eski görseller
     orada durduğu sürece listelenir ve silinebilir (panel "yeni depoya taşı" ile taşır).
   Görsel bu API'nin içinden GEÇMEZ: API yalnızca imzalı yükleme adresi üretir.
   Her yol <site_id>/ önekiyle sınırlıdır; site kimliği yalnızca req.site'tan gelir.
   ============================================================ */
'use strict';
const crypto = require('crypto');
const { sb, BUCKET, publicBase: supabaseBase, check } = require('./supabase');
const { createS3, xmlText, xmlEsc } = require('./s3');

const env = process.env;
/* R2 bilgileri koda gömülü (sıfır ayar): hesap, kova, herkese açık adres ve erişim anahtarı.
   Anahtarların koda gömülmesi proje sahibinin kararıdır (repo herkese açıksa anahtar da açıktır).
   Her değer ortam değişkeniyle ezilebilir: anahtar yenilendiğinde kodu değiştirmeden
   R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY Vercel'e girilir. Kod yalnızca R2_BUCKET kovasını kullanır. */
const R2_DEFAULTS = {
  accountId: '3424994209e367b9d76cacdf85fce5a3',
  bucket: 'emlak',
  publicUrl: 'https://pub-2f80b996374a477393ac1509fc150d98.r2.dev',
  keyId: 'a29159da02726106fb1641fb627c3090',
  secret: '22333daace44911da35275595e9efc88927698ca24b3399881e0f98773df6305'
};
const R2 = {
  endpoint: (env.R2_ENDPOINT || `https://${env.R2_ACCOUNT_ID || R2_DEFAULTS.accountId}.r2.cloudflarestorage.com`).replace(/\/+$/, ''),
  keyId: env.R2_ACCESS_KEY_ID || R2_DEFAULTS.keyId,
  secret: env.R2_SECRET_ACCESS_KEY || R2_DEFAULTS.secret,
  bucket: env.R2_BUCKET || R2_DEFAULTS.bucket,
  publicUrl: (env.R2_PUBLIC_URL || R2_DEFAULTS.publicUrl).replace(/\/+$/, '')
};
const r2On = !!(R2.endpoint && R2.keyId && R2.secret && R2.bucket && /^https?:\/\//.test(R2.publicUrl));
let s3 = null;
const r2 = () => (s3 ??= createS3({ endpoint: R2.endpoint, accessKeyId: R2.keyId, secretAccessKey: R2.secret }));

const IMG = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon' };
const MAX_IMG = 15 * 1024 * 1024;
const CACHE = 'public, max-age=31536000, immutable';
const slug = s => String(s || '').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'gorsel';
const prefixOf = site => `${site.id}/`;
const encKey = p => p.split('/').map(encodeURIComponent).join('/');

/* Depolar: ilki yeni yüklemelerin gittiği (birincil) depo */
const STORES = [
  ...(r2On ? [{ kind: 'r2', base: R2.publicUrl }] : []),
  { kind: 'supabase', get base() { return supabaseBase(); } }
];
const primary = () => STORES[0];
const publicBase = () => primary().base;
const urlOf = (store, p) => `${store.base}/${encKey(p)}`;

/* ---------- İmzalı yükleme ---------- */
/* caps: istemcinin desteklediği yükleme biçimleri. Eski site sürümleri yalnızca Supabase'in
   FormData yüklemesini bilir; R2'ye yalnızca "put" bildiren (yeni) paneller yönlendirilir. */
async function sign(site, files, caps = []) {
  const d = new Date(), month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const store = r2On && caps.includes('put') ? STORES[0] : STORES.find(s => s.kind === 'supabase');
  const items = [], stems = {};
  const newStem = b => `${slug(b)}-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  for (const f of files) {
    const name = String(f.name || ''), ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
    if (!ext || !IMG[ext] || !/^image\//.test(String(f.type || ''))) return { error: `${name}: yalnızca JPG, PNG, WEBP, GIF, AVIF veya ICO yüklenebilir.` };
    if (+f.size > MAX_IMG) return { error: `${name}: 15 MB sınırını aşıyor.` };
    // Boyut sürümleri ("<ad>~1920.webp", "~1024", "~512") aynı istekte aynı kökü paylaşır (site srcset kurar)
    const base = name.replace(/\.[^.]+$/, ''), v = base.match(/^(.+)~(1920|1024|512)$/);
    const file = v ? `${(stems[v[1]] ??= newStem(v[1]))}~${v[2]}` : newStem(base);
    const p = `${prefixOf(site)}${month}/${file}.${ext}`;
    if (store.kind === 'r2') {
      // Tür ve önbellek başlığı imzaya dahil: tarayıcı başka türde dosya koyamaz
      const headers = { 'content-type': IMG[ext], 'cache-control': CACHE };
      items.push({ uploadUrl: r2().presign('PUT', `/${R2.bucket}/${p}`, { expires: 3600, headers }), method: 'PUT', headers, url: urlOf(store, p), path: p });
    } else {
      const data = check(await sb().storage.from(BUCKET).createSignedUploadUrl(p), 'Yükleme adresi oluşturulamadı.');
      items.push({ uploadUrl: data.signedUrl, url: urlOf(store, p), path: p });
    }
  }
  return { items };
}

/* ---------- Listeleme ---------- */
async function listSupabase(prefix, out = [], depth = 0) {
  const bucket = sb().storage.from(BUCKET), store = STORES.find(s => s.kind === 'supabase');
  for (let offset = 0; ; offset += 1000) {
    const rows = check(await bucket.list(prefix.replace(/\/$/, ''), { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }), 'Görseller listelenemedi.');
    for (const r of rows) {
      const p = prefix + r.name;
      if (!r.id) { if (depth < 3) await listSupabase(p + '/', out, depth + 1); } // klasör
      else if (!r.name.startsWith('.')) out.push({ url: urlOf(store, p), size: r.metadata?.size || 0, mtime: Date.parse(r.created_at || r.updated_at) || 0 });
    }
    if (rows.length < 1000) break;
  }
  return out;
}
async function listR2(prefix) {
  const out = [];
  let token = '';
  for (let i = 0; i < 50; i++) {
    const xml = await r2().request('GET', `/${R2.bucket}`, { query: { 'list-type': 2, prefix, 'max-keys': 1000, ...(token ? { 'continuation-token': token } : {}) } });
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = xmlText((m[1].match(/<Key>([^<]*)<\/Key>/) || [])[1] || '');
      if (!key.startsWith(prefix) || key.split('/').pop().startsWith('.')) continue;
      out.push({ url: urlOf(STORES[0], key), size: +((m[1].match(/<Size>(\d+)<\/Size>/) || [])[1] || 0), mtime: Date.parse((m[1].match(/<LastModified>([^<]+)<\/LastModified>/) || [])[1]) || 0 });
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xmlText((xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/) || [])[1] || '') : '';
    if (!token) break;
  }
  return out;
}
async function list(site) {
  const prefix = prefixOf(site);
  const parts = await Promise.all([r2On ? listR2(prefix) : [], listSupabase(prefix)]);
  return parts.flat();
}

/* ---------- Silme: yalnızca bu sitenin klasöründeki dosya ---------- */
async function remove(site, url) {
  for (const store of STORES) {
    const base = store.base + '/';
    if (!url.startsWith(base)) continue;
    let p = '';
    try { p = decodeURIComponent(url.slice(base.length).split('?')[0]); } catch {}
    if (!p || !p.startsWith(prefixOf(site)) || p.includes('..') || p.includes('\\')) break;
    if (store.kind === 'r2') await r2().request('DELETE', `/${R2.bucket}/${p}`);
    else check(await sb().storage.from(BUCKET).remove([p]), 'Görsel silinemedi.');
    return true;
  }
  return false;
}

/* ---------- R2 kurulumu: CORS (tarayıcıdan doğrudan yükleme + ziyaretçi önbelleği için) ---------- */
const R2_SETUP_VERSION = 1;
const CORS_XML = `<?xml version="1.0" encoding="UTF-8"?><CORSConfiguration><CORSRule>${['*'].map(o => `<AllowedOrigin>${xmlEsc(o)}</AllowedOrigin>`).join('')}${['GET', 'HEAD', 'PUT'].map(m => `<AllowedMethod>${m}</AllowedMethod>`).join('')}${['content-type', 'cache-control'].map(h => `<AllowedHeader>${h}</AllowedHeader>`).join('')}<ExposeHeader>ETag</ExposeHeader><MaxAgeSeconds>86400</MaxAgeSeconds></CORSRule></CORSConfiguration>`;
const r2SetupId = () => `${R2_SETUP_VERSION}|${R2.bucket}`;
async function setupR2() {
  await r2().request('PUT', `/${R2.bucket}`, {
    query: { cors: '' },
    headers: { 'content-type': 'application/xml', 'content-md5': crypto.createHash('md5').update(CORS_XML).digest('base64') },
    body: CORS_XML
  });
}

module.exports = { r2On, sign, list, remove, publicBase, primary, setupR2, r2SetupId, STORES, R2 };
