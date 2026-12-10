-- ═══════════════════════════════════════════════════════════════════════════
-- 13 Dec 2026 — Customer wallet (Phase 4)
-- Run AFTER 20261212_split_payments_hold.sql. Safe to run more than once.
--   • Each client has one wallet balance (clients.wallet_balance), changed only through
--     wallet_post(), which writes a ledger row (wallet_ledger) in the same step.
--   • Wallet money is owed to the client: topping up is not a sale; it counts as sales
--     when it is spent (paid with method 'wallet').
--   • Checkout can pay from the wallet (also in a split) and keep cash change in the wallet.
--   • Refunds put the wallet part back into the wallet.
--   • "Prepaid credit" membership balances move into the client's wallet; that plan type is retired.
--   • Membership money counts as sales only when it really is a sale (membership_transactions.revenue).
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. Tables ───────────────────────────────────────────────────────────────
alter table public.clients add column if not exists wallet_balance numeric(12,2) not null default 0;
alter table public.clients drop constraint if exists clients_wallet_balance_check;
alter table public.clients add constraint clients_wallet_balance_check check (wallet_balance >= 0);

alter table public.pos_transactions add column if not exists related_tx uuid references public.pos_transactions(id) on delete set null;
alter table public.pos_transactions drop constraint if exists pos_transactions_kind_check;
alter table public.pos_transactions add constraint pos_transactions_kind_check check (kind in ('sale', 'gift_card_sale', 'refund', 'wallet_topup'));

create table if not exists public.wallet_ledger (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles(id) on delete cascade,
  client_id      uuid references public.clients(id) on delete set null,
  client_name    text,
  client_phone   text,
  branch_id      uuid references public.branches(id) on delete set null,
  kind           text not null check (kind in ('topup', 'spend', 'refund', 'change', 'adjust', 'migrated')),
  amount         numeric(12,2) not null,           -- + money in, - money out
  balance_after  numeric(12,2) not null check (balance_after >= 0),
  transaction_id uuid references public.pos_transactions(id) on delete set null,
  walk_in_id     uuid references public.walk_ins(id) on delete set null,
  source_id      uuid,                              -- e.g. the membership a balance was moved from
  note           text,
  created_by     uuid default auth.uid(),
  created_by_name text,
  created_at     timestamptz not null default now()
);
create index if not exists wallet_ledger_client on public.wallet_ledger (client_id, created_at desc);
create index if not exists wallet_ledger_owner on public.wallet_ledger (owner_id, created_at desc);
create unique index if not exists wallet_ledger_migrated_once on public.wallet_ledger (source_id) where kind = 'migrated';
alter table public.wallet_ledger enable row level security;
revoke all on public.wallet_ledger from anon, authenticated;
drop policy if exists "Team reads wallet ledger" on public.wallet_ledger;
create policy "Team reads wallet ledger" on public.wallet_ledger for select to authenticated
  using (owner_id = public.get_effective_owner_id() and (owner_id = auth.uid() or public.member_can(owner_id, 'walkin')
         or public.member_can(owner_id, 'clients') or public.member_is_manager(owner_id)));
grant select on public.wallet_ledger to authenticated;

-- The balance only changes through wallet_post (which sets this flag for its own update)
create or replace function public.clients_wallet_guard()
returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('snipforce.wallet', true), '') = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' and coalesce(new.wallet_balance, 0) <> 0 then raise exception 'WALLET_DIRECT_EDIT'; end if;
  if tg_op = 'UPDATE' and new.wallet_balance is distinct from old.wallet_balance then raise exception 'WALLET_DIRECT_EDIT'; end if;
  if tg_op = 'DELETE' and coalesce(old.wallet_balance, 0) > 0 then raise exception 'WALLET_NOT_EMPTY'; end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
drop trigger if exists trg_clients_wallet_guard on public.clients;
create trigger trg_clients_wallet_guard before insert or update or delete on public.clients
  for each row execute function public.clients_wallet_guard();

-- ─── 2. The one way money moves in or out of a wallet ────────────────────────
create or replace function public.wallet_post(p_owner uuid, p_client uuid, p_amount numeric, p_kind text,
                                              p_tx uuid default null, p_walk_in uuid default null, p_note text default null, p_source uuid default null)
