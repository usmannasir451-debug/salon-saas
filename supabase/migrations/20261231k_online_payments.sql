-- ============================================================================
-- SnipForce: online deposits and payments for bookings  (2026-12-31)
--
-- The client pays on Stripe's own page, into the platform's Stripe account. The platform owes that money to
-- the salon and pays it out later. Salons don't need a Stripe account.
--
-- Protection against misuse, enforced here and not in the browser:
--   - a salon can't take money until an admin approves it, with a limit per payment and per 30 days
--   - the amount comes from the salon's own prices; a payment only exists for a real, free time slot
--   - limits per visitor, phone, email and salon; repeated declined cards block the visitor for a day
--   - money is only paid out some days after the visit, and never while a payment is under review
--   - every amount owed is a line in salon_ledger; the balance is always the sum of those lines
--   - bank details can only be changed by the owner, and payouts wait 3 days after a change
-- None of the tables can be read or written directly by a browser, only through the functions below.
--
-- Run after 20261231j_client_app.sql. Safe to run more than once.
-- ============================================================================
begin;

-- ─── 1. Tables ──────────────────────────────────────────────────────────────
create table if not exists public.payment_settings (
  owner_id           uuid primary key references public.profiles(id) on delete cascade,
  -- the platform decides these
  approved           boolean not null default false,
  approved_at        timestamptz,
  max_payment        numeric not null default 0 check (max_payment >= 0),
  monthly_limit      numeric not null default 0 check (monthly_limit >= 0),
  currency           text,                             -- the limits are in this currency; another currency needs a new approval
  fee_percent        numeric not null default 0 check (fee_percent between 0 and 20),
  fee_fixed          numeric not null default 0 check (fee_fixed >= 0),
  hold_days          int not null default 7 check (hold_days between 0 and 60),
  paused_reason      text,
  stripe_account_id  text,
  stripe_ready       boolean not null default false,
  -- the owner decides these
  requested_at       timestamptz,
  deposits_on        boolean not null default false,
  deposit_kind       text not null default 'percent' check (deposit_kind in ('percent', 'fixed')),
  deposit_value      numeric not null default 20 check (deposit_value > 0),
  refund_hours       int not null default 24 check (refund_hours between 0 and 336),
  payout_details     jsonb,
  payout_changed_at  timestamptz,
  updated_at         timestamptz not null default now()
);
alter table public.payment_settings enable row level security;
grant select, insert, update, delete on public.payment_settings to authenticated;
grant select, insert, update, delete on public.payment_settings to service_role;
grant select on public.payment_settings to anon;

create table if not exists public.online_payments (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references public.profiles(id) on delete cascade,
  branch_id        uuid references public.branches(id) on delete set null,
  appointment_id   uuid references public.appointments(id) on delete set null,
  group_id         uuid,
  client_name      text,
  client_phone     text,
  client_email     text,
  services         text,
  visit_date       date,
  total            numeric not null,                       -- the price of the whole booking
  amount           numeric not null check (amount > 0),    -- what is paid online
  currency         text not null,
  fee              numeric not null default 0,
  status           text not null default 'waiting' check (status in ('waiting', 'paid', 'expired', 'refunded', 'disputed', 'lost')),
  confirm_on_pay   boolean not null default false,
  notice           jsonb,                                  -- the "new booking" notice, shown once it is paid
  used             numeric not null default 0 check (used >= 0),
  refunded         numeric not null default 0 check (refunded >= 0),
  refund_locked    boolean not null default false,         -- moved after the refund deadline had passed
  review           text,                                   -- why this payment is held back; null = fine
  available_on     date,
  declines         int not null default 0,
  ip_hash          text,
  livemode         boolean not null default true,
  stripe_session   text unique,
  checkout_url     text,
  stripe_intent    text unique,
  stripe_charge    text,
  card_fingerprint text,
  card_brand       text,
  card_last4       text,
  risk_level       text,
  expires_at       timestamptz not null,
  paid_at          timestamptz,
  created_at       timestamptz not null default now(),
  check (used + refunded <= amount)
);
create index if not exists idx_online_payments_owner on public.online_payments (owner_id, created_at desc);
create index if not exists idx_online_payments_appt on public.online_payments (appointment_id);
create index if not exists idx_online_payments_group on public.online_payments (group_id) where group_id is not null;
create index if not exists idx_online_payments_waiting on public.online_payments (expires_at) where status = 'waiting';
create index if not exists idx_online_payments_ip on public.online_payments (ip_hash, created_at) where ip_hash is not null;
create index if not exists idx_online_payments_card on public.online_payments (card_fingerprint, paid_at) where card_fingerprint is not null;
alter table public.online_payments enable row level security;
grant select, insert, update, delete on public.online_payments to authenticated;
grant select, insert, update, delete on public.online_payments to service_role;
grant select on public.online_payments to anon;

create table if not exists public.online_refunds (
  id            uuid primary key default gen_random_uuid(),     -- also the key that stops Stripe refunding twice
  owner_id      uuid not null references public.profiles(id) on delete cascade,
  payment_id    uuid not null references public.online_payments(id) on delete cascade,
  amount        numeric not null check (amount > 0),
  reason        text not null,
  status        text not null default 'queued' check (status in ('queued', 'sending', 'done', 'failed', 'stuck')),
  attempts      int not null default 0,
  next_try_at   timestamptz not null default now(),
  stripe_refund text,
  error         text,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  done_at       timestamptz
);
create index if not exists idx_online_refunds_due on public.online_refunds (next_try_at) where status in ('queued', 'sending');
create index if not exists idx_online_refunds_payment on public.online_refunds (payment_id);
alter table public.online_refunds enable row level security;
grant select, insert, update, delete on public.online_refunds to authenticated;
grant select, insert, update, delete on public.online_refunds to service_role;
grant select on public.online_refunds to anon;

create table if not exists public.salon_payouts (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles(id) on delete cascade,
  amount          numeric not null check (amount > 0),
  currency        text not null,
  method          text not null check (method in ('bank', 'stripe')),
  status          text not null default 'sent' check (status in ('sending', 'sent', 'failed')),
  reference       text,
  stripe_transfer text,
  error           text,
  created_by      text,
  created_at      timestamptz not null default now()
);
create index if not exists idx_salon_payouts_owner on public.salon_payouts (owner_id, created_at desc);
alter table public.salon_payouts enable row level security;
grant select, insert, update, delete on public.salon_payouts to authenticated;
grant select, insert, update, delete on public.salon_payouts to service_role;
grant select on public.salon_payouts to anon;

-- what the platform owes the salon: + money taken for it, - fees, refunds, disputes and payouts
create table if not exists public.salon_ledger (
  id          bigint generated always as identity primary key,
  owner_id    uuid not null references public.profiles(id) on delete cascade,
  payment_id  uuid references public.online_payments(id) on delete restrict,
  payout_id   uuid references public.salon_payouts(id) on delete restrict,
  kind        text not null check (kind in ('payment', 'fee', 'refund', 'refund_failed', 'dispute', 'dispute_returned', 'payout', 'payout_failed', 'adjustment')),
  ref         text not null,
  amount      numeric not null,
  currency    text not null,
  note        text,
  created_at  timestamptz not null default now(),
  unique (kind, ref)
);
create index if not exists idx_salon_ledger_owner on public.salon_ledger (owner_id, currency);
alter table public.salon_ledger enable row level security;
grant select, insert, update, delete on public.salon_ledger to authenticated;
grant select, insert, update, delete on public.salon_ledger to service_role;
grant select on public.salon_ledger to anon;

