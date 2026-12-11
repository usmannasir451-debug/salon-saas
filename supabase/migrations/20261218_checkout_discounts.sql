-- ============================================================================
-- Checkout: manual discount limits per role (December 2026)
--
-- profiles.max_discount_manager / max_discount_cashier are the largest manual
-- discount (in %) a manager or a front-desk user (receptionist, cashier) may
-- give on one sale. 0 = not allowed. The owner has no limit.
-- Enforced on every walk-in sale (complete_sale and any other insert), and every
-- manual discount is written to the audit log.
--
-- Safe to run more than once.
-- ============================================================================

alter table public.profiles add column if not exists max_discount_owner integer default 100;
alter table public.profiles add column if not exists max_discount_manager integer default 30;
alter table public.profiles add column if not exists max_discount_cashier integer default 15;

alter table public.profiles drop constraint if exists profiles_max_discount_range;
alter table public.profiles add constraint profiles_max_discount_range check (
  coalesce(max_discount_manager, 0) between 0 and 100 and coalesce(max_discount_cashier, 0) between 0 and 100) not valid;

-- The limit (in %) that applies to the signed-in user for this salon; null = no limit
create or replace function public.my_discount_limit(p_owner uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select case
    when auth.uid() = p_owner then null
    when public.member_is_manager(p_owner) then coalesce(pr.max_discount_manager, 30)::numeric
    else coalesce(pr.max_discount_cashier, 15)::numeric
  end
  from public.profiles pr where pr.id = p_owner
$$;
revoke all on function public.my_discount_limit(uuid) from public, anon;
grant execute on function public.my_discount_limit(uuid) to authenticated;

-- Manual discount as a % of the sale (membership discounts are automatic and not counted)
create or replace function public.walk_in_discount_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_val numeric := coalesce(new.discount_value, 0);
  v_pct numeric;
  v_limit numeric;
begin
  if v_val <= 0 or new.discount_type not in ('percentage', 'fixed') then return new; end if;
  if new.discount_type = 'percentage' and v_val > 100 then raise exception 'INVALID_DISCOUNT'; end if;
  if new.discount_type = 'fixed' and v_val > coalesce(new.subtotal, 0) then raise exception 'INVALID_DISCOUNT'; end if;
  if public.is_service_role() or auth.uid() is null then return new; end if;

  v_pct := case when new.discount_type = 'percentage' then v_val
                else round(v_val * 100 / nullif(new.subtotal, 0), 2) end;
  v_limit := public.my_discount_limit(new.user_id);
  if v_limit is not null and coalesce(v_pct, 0) > v_limit + 0.005 then
    raise exception 'DISCOUNT_LIMIT:%', trim(to_char(v_limit, 'FM990.##'));
  end if;
  return new;
end $$;

drop trigger if exists trg_walk_in_discount_guard on public.walk_ins;
create trigger trg_walk_in_discount_guard before insert on public.walk_ins
  for each row execute function public.walk_in_discount_guard();

create or replace function public.walk_in_discount_audit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if coalesce(new.discount_value, 0) > 0 and new.discount_type in ('percentage', 'fixed') then
    insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
    values (new.user_id, auth.uid(), 'discount', 'walk_in', new.id::text,
            jsonb_build_object('type', new.discount_type, 'value', new.discount_value, 'amount', new.discount_amount,
                               'subtotal', new.subtotal, 'reason', new.discount_reason, 'client', new.client_name));
  end if;
  return new;
end $$;

drop trigger if exists trg_walk_in_discount_audit on public.walk_ins;
create trigger trg_walk_in_discount_audit after insert on public.walk_ins
  for each row execute function public.walk_in_discount_audit();
