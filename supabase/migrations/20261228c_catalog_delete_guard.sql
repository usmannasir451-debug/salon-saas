-- ============================================================================
-- Phase 1 audit fix C-4 — stop membership/package deletion from destroying data
-- ----------------------------------------------------------------------------
-- The foreign keys cascade:  membership_plans -> client_memberships -> membership_transactions
--                            packages        -> client_packages    -> membership_transactions
-- so deleting a plan or package silently deleted customers' prepaid balances AND
-- the revenue transactions behind them (which also lowered reported revenue).
--
-- Fix: refuse to delete a plan/package that any customer holds or that has sale
-- history. Owners retire a plan by switching it off (is_active = false), which
-- keeps every balance and record intact. An unused plan can still be deleted.
-- ============================================================================

begin;

create or replace function public.block_plan_delete_in_use()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if exists (select 1 from client_memberships cm where cm.plan_id = old.id) then
    raise exception 'PLAN_IN_USE';
  end if;
  return old;
end $function$;

drop trigger if exists trg_block_plan_delete on public.membership_plans;
create trigger trg_block_plan_delete before delete on public.membership_plans
  for each row execute function public.block_plan_delete_in_use();

create or replace function public.block_package_delete_in_use()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if exists (select 1 from client_packages cp where cp.package_id = old.id) then
    raise exception 'PACKAGE_IN_USE';
  end if;
  return old;
end $function$;

drop trigger if exists trg_block_package_delete on public.packages;
create trigger trg_block_package_delete before delete on public.packages
  for each row execute function public.block_package_delete_in_use();

commit;
