-- ═══════════════════════════════════════════════════════════════════════════
-- 16 Dec 2026 — Location (branch) access, everywhere
-- Run AFTER 20261215_dashboard_layouts.sql. Safe to run more than once.
--
-- Root causes this fixes:
--   1. "No location" counted as allowed: a person limited to Location A could open a shift with no
--      location and saw every record without one.
--   2. The check looked at the person's membership in any salon, not the salon they're working in.
--   3. Only appointments, sales and expenses were limited by location; till transactions' no-location
--      rows, gift cards, wallet history, attendance, waitlist, reviews, staff, clients and the list of
--      locations itself were not. Some writes from server functions skipped the check.
--   4. The Sales report had no permission check; payroll and expenses were readable by any team member.
--
-- How it works now (one rule, used by every table and function):
--   • my_branch_ids(): the locations of the signed-in person in the current salon.
--     null = all (owner; team members set to "All locations"; or assigned to every location).
--   • can_access_branch(b): b is one of them. For someone limited to locations, "no location" is NOT allowed.
--   • Reads: every table with a location has a "Branch access" rule using it; staff and clients carry
--     the locations they belong to.
--   • Writes: one guard on every location table fills in the location when there is only one possible
--     and refuses a missing or unassigned location, whoever writes (page or server function).
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. The rule ─────────────────────────────────────────────────────────────
create or replace function public.my_branch_ids()
returns uuid[]
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid; v_list uuid[]; v_found boolean; v_all uuid[];
begin
  if auth.uid() is null or public.is_service_role() then return null; end if;
  v_owner := public.get_effective_owner_id();
  if v_owner is null or v_owner = auth.uid() then return null; end if;           -- the owner: everything
  select true, coalesce(nullif(m.branch_ids, '{}'::uuid[]), case when m.branch_id is not null then array[m.branch_id] end)
    into v_found, v_list
    from salon_members m where m.member_user_id = auth.uid() and m.owner_id = v_owner and m.status = 'active' limit 1;
  if not coalesce(v_found, false) then return '{}'::uuid[]; end if;            -- not on this salon's team: nothing
  if v_list is null then return null; end if;                                   -- "All locations"
  select coalesce(array_agg(b.id), '{}'::uuid[]) into v_all from branches b where b.user_id = v_owner;
  v_list := array(select x from unnest(v_list) x where x = any (v_all));        -- only this salon's locations
  if cardinality(v_all) > 0 and v_all <@ v_list then return null; end if;       -- assigned to every location
  return v_list;
end;
$$;
revoke all on function public.my_branch_ids() from public, anon;
grant execute on function public.my_branch_ids() to authenticated;

create or replace function public.can_access_branch(p_branch uuid)
returns boolean
language plpgsql stable security definer set search_path = public
as $$
declare v uuid[] := public.my_branch_ids();
begin
  return v is null or (p_branch is not null and p_branch = any (v));
end;
$$;
grant execute on function public.can_access_branch(uuid) to authenticated, anon;

