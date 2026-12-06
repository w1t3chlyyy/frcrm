-- ============================================================
-- CRM Team Bot — схема Supabase v2 (общий проект с frccd)
--
-- Проверено под существующие таблицы проекта frccd
-- (users, payments, cards, demos, ai_tokens, ai_usage,
--  app_settings, login_tokens, rate_limits, searches, trial_usage):
-- ни одной коллизии имён. Таблицы frccd не трогаем.
--
-- Отличия от v1:
--   • settings → crm_settings (чтобы не путать с app_settings frccd)
--   • тарифы в сеянде названы Start / Pro / Premium — как в app_settings,
--     чтобы синхронизация обновляла их, а не создавала дубли
--   • источник цен сразу настроен: app_settings → plans
--   • на всех CRM-таблицах включён RLS: анонимные ключи не имеют доступа,
--     бот работает через service_role (RLS обходит)
--
-- Запускать целиком: Supabase → SQL Editor → вставить → Run
-- ============================================================

-- Участники команды
create table if not exists members (
  id            bigint generated always as identity primary key,
  tg_id         bigint not null unique,
  name          text not null default '',
  username      text not null default '',
  role          text not null default 'member' check (role in ('owner','member')),
  share         numeric not null default 0,      -- % от остатка после копилки (сумма всех = 100)
  bank_details  text not null default '',        -- реквизиты для выплат
  is_active     boolean not null default true,
  joined_at     timestamptz not null default now()
);

-- Тарифы CRM (цены автоматически подтягиваются из app_settings → plans;
-- piggy_amount — вычет в копилку, задаётся здесь, в тарифах frccd его нет)
create table if not exists plans (
  id            bigint generated always as identity primary key,
  name          text not null,
  price         numeric not null default 0,
  piggy_amount  numeric not null default 0,
  is_active     boolean not null default true,
  sort          int not null default 0,
  created_at    timestamptz not null default now()
);

-- Продажи подписок
create table if not exists sales (
  id             bigint generated always as identity primary key,
  plan_id        bigint references plans(id),
  plan_name      text not null default '',
  buyer_name     text not null default '',      -- кто купил подписку
  amount         numeric not null,              -- цена продажи на момент покупки
  piggy_amount   numeric not null default 0,    -- из них в копилку
  member_profits jsonb not null default '[]',   -- [{tg_id, name, amount}] начисления каждому
  source         text not null default 'bot' check (source in ('bot','miniapp','frccd')),
  created_by     bigint,                        -- кто зафиксировал (tg_id)
  created_at     timestamptz not null default now()
);

-- Банк: общий учёт доходов и расходов (копилка — часть банка: piggy_in/piggy_out)
create table if not exists bank_tx (
  id          bigint generated always as identity primary key,
  type        text not null check (type in ('income','expense','piggy_in','piggy_out')),
  amount      numeric not null,
  title       text not null default '',
  member_tg   bigint,                            -- расход: у кого вычесть из выплаты (null = общий)
  sale_id     bigint references sales(id),
  created_by  bigint,
  created_at  timestamptz not null default now()
);

-- Задачи на день (создаёт владелец)
create table if not exists tasks (
  id            bigint generated always as identity primary key,
  title         text not null,
  details       text not null default '',
  assignee_tg   bigint references members(tg_id),
  deadline      timestamptz,
  needs_report  boolean not null default true,
  status        text not null default 'open' check (status in ('open','reported','done')),
  report_text   text not null default '',
  reported_at   timestamptz,
  created_by    bigint,
  created_at    timestamptz not null default now()
);

-- Выплаты (недельные начисления, фиксируются cron'ом в воскресенье)
create table if not exists payouts (
  id            bigint generated always as identity primary key,
  member_tg     bigint not null references members(tg_id),
  amount        numeric not null,
  period_start  date not null,
  period_end    date not null,
  status        text not null default 'pending' check (status in ('pending','paid')),
  bank_details  text not null default '',
  paid_at       timestamptz,
  created_at    timestamptz not null default now()
);

-- Настройки CRM (ключ-значение; отдельно от app_settings проекта frccd)
create table if not exists crm_settings (
  key   text primary key,
  value jsonb not null default '{}'
);

-- Тарифы: стартовые названия совпадают с frccd (app_settings → plans),
-- цены подхватятся при первом открытии CRM. piggy_amount — вычет в копилку.
insert into plans (name, price, piggy_amount, sort)
select seed.name, seed.price, seed.piggy_amount, seed.sort
from (values ('Start',990,100,1), ('Pro',1990,200,2), ('Premium',3150,300,3)) as seed(name,price,piggy_amount,sort)
where not exists (select 1 from plans where lower(btrim(plans.name)) = lower(btrim(seed.name)));

-- Источник цен уже настроен на тарифы frccd
insert into crm_settings (key, value) values
  ('plans_source', '{"table": "app_settings"}')
on conflict (key) do nothing;

-- Индексы
create index if not exists idx_sales_created_at on sales(created_at desc);
create index if not exists idx_bank_tx_created_at on bank_tx(created_at desc);
create index if not exists idx_tasks_assignee on tasks(assignee_tg, status);
create index if not exists idx_payouts_period on payouts(period_end desc);

-- Безопасность: доступ только для серверного ключа бота (service_role).
-- RLS без политик = аноним не видит и не меняет данные, боту это не мешает.
alter table members      enable row level security;
alter table plans        enable row level security;
alter table sales        enable row level security;
alter table bank_tx      enable row level security;
alter table tasks        enable row level security;
alter table payouts      enable row level security;
alter table crm_settings enable row level security;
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
