-- ============================================================
-- CRM Team Bot — схема Supabase (общий проект с frccd)
-- Выполнить в Supabase → SQL Editor → Run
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

-- Тарифы подписок (цены и суммы меняются — правится здесь или в мини-аппе)
create table if not exists plans (
  id            bigint generated always as identity primary key,
  name          text not null,
  price         numeric not null default 0,      -- цена подписки, ₽
  piggy_amount  numeric not null default 0,      -- сколько уходит в копилку с каждой продажи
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

-- Банк: общий учёт доходов и расходов (копилка — часть банка: type='piggy_in'/'piggy_out')
create table if not exists bank_tx (
  id          bigint generated always as identity primary key,
  type        text not null check (type in ('income','expense','piggy_in','piggy_out')),
  amount      numeric not null,
  title       text not null default '',
  member_tg   bigint,                            -- для расхода: у кого вычесть из выплаты (null = из банка/копилки)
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
  needs_report  boolean not null default true,  -- нужен ли отчёт владельцу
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

-- Настройки (ключ-значение)
create table if not exists settings (
  key   text primary key,
  value jsonb not null default '{}'
);

insert into settings (key, value) values
  ('weekly_cron', '{"day": 0, "hour": 20}'),
  ('notify_new_sale', '{"enabled": true}')
on conflict (key) do nothing;

-- Начальные тарифы (правьте под себя, цены — пример)
insert into plans (name, price, piggy_amount, sort) values
  ('Подписка Start',   990,  100, 1),
  ('Подписка Pro',     1990, 200, 2),
  ('Подписка Premium', 3150, 300, 3)
on conflict do nothing;

-- Индексы
create index if not exists idx_sales_created_at on sales(created_at desc);
create index if not exists idx_bank_tx_created_at on bank_tx(created_at desc);
create index if not exists idx_tasks_assignee on tasks(assignee_tg, status);
create index if not exists idx_payouts_period on payouts(period_end desc);
