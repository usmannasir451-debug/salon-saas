-- 10 Dec 2026 — POS foundations (Phase 0 of the premium POS round)
--
-- 1. Feature switches per salon (profiles.features)
-- 2. Till transactions + payment lines: one row per payment event at the till (sale, gift-card-only sale, refund),
--    one line per payment method. Every money report, receipt and (later) shift reads these.
-- 3. Invoice numbers per salon (INV-000001 …), back-filled for past sales.
-- 4. complete_sale(): the whole checkout saved in ONE database transaction (all or nothing).
-- 5. refund_sale(): also reverses gift card use, cancels unused gift cards bought in the sale,
--    gives back redeemed loyalty points and records the refund as a till transaction.
--
-- Safe to run more than once. Existing sales are not changed; they get an invoice number and payment lines
-- worked out from what they already store. Run after 20261206_gift_card_checkout.sql.

-- ─── 1. Feature switches ─────────────────────────────────────────────────────
alter table public.profiles add column if not exists features jsonb not null default '{}'::jsonb;

-- true/false for a switch; a missing key means the default given
create or replace function public.salon_feature(p_owner uuid, p_key text, p_default boolean default true)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select (features ->> p_key)::boolean from public.profiles where id = p_owner), p_default)
$$;
grant execute on function public.salon_feature(uuid, text, boolean) to authenticated;

-- ─── 2. Till transactions and payment lines ──────────────────────────────────
create table if not exists public.invoice_counters (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  last_no  bigint not null default 0
);
alter table public.invoice_counters enable row level security;   -- no policies: only database functions touch it

create table if not exists public.pos_transactions (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references public.profiles(id) on delete cascade,
  branch_id     uuid references public.branches(id) on delete set null,
  invoice_no    bigint not null,
  kind          text not null check (kind in ('sale', 'gift_card_sale', 'refund')),
  walk_in_id    uuid references public.walk_ins(id) on delete set null,
  refund_of     uuid references public.pos_transactions(id) on delete set null,
  client_name   text,
  client_phone  text,
  amount        numeric(12,2) not null default 0,          -- money taken (refund: negative)
  tendered      numeric(12,2) check (tendered is null or tendered >= 0),   -- cash handed over
  change_given  numeric(12,2) not null default 0 check (change_given >= 0),
  created_by    uuid,
  created_at    timestamptz not null default now()
);
create unique index if not exists pos_transactions_invoice on public.pos_transactions (owner_id, invoice_no);
create index if not exists pos_transactions_owner_time on public.pos_transactions (owner_id, created_at desc);
create index if not exists pos_transactions_walk_in on public.pos_transactions (walk_in_id) where walk_in_id is not null;
alter table public.pos_transactions enable row level security;
drop policy if exists "Team reads till transactions" on public.pos_transactions;
create policy "Team reads till transactions" on public.pos_transactions for select
  using (owner_id = public.get_effective_owner_id() and public.can_access_branch(branch_id));

create table if not exists public.pos_payments (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles(id) on delete cascade,
  transaction_id  uuid not null references public.pos_transactions(id) on delete cascade,
  method          text not null check (method ~ '^[a-z0-9_]{2,40}$'),
  method_type     text not null check (method_type in ('cash', 'card', 'bank_transfer', 'gift_card', 'wallet', 'other')),
  amount          numeric(12,2) not null,                   -- signed: refunds are negative
  created_at      timestamptz not null default now()
);
create index if not exists pos_payments_tx on public.pos_payments (transaction_id);
create index if not exists pos_payments_owner_time on public.pos_payments (owner_id, created_at desc);
alter table public.pos_payments enable row level security;
drop policy if exists "Team reads payment lines" on public.pos_payments;
create policy "Team reads payment lines" on public.pos_payments for select
  using (owner_id = public.get_effective_owner_id()
         and exists (select 1 from public.pos_transactions t where t.id = transaction_id and public.can_access_branch(t.branch_id)));

grant select on public.pos_transactions, public.pos_payments to authenticated;

alter table public.gift_cards add column if not exists transaction_id uuid references public.pos_transactions(id) on delete set null;

-- What kind of money a salon's payment method is (cash / card / bank transfer / other), from Settings → Payment methods
create or replace function public.payment_method_type(p_owner uuid, p_method text)
returns text language sql stable security definer set search_path = public as $$
  select case
    when p_method = 'gift_card' then 'gift_card'
    when p_method = 'wallet' then 'wallet'
    else coalesce(
      (select m ->> 'type' from public.profiles pr, jsonb_array_elements(case when jsonb_typeof(pr.payment_methods) = 'array' then pr.payment_methods else '[]'::jsonb end) m
        where pr.id = p_owner and m ->> 'value' = p_method and m ->> 'type' in ('cash', 'card', 'bank_transfer', 'other') limit 1),
      case when p_method = 'cash' then 'cash' when p_method = 'card' then 'card'
           when p_method ~ '(bank|transfer|jazz|easypaisa|raast|ibft)' then 'bank_transfer'
           when p_method ~ '(card|visa|master|pos|terminal)' then 'card' else 'other' end)
  end
