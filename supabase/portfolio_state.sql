-- Portföyün tamamı: kullanıcı başına tek satır, bütün kayıtlar state_json içinde (assets/js/app.js okur ve yazar).
-- Yeni bir Supabase projesi kurulurken SQL Editor'de bir kez çalıştırılır. Çalışan projede tablo zaten vardır.
create table if not exists public.portfolio_state (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  state_json jsonb not null,
  updated_at timestamptz not null default now()
);

alter table public.portfolio_state enable row level security;

-- Giriş yapmadan hiçbir erişim yok. Silme izni kimseye verilmez: site satırı yalnızca okur, ekler ve günceller.
revoke all on public.portfolio_state from anon, authenticated;
grant select, insert, update on public.portfolio_state to authenticated;
grant all on public.portfolio_state to service_role; -- günlük bildirim ve hisse kodları (GitHub)

-- Herkes yalnızca kendi portföyünü görür, ekler ve günceller.
drop policy if exists "kendi portfoyu: okuma" on public.portfolio_state;
create policy "kendi portfoyu: okuma" on public.portfolio_state
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "kendi portfoyu: ekleme" on public.portfolio_state;
create policy "kendi portfoyu: ekleme" on public.portfolio_state
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "kendi portfoyu: guncelleme" on public.portfolio_state;
create policy "kendi portfoyu: guncelleme" on public.portfolio_state
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
