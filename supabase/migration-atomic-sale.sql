-- Apply in Supabase SQL Editor before deploying this version.
-- One PostgreSQL transaction prevents a sale without its bank entries.
create or replace function public.crm_record_sale(
  p_plan_id bigint, p_plan_name text, p_buyer text, p_amount numeric,
  p_piggy numeric, p_profits jsonb, p_source text, p_created_by bigint
) returns jsonb language plpgsql security invoker set search_path = public as $$
declare v_sale public.sales;
begin
  if p_amount <= 0 or p_piggy < 0 or p_piggy > p_amount then
    raise exception 'Invalid sale amounts';
  end if;
  insert into public.sales(plan_id, plan_name, buyer_name, amount, piggy_amount, member_profits, source, created_by)
  values (p_plan_id, p_plan_name, p_buyer, p_amount, p_piggy, p_profits, p_source, p_created_by)
  returning * into v_sale;
  insert into public.bank_tx(type, amount, title, sale_id, created_by) values
    ('income', p_amount, 'Подписка ' || p_plan_name || ' — ' || p_buyer, v_sale.id, p_created_by),
    ('piggy_in', p_piggy, 'Копилка: вычет с подписки ' || p_plan_name || ' — ' || p_buyer, v_sale.id, p_created_by);
  return to_jsonb(v_sale);
end $$;
revoke all on function public.crm_record_sale(bigint,text,text,numeric,numeric,jsonb,text,bigint) from public, anon, authenticated;
grant execute on function public.crm_record_sale(bigint,text,text,numeric,numeric,jsonb,text,bigint) to service_role;