$$;

create or replace function public.next_invoice_no(p_owner uuid)
returns bigint language plpgsql volatile security definer set search_path = public as $$
declare v bigint;
begin
  insert into public.invoice_counters (owner_id, last_no) values (p_owner, 1)
  on conflict (owner_id) do update set last_no = public.invoice_counters.last_no + 1
  returning last_no into v;
  return v;
end;
$$;
revoke all on function public.next_invoice_no(uuid) from public, anon, authenticated;

-- ─── 3. Back-fill past sales (only rows not yet back-filled) ─────────────────
do $$
declare r record; v_tx uuid; v_ref uuid; v_money numeric; v_cards numeric; v_type text;
begin
  -- sales, oldest first, so invoice numbers follow time
  for r in
    select w.* from public.walk_ins w
     where w.payment_status in ('paid', 'refunded')
       and not exists (select 1 from public.pos_transactions t where t.walk_in_id = w.id)
     order by w.created_at, w.id
  loop
    select coalesce(sum(g.initial_amount + g.sale_tax), 0) into v_cards from public.gift_cards g where g.walk_in_id = r.id;
    v_money := round(coalesce(r.total, 0) - coalesce(r.gift_card_amount, 0) + coalesce(r.tip_amount, 0) + v_cards, 2);
    insert into public.pos_transactions (owner_id, branch_id, invoice_no, kind, walk_in_id, client_name, client_phone, amount, created_at)
    values (r.user_id, r.branch_id, public.next_invoice_no(r.user_id), 'sale', r.id, r.client_name, r.client_phone,
            greatest(v_money, 0), r.created_at)
    returning id into v_tx;
    if v_money > 0 and coalesce(r.payment_method, 'cash') <> 'gift_card' then
      v_type := public.payment_method_type(r.user_id, coalesce(r.payment_method, 'cash'));
      insert into public.pos_payments (owner_id, transaction_id, method, method_type, amount, created_at)
      values (r.user_id, v_tx, coalesce(r.payment_method, 'cash'), v_type, v_money, r.created_at);
    end if;
    if coalesce(r.gift_card_amount, 0) > 0 then
      insert into public.pos_payments (owner_id, transaction_id, method, method_type, amount, created_at)
      values (r.user_id, v_tx, 'gift_card', 'gift_card', r.gift_card_amount, r.created_at);
    end if;
    update public.gift_cards set transaction_id = v_tx where walk_in_id = r.id and transaction_id is null;
    -- a refunded sale gets its refund transaction too
    if r.payment_status = 'refunded' then
      select coalesce(sum(g.initial_amount + g.sale_tax), 0) into v_cards from public.gift_cards g where g.walk_in_id = r.id and g.refunded_at is not null;
      v_money := round(coalesce(r.total, 0) - coalesce(r.gift_card_amount, 0) + coalesce(r.tip_amount, 0) + v_cards, 2);
      insert into public.pos_transactions (owner_id, branch_id, invoice_no, kind, walk_in_id, refund_of, client_name, client_phone, amount, created_at)
      values (r.user_id, r.branch_id, public.next_invoice_no(r.user_id), 'refund', r.id, v_tx, r.client_name, r.client_phone,
              -greatest(v_money, 0), coalesce(r.refunded_at, r.created_at))
      returning id into v_ref;
      if v_money > 0 and coalesce(r.payment_method, 'cash') <> 'gift_card' then
        insert into public.pos_payments (owner_id, transaction_id, method, method_type, amount, created_at)
        values (r.user_id, v_ref, coalesce(r.payment_method, 'cash'), public.payment_method_type(r.user_id, coalesce(r.payment_method, 'cash')), -v_money, coalesce(r.refunded_at, r.created_at));
      end if;
      if coalesce(r.gift_card_amount, 0) > 0 then
        insert into public.pos_payments (owner_id, transaction_id, method, method_type, amount, created_at)
        values (r.user_id, v_ref, 'gift_card', 'gift_card', -r.gift_card_amount, coalesce(r.refunded_at, r.created_at));
      end if;
    end if;
  end loop;
  -- gift cards sold on their own (no sale)
  for r in
    select g.* from public.gift_cards g
     where g.walk_in_id is null and g.transaction_id is null
     order by g.created_at, g.id
  loop
    v_money := round(r.initial_amount + r.sale_tax, 2);
    insert into public.pos_transactions (owner_id, branch_id, invoice_no, kind, client_name, client_phone, amount, created_by, created_at)
    values (r.owner_id, r.branch_id, public.next_invoice_no(r.owner_id), 'gift_card_sale', r.purchaser_name, r.purchaser_phone, v_money, r.sold_by, r.created_at)
    returning id into v_tx;
    insert into public.pos_payments (owner_id, transaction_id, method, method_type, amount, created_at)
    values (r.owner_id, v_tx, coalesce(nullif(r.payment_method, ''), 'cash'), public.payment_method_type(r.owner_id, coalesce(nullif(r.payment_method, ''), 'cash')), v_money, r.created_at);
    update public.gift_cards set transaction_id = v_tx where id = r.id;
  end loop;