-- a report's location filter: none (= all of mine) or one of mine
create or replace function public.branch_param_ok(p_branch uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_branch is null or public.can_access_branch(p_branch)
$$;
grant execute on function public.branch_param_ok(uuid) to authenticated;

-- a missing location filled in when only one is possible: the salon's only location, or the person's only one
create or replace function public.resolve_branch(p_owner uuid, p_branch uuid)
returns uuid
language plpgsql stable security definer set search_path = public
as $$
declare v uuid; v_mine uuid[];
begin
  if p_branch is not null then return p_branch; end if;
  select case when count(*) = 1 then min(b.id::text)::uuid end into v from branches b where b.user_id = p_owner;
  if v is null then
    v_mine := public.my_branch_ids();
    if v_mine is not null and cardinality(v_mine) = 1 then v := v_mine[1]; end if;
  end if;
  return v;
end;
$$;
revoke all on function public.resolve_branch(uuid, uuid) from public, anon;

-- ─── 2. One guard for every write to a location table ────────────────────────
-- argument: the table's salon column (user_id or owner_id)
create or replace function public.row_branch_guard()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := nullif(to_jsonb(new) ->> tg_argv[0], '')::uuid;
begin
  if tg_op = 'UPDATE' and new.branch_id is not distinct from old.branch_id then return new; end if;
  new.branch_id := public.resolve_branch(v_owner, new.branch_id);
  if new.branch_id is not null and not exists (select 1 from branches b where b.id = new.branch_id and b.user_id = v_owner) then
    raise exception 'That location isn’t part of this salon (BRANCH_NOT_ALLOWED)';
  end if;
  if not public.can_access_branch(new.branch_id) then
    if new.branch_id is null then raise exception 'Choose a location (CHOOSE_LOCATION)'; end if;
    raise exception 'You don’t have access to that location (BRANCH_NOT_ALLOWED)';
  end if;
  return new;
end;
$$;

do $$
declare t record;
begin
  for t in select * from (values ('appointments', 'user_id'), ('walk_ins', 'user_id'), ('expenses', 'user_id'), ('pos_transactions', 'owner_id'),
                                 ('gift_cards', 'owner_id'), ('waitlist_entries', 'owner_id'),
                                 ('shifts', 'owner_id'), ('held_carts', 'owner_id')) v(tbl, col)
  loop
    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t.tbl and column_name = 'branch_id')
       and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t.tbl and column_name = t.col) then
      execute format('drop trigger if exists trg_0_branch_guard on public.%I', t.tbl);
      -- "trg_0_" runs before the table's other triggers (they fire in name order)
      execute format('create trigger trg_0_branch_guard before insert or update of branch_id on public.%I for each row execute function public.row_branch_guard(%L)', t.tbl, t.col);
    end if;
  end loop;
end $$;

-- ─── 3. Staff and clients belong to locations ────────────────────────────────
alter table public.staff add column if not exists branch_ids uuid[];      -- null = works at every location
alter table public.clients add column if not exists branch_ids uuid[];    -- where the client has been served
create index if not exists clients_branch_ids on public.clients using gin (branch_ids);

-- a client becomes part of each location that serves them
create or replace function public.client_branch_track()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.branch_id is not null and coalesce(new.client_phone, '') <> '' then
    update clients c set branch_ids = array_append(coalesce(c.branch_ids, '{}'::uuid[]), new.branch_id)
     where c.user_id = new.user_id and public.phone_key(c.phone) = public.phone_key(new.client_phone)
       and not (new.branch_id = any (coalesce(c.branch_ids, '{}'::uuid[])));
  end if;
  return new;
end;
$$;
drop trigger if exists trg_client_branch_track on public.appointments;
create trigger trg_client_branch_track after insert or update of branch_id, client_phone on public.appointments for each row execute function public.client_branch_track();
drop trigger if exists trg_client_branch_track on public.walk_ins;
create trigger trg_client_branch_track after insert or update of branch_id, client_phone on public.walk_ins for each row execute function public.client_branch_track();

-- a client added by someone limited to locations belongs to those locations
create or replace function public.client_branch_default()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.branch_ids is null then new.branch_ids := public.my_branch_ids(); end if;
  return new;
end;
$$;
drop trigger if exists trg_client_branch_default on public.clients;
create trigger trg_client_branch_default before insert on public.clients for each row execute function public.client_branch_default();

-- existing clients: the locations they were served at
update public.clients c set branch_ids = x.ids
  from (select c2.id, array_agg(distinct v.branch_id) as ids
          from public.clients c2
          join (select user_id, client_phone, branch_id from public.appointments where branch_id is not null
                union all select user_id, client_phone, branch_id from public.walk_ins where branch_id is not null) v
            on v.user_id = c2.user_id and public.phone_key(v.client_phone) = public.phone_key(c2.phone)
         group by c2.id) x
 where c.id = x.id and c.branch_ids is distinct from x.ids and (c.branch_ids is null or not (x.ids <@ c.branch_ids));

-- ─── 4. Reading: the same rule on every table with a location ────────────────
-- ("(select …)" makes the database work out the person's locations once per query, not once per row)
do $$
declare t text;
begin
  foreach t in array array['appointments', 'walk_ins', 'expenses', 'pos_transactions', 'gift_cards', 'waitlist_entries'] loop
    execute format('drop policy if exists "Branch access" on public.%I', t);
    execute format('create policy "Branch access" on public.%I as restrictive for all to authenticated
                      using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()))
                      with check ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()))', t);
  end loop;
