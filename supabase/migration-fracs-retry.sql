alter table public.crm_payment_events add column if not exists attempts int not null default 0;
alter table public.crm_payment_events add column if not exists next_attempt timestamptz not null default now();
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