create table if not exists public.stripe_events (
  id         text primary key,
  type       text not null,
  created_at timestamptz not null default now()
);
alter table public.stripe_events enable row level security;
grant select, insert, update, delete on public.stripe_events to authenticated;
grant select, insert, update, delete on public.stripe_events to service_role;
grant select on public.stripe_events to anon;

-- closing an account removes its ledger with it; only a payment or payout on its own can't be deleted
do $$
begin
  alter table public.salon_ledger drop constraint if exists salon_ledger_payment_id_fkey;
  alter table public.salon_ledger add constraint salon_ledger_payment_id_fkey foreign key (payment_id) references public.online_payments(id) on delete cascade;
  alter table public.salon_ledger drop constraint if exists salon_ledger_payout_id_fkey;
  alter table public.salon_ledger add constraint salon_ledger_payout_id_fkey foreign key (payout_id) references public.salon_payouts(id) on delete cascade;
end $$;

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('new_appointment', 'payment_received', 'new_review', 'low_inventory', 'staff_birthday', 'form_signed', 'online_payment'));

-- ─── 2. Amounts and rules ───────────────────────────────────────────────────
create or replace function public.pay_round(p_currency text, p_amount numeric)
returns numeric language sql immutable as $$
  -- three-decimal currencies are charged in steps of 0.010, so two decimals fit every currency that has cents
  select round(p_amount, case when upper(p_currency) in ('BIF','CLP','DJF','GNF','ISK','JPY','KMF','KRW','MGA','PYG','RWF','UGX','VND','VUV','XAF','XOF','XPF') then 0 else 2 end)
$$;

-- the smallest amount Stripe charges
create or replace function public.pay_minimum(p_currency text)
returns numeric language sql immutable as $$
  select case upper(p_currency)
    when 'USD' then 0.5 when 'EUR' then 0.5 when 'CHF' then 0.5 when 'AUD' then 0.5 when 'CAD' then 0.5 when 'NZD' then 0.5 when 'SGD' then 0.5
    when 'GBP' then 0.3 when 'DKK' then 2.5 when 'NOK' then 3 when 'SEK' then 3 when 'PLN' then 2 when 'RON' then 2 when 'CZK' then 15 when 'HUF' then 175
    when 'AED' then 2 when 'SAR' then 2 when 'QAR' then 2 when 'BHD' then 0.25 when 'KWD' then 0.25 when 'OMR' then 0.25 when 'JOD' then 0.5
    when 'JPY' then 80 when 'KRW' then 800 when 'HKD' then 4 when 'MYR' then 2 when 'THB' then 20 when 'MXN' then 10 when 'INR' then 50 when 'PKR' then 150
    when 'ZAR' then 10 when 'ILS' then 2 when 'TRY' then 25 when 'BRL' then 3 when 'ISK' then 80 when 'BGN' then 1 when 'IDR' then 10000 when 'PHP' then 30
    when 'EGP' then 30 when 'KES' then 80 when 'NGN' then 900 when 'VND' then 15000 when 'UGX' then 2200 else 1 end::numeric
$$;

create or replace function public.pay_currency(p_owner uuid)
returns text language sql stable security definer set search_path = public as $$
  select upper(coalesce(nullif(salon_currency, ''), 'USD')) from profiles where id = p_owner
$$;

-- Does this salon ask for money when booking online right now?
create or replace function public.deposits_active(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select s.approved and s.deposits_on and s.paused_reason is null and s.max_payment > 0 and s.currency = public.pay_currency(p_owner)
            and coalesce((select sum(o.amount) from online_payments o where o.owner_id = p_owner and o.livemode and o.paid_at > now() - interval '30 days'), 0) < s.monthly_limit
       from payment_settings s where s.owner_id = p_owner), false)
$$;

create or replace function public.deposit_for(p_owner uuid, p_total numeric)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare s payment_settings%rowtype; v_cur text := public.pay_currency(p_owner); v numeric; v_min numeric := public.pay_minimum(v_cur);
begin
  select * into s from payment_settings where owner_id = p_owner;
  if s.owner_id is null or coalesce(p_total, 0) < v_min then return 0; end if;
  v := case when s.deposit_kind = 'fixed' then s.deposit_value else p_total * least(s.deposit_value, 100) / 100 end;
  v := public.pay_round(v_cur, least(v, p_total, s.max_payment));
  if v < v_min then v := v_min; end if;
  if v > p_total or v > s.max_payment then return 0; end if;
  return v;
end $$;

