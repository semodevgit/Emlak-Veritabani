/* ============================================================
   Emlak-Veritabani – aracı veri API'si
   Emlak Ajans siteleri ↔ Supabase

   /v1/*        Vercel proje kimliği (OIDC) ya da site anahtarıyla: belgeler, mesajlar, görseller
   /v1/admin/*  MASTER_KEY ile (isteğe bağlı): site listeleme, anahtar üretme/yenileme
   Ayrıntılı geliştirici rehberi: CLAUDE.md
   ============================================================ */
'use strict';
const express = require('express');
const crypto = require('crypto');
const { sb, BUCKET, publicBase, check } = require('./supabase');
const { siteAuth, masterAuth, newKey, hashKey, invalidate } = require('./auth');
const { ensureReady, status, target } = require('./setup');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '4mb' })); // Vercel istek gövdesi sınırı 4,5 MB
app.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const bad = (res, msg) => res.status(400).json({ error: msg });
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const isUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ''));
const DOC_RE = /^[a-z][a-z0-9_]{1,30}$/;
const MAX_DOC = 3.5 * 1024 * 1024;

app.get('/', (req, res) => res.json({ service: 'emlak-veritabani', ok: true }));
app.get('/v1/health', wrap(async (req, res) => {
  try {
    await ensureReady(); // kurulum eksikse burada tamamlanır
    res.json({ ok: true, ...(await status()), target: target() });
  } catch (e) {
    res.status(503).json({ ok: false, error: e.message });
  }
}));

/* Her örnekte ilk istekte kurulum kontrolü (tek seferlik; sonrası bellekten) */
app.use('/v1', (req, res, next) => ensureReady().then(() => next(), next));

/* ================= SİTE API'si ================= */
const v1 = express.Router();
v1.use(siteAuth);

/* ---------- Belgeler ---------- */
v1.get('/docs', wrap(async (req, res) => {
  const names = String(req.query.names || '').split(',').map(s => s.trim()).filter(n => DOC_RE.test(n)).slice(0, 30);
  let q = sb().from('site_docs').select('name,data').eq('site_id', req.site.id);
  if (names.length) q = q.in('name', names);
  const rows = check(await q, 'Belgeler okunamadı.');
  const docs = {};
  for (const r of rows) docs[r.name] = r.data;
  res.json({ docs, meta: { site: req.site.slug, publicBase: publicBase() } });
}));

const docRow = (site, name, data) => ({ site_id: site.id, name, data, updated_at: new Date().toISOString() });
function validDoc(name, data) {
  if (!DOC_RE.test(name)) return 'Geçersiz belge adı.';
  if (data === undefined || data === null || typeof data !== 'object') return 'Belge verisi nesne veya dizi olmalı.';
  if (JSON.stringify(data).length > MAX_DOC) return 'Belge çok büyük.';
  return '';
}
v1.put('/docs/:name', wrap(async (req, res) => {
  const name = req.params.name, data = req.body?.data, err = validDoc(name, data);
  if (err) return bad(res, err);
  check(await sb().from('site_docs').upsert(docRow(req.site, name, data), { onConflict: 'site_id,name' }), 'Belge kaydedilemedi.');
  res.json({ ok: true });
}));
v1.put('/docs', wrap(async (req, res) => {
  const docs = req.body?.docs;
  if (!docs || typeof docs !== 'object' || Array.isArray(docs)) return bad(res, 'Geçersiz veri.');
  const rows = [];
  for (const [name, data] of Object.entries(docs)) {
    const err = validDoc(name, data); if (err) return bad(res, `${name}: ${err}`);
    rows.push(docRow(req.site, name, data));
  }
  if (rows.length) check(await sb().from('site_docs').upsert(rows, { onConflict: 'site_id,name' }), 'Belgeler kaydedilemedi.');
  res.json({ ok: true, saved: rows.length });
}));

/* ---------- Mesajlar ---------- */
const MSG_COLS = 'id,type,name,phone,email,message,listing_id,listing_title,extra,note,read,created_at';
const toMsg = r => ({
  id: r.id, type: r.type, name: r.name, phone: r.phone, email: r.email, message: r.message,
  listingId: r.listing_id, listingTitle: r.listing_title, extra: r.extra, note: r.note || undefined,
  read: r.read, date: r.created_at
});
const toRow = (site, m) => ({
  ...(isUuid(m.id) ? { id: m.id } : {}),
  site_id: site.id,
  type: str(m.type || 'iletisim', 20), name: str(m.name, 120), phone: str(m.phone, 40), email: str(m.email, 160),
  message: str(m.message, 4000), listing_id: Number.isSafeInteger(+m.listingId) && +m.listingId > 0 ? +m.listingId : null,
  listing_title: str(m.listingTitle, 300), extra: str(m.extra, 500), note: str(m.note, 2000), read: !!m.read,
  ...(m.date && !isNaN(Date.parse(m.date)) ? { created_at: new Date(m.date).toISOString() } : {})
});