returns numeric
language plpgsql security definer set search_path = public
as $$
declare c clients%rowtype; v_new numeric; v_who text;
begin
  select * into c from clients where id = p_client and user_id = p_owner for update;
  if not found then raise exception 'CLIENT_NOT_FOUND'; end if;
  v_new := round(coalesce(c.wallet_balance, 0) + round(p_amount, 2), 2);
  if v_new < 0 then raise exception 'WALLET_INSUFFICIENT'; end if;
  select coalesce((select nullif(btrim(m.display_name), '') from salon_members m where m.owner_id = p_owner and m.member_user_id = auth.uid() limit 1),
                  (select nullif(btrim(pr.full_name), '') from profiles pr where pr.id = auth.uid()),
                  (select u.email from auth.users u where u.id = auth.uid())) into v_who;
  perform set_config('snipforce.wallet', 'on', true);
  update clients set wallet_balance = v_new where id = c.id;
  perform set_config('snipforce.wallet', 'off', true);
  insert into wallet_ledger (owner_id, client_id, client_name, client_phone, branch_id, kind, amount, balance_after, transaction_id, walk_in_id, source_id, note, created_by_name)
  values (p_owner, c.id, c.name, c.phone, (select branch_id from pos_transactions where id = p_tx), p_kind, round(p_amount, 2), v_new, p_tx, p_walk_in, p_source,
          nullif(left(btrim(coalesce(p_note, '')), 300), ''), v_who);
  return v_new;
end;
$$;
revoke all on function public.wallet_post(uuid, uuid, numeric, text, uuid, uuid, text, uuid) from public, anon, authenticated;

