-- Transactional, owner-confirmed piggy deposits; no historical ledger changes.
create table if not exists public.crm_ai_piggy_operations (
  nonce text primary key,
  owner_tg bigint not null,
  amount numeric(14,2) not null,
  source text not null check (source = 'external'),
  piggy_tx_id bigint not null references public.bank_tx(id),
  income_tx_id bigint references public.bank_tx(id),
  created_at timestamptz not null default now()
);
alter table public.crm_ai_piggy_operations enable row level security;
revoke all on table public.crm_ai_piggy_operations from public, anon, authenticated;
grant select,insert on table public.crm_ai_piggy_operations to service_role;
create or replace function public.crm_ai_piggy_deposit(p_nonce text,p_owner_tg bigint,p_amount numeric,p_source text)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare op public.crm_ai_piggy_operations; income_id bigint; piggy_id bigint;
begin
  if p_nonce is null or p_nonce !~ '^[0-9a-f]{16}$' or p_amount is null or p_amount <= 0 or p_amount > 999999999999.99 or p_amount <> round(p_amount,2) or p_source <> 'external' or p_source is null then raise exception 'Некорректные параметры операции'; end if;
  if not exists(select 1 from public.members where tg_id=p_owner_tg and is_active and role='owner') then raise exception 'Доступно только активному владельцу'; end if;
  perform pg_advisory_xact_lock(hashtext('crm_ai_piggy_deposit'),hashtext(p_nonce));
  select * into op from public.crm_ai_piggy_operations where nonce=p_nonce;
  if found then
    if op.owner_tg<>p_owner_tg or op.amount<>p_amount or op.source<>p_source then raise exception 'Конфликт идентификатора операции'; end if;
    return jsonb_build_object('status','already_recorded','piggy_tx_id',op.piggy_tx_id);
  end if;
  insert into public.bank_tx(type,amount,title,created_by) values ('income',p_amount,'Внешнее пополнение для копилки',p_owner_tg) returning id into income_id;
  insert into public.bank_tx(type,amount,title,created_by) values ('piggy_in',p_amount,'Пополнение копилки через AI',p_owner_tg) returning id into piggy_id;
  insert into public.crm_ai_piggy_operations(nonce,owner_tg,amount,source,piggy_tx_id,income_tx_id) values(p_nonce,p_owner_tg,p_amount,p_source,piggy_id,income_id);
  return jsonb_build_object('status','recorded','piggy_tx_id',piggy_id);
end $$;
revoke all on function public.crm_ai_piggy_deposit(text,bigint,numeric,text) from public,anon,authenticated;
grant execute on function public.crm_ai_piggy_deposit(text,bigint,numeric,text) to service_role;
