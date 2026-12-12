-- ============================================================
-- Emlak-Veritabani – 002: Vercel kimliğiyle otomatik site kaydı
-- Siteler artık anahtarsız da bağlanabilir: Vercel'in her projeye verdiği
-- imzalı OIDC kimliği doğrulanır, proje kimliği (project_id) siteye eşlenir.
-- Otomatik uygulanır (src/setup.js). Tekrar çalıştırmak güvenlidir.
-- ============================================================

alter table public.sites add column if not exists vercel_project_id text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sites_vercel_project_id_key') then
    alter table public.sites add constraint sites_vercel_project_id_key unique (vercel_project_id);
  end if;
end $$;

-- Vercel kimliğiyle gelen sitelerin anahtarı olmaz
alter table public.sites alter column key_hash drop not null;

insert into public.emlak_meta (key, value) values ('schema_version', '2')
on conflict (key) do update set value = excluded.value, updated_at = now();