create or replace function public.wallet_staff(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_owner is not null and (p_owner = auth.uid() or public.member_can(p_owner, 'walkin') or public.member_is_manager(p_owner))
$$;
revoke all on function public.wallet_staff(uuid) from public, anon;

-- Find (or create) the client by phone; returns the id
create or replace function public.wallet_client(p_owner uuid, p_phone text, p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if coalesce(length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')), 0) < 7 then raise exception 'WALLET_NEEDS_CLIENT'; end if;
  select c.id into v_id from clients c where c.user_id = p_owner and public.phone_key(c.phone) = public.phone_key(p_phone) order by c.created_at limit 1;
  if v_id is null then
    insert into clients (user_id, phone, name) values (p_owner, btrim(p_phone), coalesce(nullif(btrim(coalesce(p_name, '')), ''), btrim(p_phone)))
    on conflict (user_id, phone) do nothing;
    select c.id into v_id from clients c where c.user_id = p_owner and public.phone_key(c.phone) = public.phone_key(p_phone) order by c.created_at limit 1;
  end if;
  return v_id;
end;
$$;
revoke all on function public.wallet_client(uuid, text, text) from public, anon, authenticated;

-- ─── 3. Top up (staff take the money at the till) ────────────────────────────
-- p: {client_phone, client_name, amount, payments: [{method, amount}], tendered, note, branch_id}
create or replace function public.wallet_topup(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_branch uuid := nullif(p ->> 'branch_id', '')::uuid;
  v_amount numeric := round(coalesce((p ->> 'amount')::numeric, 0), 2);
  v_tendered numeric := round(nullif(p ->> 'tendered', '')::numeric, 2);
  v_paid numeric := 0; v_cash numeric := 0; v_change numeric := 0;
  v_client uuid; c clients%rowtype; v_tx uuid; v_inv bigint; v_bal numeric; x jsonb;
begin
  if not public.wallet_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if not public.salon_feature(v_owner, 'wallet') then raise exception 'WALLET_OFF'; end if;
  if v_amount <= 0 or v_amount > 10000000 then raise exception 'INVALID_AMOUNT'; end if;
  if v_branch is not null and (not exists (select 1 from branches b where b.id = v_branch and b.user_id = v_owner) or not public.can_access_branch(v_branch)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if jsonb_array_length(coalesce(p -> 'payments', '[]')) = 0 or jsonb_array_length(p -> 'payments') > 6 then raise exception 'INVALID_PAYMENT'; end if;
  if (select count(*) <> count(distinct e ->> 'method') from jsonb_array_elements(p -> 'payments') e) then raise exception 'INVALID_PAYMENT'; end if;
  for x in select * from jsonb_array_elements(p -> 'payments') loop
    if coalesce(x ->> 'method', '') !~ '^[a-z0-9_]{2,40}$' or x ->> 'method' in ('gift_card', 'wallet', 'split') then raise exception 'INVALID_PAYMENT'; end if;
    if coalesce((x ->> 'amount')::numeric, -1) < 0 then raise exception 'INVALID_PAYMENT'; end if;
    v_paid := v_paid + round((x ->> 'amount')::numeric, 2);
    if public.payment_method_type(v_owner, x ->> 'method') = 'cash' then v_cash := v_cash + round((x ->> 'amount')::numeric, 2); end if;
  end loop;
  if abs(v_paid - v_amount) > 0.009 then raise exception 'PAYMENT_MISMATCH'; end if;
  if v_tendered is not null then
    if v_tendered < v_cash then raise exception 'TENDERED_TOO_LOW'; end if;
    v_change := round(v_tendered - v_cash, 2);
  end if;
  v_client := public.wallet_client(v_owner, p ->> 'client_phone', p ->> 'client_name');
  select * into c from clients where id = v_client;
  v_inv := public.next_invoice_no(v_owner);
  insert into pos_transactions (owner_id, branch_id, invoice_no, kind, client_name, client_phone, amount, tendered, change_given, created_by)
  values (v_owner, v_branch, v_inv, 'wallet_topup', c.name, c.phone, v_amount, v_tendered, v_change, auth.uid())
  returning id into v_tx;
  for x in select * from jsonb_array_elements(p -> 'payments') loop
    if round((x ->> 'amount')::numeric, 2) > 0 then
      insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
      values (v_owner, v_tx, x ->> 'method', public.payment_method_type(v_owner, x ->> 'method'), round((x ->> 'amount')::numeric, 2));
    end if;
  end loop;
  v_bal := public.wallet_post(v_owner, v_client, v_amount, 'topup', v_tx, null, p ->> 'note');
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'wallet_topup', 'client', v_client::text, jsonb_build_object('invoice', v_inv, 'amount', v_amount, 'balance', v_bal));
  return jsonb_build_object('transaction_id', v_tx, 'invoice_no', v_inv, 'balance', v_bal, 'change', v_change, 'client_name', c.name, 'client_phone', c.phone);
end;
$$;
revoke all on function public.wallet_topup(jsonb) from public, anon;
grant execute on function public.wallet_topup(jsonb) to authenticated;

-- ─── 4. Adjust (owner or manager, with a reason) ─────────────────────────────
create or replace function public.wallet_adjust(p_client uuid, p_amount numeric, p_reason text)
returns numeric
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_bal numeric;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_is_manager(v_owner)) then raise exception 'NOT_ALLOWED'; end if;
  if coalesce(round(p_amount, 2), 0) = 0 then raise exception 'INVALID_AMOUNT'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  v_bal := public.wallet_post(v_owner, p_client, p_amount, 'adjust', null, null, p_reason);
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'wallet_adjust', 'client', p_client::text, jsonb_build_object('amount', round(p_amount, 2), 'reason', p_reason, 'balance', v_bal));
  return v_bal;
end;
$$;
revoke all on function public.wallet_adjust(uuid, numeric, text) from public, anon;
grant execute on function public.wallet_adjust(uuid, numeric, text) to authenticated;

-- ─── 5. A client's wallet: balance and history ───────────────────────────────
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
                         from (select * from wallet_ledger where client_id = c.id order by created_at desc limit 100) l), '[]'::jsonb));
end;
$$;
revoke all on function public.client_wallet(text) from public, anon;
grant execute on function public.client_wallet(text) to authenticated;

-- ─── 6. Checkout pays from the wallet; change can go into the wallet ─────────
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

