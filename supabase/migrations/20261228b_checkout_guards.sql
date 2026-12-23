-- ============================================================================
-- Phase 1 audit fix C-5 — close checkout-integrity holes
-- ----------------------------------------------------------------------------
-- Three targeted fixes (each isolated and tested):
--   1. Discount cap was bypassable: the guard keyed off discount_value, so a
--      staffer could leave value at 0 and put the whole discount in the "amount"
--      field. Now the cap is applied to the real reduction (discount_amount).
--   2. loyalty_balance could be set directly through the API by any member
--      (e.g. loyalty_balance = 99999, then redeemed for free services). Now it
--      can only change inside the checkout / refund functions, exactly like
--      wallet_balance already is.
--   3. The same appointment could be checked out more than once (double revenue
--      + double stock), and a cancelled appointment could still be billed. A
--      guard on walk-in creation now blocks both.
--
-- NOTE (deferred to Phase 2, by design): the exact tax-floor check (preventing a
-- staffer from under-stating tax) must replicate the proportional service/product
-- tax formula in lib/checkout/tax.ts, which depends on membership/loyalty/gift
-- deductions. Doing it wrong would reject legitimate discounted sales, so it is
-- being done deliberately with the unit-test vectors rather than rushed here.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Discount cap — base it on the actual discount, however it was expressed.
--    Deals (discount_type is null / not a manual type) stay exempt, as before.
-- ---------------------------------------------------------------------------
create or replace function public.walk_in_discount_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_amt numeric := coalesce(new.discount_amount, 0);   -- the real reduction on the bill
  v_val numeric := coalesce(new.discount_value, 0);
  v_pct numeric;
  v_limit numeric;
begin
  -- only manual discounts are capped; package/deal pricing is exempt
  if new.discount_type not in ('percentage', 'fixed') then return new; end if;
  if new.discount_type = 'percentage' and v_val > 100 then raise exception 'INVALID_DISCOUNT'; end if;
  if v_amt > coalesce(new.subtotal, 0) then raise exception 'INVALID_DISCOUNT'; end if;
  if v_amt <= 0 then return new; end if;                -- nothing actually taken off
  if public.is_service_role() or auth.uid() is null then return new; end if;

  -- effective percentage off the bill, from the amount that is really applied
  v_pct := round(v_amt * 100 / nullif(new.subtotal, 0), 2);
  v_limit := public.my_discount_limit(new.user_id);
  if v_limit is not null and coalesce(v_pct, 0) > v_limit + 0.005 then
    raise exception 'DISCOUNT_LIMIT:%', trim(to_char(v_limit, 'FM990.##'));
  end if;
  return new;
end $function$;

-- ---------------------------------------------------------------------------
-- 2. Protect loyalty_balance the same way wallet_balance is already protected.
--    It may change only inside the SECURITY DEFINER checkout/refund functions
--    (which run as the table owner, not as 'authenticated'/'anon'); the existing
--    snipforce.complete_sale flag is also honoured. Direct API edits are refused.
--    This extends the existing clients_wallet_guard so clients still insert/edit
--    normally (name, phone, email, notes) — only the two balance columns are locked.
-- ---------------------------------------------------------------------------
create or replace function public.clients_wallet_guard()
returns trigger
language plpgsql
as $function$
declare
  v_trusted boolean := public.is_service_role()
    or current_user not in ('authenticated', 'anon', 'authenticator')
    or coalesce(current_setting('snipforce.wallet', true), '') = 'on'
    or coalesce(current_setting('snipforce.complete_sale', true), '') = '1';
begin
  -- wallet_balance (unchanged behaviour)
  if not (coalesce(current_setting('snipforce.wallet', true), '') = 'on') then
    if tg_op = 'INSERT' and coalesce(new.wallet_balance, 0) <> 0 then raise exception 'WALLET_DIRECT_EDIT'; end if;
    if tg_op = 'UPDATE' and new.wallet_balance is distinct from old.wallet_balance then raise exception 'WALLET_DIRECT_EDIT'; end if;
    if tg_op = 'DELETE' and coalesce(old.wallet_balance, 0) > 0 then raise exception 'WALLET_NOT_EMPTY'; end if;
  end if;

  -- loyalty_balance (new): only the checkout / refund functions may change it
  if not v_trusted then
    if tg_op = 'INSERT' and coalesce(new.loyalty_balance, 0) <> 0 then raise exception 'LOYALTY_DIRECT_EDIT'; end if;
    if tg_op = 'UPDATE' and new.loyalty_balance is distinct from old.loyalty_balance then raise exception 'LOYALTY_DIRECT_EDIT'; end if;
  end if;

  return case when tg_op = 'DELETE' then old else new end;
end $function$;

-- ---------------------------------------------------------------------------
-- 3. One appointment, one bill. Block checking out an appointment that is
--    cancelled, or that already has a (non-refunded) sale against it.
-- ---------------------------------------------------------------------------
create or replace function public.appt_bill_guard()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.appointment_id is not null then
    if exists (select 1 from appointments a where a.id = new.appointment_id and a.status = 'cancelled') then
      raise exception 'APPOINTMENT_CANCELLED';
    end if;
    if exists (select 1 from walk_ins w
                where w.appointment_id = new.appointment_id
                  and w.id <> new.id
                  and coalesce(w.payment_status, '') <> 'refunded') then
      raise exception 'APPOINTMENT_ALREADY_BILLED';
    end if;
  end if;
  return new;
end $function$;

drop trigger if exists trg_appt_bill_guard on public.walk_ins;
create trigger trg_appt_bill_guard before insert on public.walk_ins
  for each row execute function public.appt_bill_guard();

commit;
