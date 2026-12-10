-- ============================================================================
-- Every feature on every plan (December 2026)
--
-- Plans now differ only by size (locations, staff) and level of support:
--   * every plan's module list becomes the full list
--   * accounts whose feature list simply came from their plan (or from an
--     old default) get NULL = everything; lists an admin customised by hand
--     are left alone
--   * Solo can add extra staff ($9/mo each, like Studio), so a growing salon
--     doesn't have to jump plans for one more stylist
--   * pricing-page bullets are rewritten only where they still hold the
--     original text (anything edited in /admin is kept)
--
-- Safe to run more than once.
-- ============================================================================

do $$
declare
  v_all jsonb := '["dashboard","appointments","calendar","walkin","services","staff","clients","reviews","settings","team_members","branches","booking","memberships","inventory","expenses","payroll","attendance","reports_pnl","performance"]'::jsonb;
begin
  -- 1. Accounts whose module list is just a plan's list or an old default → all features
  update public.profiles p
     set enabled_modules = null
   where p.enabled_modules is not null
     and (
       exists (select 1 from public.plans pl
                where pl.modules @> p.enabled_modules and p.enabled_modules @> pl.modules)
       or p.enabled_modules @> v_all  -- already has everything
       or (p.enabled_modules @> '["dashboard","appointments","calendar","walkin","services","staff","clients","inventory","expenses","payroll","attendance","reports_pnl","reviews","performance","branches","team_members","settings"]'::jsonb
           and jsonb_array_length(p.enabled_modules) <= 18
           and '["dashboard","appointments","calendar","walkin","services","staff","clients","inventory","expenses","payroll","attendance","reports_pnl","reviews","performance","branches","team_members","settings","memberships"]'::jsonb @> p.enabled_modules)
     );

  -- 2. Every plan includes every module
  update public.plans set modules = v_all, updated_at = now()
   where not (modules @> v_all);
end $$;

-- New accounts: no module list = everything; new plans: every module
alter table public.profiles alter column enabled_modules set default null;
alter table public.plans alter column modules set default '["dashboard","appointments","calendar","walkin","services","staff","clients","reviews","settings","team_members","branches","booking","memberships","inventory","expenses","payroll","attendance","reports_pnl","performance"]'::jsonb;

-- 3. Solo: extra staff allowed, same price as Studio
update public.plans set extra_staff_allowed = true, updated_at = now()
 where id = 'solo' and not extra_staff_allowed;

insert into public.plan_prices (plan_id, kind, currency, interval_months, amount_cents, is_active)
select 'solo', 'extra_staff', s.currency, s.interval_months, s.amount_cents, true
  from public.plan_prices s
 where s.plan_id = 'studio' and s.kind = 'extra_staff' and s.is_active
   and exists (select 1 from public.plans where id = 'solo')
   and not exists (select 1 from public.plan_prices x
                    where x.plan_id = 'solo' and x.kind = 'extra_staff'
                      and x.currency = s.currency and x.interval_months = s.interval_months);

-- 4. Pricing-page text (only where it is still the original)
update public.plans set
  features = '["1 location","3 staff included","Every SnipForce feature","Email support"]'::jsonb,
  description = 'Every feature, sized for a one-chair business or small studio.',
  updated_at = now()
 where id = 'solo'
   and features = '["1 location", "Up to 3 staff", "Calendar, appointments & walk-ins", "Online booking page", "Point of sale & receipts", "Client profiles & loyalty", "Email support"]'::jsonb;

update public.plans set
  features = '["1 location included","12 staff included","Every SnipForce feature","Priority support"]'::jsonb,
  description = 'Every feature, sized for a busy single location.',
  updated_at = now()
 where id = 'studio'
   and features = '["1 location included (+$39/mo per extra location)", "12 staff included (+$9/mo per extra staff)", "Everything in Solo", "Memberships & packages", "Inventory, expenses & payroll", "P&L, sales and staff performance reports", "Priority support"]'::jsonb;

update public.plans set
  features = '["3+ locations, priced for your group","Staff capacity sized to your team","Every SnipForce feature","Priority support","Onboarding call and data import"]'::jsonb,
  updated_at = now()
 where id = 'growth'
   and features = '["3+ locations, priced for your group", "Staff capacity sized to your team", "Everything in Studio", "Location-level permissions & reporting", "Regional manager role", "Dedicated onboarding & migration help"]'::jsonb;