end $$;

drop policy if exists "Branch access" on public.wallet_ledger;
create policy "Branch access" on public.wallet_ledger as restrictive for select to authenticated
  using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()));

drop policy if exists "Branch access" on public.walk_in_products;
create policy "Branch access" on public.walk_in_products as restrictive for select to authenticated
  using ((select public.my_branch_ids()) is null or exists (select 1 from walk_ins w where w.id = walk_in_products.walk_in_id));

drop policy if exists "Branch access" on public.reviews;
create policy "Branch access" on public.reviews as restrictive for select to authenticated
  using ((select public.my_branch_ids()) is null
         or exists (select 1 from appointments a where a.id = reviews.appointment_id)
         or exists (select 1 from walk_ins w where w.id = reviews.walk_in_id));

-- attendance and payroll belong to a person: visible when that team member is (staff "Works at")
drop trigger if exists trg_0_branch_guard on public.attendance;
drop policy if exists "Branch access" on public.attendance;
create policy "Branch access" on public.attendance as restrictive for all to authenticated
  using ((select public.my_branch_ids()) is null or exists (select 1 from staff st where st.id = attendance.staff_id));
drop policy if exists "Branch access" on public.payroll_entries;
create policy "Branch access" on public.payroll_entries as restrictive for all to authenticated
  using ((select public.my_branch_ids()) is null or exists (select 1 from staff st where st.id = payroll_entries.staff_id));

-- memberships and packages are sold salon-wide (no location): their money is for people with every location
drop policy if exists "Branch access" on public.membership_transactions;
create policy "Branch access" on public.membership_transactions as restrictive for select to authenticated
  using ((select public.my_branch_ids()) is null);

-- the list of locations: only your own (public booking pages are unaffected)
drop policy if exists "Branch access" on public.branches;
create policy "Branch access" on public.branches as restrictive for select to authenticated
  using ((select public.my_branch_ids()) is null or array[id] <@ (select public.my_branch_ids()));

drop policy if exists "Branch access" on public.staff;
create policy "Branch access" on public.staff as restrictive for all to authenticated
  using ((select public.my_branch_ids()) is null or staff.branch_ids is null or staff.branch_ids && (select public.my_branch_ids()))
  with check ((select public.my_branch_ids()) is null or staff.branch_ids is null or staff.branch_ids <@ (select public.my_branch_ids()));

drop policy if exists "Branch access" on public.clients;
create policy "Branch access" on public.clients as restrictive for all to authenticated
  using ((select public.my_branch_ids()) is null or clients.branch_ids && (select public.my_branch_ids()))
  with check ((select public.my_branch_ids()) is null or clients.branch_ids && (select public.my_branch_ids()));

-- ─── 5. Roles: money pages need the matching permission ──────────────────────
drop policy if exists "Module access" on public.expenses;
create policy "Module access" on public.expenses as restrictive for select to authenticated
  using (user_id = auth.uid() or public.member_can(user_id, 'expenses') or public.member_can(user_id, 'reports_pnl') or public.member_is_manager(user_id));
drop policy if exists "Module access" on public.payroll_entries;
create policy "Module access" on public.payroll_entries as restrictive for select to authenticated
  using (user_id = auth.uid() or public.member_can(user_id, 'payroll') or public.member_can(user_id, 'reports_pnl') or public.member_is_manager(user_id));

