-- Fracs CRM social publishing queue. Apply separately after backup/review.
-- No existing Fracs or CRM tables are changed. Secrets do not belong here.
create table if not exists public.crm_social_jobs (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  owner_tg bigint not null,
  platform text not null check (platform in ('threads','instagram','youtube','vk','rutube')),
  account_key text not null check (length(account_key) between 1 and 150),
  kind text not null check (kind in ('post','reply','video')),
  body text not null default '' check (length(body) <= 10000),
  generated boolean not null default false,
  container_id text check (container_id is null or length(container_id) <= 256),
  media_key text check (media_key is null or length(media_key) <= 512),
  target_id text check (target_id is null or length(target_id) <= 100),
  target_author text check (target_author is null or length(target_author) <= 150),
  target_created_at timestamptz,
  status text not null default 'queued' check (status in ('queued','processing','published','failed','uncertain','cancelled')),
  scheduled_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz,
  remote_id text check (remote_id is null or length(remote_id) <= 256),
  remote_url text check (remote_url is null or length(remote_url) <= 2048),
  error_code text check (error_code is null or length(error_code) <= 150),
  created_at timestamptz not null default now(),
  constraint social_reply_target check (kind <> 'reply' or (platform='threads' and target_id is not null and target_author is not null and target_created_at is not null)),
  unique (request_id, platform, account_key)
);
create index if not exists crm_social_jobs_pending on public.crm_social_jobs (scheduled_at, created_at) where status='queued';
create index if not exists crm_social_jobs_activity on public.crm_social_jobs (owner_tg, platform, account_key, claimed_at desc) where status in ('processing','published','uncertain');
create index if not exists crm_social_jobs_owner on public.crm_social_jobs (owner_tg, created_at desc);
alter table public.crm_social_jobs enable row level security;
revoke all on table public.crm_social_jobs from public, anon, authenticated;
grant select, insert, update, delete on table public.crm_social_jobs to service_role;

-- Return at most one atomically claimed job. An interrupted job is never
-- blindly retried: provider may have accepted it before the connection failed.
create or replace function public.crm_social_claim(p_now timestamptz default now(), p_platforms text[] default array['threads'], p_kinds text[] default array['post','reply'])
returns setof public.crm_social_jobs
language plpgsql security definer set search_path = public, pg_temp as $$
declare j public.crm_social_jobs%rowtype; n integer; latest timestamptz;
begin
  if p_now is null then raise exception 'invalid time'; end if;
  select * into j from public.crm_social_jobs
    where status='queued' and scheduled_at <= p_now and platform = any(p_platforms) and kind = any(p_kinds)
      and ((platform='threads' and kind in ('post','reply')) or (platform in ('youtube','instagram') and kind='video'))
    order by scheduled_at,created_at,id
    for update skip locked limit 1;
  if not found then return; end if;
  -- Claims for one account are serialized across all Railway processes.
  perform pg_advisory_xact_lock(hashtextextended(j.owner_tg::text || ':' || j.platform || ':' || j.account_key, 0));
  if j.platform='threads' then
    if j.kind='reply' and (j.target_created_at > p_now or j.target_created_at < p_now-interval '48 hours') then
      update public.crm_social_jobs set status='cancelled', error_code='stale_target', finished_at=p_now where id=j.id;
      return;
    end if;
    if j.kind='reply' and exists(select 1 from public.crm_social_jobs x where x.id<>j.id and x.owner_tg=j.owner_tg and x.platform=j.platform and x.account_key=j.account_key and x.kind='reply' and x.status in ('processing','published','uncertain') and x.target_id=j.target_id) then
      update public.crm_social_jobs set status='cancelled',error_code='already_replied',finished_at=p_now where id=j.id;
      return;
    end if;
    if j.kind='reply' and exists(select 1 from public.crm_social_jobs x where x.id<>j.id and x.owner_tg=j.owner_tg and x.platform=j.platform and x.account_key=j.account_key and x.kind='reply' and x.status in ('processing','published','uncertain') and lower(x.target_author)=lower(j.target_author) and x.claimed_at > p_now-interval '48 hours') then
      update public.crm_social_jobs set status='cancelled',error_code='same_author_cooldown',finished_at=p_now where id=j.id;
      return;
    end if;
    select max(x.claimed_at) into latest from public.crm_social_jobs x where x.owner_tg=j.owner_tg and x.platform=j.platform and x.account_key=j.account_key and x.status in ('processing','published','uncertain') and x.claimed_at <= p_now;
    if latest > p_now-interval '30 minutes' then
      update public.crm_social_jobs set scheduled_at=latest+interval '30 minutes',error_code='cooldown' where id=j.id;
      return;
    end if;
    select count(*) into n from public.crm_social_jobs x where x.owner_tg=j.owner_tg and x.platform=j.platform and x.account_key=j.account_key and x.status in ('processing','published','uncertain') and x.claimed_at > p_now-interval '24 hours' and x.claimed_at <= p_now and (case when j.kind='reply' then x.kind='reply' else x.kind in ('post','video') end);
    if n >= (case when j.kind='reply' then 5 else 2 end) then
      update public.crm_social_jobs set scheduled_at=p_now+interval '1 hour',error_code='daily_limit' where id=j.id;
      return;
    end if;
  end if;
  return query update public.crm_social_jobs set status='processing',claimed_at=p_now,error_code=null where id=j.id and status='queued' returning *;
