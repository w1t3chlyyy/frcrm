-- Additive migration. Do not backfill historical payments or edit existing sales.
-- Deploy CRM consumer before deploying the frccd producer.
create table if not exists public.crm_payment_events (
  payment_id uuid primary key references public.payments(id),
  plan_key text not null,
  amount numeric(14,2) not null check (amount > 0),
  buyer_name text not null,
  occurred_at timestamptz not null,
  sale_id bigint references public.sales(id),
  last_error text,
  attempts int not null default 0,
  next_attempt timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.crm_payment_events enable row level security;
revoke all on table public.crm_payment_events from public, anon, authenticated;
grant select, insert, update, delete on table public.crm_payment_events to service_role;

alter table public.sales add column if not exists source_payment_id uuid;
create unique index if not exists crm_sales_source_payment_unique on public.sales(source_payment_id) where source_payment_id is not null;

create table if not exists public.crm_payment_notifications (
  id bigint generated always as identity primary key,
  payment_id uuid not null references public.crm_payment_events(payment_id),
  member_tg bigint not null,
  attempts int not null default 0,
  next_attempt timestamptz not null default now(),
  sent_at timestamptz,
  last_error text,
  unique(payment_id, member_tg)
);
alter table public.crm_payment_notifications enable row level security;
revoke all on table public.crm_payment_notifications from public, anon, authenticated;
grant select, insert, update, delete on table public.crm_payment_notifications to service_role;
grant usage, select on sequence public.crm_payment_notifications_id_seq to service_role;

-- Called only after a verified provider invoice. Payment claim, subscription and
-- event commit together; provider retries never extend or enqueue the same payment twice.
create or replace function public.fracs_activate_paid_subscription(p_payment_id uuid,p_days integer,p_extend boolean default true)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare p public.payments; u public.users; new_until timestamptz;
begin
  if p_days is null or p_days < 1 or p_days > 3650 then raise exception 'invalid subscription duration'; end if;
  select * into p from public.payments where id=p_payment_id for update;
  if not found then raise exception 'payment not found'; end if;
  if p.status <> 'pending' then return null; end if;
  if p.amount_rub <= 0 then raise exception 'invalid payment amount'; end if;
  select * into u from public.users where id=p.user_id for update;
  if not found then raise exception 'user not found'; end if;
  if p_extend then
    new_until := greatest(coalesce(u.subscription_until,now()),now()) + make_interval(days=>p_days);
    update public.users set subscription_until=new_until,plan_id=p.plan_id where id=u.id returning * into u;
  end if;
  update public.payments set status='succeeded',paid_at=now() where id=p.id returning * into p;
  insert into public.crm_payment_events(payment_id,plan_key,amount,buyer_name,occurred_at)
  values(p.id,p.plan_id,p.amount_rub,coalesce(nullif(u.first_name,''),nullif(u.username,''),'Покупатель'),p.paid_at);
  return to_jsonb(u);
end $$;
revoke all on function public.fracs_activate_paid_subscription(uuid,integer,boolean) from public,anon,authenticated;
grant execute on function public.fracs_activate_paid_subscription(uuid,integer,boolean) to service_role;

-- Atomically record exactly one sale and two ledger entries for an outbox event.
-- Ambiguous plans or invalid shares stay pending for operator correction.
create or replace function public.crm_process_payment_event(p_payment_id uuid)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare ev public.crm_payment_events; plan public.plans; v_sale public.sales;
  matches integer; members jsonb; total numeric; piggy numeric; profit jsonb; owner_tg bigint;
begin
  select * into ev from public.crm_payment_events where payment_id=p_payment_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if ev.sale_id is not null then return jsonb_build_object('status','already_recorded','sale_id',ev.sale_id); end if;
  begin
    select count(*) into matches from public.plans where is_active and lower(trim(name))=lower(trim(ev.plan_key));
    if matches <> 1 then raise exception 'Тариф %: нужно ровно одно активное совпадение (найдено %)',ev.plan_key,matches; end if;
    select * into plan from public.plans where is_active and lower(trim(name))=lower(trim(ev.plan_key));
    piggy := plan.piggy_amount;
    if piggy < 0 or piggy > ev.amount or round(piggy,2) <> piggy then raise exception 'Некорректный вычет в копилку'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('tg_id',tg_id,'name',name,'role',role,'share',share) order by tg_id),'[]'::jsonb), coalesce(sum(share),0), min(tg_id) filter(where role='owner')
      into members,total,owner_tg from public.members where is_active;
    if jsonb_array_length(members)=0 or abs(total-100)>0.001 or exists(select 1 from jsonb_array_elements(members) x where (x->>'share')::numeric < 0) then raise exception 'Настройте доли: сумма активных участников должна быть 100%%'; end if;
    with m as (
      select (x->>'tg_id')::bigint as tg, x->>'name' as name, x->>'role' as role, (x->>'share')::numeric as share
      from jsonb_array_elements(members) x
    ), raw as (
      select *, ((ev.amount-piggy)*100*share/total) as exact from m
    ), rounded as (
      select *, floor(exact) as base, row_number() over(order by exact-floor(exact) desc,tg) as rn,
        (ev.amount-piggy)*100-sum(floor(exact)) over() as extra from raw
    ) select jsonb_agg(jsonb_build_object('tg_id',tg,'name',name,'role',role,'amount',(base + case when rn<=extra then 1 else 0 end)/100) order by tg) into profit from rounded;
    insert into public.sales(plan_id,plan_name,buyer_name,amount,piggy_amount,member_profits,source,created_by,created_at,source_payment_id)
      values(plan.id,plan.name,ev.buyer_name,ev.amount,piggy,profit,'frccd',owner_tg,ev.occurred_at,ev.payment_id) returning * into v_sale;
    insert into public.bank_tx(type,amount,title,sale_id,created_by,created_at) values
      ('income',ev.amount,'Подписка '||plan.name||' — '||ev.buyer_name,v_sale.id,owner_tg,ev.occurred_at),
      ('piggy_in',piggy,'Копилка: вычет с подписки '||plan.name||' — '||ev.buyer_name,v_sale.id,owner_tg,ev.occurred_at);
    insert into public.crm_payment_notifications(payment_id,member_tg)
      select ev.payment_id,(x->>'tg_id')::bigint from jsonb_array_elements(members) x on conflict do nothing;
    update public.crm_payment_events set sale_id=v_sale.id,last_error=null,attempts=attempts+1 where payment_id=ev.payment_id;
    return jsonb_build_object('status','recorded','sale_id',v_sale.id);
  exception when others then
    update public.crm_payment_events set last_error=left(sqlerrm,400),attempts=attempts+1,next_attempt=now()+interval '5 minutes' where payment_id=ev.payment_id;
    return jsonb_build_object('status','pending','error',left(sqlerrm,400));
  end;
end $$;
revoke all on function public.crm_process_payment_event(uuid) from public,anon,authenticated;
grant execute on function public.crm_process_payment_event(uuid) to service_role;

create or replace function public.crm_claim_payment_notifications(p_limit integer default 5)
returns setof public.crm_payment_notifications language plpgsql security invoker set search_path=public as $$
begin
  return query with q as (
    select id from public.crm_payment_notifications where sent_at is null and next_attempt<=now()
    order by id for update skip locked limit least(greatest(coalesce(p_limit,5),1),10)
  ) update public.crm_payment_notifications n set attempts=n.attempts+1,next_attempt=now()+interval '10 minutes'
    from q where n.id=q.id returning n.*;
end $$;
revoke all on function public.crm_claim_payment_notifications(integer) from public,anon,authenticated;
grant execute on function public.crm_claim_payment_notifications(integer) to service_role;
