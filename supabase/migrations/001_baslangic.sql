-- ============================================================
-- Emlak-Veritabani – 001: başlangıç şeması
--
-- Bu dosya OTOMATİK çalışır (src/setup.js): Vercel'de deploy sırasında ve
-- API'nin ilk isteğinde şema sürümüne bakılır, eksikse uygulanır.
-- Elle kurmak isterseniz Supabase → SQL Editor'da çalıştırmanız da yeterli.
-- Tekrar çalıştırmak güvenlidir.
--
-- Yalıtım modeli:
--   * Her site "sites" tablosunda bir satırdır ve kendine ait bir API anahtarı vardır
--     (veritabanında yalnızca SHA-256 özeti durur).
--   * Diğer tüm tablolar site_id ile bağlıdır; API her sorguyu anahtardan çözülen
--     site_id ile sınırlar. Site kimliği istekten asla okunmaz.
--   * RLS açık ve hiç politika yok: anon/authenticated anahtarlarla hiçbir satır
--     okunamaz. Yalnızca sunucudaki gizli anahtar (service role / secret) erişir.
--   * Görsel kovası ("media") Storage API ile kurulur (src/setup.js).
-- ============================================================

-- ---------- Kurulum bilgisi (şema sürümü) ----------
create table if not exists public.emlak_meta (
  key         text primary key,
  value       text not null,
  updated_at  timestamptz not null default now()
);

-- ---------- Siteler ----------
create table if not exists public.sites (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name        text not null check (length(name) between 1 and 120),
  key_hash    text not null unique,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- ---------- Site belgeleri (ayarlar, içerik, ilanlar, yazılar...) ----------
create table if not exists public.site_docs (
  site_id     uuid not null references public.sites(id) on delete cascade,
  name        text not null check (name ~ '^[a-z][a-z0-9_]{1,30}$'),
  data        jsonb not null,
  updated_at  timestamptz not null default now(),
  primary key (site_id, name),
  constraint site_docs_size check (pg_column_size(data) < 4 * 1024 * 1024)
);

-- ---------- İletişim formu mesajları (satır satır: eşzamanlı kayıtta kayıp olmaz) ----------
create table if not exists public.site_messages (
  id            uuid primary key default gen_random_uuid(),
  site_id       uuid not null references public.sites(id) on delete cascade,
  type          text not null default 'iletisim',
  name          text not null default '',
  phone         text not null default '',
  email         text not null default '',
  message       text not null default '',
  listing_id    bigint,
  listing_title text not null default '',
  extra         text not null default '',
  note          text not null default '',
  read          boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists site_messages_site_created on public.site_messages (site_id, created_at desc);

-- ---------- Erişim: yalnızca sunucu tarafı gizli anahtar ----------
alter table public.emlak_meta    enable row level security;
alter table public.sites         enable row level security;
alter table public.site_docs     enable row level security;
alter table public.site_messages enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on public.emlak_meta, public.sites, public.site_docs, public.site_messages from anon, authenticated;
  end if;
end $$;

-- ---------- Sürüm kaydı ----------
insert into public.emlak_meta (key, value) values ('schema_version', '1')
on conflict (key) do update set value = excluded.value, updated_at = now();