end $$;


-- Sales saved the old way (an app version from before this update, still open in a browser) still get an
-- invoice number and payment lines, so nothing is missing from Orders, receipts or reports.
create or replace function public.pos_legacy_walk_in()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_tx uuid; v_money numeric;
begin
  if current_setting('snipforce.complete_sale', true) = '1' or new.payment_status <> 'paid' then return new; end if;
  v_money := round(coalesce(new.total, 0) - coalesce(new.gift_card_amount, 0) + coalesce(new.tip_amount, 0), 2);
  insert into pos_transactions (owner_id, branch_id, invoice_no, kind, walk_in_id, client_name, client_phone, amount, created_by, created_at)
  values (new.user_id, new.branch_id, public.next_invoice_no(new.user_id), 'sale', new.id, new.client_name, new.client_phone, greatest(v_money, 0), auth.uid(), new.created_at)
  returning id into v_tx;
  if v_money > 0 and coalesce(new.payment_method, 'cash') <> 'gift_card' then
    insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
    values (new.user_id, v_tx, coalesce(new.payment_method, 'cash'), public.payment_method_type(new.user_id, coalesce(new.payment_method, 'cash')), v_money);
  end if;
  if coalesce(new.gift_card_amount, 0) > 0 then
    insert into pos_payments (owner_id, transaction_id, method, method_type, amount) values (new.user_id, v_tx, 'gift_card', 'gift_card', new.gift_card_amount);
  end if;
  return new;
end;
$$;
drop trigger if exists trg_pos_legacy_walk_in on public.walk_ins;
create trigger trg_pos_legacy_walk_in after insert on public.walk_ins for each row execute function public.pos_legacy_walk_in();

create or replace function public.pos_legacy_gift_card()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_tx uuid; v_money numeric := round(new.initial_amount + coalesce(new.sale_tax, 0), 2); v_method text := coalesce(nullif(new.payment_method, ''), 'cash');
begin
  if current_setting('snipforce.complete_sale', true) = '1' then return new; end if;
  if new.walk_in_id is not null then
    select id into v_tx from pos_transactions where walk_in_id = new.walk_in_id and kind = 'sale' order by created_at limit 1;
  end if;
  if v_tx is null then
    insert into pos_transactions (owner_id, branch_id, invoice_no, kind, client_name, client_phone, amount, created_by)
    values (new.owner_id, new.branch_id, public.next_invoice_no(new.owner_id), 'gift_card_sale', new.purchaser_name, new.purchaser_phone, v_money, auth.uid())
    returning id into v_tx;
  else
    update pos_transactions set amount = amount + v_money where id = v_tx;
  end if;
  insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
  values (new.owner_id, v_tx, v_method, public.payment_method_type(new.owner_id, v_method), v_money);
  update gift_cards set transaction_id = v_tx where id = new.id;
  return new;
end;
$$;
drop trigger if exists trg_pos_legacy_gift_card on public.gift_cards;
create trigger trg_pos_legacy_gift_card after insert on public.gift_cards for each row execute function public.pos_legacy_gift_card();