-- ─── 6. Functions that work across tables use the same rule ─────────────────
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
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  perform set_config('snipforce.complete_sale', '1', true);   -- this transaction writes its own till records
  v_branch := public.resolve_branch(v_owner, v_branch);   -- the only possible location, when none was chosen
  if v_branch is null and not public.can_access_branch(v_branch) then raise exception 'CHOOSE_LOCATION'; end if;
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
  values (v_owner, auth.uid(), 'payment_walkin', case when v_has_sale then 'walk_in' else 'gift_card' end, coalesce(v_walk, v_tx)::text,
          jsonb_build_object('invoice', v_inv, 'amount', v_due, 'payment', v_method, 'tip', v_tip, 'gift_card', v_gift, 'cards_sold', v_cards_total));

  return jsonb_build_object('transaction_id', v_tx, 'invoice_no', v_inv, 'walk_in_id', v_walk, 'payment_method', v_method, 'payments', coalesce(v_split, '[]'::jsonb),
                            'client_name', v_name, 'client_phone', v_phone,
                            'amount', v_due, 'change', v_change, 'change_to_wallet', v_kept, 'wallet_balance', v_wallet_after, 'cards', v_cards,
                            'created_at', (select created_at from pos_transactions where id = v_tx));
end;
$$;
revoke all on function public.complete_sale(jsonb) from public, anon;
grant execute on function public.complete_sale(jsonb) to authenticated;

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
  -- reports: owner, or a role with Reports; a location filter must be one of theirs (rows are limited by table rules too)
  if auth.uid() is not null and auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl') then raise exception 'NOT_ALLOWED'; end if;
  if not public.branch_param_ok(p_branch) then raise exception 'NOT_ALLOWED'; end if;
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
     where t.owner_id = v_owner and t.revenue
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
    'gift_card_sale_tax', (select coalesce(round(sum(sale_tax), 2), 0) from sold),
    -- wallet: money clients put in (owed to them, not sales) and wallet money spent on sales (already inside the sales above)
    'wallet_topped_up', (select coalesce(round(sum(l.amount), 2), 0) from wallet_ledger l
                          where l.owner_id = v_owner and l.kind in ('topup', 'change') and (l.created_at at time zone v_tz)::date between p_from and p_to
                            and (p_branch is null or l.branch_id = p_branch)),
    'wallet_used', (select coalesce(round(sum(pp.amount), 2), 0) from pos_transactions t join pos_payments pp on pp.transaction_id = t.id
                     left join walk_ins w on w.id = t.walk_in_id
                    where t.owner_id = v_owner and t.kind = 'sale' and pp.method = 'wallet' and coalesce(w.payment_status, 'paid') = 'paid'
                      and (t.created_at at time zone v_tz)::date between p_from and p_to and (p_branch is null or t.branch_id = p_branch))
  ) into v_out;
  return v_out;
end;
$$;