-- ─── 7. Refunds put the wallet part back ─────────────────────────────────────
drop function if exists public.refund_sale(uuid, text, boolean);
create or replace function public.refund_sale(p_walk_in uuid, p_reason text default null, p_restock boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
$$;
revoke all on function public.refund_sale(uuid, text, boolean) from public, anon;
grant execute on function public.refund_sale(uuid, text, boolean) to authenticated;
revoke all on function public.refund_sale(uuid, text, boolean) from public, anon;

-- ─── 8. Receipts, Orders and checkout lookup know about the wallet ───────────
create or replace function public.receipt_json(p_tx uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  t pos_transactions;
  w walk_ins;
  pr profiles;
  v_branch branches;
  v_lines jsonb := '[]'::jsonb;
  v_payments jsonb;
  v_cards jsonb;
  v_refund jsonb;
  v_staff text;
  v_methods jsonb;
  v_wallet numeric;
begin
  select * into t from pos_transactions where id = p_tx;
  if not found then return null; end if;
  select * into pr from profiles where id = t.owner_id;
  if t.branch_id is not null then select * into v_branch from branches where id = t.branch_id; end if;
  v_methods := case when jsonb_typeof(pr.payment_methods) = 'array' then pr.payment_methods else '[]'::jsonb end;
  if t.walk_in_id is not null then
    select * into w from walk_ins where id = t.walk_in_id;
    select s.name into v_staff from staff s where s.id = w.staff_id;
    -- deal, services (repeated services grouped with a quantity), products
    if w.deal_id is not null then
      v_lines := v_lines || coalesce((select jsonb_agg(jsonb_build_object('kind', 'deal', 'name', d.name || ' (deal)', 'qty', 1, 'unit', d.price, 'amount', d.price))
                                        from deals d where d.id = w.deal_id), '[]'::jsonb);
    end if;
    v_lines := v_lines || coalesce((
      select jsonb_agg(jsonb_build_object('kind', 'service', 'name', g.name, 'qty', g.qty, 'unit', g.unit, 'amount', g.amount, 'options', g.options) order by g.first)
        from (select coalesce(sv.name, 'Service') as name, count(*) as qty, ws.price as unit,
                     case when ws.price is null then null else round(sum(ws.price), 2) end as amount,
                     ws.options, min(ws.created_at) as first
                from walk_in_services ws left join services sv on sv.id = ws.service_id
               where ws.walk_in_id = w.id
               group by sv.name, ws.price, ws.options) g), '[]'::jsonb);
    v_lines := v_lines || coalesce((
      select jsonb_agg(jsonb_build_object('kind', 'product', 'name', p.name, 'qty', p.quantity, 'unit', p.unit_price, 'amount', p.total) order by p.created_at)
        from walk_in_products p where p.walk_in_id = w.id), '[]'::jsonb);
  end if;
  if t.kind = 'wallet_topup' then
    v_lines := jsonb_build_array(jsonb_build_object('kind', 'wallet', 'name', case when t.related_tx is null then 'Wallet top-up' else 'Change added to wallet' end, 'qty', 1, 'unit', t.amount, 'amount', t.amount));
  end if;
  if t.client_phone is not null and (t.kind = 'wallet_topup' or exists (select 1 from pos_payments q where q.transaction_id = t.id and q.method = 'wallet')
                                     or exists (select 1 from pos_transactions k where k.related_tx = t.id and k.kind = 'wallet_topup')) then
    select c.wallet_balance into v_wallet from clients c where c.user_id = t.owner_id and public.phone_key(c.phone) = public.phone_key(t.client_phone) order by c.created_at limit 1;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'method', pp.method, 'type', pp.method_type, 'amount', pp.amount,
           'label', coalesce((select m ->> 'label' from jsonb_array_elements(v_methods) m where m ->> 'value' = pp.method limit 1),
                             case pp.method when 'gift_card' then 'Gift card' when 'wallet' then 'Wallet' else initcap(replace(pp.method, '_', ' ')) end))
           order by pp.created_at, pp.method), '[]'::jsonb)
    into v_payments from pos_payments pp where pp.transaction_id = t.id;
  select coalesce(jsonb_agg(jsonb_build_object('code', g.code, 'amount', g.initial_amount, 'tax', g.sale_tax, 'status', g.status) order by g.created_at), '[]'::jsonb)
    into v_cards from gift_cards g where g.transaction_id = t.id;
  if t.kind = 'sale' then
    select jsonb_build_object('invoice_no', r.invoice_no, 'amount', r.amount, 'at', r.created_at)
      into v_refund from pos_transactions r where r.refund_of = t.id and r.kind = 'refund' order by r.created_at limit 1;
  end if;
  return jsonb_build_object(
    'id', t.id, 'kind', t.kind, 'invoice_no', t.invoice_no, 'created_at', t.created_at, 'receipt_token', t.receipt_token,
    'timezone', coalesce(pr.salon_timezone, 'UTC'), 'currency', coalesce(pr.salon_currency, 'USD'),
    'salon', jsonb_build_object('name', coalesce(pr.salon_name, 'Salon'), 'logo_url', pr.salon_logo_url,
                                'address', coalesce(v_branch.address, pr.salon_address), 'phone', coalesce(v_branch.phone, pr.salon_phone),
                                'email', pr.salon_email, 'branch', v_branch.name),
    'client', jsonb_build_object('name', coalesce(w.client_name, t.client_name), 'phone', coalesce(w.client_phone, t.client_phone)),
    'staff', v_staff,
    'lines', v_lines,
    'subtotal', coalesce(w.subtotal, 0), 'discount', coalesce(w.discount_amount, 0), 'loyalty', coalesce(w.loyalty_redeemed, 0),
    'tax', coalesce(w.tax_amount, 0), 'tax_pct', coalesce(pr.tax_percentage, 0), 'total', coalesce(w.total, 0), 'tip', coalesce(w.tip_amount, 0),
    'gift_card_used', coalesce(w.gift_card_amount, 0),
    'gift_card_code', (select g.code from gift_card_transactions x join gift_cards g on g.id = x.card_id where x.walk_in_id = w.id and x.kind = 'redeem' order by x.created_at limit 1),
    'cards_sold', v_cards,
    'payments', v_payments,
    'amount', t.amount, 'tendered', t.tendered, 'change', t.change_given,
    'change_to_wallet', coalesce((select sum(k.amount) from pos_transactions k where k.related_tx = t.id and k.kind = 'wallet_topup'), 0),
    'wallet_balance', v_wallet,
    'status', case when t.kind = 'refund' then 'refund' when w.payment_status = 'refunded' then 'refunded' else 'paid' end,
    'refund', v_refund, 'refund_reason', w.refund_reason,
    'notes', w.notes,
    'settings', coalesce(pr.receipt_settings, '{}'::jsonb)
  );
