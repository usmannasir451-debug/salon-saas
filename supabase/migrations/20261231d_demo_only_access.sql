-- No more self-serve trial or Stripe billing: customers start with a demo and we set up their account.
-- An account is open unless it has been suspended in the admin panel. Before, an account whose free trial had
-- ended (or whose Stripe payment failed) could not take sales or online bookings and got no reminders.
-- No data is changed: plan, status and trial columns stay as they are, they just no longer lock anyone out.

create or replace function public.account_is_active(p_owner uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select p.subscription_status is distinct from 'suspended' from public.profiles p where p.id = p_owner), false)
$$;

create or replace function public.account_can_sell(p_owner uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select coalesce((select p.subscription_status is distinct from 'suspended' from public.profiles p where p.id = p_owner), false)
$$;

-- the daily Stripe sync job called a page that no longer exists
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'snipforce-billing-sync';
  end if;
end $$;