end;
$$;
revoke all on function public.crm_social_claim(timestamptz, text[], text[]) from public, anon, authenticated;
grant execute on function public.crm_social_claim(timestamptz, text[], text[]) to service_role;

-- A watchdog only marks stuck claims as uncertain; it does not requeue them.
create or replace function public.crm_social_mark_uncertain(p_before timestamptz)
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare changed integer;
begin
 if p_before is null or p_before > now()-interval '5 minutes' then raise exception 'invalid threshold'; end if;
 update public.crm_social_jobs set status='uncertain', error_code='worker_interrupted', finished_at=now() where status='processing' and claimed_at < p_before;
 get diagnostics changed = row_count;
 return changed;
end; $$;
revoke all on function public.crm_social_mark_uncertain(timestamptz) from public, anon, authenticated;
grant execute on function public.crm_social_mark_uncertain(timestamptz) to service_role;

-- Tokens are AES-GCM encrypted by the application before storage.
create table if not exists public.crm_social_accounts (
 id uuid primary key default gen_random_uuid(),
 owner_tg bigint not null,
 platform text not null check (platform in ('threads','instagram','youtube','vk','rutube')),
 account_key text not null check (length(account_key) between 1 and 150),
 remote_id text not null check (length(remote_id) between 1 and 150),
 username text not null default '' check (length(username) <= 150),
 token_box text not null check (length(token_box) <= 30000),
 token_expires_at timestamptz,
 connected_at timestamptz not null default now(),
 unique (owner_tg,platform,account_key)
);
alter table public.crm_social_accounts enable row level security;
revoke all on public.crm_social_accounts from public, anon, authenticated;
grant select, insert, update, delete on public.crm_social_accounts to service_role;

create table if not exists public.crm_social_oauth_states (
 state_hash text primary key check (state_hash ~ '^[a-f0-9]{64}$'),
 owner_tg bigint not null,
 platform text not null check (platform in ('threads','instagram','youtube','vk','rutube')),
 expires_at timestamptz not null,
 used_at timestamptz,
 created_at timestamptz not null default now()
);
alter table public.crm_social_oauth_states enable row level security;
revoke all on public.crm_social_oauth_states from public, anon, authenticated;
grant select, insert, update, delete on public.crm_social_oauth_states to service_role;

