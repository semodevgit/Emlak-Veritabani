'use strict';
const { createClient } = require('@supabase/supabase-js');

const URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
// Yeni "secret" anahtar (sb_secret_...) veya eski service_role anahtarı
const KEY = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET = process.env.STORAGE_BUCKET || 'media';

let client = null;
function sb() {
  if (!URL || !KEY) {
    const e = new Error('Sunucu yapılandırılmamış: SUPABASE_URL ve SUPABASE_SECRET_KEY gerekli.');
    e.status = 503; throw e;
  }
  return client ??= createClient(URL, KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { 'x-client-info': 'emlak-veritabani' } }
  });
}

/* Görsellerin herkese açık (CDN) adres kökü */
const publicBase = () => `${URL}/storage/v1/object/public/${BUCKET}`;

/* Supabase hatasını HTTP hatasına çevirir */
function check({ data, error }, msg = 'Veritabanı hatası.') {
  if (error) {
    const e = new Error(msg); e.status = 502; e.cause = error;
    console.error(msg, error.message || error);
    throw e;
  }
  return data;
}

module.exports = { sb, BUCKET, publicBase, check };
