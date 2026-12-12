/* ============================================================
   Kimlik doğrulama
   - Vercel kimliği: Authorization: Bearer <Vercel OIDC JWT> → req.site
       Vercel her projeye imzalı bir kimlik verir. İmza Vercel'in açık
       anahtarlarıyla doğrulanır; yalnızca SİZİN Vercel hesabınızdaki
       projeler kabul edilir. İlk kez gelen projeye otomatik site açılır.
   - Site anahtarı:  Authorization: Bearer ek_...   (Vercel dışı kurulumlar)
   - Yönetici:       Authorization: Bearer <MASTER_KEY> (isteğe bağlı araçlar)
   Site kimliği HER ZAMAN doğrulanmış kimlikten çözülür; istek gövdesinden/
   adresinden alınmaz. Bir site başka bir sitenin verisine dokunamaz.
   ============================================================ */
'use strict';
const crypto = require('crypto');
const { sb, check } = require('./supabase');

const KEY_RE = /^ek_[A-Za-z0-9_-]{32,64}$/;
const newKey = () => 'ek_' + crypto.randomBytes(32).toString('base64url');
const hashKey = k => crypto.createHash('sha256').update(k).digest('hex');

/* Anahtar → site eşlemesi kısa süre bellekte tutulur (her istekte veritabanına gidilmez) */
const TTL = 60 * 1000;
const cache = new Map();
const invalidate = hash => cache.delete(hash);

const deny = (res, msg = 'Geçersiz veya eksik site anahtarı.') => res.status(401).json({ error: msg });

/* ---------- Vercel OIDC ---------- */
const OIDC_PREFIX = (process.env.VERCEL_OIDC_ISSUER_PREFIX || 'https://oidc.vercel.com').replace(/\/+$/, '');
const jwksByIssuer = new Map();
const tokenCache = new Map(); // jwt → { site, exp }

async function verifyVercel(token) {
  const { jwtVerify, createRemoteJWKSet, decodeJwt } = await import('jose');
  let iss;
  try { iss = decodeJwt(token).iss; } catch { return null; }
  // Yalnızca Vercel'in yayıncısı (genel ya da takım adresi)
  if (typeof iss !== 'string' || !(iss === OIDC_PREFIX || /^\/[A-Za-z0-9_-]+$/.test(iss.slice(OIDC_PREFIX.length)) && iss.startsWith(OIDC_PREFIX))) return null;
  let jwks = jwksByIssuer.get(iss);
  if (!jwks) { jwks = createRemoteJWKSet(new URL(iss + '/.well-known/jwks')); jwksByIssuer.set(iss, jwks); }
  try {
    const { payload } = await jwtVerify(token, jwks, { issuer: iss, clockTolerance: 30 });
    return payload.project_id && payload.owner_id ? payload : null;
  } catch { return null; }
}

/* Hangi Vercel hesabının projeleri kabul edilir?
   VERCEL_OWNER_ID verilmişse o; yoksa kurulumda (deploy sırasında) bu API'nin
   kendi hesabı kaydedilir. Hiçbiri yoksa ilk bağlanan hesap sabitlenir. */
let pinnedOwner = null;
async function ownerAllowed(ownerId) {
  if (process.env.VERCEL_OWNER_ID) return ownerId === process.env.VERCEL_OWNER_ID;
  if (!pinnedOwner) {
    const read = async () => check(await sb().from('emlak_meta').select('value').eq('key', 'vercel_owner_id').maybeSingle(), 'Hesap bilgisi okunamadı.')?.value;
    pinnedOwner = await read();
    if (!pinnedOwner) {
      check(await sb().from('emlak_meta').upsert({ key: 'vercel_owner_id', value: ownerId }, { onConflict: 'key', ignoreDuplicates: true }), 'Hesap bilgisi yazılamadı.');
      pinnedOwner = await read();
    }
  }
  return ownerId === pinnedOwner;
}

/* Proje → site (yoksa açılır) */
const SITE_COLS = 'id,slug,name,active';
async function siteForProject(p) {
  const db = sb();
  const find = async () => check(await db.from('sites').select(SITE_COLS).eq('vercel_project_id', p.project_id).maybeSingle(), 'Site okunamadı.');
  let site = await find();
  if (site) return site;
  const base = String(p.project || 'site').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'site';
  for (const slug of [base, `${base}-${String(p.project_id).slice(-6).toLowerCase().replace(/[^a-z0-9]/g, '')}`]) {
    const { data, error } = await db.from('sites').insert({ slug, name: p.project || slug, vercel_project_id: p.project_id }).select(SITE_COLS).single();
    if (!error) { console.log(`Yeni site açıldı: ${slug} (${p.project_id})`); return data; }
    if (error.code !== '23505') check({ error }, 'Site açılamadı.');
    if ((site = await find())) return site; // aynı anda başka bir istek açtı
  }
  const e = new Error('Site açılamadı (ad çakışması).'); e.status = 409; throw e;
}

async function siteAuth(req, res, next) {
  try {
    const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
    if (!m) return deny(res);
    const tok = m[1];
    let site;

    if (KEY_RE.test(tok)) { // anahtarla
      const h = hashKey(tok);
      let c = cache.get(h);
      if (!c || Date.now() - c.at > TTL) {
        c = { site: check(await sb().from('sites').select(SITE_COLS).eq('key_hash', h).maybeSingle(), 'Site doğrulanamadı.'), at: Date.now() };
        cache.set(h, c);
        if (cache.size > 1000) cache.delete(cache.keys().next().value);
      }
      site = c.site;
    } else if (tok.split('.').length === 3) { // Vercel kimliğiyle
      let c = tokenCache.get(tok);
      if (!c || c.exp < Date.now() || Date.now() - c.at > TTL) {
        const p = await verifyVercel(tok);
        if (!p) return deny(res, 'Vercel kimliği doğrulanamadı.');
        if (!(await ownerAllowed(p.owner_id))) return res.status(403).json({ error: 'Bu Vercel hesabının projeleri bu veritabanını kullanamaz.' });
        c = { site: await siteForProject(p), exp: p.exp * 1000, at: Date.now() };
        tokenCache.set(tok, c);
        if (tokenCache.size > 1000) tokenCache.delete(tokenCache.keys().next().value);
      }
      site = c.site;
    }

    if (!site) return deny(res);
    if (!site.active) return res.status(403).json({ error: 'Bu site pasif durumda.' });
    req.site = site;
    next();
  } catch (e) { next(e); }
}

function masterAuth(req, res, next) {
  const master = process.env.MASTER_KEY || '';
  if (master.length < 24) return res.status(503).json({ error: 'MASTER_KEY tanımlı değil (en az 24 karakter).' });
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
  const a = Buffer.from(m ? m[1] : ''), b = Buffer.from(master);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return deny(res, 'Yetkisiz.');
  next();
}

module.exports = { siteAuth, masterAuth, newKey, hashKey, invalidate };
