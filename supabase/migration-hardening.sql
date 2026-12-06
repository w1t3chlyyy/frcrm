-- Already applied to the connected project. Safe to apply to a new deployment.
revoke truncate, references, trigger on table public.members, public.plans, public.sales,
  public.bank_tx, public.tasks, public.payouts, public.crm_settings from anon, authenticated;
create unique index if not exists crm_payout_member_period_unique
  on public.payouts(member_tg, period_start, period_end);