v1.get('/messages', wrap(async (req, res) => {
  const limit = Math.min(Math.max(+req.query.limit || 500, 1), 5000);
  const rows = check(await sb().from('site_messages').select(MSG_COLS).eq('site_id', req.site.id).order('created_at', { ascending: false }).limit(limit), 'Mesajlar okunamadı.');
  res.json({ items: rows.map(toMsg) });
}));
v1.post('/messages', wrap(async (req, res) => {
  const m = req.body || {};
  if (!str(m.name, 120) || str(m.message, 4000).length < 2) return bad(res, 'Mesaj eksik.');
  const row = check(await sb().from('site_messages').insert(toRow(req.site, m)).select(MSG_COLS).single(), 'Mesaj kaydedilemedi.');
  res.json({ ok: true, item: toMsg(row) });
}));
v1.post('/messages/read-all', wrap(async (req, res) => {
  check(await sb().from('site_messages').update({ read: true }).eq('site_id', req.site.id).eq('read', false), 'Mesajlar güncellenemedi.');
  res.json({ ok: true });
}));
v1.patch('/messages/:id', wrap(async (req, res) => {
  if (!isUuid(req.params.id)) return res.status(404).json({ error: 'Mesaj bulunamadı.' });
  const patch = {};
  if (typeof req.body?.read === 'boolean') patch.read = req.body.read;
  if (typeof req.body?.note === 'string') patch.note = req.body.note.slice(0, 2000);
  const row = check(await sb().from('site_messages').update(patch).eq('site_id', req.site.id).eq('id', req.params.id).select(MSG_COLS).maybeSingle(), 'Mesaj güncellenemedi.');
  if (!row) return res.status(404).json({ error: 'Mesaj bulunamadı.' });
  res.json({ ok: true, item: toMsg(row) });
}));
v1.delete('/messages/:id', wrap(async (req, res) => {
  if (isUuid(req.params.id)) check(await sb().from('site_messages').delete().eq('site_id', req.site.id).eq('id', req.params.id), 'Mesaj silinemedi.');
  res.json({ ok: true });
}));
v1.put('/messages', wrap(async (req, res) => { // yedekten geri yükleme
  const items = req.body?.items;
  if (!Array.isArray(items)) return bad(res, 'Geçersiz veri.');
  check(await sb().from('site_messages').delete().eq('site_id', req.site.id), 'Mesajlar temizlenemedi.');
  const rows = items.slice(0, 5000).map(m => toRow(req.site, m));
  for (let i = 0; i < rows.length; i += 500) check(await sb().from('site_messages').insert(rows.slice(i, i + 500)), 'Mesajlar yüklenemedi.');
  res.json({ ok: true, saved: rows.length });
}));

/* ---------- Görseller ----------
   Görsel bu API'nin içinden GEÇMEZ:
   1) API, siteye ait klasör için imzalı yükleme adresi üretir,
   2) tarayıcı dosyayı doğrudan Supabase Storage'a yükler,
   3) ziyaretçiler görseli doğrudan Storage CDN'inden alır (1 yıl önbellek).
   Böylece 15 site aynı anda çalışsa da görseller hiçbir sunucuyu beklemez. */
const IMG = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', ico: 'image/x-icon' };
const MAX_IMG = 15 * 1024 * 1024;
const slug = s => String(s || '').toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/ğ/g, 'g').replace(/ü/g, 'u').replace(/ş/g, 's').replace(/ö/g, 'o').replace(/ç/g, 'c')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'gorsel';
const prefixOf = site => `${site.id}/`;
const urlOf = p => `${publicBase()}/${p.split('/').map(encodeURIComponent).join('/')}`;

