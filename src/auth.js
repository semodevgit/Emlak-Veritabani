/* ============================================================
   Kimlik doğrulama
   - Site anahtarı:  Authorization: Bearer ek_...   → req.site
   - Yönetici (sen): Authorization: Bearer <MASTER_KEY> → site ekleme/listeleme
   Site kimliği HER ZAMAN anahtardan çözülür; istek gövdesinden/adresinden
   alınmaz. Bir sitenin anahtarı başka bir sitenin verisine dokunamaz.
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

async function siteAuth(req, res, next) {
  try {
    const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
    if (!m || !KEY_RE.test(m[1])) return deny(res);
    const h = hashKey(m[1]);
    let c = cache.get(h);
    if (!c || Date.now() - c.at > TTL) {
      const site = check(await sb().from('sites').select('id,slug,name,active').eq('key_hash', h).maybeSingle(), 'Site doğrulanamadı.');
      c = { site, at: Date.now() };
      cache.set(h, c);
      if (cache.size > 1000) cache.delete(cache.keys().next().value);
    }
    if (!c.site) return deny(res);
    if (!c.site.active) return res.status(403).json({ error: 'Bu site pasif durumda.' });
    req.site = c.site;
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