end;
$$;
revoke all on function public.receipt_json(uuid) from public, anon, authenticated;

create or replace function public.public_receipt(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tx uuid; r jsonb;
begin
  select id into v_tx from pos_transactions where receipt_token = p_token and kind in ('sale', 'gift_card_sale', 'wallet_topup');
  if v_tx is null then return null; end if;
  r := public.receipt_json(v_tx);
  -- the client's wallet balance stays private: a receipt link can be forwarded
  return r - 'id' - 'receipt_token' - 'notes' - 'refund_reason' - 'settings' - 'wallet_balance'
           || jsonb_build_object('settings', jsonb_build_object('footer', r -> 'settings' -> 'footer'));
end;
$$;
grant execute on function public.public_receipt(uuid) to anon, authenticated;

create or replace function public.orders_list(
  p_from date, p_to date, p_branch uuid default null, p_staff uuid default null, p_service uuid default null,
  p_method text default null, p_status text default null, p_q text default null, p_limit int default 50, p_offset int default 0)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_inv bigint;
  r jsonb;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'walkin') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'INVALID_DATES'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  -- "INV-000123", "000123" or "123" finds that invoice
  if v_q ~* '^(inv-?)?0*[0-9]{1,12}$' then v_inv := regexp_replace(v_q, '[^0-9]', '', 'g')::bigint; end if;

  with base as (
    select t.*, w.staff_id, w.total as sale_total, w.tax_amount, w.discount_amount, w.loyalty_redeemed, w.tip_amount, w.gift_card_amount,
           w.payment_status, w.payment_method as sale_method,
           coalesce(w.client_name, t.client_name) as cname, coalesce(w.client_phone, t.client_phone) as cphone
      from pos_transactions t left join walk_ins w on w.id = t.walk_in_id
     where t.owner_id = v_owner and t.kind in ('sale', 'gift_card_sale', 'wallet_topup')
       and public.can_access_branch(t.branch_id)
       and (t.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or t.branch_id = p_branch)
       and (p_staff is null or w.staff_id = p_staff)
       and (p_service is null or exists (select 1 from walk_in_services s where s.walk_in_id = w.id and s.service_id = p_service))
       and (p_method is null or exists (select 1 from pos_payments pp where pp.transaction_id = t.id and pp.method = p_method))
       and (p_status is null
            or (p_status = 'refunded' and w.payment_status = 'refunded')
            or (p_status = 'paid' and t.kind = 'sale' and coalesce(w.payment_status, 'paid') = 'paid')
            or (p_status = 'gift_card_sale' and t.kind = 'gift_card_sale')
            or (p_status = 'wallet_topup' and t.kind = 'wallet_topup'))
       and (v_q is null
            or (v_inv is not null and t.invoice_no = v_inv)
            or coalesce(w.client_name, t.client_name) ilike '%' || v_q || '%'
            or (length(regexp_replace(v_q, '\D', '', 'g')) >= 4 and regexp_replace(coalesce(w.client_phone, t.client_phone, ''), '\D', '', 'g') like '%' || regexp_replace(v_q, '\D', '', 'g') || '%'))
  ), page as (
    select * from base order by created_at desc, invoice_no desc limit least(greatest(p_limit, 1), 500) offset greatest(p_offset, 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'sums', jsonb_build_object(
      'sales', (select coalesce(sum(sale_total), 0) from base where coalesce(payment_status, 'paid') = 'paid'),
      'money', (select coalesce(sum(amount), 0) from base),
      'tips', (select coalesce(sum(tip_amount), 0) from base where coalesce(payment_status, 'paid') = 'paid'),
      'refunded', (select count(*) from base where payment_status = 'refunded')),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'invoice_no', p.invoice_no, 'kind', p.kind, 'created_at', p.created_at, 'walk_in_id', p.walk_in_id,
        'client_name', p.cname, 'client_phone', p.cphone,
        'staff', (select s.name from staff s where s.id = p.staff_id),
        'items', coalesce((select string_agg(x.n, ', ') from (
                    select coalesce(sv.name, 'Service') || case when count(*) > 1 then ' ×' || count(*) else '' end as n
                      from walk_in_services ws left join services sv on sv.id = ws.service_id where ws.walk_in_id = p.walk_in_id group by sv.name
                    union all
                    select pr.name || case when pr.quantity > 1 then ' ×' || trim(to_char(pr.quantity, 'FM9999990.##')) else '' end from walk_in_products pr where pr.walk_in_id = p.walk_in_id
                    union all
                    select 'Gift card ' || g.code from gift_cards g where g.transaction_id = p.id
                    union all
                    select case when p.related_tx is null then 'Wallet top-up' else 'Change added to wallet' end where p.kind = 'wallet_topup') x), ''),
        'total', coalesce(p.sale_total, 0), 'tax', coalesce(p.tax_amount, 0), 'discount', coalesce(p.discount_amount, 0) + coalesce(p.loyalty_redeemed, 0),
        'tip', coalesce(p.tip_amount, 0), 'gift_card', coalesce(p.gift_card_amount, 0), 'amount', p.amount,
        'methods', (select coalesce(jsonb_agg(jsonb_build_object('method', pp.method, 'amount', pp.amount) order by pp.method), '[]'::jsonb) from pos_payments pp where pp.transaction_id = p.id),
        'status', case when p.kind = 'gift_card_sale' then 'gift_card_sale' when p.kind = 'wallet_topup' then 'wallet_topup' when p.payment_status = 'refunded' then 'refunded' else 'paid' end
      ) order by p.created_at desc, p.invoice_no desc) from page p), '[]'::jsonb)
  ) into r;
  return r;
