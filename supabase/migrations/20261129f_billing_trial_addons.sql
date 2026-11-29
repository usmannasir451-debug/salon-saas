-- ============================================================================
-- SnipForce billing v2  (2026-11-29)
--   1. 7-day free trial (card required, run by Stripe)
--   2. Add-ons: extra locations AND extra staff, priced per plan in /admin
--   3. "Talk to sales" plans (Growth) with calculator thresholds
--   4. Subscription bookkeeping: add-on quantities, one trial per business,
--      refunds on invoices, open-invoice link for failed payments
--   5. Account access exposes whether a Stripe subscription exists (grace period
--      while Stripe turns a finished trial into a paid subscription)
-- Safe to run more than once. Existing customers keep their plan, price and trial.
-- ============================================================================

-- ─── 1. Plans: add-ons, contact-sales, calculator thresholds, 7-day trial ───
alter table public.plans add column if not exists extra_staff_allowed boolean not null default false;
alter table public.plans add column if not exists contact_sales boolean not null default false;
alter table public.plans add column if not exists recommend_min_branches int;  -- calculator: suggest this plan from N locations
alter table public.plans add column if not exists recommend_min_staff int;     -- … or from N staff
alter table public.plans alter column trial_days set default 7;
update public.plans set trial_days = 7 where trial_days = 14;

alter table public.plan_prices drop constraint if exists plan_prices_kind_check;
alter table public.plan_prices add constraint plan_prices_kind_check check (kind in ('base', 'extra_branch', 'extra_staff'));

-- Studio: 1 location + 12 staff included; extra staff $9/mo (same 10% / 20% discounts as the plan)
update public.plans
   set extra_staff_allowed = true,
       features = '["1 location included (+$39/mo per extra location)","12 staff included (+$9/mo per extra staff)","Everything in Solo","Memberships & packages","Inventory, expenses & payroll","P&L, sales and staff performance reports","Priority support"]'::jsonb
 where id = 'studio' and not extra_staff_allowed;

insert into public.plan_prices (plan_id, kind, currency, interval_months, amount_cents) values
 ('studio', 'extra_staff', 'usd', 1, 900), ('studio', 'extra_staff', 'usd', 6, 4860), ('studio', 'extra_staff', 'usd', 12, 8640)
on conflict (plan_id, kind, currency, interval_months) do nothing;

-- Growth: custom pricing through sales; recommended from 3 locations or more than 30 staff
update public.plans
   set contact_sales = true,
       recommend_min_branches = coalesce(recommend_min_branches, 3),
       recommend_min_staff = coalesce(recommend_min_staff, 31),
       tagline = coalesce(nullif(tagline, ''), 'For multi-location businesses'),
       features = '["3+ locations, priced for your group","Staff capacity sized to your team","Everything in Studio","Location-level permissions & reporting","Regional manager role","Dedicated onboarding & migration help"]'::jsonb
 where id = 'growth' and not contact_sales;

-- 'unpaid' = Stripe's retries are exhausted: the account goes to the billing page
alter table public.profiles drop constraint if exists profiles_subscription_status_check;
alter table public.profiles add constraint profiles_subscription_status_check
  check (subscription_status in ('active', 'trialing', 'past_due', 'unpaid', 'canceled', 'incomplete', 'suspended'));

-- ─── 2. Subscriptions: add-on quantities, trial tracking ────────────────────
alter table public.subscriptions add column if not exists extra_staff int not null default 0;
alter table public.subscriptions add column if not exists trial_used boolean not null default false;
alter table public.subscriptions add column if not exists latest_invoice_url text;   -- open invoice to pay after a failed payment
update public.subscriptions set trial_used = true where trial_end is not null and not trial_used;

alter table public.billing_invoices add column if not exists amount_refunded_cents int not null default 0;

-- ─── 3. Small key/value store for billing configuration (portal config id) ──
create table if not exists public.billing_config (
  key        text primary key,
  value      text not null,
  updated_at timestamptz not null default now()
);
alter table public.billing_config enable row level security;
-- service role only: no policies
grant select, insert, update, delete on public.billing_config to service_role;

-- ─── 4. New profiles start with a 7-day window (Stripe runs the real trial) ─
alter table public.profiles alter column trial_ends_at set default (now() + interval '7 days');

create or replace function public.protect_profile_columns()
returns trigger
language plpgsql
as $$
begin
  if public.is_service_role() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.subscription_status := 'trialing';
    new.billing_mode        := 'stripe';
    new.plan_id             := null;
    new.max_branches        := 1;
    new.max_staff           := 3;
    new.trial_ends_at       := now() + interval '7 days';
    new.last_set_password   := null;
    return new;
  end if;

  new.subscription_status := old.subscription_status;
  new.billing_mode        := old.billing_mode;
  new.plan_id             := old.plan_id;
  new.trial_ends_at       := old.trial_ends_at;
  new.max_branches        := old.max_branches;
  new.max_staff           := old.max_staff;
  new.enabled_modules     := old.enabled_modules;
  new.last_set_password   := null;
  new.email               := old.email;
  return new;
end;
$$;

-- ─── 5. Account access: does a Stripe subscription exist? ───────────────────
drop function if exists public.get_account_access();
create function public.get_account_access()
returns table (
  owner_id uuid,
  is_owner boolean,
  subscription_status text,
  billing_mode text,
  trial_ends_at timestamptz,
  onboarding_completed_at timestamptz,
  plan_id text,
  has_subscription boolean
)
language sql stable security definer
set search_path = public
as $$
  select p.id,
         p.id = auth.uid(),
         p.subscription_status,
         p.billing_mode,
         p.trial_ends_at,
         p.onboarding_completed_at,
         p.plan_id,
         exists (select 1 from public.subscriptions s
                  where s.owner_id = p.id and s.stripe_subscription_id is not null
                    and s.status in ('trialing', 'active', 'past_due'))
    from public.profiles p
   where p.id = public.get_effective_owner_id()
$$;

grant execute on function public.get_account_access() to authenticated;
