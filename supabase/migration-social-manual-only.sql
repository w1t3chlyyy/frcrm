-- Manual-only social workflow. Applying this migration stops old video jobs
-- from being claimed and gives the bot idempotent reminder state.
create table if not exists public.crm_social_manual_videos (
  id uuid primary key default gen_random_uuid(),
  owner_tg bigint not null,
  media_id uuid not null unique,
  status text not null default 'pending' check (status in ('pending','done','cancelled')),
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists crm_social_manual_videos_pending on public.crm_social_manual_videos(owner_tg,created_at) where status='pending';
alter table public.crm_social_manual_videos enable row level security;
revoke all on table public.crm_social_manual_videos from public, anon, authenticated;
grant select, insert, update, delete on table public.crm_social_manual_videos to service_role;

create table if not exists public.crm_social_notification_batches (
  id uuid primary key default gen_random_uuid(),
  owner_tg bigint not null,
  kind text not null check (kind in ('video','threads_ideas')),
  local_date date not null,
  payload jsonb not null default '{}'::jsonb,
  sent_at timestamptz not null default now(),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  unique(owner_tg,kind,local_date)
);
create index if not exists crm_social_notification_batches_owner on public.crm_social_notification_batches(owner_tg,created_at desc);
alter table public.crm_social_notification_batches enable row level security;
revoke all on table public.crm_social_notification_batches from public, anon, authenticated;
grant select, insert, update, delete on table public.crm_social_notification_batches to service_role;

update public.crm_social_jobs set status='cancelled',error_code='manual_only',finished_at=now()
where kind='video' and status in ('queued','processing');