-- what the booking page says before the client books
create or replace function public.booking_deposit_info(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.booking_owner(p_slug); s payment_settings%rowtype;
begin
  if v_owner is null or not public.deposits_active(v_owner) then return null; end if;
  select * into s from payment_settings where owner_id = v_owner;
  return jsonb_build_object('kind', s.deposit_kind, 'value', s.deposit_value, 'refund_hours', s.refund_hours, 'max', s.max_payment,
                            'minimum', public.pay_minimum(public.pay_currency(v_owner)), 'decimals', case when public.pay_round(public.pay_currency(v_owner), 0.5) = 0.5 then 2 else 0 end);
end $$;

-- An online booking at a salon that asks for a deposit can only be made through booking_hold()
create or replace function public.deposit_guard()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.source = 'online' and coalesce(current_setting('snipforce.deposit_hold', true), '') <> 'on'
     and public.deposits_active(new.user_id) then
    raise exception 'DEPOSIT_REQUIRED' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists trg_deposit_guard on public.appointments;
create trigger trg_deposit_guard before insert on public.appointments for each row execute function public.deposit_guard();

-- ─── 3. The ledger ──────────────────────────────────────────────────────────
create or replace function public.ledger_post(p_pay public.online_payments, p_kind text, p_ref text, p_amount numeric, p_note text default null)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  -- payments made with Stripe's test cards are never owed to anybody
  if not p_pay.livemode or p_amount = 0 then return false; end if;
  insert into salon_ledger (owner_id, payment_id, kind, ref, amount, currency, note)
  values (p_pay.owner_id, p_pay.id, p_kind, p_ref, p_amount, p_pay.currency, p_note)
  on conflict (kind, ref) do nothing;
  return found;
end $$;

-- balance = everything owed; available = what may be paid out today
create or replace function public.salon_balance(p_owner uuid)
returns table (currency text, balance numeric, available numeric, under_review numeric)
language sql stable security definer set search_path = public as $$
  select l.currency, sum(l.amount),
         coalesce(sum(l.amount) filter (where l.payment_id is null or (o.review is null and o.available_on <= current_date)), 0),
         coalesce(sum(l.amount) filter (where o.review is not null), 0)
    from salon_ledger l left join online_payments o on o.id = l.payment_id
   where l.owner_id = p_owner group by l.currency
$$;

-- ─── 4. Booking with a payment ──────────────────────────────────────────────
-- Makes the booking and holds the time for 35 minutes while the client pays. Server only.
create or replace function public.booking_hold(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.booking_owner(p ->> 'slug');
  s payment_settings%rowtype;
  v_ip text := nullif(p ->> 'ip_hash', '');
  v_email text := lower(nullif(btrim(coalesce(p ->> 'email', '')), ''));
  v_key text := public.phone_key(p ->> 'phone');
  b jsonb; v_amount numeric; v_first appointments%rowtype; v_id uuid; v_notice jsonb; v_cur text; v_old text[] := '{}';
begin
  if v_owner is null then raise exception 'BOOKING_UNAVAILABLE' using errcode = 'P0001'; end if;
  perform set_config('snipforce.deposit_hold', 'on', true);

  if public.deposits_active(v_owner) then
    select * into s from payment_settings where owner_id = v_owner for update;   -- one hold at a time per salon: the limits below can't be raced
    if v_ip is not null and (select coalesce(sum(declines), 0) from online_payments where ip_hash = v_ip and created_at > now() - interval '24 hours') >= 4 then
      raise exception 'PAYMENT_BLOCKED' using errcode = 'P0001';
    end if;
    if (v_ip is not null and (select count(*) from online_payments where ip_hash = v_ip and created_at > now() - interval '1 hour') >= 6)
       or (select count(*) from online_payments where owner_id = v_owner and created_at > now() - interval '1 hour'
              and ((v_key is not null and public.phone_key(client_phone) = v_key) or (v_email is not null and client_email = v_email))) >= 5
       or (select count(*) from online_payments where owner_id = v_owner and status = 'waiting') >= 20
       or (select coalesce(sum(declines), 0) from online_payments where owner_id = v_owner and created_at > now() - interval '1 hour') >= 25 then
      raise exception 'RATE_LIMITED' using errcode = 'P0001';
    end if;
    -- somebody who starts again: their earlier unpaid attempt gives its time back
    for v_id in select id from online_payments where owner_id = v_owner and status = 'waiting' and v_key is not null and public.phone_key(client_phone) = v_key
                   and ip_hash is not distinct from v_ip loop
      perform public.online_payment_release(v_id, 'Started again');
      v_old := v_old || (select stripe_session from online_payments where id = v_id);
    end loop;
  end if;

  b := public.booking_create(p ->> 'slug', nullif(p ->> 'branch_id', '')::uuid,
         (select array_agg(x::uuid order by n) from jsonb_array_elements_text(p -> 'service_ids') with ordinality u(x, n)),
         nullif(p ->> 'staff_id', '')::uuid, (p ->> 'date')::date, (p ->> 'time')::time, p ->> 'name', p ->> 'phone', p ->> 'email', p ->> 'notes',
         case when jsonb_typeof(p -> 'answers') = 'object' then p -> 'answers' end,
         case when jsonb_typeof(p -> 'staff_ids') = 'array' then (select array_agg(x::uuid order by n) from jsonb_array_elements_text(p -> 'staff_ids') with ordinality u(x, n)) end,
         coalesce((p ->> 'policy_ok')::boolean, false));

  if s.owner_id is null then return b; end if;
  v_amount := public.deposit_for(v_owner, (b ->> 'total')::numeric);
  if v_amount <= 0 then return b; end if;
  -- somebody who pays gets a confirmation, and a message if the money has to go back
  if v_email is null then raise exception 'EMAIL_REQUIRED' using errcode = 'P0001'; end if;

  v_cur := public.pay_currency(v_owner);
  select * into v_first from appointments where id = (b ->> 'id')::uuid;
  update appointments set status = 'pending' where id = v_first.id or (v_first.group_id is not null and group_id = v_first.group_id and user_id = v_owner);
  -- the salon hears about it once it is paid
  delete from notifications where user_id = v_owner and type = 'new_appointment' and created_at = now()
    returning jsonb_build_object('title', title, 'message', message) into v_notice;

  insert into online_payments (owner_id, branch_id, appointment_id, group_id, client_name, client_phone, client_email, services, visit_date, total, amount, currency, fee,
                               confirm_on_pay, notice, ip_hash, livemode, expires_at)
  values (v_owner, v_first.branch_id, v_first.id, v_first.group_id, v_first.client_name, v_first.client_phone, v_email, b ->> 'services', v_first.appointment_date,
          (b ->> 'total')::numeric, v_amount, v_cur, least(v_amount, public.pay_round(v_cur, v_amount * s.fee_percent / 100 + s.fee_fixed)),
          (b ->> 'status') = 'confirmed', v_notice, v_ip, coalesce((p ->> 'livemode')::boolean, true), now() + interval '35 minutes')
  returning id into v_id;

  return b || jsonb_build_object('status', 'pending', 'manage_token', v_first.manage_token, 'old_sessions', to_jsonb(array_remove(v_old, null)),
    'payment', jsonb_build_object('id', v_id, 'amount', v_amount, 'currency', v_cur, 'refund_hours', s.refund_hours));
end $$;

create or replace function public.online_payment_session(p_id uuid, p_session text, p_url text)
returns void language sql security definer set search_path = public as $$
  update online_payments set stripe_session = p_session, checkout_url = p_url where id = p_id and status = 'waiting'
$$;

-- Not paid in time, or the client gave up: the time is free again
create or replace function public.online_payment_release(p_id uuid, p_note text default 'Not paid in time')
returns boolean language plpgsql security definer set search_path = public as $$
declare o online_payments%rowtype;
begin
  select * into o from online_payments where id = p_id for update;
  if o.id is null or o.status <> 'waiting' then return false; end if;
  update online_payments set status = 'expired', checkout_url = null where id = o.id;
  -- a booking the salon confirmed by hand in the meantime stays
  update appointments set status = 'cancelled', notes = btrim(coalesce(notes, '') || E'\n' || 'Online payment: ' || p_note)
   where user_id = o.owner_id and status = 'pending' and (id = o.appointment_id or (o.group_id is not null and group_id = o.group_id));
  return true;
end $$;

create or replace function public.online_payments_due(p_limit int default 50)
returns table (id uuid, stripe_session text, overdue boolean) language plpgsql security definer set search_path = public as $$
begin
  -- what recognises a visitor is only needed for the limits, so it isn't kept
  update online_payments o set ip_hash = null where o.ip_hash is not null and o.created_at < now() - interval '30 days';
  delete from stripe_events e where e.created_at < now() - interval '90 days';
  return query select o.id, o.stripe_session, o.expires_at < now() - interval '3 hours' from online_payments o
   where o.status = 'waiting' and o.expires_at < now() order by o.expires_at limit p_limit;
end $$;

-- a card was declined: after four the attempt is over (that is what testing stolen cards looks like)
create or replace function public.online_payment_declined(p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v int;
begin
  update online_payments set declines = declines + 1 where id = p_id returning declines into v;
  if coalesce(v, 0) < 4 then return false; end if;
  perform public.online_payment_release(p_id, 'Too many declined cards');
  return true;
end $$;

-- ─── 5. Money back ──────────────────────────────────────────────────────────
create or replace function public.online_refund_queue(p_id uuid, p_amount numeric, p_reason text)
returns uuid language plpgsql security definer set search_path = public as $$
declare o online_payments%rowtype; v_id uuid; v numeric;
begin
  select * into o from online_payments where id = p_id for update;
  if o.id is null or o.status <> 'paid' then return null; end if;
  v := public.pay_round(o.currency, least(coalesce(p_amount, o.amount), o.amount - o.refunded - o.used));
  if v <= 0 then return null; end if;
  insert into online_refunds (owner_id, payment_id, amount, reason, created_by) values (o.owner_id, o.id, v, left(p_reason, 300), auth.uid()) returning id into v_id;
  update online_payments set refunded = refunded + v, status = case when refunded + v >= amount then 'refunded' else status end where id = o.id;
  perform public.ledger_post(o, 'refund', v_id::text, -v, p_reason);
  return v_id;
end $$;

-- the team gives money back from the Online payments page
create or replace function public.online_refund_request(p_id uuid, p_amount numeric, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); o online_payments%rowtype; v_ref uuid;
begin
  select * into o from online_payments where id = p_id;
  if o.id is null or o.owner_id is distinct from v_owner or not public.can_access_branch(o.branch_id)
     or not (auth.uid() = v_owner or public.member_can(v_owner, 'orders_refund')) then raise exception 'NOT_ALLOWED'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if p_amount is not null and (p_amount <= 0 or p_amount > o.amount - o.refunded - o.used) then raise exception 'REFUND_TOO_HIGH'; end if;
  v_ref := public.online_refund_queue(p_id, p_amount, btrim(p_reason));
  if v_ref is null then raise exception 'NOTHING_TO_REFUND'; end if;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'refund', 'online_payment', o.id::text, (select jsonb_build_object('amount', amount, 'reason', reason, 'client', o.client_name) from online_refunds where id = v_ref));
  return jsonb_build_object('refund_id', v_ref);
end $$;

create or replace function public.claim_online_refunds(p_limit int default 20, p_owner uuid default null)
returns table (id uuid, payment_id uuid, amount numeric, currency text, stripe_intent text, livemode boolean, attempts int)
language plpgsql security definer set search_path = public as $$
begin
  return query
  with due as (
    select r.id from online_refunds r where r.status in ('queued', 'sending') and r.next_try_at <= now() and (p_owner is null or r.owner_id = p_owner)
     order by r.next_try_at limit p_limit for update skip locked),
  upd as (
    -- a run that stops half way is tried again after ten minutes; Stripe recognises the same refund by its key
    update online_refunds r set status = 'sending', attempts = r.attempts + 1, next_try_at = now() + interval '10 minutes'
      from due where r.id = due.id returning r.*)
  select u.id, u.payment_id, u.amount, o.currency, o.stripe_intent, o.livemode, u.attempts from upd u join online_payments o on o.id = u.payment_id;
end $$;

-- p_outcome: done | retry (no clear answer) | refused (Stripe said no)
create or replace function public.online_refund_result(p_id uuid, p_outcome text, p_stripe text default null, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r online_refunds%rowtype; o online_payments%rowtype;
begin
  select * into r from online_refunds where id = p_id for update;
  if r.id is null or r.status = 'failed' then return; end if;
  if p_outcome = 'done' then
    if r.status <> 'done' then update online_refunds set status = 'done', stripe_refund = coalesce(p_stripe, stripe_refund), done_at = now(), error = null where id = r.id; end if;
  elsif p_outcome = 'retry' then
    if r.status = 'done' then return; end if;
    -- Stripe forgets the key after a day, so an unclear refund is never repeated later than that: a person looks at it
    update online_refunds set status = case when created_at < now() - interval '12 hours' then 'stuck' else 'queued' end,
           next_try_at = now() + interval '10 minutes', error = left(p_error, 300) where id = r.id;
  else
    update online_refunds set status = 'failed', error = left(p_error, 300) where id = r.id;
    select * into o from online_payments where id = r.payment_id for update;
    update online_payments set refunded = refunded - r.amount, status = case when status = 'refunded' then 'paid' else status end where id = o.id;
    perform public.ledger_post(o, 'refund_failed', r.id::text, r.amount, p_error);
    insert into notifications (user_id, type, title, message, link)
    values (r.owner_id, 'online_payment', 'A refund didn’t go through', coalesce(o.client_name, 'A client') || ': ' || r.amount || ' ' || o.currency || ' could not be refunded to the card', '/payments');
  end if;
end $$;

-- a refund made in Stripe's own dashboard (p_total = everything refunded on that payment so far)
create or replace function public.online_refund_external(p_intent text, p_total numeric)
returns void language plpgsql security definer set search_path = public as $$
declare o online_payments%rowtype; v numeric; v_id uuid;
begin
  select * into o from online_payments where stripe_intent = p_intent for update;
  if o.id is null then return; end if;
  v := least(p_total - o.refunded, o.amount - o.refunded - o.used);
  if v <= 0 then return; end if;
  insert into online_refunds (owner_id, payment_id, amount, reason, status, done_at) values (o.owner_id, o.id, v, 'Refunded in Stripe', 'done', now()) returning id into v_id;
  update online_payments set refunded = refunded + v, status = case when refunded + v >= amount and status = 'paid' then 'refunded' else status end where id = o.id;
  perform public.ledger_post(o, 'refund', v_id::text, -v, 'Refunded in Stripe');
end $$;

-- ─── 6. Paid ────────────────────────────────────────────────────────────────
-- Called with what Stripe itself reports, never with anything from a browser.
create or replace function public.online_payment_paid(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  o online_payments%rowtype; a appointments%rowtype; s payment_settings%rowtype;
  v_review text; v_ok boolean; v_hold int;
begin
  select * into o from online_payments where id = (p ->> 'id')::uuid for update;
  if o.id is null then raise exception 'NOT_FOUND'; end if;
  if o.paid_at is not null then return jsonb_build_object('state', 'already', 'appointment_id', o.appointment_id, 'status', o.status); end if;
  if o.stripe_session is distinct from p ->> 'session' or upper(p ->> 'currency') <> o.currency or round((p ->> 'amount')::numeric, 2) <> round(o.amount, 2)
     or (p ->> 'livemode')::boolean is distinct from o.livemode then raise exception 'PAYMENT_MISMATCH'; end if;

  select * into s from payment_settings where owner_id = o.owner_id;
  select * into a from appointments where id = o.appointment_id for update;
  v_ok := o.status = 'waiting' and a.id is not null and coalesce(a.status, 'pending') in ('pending', 'confirmed', 'arrived', 'in_service', 'completed');
  v_hold := coalesce(s.hold_days, 14);

  v_review := case
    when p ->> 'risk_level' in ('elevated', 'highest') then 'Stripe marked the card as risky'
    when o.client_email is not null and o.client_email = (select lower(email) from profiles where id = o.owner_id) then 'Paid with the salon''s own email address'
    when p ->> 'fingerprint' is not null and (select count(distinct public.phone_key(x.client_phone)) from online_payments x
           where x.card_fingerprint = p ->> 'fingerprint' and x.paid_at > now() - interval '30 days' and public.phone_key(x.client_phone) is distinct from public.phone_key(o.client_phone)) >= 2
      then 'The same card paid for several different clients' end;

  update online_payments set status = 'paid', paid_at = now(), stripe_intent = p ->> 'intent', stripe_charge = p ->> 'charge', card_fingerprint = p ->> 'fingerprint',
         card_brand = p ->> 'brand', card_last4 = p ->> 'last4', risk_level = p ->> 'risk_level', review = v_review, checkout_url = null, declines = 0,
         fee = case when v_ok then fee else 0 end,
         available_on = greatest(coalesce(a.appointment_date, current_date), current_date) + v_hold
   where id = o.id returning * into o;
  -- the same card on other clients' payments that weren't paid out yet
  if v_review like 'The same card%' then
    update online_payments set review = v_review where card_fingerprint = o.card_fingerprint and id <> o.id and review is null and available_on > current_date and paid_at > now() - interval '30 days';
  end if;
  perform public.ledger_post(o, 'payment', o.id::text, o.amount);
  perform public.ledger_post(o, 'fee', o.id::text, -o.fee);

  if not v_ok then
    -- the time was given back before the money arrived: everything is returned
    perform public.online_refund_queue(o.id, null, 'The booking had already ended when the payment arrived');
    return jsonb_build_object('state', 'late', 'appointment_id', o.appointment_id);
  end if;

  if o.confirm_on_pay then
    update appointments set status = 'confirmed' where user_id = o.owner_id and status = 'pending' and (id = o.appointment_id or (o.group_id is not null and group_id = o.group_id));
  end if;
  insert into notifications (user_id, type, title, message, link)
  values (o.owner_id, 'new_appointment', coalesce(o.notice ->> 'title', 'New online booking'),
          coalesce(o.notice ->> 'message', coalesce(o.client_name, 'A client') || ' booked online') || ' (paid ' || o.amount || ' ' || o.currency || ' online)', '/appointments');
  return jsonb_build_object('state', 'paid', 'appointment_id', o.appointment_id, 'review', v_review);
end $$;

-- ─── 7. Disputes ────────────────────────────────────────────────────────────
-- p: {intent, dispute, kind: opened | withdrawn | returned | won | lost, amount}
create or replace function public.online_dispute(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o online_payments%rowtype; v_amount numeric := (p ->> 'amount')::numeric; v_n int; v_new boolean := false; v_paused boolean := false;
begin
  select * into o from online_payments where stripe_intent = p ->> 'intent' for update;
  if o.id is null then return null; end if;
  case p ->> 'kind'
    when 'opened' then
      if o.status in ('paid', 'refunded') then
        v_new := true;
        update online_payments set status = 'disputed' where id = o.id;
        insert into notifications (user_id, type, title, message, link)
        values (o.owner_id, 'online_payment', 'A client disputed a payment', coalesce(o.client_name, 'A client') || ' asked their bank to take back ' || o.amount || ' ' || o.currency, '/payments');
        -- two disputes in 90 days: no more online payments until an admin has looked
        select count(*) into v_n from online_payments where owner_id = o.owner_id and status in ('disputed', 'lost') and paid_at > now() - interval '90 days';
        if v_n >= 2 then
          update payment_settings set paused_reason = 'Several payments were disputed', updated_at = now() where owner_id = o.owner_id and paused_reason is null;
          v_paused := found;
        end if;
      end if;
    when 'withdrawn' then perform public.ledger_post(o, 'dispute', p ->> 'dispute', -v_amount, 'Taken back by the bank while the dispute is open');
    when 'returned' then
      if exists (select 1 from salon_ledger where kind = 'dispute' and ref = p ->> 'dispute') then perform public.ledger_post(o, 'dispute_returned', p ->> 'dispute', v_amount, 'Dispute won'); end if;
    when 'won' then update online_payments set status = case when refunded >= amount then 'refunded' else 'paid' end where id = o.id and status = 'disputed';
    when 'lost' then update online_payments set status = 'lost' where id = o.id and status = 'disputed';
    else raise exception 'INVALID';
  end case;
  return jsonb_build_object('owner_id', o.owner_id, 'client', o.client_name, 'amount', o.amount, 'currency', o.currency, 'new', v_new, 'paused', v_paused);
end $$;

create or replace function public.online_payment_flag(p_intent text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o online_payments%rowtype;
begin
  update online_payments set review = p_reason where stripe_intent = p_intent and review is null and available_on > current_date returning * into o;
  if o.id is null then select * into o from online_payments where stripe_intent = p_intent; end if;
  if o.id is null then return null; end if;
  return jsonb_build_object('owner_id', o.owner_id, 'client', o.client_name, 'amount', o.amount, 'currency', o.currency);
end $$;

-- ─── 8. The booking changes ─────────────────────────────────────────────────
create or replace function public.online_payment_of(p_owner uuid, p_appointment uuid, p_group uuid)
returns public.online_payments language sql stable security definer set search_path = public as $$
  select o.* from online_payments o where o.owner_id = p_owner and (o.appointment_id = p_appointment or (p_group is not null and o.group_id = p_group))
   order by (o.paid_at is not null) desc, o.created_at desc limit 1
$$;

create or replace function public.booking_starts_at(p_appointment uuid)
returns timestamptz language sql stable security definer set search_path = public as $$
  select (a.appointment_date + a.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC')
    from appointments x join appointments a on a.user_id = x.user_id and (a.id = x.id or (x.group_id is not null and a.group_id = x.group_id))
    join profiles p on p.id = a.user_id
   where x.id = p_appointment order by a.appointment_date, a.appointment_time limit 1
$$;

create or replace function public.online_payment_follow()
returns trigger language plpgsql security definer set search_path = public as $$
declare o online_payments%rowtype; v_client boolean := auth.uid() is null and not public.is_service_role(); v_hours int; v_start timestamptz;
begin
  if new.source is distinct from 'online' then return null; end if;
  if new.status is not distinct from old.status and new.appointment_date is not distinct from old.appointment_date and new.appointment_time is not distinct from old.appointment_time then return null; end if;
  o := public.online_payment_of(new.user_id, new.id, new.group_id);
  if o.id is null then return null; end if;
  select refund_hours into v_hours from payment_settings where owner_id = o.owner_id;
  v_hours := coalesce(v_hours, 24);

  if (new.appointment_date, new.appointment_time) is distinct from (old.appointment_date, old.appointment_time) then
    v_start := (old.appointment_date + old.appointment_time) at time zone coalesce((select salon_timezone from profiles where id = new.user_id), 'UTC');
    update online_payments x set visit_date = new.appointment_date,
           available_on = case when x.available_on > current_date then greatest(new.appointment_date, current_date) + (x.available_on - greatest(coalesce(x.visit_date, x.paid_at::date), x.paid_at::date)) else x.available_on end,
           -- moving the visit after the deadline doesn't open a new chance to get the money back
           refund_locked = x.refund_locked or (v_client and x.paid_at is not null and v_start - make_interval(hours => v_hours) <= now())
     where x.id = o.id;
  end if;

  if new.status = 'cancelled' and old.status is distinct from 'cancelled'
     and not exists (select 1 from appointments g where new.group_id is not null and g.group_id = new.group_id and g.user_id = new.user_id and g.status <> 'cancelled') then
    if o.status = 'waiting' then
      update online_payments set status = 'expired', checkout_url = null where id = o.id;
    elsif o.status = 'paid' and o.amount - o.used - o.refunded > 0 then
      v_start := public.booking_starts_at(new.id);
      if v_client then
        if not o.refund_locked and v_start - make_interval(hours => v_hours) > now() then
          perform public.online_refund_queue(o.id, null, 'Cancelled in time by the client');
        end if;
      elsif coalesce(old.status, 'pending') = 'pending' then
        perform public.online_refund_queue(o.id, null, 'The salon couldn’t take the booking');
      else
        insert into notifications (user_id, type, title, message, link)
        values (o.owner_id, 'online_payment', 'Cancelled booking with an online payment',
                coalesce(o.client_name, 'The client') || ' paid ' || o.amount || ' ' || o.currency || ' online. Give it back if your salon cancelled the visit.', '/payments');
      end if;
    end if;
  end if;
  return null;
end $$;
drop trigger if exists trg_online_payment_follow on public.appointments;
create trigger trg_online_payment_follow after update of status, appointment_date, appointment_time on public.appointments
  for each row execute function public.online_payment_follow();

create or replace function public.online_payment_keep()
returns trigger language plpgsql security definer set search_path = public as $$
declare o online_payments%rowtype;
begin
  if old.source is distinct from 'online' or not exists (select 1 from profiles where id = old.user_id) then return old; end if;
  o := public.online_payment_of(old.user_id, old.id, old.group_id);
  if o.id is null or public.is_service_role() then return old; end if;
  if o.status = 'waiting' then update online_payments set status = 'expired', checkout_url = null where id = o.id;
  elsif o.status = 'paid' and o.amount - o.used - o.refunded > 0 and old.appointment_date >= current_date then
    raise exception 'BOOKING_HAS_PAYMENT: This booking was paid online. Cancel it instead, or refund the payment first (Online payments).';
  end if;
  return old;
end $$;
drop trigger if exists trg_online_payment_keep on public.appointments;
create trigger trg_online_payment_keep before delete on public.appointments for each row execute function public.online_payment_keep();

-- what the client sees on their booking page
create or replace function public.booking_payment(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a appointments%rowtype; o online_payments%rowtype; v_hours int; v_until timestamptz;
begin
  select * into a from appointments where manage_token = p_token;
  if a.id is null then return null; end if;
  o := public.online_payment_of(a.user_id, a.id, a.group_id);
  if o.id is null then return null; end if;
  select refund_hours into v_hours from payment_settings where owner_id = o.owner_id;
  v_until := public.booking_starts_at(a.id) - make_interval(hours => coalesce(v_hours, 24));
  return jsonb_build_object('status', o.status, 'amount', o.amount, 'currency', o.currency, 'refunded', o.refunded, 'used', o.used, 'left', greatest(0, o.total - o.amount),
    'pay_url', case when o.status = 'waiting' and o.expires_at > now() + interval '5 minutes' then o.checkout_url end, 'expires_at', o.expires_at,
    'refund_hours', coalesce(v_hours, 24), 'refundable', o.status = 'paid' and not o.refund_locked and v_until > now(), 'test', not o.livemode);
end $$;

-- ─── 9. At checkout ─────────────────────────────────────────────────────────
create or replace function public.appointment_prepaid(p_appointment uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); a appointments%rowtype; o online_payments%rowtype;
begin
  select * into a from appointments where id = p_appointment and user_id = v_owner;
  if a.id is null or not public.can_access_branch(a.branch_id) then return null; end if;
  o := public.online_payment_of(v_owner, a.id, a.group_id);
  if o.id is null or o.paid_at is null then return null; end if;
  return jsonb_build_object('id', o.id, 'status', o.status, 'amount', o.amount, 'currency', o.currency, 'left', case when o.status = 'paid' then o.amount - o.used - o.refunded else 0 end);
end $$;

-- "prepaid_online" is only accepted up to what that booking really paid. Refunding the sale sends that part back to the card.
create or replace function public.online_payment_at_till()
returns trigger language plpgsql security definer set search_path = public as $$
declare t pos_transactions%rowtype; w walk_ins%rowtype; a appointments%rowtype; o online_payments%rowtype;
begin
  if new.method <> 'prepaid_online' or new.amount = 0 then return new; end if;
  select * into t from pos_transactions where id = new.transaction_id;
  select * into w from walk_ins where id = t.walk_in_id;
  select * into a from appointments where id = w.appointment_id and user_id = new.owner_id;
  if a.id is null then raise exception 'PREPAID_NOT_FOUND'; end if;
  o := public.online_payment_of(new.owner_id, a.id, a.group_id);
  select * into o from online_payments where id = o.id for update;
  new.method_type := 'other';
  if new.amount > 0 then
    if o.id is null or o.status <> 'paid' or new.amount > o.amount - o.used - o.refunded then raise exception 'PREPAID_NOT_FOUND'; end if;
    update online_payments set used = used + new.amount where id = o.id;
  elsif o.id is not null then
    update online_payments set used = greatest(0, used + new.amount) where id = o.id;
    perform public.online_refund_queue(o.id, -new.amount, 'The sale was refunded');
  end if;
  return new;
end $$;
drop trigger if exists trg_online_payment_at_till on public.pos_payments;
create trigger trg_online_payment_at_till before insert on public.pos_payments for each row execute function public.online_payment_at_till();

-- ─── 10. The salon's own pages ──────────────────────────────────────────────
create or replace function public.payment_settings_get()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := auth.uid(); s payment_settings%rowtype;
begin
  if v_owner is null or public.get_effective_owner_id() is distinct from v_owner then raise exception 'NOT_ALLOWED'; end if;
  select * into s from payment_settings where owner_id = v_owner;
  return jsonb_build_object(
    'approved', coalesce(s.approved, false), 'requested_at', s.requested_at, 'paused_reason', s.paused_reason, 'max_payment', coalesce(s.max_payment, 0), 'monthly_limit', coalesce(s.monthly_limit, 0),
    'fee_percent', coalesce(s.fee_percent, 0), 'fee_fixed', coalesce(s.fee_fixed, 0), 'hold_days', coalesce(s.hold_days, 7),
    'deposits_on', coalesce(s.deposits_on, false), 'deposit_kind', coalesce(s.deposit_kind, 'percent'), 'deposit_value', coalesce(s.deposit_value, 20), 'refund_hours', coalesce(s.refund_hours, 24),
    'payout_details', s.payout_details, 'payout_changed_at', s.payout_changed_at, 'stripe_started', s.stripe_account_id is not null, 'stripe_ready', coalesce(s.stripe_ready, false),
    'currency_changed', coalesce(s.approved and s.currency is distinct from public.pay_currency(v_owner), false),
    'currency', public.pay_currency(v_owner), 'minimum', public.pay_minimum(public.pay_currency(v_owner)),
    'booking_on', (select booking_enabled from profiles where id = v_owner), 'change_hours', (select booking_change_hours from profiles where id = v_owner));
end $$;

create or replace function public.payment_settings_save(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := auth.uid(); v_kind text := p ->> 'deposit_kind'; v_value numeric := (p ->> 'deposit_value')::numeric; v_hours int := (p ->> 'refund_hours')::int;
begin
  if v_owner is null or public.get_effective_owner_id() is distinct from v_owner then raise exception 'NOT_ALLOWED'; end if;
  if v_kind not in ('percent', 'fixed') or v_value is null or v_value <= 0 or (v_kind = 'percent' and v_value > 100) then raise exception 'INVALID_DEPOSIT'; end if;
  if v_hours is null or v_hours < 0 or v_hours > 336 then raise exception 'INVALID_HOURS'; end if;
  insert into payment_settings (owner_id, deposits_on, deposit_kind, deposit_value, refund_hours) values (v_owner, coalesce((p ->> 'deposits_on')::boolean, false), v_kind, v_value, v_hours)
  on conflict (owner_id) do update set deposits_on = excluded.deposits_on, deposit_kind = excluded.deposit_kind, deposit_value = excluded.deposit_value, refund_hours = excluded.refund_hours, updated_at = now();
end $$;

create or replace function public.payment_request()
returns boolean language plpgsql security definer set search_path = public as $$
declare v_owner uuid := auth.uid(); v_first boolean;
begin
  if v_owner is null or public.get_effective_owner_id() is distinct from v_owner then raise exception 'NOT_ALLOWED'; end if;
  v_first := not exists (select 1 from payment_settings where owner_id = v_owner and (approved or requested_at > now() - interval '1 day'));
  insert into payment_settings (owner_id, requested_at) values (v_owner, now())
  on conflict (owner_id) do update set requested_at = case when payment_settings.approved then payment_settings.requested_at else now() end;
  return v_first;
end $$;

create or replace function public.payout_details_save(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := auth.uid(); v jsonb;
begin
  if v_owner is null or public.get_effective_owner_id() is distinct from v_owner then raise exception 'NOT_ALLOWED'; end if;
  v := jsonb_build_object('name', left(btrim(coalesce(p ->> 'name', '')), 120), 'account', left(regexp_replace(upper(coalesce(p ->> 'account', '')), '\s', '', 'g'), 40),
                          'bank', left(btrim(coalesce(p ->> 'bank', '')), 120), 'swift', left(regexp_replace(upper(coalesce(p ->> 'swift', '')), '\s', '', 'g'), 11));
  if length(v ->> 'name') < 2 or v ->> 'account' !~ '^[A-Z0-9-]{5,40}$' then raise exception 'INVALID_ACCOUNT'; end if;
  insert into payment_settings (owner_id, payout_details, payout_changed_at) values (v_owner, v, now())
  on conflict (owner_id) do update set payout_details = excluded.payout_details,
     payout_changed_at = case when payment_settings.payout_details is distinct from excluded.payout_details then now() else payment_settings.payout_changed_at end;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, v_owner, 'payout_details', 'payment_settings', v_owner::text, jsonb_build_object('account_ends', right(v ->> 'account', 4)));
end $$;

-- p: {status, search, limit, offset}
create or replace function public.online_payments_list(p jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); v_money boolean; v_refund boolean; v_rows jsonb; v_total int;
  v_q text := nullif(btrim(coalesce(p ->> 'search', '')), ''); v_status text := nullif(p ->> 'status', '');
  v_limit int := least(greatest(coalesce((p ->> 'limit')::int, 20), 1), 100); v_offset int := greatest(coalesce((p ->> 'offset')::int, 0), 0);
begin
  if v_owner is null or auth.uid() is null or not (auth.uid() = v_owner or public.member_can(v_owner, 'orders')) then raise exception 'NOT_ALLOWED'; end if;
  v_money := auth.uid() = v_owner or (public.member_can(v_owner, 'reports_pnl') and public.my_branch_ids() is null);
  v_refund := auth.uid() = v_owner or public.member_can(v_owner, 'orders_refund');
  with base as (
    select o.*, a.status as visit_status, a.appointment_date, a.appointment_time,
           (o.status = 'paid' and a.status = 'cancelled' and o.amount - o.used - o.refunded > 0) as decide
      from online_payments o left join appointments a on a.id = o.appointment_id
     where o.owner_id = v_owner and o.paid_at is not null and public.can_access_branch(o.branch_id)
       and (v_q is null or o.client_name ilike '%' || v_q || '%' or (length(regexp_replace(v_q, '\D', '', 'g')) >= 4 and public.phone_key(o.client_phone) like '%' || regexp_replace(v_q, '\D', '', 'g') || '%'))
  ), hit as (
    select * from base where v_status is null or (v_status = 'decide' and decide) or status = v_status
  )
  select (select count(*) from hit), coalesce(jsonb_agg(jsonb_build_object(
      'id', h.id, 'client', h.client_name, 'phone', h.client_phone, 'services', h.services, 'amount', h.amount, 'currency', h.currency, 'total', h.total, 'fee', case when v_money then h.fee end,
      'status', h.status, 'used', h.used, 'refunded', h.refunded, 'left', case when h.status = 'paid' then h.amount - h.used - h.refunded else 0 end, 'paid_at', h.paid_at,
      'date', h.appointment_date, 'time', to_char(h.appointment_time, 'HH24:MI'), 'visit_status', h.visit_status, 'decide', h.decide, 'review', h.review is not null,
      'card', nullif(concat_ws(' ', initcap(h.card_brand), h.card_last4), ''), 'available_on', h.available_on, 'test', not h.livemode,
      'refund_status', (select r.status from online_refunds r where r.payment_id = h.id order by r.created_at desc limit 1)) order by h.paid_at desc), '[]'::jsonb)
    into v_total, v_rows from (select * from hit order by paid_at desc limit v_limit offset v_offset) h;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'can_refund', v_refund,
    'balances', case when v_money then coalesce((select jsonb_agg(to_jsonb(b)) from public.salon_balance(v_owner) b), '[]'::jsonb) end,
    'payouts', case when v_money then coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'amount', x.amount, 'currency', x.currency, 'method', x.method, 'status', x.status, 'reference', x.reference, 'created_at', x.created_at) order by x.created_at desc)
        from (select * from salon_payouts where owner_id = v_owner order by created_at desc limit 20) x), '[]'::jsonb) end,
    'active', public.deposits_active(v_owner), 'hold_days', (select hold_days from payment_settings where owner_id = v_owner));
end $$;

-- ─── 11. The platform's side (server only) ──────────────────────────────────
create or replace function public.admin_payments()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'salons', coalesce((select jsonb_agg(jsonb_build_object('owner_id', s.owner_id, 'name', coalesce(p.salon_name, p.email), 'email', p.email, 'country', p.country, 'joined', p.created_at, 'currency', public.pay_currency(s.owner_id), 'approved_currency', s.currency,
        'approved', s.approved, 'requested_at', s.requested_at, 'paused_reason', s.paused_reason, 'deposits_on', s.deposits_on, 'max_payment', s.max_payment, 'monthly_limit', s.monthly_limit,
        'fee_percent', s.fee_percent, 'fee_fixed', s.fee_fixed, 'hold_days', s.hold_days, 'payout_details', s.payout_details, 'payout_changed_at', s.payout_changed_at,
        'stripe_account_id', s.stripe_account_id, 'stripe_ready', s.stripe_ready,
        'taken_30d', coalesce((select sum(amount) from online_payments o where o.owner_id = s.owner_id and o.livemode and o.paid_at > now() - interval '30 days'), 0),
        'disputes', (select count(*) from online_payments o where o.owner_id = s.owner_id and o.status in ('disputed', 'lost')),
        'balances', coalesce((select jsonb_agg(to_jsonb(b)) from public.salon_balance(s.owner_id) b), '[]'::jsonb)) order by (s.requested_at is not null and not s.approved) desc, p.salon_name)
      from payment_settings s join profiles p on p.id = s.owner_id), '[]'::jsonb),
    'review', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'salon', p.salon_name, 'client', o.client_name, 'email', o.client_email, 'amount', o.amount, 'currency', o.currency, 'reason', o.review, 'risk', o.risk_level,
        'card', concat_ws(' ', o.card_brand, o.card_last4), 'status', o.status, 'paid_at', o.paid_at, 'intent', o.stripe_intent) order by o.paid_at desc)
      from online_payments o join profiles p on p.id = o.owner_id where o.review is not null or o.status = 'disputed'), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'salon', p.salon_name, 'amount', r.amount, 'currency', o.currency, 'status', r.status, 'error', r.error, 'intent', o.stripe_intent, 'created_at', r.created_at) order by r.created_at desc)
      from online_refunds r join online_payments o on o.id = r.payment_id join profiles p on p.id = r.owner_id where r.status in ('failed', 'stuck') and r.created_at > now() - interval '60 days'), '[]'::jsonb),
    'payouts', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'salon', p.salon_name, 'amount', x.amount, 'currency', x.currency, 'method', x.method, 'status', x.status, 'reference', x.reference, 'error', x.error, 'by', x.created_by, 'created_at', x.created_at) order by x.created_at desc)
      from (select * from salon_payouts order by created_at desc limit 50) x join profiles p on p.id = x.owner_id), '[]'::jsonb))
