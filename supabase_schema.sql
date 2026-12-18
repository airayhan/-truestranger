-- TrueStranger Supabase Schema (PostgreSQL)
-- Prefixed with ts_ so it stays 100% isolated inside a shared Free Tier project.
-- NOTE: Chat messages are NEVER stored in the database (100% ephemeral in server RAM).

create table if not exists public.ts_anon_users (
  id text primary key,
  recovery_hash text unique not null,
  gender text not null default 'any' check (gender in ('male', 'female', 'any')),
  tags text[] not null default '{}',
  positive_count integer not null default 0,
  negative_count integer not null default 0,
  gender_report_count integer not null default 0,
  harassment_report_count integer not null default 0,
  total_chats integer not null default 0,
  banned_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ts_pair_ratings (
  pair_key text primary key,
  rater_id text not null references public.ts_anon_users(id) on delete cascade,
  target_id text not null references public.ts_anon_users(id) on delete cascade,
  vote text not null check (vote in ('positive', 'negative')),
  fake_gender boolean not null default false,
  harassment boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.ts_stranger_codes (
  code text primary key,
  user_a text not null references public.ts_anon_users(id) on delete cascade,
  user_b text not null references public.ts_anon_users(id) on delete cascade,
  label_a text default '',
  label_b text default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);

create table if not exists public.ts_ip_bans (
  ip_hash text primary key,
  reason text not null default 'report_threshold',
  banned_until timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_ts_anon_users_recovery on public.ts_anon_users(recovery_hash);
create index if not exists idx_ts_stranger_codes_user_a on public.ts_stranger_codes(user_a);
create index if not exists idx_ts_stranger_codes_user_b on public.ts_stranger_codes(user_b);
create index if not exists idx_ts_ip_bans_until on public.ts_ip_bans(banned_until);

alter table public.ts_anon_users enable row level security;
alter table public.ts_pair_ratings enable row level security;
alter table public.ts_stranger_codes enable row level security;
alter table public.ts_ip_bans enable row level security;

grant usage on schema public to service_role;
grant all privileges on table public.ts_anon_users, public.ts_pair_ratings, public.ts_stranger_codes, public.ts_ip_bans to service_role;