-- ─── 4. complete_sale: the whole checkout in one transaction ─────────────────
-- p = {
--   client_name, client_phone, client_email, staff_id, branch_id, appointment_id, deal_id, notes,
--   subtotal, service_total, product_total, discount_type, discount_value, discount_amount, discount_reason,
--   loyalty_redeemed, loyalty_earned, tax_amount, total, tip_amount,
--   services: [{service_id, price, options}], products: [{item_id, name, quantity, unit_price}],
--   membership_redemptions: [{membership_id, service_id, amount, service_name}],
--   package_redemptions: [{client_package_id, service_id}],
--   balance_use: {membership_id, amount},
--   gift_card: {code, amount},
--   new_cards: [{amount, tax, code, buyer_name, buyer_phone, recipient_name, expires, note}],
--   payments: [{method, amount}], tendered
-- }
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

  -- payments must add up to what is due; only one method in this version (split payments come next)
  for x in select * from jsonb_array_elements(coalesce(p -> 'payments', '[]')) loop
    if coalesce(x ->> 'method', '') !~ '^[a-z0-9_]{2,40}$' or x ->> 'method' in ('gift_card', 'wallet') then raise exception 'INVALID_PAYMENT'; end if;
    if coalesce((x ->> 'amount')::numeric, -1) < 0 then raise exception 'INVALID_PAYMENT'; end if;
    v_paid := v_paid + round((x ->> 'amount')::numeric, 2);
    if public.payment_method_type(v_owner, x ->> 'method') = 'cash' then v_cash := v_cash + round((x ->> 'amount')::numeric, 2); end if;
  end loop;
  if abs(v_paid - v_due) > 0.009 then raise exception 'PAYMENT_MISMATCH'; end if;
  if jsonb_array_length(coalesce(p -> 'payments', '[]')) > 1 then raise exception 'INVALID_PAYMENT'; end if;
  v_method := case when v_due = 0 and v_gift > 0 then 'gift_card'
                   else coalesce(p -> 'payments' -> 0 ->> 'method', 'cash') end;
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
                          notes, appointment_id, tip_amount, gift_card_amount)
    values (v_owner, v_name, v_phone, nullif(p -> 'services' -> 0 ->> 'service_id', '')::uuid, v_staff, v_branch, v_method,
            v_subtotal, round(coalesce((p ->> 'service_total')::numeric, 0), 2), round(coalesce((p ->> 'product_total')::numeric, 0), 2),
            nullif(p ->> 'discount_type', ''), coalesce((p ->> 'discount_value')::numeric, 0), v_discount, nullif(p ->> 'discount_reason', ''),
            v_loyalty, nullif(p ->> 'deal_id', '')::uuid, v_tax, v_total, 'paid', nullif(left(btrim(coalesce(p ->> 'notes', '')), 1000), ''),
            v_appt, v_tip, v_gift)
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
          coalesce(v_name, 'Walk-in client') || ' paid ' || to_char(v_due, 'FM999999990.00') || ' (' || v_method || ')'
          || case when v_gift > 0 and v_method <> 'gift_card' then ' + gift card' else '' end
          || ' · INV-' || lpad(v_inv::text, 6, '0'), '/walkin');
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'payment_walkin', case when v_has_sale then 'walk_in' else 'gift_card' end, coalesce(v_walk, v_tx)::text,
          jsonb_build_object('invoice', v_inv, 'amount', v_due, 'payment', v_method, 'tip', v_tip, 'gift_card', v_gift, 'cards_sold', v_cards_total));

  return jsonb_build_object('transaction_id', v_tx, 'invoice_no', v_inv, 'walk_in_id', v_walk, 'payment_method', v_method,
                            'client_name', v_name, 'client_phone', v_phone,
                            'amount', v_due, 'change', v_change, 'cards', v_cards,
                            'created_at', (select created_at from pos_transactions where id = v_tx));
end;
$$;
revoke all on function public.complete_sale(jsonb) from public, anon;
grant execute on function public.complete_sale(jsonb) to authenticated;

-- ─── 5. refund_sale: one call does the whole refund ──────────────────────────
drop function if exists public.refund_sale(uuid, text, boolean);
create or replace function public.refund_sale(p_walk_in uuid, p_reason text default null, p_restock boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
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
  if auth.uid() <> v_owner and not public.member_is_manager(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if w.payment_status = 'refunded' then raise exception 'ALREADY_REFUNDED'; end if;

  update walk_ins set payment_status = 'refunded', refunded_at = now(), refund_reason = nullif(trim(p_reason), '') where id = w.id;

  if p_restock then
    for r in select item_id, quantity, unit_cost from walk_in_products where walk_in_id = w.id and item_id is not null loop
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

  return jsonb_build_object('refund_invoice_no', v_inv, 'amount', -v_total, 'gift_card_restored', v_gift_back,
                            'cards_voided', coalesce(v_cards -> 'voided', '[]'::jsonb), 'cards_kept', coalesce(v_cards -> 'kept', '[]'::jsonb));
end;
$$;
revoke all on function public.refund_sale(uuid, text, boolean) from public, anon;
grant execute on function public.refund_sale(uuid, text, boolean) to authenticated;
