-- EncoreCut Supabase Schema Migration
-- Beach, Please! (July 7–11, 2027) & NIBIRU 2027 (74-Day Black Sea Season)

create table if not exists public.clip_jobs (
  job_id text primary key,
  status text not null check (status in ('completed', 'needs_review', 'processing', 'failed')),
  fan jsonb not null,
  audio_match jsonb not null,
  video_analysis jsonb not null,
  outputs jsonb not null,
  meta jsonb default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.artist_settings (
  artist text primary key,
  manual_review_required boolean not null default false,
  default_stage_qr text not null default 'main_stage_beach_please',
  updated_at timestamptz not null default now()
);

create table if not exists public.supercuts (
  supercut_id text primary key,
  artist text not null,
  track_title text not null,
  source_job_ids text[] not null,
  rendered_url text not null,
  duration_sec double precision not null default 12.0,
  created_at timestamptz not null default now()
);

create index if not exists idx_clip_jobs_status on public.clip_jobs (status);
create index if not exists idx_clip_jobs_created_at on public.clip_jobs (created_at desc);
create index if not exists idx_supercuts_created_at on public.supercuts (created_at desc);

-- Enable Realtime on all War Room tables
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'clip_jobs'
  ) then
    alter publication supabase_realtime add table public.clip_jobs;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'artist_settings'
  ) then
    alter publication supabase_realtime add table public.artist_settings;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and tablename = 'supercuts'
  ) then
    alter publication supabase_realtime add table public.supercuts;
  end if;
end $$;
