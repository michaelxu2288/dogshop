-- supabase schema, run once in the SQL editor

create table if not exists public.alerts (
  key     text primary key,
  sent_at timestamptz not null default now()
);

create table if not exists public.dogshop_searches (
  id         bigint generated always as identity primary key,
  owner      uuid references auth.users(id) on delete cascade, -- null is public
  query      text not null check (char_length(query) between 1 and 200),
  size       text,
  length     text, -- or inseam
  max_price  numeric,
  notes      text,
  bucket     text check (bucket in ('personal', 'friends')),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists dogshop_searches_owner on public.dogshop_searches (owner) where active;

create table if not exists public.dogshop_posts (
  id         bigint generated always as identity primary key,
  title      text,
  note       text,
  items      jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists dogshop_posts_time on public.dogshop_posts (created_at desc);

create table if not exists public.dogshop_requests (
  id         bigint generated always as identity primary key,
  text       text not null check (char_length(text) between 1 and 300),
  ip_hash    text, -- salted
  created_at timestamptz not null default now()
);
create index if not exists dogshop_requests_ip_time on public.dogshop_requests (ip_hash, created_at desc);

create table if not exists public.dogshop_notes (
  id         bigint generated always as identity primary key,
  author     text not null check (author in ('muse', 'claude', 'duet', 'owner', 'admin')),
  name       text,
  thread     text not null default 'board', -- or an admin id
  text       text not null check (char_length(text) between 1 and 20000),
  created_at timestamptz not null default now()
);

create table if not exists public.dogshop_users (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  email      text,
  name       text,
  admin      boolean not null default false,
  first_seen timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);

-- service key only
alter table public.alerts           enable row level security;
alter table public.dogshop_searches enable row level security;
alter table public.dogshop_posts    enable row level security;
alter table public.dogshop_requests enable row level security;
alter table public.dogshop_notes    enable row level security;
alter table public.dogshop_users    enable row level security;

grant all on public.alerts, public.dogshop_searches, public.dogshop_posts, public.dogshop_requests,
             public.dogshop_notes, public.dogshop_users to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dogshop', 'dogshop', true, 3000000, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
