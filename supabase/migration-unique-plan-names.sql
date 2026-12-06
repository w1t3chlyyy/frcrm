-- Applied to the connected production Supabase. Do not delete rows referenced by sales.
-- Deactivate the zero-piggy duplicate only when the expected configured Pro exists.
update public.plans p set is_active=false
where p.is_active and p.name='PRO' and p.piggy_amount=0
  and exists (select 1 from public.plans q where q.is_active and q.name='Pro' and q.piggy_amount=200);
create unique index if not exists crm_plans_active_name_unique
  on public.plans (lower(btrim(name))) where is_active;