-- Private intake metadata; the video itself remains with Telegram until used.
create table if not exists public.crm_social_media (
 id uuid primary key default gen_random_uuid(),
 owner_tg bigint not null,
 source_chat_id bigint not null,
 source_message_id bigint not null,
 telegram_file_id text not null check (length(telegram_file_id) between 1 and 1024),
 mime_type text not null check (mime_type ~ '^video/[a-zA-Z0-9.+-]{1,60}$'),
 file_size bigint not null check (file_size > 0 and file_size <= 20971520),
 caption text not null default '' check (length(caption) <= 5000),
 created_at timestamptz not null default now(),
 unique (owner_tg, source_chat_id, source_message_id)
);
alter table public.crm_social_media enable row level security;
revoke all on public.crm_social_media from public, anon, authenticated;
grant select, insert, update, delete on public.crm_social_media to service_role;

-- Autonomous distribution is disabled until the owner explicitly enables it.
create table if not exists public.crm_social_settings (
 owner_tg bigint primary key,
 youtube_enabled boolean not null default false,
 updated_at timestamptz not null default now()
);
alter table public.crm_social_settings enable row level security;
revoke all on public.crm_social_settings from public, anon, authenticated;
grant select, insert, update, delete on public.crm_social_settings to service_role;
create unique index if not exists crm_social_video_no_duplicate on public.crm_social_jobs(owner_tg,platform,account_key,media_key)
 where kind='video' and status in ('queued','processing','published','uncertain');

alter table public.crm_social_jobs add column if not exists poll_count integer not null default 0 check (poll_count >= 0);
alter table public.crm_social_settings add column if not exists instagram_enabled boolean not null default false;

-- Opt-in only. Each claim advances next_run_at atomically, preventing concurrent scans.
create table if not exists public.crm_threads_autopilot (
 owner_tg bigint primary key,
 enabled boolean not null default false,
 next_run_at timestamptz not null default now(),
 keywords text[] not null default array['вайбкодинг','поиск клиентов','разработка сайтов'],
 last_error text,
 updated_at timestamptz not null default now(),
 check (cardinality(keywords) between 1 and 6)
);
alter table public.crm_threads_autopilot enable row level security;
revoke all on public.crm_threads_autopilot from public, anon, authenticated;
grant select, insert, update, delete on public.crm_threads_autopilot to service_role;
create or replace function public.crm_threads_autopilot_claim(p_now timestamptz default now())
returns setof public.crm_threads_autopilot language plpgsql security definer set search_path=public,pg_temp as $$
declare target bigint;
begin
 select owner_tg into target from public.crm_threads_autopilot where enabled and next_run_at<=p_now order by next_run_at,owner_tg for update skip locked limit 1;
 if not found then return; end if;
 return query update public.crm_threads_autopilot set next_run_at=p_now+interval '4 hours',updated_at=p_now where owner_tg=target and enabled returning *;
end; $$;
revoke all on function public.crm_threads_autopilot_claim(timestamptz) from public,anon,authenticated;
grant execute on function public.crm_threads_autopilot_claim(timestamptz) to service_role;
create unique index if not exists crm_social_reply_no_duplicate on public.crm_social_jobs(owner_tg,platform,account_key,target_id)
 where kind='reply' and status in ('queued','processing','published','uncertain');

-- Pausing clears future AI actions; an already processing action may complete.
create or replace function public.crm_threads_autopilot_set(p_owner_tg bigint,p_enabled boolean)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if p_owner_tg is null or p_owner_tg <= 0 or p_enabled is null then raise exception 'invalid settings'; end if;
 insert into public.crm_threads_autopilot(owner_tg,enabled,next_run_at,updated_at) values(p_owner_tg,p_enabled,now(),now())
 on conflict(owner_tg) do update set enabled=excluded.enabled, next_run_at=case when excluded.enabled then now() else crm_threads_autopilot.next_run_at end,updated_at=now();
 if not p_enabled then
  update public.crm_social_jobs set status='cancelled',error_code='autopilot_paused',finished_at=now()
   where owner_tg=p_owner_tg and platform='threads' and generated=true and status='queued';
 end if;
end; $$;
revoke all on function public.crm_threads_autopilot_set(bigint,boolean) from public,anon,authenticated;
grant execute on function public.crm_threads_autopilot_set(bigint,boolean) to service_role;

alter table public.crm_social_settings add column if not exists threads_enabled boolean not null default false;

