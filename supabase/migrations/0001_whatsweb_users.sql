-- WhatsWeb lives in a Supabase project shared with other apps; its tables use the whatsweb_ prefix.
-- Only the backend (service key) touches this table, so RLS is on with no policies: anon/authenticated get nothing.
create table public.whatsweb_users (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  username text not null unique,
  full_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.whatsweb_users enable row level security;

create or replace function public.whatsweb_touch_updated_at() returns trigger
  language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger whatsweb_users_updated_at before update on public.whatsweb_users
  for each row execute function public.whatsweb_touch_updated_at();
