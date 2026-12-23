-- 20261228d_refund_restore_sessions.sql
-- H-6 (pre-launch audit): refunding a visit must restore any package/membership
-- sessions and prepaid membership balance that were used to pay for it.
--
-- Redemptions were never linked to the walk-in, so a refund had no way to reverse
-- them and the customer silently lost a paid-for session. This migration:
--   1. adds walk_ins.redemptions (a snapshot of what each sale consumed),
--   2. has complete_sale record that snapshot (additive; existing behaviour unchanged),
--   3. has refund_sale reverse it (restore counts/balance; reactivate a used-up
--      package, or a service membership whose billing date has not passed).
-- Sales completed before this migration have no snapshot, so their refunds restore
-- nothing extra (unchanged from today's behaviour); new sales are fully reversible.
-- Idempotent and non-destructive.

alter table public.walk_ins add column if not exists redemptions jsonb;

-- ---- complete_sale: canonical definition + redemption snapshot (H-6) ----
CREATE OR REPLACE FUNCTION public.complete_sale(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_branch uuid := nullif(p ->> 'branch_id', '')::uuid;
  v_staff uuid := nullif(p ->> 'staff_id', '')::uuid;
  v_appt uuid := nullif(p ->> 'appointment_id', '')::uuid;
  v_phone text := nullif(btrim(coalesce(p ->> 'client_phone', '')), '');
  v_name text := nullif(btrim(coalesce(p ->> 'client_name', '')), '');
  v_email text := nullif(lower(btrim(coalesce(p ->> 'client_email', ''))), '');
  v_has_sale boolean := jsonb_array_length(coalesce(p -> 'services', '[]')) > 0
                        or jsonb_array_length(coalesce(p -> 'products', '[]')) > 0
                        or nullif(p ->> 'deal_id', '') is not null;
  v_subtotal numeric := round(coalesce((p ->> 'subtotal')::numeric, 0), 2);
  v_discount numeric := round(coalesce((p ->> 'discount_amount')::numeric, 0), 2);
  v_loyalty numeric := round(coalesce((p ->> 'loyalty_redeemed')::numeric, 0), 2);
  v_earned numeric := round(coalesce((p ->> 'loyalty_earned')::numeric, 0), 2);
  v_tax numeric := round(coalesce((p ->> 'tax_amount')::numeric, 0), 2);
  v_total numeric := round(coalesce((p ->> 'total')::numeric, 0), 2);
  v_tip numeric := round(coalesce((p ->> 'tip_amount')::numeric, 0), 2);
  v_gift numeric := round(coalesce((p -> 'gift_card' ->> 'amount')::numeric, 0), 2);
  v_balance_use numeric := round(coalesce((p -> 'balance_use' ->> 'amount')::numeric, 0), 2);
  v_tendered numeric := round(nullif(p ->> 'tendered', '')::numeric, 2);
  v_cards_total numeric := 0;
  v_paid numeric := 0;
  v_due numeric;
  v_cash numeric := 0;
  v_change numeric := 0;
  v_method text;
  v_wallet numeric := 0;
  v_cash_method text;
  v_keep_change boolean := coalesce((p ->> 'change_to_wallet')::boolean, false);
  v_kept numeric := 0;
  v_wallet_after numeric;
  v_tx2 uuid;
  v_split jsonb;
  v_client_id uuid;
  v_client_balance numeric := 0;
  v_walk uuid;
  v_tx uuid;
  v_inv bigint;
  v_gtx uuid;
  v_card public.gift_cards;
  v_cards jsonb := '[]'::jsonb;
  v_loyalty_on boolean;
  x jsonb;
  v_tmp_name text;
  v_tmp_phone text;
  m record;
  v_remaining jsonb;
  v_n int;
  v_pkgs jsonb := '[]'::jsonb;        -- packages / memberships bought in this order (checked)
  v_pkgs_out jsonb := '[]'::jsonb;
  v_pkgs_total numeric := 0;
  v_svc_rate numeric;
  v_price numeric;
  v_ptax numeric;
  v_pname text;
  v_ptype text;
  v_pincl jsonb;
  v_pdays int;
  v_period text;
  v_today date;
  v_new_id uuid;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  -- taking payments needs Checkout access (the database refuses direct calls from other roles)
  if auth.uid() is not null and auth.uid() <> v_owner and not public.is_service_role() and not public.member_can(v_owner, 'walkin') then raise exception 'NOT_ALLOWED'; end if;
  perform set_config('snipforce.complete_sale', '1', true);   -- this transaction writes its own till records
  v_branch := public.resolve_branch(v_owner, v_branch);   -- the only possible location, when none was chosen
  if v_branch is null and not public.can_access_branch(v_branch) then raise exception 'CHOOSE_LOCATION'; end if;
  if not public.can_access_branch(v_branch) then raise exception 'NOT_ALLOWED'; end if;
  if v_branch is not null and not exists (select 1 from branches b where b.id = v_branch and b.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_staff is not null and not exists (select 1 from staff s where s.id = v_staff and s.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_appt is not null and not exists (select 1 from appointments a where a.id = v_appt and a.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_has_sale and v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
  if not v_has_sale and jsonb_array_length(coalesce(p -> 'new_cards', '[]')) = 0 and jsonb_array_length(coalesce(p -> 'new_packages', '[]')) = 0 then raise exception 'EMPTY_ORDER'; end if;
  if least(v_subtotal, v_discount, v_loyalty, v_earned, v_tax, v_total, v_tip, v_gift, v_balance_use) < 0 then raise exception 'INVALID_AMOUNT'; end if;
  if v_discount > v_subtotal or v_gift > v_total then raise exception 'INVALID_AMOUNT'; end if;
  if v_tip > 0 and not public.salon_feature(v_owner, 'tips') then raise exception 'TIPS_OFF'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'INVALID_EMAIL'; end if;

  for x in select * from jsonb_array_elements(coalesce(p -> 'new_cards', '[]')) loop
    v_cards_total := v_cards_total + round(coalesce((x ->> 'amount')::numeric, 0) + coalesce((x ->> 'tax')::numeric, 0), 2);
  end loop;
  -- packages and memberships bought in this order: price from the catalogue, tax at today's service rate
  if jsonb_array_length(coalesce(p -> 'new_packages', '[]')) > 0 then
    if jsonb_array_length(p -> 'new_packages') > 10 then raise exception 'INVALID_AMOUNT'; end if;
    if v_phone is null then raise exception 'PACKAGE_NEEDS_CLIENT'; end if;
    v_svc_rate := coalesce((public.tax_rates(v_owner) ->> 'service')::numeric, 0);
    for x in select * from jsonb_array_elements(p -> 'new_packages') loop
      v_price := null;
      if x ->> 'kind' = 'package' then
        select pk.price, pk.name into v_price, v_pname from packages pk
         where pk.id = nullif(x ->> 'id', '')::uuid and pk.owner_id = v_owner and coalesce(pk.is_active, true);
      elsif x ->> 'kind' = 'membership' then
        select pl.price, pl.name, pl.type into v_price, v_pname, v_ptype from membership_plans pl
         where pl.id = nullif(x ->> 'id', '')::uuid and pl.owner_id = v_owner and coalesce(pl.is_active, true);
        if v_ptype = 'balance_based' then raise exception 'PREPAID_PLAN_NOT_AT_CHECKOUT'; end if;
      end if;
      if v_price is null then raise exception 'PACKAGE_NOT_FOUND'; end if;
      v_ptax := round(coalesce(v_price, 0) * v_svc_rate / 100, 2);
      -- what the till showed must match today's price and tax (settings changed while the order was open)
      if x ? 'price' and abs(round((x ->> 'price')::numeric, 2) - v_price) > 0.009 then raise exception 'PACKAGE_PRICE_CHANGED'; end if;
      if x ? 'tax' and abs(round((x ->> 'tax')::numeric, 2) - v_ptax) > 0.009 then raise exception 'TAX_SETTINGS_CHANGED'; end if;
      v_pkgs := v_pkgs || jsonb_build_object('kind', x ->> 'kind', 'id', x ->> 'id', 'name', v_pname, 'price', v_price, 'tax', v_ptax, 'rate', v_svc_rate);
      v_pkgs_total := v_pkgs_total + v_price + v_ptax;
    end loop;
  end if;
  v_due := round(case when v_has_sale then v_total - v_gift + v_tip else 0 end + v_cards_total + v_pkgs_total, 2);

  -- payments must add up to what is due; several methods allowed (split payment), each method once
  if jsonb_array_length(coalesce(p -> 'payments', '[]')) > 6 then raise exception 'INVALID_PAYMENT'; end if;
  if (select count(*) <> count(distinct e ->> 'method') from jsonb_array_elements(coalesce(p -> 'payments', '[]')) e) then raise exception 'INVALID_PAYMENT'; end if;
  for x in select * from jsonb_array_elements(coalesce(p -> 'payments', '[]')) loop
    if coalesce(x ->> 'method', '') !~ '^[a-z0-9_]{2,40}$' or x ->> 'method' in ('gift_card', 'split') then raise exception 'INVALID_PAYMENT'; end if;
    if coalesce((x ->> 'amount')::numeric, -1) < 0 then raise exception 'INVALID_PAYMENT'; end if;
    v_paid := v_paid + round((x ->> 'amount')::numeric, 2);
    if public.payment_method_type(v_owner, x ->> 'method') = 'cash' then
      v_cash := v_cash + round((x ->> 'amount')::numeric, 2);
      if round((x ->> 'amount')::numeric, 2) > 0 then v_cash_method := coalesce(v_cash_method, x ->> 'method'); end if;
    end if;
    if x ->> 'method' = 'wallet' then v_wallet := v_wallet + round((x ->> 'amount')::numeric, 2); end if;
  end loop;
  -- wallet: needs a client (by phone) and the Wallet feature; change can go into the wallet instead of being handed back
  if (v_wallet > 0 or v_keep_change) and v_phone is null then raise exception 'WALLET_NEEDS_CLIENT'; end if;
  if (v_wallet > 0 or v_keep_change) and not public.salon_feature(v_owner, 'wallet') then raise exception 'WALLET_OFF'; end if;
  if abs(v_paid - v_due) > 0.009 then raise exception 'PAYMENT_MISMATCH'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('method', e ->> 'method', 'amount', round((e ->> 'amount')::numeric, 2))), '[]'::jsonb)
    into v_split from jsonb_array_elements(coalesce(p -> 'payments', '[]')) e where round((e ->> 'amount')::numeric, 2) > 0;
  v_method := case when v_due = 0 and v_gift > 0 then 'gift_card'
                   when jsonb_array_length(v_split) > 1 then 'split'
                   else coalesce(v_split -> 0 ->> 'method', p -> 'payments' -> 0 ->> 'method', 'cash') end;
  if jsonb_array_length(v_split) < 2 then v_split := null; end if;
  if v_tendered is not null then
    if v_tendered < v_cash then raise exception 'TENDERED_TOO_LOW'; end if;
    v_change := round(v_tendered - v_cash, 2);
  end if;

  -- client: canonical record by phone (created when new)
  if v_phone is not null then
    select c.id, c.phone, c.name, coalesce(c.loyalty_balance, 0) into v_client_id, v_tmp_phone, v_tmp_name, v_client_balance
      from clients c where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(v_phone)
     order by c.created_at limit 1 for update;
    if v_client_id is null then
      insert into clients (user_id, phone, name, email) values (v_owner, v_phone, coalesce(v_name, v_phone), v_email)
      on conflict (user_id, phone) do nothing;
      select c.id, c.phone, c.name, coalesce(c.loyalty_balance, 0) into v_client_id, v_tmp_phone, v_tmp_name, v_client_balance
        from clients c where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(v_phone)
       order by c.created_at limit 1 for update;
    elsif v_email is not null then
      update clients set email = v_email where id = v_client_id and email is null;
    end if;
    v_phone := coalesce(v_tmp_phone, v_phone);
    v_name := coalesce(v_tmp_name, v_name, v_phone);
  end if;

  v_inv := public.next_invoice_no(v_owner);
  insert into pos_transactions (owner_id, branch_id, invoice_no, kind, client_name, client_phone, amount, tendered, change_given, created_by)
  values (v_owner, v_branch, v_inv, case when v_has_sale then 'sale' when jsonb_array_length(v_pkgs) > 0 then 'package_sale' else 'gift_card_sale' end, v_name, v_phone, v_due, v_tendered, v_change, auth.uid())
  returning id into v_tx;

  if v_has_sale then
    insert into walk_ins (user_id, client_name, client_phone, service_id, staff_id, branch_id, payment_method, subtotal, service_total, product_total,
                          discount_type, discount_value, discount_amount, discount_reason, loyalty_redeemed, deal_id, tax_amount, total, payment_status,
                          notes, appointment_id, tip_amount, gift_card_amount, payment_split)
    values (v_owner, v_name, v_phone, nullif(p -> 'services' -> 0 ->> 'service_id', '')::uuid, v_staff, v_branch, v_method,
            v_subtotal, round(coalesce((p ->> 'service_total')::numeric, 0), 2), round(coalesce((p ->> 'product_total')::numeric, 0), 2),
            nullif(p ->> 'discount_type', ''), coalesce((p ->> 'discount_value')::numeric, 0), v_discount, nullif(p ->> 'discount_reason', ''),
            v_loyalty, nullif(p ->> 'deal_id', '')::uuid, v_tax, v_total, 'paid', nullif(left(btrim(coalesce(p ->> 'notes', '')), 1000), ''),
            v_appt, v_tip, v_gift, v_split)
    returning id into v_walk;
    update pos_transactions set walk_in_id = v_walk where id = v_tx;

    insert into walk_in_services (walk_in_id, service_id, user_id, price, options)
    select v_walk, (s ->> 'service_id')::uuid, v_owner, (s ->> 'price')::numeric, case when jsonb_typeof(s -> 'options') = 'array' then s -> 'options' end
      from jsonb_array_elements(coalesce(p -> 'services', '[]')) s
     where exists (select 1 from services sv where sv.id = (s ->> 'service_id')::uuid and sv.user_id = v_owner);
    get diagnostics v_n = row_count;
    if v_n <> jsonb_array_length(coalesce(p -> 'services', '[]')) then raise exception 'INVALID_SERVICE'; end if;

    -- product lines (the stock trigger takes them out of inventory)
    insert into walk_in_products (user_id, walk_in_id, item_id, name, quantity, unit_price, total)
    select v_owner, v_walk, nullif(x2 ->> 'item_id', '')::uuid, left(coalesce(x2 ->> 'name', 'Product'), 200),
           (x2 ->> 'quantity')::numeric, round((x2 ->> 'unit_price')::numeric, 2),
           round((x2 ->> 'unit_price')::numeric * (x2 ->> 'quantity')::numeric, 2)
      from jsonb_array_elements(coalesce(p -> 'products', '[]')) x2;
    if exists (select 1 from jsonb_array_elements(coalesce(p -> 'products', '[]')) x2
                where coalesce((x2 ->> 'quantity')::numeric, 0) <= 0 or coalesce((x2 ->> 'unit_price')::numeric, -1) < 0
                   or (nullif(x2 ->> 'item_id', '') is not null
                       and not exists (select 1 from inventory_items i where i.id = (x2 ->> 'item_id')::uuid and i.user_id = v_owner))) then
      raise exception 'INVALID_PRODUCT';
    end if;

    if v_tip > 0 and v_staff is not null then
      insert into walk_in_tips (walk_in_id, owner_id, staff_id, amount) values (v_walk, v_owner, v_staff, v_tip);
    end if;

    -- loyalty: points can't go below zero
    select coalesce(loyalty_enabled, false) into v_loyalty_on from profiles where id = v_owner;
    if (v_loyalty > 0 or v_earned > 0) and v_client_id is null then raise exception 'CLIENT_REQUIRED'; end if;
    if v_loyalty > 0 then
      if not v_loyalty_on then raise exception 'LOYALTY_OFF'; end if;
      if v_client_balance < v_loyalty then raise exception 'LOYALTY_INSUFFICIENT'; end if;
    end if;
    if v_client_id is not null and v_loyalty_on and (v_loyalty > 0 or v_earned > 0) then
      update clients set loyalty_balance = round(coalesce(loyalty_balance, 0) - v_loyalty + v_earned, 2) where id = v_client_id;
      if v_loyalty > 0 then
        insert into loyalty_transactions (user_id, client_phone, client_name, transaction_type, amount, reference_id, reference_type)
        values (v_owner, v_phone, v_name, 'redeemed', v_loyalty, v_walk, 'walk_in');
      end if;
      if v_earned > 0 then
        insert into loyalty_transactions (user_id, client_phone, client_name, transaction_type, amount, reference_id, reference_type)
        values (v_owner, v_phone, v_name, 'earned', v_earned, v_walk, 'walk_in');
      end if;
    end if;

    -- membership services used
    for x in select * from jsonb_array_elements(coalesce(p -> 'membership_redemptions', '[]')) loop
      select * into m from client_memberships where id = (x ->> 'membership_id')::uuid and owner_id = v_owner and status = 'active' for update;
      if m.id is null then raise exception 'MEMBERSHIP_NOT_FOUND'; end if;
      if m.client_phone is not null and (v_phone is null or public.phone_key(m.client_phone) <> public.phone_key(v_phone)) then raise exception 'MEMBERSHIP_OTHER_CLIENT'; end if;
      if coalesce((m.services_remaining ->> (x ->> 'service_id'))::numeric, 0) < 1 then raise exception 'MEMBERSHIP_USED_UP'; end if;
      v_remaining := jsonb_set(m.services_remaining, array[x ->> 'service_id'], to_jsonb((m.services_remaining ->> (x ->> 'service_id'))::numeric - 1));
      update client_memberships set services_remaining = v_remaining,
             status = case when not exists (select 1 from jsonb_each_text(v_remaining) e where e.value::numeric > 0) then 'expired' else status end
       where id = m.id;
      insert into membership_transactions (owner_id, membership_id, type, amount, description)
      values (v_owner, m.id, 'service_redemption', coalesce((x ->> 'amount')::numeric, 0),
              'Service redeemed at walk-in: ' || left(coalesce(x ->> 'service_name', 'Service'), 120));
    end loop;
    -- package services used
    for x in select * from jsonb_array_elements(coalesce(p -> 'package_redemptions', '[]')) loop
      select * into m from client_packages where id = (x ->> 'client_package_id')::uuid and owner_id = v_owner for update;
      if m.id is null then raise exception 'PACKAGE_NOT_FOUND'; end if;
      if coalesce(m.status, 'active') <> 'active' then raise exception 'PACKAGE_NOT_ACTIVE'; end if;
      if m.expiry_date is not null and m.expiry_date < (now() at time zone coalesce((select salon_timezone from profiles where id = v_owner), 'UTC'))::date then raise exception 'PACKAGE_EXPIRED'; end if;
      if m.client_phone is not null and (v_phone is null or public.phone_key(m.client_phone) <> public.phone_key(v_phone)) then raise exception 'PACKAGE_OTHER_CLIENT'; end if;
      if coalesce((m.services_remaining ->> (x ->> 'service_id'))::numeric, 0) < 1 then raise exception 'PACKAGE_USED_UP'; end if;
      v_remaining := jsonb_set(m.services_remaining, array[x ->> 'service_id'], to_jsonb((m.services_remaining ->> (x ->> 'service_id'))::numeric - 1));
      update client_packages set services_remaining = v_remaining,
             status = case when not exists (select 1 from jsonb_each_text(v_remaining) e where e.value::numeric > 0) then 'used' else status end
       where id = m.id;
    end loop;
    -- prepaid membership balance (locked, can't go below zero)
    if v_balance_use > 0 then
      select * into m from client_memberships where id = (p -> 'balance_use' ->> 'membership_id')::uuid and owner_id = v_owner for update;
      if m.id is null then raise exception 'MEMBERSHIP_NOT_FOUND'; end if;
      if coalesce(m.balance, 0) < v_balance_use then raise exception 'BALANCE_INSUFFICIENT'; end if;
      update client_memberships set balance = round(balance - v_balance_use, 2) where id = m.id;
      insert into membership_transactions (owner_id, membership_id, type, amount, description)
      values (v_owner, m.id, 'balance_credit', v_balance_use, 'Balance used for walk-in payment');
    end if;
    -- H-6: record the package/membership sessions and prepaid balance consumed by
    -- this sale, so that a later refund can restore them (redemptions were previously
    -- not linked to the walk-in and so could not be reversed).
    if jsonb_array_length(coalesce(p -> 'membership_redemptions', '[]')) > 0
       or jsonb_array_length(coalesce(p -> 'package_redemptions', '[]')) > 0
       or v_balance_use > 0 then
      update walk_ins set redemptions = jsonb_strip_nulls(jsonb_build_object(
        'memberships', case when jsonb_array_length(coalesce(p -> 'membership_redemptions', '[]')) > 0 then p -> 'membership_redemptions' end,
        'packages',    case when jsonb_array_length(coalesce(p -> 'package_redemptions', '[]')) > 0 then p -> 'package_redemptions' end,
        'balance_use', case when v_balance_use > 0 then p -> 'balance_use' end
      )) where id = v_walk;
    end if;

    -- gift card part of the bill
    if v_gift > 0 then
      v_gtx := public.gift_card_redeem(p -> 'gift_card' ->> 'code', v_gift);
      update gift_card_transactions set walk_in_id = v_walk where id = v_gtx;
      insert into pos_payments (owner_id, transaction_id, method, method_type, amount) values (v_owner, v_tx, 'gift_card', 'gift_card', v_gift);
    end if;

    if v_appt is not null then
      update appointments set status = 'completed' where id = v_appt;
    end if;
  end if;

  -- gift cards bought in this order
  for x in select * from jsonb_array_elements(coalesce(p -> 'new_cards', '[]')) loop
    v_card := public.gift_card_issue(
      (x ->> 'amount')::numeric, nullif(x ->> 'code', ''), v_method,
      coalesce(nullif(x ->> 'buyer_name', ''), v_name), coalesce(nullif(x ->> 'buyer_phone', ''), v_phone),
      nullif(x ->> 'recipient_name', ''), null, nullif(x ->> 'note', ''), nullif(x ->> 'expires', '')::date, v_branch,
      v_walk, coalesce((x ->> 'tax')::numeric, 0));
    update gift_cards set transaction_id = v_tx where id = v_card.id;
    v_cards := v_cards || jsonb_build_object('code', v_card.code, 'amount', v_card.initial_amount, 'tax', v_card.sale_tax);
  end loop;

  -- packages and memberships bought in this order: start them for this client
  v_today := (now() at time zone coalesce((select salon_timezone from profiles where id = v_owner), 'UTC'))::date;
  for x in select * from jsonb_array_elements(v_pkgs) loop
    if x ->> 'kind' = 'package' then
      select coalesce(pk.services_included, '[]'::jsonb), coalesce(pk.validity_days, 0) into v_pincl, v_pdays from packages pk where pk.id = (x ->> 'id')::uuid;
      insert into client_packages (owner_id, client_phone, client_name, package_id, purchase_date, expiry_date, services_remaining, status, amount_paid)
      values (v_owner, v_phone, v_name, (x ->> 'id')::uuid, v_today, case when v_pdays > 0 then v_today + v_pdays end,
              coalesce((select jsonb_object_agg(e ->> 'service_id', coalesce((e ->> 'quantity')::numeric, 1)) from jsonb_array_elements(v_pincl) e where e ->> 'service_id' is not null), '{}'::jsonb),
              'active', (x ->> 'price')::numeric)
      returning id into v_new_id;
      insert into membership_transactions (owner_id, client_package_id, type, amount, description, transaction_id, branch_id, sale_tax, tax_rate)
      values (v_owner, v_new_id, 'payment', (x ->> 'price')::numeric, 'Package sold: ' || (x ->> 'name') || ' (INV-' || lpad(v_inv::text, 6, '0') || ')',
              v_tx, v_branch, (x ->> 'tax')::numeric, (x ->> 'rate')::numeric);
    else
      select coalesce(pl.services_included, '[]'::jsonb), pl.type, pl.billing_period into v_pincl, v_ptype, v_period from membership_plans pl where pl.id = (x ->> 'id')::uuid;
      insert into client_memberships (owner_id, client_phone, client_name, plan_id, status, start_date, next_billing_date, balance, services_remaining)
      values (v_owner, v_phone, v_name, (x ->> 'id')::uuid, 'active', v_today,
              (v_today + case v_period when 'quarterly' then interval '3 months' when 'yearly' then interval '1 year' else interval '1 month' end)::date, 0,
              case when v_ptype = 'service_based' then coalesce((select jsonb_object_agg(e ->> 'service_id', coalesce((e ->> 'quantity_per_period')::numeric, 1)) from jsonb_array_elements(v_pincl) e where e ->> 'service_id' is not null), '{}'::jsonb) else '{}'::jsonb end)
      returning id into v_new_id;
      insert into membership_transactions (owner_id, membership_id, type, amount, description, transaction_id, branch_id, sale_tax, tax_rate)
      values (v_owner, v_new_id, 'payment', (x ->> 'price')::numeric, 'Membership started: ' || (x ->> 'name') || ' (INV-' || lpad(v_inv::text, 6, '0') || ')',
              v_tx, v_branch, (x ->> 'tax')::numeric, (x ->> 'rate')::numeric);
    end if;
    v_pkgs_out := v_pkgs_out || (x || jsonb_build_object('client_item_id', v_new_id));
  end loop;

  for x in select * from jsonb_array_elements(coalesce(p -> 'payments', '[]')) loop
    if round((x ->> 'amount')::numeric, 2) > 0 then
      insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
      values (v_owner, v_tx, x ->> 'method', public.payment_method_type(v_owner, x ->> 'method'), round((x ->> 'amount')::numeric, 2));
    end if;
  end loop;

  -- pay from the client's wallet (locked; can't go below zero)
  if v_wallet > 0 then
    v_wallet_after := public.wallet_post(v_owner, v_client_id, -v_wallet, 'spend', v_tx, v_walk, 'Paid INV-' || lpad(v_inv::text, 6, '0'));
  end if;
  -- change kept in the wallet: the cash stays in the drawer as a wallet top-up of its own
  if v_keep_change and v_change > 0 then
    v_kept := v_change;
    insert into pos_transactions (owner_id, branch_id, invoice_no, kind, client_name, client_phone, amount, created_by, related_tx)
    values (v_owner, v_branch, public.next_invoice_no(v_owner), 'wallet_topup', v_name, v_phone, v_kept, auth.uid(), v_tx)
    returning id into v_tx2;
    insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
    values (v_owner, v_tx2, coalesce(v_cash_method, 'cash'), 'cash', v_kept);
    v_wallet_after := public.wallet_post(v_owner, v_client_id, v_kept, 'change', v_tx2, v_walk, 'Change from INV-' || lpad(v_inv::text, 6, '0'));
    update pos_transactions set change_given = 0 where id = v_tx;
    v_change := 0;
  end if;

  insert into notifications (user_id, type, title, message, link)
  values (v_owner, 'payment_received', 'Payment Received',
          coalesce(v_name, 'Walk-in client') || ' paid ' || to_char(v_due, 'FM999999990.00') || ' (' || case when v_method = 'split' then 'split payment' else v_method end || ')'
          || case when v_gift > 0 and v_method <> 'gift_card' then ' + gift card' else '' end
          || ' · INV-' || lpad(v_inv::text, 6, '0'), '/walkin');
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'payment_walkin', case when v_has_sale then 'walk_in' when jsonb_array_length(v_pkgs) > 0 then 'package' else 'gift_card' end, coalesce(v_walk, v_tx)::text,
          jsonb_build_object('invoice', v_inv, 'amount', v_due, 'payment', v_method, 'tip', v_tip, 'gift_card', v_gift, 'cards_sold', v_cards_total, 'packages_sold', v_pkgs_total));

  return jsonb_build_object('transaction_id', v_tx, 'invoice_no', v_inv, 'walk_in_id', v_walk, 'payment_method', v_method, 'payments', coalesce(v_split, '[]'::jsonb),
                            'client_name', v_name, 'client_phone', v_phone,
                            'amount', v_due, 'change', v_change, 'change_to_wallet', v_kept, 'wallet_balance', v_wallet_after, 'cards', v_cards, 'packages', v_pkgs_out,
                            'created_at', (select created_at from pos_transactions where id = v_tx));
end;
$function$

;

-- ---- refund_sale: canonical definition + session/balance restore (H-6) ----
CREATE OR REPLACE FUNCTION public.refund_sale(p_walk_in uuid, p_reason text DEFAULT NULL::text, p_restock boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_wallet_back numeric := 0;
  v_wcid uuid;
  v_owner uuid := public.get_effective_owner_id();
  w walk_ins%rowtype;
  r record;
  v_new numeric;
  v_orig uuid;
  v_ref uuid;
  v_inv bigint;
  v_cards jsonb := null;
  v_gift_back numeric := 0;
  v_total numeric := 0;
begin
  select * into w from walk_ins where id = p_walk_in for update;
  if w.id is null or w.user_id is distinct from v_owner or not public.can_access_branch(w.branch_id) then raise exception 'NOT_ALLOWED'; end if;
  -- refunds are their own permission (Team → Roles → Orders → Refund), and always need a reason
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'orders_refund') then raise exception 'NOT_ALLOWED'; end if;
  if w.payment_status = 'refunded' then raise exception 'ALREADY_REFUNDED'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'refund', 'walk_in', w.id::text,
          jsonb_build_object('amount', w.total, 'tip', w.tip_amount, 'reason', btrim(p_reason), 'restock', p_restock, 'client', w.client_name,
                             'invoice', (select invoice_no from pos_transactions where walk_in_id = w.id and kind = 'sale' order by created_at limit 1),
                             'by', (select coalesce(display_name, email) from salon_members where member_user_id = auth.uid() and owner_id = v_owner limit 1)));

  update walk_ins set payment_status = 'refunded', refunded_at = now(), refund_reason = nullif(trim(p_reason), '') where id = w.id;

  -- H-6: restore any package/membership sessions and prepaid balance used to pay for
  -- this sale (these were consumed at checkout and must be returned on refund).
  if w.redemptions is not null then
    for r in select (e ->> 'client_package_id')::uuid as cpid, (e ->> 'service_id') as sid
             from jsonb_array_elements(coalesce(w.redemptions -> 'packages', '[]')) e loop
      update client_packages
         set services_remaining = jsonb_set(coalesce(services_remaining, '{}'::jsonb), array[r.sid],
               to_jsonb(coalesce((services_remaining ->> r.sid)::numeric, 0) + 1)),
             status = case when status = 'used' then 'active' else status end
       where id = r.cpid and owner_id = v_owner;
    end loop;
    for r in select (e ->> 'membership_id')::uuid as mid, (e ->> 'service_id') as sid
             from jsonb_array_elements(coalesce(w.redemptions -> 'memberships', '[]')) e loop
      update client_memberships
         set services_remaining = jsonb_set(coalesce(services_remaining, '{}'::jsonb), array[r.sid],
               to_jsonb(coalesce((services_remaining ->> r.sid)::numeric, 0) + 1)),
             status = case when status = 'expired'
                             and (next_billing_date is null or next_billing_date >= (now() at time zone coalesce((select salon_timezone from profiles where id = v_owner), 'UTC'))::date)
                           then 'active' else status end
       where id = r.mid and owner_id = v_owner;
    end loop;
    if coalesce((w.redemptions -> 'balance_use' ->> 'amount')::numeric, 0) > 0 then
      update client_memberships
         set balance = round(coalesce(balance, 0) + (w.redemptions -> 'balance_use' ->> 'amount')::numeric, 2)
       where id = (w.redemptions -> 'balance_use' ->> 'membership_id')::uuid and owner_id = v_owner;
    end if;
  end if;

  if p_restock then
    for r in select wp.item_id, wp.quantity * coalesce(nullif(i.per_purchase, 0), 1) as quantity, wp.unit_cost / coalesce(nullif(i.per_purchase, 0), 1) as unit_cost
               from walk_in_products wp join inventory_items i on i.id = wp.item_id
              where wp.walk_in_id = w.id and wp.item_id is not null loop
      update inventory_items set quantity = coalesce(quantity, 0) + r.quantity where id = r.item_id returning quantity into v_new;
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, walk_in_id, unit_cost)
      values (v_owner, r.item_id, r.quantity, 'Returned (refund)', 'Refund', 'sold', v_new, w.id, r.unit_cost);
    end loop;
  end if;
  -- loyalty: points earned on the sale are taken back, points spent are given back
  if w.client_phone is not null then
    update clients c set loyalty_balance = greatest(0, coalesce(c.loyalty_balance, 0)
             - coalesce((select sum(amount) from loyalty_transactions t where t.reference_id = w.id and t.transaction_type = 'earned'), 0)
             + coalesce((select sum(amount) from loyalty_transactions t where t.reference_id = w.id and t.transaction_type = 'redeemed'), 0))
     where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(w.client_phone);
  end if;
  -- gift card money spent on the sale goes back on the card
  for r in select id from gift_card_transactions where walk_in_id = w.id and kind = 'redeem' and reversed_by is null loop
    perform public.gift_card_reverse(r.id);
  end loop;
  select coalesce(sum(amount), 0) into v_gift_back from gift_card_transactions where walk_in_id = w.id and kind = 'reverse';
  -- gift cards bought with the sale: unused ones are cancelled and refunded
  if exists (select 1 from gift_cards where walk_in_id = w.id) then
    v_cards := public.gift_card_refund_sale(w.id);
  end if;

  -- the refund as a till transaction: every money line of the original sale, reversed
  select id into v_orig from pos_transactions where walk_in_id = w.id and kind = 'sale' order by created_at limit 1;
  v_inv := public.next_invoice_no(v_owner);
  insert into pos_transactions (owner_id, branch_id, invoice_no, kind, walk_in_id, refund_of, client_name, client_phone, amount, created_by)
  values (v_owner, w.branch_id, v_inv, 'refund', w.id, v_orig, w.client_name, w.client_phone, 0, auth.uid())
  returning id into v_ref;
  if v_orig is not null then
    -- cash/card lines: the sale's own money back (gift cards kept because they were used are not refunded)
    insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
    select v_owner, v_ref, pp.method, pp.method_type,
           -round(pp.amount - case when pp.method_type <> 'gift_card' then
               coalesce((select sum(g.initial_amount + g.sale_tax) from gift_cards g where g.walk_in_id = w.id and g.refunded_at is null), 0)
               * (pp.amount / nullif((select sum(q.amount) from pos_payments q where q.transaction_id = v_orig and q.method_type <> 'gift_card'), 0))
             else 0 end, 2)
      from pos_payments pp where pp.transaction_id = v_orig and pp.amount > 0;
  end if;
  select coalesce(sum(amount), 0) into v_total from pos_payments where transaction_id = v_ref;
  update pos_transactions set amount = v_total where id = v_ref;

  -- the part paid from the wallet goes back into the wallet
  select coalesce(-sum(amount), 0) into v_wallet_back from pos_payments where transaction_id = v_ref and method = 'wallet';
  if v_wallet_back > 0 then
    select c.id into v_wcid from clients c where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(w.client_phone) order by c.created_at limit 1;
    if v_wcid is null then
      insert into clients (user_id, phone, name) values (v_owner, w.client_phone, coalesce(w.client_name, w.client_phone)) returning id into v_wcid;
    end if;
    perform public.wallet_post(v_owner, v_wcid, v_wallet_back, 'refund', v_ref, w.id, 'Refund of INV-' || lpad(coalesce((select invoice_no from pos_transactions where id = v_orig), v_inv)::text, 6, '0'));
  end if;

  return jsonb_build_object('refund_invoice_no', v_inv, 'amount', -v_total, 'gift_card_restored', v_gift_back,
                            'wallet_restored', v_wallet_back, 'cards_voided', coalesce(v_cards -> 'voided', '[]'::jsonb), 'cards_kept', coalesce(v_cards -> 'kept', '[]'::jsonb));
end;
$function$

;