end;
$$;
revoke all on function public.orders_list(date, date, uuid, uuid, uuid, text, text, text, int, int) from public, anon;
grant execute on function public.orders_list(date, date, uuid, uuid, uuid, text, text, text, int, int) to authenticated;

create or replace function public.client_lookup(p_phone text)
returns json
language sql stable
set search_path = public
as $$
  with o as (select public.get_effective_owner_id() as id), k as (select public.phone_key(p_phone) as v)
  select case when (select v from k) is null or length((select v from k)) < 7 then null else json_build_object(
    'key', (select v from k),
    'client', (select json_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'wallet_balance', coalesce(c.wallet_balance, 0), 'loyalty_balance', coalesce(c.loyalty_balance, 0))
                 from clients c where c.user_id = (select id from o) and phone_key(c.phone) = (select v from k)
                 order by c.created_at desc limit 1),
    'history', (select json_build_object('name', h.nm, 'phone', h.ph) from (
                   select w.client_name as nm, w.client_phone as ph, w.created_at as ts from walk_ins w
                    where w.user_id = (select id from o) and phone_key(w.client_phone) = (select v from k) and coalesce(w.client_name, '') <> ''
                   union all
                   select a.client_name, a.client_phone, a.created_at from appointments a
                    where a.user_id = (select id from o) and phone_key(a.client_phone) = (select v from k) and coalesce(a.client_name, '') <> ''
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

-- ─── 9. Membership money: a sale only when it is one ─────────────────────────
-- Prepaid credit was counted as sales when bought. From now on prepaid money is wallet money and
-- counts when spent: so prepaid purchases are not sales, and prepaid balance already spent at checkout
-- (which lowered that sale's total) is counted instead. Totals for past periods change accordingly.
alter table public.membership_transactions add column if not exists revenue boolean;
create or replace function public.membership_tx_revenue()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.revenue := case
    when new.type = 'balance_credit' then true
    when new.type in ('payment', 'renewal') then not exists (
      select 1 from client_memberships m join membership_plans pl on pl.id = m.plan_id where m.id = new.membership_id and pl.type = 'balance_based')
    else false end;
  return new;
end;
$$;
drop trigger if exists trg_membership_tx_revenue on public.membership_transactions;
create trigger trg_membership_tx_revenue before insert or update of type, amount, membership_id on public.membership_transactions
  for each row execute function public.membership_tx_revenue();
update public.membership_transactions set type = type where revenue is null;

-- Renewing a prepaid plan is now a wallet top-up
create or replace function public.renew_membership(p_membership uuid, p_amount numeric)
returns date
language plpgsql
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  m client_memberships%rowtype;
  p membership_plans%rowtype;
  v_base date;
  v_next date;
  v_tz text;
  v_today date;
  v_allow jsonb := '{}'::jsonb;
  s jsonb;
begin
  select * into m from client_memberships where id = p_membership for update;
  if m.id is null or m.owner_id is distinct from v_owner then raise exception 'NOT_ALLOWED'; end if;
  select * into p from membership_plans where id = m.plan_id;
  if p.type = 'balance_based' then raise exception 'USE_WALLET'; end if;
  if coalesce(p_amount, -1) < 0 then raise exception 'BAD_AMOUNT'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  v_today := (now() at time zone v_tz)::date;

  -- keep the billing day when renewing on time; start from today when long overdue
  v_base := case when m.next_billing_date is null or m.next_billing_date < v_today - 30 then v_today else m.next_billing_date end;
  v_next := (v_base + case p.billing_period when 'quarterly' then interval '3 months' when 'yearly' then interval '1 year' else interval '1 month' end)::date;

  if p.type = 'service_based' then
    for s in select * from jsonb_array_elements(coalesce(p.services_included, '[]'::jsonb)) loop
      v_allow := v_allow || jsonb_build_object(s->>'service_id', coalesce((s->>'quantity_per_period')::int, 0));
    end loop;
    update client_memberships set services_remaining = v_allow, next_billing_date = v_next, status = 'active' where id = m.id;
  else
    update client_memberships set balance = coalesce(balance, 0) + p_amount, next_billing_date = v_next, status = 'active' where id = m.id;
  end if;

  insert into membership_transactions(owner_id, membership_id, type, amount, description)
  values (v_owner, m.id, 'payment', p_amount, 'Renewal: ' || p.name);
  return v_next;
end;
$$;
grant execute on function public.renew_membership(uuid, numeric) to authenticated;

-- Sales report: membership line from revenue rows; wallet top-ups and wallet spending shown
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

-- ─── 10. Move prepaid membership balances into wallets; retire the plan type ─
do $$
declare r record; v_client uuid; v_n int := 0;
begin
  for r in
    select m.id, m.owner_id, m.client_phone, m.client_name, m.balance, pl.name as plan
      from client_memberships m join membership_plans pl on pl.id = m.plan_id
     where pl.type = 'balance_based' and coalesce(m.balance, 0) > 0
       and not exists (select 1 from wallet_ledger l where l.kind = 'migrated' and l.source_id = m.id)
  loop
    v_client := public.wallet_client(r.owner_id, r.client_phone, r.client_name);
    perform public.wallet_post(r.owner_id, v_client, r.balance, 'migrated', null, null, 'Moved from prepaid membership: ' || r.plan, r.id);
    update client_memberships set balance = 0, status = 'cancelled' where id = r.id;
    v_n := v_n + 1;
  end loop;
  update client_memberships m set status = 'cancelled'
    from membership_plans pl where pl.id = m.plan_id and pl.type = 'balance_based' and m.status in ('active', 'paused') and coalesce(m.balance, 0) = 0;
  update membership_plans set is_active = false where type = 'balance_based' and is_active;
  raise notice 'Prepaid balances moved into wallets: %', v_n;
end $$;