v1.post('/media/sign', wrap(async (req, res) => {
  const files = Array.isArray(req.body?.files) ? req.body.files.slice(0, 40) : [];
  if (!files.length) return bad(res, 'Yüklenecek dosya yok.');
  const d = new Date(), month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const items = [], stems = {};
  const newStem = b => `${slug(b)}-${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  for (const f of files) {
    const name = String(f.name || ''), ext = (name.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase();
    if (!ext || !IMG[ext] || !/^image\//.test(String(f.type || ''))) return bad(res, `${name}: yalnızca JPG, PNG, WEBP, GIF, AVIF veya ICO yüklenebilir.`);
    if (+f.size > MAX_IMG) return bad(res, `${name}: 15 MB sınırını aşıyor.`);
    // Boyut sürümleri ("<ad>~1920.webp", "<ad>~1024.webp", "<ad>~512.webp") aynı istekte aynı kökü paylaşır;
    // site bu adlardan srcset kurar. Yol yine yalnızca bu sitenin klasöründedir.
    const base = name.replace(/\.[^.]+$/, ''), v = base.match(/^(.+)~(1920|1024|512)$/);
    const file = v ? `${(stems[v[1]] ??= newStem(v[1]))}~${v[2]}` : newStem(base);
    const p = `${prefixOf(req.site)}${month}/${file}.${ext}`;
    const data = check(await sb().storage.from(BUCKET).createSignedUploadUrl(p), 'Yükleme adresi oluşturulamadı.');
    items.push({ uploadUrl: data.signedUrl, url: urlOf(p), path: p });
  }
  res.json({ ok: true, items });
}));

async function listAll(prefix, out = [], depth = 0) {
  const bucket = sb().storage.from(BUCKET);
  for (let offset = 0; ; offset += 1000) {
    const rows = check(await bucket.list(prefix.replace(/\/$/, ''), { limit: 1000, offset, sortBy: { column: 'name', order: 'asc' } }), 'Görseller listelenemedi.');
    for (const r of rows) {
      const p = prefix + r.name;
      if (!r.id) { if (depth < 3) await listAll(p + '/', out, depth + 1); } // klasör
      else if (!r.name.startsWith('.')) out.push({ url: urlOf(p), size: r.metadata?.size || 0, mtime: Date.parse(r.created_at || r.updated_at) || 0 });
    }
    if (rows.length < 1000) break;
  }
  return out;
}
v1.get('/media', wrap(async (req, res) => {
  res.json({ files: await listAll(prefixOf(req.site)) });
}));
v1.delete('/media', wrap(async (req, res) => {
  const url = String(req.query.url || ''), base = publicBase() + '/';
  let p = '';
  try { p = url.startsWith(base) ? decodeURIComponent(url.slice(base.length)) : ''; } catch {}
  // Yalnızca bu sitenin klasöründeki dosya silinebilir
  if (!p || !p.startsWith(prefixOf(req.site)) || p.includes('..')) return bad(res, 'Bu görsel bu siteye ait değil.');
  check(await sb().storage.from(BUCKET).remove([p]), 'Görsel silinemedi.');
  res.json({ ok: true });
}));

/* ================= YÖNETİM (MASTER_KEY) ================= */
const admin = express.Router();
admin.use(masterAuth);
const SITE_COLS = 'id,slug,name,active,created_at';

admin.get('/sites', wrap(async (req, res) => {
  res.json({ sites: check(await sb().from('sites').select(SITE_COLS).order('created_at'), 'Siteler okunamadı.') });
}));
admin.post('/sites', wrap(async (req, res) => {
  const s = str(req.body?.slug, 40).toLowerCase(), name = str(req.body?.name, 120);
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(s)) return bad(res, 'slug yalnızca küçük harf, rakam ve tire içermeli (ör. yildiz-emlak).');
  if (!name) return bad(res, 'name gerekli.');
  const key = newKey();
  const { data, error } = await sb().from('sites').insert({ slug: s, name, key_hash: hashKey(key) }).select(SITE_COLS).single();
  if (error) return error.code === '23505' ? res.status(409).json({ error: 'Bu slug zaten kullanılıyor.' }) : check({ error }, 'Site oluşturulamadı.');
  res.status(201).json({ site: data, key, note: 'Bu anahtar yalnızca şimdi gösterilir. Sitenin Vercel projesine DATA_API_KEY olarak girin.' });
}));
admin.post('/sites/:slug/rotate-key', wrap(async (req, res) => {
  const old = check(await sb().from('sites').select('key_hash').eq('slug', req.params.slug).maybeSingle(), 'Site okunamadı.');
  if (!old) return res.status(404).json({ error: 'Site bulunamadı.' });
  const key = newKey();
  const site = check(await sb().from('sites').update({ key_hash: hashKey(key) }).eq('slug', req.params.slug).select(SITE_COLS).single(), 'Anahtar yenilenemedi.');
  invalidate(old.key_hash);
  res.json({ site, key, note: 'Eski anahtar en geç 1 dakika içinde tamamen geçersiz olur.' });
}));
admin.patch('/sites/:slug', wrap(async (req, res) => {
  const patch = {};
  if (typeof req.body?.active === 'boolean') patch.active = req.body.active;
  if (req.body?.name) patch.name = str(req.body.name, 120);
  if (!Object.keys(patch).length) return bad(res, 'Değişiklik yok.');
  const site = check(await sb().from('sites').update(patch).eq('slug', req.params.slug).select(SITE_COLS).maybeSingle(), 'Site güncellenemedi.');
  if (!site) return res.status(404).json({ error: 'Site bulunamadı.' });
  res.json({ site });
}));

admin.use((req, res) => res.status(404).json({ error: 'Bulunamadı.' }));

app.use('/v1/admin', admin); // site API'sinden önce: /v1/admin/* site anahtarına düşmez
app.use('/v1', v1);

/* ---------- Son ---------- */
app.use((req, res) => res.status(404).json({ error: 'Bulunamadı.' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err.cause || err);
  res.status(status).json({ error: err.type === 'entity.too.large' ? 'Veri çok büyük.' : status < 500 || err.status ? err.message : 'Sunucu hatası.' });
});

module.exports = app;
