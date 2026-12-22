-- Portföyün günlük otomatik yedeği. Supabase → SQL Editor'de bir kez çalıştır (tekrar çalıştırılabilir).
--
-- NEDEN: portfolio_state kullanıcı başına tek satırdır ve geçmiş tutmaz; yanlış yazılan geri gelmez
-- (Aralık 2026'da satılmış hisselerin işlemleri böyle kayboldu). Her gece bir kopyası burada saklanır.
-- Son 45 günün her kopyası, daha eskide her ayın ilk kopyası durur.
--
-- GERİ YÜKLEME: Ayarlar → Yedekleme → Günlük otomatik yedek → İndir, sonra bilgisayarda "Yedekten Yükle".
--
-- Kontrol: select day, state_updated_at from public.portfolio_state_backup order by day desc limit 5;
--          select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;

create table if not exists public.portfolio_state_backup (
  user_id          uuid not null references auth.users (id) on delete cascade,
  day              date not null,                 -- kopyanın alındığı gün (İstanbul)
  state_json       jsonb not null,
  state_updated_at timestamptz not null,          -- portfolio_state satırının o andaki updated_at'i
  created_at       timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.portfolio_state_backup enable row level security;

-- Kullanıcı yalnızca kendi yedeklerini okur. Yazma ve silme yalnızca aşağıdaki zamanlanmış işlerindir:
-- sitede çalışan hiçbir kod yedeği değiştiremez.
revoke all on public.portfolio_state_backup from anon, authenticated;
grant select on public.portfolio_state_backup to authenticated;

drop policy if exists "kendi yedekleri: okuma" on public.portfolio_state_backup;
create policy "kendi yedekleri: okuma" on public.portfolio_state_backup
  for select to authenticated
  using ((select auth.uid()) = user_id);

create extension if not exists pg_cron;

-- Saatler UTC'dir: 20:45 UTC = 23:45 TR. Son kopyadan beri değişmeyen portföy yeniden kopyalanmaz.
-- Aynı adla yeniden zamanlamak işi günceller, ikinci bir iş açmaz.
select cron.schedule('analiz-gunluk-yedek', '45 20 * * *', $$
  insert into public.portfolio_state_backup as b (user_id, day, state_json, state_updated_at)
  select s.user_id, (now() at time zone 'Europe/Istanbul')::date, s.state_json, s.updated_at
  from public.portfolio_state s
  where not exists (
    select 1 from public.portfolio_state_backup k
    where k.user_id = s.user_id and k.state_updated_at = s.updated_at
  )
  on conflict (user_id, day) do update
    set state_json = excluded.state_json, state_updated_at = excluded.state_updated_at, created_at = now()
$$);

-- 45 günden eski kopyalardan yalnızca ayın ilki kalır; en yeni kopya hiçbir zaman silinmez.
select cron.schedule('analiz-yedek-temizlik', '55 20 * * *', $$
  delete from public.portfolio_state_backup b
  where b.day < (now() at time zone 'Europe/Istanbul')::date - 45
    and exists (
      select 1 from public.portfolio_state_backup k
      where k.user_id = b.user_id and k.day < b.day
        and date_trunc('month', k.day) = date_trunc('month', b.day)
    )
    and exists (
      select 1 from public.portfolio_state_backup k
      where k.user_id = b.user_id and k.day > b.day
    )
$$);