$$;

create or replace function public.admin_payment_settings(p_owner uuid, p jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  insert into payment_settings (owner_id) values (p_owner) on conflict do nothing;
  update payment_settings set
    approved = coalesce((p ->> 'approved')::boolean, approved),
    approved_at = case when (p ->> 'approved')::boolean and not approved then now() else approved_at end,
    max_payment = coalesce((p ->> 'max_payment')::numeric, max_payment), monthly_limit = coalesce((p ->> 'monthly_limit')::numeric, monthly_limit),
    fee_percent = coalesce((p ->> 'fee_percent')::numeric, fee_percent), fee_fixed = coalesce((p ->> 'fee_fixed')::numeric, fee_fixed),
    hold_days = coalesce((p ->> 'hold_days')::int, hold_days),
    currency = case when p ? 'max_payment' then public.pay_currency(p_owner) else currency end,
    paused_reason = case when p ? 'paused_reason' then nullif(btrim(p ->> 'paused_reason'), '') else paused_reason end,
    stripe_account_id = coalesce(p ->> 'stripe_account_id', stripe_account_id), stripe_ready = coalesce((p ->> 'stripe_ready')::boolean, stripe_ready),
    updated_at = now()
  where owner_id = p_owner;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details) values (p_owner, null, 'payment_settings', 'payment_settings', p_owner::text, p);