-- Prevent an AI request already in flight from re-enqueueing after the owner pauses.
create or replace function public.crm_threads_autopilot_enqueue(p_job jsonb)
returns setof public.crm_social_jobs language plpgsql security definer set search_path=public,pg_temp as $$
declare allowed boolean; owner_id bigint;
begin
 owner_id := (p_job->>'owner_tg')::bigint;
 if owner_id is null or owner_id <= 0 or p_job->>'platform' <> 'threads' or p_job->>'kind' not in ('post','reply') or coalesce((p_job->>'generated')::boolean,false) <> true then raise exception 'invalid action'; end if;
 select enabled into allowed from public.crm_threads_autopilot where owner_tg=owner_id for update;
 if not coalesce(allowed,false) then return; end if;
 return query insert into public.crm_social_jobs(request_id,owner_tg,platform,account_key,kind,body,generated,target_id,target_author,target_created_at)
 values((p_job->>'request_id')::uuid,owner_id,'threads',p_job->>'account_key',p_job->>'kind',p_job->>'body',true,p_job->>'target_id',p_job->>'target_author',(p_job->>'target_created_at')::timestamptz)
 returning *;
end; $$;
revoke all on function public.crm_threads_autopilot_enqueue(jsonb) from public,anon,authenticated;
grant execute on function public.crm_threads_autopilot_enqueue(jsonb) to service_role;

-- Enqueue all opted-in destinations in one transaction, or none at all.
-- Only the service role calls this function, after owner authentication.
create or replace function public.crm_social_enqueue_video(p_owner_tg bigint,p_media_id uuid)
returns setof public.crm_social_jobs language plpgsql security definer set search_path=public,pg_temp as $$
declare m public.crm_social_media%rowtype; s public.crm_social_settings%rowtype; p text; destinations text[] := array[]::text[];
begin
 if p_owner_tg is null or p_owner_tg<=0 or p_media_id is null then raise exception 'invalid_video'; end if;
 select * into m from public.crm_social_media where id=p_media_id and owner_tg=p_owner_tg;
 if not found then raise exception 'invalid_video'; end if;
 select * into s from public.crm_social_settings where owner_tg=p_owner_tg;
 if not found then return; end if;
 if s.youtube_enabled then destinations:=array_append(destinations,'youtube'); end if;
 if s.instagram_enabled then destinations:=array_append(destinations,'instagram'); end if;
 if cardinality(destinations)=0 then return; end if;
 if length(btrim(m.caption))=0 then raise exception 'empty_caption'; end if;
 foreach p in array destinations loop
  if not exists(select 1 from public.crm_social_accounts a where a.owner_tg=p_owner_tg and a.platform=p and a.account_key='main') then raise exception 'missing_account:%',p; end if;
 end loop;
 foreach p in array destinations loop
  insert into public.crm_social_jobs(request_id,owner_tg,platform,account_key,kind,body,media_key)
   values(m.id,p_owner_tg,p,'main','video',m.caption,m.id::text)
   on conflict(request_id,platform,account_key) do nothing;
 end loop;
 return query select j.* from public.crm_social_jobs j where j.request_id=m.id and j.owner_tg=p_owner_tg and j.platform=any(destinations) and j.account_key='main' order by j.platform;
end; $$;
revoke all on function public.crm_social_enqueue_video(bigint,uuid) from public,anon,authenticated;
grant execute on function public.crm_social_enqueue_video(bigint,uuid) to service_role;


-- Browser destinations and login tickets for VK / Rutube cloud Chrome sessions.
alter table public.crm_social_settings add column if not exists vk_enabled boolean not null default false;
alter table public.crm_social_settings add column if not exists rutube_enabled boolean not null default false;

