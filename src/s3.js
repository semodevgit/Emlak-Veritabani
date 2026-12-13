/* ============================================================
   Bağımlılıksız, küçük S3 istemcisi (AWS Signature V4)
   Cloudflare R2 S3 uyumlu API'si için: imzalı yükleme adresi (presign),
   listeleme, silme, CORS ayarı. Yol biçimi: /<kova>/<anahtar> (path-style).
   İmza algoritması AWS'nin resmî test örnekleriyle doğrulanmıştır.
   ============================================================ */
'use strict';
const crypto = require('crypto');

const sha256 = d => crypto.createHash('sha256').update(d).digest('hex');
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest();
// RFC 3986: AWS, encodeURIComponent'in bıraktığı !'()* karakterlerinin de kodlanmasını ister
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const encPath = p => p.split('/').map(enc).join('/');
const EMPTY_HASH = sha256('');

function stamp(d = new Date()) {
  const full = d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // 20130524T000000Z
  return { full, day: full.slice(0, 8) };
}
const canonQuery = q => Object.keys(q).map(k => [enc(k), enc(String(q[k]))]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');

function createS3({ endpoint, region = 'auto', accessKeyId, secretAccessKey, timeoutMs = 15000 }) {
  const ep = new URL(endpoint);
  const host = ep.host;
  const scopeOf = day => `${day}/${region}/s3/aws4_request`;
  const keyOf = day => hmac(hmac(hmac(hmac('AWS4' + secretAccessKey, day), region), 's3'), 'aws4_request');

  function canon(method, path, query, headers, payloadHash) {
    const h = Object.entries({ host, ...headers }).map(([k, v]) => [k.toLowerCase(), String(v).trim().replace(/\s+/g, ' ')]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const signed = h.map(x => x[0]).join(';');
    const req = [method, encPath(path), canonQuery(query), h.map(([k, v]) => `${k}:${v}\n`).join(''), signed, payloadHash].join('\n');
    return { req, signed };
  }
  const sign = (day, full, req) => crypto.createHmac('sha256', keyOf(day)).update(['AWS4-HMAC-SHA256', full, scopeOf(day), sha256(req)].join('\n')).digest('hex');

  /* İmzalı adres: tarayıcı bu adrese, headers'taki başlıkları AYNEN göndererek istek yapar */
  function presign(method, path, { expires = 3600, headers = {}, query = {}, date } = {}) {
    const { full, day } = stamp(date);
    const signedNames = Object.keys({ host, ...headers }).map(k => k.toLowerCase()).sort().join(';');
    const q = {
      ...query,
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${accessKeyId}/${scopeOf(day)}`,
      'X-Amz-Date': full,
      'X-Amz-Expires': String(expires),
      'X-Amz-SignedHeaders': signedNames
    };
    const { req } = canon(method, path, q, headers, 'UNSIGNED-PAYLOAD');
    return `${ep.origin}${encPath(path)}?${canonQuery(q)}&X-Amz-Signature=${sign(day, full, req)}`;
  }

  /* Başlıkla imzalanmış istek başlıkları (test edilebilsin diye ayrı) */
  function authHeaders(method, path, { query = {}, headers = {}, payloadHash = EMPTY_HASH, date } = {}) {
    const { full, day } = stamp(date);
    const all = { ...headers, 'x-amz-content-sha256': payloadHash, 'x-amz-date': full };
    const { req, signed } = canon(method, path, query, all, payloadHash);
    return { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scopeOf(day)}, SignedHeaders=${signed}, Signature=${sign(day, full, req)}` };
  }

  async function request(method, path, { query = {}, headers = {}, body } = {}) {
    const payloadHash = body !== undefined ? sha256(body) : EMPTY_HASH;
    const qs = canonQuery(query);
    let r;
    try {
      r = await fetch(`${ep.origin}${encPath(path)}${qs ? '?' + qs : ''}`, {
        method, body, headers: authHeaders(method, path, { query, headers, payloadHash }), signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) { const e = new Error('Görsel deposuna ulaşılamadı.'); e.status = 502; e.cause = err; throw e; }
    const text = await r.text();
    if (!r.ok && !(method === 'DELETE' && r.status === 404)) {
      const code = (text.match(/<Code>([^<]+)<\/Code>/) || [])[1] || r.status;
      const e = new Error('Görsel deposu hatası.'); e.status = 502; e.code = String(code); e.cause = new Error(`R2 ${method} ${path}: ${code}`); throw e;
    }
    return text;
  }

  return { presign, authHeaders, request };
}

const xmlText = s => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const xmlEsc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

module.exports = { createS3, sha256, xmlText, xmlEsc, stamp };
