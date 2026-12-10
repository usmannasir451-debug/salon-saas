-- ═══════════════════════════════════════════════════════════════════════════
-- 12 Dec 2026 — Split payments and held carts (Phase 3)
-- Run AFTER 20261211_orders_receipts.sql. Safe to run more than once.
--   • complete_sale accepts several payment methods for one sale (each method once);
--     cash change is worked out on the cash part only.
--   • walk_ins.payment_split keeps the split for older screens that read one method;
--     walk_ins.payment_method is 'split' for those sales.
--   • sales_report / tips_report count split sales per method.
--   • held_carts: park a cart and pick it up later (whole location sees it;
--     cleared at the end of the salon's day).
-- ═══════════════════════════════════════════════════════════════════════════

alter table public.walk_ins add column if not exists payment_split jsonb;

-- ─── 1. complete_sale with split payments ────────────────────────────────────
create or replace function public.complete_sale(p jsonb)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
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
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  perform set_config('snipforce.complete_sale', '1', true);   -- this transaction writes its own till records
  if not public.can_access_branch(v_branch) then raise exception 'NOT_ALLOWED'; end if;
  if v_branch is not null and not exists (select 1 from branches b where b.id = v_branch and b.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_staff is not null and not exists (select 1 from staff s where s.id = v_staff and s.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_appt is not null and not exists (select 1 from appointments a where a.id = v_appt and a.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_has_sale and v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
  if not v_has_sale and jsonb_array_length(coalesce(p -> 'new_cards', '[]')) = 0 then raise exception 'EMPTY_ORDER'; end if;
  if least(v_subtotal, v_discount, v_loyalty, v_earned, v_tax, v_total, v_tip, v_gift, v_balance_use) < 0 then raise exception 'INVALID_AMOUNT'; end if;
  if v_discount > v_subtotal or v_gift > v_total then raise exception 'INVALID_AMOUNT'; end if;
  if v_tip > 0 and not public.salon_feature(v_owner, 'tips') then raise exception 'TIPS_OFF'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'INVALID_EMAIL'; end if;

  for x in select * from jsonb_array_elements(coalesce(p -> 'new_cards', '[]')) loop
    v_cards_total := v_cards_total + round(coalesce((x ->> 'amount')::numeric, 0) + coalesce((x ->> 'tax')::numeric, 0), 2);
  end loop;
  v_due := round(case when v_has_sale then v_total - v_gift + v_tip else 0 end + v_cards_total, 2);

  -- payments must add up to what is due; several methods allowed (split payment), each method once
  if jsonb_array_length(coalesce(p -> 'payments', '[]')) > 6 then raise exception 'INVALID_PAYMENT'; end if;
  if (select count(*) <> count(distinct e ->> 'method') from jsonb_array_elements(coalesce(p -> 'payments', '[]')) e) then raise exception 'INVALID_PAYMENT'; end if;
  for x in select * from jsonb_array_elements(coalesce(p -> 'payments', '[]')) loop
    if coalesce(x ->> 'method', '') !~ '^[a-z0-9_]{2,40}$' or x ->> 'method' in ('gift_card', 'wallet', 'split') then raise exception 'INVALID_PAYMENT'; end if;
    if coalesce((x ->> 'amount')::numeric, -1) < 0 then raise exception 'INVALID_PAYMENT'; end if;
    v_paid := v_paid + round((x ->> 'amount')::numeric, 2);
    if public.payment_method_type(v_owner, x ->> 'method') = 'cash' then v_cash := v_cash + round((x ->> 'amount')::numeric, 2); end if;
  end loop;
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
  values (v_owner, v_branch, v_inv, case when v_has_sale then 'sale' else 'gift_card_sale' end, v_name, v_phone, v_due, v_tendered, v_change, auth.uid())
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

  for x in select * from jsonb_array_elements(coalesce(p -> 'payments', '[]')) loop
    if round((x ->> 'amount')::numeric, 2) > 0 then
      insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
      values (v_owner, v_tx, x ->> 'method', public.payment_method_type(v_owner, x ->> 'method'), round((x ->> 'amount')::numeric, 2));
    end if;
  end loop;

  insert into notifications (user_id, type, title, message, link)
  values (v_owner, 'payment_received', 'Payment Received',
          coalesce(v_name, 'Walk-in client') || ' paid ' || to_char(v_due, 'FM999999990.00') || ' (' || case when v_method = 'split' then 'split payment' else v_method end || ')'
          || case when v_gift > 0 and v_method <> 'gift_card' then ' + gift card' else '' end
          || ' · INV-' || lpad(v_inv::text, 6, '0'), '/walkin');
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'payment_walkin', case when v_has_sale then 'walk_in' else 'gift_card' end, coalesce(v_walk, v_tx)::text,
          jsonb_build_object('invoice', v_inv, 'amount', v_due, 'payment', v_method, 'tip', v_tip, 'gift_card', v_gift, 'cards_sold', v_cards_total));

  return jsonb_build_object('transaction_id', v_tx, 'invoice_no', v_inv, 'walk_in_id', v_walk, 'payment_method', v_method, 'payments', coalesce(v_split, '[]'::jsonb),
                            'client_name', v_name, 'client_phone', v_phone,
                            'amount', v_due, 'change', v_change, 'cards', v_cards,
                            'created_at', (select created_at from pos_transactions where id = v_tx));
end;
$$;
revoke all on function public.complete_sale(jsonb) from public, anon;
grant execute on function public.complete_sale(jsonb) to authenticated;

-- ─── 2. Reports count split payments per method ──────────────────────────────
create or replace function public.sales_report(p_from date, p_to date, p_branch uuid default null)
returns json
language plpgsql stable
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out json;
begin
  if v_owner is null then return null; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  with s as (
    select w.*,
           (w.created_at at time zone v_tz)::date as d,
           coalesce(w.subtotal, 0) as gross,
           coalesce(w.product_total, 0) as prod_gross,
           greatest(coalesce(w.subtotal, 0) - coalesce(w.product_total, 0), 0) as svc_gross,
           coalesce(w.total, 0) - coalesce(w.tax_amount, 0) as net
      from walk_ins w
     where w.user_id = v_owner
       and (w.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or w.branch_id = p_branch)
  ),
  paid as (
    select *, case when gross > 0 then net * prod_gross / gross else 0 end as prod_net,
              case when gross > 0 then net * svc_gross / gross else net end as svc_net
      from s where payment_status = 'paid'
  ),
  svc_lines as (
    select ws.service_id, sv.name, p.id as sale_id,
           p.svc_net * coalesce(ws.price, sv.price) / nullif(sum(coalesce(ws.price, sv.price)) over (partition by p.id), 0) as amount
      from paid p join walk_in_services ws on ws.walk_in_id = p.id join services sv on sv.id = ws.service_id
  ),
  prod_lines as (
    select l.item_id, l.name, l.quantity, p.id as sale_id,
           p.prod_net * l.total / nullif(sum(l.total) over (partition by p.id), 0) as amount,
           l.quantity * l.unit_cost as cost
      from paid p join walk_in_products l on l.walk_in_id = p.id
  ),
  appt as (
    select coalesce(sum(greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0)), 0) as amt, count(*) as n
      from appointments a
     where a.user_id = v_owner and a.payment_status = 'paid' and coalesce(a.status, '') <> 'cancelled'
       and a.appointment_date between p_from and p_to
       and (p_branch is null or a.branch_id = p_branch)
       and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
       and not exists (select 1 from walk_ins w where w.user_id = v_owner and w.appointment_id is null
                         and public.phone_key(w.client_phone) = public.phone_key(a.client_phone)
                         and (w.created_at at time zone v_tz)::date = a.appointment_date)
  ),
  sold as (
    select g.* from gift_cards g
     where g.owner_id = v_owner and g.refunded_at is null
       and (g.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or g.branch_id = p_branch)
  ),
  memb as (
    select coalesce(sum(t.amount), 0) as amt from membership_transactions t
     where t.owner_id = v_owner and t.type = 'payment'
       and (t.created_at at time zone v_tz)::date between p_from and p_to
       and p_branch is null
  )
  select json_build_object(
    'from', p_from, 'to', p_to,
    'sales', (select count(*) from paid) + (select n from appt),
    'refunds', (select count(*) from s where payment_status = 'refunded'),
    'refunded_amount', (select coalesce(sum(net), 0) from s where payment_status = 'refunded'),
    'gross', (select coalesce(sum(gross), 0) from paid),
    'discounts', (select coalesce(sum(discount_amount), 0) + coalesce(sum(loyalty_redeemed), 0) from paid),
    'tax', (select coalesce(sum(tax_amount), 0) from paid) + (select coalesce(sum(sale_tax), 0) from sold),
    'services', (select coalesce(round(sum(svc_net), 2), 0) from paid) + (select amt from appt),
    'products', (select coalesce(round(sum(prod_net), 2), 0) from paid),
    'memberships', (select amt from memb),
    'total', (select coalesce(round(sum(net), 2), 0) from paid) + (select amt from appt) + (select amt from memb),
    'with_products', (select count(*) from paid where prod_gross > 0),
    'by_service', coalesce((select json_agg(x order by x.amount desc) from (
        select service_id as id, name, count(*)::int as qty, round(sum(amount), 2) as amount from svc_lines group by service_id, name) x), '[]'::json),
    'by_product', coalesce((select json_agg(x order by x.amount desc) from (
        select item_id as id, name, sum(quantity) as qty, round(sum(amount), 2) as amount, round(sum(cost), 2) as cost from prod_lines group by item_id, name) x), '[]'::json),
    'by_day', coalesce((select json_agg(x order by x.d) from (
        select d, round(sum(svc_net), 2) as services, round(sum(prod_net), 2) as products from paid group by d) x), '[]'::json),
    -- money taken per payment method, from the till's payment lines (split payments counted per method;
    -- 'gift_card' = paid with a gift card). Refunded sales and refunded gift cards are left out, as elsewhere in this report.
    'by_method', coalesce((select json_agg(x order by x.amount desc) from (
        select pp.method, round(sum(pp.amount), 2) as amount, count(distinct t.id)::int as n
          from pos_transactions t join pos_payments pp on pp.transaction_id = t.id
          left join walk_ins w on w.id = t.walk_in_id
         where t.owner_id = v_owner and t.kind in ('sale', 'gift_card_sale') and pp.amount > 0
           and (t.created_at at time zone v_tz)::date between p_from and p_to
           and (p_branch is null or t.branch_id = p_branch)
           and (t.kind = 'gift_card_sale' or coalesce(w.payment_status, 'paid') = 'paid')
           and not (t.kind = 'gift_card_sale' and exists (select 1 from gift_cards g where g.transaction_id = t.id)
                    and not exists (select 1 from gift_cards g where g.transaction_id = t.id and g.refunded_at is null))
         group by pp.method) x), '[]'::json),
    'tips', (select coalesce(round(sum(tip_amount), 2), 0) from paid),
    'gift_card_redeemed', (select coalesce(round(sum(gift_card_amount), 2), 0) from paid),
    'gift_cards_sold', (select coalesce(round(sum(initial_amount), 2), 0) from sold),
    'gift_card_sale_tax', (select coalesce(round(sum(sale_tax), 2), 0) from sold)
  ) into v_out;
  return v_out;
end;
$$;

create or replace function public.tips_report(p_from date, p_to date, p_branch uuid default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_tz text; r jsonb;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'reports_pnl') or public.member_can(v_owner, 'payroll') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'INVALID_DATES'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  with t as (
    select x.amount, x.staff_id, w.id as walk_in_id, w.payment_method, w.payment_split as split, (w.created_at at time zone v_tz)::date as d
      from walk_in_tips x join walk_ins w on w.id = x.walk_in_id
     where x.owner_id = v_owner and w.payment_status = 'paid'
       and (w.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or w.branch_id = p_branch) and public.can_access_branch(w.branch_id)
  ),
  -- tips on a split payment are shared across its methods in proportion to what each paid
  tm as (
    select coalesce(payment_method, 'cash') as m, amount as a from t where split is null
    union all
    select e ->> 'method', t.amount * (e ->> 'amount')::numeric / nullif((select sum((q ->> 'amount')::numeric) from jsonb_array_elements(t.split) q), 0)
      from t, jsonb_array_elements(t.split) e where t.split is not null
  )
  select jsonb_build_object(
    'total', (select coalesce(sum(amount), 0) from t),
    'count', (select count(distinct walk_in_id) from t),
    'by_staff', coalesce((select jsonb_agg(jsonb_build_object('staff_id', s.staff_id, 'name', coalesce(st.name, 'Unassigned'), 'amount', s.amount, 'count', s.n) order by s.amount desc)
                           from (select staff_id, sum(amount) as amount, count(distinct walk_in_id) as n from t group by staff_id) s left join staff st on st.id = s.staff_id), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('date', d, 'amount', a) order by d) from (select d, sum(amount) as a from t group by d) x), '[]'::jsonb),
    'by_method', coalesce((select jsonb_agg(jsonb_build_object('method', m, 'type', public.payment_method_type(v_owner, m), 'amount', a) order by a desc)
                            from (select m, round(sum(a), 2) as a from tm group by 1) x), '[]'::jsonb)
  ) into r;
  return r;