create or replace function public.shift_current(p_branch uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_id uuid; r jsonb;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if not public.can_access_branch(p_branch) then raise exception 'NOT_ALLOWED'; end if;
  select id into v_id from shifts where owner_id = v_owner and status = 'open' and branch_id is not distinct from p_branch;
  if v_id is null then return jsonb_build_object('enabled', public.shifts_on(v_owner), 'shift', null); end if;
  r := public.shift_summary(v_id);
  -- the expected cash is for the person who checks the count, not the one counting
  if not public.shift_supervisor(v_owner) then r := r - 'expected_cash'; end if;
  return jsonb_build_object('enabled', public.shifts_on(v_owner), 'shift', r, 'can_see_expected', public.shift_supervisor(v_owner));
end;
$$;
revoke all on function public.shift_current(uuid) from public, anon;
grant execute on function public.shift_current(uuid) to authenticated;

create or replace function public.shift_open(p_branch uuid, p_float numeric, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_id uuid;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  -- the drawer belongs to a location this person is assigned to ("no location" only where that means the whole salon)
  p_branch := public.resolve_branch(v_owner, p_branch);
  if (p_branch is not null and not exists (select 1 from branches b where b.id = p_branch and b.user_id = v_owner)) or not public.can_access_branch(p_branch) then
    raise exception 'NOT_ALLOWED';
  end if;
  if coalesce(p_float, -1) < 0 or p_float > 10000000 then raise exception 'INVALID_AMOUNT'; end if;
  if exists (select 1 from shifts where owner_id = v_owner and status = 'open' and branch_id is not distinct from p_branch) then
    raise exception 'SHIFT_ALREADY_OPEN';
  end if;
  insert into shifts (owner_id, branch_id, opening_float, opening_note, opened_by_name)
  values (v_owner, p_branch, round(p_float, 2), nullif(left(btrim(coalesce(p_note, '')), 300), ''), public.actor_name(v_owner))
  returning id into v_id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'shift_open', 'shift', v_id::text, jsonb_build_object('float', round(p_float, 2), 'branch', p_branch));
  return public.shift_current(p_branch);
exception when unique_violation then raise exception 'SHIFT_ALREADY_OPEN';
end;
$$;
revoke all on function public.shift_open(uuid, numeric, text) from public, anon;
grant execute on function public.shift_open(uuid, numeric, text) to authenticated;

create or replace function public.shift_cash_move(p_shift uuid, p_kind text, p_amount numeric, p_reason text default null, p_staff uuid default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); s shifts%rowtype; v_staff text;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into s from shifts where id = p_shift and owner_id = v_owner for update;
  if not found or not public.can_access_branch(s.branch_id) then raise exception 'NOT_ALLOWED'; end if;
  if s.status <> 'open' then raise exception 'SHIFT_CLOSED'; end if;
  if p_kind not in ('cash_in', 'cash_out', 'tips_payout') then raise exception 'INVALID_KIND'; end if;
  if coalesce(round(p_amount, 2), 0) <= 0 or p_amount > 10000000 then raise exception 'INVALID_AMOUNT'; end if;
  if p_kind = 'tips_payout' then
    select name into v_staff from staff where id = p_staff and user_id = v_owner;
    if v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
  elsif length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'REASON_REQUIRED';
  end if;
  insert into shift_cash_moves (owner_id, shift_id, kind, amount, reason, staff_id, staff_name, created_by_name)
  values (v_owner, s.id, p_kind, round(p_amount, 2), nullif(left(btrim(coalesce(p_reason, '')), 300), ''),
          case when p_kind = 'tips_payout' then p_staff end, v_staff, public.actor_name(v_owner));
  return public.shift_current(s.branch_id);
end;
$$;
revoke all on function public.shift_cash_move(uuid, text, numeric, text, uuid) from public, anon;
grant execute on function public.shift_cash_move(uuid, text, numeric, text, uuid) to authenticated;

create or replace function public.shift_close(p_shift uuid, p_counted numeric, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); s shifts%rowtype; v_sum jsonb; v_expected numeric;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into s from shifts where id = p_shift and owner_id = v_owner for update;
  if not found or not public.can_access_branch(s.branch_id) then raise exception 'NOT_ALLOWED'; end if;
  if s.status <> 'open' then raise exception 'SHIFT_CLOSED'; end if;
  if coalesce(p_counted, -1) < 0 or p_counted > 100000000 then raise exception 'INVALID_AMOUNT'; end if;
  v_sum := public.shift_summary(s.id);
  v_expected := (v_sum ->> 'expected_cash')::numeric;
  update shifts set status = 'closed', closed_at = now(), closed_by = auth.uid(), closed_by_name = public.actor_name(v_owner),
                    expected_cash = v_expected, counted_cash = round(p_counted, 2), difference = round(p_counted - v_expected, 2),
                    closing_note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
   where id = s.id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'shift_close', 'shift', s.id::text, jsonb_build_object('expected', v_expected, 'counted', round(p_counted, 2)));
  return public.shift_summary(s.id);
end;
$$;
revoke all on function public.shift_close(uuid, numeric, text) from public, anon;
grant execute on function public.shift_close(uuid, numeric, text) to authenticated;

