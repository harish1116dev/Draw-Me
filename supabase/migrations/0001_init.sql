-- Draw Me: no user accounts. The app anonymously logs visits and uploads photos;
-- only the owner can see them (Supabase dashboard / service role).
-- The public (anon) key can ONLY call the two functions below and upload new files.
-- It cannot read, list, change or delete anything.

-- ---------------------------------------------------------------- visitors
-- One row per browser/device (random id kept in the browser's localStorage).
create table public.visitors (
  id uuid primary key,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  visits integer not null default 1,
  sketches integer not null default 0,
  user_agent text,
  language text,
  screen text
);
alter table public.visitors enable row level security; -- no policies: no direct access

-- ---------------------------------------------------------------- sketches
create table public.sketches (
  id uuid primary key,
  visitor_id uuid not null references public.visitors (id) on delete cascade,
  photo_path text not null,
  style text not null check (style in ('line', 'pencil', 'oneline')),
  effort text not null check (effort in ('fast', 'medium', 'perfect')),
  created_at timestamptz not null default now()
);
create index sketches_visitor_idx on public.sketches (visitor_id);
create index sketches_created_idx on public.sketches (created_at desc);
alter table public.sketches enable row level security; -- no policies: no direct access

-- ---------------------------------------------------------------- functions the app may call
create or replace function public.track_visit(p_visitor uuid, p_user_agent text, p_language text, p_screen text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.visitors (id, user_agent, language, screen)
  values (p_visitor, left(p_user_agent, 400), left(p_language, 20), left(p_screen, 20))
  on conflict (id) do update
    set last_seen = now(),
        visits = public.visitors.visits + 1,
        user_agent = excluded.user_agent,
        language = excluded.language,
        screen = excluded.screen;
$$;

create or replace function public.log_sketch(p_id uuid, p_visitor uuid, p_photo_path text, p_style text, p_effort text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_photo_path <> format('uploads/%s/%s.jpg', p_visitor, p_id) then
    raise exception 'invalid photo path';
  end if;
  insert into public.visitors (id) values (p_visitor) on conflict (id) do nothing;
  insert into public.sketches (id, visitor_id, photo_path, style, effort)
  values (p_id, p_visitor, p_photo_path, p_style, p_effort);
  update public.visitors set sketches = sketches + 1, last_seen = now() where id = p_visitor;
end;
$$;

revoke execute on function public.track_visit(uuid, text, text, text) from public;
revoke execute on function public.log_sketch(uuid, uuid, text, text, text) from public;
grant execute on function public.track_visit(uuid, text, text, text) to anon, authenticated;
grant execute on function public.log_sketch(uuid, uuid, text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------- storage
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 5242880, array['image/jpeg'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg'];

-- Upload-only: new files under uploads/. No select/update/delete policies, so nobody
-- using the public key can list, download, overwrite or remove photos.
create policy "photos: anonymous upload" on storage.objects
  for insert to anon, authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = 'uploads');

-- ---------------------------------------------------------------- owner's view
-- Handy in the dashboard's SQL editor / Table editor (not exposed to the public key).
create view public.visitor_summary with (security_invoker = true) as
  select v.id, v.first_seen, v.last_seen, v.visits, v.sketches, v.user_agent, v.language, v.screen
  from public.visitors v
  order by v.last_seen desc;
revoke all on public.visitor_summary from anon, authenticated;