end;
$$;
revoke all on function public.tips_report(date, date, uuid) from public, anon;
grant execute on function public.tips_report(date, date, uuid) to authenticated;

-- ─── 3. Held carts ───────────────────────────────────────────────────────────
create table if not exists public.held_carts (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles(id) on delete cascade,
  branch_id   uuid references public.branches(id) on delete cascade,
  label       text,
  client_name text,
  client_phone text,
  item_count  int not null default 0,
  total       numeric(12,2) not null default 0,
  cart        jsonb not null,
  created_by  uuid default auth.uid(),
  created_by_name text,
  created_at  timestamptz not null default now()
);
create index if not exists held_carts_owner on public.held_carts (owner_id, created_at desc);
alter table public.held_carts enable row level security;
-- no direct table access: everything goes through the functions below
revoke all on public.held_carts from anon, authenticated;

create or replace function public.held_cart_allowed(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_owner is not null and (p_owner = auth.uid() or public.member_can(p_owner, 'walkin') or public.member_is_manager(p_owner))
$$;
revoke all on function public.held_cart_allowed(uuid) from public, anon;

-- carts from before today (salon time) are cleared
create or replace function public.held_carts_purge(p_owner uuid)
returns void language sql security definer set search_path = public as $$
  delete from held_carts h using profiles p
   where h.owner_id = p_owner and p.id = p_owner
     and (h.created_at at time zone coalesce(p.salon_timezone, 'UTC'))::date < (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date
$$;
revoke all on function public.held_carts_purge(uuid) from public, anon, authenticated;

create or replace function public.hold_cart(p jsonb)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_branch uuid := nullif(p ->> 'branch_id', '')::uuid;
  v_id uuid;
  v_who text;
begin
  if not public.held_cart_allowed(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if v_branch is not null and (not exists (select 1 from branches b where b.id = v_branch and b.user_id = v_owner) or not public.can_access_branch(v_branch)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if jsonb_typeof(p -> 'cart') <> 'object' or length((p -> 'cart')::text) > 50000 then raise exception 'INVALID_CART'; end if;
  perform public.held_carts_purge(v_owner);
  if (select count(*) from held_carts where owner_id = v_owner) >= 50 then raise exception 'TOO_MANY_HELD'; end if;
  select coalesce((select nullif(btrim(m.display_name), '') from salon_members m where m.owner_id = v_owner and m.member_user_id = auth.uid() limit 1),
                  (select nullif(btrim(pr.full_name), '') from profiles pr where pr.id = auth.uid()),
                  (select u.email from auth.users u where u.id = auth.uid())) into v_who;
  insert into held_carts (owner_id, branch_id, label, client_name, client_phone, item_count, total, cart, created_by_name)
  values (v_owner, v_branch, nullif(left(btrim(coalesce(p ->> 'label', '')), 60), ''),
          nullif(left(btrim(coalesce(p ->> 'client_name', '')), 120), ''), nullif(left(btrim(coalesce(p ->> 'client_phone', '')), 40), ''),
          greatest(coalesce((p ->> 'item_count')::int, 0), 0), round(greatest(coalesce((p ->> 'total')::numeric, 0), 0), 2),
          p -> 'cart', v_who)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.hold_cart(jsonb) from public, anon;
grant execute on function public.hold_cart(jsonb) to authenticated;

-- held carts this person can see (their locations), newest first
create or replace function public.held_carts_list()
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if not public.held_cart_allowed(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  perform public.held_carts_purge(v_owner);
  return coalesce((select jsonb_agg(jsonb_build_object('id', h.id, 'branch_id', h.branch_id, 'label', h.label, 'client_name', h.client_name,
                                                        'client_phone', h.client_phone, 'item_count', h.item_count, 'total', h.total,
                                                        'created_by_name', h.created_by_name, 'created_at', h.created_at) order by h.created_at desc)
                     from held_carts h where h.owner_id = v_owner and public.can_access_branch(h.branch_id)), '[]'::jsonb);
end;
$$;
revoke all on function public.held_carts_list() from public, anon;
grant execute on function public.held_carts_list() to authenticated;

-- pick up a held cart: returns it and removes it, so two tills can't both open it
create or replace function public.take_held_cart(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_cart jsonb;
begin
  if not public.held_cart_allowed(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  delete from held_carts h where h.id = p_id and h.owner_id = v_owner and public.can_access_branch(h.branch_id)
  returning h.cart into v_cart;
  if v_cart is null then raise exception 'HELD_CART_GONE'; end if;
  return v_cart;
end;
$$;
revoke all on function public.take_held_cart(uuid) from public, anon;
grant execute on function public.take_held_cart(uuid) to authenticated;

create or replace function public.discard_held_cart(p_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if not public.held_cart_allowed(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  delete from held_carts h where h.id = p_id and h.owner_id = v_owner and public.can_access_branch(h.branch_id);
end;
$$;
revoke all on function public.discard_held_cart(uuid) from public, anon;
grant execute on function public.discard_held_cart(uuid) to authenticated;
