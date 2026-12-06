-- Only sales already registered in CRM; sums are gross, not profit.
create or replace function public.crm_project_revenue()
returns jsonb language sql stable security definer set search_path = pg_catalog, public as $$
  select jsonb_build_object(
    'all_time', coalesce(sum(amount),0),
    'month', coalesce(sum(amount) filter (where created_at >= (date_trunc('month', now() at time zone 'Europe/Moscow') at time zone 'Europe/Moscow') and created_at < (date_trunc('month', now() at time zone 'Europe/Moscow') + interval '1 month') at time zone 'Europe/Moscow'),0)
  ) from public.sales;
$$;
revoke all on function public.crm_project_revenue() from public, anon, authenticated;
grant execute on function public.crm_project_revenue() to service_role;

create table if not exists public.crm_content_examples (
  source text not null,
  message_id bigint not null,
  body text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now(),
  primary key (source, message_id)
);
alter table public.crm_content_examples enable row level security;
revoke all on public.crm_content_examples from public, anon, authenticated;
grant select, insert, update, delete on public.crm_content_examples to service_role;