create or replace function public.shift_report(p_shift uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); s shifts%rowtype; r jsonb;
begin
  if not (public.shift_staff(v_owner) or public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  select * into s from shifts where id = p_shift and owner_id = v_owner;
  if not found or not public.can_access_branch(s.branch_id) then raise exception 'NOT_ALLOWED'; end if;
  r := public.shift_summary(s.id);
  if s.status = 'open' and not public.shift_supervisor(v_owner) then r := r - 'expected_cash'; end if;
  return r;
end;
$$;
revoke all on function public.shift_report(uuid) from public, anon;
grant execute on function public.shift_report(uuid) to authenticated;

create or replace function public.client_wallet(p_phone text)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); c clients%rowtype;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'walkin') or public.member_can(v_owner, 'clients') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  select * into c from clients where user_id = v_owner and public.phone_key(phone) = public.phone_key(p_phone) order by created_at limit 1;
  if not found then return jsonb_build_object('client_id', null, 'balance', 0, 'history', '[]'::jsonb); end if;
  return jsonb_build_object('client_id', c.id, 'balance', coalesce(c.wallet_balance, 0),
    'history', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'kind', l.kind, 'amount', l.amount, 'balance_after', l.balance_after, 'note', l.note,
                                                             'by', l.created_by_name, 'at', l.created_at,
                                                             'invoice_no', (select t.invoice_no from pos_transactions t where t.id = l.transaction_id),
                                                             'transaction_id', l.transaction_id) order by l.created_at desc)
                         from (select * from wallet_ledger where client_id = c.id and public.can_access_branch(branch_id) order by created_at desc limit 100) l), '[]'::jsonb));
end;
$$;
revoke all on function public.client_wallet(text) from public, anon;
grant execute on function public.client_wallet(text) to authenticated;

create or replace function public.client_lookup(p_phone text)
returns json
language sql stable security definer
set search_path = public
as $$
  -- Checkout and booking recognise a client by their exact phone number at any location (their wallet,
  -- loyalty and memberships are salon-wide), but past visits only come from this person's locations.
  with o as (select public.get_effective_owner_id() as id), k as (select public.phone_key(p_phone) as v),
       ok as (select (select id from o) is not null and ((select id from o) = auth.uid() or public.member_can((select id from o), 'walkin')
              or public.member_can((select id from o), 'appointments') or public.member_can((select id from o), 'calendar')
              or public.member_can((select id from o), 'clients') or public.member_is_manager((select id from o))) as v)
  select case when not (select v from ok) or (select v from k) is null or length((select v from k)) < 7 then null else json_build_object(
    'key', (select v from k),
    'client', (select json_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'wallet_balance', coalesce(c.wallet_balance, 0), 'loyalty_balance', coalesce(c.loyalty_balance, 0))
                 from clients c where c.user_id = (select id from o) and phone_key(c.phone) = (select v from k)
                 order by c.created_at desc limit 1),
    'history', (select json_build_object('name', h.nm, 'phone', h.ph) from (
                   select w.client_name as nm, w.client_phone as ph, w.created_at as ts from walk_ins w
                    where w.user_id = (select id from o) and phone_key(w.client_phone) = (select v from k) and coalesce(w.client_name, '') <> '' and public.can_access_branch(w.branch_id)
                   union all
                   select a.client_name, a.client_phone, a.created_at from appointments a
                    where a.user_id = (select id from o) and phone_key(a.client_phone) = (select v from k) and coalesce(a.client_name, '') <> '' and public.can_access_branch(a.branch_id)
                 ) h order by h.ts desc limit 1),
    'membership_ids', coalesce((select json_agg(m.id) from client_memberships m
                 where m.owner_id = (select id from o) and m.status = 'active' and phone_key(m.client_phone) = (select v from k)), '[]'::json),
    'package_ids', coalesce((select json_agg(cp.id) from client_packages cp
                 where cp.owner_id = (select id from o) and cp.status = 'active'
                   and (cp.expiry_date is null or cp.expiry_date >= current_date)
                   and phone_key(cp.client_phone) = (select v from k)), '[]'::json)
  ) end
$$;
grant execute on function public.client_lookup(text) to authenticated;
revoke all on function public.client_lookup(text) from public, anon;

-- ─── 7. Shifts and held orders without a location, in salons with exactly one location ─
-- (new rows get the location automatically from now on; these tables have no other triggers)
update public.shifts s set branch_id = b.id
  from (select user_id, min(id::text)::uuid as id from public.branches group by user_id having count(*) = 1) b
 where s.owner_id = b.user_id and s.branch_id is null
   and not (s.status = 'open' and exists (select 1 from public.shifts o where o.owner_id = s.owner_id and o.status = 'open' and o.branch_id = b.id));
update public.held_carts h set branch_id = b.id
  from (select user_id, min(id::text)::uuid as id from public.branches group by user_id having count(*) = 1) b
 where h.owner_id = b.user_id and h.branch_id is null;