end $$;

create or replace function public.admin_payment_ok(p_id uuid)
returns void language sql security definer set search_path = public as $$
  update online_payments set review = null where id = p_id
$$;

create or replace function public.salon_payout_create(p_owner uuid, p_amount numeric, p_currency text, p_method text, p_reference text, p_by text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare s payment_settings%rowtype; v_avail numeric; v_id uuid; v numeric := public.pay_round(p_currency, p_amount);
begin
  select * into s from payment_settings where owner_id = p_owner for update;   -- one payout at a time
  if s.owner_id is null then raise exception 'NOT_FOUND'; end if;
  select b.available into v_avail from public.salon_balance(p_owner) b where b.currency = upper(p_currency);
  if v is null or v <= 0 or v > coalesce(v_avail, 0) then raise exception 'NOT_ENOUGH'; end if;
  if p_method = 'stripe' and (s.stripe_account_id is null or not s.stripe_ready) then raise exception 'STRIPE_NOT_READY'; end if;
  if p_method = 'bank' then
    if s.payout_details is null then raise exception 'NO_BANK_DETAILS'; end if;
    if s.payout_changed_at > now() - interval '3 days' then raise exception 'DETAILS_JUST_CHANGED'; end if;
    if length(btrim(coalesce(p_reference, ''))) < 3 then raise exception 'REFERENCE_REQUIRED'; end if;
  end if;
  insert into salon_payouts (owner_id, amount, currency, method, status, reference, created_by)
  values (p_owner, v, upper(p_currency), p_method, case when p_method = 'stripe' then 'sending' else 'sent' end, nullif(btrim(p_reference), ''), p_by) returning id into v_id;
  insert into salon_ledger (owner_id, payout_id, kind, ref, amount, currency) values (p_owner, v_id, 'payout', v_id::text, -v, upper(p_currency));
  return jsonb_build_object('id', v_id, 'amount', v, 'account', s.stripe_account_id);
end $$;

create or replace function public.salon_payout_result(p_id uuid, p_ok boolean, p_transfer text, p_error text)
returns void language plpgsql security definer set search_path = public as $$
declare x salon_payouts%rowtype;
begin
  select * into x from salon_payouts where id = p_id for update;
  if x.id is null or x.status <> 'sending' then return; end if;
  update salon_payouts set status = case when p_ok then 'sent' else 'failed' end, stripe_transfer = p_transfer, error = left(p_error, 300) where id = p_id;
  if not p_ok then insert into salon_ledger (owner_id, payout_id, kind, ref, amount, currency, note) values (x.owner_id, x.id, 'payout_failed', x.id::text, x.amount, x.currency, p_error); end if;
end $$;

-- Receipts, shift reports and the report pages call this money "Paid online", like the screens do
do $$
declare r record; c text := $q$when 'gift_card' then 'Gift card'$q$;
begin
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname in ('public', 'report_engine') and p.prokind = 'f' and p.prosrc like '%' || c || '%' and p.prosrc not like '%prepaid_online%' loop
    execute replace(pg_get_functiondef(r.oid), c, $q$when 'prepaid_online' then 'Paid online' $q$ || c);
  end loop;
end $$;

-- ─── 12. Who may call what ──────────────────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in (
      'pay_currency', 'deposits_active', 'deposit_for', 'deposit_guard', 'ledger_post', 'salon_balance', 'booking_hold', 'online_payment_session', 'online_payment_release', 'online_payments_due',
      'online_payment_declined', 'online_refund_queue', 'claim_online_refunds', 'online_refund_result', 'online_refund_external', 'online_payment_paid', 'online_dispute', 'online_payment_flag',
      'online_payment_of', 'booking_starts_at', 'online_payment_follow', 'online_payment_keep', 'online_payment_at_till', 'admin_payments', 'admin_payment_settings', 'admin_payment_ok',
      'salon_payout_create', 'salon_payout_result', 'booking_deposit_info', 'booking_payment', 'online_refund_request', 'appointment_prepaid', 'payment_settings_get', 'payment_settings_save',
      'payment_request', 'payout_details_save', 'online_payments_list') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('booking_deposit_info', 'booking_payment') then execute format('grant execute on function %s to anon, authenticated, service_role', f.sig);
    elsif f.proname in ('online_refund_request', 'appointment_prepaid', 'payment_settings_get', 'payment_settings_save', 'payment_request', 'payout_details_save', 'online_payments_list') then
      execute format('grant execute on function %s to authenticated', f.sig);
    elsif f.proname not in ('deposit_guard', 'online_payment_follow', 'online_payment_keep', 'online_payment_at_till') then execute format('grant execute on function %s to service_role', f.sig);
    end if;
  end loop;
end $$;

commit;
notify pgrst, 'reload schema';