create table if not exists public.crm_social_browser_logins (
  id uuid primary key default gen_random_uuid(),
  owner_tg bigint not null,
  platform text not null check (platform in ('vk','rutube')),
  status text not null default 'pending' check (status in ('pending','awaiting_2fa','awaiting_captcha','processing','connected','failed','cancelled')),
  credential_box text check (credential_box is null or length(credential_box) <= 30000),
  code_box text check (code_box is null or length(code_box) <= 30000),
  storage_box text check (storage_box is null or length(storage_box) <= 30000),
  error_code text check (error_code is null or length(error_code) <= 150),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  expires_at timestamptz not null
);
-- Browser handoff also supports Instagram and Threads. Existing installs have
-- the original VK/Rutube-only check, so replace it safely.
alter table public.crm_social_browser_logins drop constraint if exists crm_social_browser_logins_platform_check;
alter table public.crm_social_browser_logins add constraint crm_social_browser_logins_platform_check check (platform in ('instagram','threads','vk','rutube'));
create index if not exists crm_social_browser_logins_pending on public.crm_social_browser_logins (status, created_at) where status in ('pending','awaiting_2fa','processing');
alter table public.crm_social_browser_logins enable row level security;
revoke all on public.crm_social_browser_logins from public, anon, authenticated;
grant select, insert, update, delete on public.crm_social_browser_logins to service_role;

create or replace function public.crm_social_browser_login_claim(p_now timestamptz default now())
returns setof public.crm_social_browser_logins language plpgsql security definer set search_path=public,pg_temp as $$
declare target uuid;
begin
  update public.crm_social_browser_logins set status='failed', error_code='expired', updated_at=p_now
   where status in ('pending','awaiting_2fa','awaiting_captcha','processing') and expires_at < p_now;
  select id into target from public.crm_social_browser_logins
   where status in ('pending','awaiting_2fa') and expires_at >= p_now
   order by created_at for update skip locked limit 1;
  if not found then return; end if;
  return query update public.crm_social_browser_logins set status='processing', updated_at=p_now where id=target returning *;
end; $$;
revoke all on function public.crm_social_browser_login_claim(timestamptz) from public,anon,authenticated;
grant execute on function public.crm_social_browser_login_claim(timestamptz) to service_role;

-- Re-create enqueue to include optional VK/Rutube destinations without Threads video.
create or replace function public.crm_social_enqueue_video(p_owner_tg bigint,p_media_id uuid)
returns setof public.crm_social_jobs language plpgsql security definer set search_path=public,pg_temp as $$
declare m public.crm_social_media%rowtype; s public.crm_social_settings%rowtype; p text; destinations text[] := array[]::text[];
begin
 if p_owner_tg is null or p_owner_tg<=0 or p_media_id is null then raise exception 'invalid_video'; end if;
 select * into m from public.crm_social_media where id=p_media_id and owner_tg=p_owner_tg;
 if not found then raise exception 'invalid_video'; end if;
 select * into s from public.crm_social_settings where owner_tg=p_owner_tg;
 if not found then return; end if;
 if s.youtube_enabled then destinations:=array_append(destinations,'youtube'); end if;
 if s.instagram_enabled then destinations:=array_append(destinations,'instagram'); end if;
 if s.vk_enabled then destinations:=array_append(destinations,'vk'); end if;
 if s.rutube_enabled then destinations:=array_append(destinations,'rutube'); end if;
 if cardinality(destinations)=0 then return; end if;
 if length(btrim(m.caption))=0 then raise exception 'empty_caption'; end if;
 foreach p in array destinations loop
  if not exists(select 1 from public.crm_social_accounts a where a.owner_tg=p_owner_tg and a.platform=p and a.account_key='main') then raise exception 'missing_account:%',p; end if;
 end loop;
 foreach p in array destinations loop
  insert into public.crm_social_jobs(request_id,owner_tg,platform,account_key,kind,body,media_key)
   values(m.id,p_owner_tg,p,'main','video',m.caption,m.id::text)
   on conflict(request_id,platform,account_key) do nothing;
 end loop;
 return query select j.* from public.crm_social_jobs j where j.request_id=m.id and j.owner_tg=p_owner_tg and j.platform=any(destinations) and j.account_key='main' order by j.platform;
end; $$;
revoke all on function public.crm_social_enqueue_video(bigint,uuid) from public,anon,authenticated;
grant execute on function public.crm_social_enqueue_video(bigint,uuid) to service_role;
