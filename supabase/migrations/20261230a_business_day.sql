-- ════════════════════════════════════════════════════════════════════════════
-- Business day (operational day)
--
-- A salon open until 3 AM wants a 1 AM checkout counted on the evening it belongs to.
-- Each sale-type record now stores the business day it belongs to, worked out once when
-- it is created, so past reports never move when a setting changes later:
--
--   business date = local date of (time in the salon's time zone − "business day ends at")
--
-- "Business day ends at" is set for the salon (profiles.day_ends_at, default midnight) and
-- can be changed for each branch (branches.day_ends_at; empty = follow the salon).
-- Records tied to a sale take the sale's day, so an invoice, its payments, tax, tips,
-- stock used and gift cards sold always land on the same day.
--
-- Run once in the Supabase SQL Editor. Safe to run again.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── Settings ──────────────────────────────────────────────────────────────
alter table public.profiles add column if not exists day_ends_at time not null default '00:00';
alter table public.branches add column if not exists day_ends_at time;
do $$ begin
  alter table public.profiles add constraint profiles_day_ends_at_range check (day_ends_at < '12:00');
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.branches add constraint branches_day_ends_at_range check (day_ends_at is null or day_ends_at < '12:00');
exception when duplicate_object then null; end $$;

-- the business date of a moment, for a salon and (optionally) one of its branches
create or replace function public.business_date_at(p_owner uuid, p_branch uuid, p_at timestamptz)
returns date language sql stable security definer set search_path = public as $$
  select ((coalesce(p_at, now()) at time zone coalesce(p.salon_timezone, 'UTC'))
          - (coalesce((select b.day_ends_at from branches b where b.id = p_branch and b.user_id = p_owner), p.day_ends_at, time '00:00') - time '00:00'))::date
    from profiles p where p.id = p_owner
$$;

-- an appointment's business date: a 1 AM booking in a salon open until 3 AM belongs to the evening before
create or replace function public.appointment_business_date(p_owner uuid, p_branch uuid, p_date date, p_time time)
returns date language sql stable security definer set search_path = public as $$
  select case when p_date is null then null
              when p_time is not null and p_time < coalesce((select b.day_ends_at from branches b where b.id = p_branch and b.user_id = p_owner),
                                                            (select p.day_ends_at from profiles p where p.id = p_owner), time '00:00')
              then p_date - 1 else p_date end
$$;

-- "today" as the business day, for the salon or one branch (the app asks this instead of the clock)
create or replace function public.business_today(p_branch uuid default null)
returns date language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null then return null; end if;
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and user_id = v_owner) then p_branch := null; end if;
  return public.business_date_at(v_owner, p_branch, now());
end $$;
revoke all on function public.business_today(uuid) from public;
grant execute on function public.business_today(uuid) to authenticated;
revoke all on function public.business_date_at(uuid, uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.appointment_business_date(uuid, uuid, date, time) from public, anon, authenticated;

-- ─── First values for the setting ──────────────────────────────────────────
-- Salons whose opening hours already run past midnight start with their latest closing time,
-- so a 1 AM sale is counted on the evening it belongs to (as the queue already does).
-- Everyone else keeps midnight. This runs only the first time (the column is new).
create table if not exists public._business_day_seeded (done boolean primary key default true);
do $$
begin
  if exists (select 1 from public._business_day_seeded) then return; end if;
  -- salon-wide hours (no branch)
  update profiles p set day_ends_at = least(x.cut, time '11:59')
    from (select h.owner_id, max(case when h.closes2 is not null and h.opens2 is not null and h.closes2 <= h.opens2 then h.closes2
                                      when h.closes <= h.opens then h.closes end) cut
            from business_hours h where h.is_open and h.branch_id is null group by h.owner_id) x
   where x.owner_id = p.id and x.cut is not null and x.cut > time '00:00';
  -- branches with their own hours
  update branches b set day_ends_at = least(x.cut, time '11:59')
    from (select h.branch_id, max(case when h.closes2 is not null and h.opens2 is not null and h.closes2 <= h.opens2 then h.closes2
                                       when h.closes <= h.opens then h.closes end) cut
            from business_hours h where h.is_open and h.branch_id is not null group by h.branch_id) x
   where x.branch_id = b.id and x.cut is not null and x.cut > time '00:00';
  insert into public._business_day_seeded values (true);
end $$;
alter table public._business_day_seeded enable row level security;
revoke all on public._business_day_seeded from anon, authenticated;

-- ─── Stored business dates ─────────────────────────────────────────────────
alter table public.walk_ins                add column if not exists business_date date;
alter table public.walk_ins                add column if not exists refund_business_date date;
alter table public.pos_transactions        add column if not exists business_date date;
alter table public.gift_cards              add column if not exists business_date date;
alter table public.gift_card_transactions  add column if not exists business_date date;
alter table public.membership_transactions add column if not exists business_date date;
alter table public.wallet_ledger           add column if not exists business_date date;
alter table public.stock_adjustments       add column if not exists business_date date;
alter table public.appointments            add column if not exists business_date date;

-- Set when a record is created and kept for good (an edit can't move a sale to another day).
create or replace function public.bd_walk_in()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.business_date := public.business_date_at(new.user_id, new.branch_id, coalesce(new.created_at, now()));
  else
    new.business_date := coalesce(old.business_date, public.business_date_at(new.user_id, new.branch_id, coalesce(new.created_at, now())));
    new.refund_business_date := old.refund_business_date;
  end if;
  if new.refunded_at is not null and new.refund_business_date is null then
    new.refund_business_date := public.business_date_at(new.user_id, new.branch_id, new.refunded_at);
  end if;
  if new.refunded_at is null then new.refund_business_date := null; end if;
  return new;
end $$;
drop trigger if exists trg_bd_walk_in on public.walk_ins;
create trigger trg_bd_walk_in before insert or update on public.walk_ins for each row execute function public.bd_walk_in();

create or replace function public.bd_pos_tx()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.business_date is not null then new.business_date := old.business_date; return new; end if;
  new.business_date := coalesce(
    (select w.business_date from walk_ins w where w.id = new.walk_in_id and new.kind <> 'refund'),
    public.business_date_at(new.owner_id, new.branch_id, coalesce(new.created_at, now())));
  return new;
end $$;
drop trigger if exists trg_bd_pos_tx on public.pos_transactions;
create trigger trg_bd_pos_tx before insert or update on public.pos_transactions for each row execute function public.bd_pos_tx();

create or replace function public.bd_gift_card()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.business_date is not null then new.business_date := old.business_date; return new; end if;
  new.business_date := coalesce(
    (select t.business_date from pos_transactions t where t.id = new.transaction_id),
    (select w.business_date from walk_ins w where w.id = new.walk_in_id),
    public.business_date_at(new.owner_id, new.branch_id, coalesce(new.created_at, now())));
  return new;
end $$;
drop trigger if exists trg_bd_gift_card on public.gift_cards;
create trigger trg_bd_gift_card before insert or update on public.gift_cards for each row execute function public.bd_gift_card();

create or replace function public.bd_gift_card_tx()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.business_date is not null then new.business_date := old.business_date; return new; end if;
  new.business_date := coalesce(
    (select w.business_date from walk_ins w where w.id = new.walk_in_id),
    public.business_date_at(new.owner_id, (select g.branch_id from gift_cards g where g.id = new.card_id), coalesce(new.created_at, now())));
  return new;
end $$;
drop trigger if exists trg_bd_gift_card_tx on public.gift_card_transactions;
create trigger trg_bd_gift_card_tx before insert or update on public.gift_card_transactions for each row execute function public.bd_gift_card_tx();

create or replace function public.bd_membership_tx()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.business_date is not null then new.business_date := old.business_date; return new; end if;
  new.business_date := coalesce(
    (select t.business_date from pos_transactions t where t.id = new.transaction_id),
    public.business_date_at(new.owner_id, new.branch_id, coalesce(new.created_at, now())));
  return new;
end $$;
drop trigger if exists trg_bd_membership_tx on public.membership_transactions;
create trigger trg_bd_membership_tx before insert or update on public.membership_transactions for each row execute function public.bd_membership_tx();

create or replace function public.bd_wallet()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.business_date is not null then new.business_date := old.business_date; return new; end if;
  new.business_date := coalesce(
    (select t.business_date from pos_transactions t where t.id = new.transaction_id),
    (select w.business_date from walk_ins w where w.id = new.walk_in_id),
    public.business_date_at(new.owner_id, new.branch_id, coalesce(new.created_at, now())));
  return new;
end $$;
drop trigger if exists trg_bd_wallet on public.wallet_ledger;
create trigger trg_bd_wallet before insert or update on public.wallet_ledger for each row execute function public.bd_wallet();

create or replace function public.bd_stock()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.business_date is not null then new.business_date := old.business_date; return new; end if;
  new.business_date := coalesce(
    (select w.business_date from walk_ins w where w.id = new.walk_in_id),
    public.business_date_at(new.user_id, new.branch_id, coalesce(new.created_at, now())));
  return new;
end $$;
drop trigger if exists trg_bd_stock on public.stock_adjustments;
create trigger trg_bd_stock before insert or update on public.stock_adjustments for each row execute function public.bd_stock();

-- appointments follow their (re)scheduled date and time
create or replace function public.bd_appointment()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.appointment_date is distinct from old.appointment_date or new.appointment_time is distinct from old.appointment_time
     or new.branch_id is distinct from old.branch_id or old.business_date is null then
    new.business_date := public.appointment_business_date(new.user_id, new.branch_id, new.appointment_date, new.appointment_time);
  else
    new.business_date := old.business_date;
  end if;
  return new;
end $$;
drop trigger if exists trg_bd_appointment on public.appointments;
create trigger trg_bd_appointment before insert or update on public.appointments for each row execute function public.bd_appointment();

-- ─── Fill in existing records (once; only rows without a date) ─────────────
update public.walk_ins w set business_date = public.business_date_at(w.user_id, w.branch_id, w.created_at)
 where w.business_date is null;
update public.walk_ins w set refund_business_date = public.business_date_at(w.user_id, w.branch_id, w.refunded_at)
 where w.refunded_at is not null and w.refund_business_date is null;
update public.pos_transactions t set business_date = coalesce(
    (select w.business_date from walk_ins w where w.id = t.walk_in_id and t.kind <> 'refund'),
    public.business_date_at(t.owner_id, t.branch_id, t.created_at))
 where t.business_date is null;
update public.gift_cards g set business_date = coalesce(
    (select t.business_date from pos_transactions t where t.id = g.transaction_id),
    (select w.business_date from walk_ins w where w.id = g.walk_in_id),
    public.business_date_at(g.owner_id, g.branch_id, g.created_at))
 where g.business_date is null;
update public.gift_card_transactions x set business_date = coalesce(
    (select w.business_date from walk_ins w where w.id = x.walk_in_id),
    public.business_date_at(x.owner_id, (select g.branch_id from gift_cards g where g.id = x.card_id), x.created_at))
 where x.business_date is null;
update public.membership_transactions m set business_date = coalesce(
    (select t.business_date from pos_transactions t where t.id = m.transaction_id),
    public.business_date_at(m.owner_id, m.branch_id, m.created_at))
 where m.business_date is null;
update public.wallet_ledger l set business_date = coalesce(
    (select t.business_date from pos_transactions t where t.id = l.transaction_id),
    (select w.business_date from walk_ins w where w.id = l.walk_in_id),
    public.business_date_at(l.owner_id, l.branch_id, l.created_at))
 where l.business_date is null;
update public.stock_adjustments a set business_date = coalesce(
    (select w.business_date from walk_ins w where w.id = a.walk_in_id),
    public.business_date_at(a.user_id, a.branch_id, a.created_at))
 where a.business_date is null;
update public.appointments a set business_date = public.appointment_business_date(a.user_id, a.branch_id, a.appointment_date, a.appointment_time)
 where a.business_date is null;

-- ─── Indexes for date filters ──────────────────────────────────────────────
create index if not exists walk_ins_owner_bd_idx            on public.walk_ins (user_id, business_date);
create index if not exists walk_ins_owner_refund_bd_idx     on public.walk_ins (user_id, refund_business_date) where refund_business_date is not null;
create index if not exists pos_tx_owner_bd_idx              on public.pos_transactions (owner_id, business_date);
create index if not exists gift_cards_owner_bd_idx          on public.gift_cards (owner_id, business_date);
create index if not exists gift_card_tx_owner_bd_idx        on public.gift_card_transactions (owner_id, business_date);
create index if not exists membership_tx_owner_bd_idx       on public.membership_transactions (owner_id, business_date);
create index if not exists wallet_ledger_owner_bd_idx       on public.wallet_ledger (owner_id, business_date);
create index if not exists stock_adj_owner_bd_idx           on public.stock_adjustments (user_id, business_date);
create index if not exists appointments_owner_bd_idx        on public.appointments (user_id, business_date);

-- ─── The queue's "today" follows the same business day ─────────────────────
create or replace function public.op_now(p_owner uuid, p_branch uuid, out day date, out nowm integer)
returns record language plpgsql stable security definer set search_path = public as $$
declare v_local timestamp; m int;
begin
  select now() at time zone coalesce(salon_timezone, 'UTC') into v_local from profiles where id = p_owner;
  v_local := coalesce(v_local, now() at time zone 'UTC');
  m := public.tmin(v_local::time);
  -- still the evening before: the business day hasn't ended yet, or tonight's hours run past midnight
  if public.business_date_at(p_owner, p_branch, now()) < v_local::date
     or exists (select 1 from public.op_sessions(p_owner, p_branch, v_local::date - 1) x where x.e > m + 1440) then
    day := v_local::date - 1; nowm := m + 1440;
  else
    day := v_local::date; nowm := m;
  end if;
end $$;

-- ═══ Costs for a period: one rule for the P&L, the dashboard and the emails ═══
-- Monthly costs (bills that repeat every month, plus the expense categories the owner spreads: rent and
-- utilities by default) are spread across the days of their month, and so is payroll, so a single day or week carries its fair share
-- instead of a whole month landing on the day it was entered. Everything else counts on its own date.
alter table public.profiles add column if not exists expense_spread jsonb not null default '["rent", "utilities"]'::jsonb;

create or replace function report_engine.costs(p_owner uuid, p_from date, p_to date, p_br uuid[], p_basis text)
returns jsonb language sql stable set search_path = public as $$
  with sp as (select coalesce((select expense_spread from profiles where id = p_owner), '[]'::jsonb) s),
  e as (
    select x.category, x.amount, x.expense_date,
           -- monthly: bills set to repeat every month, or a category the owner spreads (rent, utilities by default)
           (coalesce(x.category, '') <> 'inventory'
            and (x.is_recurring or x.recurring_source_id is not null or (x.category is not null and (select s from sp) ? x.category))) as monthly,
           date_trunc('month', x.expense_date)::date as m0
      from expenses x
     where x.user_id = p_owner and coalesce(x.approval_status, 'approved') = 'approved'
       and x.expense_date between date_trunc('month', p_from)::date and (date_trunc('month', p_to) + interval '1 month - 1 day')::date
       and (x.category <> 'inventory' or p_basis = 'purchase')
       and (p_br is null or x.branch_id = any (p_br))),
  s as (
    select category, monthly,
           case when monthly then amount * greatest(0, least(p_to, (m0 + interval '1 month - 1 day')::date) - greatest(p_from, m0) + 1)::numeric
                                     / extract(day from (m0 + interval '1 month - 1 day'))::numeric
                when expense_date between p_from and p_to then amount else 0 end as amt,
           (expense_date between p_from and p_to) as dated_in
      from e),
  agg as (
    select category, round(sum(amt), 2) amount, count(*) filter (where dated_in or monthly)::int n, bool_or(monthly) spread
      from s group by category having round(sum(amt), 2) <> 0),
  pay as (
    select coalesce(sum(pe.total_payable * greatest(0, least(p_to, (pe.month + interval '1 month - 1 day')::date) - greatest(p_from, pe.month) + 1)::numeric
                                        / extract(day from (pe.month + interval '1 month - 1 day'))::numeric), 0) amt,
           count(*) n
      from payroll_entries pe
     where pe.user_id = p_owner and p_br is null
       and pe.month between date_trunc('month', p_from)::date and date_trunc('month', p_to)::date)
  select jsonb_build_object(
    'expenses', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'amount', amount, 'n', n, 'spread', spread) order by amount desc) from agg), '[]'::jsonb),
    'expenses_total', coalesce((select round(sum(amount), 2) from agg), 0),
    'payroll', round((select amt from pay), 2),
    'payroll_entries', (select n from pay),
    -- months in the period with no payroll generated yet (their staff cost is not in the profit)
    'payroll_missing_months', (select count(*) from generate_series(date_trunc('month', p_from), date_trunc('month', p_to), interval '1 month') g(m)
                                where p_br is null and not exists (select 1 from payroll_entries pe where pe.user_id = p_owner and pe.month = g.m::date)
                                  and exists (select 1 from staff st where st.user_id = p_owner)),
    'spread_categories', (select s from sp))
$$;

-- the same costs for callers outside the report engine (the Profit & loss function runs with the caller's rights)
create or replace function public.period_costs(p_from date, p_to date, p_branch uuid default null, p_basis text default 'usage')
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null then return null; end if;
  if not (auth.uid() = v_owner or public.is_service_role() or public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  if not public.branch_param_ok(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_to < p_from or p_to - p_from > 731 then raise exception 'BAD_RANGE'; end if;
  return report_engine.costs(v_owner, p_from, p_to, case when p_branch is null then null else array[p_branch] end,
                             case when p_basis = 'purchase' then 'purchase' else 'usage' end);
end $$;
revoke all on function public.period_costs(date, date, uuid, text) from public;
grant execute on function public.period_costs(date, date, uuid, text) to authenticated;

-- ═══ Every report counts by business day (same logic as before, business dates instead of clock dates) ═══
-- report_engine.appt_sales
CREATE OR REPLACE FUNCTION report_engine.appt_sales(c report_engine.ctx)
 RETURNS TABLE(id uuid, d date, branch_id uuid, staff_id uuid, service_id uuid, client_key text, client_name text, gross numeric, discount numeric, net numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select a.id, a.business_date, a.branch_id, a.staff_id, a.service_id, public.phone_key(a.client_phone), a.client_name,
         coalesce(a.total_amount, 0), least(coalesce(a.discount_amount, 0), coalesce(a.total_amount, 0)),
         greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0)
    from appointments a
   where a.user_id = c.owner and a.payment_status = 'paid' and coalesce(a.status, '') <> 'cancelled'
     and a.business_date between c.d0 and c.d1
     and (c.br is null or a.branch_id = any (c.br))
     and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
     and not exists (select 1 from walk_ins w where w.user_id = c.owner and w.appointment_id is null
                       and public.phone_key(w.client_phone) = public.phone_key(a.client_phone)
                       and w.business_date = a.business_date)
$function$;

-- report_engine.appts
CREATE OR REPLACE FUNCTION report_engine.appts(c report_engine.ctx)
 RETURNS SETOF appointments
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select * from appointments a where a.user_id = c.owner and a.business_date between c.d0 and c.d1 and (c.br is null or a.branch_id = any (c.br))
$function$;

-- public.client_directory
CREATE OR REPLACE FUNCTION public.client_directory()
 RETURNS TABLE(key text, name text, phone text, email text, birthday date, notes text, first_visit date, last_visit date, visits integer, spend numeric, avg_ticket numeric, avg_gap_days integer, no_shows integer, cancellations integer, next_appointment date, upcoming integer, top_service text, service_ids uuid[], membership text, package text, loyalty numeric, created date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with o as (select public.get_effective_owner_id() as id),
  ts as (select (now() at time zone coalesce((select salon_timezone from profiles where id = (select id from o)), 'UTC'))::date as today),
  sales as (
    select w.id, phone_key(w.client_phone) as k, w.client_name as nm, w.client_phone as ph,
           w.business_date as d,
           coalesce(w.total, 0) as amt, w.appointment_id, w.created_at as ts
      from walk_ins w where w.user_id = (select id from o) and phone_key(w.client_phone) is not null
  ),
  appts as (
    select a.id, phone_key(a.client_phone) as k, a.client_name as nm, a.client_phone as ph, a.client_email as em,
           a.appointment_date as d, a.status, a.payment_status, coalesce(a.total_amount, 0) as amt, a.created_at as ts
      from appointments a where a.user_id = (select id from o) and phone_key(a.client_phone) is not null
  ),
  appt_visits as (   -- completed or paid appointments not already settled by a checkout
    select a.* from appts a
     where (a.status = 'completed' or a.payment_status = 'paid')
       and not exists (select 1 from sales s where s.appointment_id = a.id)
       and not exists (select 1 from sales s where s.appointment_id is null and s.k = a.k and s.d = a.d)
  ),
  visits as (
    select k, d, amt, 'sale'::text as src, id from sales
    union all
    select k, d, case when payment_status = 'paid' then amt else 0 end, 'appt', id from appt_visits
  ),
  vstats as (
    select k, min(d) as first_visit, max(d) as last_visit, count(*)::int as visits, sum(amt) as spend,
           case when count(distinct d) > 1 then ((max(d) - min(d)) / (count(distinct d) - 1))::int end as avg_gap
      from visits group by k
  ),
  svc as (   -- services per visit (checkout lines, or the appointment's services)
    select v.k, ws.service_id from visits v join walk_in_services ws on v.src = 'sale' and ws.walk_in_id = v.id
    union all
    select v.k, x.service_id from visits v join appointment_services x on v.src = 'appt' and x.appointment_id = v.id
  ),
  svc_rank as (
    select k, service_id, count(*) as n, row_number() over (partition by k order by count(*) desc) as rn
      from svc group by k, service_id
  ),
  people as (   -- every known phone, newest name wins (client record first)
    select k, nm, ph, em, ts, 1 as pri from (
      select phone_key(c.phone) as k, c.name as nm, c.phone as ph, c.email as em, c.created_at as ts
        from clients c where c.user_id = (select id from o) and phone_key(c.phone) is not null) c
    union all select k, nm, ph, em, ts, 2 from appts
    union all select k, nm, ph, null, ts, 2 from sales
  ),
  ident as (
    select distinct on (k) k, nm, ph from people where coalesce(nm, '') <> '' order by k, pri, ts desc
  ),
  firstseen as (select k, min(ts)::date as created, max(em) filter (where em is not null and em <> '') as em from people group by k),
  cl as (
    select distinct on (phone_key(c.phone)) phone_key(c.phone) as k, c.birthday, c.notes, c.loyalty_balance, c.email
      from clients c where c.user_id = (select id from o) and phone_key(c.phone) is not null
     order by phone_key(c.phone), c.created_at desc
  ),
  ap as (
    select k,
           min(d) filter (where d >= (select today from ts) and status in ('pending', 'confirmed')) as next_appt,
           count(*) filter (where d >= (select today from ts) and status in ('pending', 'confirmed'))::int as upcoming,
           count(*) filter (where status = 'no_show')::int as no_shows,
           count(*) filter (where status = 'cancelled')::int as cancels
      from appts group by k
  ),
  mem as (
    select distinct on (phone_key(m.client_phone)) phone_key(m.client_phone) as k, p.name
      from client_memberships m join membership_plans p on p.id = m.plan_id
     where m.owner_id = (select id from o) and m.status = 'active'
     order by phone_key(m.client_phone), m.created_at desc
  ),
  pkg as (
    select distinct on (phone_key(cp.client_phone)) phone_key(cp.client_phone) as k, pk.name
      from client_packages cp join packages pk on pk.id = cp.package_id
     where cp.owner_id = (select id from o) and cp.status = 'active'
       and (cp.expiry_date is null or cp.expiry_date >= (select today from ts))
     order by phone_key(cp.client_phone), cp.created_at desc
  )
  select i.k, i.nm, i.ph, coalesce(cl.email, f.em), cl.birthday, cl.notes,
         v.first_visit, v.last_visit, coalesce(v.visits, 0), coalesce(v.spend, 0),
         case when coalesce(v.visits, 0) > 0 then round(v.spend / v.visits, 2) else 0 end,
         v.avg_gap, coalesce(ap.no_shows, 0), coalesce(ap.cancels, 0),
         ap.next_appt, coalesce(ap.upcoming, 0),
         (select s.name from svc_rank r join services s on s.id = r.service_id where r.k = i.k and r.rn = 1),
         coalesce((select array_agg(r.service_id) from svc_rank r where r.k = i.k and r.n >= 2), '{}'),
         mem.name, pkg.name, coalesce(cl.loyalty_balance, 0), f.created
    from ident i
    join firstseen f on f.k = i.k
    left join vstats v on v.k = i.k
    left join cl on cl.k = i.k
    left join ap on ap.k = i.k
    left join mem on mem.k = i.k
    left join pkg on pkg.k = i.k
$function$;

-- public.client_profile
CREATE OR REPLACE FUNCTION public.client_profile(p_key text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_key text := public.phone_key(p_key);
  v_tz text;
  v_today date;
  v_summary json;
  v_out json;
begin
  if v_owner is null or v_key is null then return null; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  v_today := (now() at time zone v_tz)::date;

  select row_to_json(d) into v_summary from public.client_directory() d where d.key = v_key;
  if v_summary is null then return null; end if;

  select json_build_object(
    'summary', v_summary,
    'history', coalesce((
      select json_agg(h order by h.d desc, h.ts desc) from (
        select 'sale' as kind, w.id, w.business_date as d, w.created_at as ts,
               w.total as amount, w.payment_method as method, w.payment_status as status,
               (select name from staff where id = w.staff_id) as staff,
               (select name from branches where id = w.branch_id) as branch,
               coalesce((select json_agg(s.name order by s.name) from walk_in_services ws join services s on s.id = ws.service_id where ws.walk_in_id = w.id), '[]'::json) as services,
               w.notes
          from walk_ins w where w.user_id = v_owner and phone_key(w.client_phone) = v_key
        union all
        select 'appointment', a.id, a.appointment_date, a.created_at, a.total_amount, null, a.status,
               (select name from staff where id = a.staff_id),
               (select name from branches where id = a.branch_id),
               coalesce((select json_agg(s.name order by s.name) from appointment_services x join services s on s.id = x.service_id where x.appointment_id = a.id),
                        (select json_build_array(s.name) from services s where s.id = a.service_id), '[]'::json),
               a.notes
          from appointments a
         where a.user_id = v_owner and phone_key(a.client_phone) = v_key
           and (a.appointment_date < v_today or a.status in ('completed', 'cancelled', 'no_show'))
           and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
         limit 500
      ) h), '[]'::json),
    'upcoming', coalesce((
      select json_agg(u order by u.appointment_date, u.appointment_time) from (
        select a.id, a.appointment_date, a.appointment_time, a.status,
               (select name from staff where id = a.staff_id) as staff,
               coalesce((select json_agg(s.name) from appointment_services x join services s on s.id = x.service_id where x.appointment_id = a.id), '[]'::json) as services
          from appointments a
         where a.user_id = v_owner and phone_key(a.client_phone) = v_key
           and a.appointment_date >= v_today and a.status in ('pending', 'confirmed')
      ) u), '[]'::json),
    'services', coalesce((
      select json_agg(t order by t.n desc) from (
        select s.id, s.name, count(*)::int as n, max(v.d) as last from (
          select ws.service_id, w.business_date as d
            from walk_ins w join walk_in_services ws on ws.walk_in_id = w.id
           where w.user_id = v_owner and phone_key(w.client_phone) = v_key
          union all
          select x.service_id, a.appointment_date
            from appointments a join appointment_services x on x.appointment_id = a.id
           where a.user_id = v_owner and phone_key(a.client_phone) = v_key and a.status = 'completed'
             and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
        ) v join services s on s.id = v.service_id
        group by s.id, s.name order by count(*) desc limit 8
      ) t), '[]'::json),
    'staff', coalesce((
      select json_agg(t order by t.n desc) from (
        select st.name, count(*)::int as n from walk_ins w join staff st on st.id = w.staff_id
         where w.user_id = v_owner and phone_key(w.client_phone) = v_key
         group by st.name order by count(*) desc limit 3
      ) t), '[]'::json),
    'memberships', coalesce((
      select json_agg(m order by m.created_at desc) from (
        select cm.id, p.name, p.type, cm.status, cm.start_date, cm.next_billing_date, cm.balance, cm.services_remaining, cm.created_at
          from client_memberships cm join membership_plans p on p.id = cm.plan_id
         where cm.owner_id = v_owner and phone_key(cm.client_phone) = v_key
      ) m), '[]'::json),
    'packages', coalesce((
      select json_agg(pp order by pp.created_at desc) from (
        select cp.id, pk.name, case when cp.status = 'active' and cp.expiry_date < v_today then 'expired' else cp.status end as status,
               cp.purchase_date, cp.expiry_date, cp.services_remaining, cp.created_at
          from client_packages cp join packages pk on pk.id = cp.package_id
         where cp.owner_id = v_owner and phone_key(cp.client_phone) = v_key
      ) pp), '[]'::json),
    'reviews', coalesce((
      select json_agg(r order by r.created_at desc) from (
        select r.rating, r.comment, r.created_at, (select name from staff where id = r.staff_id) as staff
          from reviews r where r.user_id = v_owner and r.client_name = (v_summary->>'name')
         order by r.created_at desc limit 5
      ) r), '[]'::json)
  ) into v_out;
  return v_out;
end;
$function$;

-- report_engine.dash_extra
CREATE OR REPLACE FUNCTION report_engine.dash_extra(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with r as (select count(*) n, coalesce(sum(coalesce(w.total, 0) + coalesce(w.tip_amount, 0)), 0) amt from walk_ins w
              where w.user_id = c.owner and w.payment_status = 'refunded' and w.refund_business_date between c.d0 and c.d1
                and (c.br is null or w.branch_id = any (c.br))),
       a as (select count(*) n, count(*) filter (where status = 'completed') done, count(*) filter (where status = 'cancelled') cancelled,
                    count(*) filter (where status = 'no_show') no_show
               from appointments where user_id = c.owner and business_date between c.d0 and c.d1
                and (c.br is null or branch_id = any (c.br))),
       pl as (select * from report_engine.payment_lines(c))
  select jsonb_build_object(
    'refunds_processed', (select n from r), 'refunds_processed_amount', round((select amt from r), 2),
    'appointments', (select n from a), 'appointments_completed', (select done from a),
    'appointments_cancelled', (select cancelled from a), 'appointments_no_show', (select no_show from a),
    'cash_collected', round((select coalesce(sum(amount), 0) from pl where method_type = 'cash'), 2),
    'card_collected', round((select coalesce(sum(amount), 0) from pl where method_type = 'card'), 2),
    'money_collected', round((select coalesce(sum(amount), 0) from pl where coalesce(method_type, '') not in ('gift_card', 'wallet')), 2))
$function$;

-- public.insights_facts
CREATE OR REPLACE FUNCTION public.insights_facts(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out json;
begin
  if v_owner is null then return null; end if;
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl') then raise exception 'NOT_ALLOWED'; end if;
  if p_branch is not null and not public.can_access_branch(p_branch) then raise exception 'NOT_ALLOWED'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  with appts as (
    select a.* from appointments a
     where a.user_id = v_owner and a.business_date between p_from and p_to
       and (p_branch is null or a.branch_id = p_branch)
  ),
  appts8 as (   -- last 8 weeks, for weekday patterns
    select a.business_date as appointment_date from appointments a
     where a.user_id = v_owner and a.business_date between p_to - 55 and p_to
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_branch is null or a.branch_id = p_branch)
  ),
  sales as (
    select w.*, w.business_date as d from walk_ins w
     where w.user_id = v_owner and w.payment_status = 'paid'
       and (p_branch is null or w.branch_id = p_branch)
  ),
  visits as (   -- one row per client per visit day, all time (for new vs returning / lapsed)
    select public.phone_key(client_phone) as k, d from sales where public.phone_key(client_phone) <> ''
    union
    select public.phone_key(a.client_phone), a.business_date from appointments a
     where a.user_id = v_owner and a.status = 'completed' and public.phone_key(a.client_phone) <> ''
       and (p_branch is null or a.branch_id = p_branch)
  ),
  firsts as (select k, min(d) as first_d, max(d) filter (where d <= p_to) as last_d from visits group by k),
  staff_rev as (
    select s.staff_id, count(*) as n,
           sum(case when coalesce(s.subtotal, 0) > 0
                    then (coalesce(s.total, 0) - coalesce(s.tax_amount, 0)) * greatest(coalesce(s.subtotal, 0) - coalesce(s.product_total, 0), 0) / s.subtotal
                    else coalesce(s.total, 0) - coalesce(s.tax_amount, 0) end) as revenue
      from sales s where s.d between p_from and p_to and s.staff_id is not null group by s.staff_id
  )
  select json_build_object(
    'appointments', (select json_build_object(
        'total', count(*),
        'completed', count(*) filter (where status = 'completed'),
        'cancelled', count(*) filter (where status = 'cancelled'),
        'no_show', count(*) filter (where status = 'no_show'),
        'online', count(*) filter (where source = 'online')) from appts),
    'weekday_8w', coalesce((select json_agg(json_build_object('dow', dow, 'n', n) order by dow) from (
        select extract(dow from appointment_date)::int as dow, count(*) as n from appts8 group by 1) x), '[]'::json),
    'open_weekdays', coalesce((select json_agg(distinct h.weekday) from business_hours h where h.owner_id = v_owner and h.is_open), '[]'::json),
    'clients', json_build_object(
        'unique', (select count(distinct k) from visits where d between p_from and p_to),
        'new', (select count(*) from firsts where first_d between p_from and p_to),
        'lapsed', (select count(*) from firsts where last_d between p_to - 180 and p_to - 61)),
    'staff', coalesce((select json_agg(x order by x.revenue desc) from (
        select st.id, st.name, coalesce(r.revenue, 0)::numeric(12,2) as revenue, coalesce(r.n, 0) as sales,
               (select count(*) from appts a where a.staff_id = st.id and a.status = 'completed') as completed,
               (select count(*) from appts a where a.staff_id = st.id and a.status in ('cancelled', 'no_show')) as lost
          from staff st left join staff_rev r on r.staff_id = st.id
         where st.user_id = v_owner and coalesce(st.is_active, true) and st.provides_services) x), '[]'::json),
    'service_costs', coalesce((select json_agg(x) from (
        select s.id, s.name, coalesce(s.price, 0) as price,
               round(sum(sp.quantity * coalesce(i.cost_price, 0)), 2) as product_cost
          from services s join service_products sp on sp.service_id = s.id join inventory_items i on i.id = sp.item_id
         where s.user_id = v_owner group by s.id, s.name, s.price) x), '[]'::json),
    'inventory', json_build_object(
        'items', (select count(*) from inventory_items where user_id = v_owner),
        'value', (select coalesce(round(sum(greatest(coalesce(quantity, 0), 0) * coalesce(cost_price, 0)), 2), 0) from inventory_items where user_id = v_owner),
        'low', coalesce((select json_agg(json_build_object('name', name, 'quantity', quantity, 'reorder_level', reorder_level, 'unit', unit))
                  from inventory_items where user_id = v_owner and reorder_level is not null and coalesce(quantity, 0) <= reorder_level), '[]'::json),
        'frequent', coalesce((select json_agg(x order by x.receipts desc) from (
            select i.name, count(*) as receipts, round(sum(a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)), 2) as spent
              from stock_adjustments a join inventory_items i on i.id = a.item_id
             where a.user_id = v_owner and a.kind = 'received'
               and a.business_date between p_to - 59 and p_to
             group by i.name having count(*) >= 3) x), '[]'::json),
        'idle', coalesce((select json_agg(x order by x.value desc) from (
            select i.name, round(i.quantity * coalesce(i.cost_price, 0), 2) as value
              from inventory_items i
             where i.user_id = v_owner and coalesce(i.quantity, 0) > 0 and coalesce(i.cost_price, 0) > 0
               and i.created_at < now() - interval '60 days'
               and not exists (select 1 from stock_adjustments a where a.item_id = i.id
                                 and a.kind in ('service', 'sold', 'used') and a.created_at > now() - interval '60 days')) x), '[]'::json)),
    'memberships_expiring', (select count(*) from client_packages cp where cp.owner_id = v_owner and cp.status = 'active'
                               and cp.expiry_date between p_to and p_to + 30)
  ) into v_out;
  return v_out;
end;
$function$;

-- public.insights_facts_multi
CREATE OR REPLACE FUNCTION public.insights_facts_multi(p_from date, p_to date, p_branches uuid[] DEFAULT NULL::uuid[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out json;
  v_br uuid[];
begin
  if v_owner is null then return null; end if;
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl') then raise exception 'NOT_ALLOWED'; end if;
  v_br := report_engine.resolve_branches(v_owner, p_branches);   -- a branch-limited user only ever sees their own branches
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  with appts as (
    select a.* from appointments a
     where a.user_id = v_owner and a.business_date between p_from and p_to
       and (v_br is null or a.branch_id = any (v_br))
  ),
  appts8 as (   -- last 8 weeks, for weekday patterns
    select a.business_date as appointment_date from appointments a
     where a.user_id = v_owner and a.business_date between p_to - 55 and p_to
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (v_br is null or a.branch_id = any (v_br))
  ),
  sales as (
    select w.*, w.business_date as d from walk_ins w
     where w.user_id = v_owner and w.payment_status = 'paid'
       and (v_br is null or w.branch_id = any (v_br))
  ),
  visits as (   -- one row per client per visit day, all time (for new vs returning / lapsed)
    select public.phone_key(client_phone) as k, d from sales where public.phone_key(client_phone) <> ''
    union
    select public.phone_key(a.client_phone), a.business_date from appointments a
     where a.user_id = v_owner and a.status = 'completed' and public.phone_key(a.client_phone) <> ''
       and (v_br is null or a.branch_id = any (v_br))
  ),
  firsts as (select k, min(d) as first_d, max(d) filter (where d <= p_to) as last_d from visits group by k),
  staff_rev as (
    select s.staff_id, count(*) as n,
           sum(case when coalesce(s.subtotal, 0) > 0
                    then (coalesce(s.total, 0) - coalesce(s.tax_amount, 0)) * greatest(coalesce(s.subtotal, 0) - coalesce(s.product_total, 0), 0) / s.subtotal
                    else coalesce(s.total, 0) - coalesce(s.tax_amount, 0) end) as revenue
      from sales s where s.d between p_from and p_to and s.staff_id is not null group by s.staff_id
  )
  select json_build_object(
    'appointments', (select json_build_object(
        'total', count(*),
        'completed', count(*) filter (where status = 'completed'),
        'cancelled', count(*) filter (where status = 'cancelled'),
        'no_show', count(*) filter (where status = 'no_show'),
        'online', count(*) filter (where source = 'online')) from appts),
    'weekday_8w', coalesce((select json_agg(json_build_object('dow', dow, 'n', n) order by dow) from (
        select extract(dow from appointment_date)::int as dow, count(*) as n from appts8 group by 1) x), '[]'::json),
    'open_weekdays', coalesce((select json_agg(distinct h.weekday) from business_hours h where h.owner_id = v_owner and h.is_open), '[]'::json),
    'clients', json_build_object(
        'unique', (select count(distinct k) from visits where d between p_from and p_to),
        'new', (select count(*) from firsts where first_d between p_from and p_to),
        'lapsed', (select count(*) from firsts where last_d between p_to - 180 and p_to - 61)),
    'staff', coalesce((select json_agg(x order by x.revenue desc) from (
        select st.id, st.name, coalesce(r.revenue, 0)::numeric(12,2) as revenue, coalesce(r.n, 0) as sales,
               (select count(*) from appts a where a.staff_id = st.id and a.status = 'completed') as completed,
               (select count(*) from appts a where a.staff_id = st.id and a.status in ('cancelled', 'no_show')) as lost
          from staff st left join staff_rev r on r.staff_id = st.id
         where st.user_id = v_owner and coalesce(st.is_active, true) and st.provides_services) x), '[]'::json),
    'service_costs', coalesce((select json_agg(x) from (
        select s.id, s.name, coalesce(s.price, 0) as price,
               round(sum(sp.quantity * coalesce(i.cost_price, 0)), 2) as product_cost
          from services s join service_products sp on sp.service_id = s.id join inventory_items i on i.id = sp.item_id
         where s.user_id = v_owner group by s.id, s.name, s.price) x), '[]'::json),
    'inventory', json_build_object(
        'items', (select count(*) from inventory_items where user_id = v_owner),
        'value', (select coalesce(round(sum(greatest(coalesce(quantity, 0), 0) * coalesce(cost_price, 0)), 2), 0) from inventory_items where user_id = v_owner),
        'low', coalesce((select json_agg(json_build_object('name', name, 'quantity', quantity, 'reorder_level', reorder_level, 'unit', unit))
                  from inventory_items where user_id = v_owner and reorder_level is not null and coalesce(quantity, 0) <= reorder_level), '[]'::json),
        'frequent', coalesce((select json_agg(x order by x.receipts desc) from (
            select i.name, count(*) as receipts, round(sum(a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)), 2) as spent
              from stock_adjustments a join inventory_items i on i.id = a.item_id
             where a.user_id = v_owner and a.kind = 'received'
               and a.business_date between p_to - 59 and p_to
             group by i.name having count(*) >= 3) x), '[]'::json),
        'idle', coalesce((select json_agg(x order by x.value desc) from (
            select i.name, round(i.quantity * coalesce(i.cost_price, 0), 2) as value
              from inventory_items i
             where i.user_id = v_owner and coalesce(i.quantity, 0) > 0 and coalesce(i.cost_price, 0) > 0
               and i.created_at < now() - interval '60 days'
               and not exists (select 1 from stock_adjustments a where a.item_id = i.id
                                 and a.kind in ('service', 'sold', 'used') and a.created_at > now() - interval '60 days')) x), '[]'::json)),
    'memberships_expiring', (select count(*) from client_packages cp where cp.owner_id = v_owner and cp.status = 'active'
                               and cp.expiry_date between p_to and p_to + 30)
  ) into v_out;
  return v_out;
end;
$function$;

-- public.inventory_insights
CREATE OR REPLACE FUNCTION public.inventory_insights(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_today date;
  v_days int;
  v_out jsonb;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if auth.uid() <> v_owner and not (public.member_can(v_owner, 'inventory') or public.member_can(v_owner, 'reports_pnl')) then
    raise exception 'NOT_ALLOWED';
  end if;
  if not public.branch_param_ok(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'BAD_RANGE'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  v_today := (now() at time zone v_tz)::date;
  v_days := p_to - p_from + 1;

  with items as (
    select i.id, i.name, i.category, i.unit, i.purchase_unit, coalesce(nullif(i.per_purchase, 0), 1) as per,
           coalesce(i.cost_price, 0) as cost, coalesce(i.reorder_level, 0) as reorder, i.sell_in_pos, i.selling_price
      from inventory_items i where i.user_id = v_owner
  ), stock as (   -- on hand now, at the chosen location (or every location this user can see)
    select it.*, coalesce((select sum(l.quantity) from stock_levels l
                            where l.item_id = it.id and (p_branch is null or l.branch_id = p_branch)), 0) as qty,
           exists (select 1 from stock_levels l where l.item_id = it.id and (p_branch is null or l.branch_id = p_branch)) as stocked
      from items it
  ), mv as (      -- every recorded movement, valued at its cost then
    select a.item_id, a.kind, a.adjustment as q, coalesce(a.unit_cost, i.cost, 0) as c, a.business_date as d
      from stock_adjustments a join items i on i.id = a.item_id
     where a.user_id = v_owner and (p_branch is null or a.branch_id = p_branch)
  ), per_item as (
    select s.id,
           sum(case when m.d between p_from and p_to and m.kind = 'received' then m.q * m.c else 0 end) as bought,
           sum(case when m.d between p_from and p_to and m.kind = 'service' then -m.q * m.c else 0 end) as svc_cost,
           sum(case when m.d between p_from and p_to and m.kind = 'used' then -m.q * m.c else 0 end) as used_cost,
           sum(case when m.d between p_from and p_to and m.kind = 'sold' then -m.q * m.c else 0 end) as sold_cost,
           sum(case when m.d between p_from and p_to and m.kind = 'damaged' then -m.q * m.c else 0 end) as written_off,
           sum(case when m.d between p_from and p_to and m.kind = 'count' and m.q < 0 then -m.q * m.c else 0 end) as count_short,
           sum(case when m.d between p_from and p_to and m.kind = 'count' and m.q > 0 then m.q * m.c else 0 end) as count_found,
           sum(case when m.d between p_from and p_to and m.kind in ('service', 'used', 'sold') then -m.q else 0 end) as out_qty,
           sum(case when m.d between p_from - v_days and p_from - 1 and m.kind in ('service', 'used', 'sold') then -m.q else 0 end) as prev_out_qty,
           sum(case when m.d between p_from and p_to and m.kind = 'service' then -m.q else 0 end) as svc_qty,
           sum(case when m.d between p_from and p_to and m.kind = 'used' then -m.q else 0 end) as used_qty,
           sum(case when m.d > v_today - 90 and m.kind in ('service', 'used', 'sold') then -m.q else 0 end) as out_90,
           max(case when m.kind in ('service', 'used', 'sold') and m.q < 0 then m.d end) as last_out,
           count(*) filter (where m.d between p_from and p_to and m.kind in ('service', 'used', 'sold') and m.q < 0) as uses,
           min(m.d) as first_seen
      from stock s left join mv m on m.item_id = s.id group by s.id
  ), x as (
    select s.*, p.bought, p.svc_cost, p.used_cost, p.sold_cost, p.written_off, p.count_short, p.count_found, p.out_qty, p.prev_out_qty,
           p.svc_qty, p.used_qty, p.out_90, p.last_out, p.uses, p.first_seen, s.qty * s.cost as value,
           p.out_90 / 90.0 as daily,                                                     -- estimate: average daily use, last 90 days
           case when p.out_90 > 0 then s.qty / (p.out_90 / 90.0) end as cover_days
      from stock s join per_item p on p.id = s.id
  ), exp as (
    select b.item_id, sum(b.quantity_left) as q, min(b.expiry_date) as first_date
      from stock_batches b
     where b.owner_id = v_owner and b.quantity_left > 0 and b.expiry_date is not null and b.expiry_date <= v_today + 30
       and (p_branch is null or b.branch_id = p_branch)
     group by b.item_id
  ), retail as (
    select coalesce(sum(wp.total), 0) as revenue, coalesce(sum(wp.quantity * coalesce(wp.unit_cost, 0)), 0) as cost
      from walk_in_products wp join walk_ins w on w.id = wp.walk_in_id
     where w.user_id = v_owner and coalesce(w.payment_status, 'paid') = 'paid'
       and w.business_date between p_from and p_to and (p_branch is null or w.branch_id = p_branch)
  ), svc_done as (   -- services performed in the period
    select ws.service_id, count(*) as n
      from walk_in_services ws join walk_ins w on w.id = ws.walk_in_id
     where w.user_id = v_owner and coalesce(w.payment_status, 'paid') <> 'refunded'
       and w.business_date between p_from and p_to and (p_branch is null or w.branch_id = p_branch)
     group by ws.service_id
  ), recipe as (    -- estimate: product cost of one service from its recipe at today's cost
    select sp.service_id, sum(sp.quantity * i.cost) as unit_cost, count(*) as products,
           jsonb_agg(jsonb_build_object('name', i.name, 'qty', sp.quantity, 'unit', i.unit, 'cost', round(sp.quantity * i.cost, 2)) order by sp.quantity * i.cost desc) as lines
      from service_products sp join items i on i.id = sp.item_id
     where sp.owner_id = v_owner group by sp.service_id
  ), weeks as (
    select date_trunc('week', d)::date as wk,
           round(sum(case when kind = 'service' then -q * c else 0 end), 2) as services,
           round(sum(case when kind = 'sold' then -q * c else 0 end), 2) as sold,
           round(sum(case when kind in ('used') then -q * c else 0 end), 2) as used,
           round(sum(case when kind = 'damaged' or (kind = 'count' and q < 0) then -q * c else 0 end), 2) as written_off,
           round(sum(case when kind = 'received' then q * c else 0 end), 2) as bought
      from mv where d between p_from and p_to group by 1
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'days', v_days, 'today', v_today),
    'overview', (select jsonb_build_object(
        'items', count(*), 'stocked', count(*) filter (where stocked or qty <> 0),
        'value', round(sum(greatest(qty, 0) * cost), 2),
        'low', count(*) filter (where qty > 0 and qty <= reorder),
        'out', count(*) filter (where (stocked or reorder > 0) and qty <= 0),
        'expiring', (select count(*) from exp), 'expiring_value', round(coalesce((select sum(e.q * s.cost) from exp e join stock s on s.id = e.item_id), 0), 2)) from stock),
    'cost', (select jsonb_build_object(
        'bought', round(sum(bought), 2),
        'used_in_services', round(sum(svc_cost), 2),
        'used_other', round(sum(used_cost), 2),
        'sold_cost', round(sum(sold_cost), 2),
        'written_off', round(sum(written_off), 2),
        'count_short', round(sum(count_short), 2),
        'count_found', round(sum(count_found), 2),
        'consumed', round(sum(svc_cost + used_cost + sold_cost), 2),
        'counted', bool_or(count_short > 0 or count_found > 0)) from x),
    'retail', (select jsonb_build_object('revenue', round(revenue, 2), 'cost', round(cost, 2),
        'margin_pct', case when revenue > 0 then round((revenue - cost) / revenue * 100, 1) end) from retail),
    'trend', coalesce((select jsonb_agg(to_jsonb(w) order by w.wk) from weeks w), '[]'::jsonb),
    'top_cost', coalesce((select jsonb_agg(t) from (
        select id, name, unit, purchase_unit, per, round(svc_cost + used_cost + sold_cost, 2) as cost, round(out_qty, 2) as qty, uses
          from x where svc_cost + used_cost + sold_cost > 0 order by svc_cost + used_cost + sold_cost desc limit 8) t), '[]'::jsonb),
    'most_used', coalesce((select jsonb_agg(t) from (
        select id, name, unit, purchase_unit, per, uses, round(out_qty, 2) as qty
          from x where uses > 0 order by uses desc, out_qty desc limit 8) t), '[]'::jsonb),
    'alerts', jsonb_build_object(
        'low', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, reorder, round(cover_days) as cover_days
                    from x where qty > 0 and qty <= reorder order by cover_days nulls last, qty limit 20) t), '[]'::jsonb),
        'out', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, last_out
                    from x where (stocked or reorder > 0) and qty <= 0 order by last_out desc nulls last limit 20) t), '[]'::jsonb),
        'expiring', coalesce((select jsonb_agg(t) from (select s.id, s.name, s.unit, s.purchase_unit, s.per, round(e.q, 2) as qty, e.first_date, round(e.q * s.cost, 2) as value
                    from exp e join stock s on s.id = e.item_id order by e.first_date limit 20) t), '[]'::jsonb),
        -- estimate: more than 6 months of stock at the recent rate of use
        'overstock', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(cover_days) as cover_days, round(value, 2) as value
                    from x where cover_days > 180 and qty > reorder and first_seen <= v_today - 30 order by value desc limit 10) t), '[]'::jsonb)),
    'performance', jsonb_build_object(
        -- estimate: days the stock lasts at the last 90 days' rate
        'fast', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(daily::numeric, 3) as daily, round(cover_days) as cover_days
                    from x where daily > 0 order by cover_days asc nulls last limit 8) t), '[]'::jsonb),
        'slow', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(cover_days) as cover_days, round(value, 2) as value
                    from x where daily > 0 and cover_days > 90 and first_seen <= v_today - 30 order by cover_days desc limit 8) t), '[]'::jsonb),
        -- recorded: in stock, nothing used or sold for 90 days
        'dead', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(value, 2) as value, last_out
                    from x where qty > 0 and coalesce(out_90, 0) <= 0 and coalesce(first_seen, v_today - 365) <= v_today - 90 order by value desc limit 10) t), '[]'::jsonb),
        'dead_value', (select round(coalesce(sum(value), 0), 2) from x where qty > 0 and coalesce(out_90, 0) <= 0 and coalesce(first_seen, v_today - 365) <= v_today - 90),
        -- estimate: used at least 50% more than the period before
        'rising', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(out_qty, 2) as qty, round(prev_out_qty, 2) as prev_qty,
                       round((out_qty - prev_out_qty) / prev_out_qty * 100) as change_pct
                    from x where prev_out_qty > 0 and out_qty >= prev_out_qty * 1.5 order by (out_qty - prev_out_qty) * cost desc limit 8) t), '[]'::jsonb),
        -- recorded: extra use entered by hand on top of what services use automatically
        'extra_use', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(used_qty, 2) as used_qty, round(svc_qty, 2) as service_qty,
                       round(used_cost, 2) as cost, case when svc_qty > 0 then round(used_qty / svc_qty * 100) end as pct_of_service
                    from x where used_qty > 0 and (svc_qty = 0 or used_qty > svc_qty * 0.2) order by used_cost desc limit 8) t), '[]'::jsonb),
        -- recorded: thrown away (damaged / expired) and stock-count shortfalls
        'write_offs', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(written_off, 2) as damaged, round(count_short, 2) as count_short,
                       round(written_off + count_short, 2) as total
                    from x where written_off + count_short > 0 order by written_off + count_short desc limit 8) t), '[]'::jsonb)),
    'services', coalesce((select jsonb_agg(t order by t.period_cost desc, t.unit_cost desc) from (
        select sv.id, sv.name, sv.price, round(r.unit_cost, 2) as unit_cost, r.products, r.lines,
               case when sv.price > 0 then round(r.unit_cost / sv.price * 100, 1) end as pct_of_price,
               coalesce(d.n, 0) as times, round(r.unit_cost * coalesce(d.n, 0), 2) as period_cost
          from recipe r join services sv on sv.id = r.service_id left join svc_done d on d.service_id = sv.id
         where sv.user_id = v_owner limit 50) t), '[]'::jsonb),
    'services_without_recipe', (select count(*) from services sv where sv.user_id = v_owner
                                  and not exists (select 1 from service_products sp where sp.service_id = sv.id))
  ) into v_out;
  return v_out;
end $function$;

-- report_engine.memb_revenue
CREATE OR REPLACE FUNCTION report_engine.memb_revenue(c report_engine.ctx)
 RETURNS TABLE(d date, amount numeric, type text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select t.business_date, t.amount, t.type
    from membership_transactions t
   where t.owner_id = c.owner and t.revenue and t.business_date between c.d0 and c.d1 and c.br is null
$function$;

-- report_engine.money
CREATE OR REPLACE FUNCTION report_engine.money(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with s as (select * from report_engine.sales(c)),
       p as (select * from s where paid),
       a as (select * from report_engine.appt_sales(c)),
       m as (select * from report_engine.memb_revenue(c)),
       gc as (select coalesce(sum(g.sale_tax), 0) as tax, coalesce(sum(g.initial_amount), 0) as sold, count(*) as n from gift_cards g
               where g.owner_id = c.owner and g.refunded_at is null and g.business_date between c.d0 and c.d1
                 and (c.br is null or g.branch_id = any (c.br))),
       pk as (select coalesce(sum(t.sale_tax), 0) as tax, coalesce(sum(t.amount), 0) as sold from membership_transactions t
               where t.owner_id = c.owner and t.transaction_id is not null and t.type = 'payment'
                 and t.business_date between c.d0 and c.d1 and (c.br is null or t.branch_id = any (c.br)))
  select jsonb_build_object(
    'net',         round((select coalesce(sum(net), 0) from p) + (select coalesce(sum(net), 0) from a) + (select coalesce(sum(amount), 0) from m), 2),
    'discounts',   round((select coalesce(sum(discount + loyalty), 0) from p) + (select coalesce(sum(discount), 0) from a), 2),
    'manual_discounts', round((select coalesce(sum(discount), 0) from p) + (select coalesce(sum(discount), 0) from a), 2),
    'loyalty',     round((select coalesce(sum(loyalty), 0) from p), 2),
    'services',    round((select coalesce(sum(svc_net), 0) from p) + (select coalesce(sum(net), 0) from a), 2),
    'products',    round((select coalesce(sum(prod_net), 0) from p), 2),
    'memberships', round((select coalesce(sum(amount), 0) from m), 2),
    'tax_sales',   round((select coalesce(sum(tax), 0) from p), 2),
    'tax_gift_cards', round((select tax from gc), 2),
    'tax_packages',   round((select tax from pk), 2),
    'tips',        round((select coalesce(sum(tip), 0) from p), 2),
    'transactions',(select count(*) from p) + (select count(*) from a),
    'checkouts',   (select count(*) from p),
    'refunds',     (select count(*) from s where refunded),
    'refunded_net',round((select coalesce(sum(net), 0) from s where refunded), 2),
    'refunded_total', round((select coalesce(sum(total + tip), 0) from s where refunded), 2),
    'gift_cards_sold', round((select sold from gc), 2),
    'packages_sold',   round((select sold from pk), 2),
    'clients',     (select count(distinct k) from (select client_key k from p where client_key <> '' union select client_key from a where client_key <> '') x)
  )
$function$;

-- public.orders_list
CREATE OR REPLACE FUNCTION public.orders_list(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid, p_staff uuid DEFAULT NULL::uuid, p_service uuid DEFAULT NULL::uuid, p_method text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_q text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_inv bigint;
  r jsonb;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'orders')) then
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
     where t.owner_id = v_owner and t.kind in ('sale', 'gift_card_sale', 'package_sale', 'wallet_topup')
       and public.can_access_branch(t.branch_id)
       and t.business_date between p_from and p_to
       and (p_branch is null or t.branch_id = p_branch)
       and (p_staff is null or w.staff_id = p_staff)
       and (p_service is null or exists (select 1 from walk_in_services s where s.walk_in_id = w.id and s.service_id = p_service))
       and (p_method is null or exists (select 1 from pos_payments pp where pp.transaction_id = t.id and pp.method = p_method))
       and (p_status is null
            or (p_status = 'refunded' and w.payment_status = 'refunded')
            or (p_status = 'paid' and t.kind = 'sale' and coalesce(w.payment_status, 'paid') = 'paid')
            or (p_status = 'gift_card_sale' and t.kind = 'gift_card_sale')
            or (p_status = 'package_sale' and t.kind = 'package_sale')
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
        'status', case when p.kind = 'gift_card_sale' then 'gift_card_sale' when p.kind = 'package_sale' then 'package_sale' when p.kind = 'wallet_topup' then 'wallet_topup' when p.payment_status = 'refunded' then 'refunded' else 'paid' end
      ) order by p.created_at desc, p.invoice_no desc) from page p), '[]'::jsonb)
  ) into r;
  return r;
end;
$function$;

-- report_engine.payment_lines
CREATE OR REPLACE FUNCTION report_engine.payment_lines(c report_engine.ctx)
 RETURNS TABLE(d date, method text, method_type text, kind text, amount numeric, transaction_id uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select t.business_date, pp.method, pp.method_type, t.kind, pp.amount, t.id
    from pos_transactions t join pos_payments pp on pp.transaction_id = t.id
   where t.owner_id = c.owner and t.business_date between c.d0 and c.d1 and (c.br is null or t.branch_id = any (c.br))
$function$;

-- report_engine.pnl_figures
CREATE OR REPLACE FUNCTION report_engine.pnl_figures(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare v_basis text; m jsonb; v_svc numeric; v_sold numeric; v_used numeric; v_wo numeric; v_rec numeric; v_stock_exp numeric;
        v_exp jsonb; v_exp_total numeric; v_payroll numeric; v_costs jsonb;
begin
  select coalesce(nullif(c.opts ->> 'basis', ''), pnl_stock_basis, 'usage') into v_basis from profiles where id = c.owner;
  if v_basis not in ('usage', 'purchase') then v_basis := 'usage'; end if;
  m := report_engine.money_full(c);
  select coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'service'), 0),
         coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'sold'), 0),
         coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'used'), 0),
         coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind in ('damaged', 'count')), 0),
         coalesce(sum(a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'received'), 0)
    into v_svc, v_sold, v_used, v_wo, v_rec
    from stock_adjustments a left join inventory_items i on i.id = a.item_id left join walk_ins w on w.id = a.walk_in_id
   where a.user_id = c.owner and a.business_date between c.d0 and c.d1
     and (c.br is null or coalesce(a.branch_id, w.branch_id) = any (c.br));
  select coalesce(sum(amount), 0) into v_stock_exp from expenses
   where user_id = c.owner and expense_date between c.d0 and c.d1 and coalesce(approval_status, 'approved') = 'approved'
     and category = 'inventory' and (c.br is null or branch_id = any (c.br));
  -- expenses and payroll: monthly costs spread over their month (see report_engine.costs)
  v_costs := report_engine.costs(c.owner, c.d0, c.d1, c.br, v_basis);
  v_exp := v_costs -> 'expenses'; v_exp_total := (v_costs ->> 'expenses_total')::numeric;
  if v_basis = 'purchase' then
    v_svc := 0; v_sold := 0; v_used := 0; v_wo := 0;
    if v_rec > v_stock_exp then
      v_exp := v_exp || jsonb_build_array(jsonb_build_object('category', 'stock_received', 'amount', round(v_rec - v_stock_exp, 2), 'n', 0));
      v_exp_total := v_exp_total + (v_rec - v_stock_exp);
    end if;
  end if;
  v_payroll := (v_costs ->> 'payroll')::numeric;
  return m || jsonb_build_object('basis', v_basis, 'cogs_services', round(v_svc, 2), 'cogs_products', round(v_sold, 2), 'cogs_salon_use', round(v_used, 2),
    'cogs', round(v_svc + v_sold + v_used, 2), 'gross_profit', round((m ->> 'net')::numeric - v_svc - v_sold - v_used, 2),
    'writeoffs', round(v_wo, 2), 'expenses', v_exp, 'expenses_total', round(v_exp_total, 2), 'payroll', round(v_payroll, 2),
    'net_profit', round((m ->> 'net')::numeric - v_svc - v_sold - v_used - v_wo - v_exp_total - v_payroll, 2),
    'payroll_missing_months', (v_costs ->> 'payroll_missing_months')::int, 'spread_categories', v_costs -> 'spread_categories',
    'stock_purchases', round(v_rec, 2), 'stock_purchase_expenses', round(v_stock_exp, 2),
    'pending_expenses', (select count(*) from expenses where user_id = c.owner and expense_date between c.d0 and c.d1 and approval_status = 'pending'
                          and (c.br is null or branch_id = any (c.br))));
end $function$;

-- public.pnl_report
CREATE OR REPLACE FUNCTION public.pnl_report(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid, p_basis text DEFAULT NULL::text)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_basis text;
  v_sales json;
  v_cogs_service numeric; v_cogs_sold numeric; v_cogs_used numeric; v_writeoffs numeric;
  v_purchases numeric; v_stock_value numeric; v_stock_exp numeric;
  v_exp json; v_exp_total numeric; v_payroll numeric; v_revenue numeric; v_costs jsonb;
begin
  if v_owner is null then return null; end if;
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl') then raise exception 'NOT_ALLOWED'; end if;
  select coalesce(salon_timezone, 'UTC'), coalesce(p_basis, pnl_stock_basis, 'usage') into v_tz, v_basis from profiles where id = v_owner;
  if v_basis not in ('usage', 'purchase') then v_basis := 'usage'; end if;
  v_sales := public.sales_report(p_from, p_to, p_branch);
  v_revenue := coalesce((v_sales->>'total')::numeric, 0);

  -- stock movements valued at the cost recorded on the movement (older movements: the item's cost)
  select
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'service'), 0),
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'sold'), 0),
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'used'), 0),
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind in ('damaged', 'count')), 0),
    coalesce(sum(a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'received'), 0)
    into v_cogs_service, v_cogs_sold, v_cogs_used, v_writeoffs, v_purchases
    from stock_adjustments a
    left join inventory_items i on i.id = a.item_id
    left join walk_ins w on w.id = a.walk_in_id
   where a.user_id = v_owner
     and a.business_date between p_from and p_to
     and (p_branch is null or w.branch_id = p_branch);

  select coalesce(sum(greatest(coalesce(quantity, 0), 0) * coalesce(cost_price, 0)), 0) into v_stock_value
    from inventory_items where user_id = v_owner;

  -- stock purchases paid for (Expenses → Stock purchases)
  select coalesce(sum(amount), 0) into v_stock_exp from expenses
   where user_id = v_owner and expense_date between p_from and p_to
     and coalesce(approval_status, 'approved') = 'approved' and category = 'inventory'
     and (p_branch is null or branch_id = p_branch);

  -- operating expenses (stock purchases only on the "when bought" basis) and payroll; monthly costs are spread over their month
  v_costs := public.period_costs(p_from, p_to, p_branch, v_basis);
  v_exp := (v_costs -> 'expenses')::json; v_exp_total := (v_costs ->> 'expenses_total')::numeric;

  if v_basis = 'purchase' then
    v_cogs_service := 0; v_cogs_sold := 0; v_cogs_used := 0; v_writeoffs := 0;
    -- stock received in Inventory without a matching expense still counts as bought
    if v_purchases > v_stock_exp then
      v_exp := (select json_agg(e) from (
                  select * from json_to_recordset(v_exp) as x(category text, amount numeric, n int)
                  union all select 'stock_received', round(v_purchases - v_stock_exp, 2), 0) e);
      v_exp_total := v_exp_total + (v_purchases - v_stock_exp);
    end if;
  end if;

  v_payroll := (v_costs ->> 'payroll')::numeric;

  return json_build_object(
    'from', p_from, 'to', p_to, 'branch', p_branch, 'basis', v_basis,
    'sales', v_sales,
    'revenue', v_revenue,
    'cogs', json_build_object('services', round(v_cogs_service, 2), 'products_sold', round(v_cogs_sold, 2), 'salon_use', round(v_cogs_used, 2),
                              'total', round(v_cogs_service + v_cogs_sold + v_cogs_used, 2)),
    'gross_profit', round(v_revenue - v_cogs_service - v_cogs_sold - v_cogs_used, 2),
    'writeoffs', round(v_writeoffs, 2),
    'expenses', v_exp,
    'expenses_total', round(v_exp_total, 2),
    'payroll', round(v_payroll, 2),
    'net_profit', round(v_revenue - v_cogs_service - v_cogs_sold - v_cogs_used - v_writeoffs - v_exp_total - v_payroll, 2),
    'stock_purchases', round(v_purchases, 2),
    'stock_purchase_expenses', round(v_stock_exp, 2),
    'stock_value', round(v_stock_value, 2),
    'payroll_missing_months', (v_costs ->> 'payroll_missing_months')::int,
    'pending_expenses', (select count(*) from expenses where user_id = v_owner and expense_date between p_from and p_to
                           and approval_status = 'pending' and (p_branch is null or branch_id = p_branch))
  );
end;
$function$;

-- report_engine.r_appointments_summary
CREATE OR REPLACE FUNCTION report_engine.r_appointments_summary(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with a as (select * from report_engine.appts(c)),
  g as (select k.b, count(a.id) booked, count(a.id) filter (where a.status = 'completed') completed, count(a.id) filter (where a.status = 'cancelled') cancelled,
               count(a.id) filter (where a.status = 'no_show') no_show, count(a.id) filter (where a.status in ('pending', 'confirmed')) open_,
               count(a.id) filter (where a.source = 'online') online
          from report_engine.buckets(c) k left join a on report_engine.bucket(a.business_date, c.grp) = k.b group by k.b),
  t as (select count(*) booked, count(*) filter (where status = 'completed') completed, count(*) filter (where status = 'cancelled') cancelled,
               count(*) filter (where status = 'no_show') no_show, count(*) filter (where source = 'online') online,
               avg(greatest(appointment_date - (created_at at time zone c.tz)::date, 0)) filter (where status <> 'cancelled') lead from a)
  select report_engine.out('Appointments overview',
    (select jsonb_build_array(report_engine.kpi('Appointments', booked, 'int'), report_engine.kpi('Completed', completed, 'int'),
        report_engine.kpi('Cancellation rate', report_engine.pct(cancelled, booked), 'pct'), report_engine.kpi('No-show rate', report_engine.pct(no_show, booked - cancelled), 'pct', 'No-shows ÷ appointments that weren’t cancelled.'),
        report_engine.kpi('Booked online', report_engine.pct(online, booked), 'pct'), report_engine.kpi('Avg days booked ahead', lead, 'num')) from t),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('booked', 'Appointments', 'int'), report_engine.col('completed', 'Completed', 'int'),
      report_engine.col('upcoming', 'Upcoming / open', 'int'), report_engine.col('cancelled', 'Cancelled', 'int'), report_engine.col('no_show', 'No-shows', 'int'),
      report_engine.col('cancel_rate', 'Cancellation %', 'pct'), report_engine.col('online', 'Online', 'int')),
    (select jsonb_agg(jsonb_build_object('period', b, 'booked', booked, 'completed', completed, 'upcoming', open_, 'cancelled', cancelled, 'no_show', no_show,
            'cancel_rate', report_engine.pct(cancelled, booked), 'online', online) order by b) from g),
    jsonb_build_object('type', 'bar', 'x', 'period', 'stacked', true, 'series', jsonb_build_array(
      jsonb_build_object('key', 'completed', 'label', 'Completed'), jsonb_build_object('key', 'upcoming', 'label', 'Upcoming / open'),
      jsonb_build_object('key', 'cancelled', 'label', 'Cancelled'), jsonb_build_object('key', 'no_show', 'label', 'No-shows'))),
    jsonb_build_array('By appointment date. Upcoming / open = still pending or confirmed.'))
$function$;

-- report_engine.r_client_retention
CREATE OR REPLACE FUNCTION report_engine.r_client_retention(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with all_v as (select * from report_engine.visits(c)),
  later as (select public.phone_key(w.client_phone) k, w.business_date d from walk_ins w
             where w.user_id = c.owner and w.payment_status = 'paid' and w.business_date > c.d1 and public.phone_key(w.client_phone) <> ''
               and (c.br is null or w.branch_id = any (c.br))),
  v as (select k, d from all_v union all select k, d from later),
  first as (select k, min(d) f from v group by k having min(d) between c.d0 and c.d1),
  co as (select date_trunc('month', f.f)::date m, f.f first_d, f.k, (select count(*) from v where v.k = f.k) visits,
                (select min(v.d) from v where v.k = f.k and v.d > f.f) second_visit from first f),
  g as (select m, count(*) n, count(second_visit) back, count(second_visit) filter (where second_visit - first_d <= 90) back90, avg(visits) avgv,
               avg(second_visit - first_d) filter (where second_visit is not null) gap from co group by m)
  select report_engine.out('Client retention',
    (select jsonb_build_array(report_engine.kpi('New clients', coalesce(sum(n), 0), 'int'), report_engine.kpi('Came back', report_engine.pct(sum(back), sum(n)), 'pct', 'Share of new clients who have visited again since (up to today).'),
        report_engine.kpi('Came back within 90 days', report_engine.pct(sum(back90), sum(n)), 'pct')) from g),
    jsonb_build_array(report_engine.col('month', 'First visit in', 'month'), report_engine.col('n', 'New clients', 'int'), report_engine.col('back', 'Came back', 'int'),
      report_engine.col('rate', 'Return rate', 'pct'), report_engine.col('rate90', 'Back within 90 days', 'pct'), report_engine.col('gap', 'Avg days to 2nd visit', 'num'),
      report_engine.col('avgv', 'Avg visits so far', 'num')),
    (select jsonb_agg(jsonb_build_object('month', m, 'n', n, 'back', back, 'rate', report_engine.pct(back, n), 'rate90', report_engine.pct(back90, n),
            'gap', round(gap::numeric, 0), 'avgv', round(avgv::numeric, 1)) order by m) from g),
    jsonb_build_object('type', 'bar', 'x', 'month', 'series', jsonb_build_array(jsonb_build_object('key', 'rate', 'label', 'Return rate %'))),
    jsonb_build_array('Groups new clients by the month of their first paid visit and tracks whether they came back. Recent months have had less time to return.'))
$function$;

-- report_engine.r_gift_cards
CREATE OR REPLACE FUNCTION report_engine.r_gift_cards(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with g as (select * from gift_cards x where x.owner_id = c.owner and x.refunded_at is null and (c.br is null or x.branch_id = any (c.br))),
  tx as (select t.* from gift_card_transactions t join g on g.id = t.card_id where t.business_date between c.d0 and c.d1),
  live as (select * from g where coalesce(status, 'active') = 'active' and balance > 0 and (expires_on is null or expires_on >= current_date))
  select report_engine.out('Gift cards',
    jsonb_build_array(report_engine.kpi('Sold in period', (select coalesce(sum(initial_amount), 0) from g where business_date between c.d0 and c.d1)),
      report_engine.kpi('Redeemed in period', (select coalesce(sum(abs(amount)), 0) from tx where kind = 'redeem')),
      report_engine.kpi('Outstanding balance today', (select coalesce(sum(balance), 0) from live), 'money', 'Unspent balance on active cards: money held for clients (a liability).'),
      report_engine.kpi('Expired unspent', (select coalesce(sum(balance), 0) from g where balance > 0 and expires_on < current_date))),
    jsonb_build_array(report_engine.col('code', 'Card'), report_engine.col('sold', 'Sold on', 'date'), report_engine.col('purchaser', 'Bought by'),
      report_engine.col('recipient', 'For'), report_engine.col('initial', 'Value', 'money'), report_engine.col('balance', 'Balance', 'money'),
      report_engine.col('expires', 'Expires', 'date'), report_engine.col('status', 'Status')),
    (select jsonb_agg(jsonb_build_object('code', code, 'sold', business_date, 'purchaser', coalesce(purchaser_name, ''),
            'recipient', coalesce(recipient_name, ''), 'initial', initial_amount, 'balance', balance, 'expires', expires_on,
            'status', case when expires_on < current_date and balance > 0 then 'Expired' when balance <= 0 then 'Used up' else initcap(coalesce(status, 'active')) end)
            order by created_at desc) from g where balance > 0 or (business_date between c.d0 and c.d1)),
    null, jsonb_build_array('Lists cards with a balance, plus every card sold in the period.'))
$function$;

-- report_engine.r_memberships_packages
CREATE OR REPLACE FUNCTION report_engine.r_memberships_packages(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with mem as (select pl.name, 'Membership' kind, count(*) filter (where m.status = 'active') active,
                      coalesce(sum(m.balance) filter (where m.status = 'active'), 0) bal,
                      coalesce(sum((select sum(greatest((v.value)::numeric, 0)) from jsonb_each_text(case when jsonb_typeof(m.services_remaining) = 'object' then m.services_remaining else '{}'::jsonb end) v)) filter (where m.status = 'active'), 0) sessions,
                      (select count(*) from membership_transactions t where t.membership_id = any (array_agg(m.id)) and t.type in ('payment', 'renewal') and t.business_date between c.d0 and c.d1) sold,
                      (select coalesce(sum(t.amount), 0) from membership_transactions t where t.membership_id = any (array_agg(m.id)) and t.type in ('payment', 'renewal') and t.business_date between c.d0 and c.d1) sold_amt,
                      (select count(*) from membership_transactions t where t.membership_id = any (array_agg(m.id)) and t.type = 'service_redemption' and t.business_date between c.d0 and c.d1) redeemed
                 from client_memberships m join membership_plans pl on pl.id = m.plan_id where m.owner_id = c.owner and c.br is null group by pl.id, pl.name),
  pk as (select p.name, 'Package' kind, count(*) filter (where cp.status = 'active') active, 0::numeric bal,
                coalesce(sum((select sum(greatest((v.value)::numeric, 0)) from jsonb_each_text(case when jsonb_typeof(cp.services_remaining) = 'object' then cp.services_remaining else '{}'::jsonb end) v)) filter (where cp.status = 'active'), 0) sessions,
                count(*) filter (where cp.purchase_date between c.d0 and c.d1) sold, coalesce(sum(cp.amount_paid) filter (where cp.purchase_date between c.d0 and c.d1), 0) sold_amt,
                null::bigint redeemed
           from client_packages cp join packages p on p.id = cp.package_id where cp.owner_id = c.owner and c.br is null group by p.id, p.name),
  r as (select * from mem union all select * from pk)
  select report_engine.out('Memberships & packages',
    jsonb_build_array(report_engine.kpi('Active memberships', (select coalesce(sum(active), 0) from mem), 'int'), report_engine.kpi('Active packages', (select coalesce(sum(active), 0) from pk), 'int'),
      report_engine.kpi('Sold in period', (select coalesce(sum(sold_amt), 0) from r)),
      report_engine.kpi('Prepaid balance held', (select coalesce(sum(bal), 0) from r), 'money', 'Unspent prepaid membership credit (a liability).'),
      report_engine.kpi('Sessions still owed', (select coalesce(sum(sessions), 0) from r), 'int', 'Services clients have paid for but not used yet.')),
    jsonb_build_array(report_engine.col('name', 'Plan / package'), report_engine.col('kind', 'Type'), report_engine.col('active', 'Active', 'int'),
      report_engine.col('sold', 'Sold in period', 'int'), report_engine.col('sold_amt', 'Sales value', 'money'), report_engine.col('redeemed', 'Sessions used in period', 'int'),
      report_engine.col('sessions', 'Sessions still owed', 'int'), report_engine.col('balance', 'Prepaid balance', 'money')),
    (select jsonb_agg(jsonb_build_object('name', name, 'kind', kind, 'active', active, 'sold', sold, 'sold_amt', round(sold_amt, 2), 'redeemed', redeemed,
            'sessions', sessions, 'balance', round(bal, 2)) order by kind desc, sold_amt desc) from r),
    null,
    case when c.br is null then '[]'::jsonb else jsonb_build_array('Memberships and packages aren’t tied to a branch, so this report needs All branches (and access to every branch).') end)
$function$;

-- report_engine.r_product_usage
CREATE OR REPLACE FUNCTION report_engine.r_product_usage(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with a as (select a.*, coalesce(a.unit_cost, i.cost_price, 0) cost, i.name, coalesce(i.unit, '') unit
               from stock_adjustments a left join inventory_items i on i.id = a.item_id left join walk_ins w on w.id = a.walk_in_id
              where a.user_id = c.owner and a.business_date between c.d0 and c.d1 and a.kind in ('service', 'used')
                and (c.br is null or coalesce(a.branch_id, w.branch_id) = any (c.br))),
  g as (select coalesce(name, 'Deleted product') name, max(unit) unit, sum(-adjustment) filter (where kind = 'service') svc_qty, sum(-adjustment * cost) filter (where kind = 'service') svc_cost,
               sum(-adjustment) filter (where kind = 'used') use_qty, sum(-adjustment * cost) filter (where kind = 'used') use_cost from a group by 1)
  select report_engine.out('Product usage',
    jsonb_build_array(report_engine.kpi('Used in services (cost)', (select coalesce(sum(svc_cost), 0) from g)), report_engine.kpi('Salon use (cost)', (select coalesce(sum(use_cost), 0) from g))),
    jsonb_build_array(report_engine.col('name', 'Product'), report_engine.col('unit', 'Unit'), report_engine.col('svc_qty', 'Used in services', 'num'),
      report_engine.col('svc_cost', 'Cost (services)', 'money'), report_engine.col('use_qty', 'Salon use', 'num'), report_engine.col('use_cost', 'Cost (salon use)', 'money'),
      report_engine.col('total', 'Total cost', 'money')),
    (select jsonb_agg(jsonb_build_object('name', name, 'unit', unit, 'svc_qty', round(coalesce(svc_qty, 0), 3), 'svc_cost', round(coalesce(svc_cost, 0), 2),
            'use_qty', round(coalesce(use_qty, 0), 3), 'use_cost', round(coalesce(use_cost, 0), 2), 'total', round(coalesce(svc_cost, 0) + coalesce(use_cost, 0), 2))
            order by coalesce(svc_cost, 0) + coalesce(use_cost, 0) desc) from g),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'limit', 12, 'series', jsonb_build_array(jsonb_build_object('key', 'total', 'label', 'Total cost'))),
    jsonb_build_array('Products consumed by services (from service recipes) and taken for salon use.'))
$function$;

-- report_engine.r_refunds
CREATE OR REPLACE FUNCTION report_engine.r_refunds(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with r as (
    select w.id, w.refunded_at, w.business_date sold_on, w.client_name, w.staff_id, w.branch_id,
           coalesce(w.total, 0) + coalesce(w.tip_amount, 0) refunded, coalesce(w.total, 0) - coalesce(w.tax_amount, 0) net, w.refund_reason,
           (select t.invoice_no from pos_transactions t where t.walk_in_id = w.id and t.kind = 'sale' order by t.created_at limit 1) inv
      from walk_ins w
     where w.user_id = c.owner and w.payment_status = 'refunded' and w.refund_business_date between c.d0 and c.d1
       and (c.br is null or w.branch_id = any (c.br))),
  m as (select report_engine.money_full(c) m)
  select report_engine.out('Refunds',
    jsonb_build_array(report_engine.kpi('Refunds', (select count(*) from r), 'int'), report_engine.kpi('Amount refunded', (select coalesce(sum(refunded), 0) from r), 'money', 'Including tax and tips returned.'),
      report_engine.kpi('Revenue reversed', (select coalesce(sum(net), 0) from r), 'money', 'Net revenue of the refunded sales.'),
      report_engine.kpi('Refund rate', report_engine.pct((select count(*) from r), ((select m from m)->>'checkouts')::numeric + (select count(*) from r)), 'pct', 'Refunds ÷ checkouts in the period.')),
    jsonb_build_array(report_engine.col('refunded_at', 'Refunded', 'datetime'), report_engine.col('sold_on', 'Sold on', 'date'), report_engine.col('invoice', 'Invoice', 'invoice'),
      report_engine.col('client', 'Client'), report_engine.col('staff', 'Staff'), report_engine.col('branch', 'Branch'),
      report_engine.col('refunded', 'Refunded', 'money'), report_engine.col('reason', 'Reason')),
    (select jsonb_agg(jsonb_build_object('refunded_at', r.refunded_at, 'sold_on', r.sold_on, 'invoice', r.inv, 'client', coalesce(r.client_name, 'Walk-in'),
            'staff', coalesce(st.name, ''), 'branch', report_engine.branch_name(r.branch_id), 'refunded', round(r.refunded, 2), 'reason', coalesce(r.refund_reason, ''))
            order by r.refunded_at desc) from r left join staff st on st.id = r.staff_id),
    null,
    jsonb_build_array('Listed by the date of the refund. Revenue reports remove a refunded sale from the period it was sold in.'))
$function$;

-- report_engine.r_sales_summary
CREATE OR REPLACE FUNCTION report_engine.r_sales_summary(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with s as (select * from report_engine.sales(c)),
  parts as (
    select report_engine.bucket(d, c.grp) b, count(*) filter (where paid) tx, coalesce(sum(net) filter (where paid), 0) net,
           coalesce(sum(discount + loyalty) filter (where paid), 0) disc, coalesce(sum(tax) filter (where paid), 0) tax,
           coalesce(sum(tip) filter (where paid), 0) tip, count(*) filter (where refunded) ref
      from s group by 1
    union all select report_engine.bucket(d, c.grp), count(*), sum(net), sum(discount), 0, 0, 0 from report_engine.appt_sales(c) group by 1
    union all select report_engine.bucket(d, c.grp), 0, sum(amount), 0, 0, 0, 0 from report_engine.memb_revenue(c) group by 1
    union all select report_engine.bucket(g.business_date, c.grp), 0, 0, 0, sum(coalesce(g.sale_tax, 0)), 0, 0
                from gift_cards g where g.owner_id = c.owner and g.refunded_at is null and g.business_date between c.d0 and c.d1
                 and (c.br is null or g.branch_id = any (c.br)) group by 1
    union all select report_engine.bucket(t.business_date, c.grp), 0, 0, 0, sum(coalesce(t.sale_tax, 0)), 0, 0
                from membership_transactions t where t.owner_id = c.owner and t.transaction_id is not null and t.type = 'payment'
                 and t.business_date between c.d0 and c.d1 and (c.br is null or t.branch_id = any (c.br)) group by 1
  ),
  agg as (select k.b, coalesce(sum(p.tx), 0) tx, coalesce(sum(p.net), 0) net, coalesce(sum(p.disc), 0) disc,
                 coalesce(sum(p.tax), 0) tax, coalesce(sum(p.tip), 0) tip, coalesce(sum(p.ref), 0) ref
            from report_engine.buckets(c) k left join parts p on p.b = k.b group by k.b)
  select report_engine.out('Sales summary',
    report_engine.money_kpis(report_engine.money_full(c)),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('transactions', 'Transactions', 'int'),
      report_engine.col('gross', 'Gross sales', 'money'), report_engine.col('discounts', 'Discounts', 'money'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('tax', 'Tax', 'money'), report_engine.col('tips', 'Tips', 'money'),
      report_engine.col('avg_ticket', 'Avg transaction', 'money'), report_engine.col('refunds', 'Refunded', 'int')),
    (select jsonb_agg(jsonb_build_object('period', b, 'transactions', tx, 'gross', round(net + disc, 2), 'discounts', round(disc, 2),
            'net', round(net, 2), 'tax', round(tax, 2), 'tips', round(tip, 2),
            'avg_ticket', case when tx > 0 then round(net / tx, 2) else 0 end, 'refunds', ref) order by b) from agg),
    jsonb_build_object('type', 'bar', 'x', 'period', 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net revenue'))),
    report_engine.branch_note(c))
$function$;

-- report_engine.r_tax_summary
CREATE OR REPLACE FUNCTION report_engine.r_tax_summary(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with p as (select * from report_engine.sales(c) where paid),
  parts as (
    select report_engine.bucket(d, c.grp) b, sum(net) filter (where tax > 0) taxable, sum(net) filter (where tax = 0) exempt,
           sum(coalesce(service_tax, case when service_tax is null and product_tax is null then 0 end)) svc,
           sum(coalesce(product_tax, 0)) prod, sum(case when service_tax is null and product_tax is null then tax else 0 end) unsplit,
           0::numeric gc, 0::numeric pk
      from p group by 1
    union all select report_engine.bucket(g.business_date, c.grp), 0, 0, 0, 0, 0, sum(coalesce(g.sale_tax, 0)), 0
      from gift_cards g where g.owner_id = c.owner and g.refunded_at is null and g.business_date between c.d0 and c.d1
       and (c.br is null or g.branch_id = any (c.br)) group by 1
    union all select report_engine.bucket(t.business_date, c.grp), 0, 0, 0, 0, 0, 0, sum(coalesce(t.sale_tax, 0))
      from membership_transactions t where t.owner_id = c.owner and t.transaction_id is not null and t.type = 'payment'
       and t.business_date between c.d0 and c.d1 and (c.br is null or t.branch_id = any (c.br)) group by 1),
  agg as (select k.b, coalesce(sum(taxable), 0) taxable, coalesce(sum(exempt), 0) exempt, coalesce(sum(svc), 0) svc, coalesce(sum(prod), 0) prod,
                 coalesce(sum(unsplit), 0) unsplit, coalesce(sum(gc), 0) gc, coalesce(sum(pk), 0) pk
            from report_engine.buckets(c) k left join parts on parts.b = k.b group by k.b),
  t as (select sum(taxable) taxable, sum(svc) svc, sum(prod) prod, sum(unsplit) unsplit, sum(gc) gc, sum(pk) pk,
               sum(svc + prod + unsplit + gc + pk) tot from agg)
  select report_engine.out('Tax collected',
    jsonb_build_array(report_engine.kpi('Total tax collected', (select tot from t), 'money', 'Held for the tax authority; not revenue.'),
      report_engine.kpi('On services', (select svc + unsplit from t)), report_engine.kpi('On products', (select prod from t)),
      report_engine.kpi('On gift cards & packages sold', (select gc + pk from t)),
      report_engine.kpi('Taxable sales (net)', (select taxable from t)),
      report_engine.kpi('Effective rate', report_engine.pct((select svc + prod + unsplit from t), (select taxable from t)), 'pct', 'Tax on sales ÷ taxable net sales.')),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('taxable', 'Taxable sales', 'money'),
      report_engine.col('exempt', 'Untaxed sales', 'money'), report_engine.col('services', 'Tax on services', 'money'),
      report_engine.col('products', 'Tax on products', 'money'), report_engine.col('other', 'Gift cards & packages', 'money'),
      report_engine.col('total', 'Total tax', 'money')),
    (select jsonb_agg(jsonb_build_object('period', b, 'taxable', round(taxable, 2), 'exempt', round(exempt, 2), 'services', round(svc + unsplit, 2),
            'products', round(prod, 2), 'other', round(gc + pk, 2), 'total', round(svc + prod + unsplit + gc + pk, 2)) order by b) from agg),
    jsonb_build_object('type', 'bar', 'x', 'period', 'stacked', true, 'series', jsonb_build_array(
      jsonb_build_object('key', 'services', 'label', 'Services'), jsonb_build_object('key', 'products', 'label', 'Products'),
      jsonb_build_object('key', 'other', 'label', 'Gift cards & packages'))),
    case when (select unsplit from t) > 0 then jsonb_build_array('Some older sales stored tax as one amount; it is shown under services.') else '[]'::jsonb end)
$function$;

-- report_engine.r_till_sessions
CREATE OR REPLACE FUNCTION report_engine.r_till_sessions(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with s as (select sh.*, public.shift_summary(sh.id) sm from shifts sh
              where sh.owner_id = c.owner and public.business_date_at(c.owner, sh.branch_id, sh.opened_at) between c.d0 and c.d1 and (c.br is null or sh.branch_id = any (c.br))),
  r as (select s.*, case when s.status = 'open' and not public.shift_supervisor(c.owner) then null else (s.sm ->> 'expected_cash')::numeric end expected from s)
  select report_engine.out('Till sessions (cash reconciliation)',
    jsonb_build_array(report_engine.kpi('Sessions', (select count(*) from r), 'int'),
      report_engine.kpi('Cash payments', (select coalesce(sum((sm ->> 'cash_payments')::numeric), 0) from r)),
      report_engine.kpi('Total difference', (select coalesce(sum(difference), 0) from r where status = 'closed'), 'money', 'Counted minus expected cash, over closed sessions. Negative = cash short.'),
      report_engine.kpi('Sessions with a difference', (select count(*) from r where status = 'closed' and coalesce(difference, 0) <> 0), 'int')),
    jsonb_build_array(report_engine.col('branch', 'Branch'), report_engine.col('opened', 'Opened', 'datetime'), report_engine.col('opened_by', 'Opened by'),
      report_engine.col('closed', 'Closed', 'datetime'), report_engine.col('float', 'Opening float', 'money'), report_engine.col('cash', 'Cash payments', 'money'),
      report_engine.col('cash_in', 'Cash in', 'money'), report_engine.col('cash_out', 'Cash out', 'money'), report_engine.col('tips_paid', 'Tips paid out', 'money'),
      report_engine.col('expected', 'Expected cash', 'money'), report_engine.col('counted', 'Counted', 'money'), report_engine.col('difference', 'Difference', 'money'),
      report_engine.col('status', 'Status')),
    (select jsonb_agg(jsonb_build_object('branch', report_engine.branch_name(branch_id), 'opened', opened_at, 'opened_by', opened_by_name, 'closed', closed_at,
            'float', opening_float, 'cash', (sm ->> 'cash_payments')::numeric, 'cash_in', (sm ->> 'cash_in')::numeric, 'cash_out', (sm ->> 'cash_out')::numeric,
            'tips_paid', (sm ->> 'tips_paid')::numeric, 'expected', expected, 'counted', counted_cash, 'difference', difference,
            'status', case when status = 'open' then 'Open' else 'Closed' end) order by opened_at desc) from r),
    null,
    jsonb_build_array('Expected cash = opening float + cash payments (minus cash refunds) + cash in − cash out − tips paid out. While a session is open, only managers see the expected figure.'))
$function$;

-- report_engine.r_transactions
CREATE OR REPLACE FUNCTION report_engine.r_transactions(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with s as (select * from report_engine.sales(c)),
  pay as (select t.walk_in_id, t.invoice_no, string_agg(distinct report_engine.method_label(c.owner, pp.method), ', ') methods
            from pos_transactions t left join pos_payments pp on pp.transaction_id = t.id and pp.amount > 0
           where t.owner_id = c.owner and t.kind = 'sale' and t.business_date between c.d0 and c.d1
           group by t.walk_in_id, t.invoice_no),
  r as (select s.*, pay.invoice_no, coalesce(pay.methods, report_engine.method_label(c.owner, s.payment_method)) methods
          from s left join pay on pay.walk_in_id = s.id order by s.at desc limit 10000)
  select report_engine.out('Transaction register',
    report_engine.money_kpis(report_engine.money_full(c)),
    jsonb_build_array(report_engine.col('at', 'Date & time', 'datetime'), report_engine.col('invoice', 'Invoice', 'invoice'), report_engine.col('client', 'Client'),
      report_engine.col('staff', 'Staff'), report_engine.col('branch', 'Branch'), report_engine.col('gross', 'Gross', 'money'),
      report_engine.col('discounts', 'Discounts', 'money'), report_engine.col('net', 'Net', 'money'), report_engine.col('tax', 'Tax', 'money'),
      report_engine.col('tip', 'Tip', 'money'), report_engine.col('paid', 'Total paid', 'money'), report_engine.col('methods', 'Paid by'),
      report_engine.col('status', 'Status')),
    (select jsonb_agg(jsonb_build_object('at', r.at, 'invoice', r.invoice_no, 'client', coalesce(nullif(r.client_name, ''), 'Walk-in'),
            'staff', coalesce(st.name, ''), 'branch', report_engine.branch_name(r.branch_id), 'gross', round(r.gross, 2),
            'discounts', round(r.discount + r.loyalty, 2), 'net', round(r.net, 2), 'tax', round(r.tax, 2), 'tip', round(r.tip, 2),
            'paid', round(r.total + r.tip, 2), 'methods', r.methods, 'status', case when r.refunded then 'Refunded' else 'Paid' end) order by r.at desc)
       from r left join staff st on st.id = r.staff_id),
    null,
    case when (select count(*) from s) > 10000 then jsonb_build_array('Showing the latest 10,000 sales. Narrow the date range to see the rest.') else '[]'::jsonb end
      || jsonb_build_array('Every checkout in the period. Refunded sales are listed with status Refunded and are not counted in the totals above.'))
$function$;

-- report_engine.r_wallet
CREATE OR REPLACE FUNCTION report_engine.r_wallet(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with l as (select * from wallet_ledger x where x.owner_id = c.owner and x.business_date between c.d0 and c.d1 and (c.br is null or x.branch_id = any (c.br))),
  b as (select name, phone, wallet_balance, (select max(created_at) from wallet_ledger w where w.client_id = cl.id) last_at
          from clients cl where cl.user_id = c.owner and coalesce(cl.wallet_balance, 0) <> 0 and c.br is null)
  select report_engine.out('Client wallet',
    jsonb_build_array(report_engine.kpi('Added in period', (select coalesce(sum(amount) filter (where amount > 0 and kind in ('topup', 'change')), 0) from l)),
      report_engine.kpi('Spent in period', (select coalesce(-sum(amount) filter (where amount < 0), 0) from l)),
      report_engine.kpi('Balance held today', (select coalesce(sum(wallet_balance), 0) from b), 'money', 'Money clients have in their wallets (a liability).'),
      report_engine.kpi('Clients with a balance', (select count(*) from b where wallet_balance > 0), 'int')),
    jsonb_build_array(report_engine.col('name', 'Client'), report_engine.col('phone', 'Phone'), report_engine.col('balance', 'Balance', 'money'), report_engine.col('last', 'Last activity', 'datetime')),
    (select jsonb_agg(jsonb_build_object('name', coalesce(name, ''), 'phone', phone, 'balance', wallet_balance, 'last', last_at) order by wallet_balance desc) from b),
    null,
    case when c.br is null then jsonb_build_array('Wallet balances belong to the client, not a branch.') else jsonb_build_array('Balances are only listed with All branches; the totals above count wallet activity at the selected branches.') end)
$function$;

-- report_engine.sales
CREATE OR REPLACE FUNCTION report_engine.sales(c report_engine.ctx)
 RETURNS TABLE(id uuid, d date, at timestamp with time zone, branch_id uuid, staff_id uuid, client_key text, client_name text, client_phone text, appointment_id uuid, paid boolean, refunded boolean, gross numeric, svc_gross numeric, prod_gross numeric, discount numeric, loyalty numeric, tax numeric, service_tax numeric, product_tax numeric, tip numeric, net numeric, total numeric, svc_net numeric, prod_net numeric, service_total numeric, payment_method text, payment_split jsonb, gift_card_amount numeric, refunded_at timestamp with time zone, refund_reason text, service_tax_rate numeric, product_tax_rate numeric, deal_id uuid, discount_reason text, discount_type text)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select w.id, w.business_date, w.created_at, w.branch_id, w.staff_id, public.phone_key(w.client_phone),
         w.client_name, w.client_phone, w.appointment_id, w.payment_status = 'paid', w.payment_status = 'refunded',
         coalesce(w.subtotal, 0),
         greatest(coalesce(w.subtotal, 0) - coalesce(w.product_total, 0), 0),
         coalesce(w.product_total, 0),
         coalesce(w.discount_amount, 0), coalesce(w.loyalty_redeemed, 0), coalesce(w.tax_amount, 0),
         w.service_tax, w.product_tax, coalesce(w.tip_amount, 0),
         coalesce(w.total, 0) - coalesce(w.tax_amount, 0), coalesce(w.total, 0),
         case when coalesce(w.subtotal, 0) > 0
              then (coalesce(w.total, 0) - coalesce(w.tax_amount, 0)) * greatest(coalesce(w.subtotal, 0) - coalesce(w.product_total, 0), 0) / w.subtotal
              else coalesce(w.total, 0) - coalesce(w.tax_amount, 0) end,
         case when coalesce(w.subtotal, 0) > 0
              then (coalesce(w.total, 0) - coalesce(w.tax_amount, 0)) * coalesce(w.product_total, 0) / w.subtotal else 0 end,
         coalesce(w.service_total, w.total, 0),
         w.payment_method, w.payment_split, coalesce(w.gift_card_amount, 0), w.refunded_at, w.refund_reason,
         w.service_tax_rate, w.product_tax_rate, w.deal_id, w.discount_reason, w.discount_type
    from walk_ins w
   where w.user_id = c.owner and w.business_date between c.d0 and c.d1
     and (c.br is null or w.branch_id = any (c.br))
     and w.payment_status in ('paid', 'refunded')
$function$;

-- public.sales_report
CREATE OR REPLACE FUNCTION public.sales_report(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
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
           w.business_date as d,
           coalesce(w.subtotal, 0) as gross,
           coalesce(w.product_total, 0) as prod_gross,
           greatest(coalesce(w.subtotal, 0) - coalesce(w.product_total, 0), 0) as svc_gross,
           coalesce(w.total, 0) - coalesce(w.tax_amount, 0) as net
      from walk_ins w
     where w.user_id = v_owner
       and w.business_date between p_from and p_to
       and (p_branch is null or w.branch_id = p_branch)
  ),
  paid as (
    select *, case when gross > 0 then net * prod_gross / gross else 0 end as prod_net,
              case when gross > 0 then net * svc_gross / gross else net end as svc_net
      from s where payment_status = 'paid'
  ),
  svc_lines as (
    select ws.service_id, coalesce(sv.name, ws.service_name, 'Deleted service') as name, p.id as sale_id,
           p.svc_net * coalesce(ws.price, sv.price) / nullif(sum(coalesce(ws.price, sv.price)) over (partition by p.id), 0) as amount
      from paid p join walk_in_services ws on ws.walk_in_id = p.id left join services sv on sv.id = ws.service_id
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
       and a.business_date between p_from and p_to
       and (p_branch is null or a.branch_id = p_branch)
       and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
       and not exists (select 1 from walk_ins w where w.user_id = v_owner and w.appointment_id is null
                         and public.phone_key(w.client_phone) = public.phone_key(a.client_phone)
                         and w.business_date = a.business_date)
  ),
  sold as (
    select g.* from gift_cards g
     where g.owner_id = v_owner and g.refunded_at is null
       and g.business_date between p_from and p_to
       and (p_branch is null or g.branch_id = p_branch)
  ),
  memb as (
    select coalesce(sum(t.amount), 0) as amt from membership_transactions t
     where t.owner_id = v_owner and t.revenue
       and t.business_date between p_from and p_to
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
         where t.owner_id = v_owner and t.kind in ('sale', 'gift_card_sale', 'package_sale') and pp.amount > 0
           and t.business_date between p_from and p_to
           and (p_branch is null or t.branch_id = p_branch)
           and (t.kind in ('gift_card_sale', 'package_sale') or coalesce(w.payment_status, 'paid') = 'paid')
           and not (t.kind = 'gift_card_sale' and exists (select 1 from gift_cards g where g.transaction_id = t.id)
                    and not exists (select 1 from gift_cards g where g.transaction_id = t.id and g.refunded_at is null))
         group by pp.method) x), '[]'::json),
    'tips', (select coalesce(round(sum(tip_amount), 2), 0) from paid),
    'gift_card_redeemed', (select coalesce(round(sum(gift_card_amount), 2), 0) from paid),
    'gift_cards_sold', (select coalesce(round(sum(initial_amount), 2), 0) from sold),
    'gift_card_sale_tax', (select coalesce(round(sum(sale_tax), 2), 0) from sold),
    -- packages and memberships sold at checkout (counted as sales when sold) and the tax charged on them
    'packages_sold', (select coalesce(round(sum(mt.amount), 2), 0) from membership_transactions mt
                       where mt.owner_id = v_owner and mt.transaction_id is not null and mt.type = 'payment'
                         and mt.business_date between p_from and p_to and (p_branch is null or mt.branch_id = p_branch)),
    'package_sale_tax', (select coalesce(round(sum(mt.sale_tax), 2), 0) from membership_transactions mt
                       where mt.owner_id = v_owner and mt.transaction_id is not null and mt.type = 'payment'
                         and mt.business_date between p_from and p_to and (p_branch is null or mt.branch_id = p_branch)),
    -- wallet: money clients put in (owed to them, not sales) and wallet money spent on sales (already inside the sales above)
    'wallet_topped_up', (select coalesce(round(sum(l.amount), 2), 0) from wallet_ledger l
                          where l.owner_id = v_owner and l.kind in ('topup', 'change') and l.business_date between p_from and p_to
                            and (p_branch is null or l.branch_id = p_branch)),
    'wallet_used', (select coalesce(round(sum(pp.amount), 2), 0) from pos_transactions t join pos_payments pp on pp.transaction_id = t.id
                     left join walk_ins w on w.id = t.walk_in_id
                    where t.owner_id = v_owner and t.kind = 'sale' and pp.method = 'wallet' and coalesce(w.payment_status, 'paid') = 'paid'
                      and t.business_date between p_from and p_to and (p_branch is null or t.branch_id = p_branch))
  ) into v_out;
  return v_out;
end;
$function$;

-- public.stock_report
CREATE OR REPLACE FUNCTION public.stock_report(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out jsonb;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if auth.uid() <> v_owner and not (public.member_can(v_owner, 'inventory') or public.member_can(v_owner, 'reports_pnl') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if not public.branch_param_ok(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'BAD_RANGE'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  with mv as (
    select a.item_id, a.branch_id, a.kind, a.adjustment, coalesce(a.unit_cost, i.cost_price, 0) as cost, a.quantity_after, a.created_at,
           a.business_date as d
      from stock_adjustments a join inventory_items i on i.id = a.item_id
     where a.user_id = v_owner and (p_branch is null or a.branch_id = p_branch)
  ), pairs as (   -- every product × location that has stock or movements
    select l.item_id, l.branch_id from stock_levels l where l.owner_id = v_owner and (p_branch is null or l.branch_id = p_branch)
    union
    select distinct item_id, branch_id from mv
  ), per as (
    select p.item_id, p.branch_id,
      -- stock at the start: the last level before the period; else before the first movement; else today's level
      coalesce(
        (select m.quantity_after from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id and m.d < p_from order by m.created_at desc limit 1),
        (select m.quantity_after - m.adjustment from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id and m.d >= p_from order by m.created_at limit 1),
        (select l.quantity from stock_levels l where l.item_id = p.item_id and l.branch_id is not distinct from p.branch_id), 0) as opening,
      coalesce(
        (select m.quantity_after from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id and m.d <= p_to order by m.created_at desc limit 1),
        case when exists (select 1 from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id) then 0
             else (select l.quantity from stock_levels l where l.item_id = p.item_id and l.branch_id is not distinct from p.branch_id) end, 0) as closing
      from pairs p
  ), flows as (
    select item_id,
      sum(adjustment) filter (where kind = 'received') as received,
      sum(adjustment * cost) filter (where kind = 'received') as received_value,
      sum(-adjustment) filter (where kind = 'sold' and adjustment < 0) - coalesce(sum(adjustment) filter (where kind = 'sold' and adjustment > 0), 0) as sold,
      sum(-adjustment * cost) filter (where kind = 'sold') as sold_cost,
      sum(-adjustment) filter (where kind = 'service') as service,
      sum(-adjustment * cost) filter (where kind = 'service') as service_cost,
      sum(-adjustment) filter (where kind = 'used') as used,
      sum(-adjustment * cost) filter (where kind = 'used') as used_cost,
      sum(-adjustment) filter (where kind = 'damaged' or (kind = 'count' and adjustment < 0)) as written_off,
      sum(-adjustment * cost) filter (where kind = 'damaged' or (kind = 'count' and adjustment < 0)) as written_off_cost,
      sum(adjustment) filter (where kind = 'count' and adjustment > 0) as counted_up,
      sum(adjustment) filter (where kind = 'transfer_in') as transfer_in,
      sum(-adjustment) filter (where kind = 'transfer_out') as transfer_out,
      sum(-adjustment) filter (where kind = 'returned') as returned,
      sum(-adjustment * cost) filter (where kind = 'returned') as returned_value
      from mv where d between p_from and p_to group by item_id
  ), items as (
    select i.id, i.name, i.category, i.unit, coalesce(i.cost_price, 0) as cost_price, coalesce(i.reorder_level, 0) as reorder_level,
           sum(per.opening) as opening, sum(per.closing) as closing, f.*
      from per join inventory_items i on i.id = per.item_id
      left join flows f on f.item_id = per.item_id
     group by i.id, i.name, i.category, i.unit, i.cost_price, i.reorder_level, f.item_id, f.received, f.received_value, f.sold, f.sold_cost, f.service, f.service_cost,
              f.used, f.used_cost, f.written_off, f.written_off_cost, f.counted_up, f.transfer_in, f.transfer_out, f.returned, f.returned_value
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'branch', p_branch,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'category', category, 'unit', unit, 'cost_price', cost_price, 'reorder_level', reorder_level,
        'opening', round(opening, 3), 'closing', round(closing, 3), 'closing_value', round(greatest(closing, 0) * cost_price, 2),
        'received', round(coalesce(received, 0), 3), 'received_value', round(coalesce(received_value, 0), 2),
        'sold', round(coalesce(sold, 0), 3), 'sold_cost', round(coalesce(sold_cost, 0), 2),
        'service', round(coalesce(service, 0), 3), 'service_cost', round(coalesce(service_cost, 0), 2),
        'used', round(coalesce(used, 0), 3), 'used_cost', round(coalesce(used_cost, 0), 2),
        'written_off', round(coalesce(written_off, 0), 3), 'written_off_cost', round(coalesce(written_off_cost, 0), 2),
        'found', round(coalesce(counted_up, 0), 3),
        'transfer_in', round(coalesce(transfer_in, 0), 3), 'transfer_out', round(coalesce(transfer_out, 0), 3),
        'returned', round(coalesce(returned, 0), 3), 'returned_value', round(coalesce(returned_value, 0), 2)) order by name) from items), '[]'::jsonb),
    'expiring', coalesce((select jsonb_agg(jsonb_build_object('item', i.name, 'unit', i.unit, 'quantity', s.quantity_left, 'expiry_date', s.expiry_date,
                          'branch_id', s.branch_id, 'value', round(s.quantity_left * coalesce(i.cost_price, 0), 2)) order by s.expiry_date)
                 from stock_batches s join inventory_items i on i.id = s.item_id
                where s.owner_id = v_owner and s.quantity_left > 0 and s.expiry_date is not null and s.expiry_date <= p_to + 30
                  and (p_branch is null or s.branch_id = p_branch)), '[]'::jsonb),
    'purchases', coalesce((select jsonb_agg(jsonb_build_object('supplier', coalesce(su.name, 'No supplier'), 'total', t.total, 'n', t.n) order by t.total desc)
                  from (select supplier_id, round(sum(total), 2) as total, count(*) as n from purchases
                         where owner_id = v_owner and kind = 'purchase' and purchased_on between p_from and p_to and (p_branch is null or branch_id = p_branch)
                         group by supplier_id) t left join suppliers su on su.id = t.supplier_id), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $function$;

-- public.tax_report
CREATE OR REPLACE FUNCTION public.tax_report(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_owner uuid := public.get_effective_owner_id(); v_tz text; v_out jsonb;
begin
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  if not public.branch_param_ok(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  select jsonb_build_object(
      'services', coalesce(round(sum(coalesce(w.service_tax, case when w.service_tax is null and w.product_tax is null then 0 end)), 2), 0),
      'products', coalesce(round(sum(w.product_tax), 2), 0),
      'unsplit',  coalesce(round(sum(case when w.service_tax is null and w.product_tax is null then w.tax_amount end), 2), 0),
      'total',    coalesce(round(sum(w.tax_amount), 2), 0))
    into v_out
    from walk_ins w
   where w.user_id = v_owner and coalesce(w.payment_status, 'paid') <> 'refunded'
     and w.business_date between p_from and p_to
     and (p_branch is null or w.branch_id = p_branch)
     and ((select public.my_branch_ids()) is null or array[w.branch_id] <@ (select public.my_branch_ids()));
  -- tax charged on packages / memberships sold at checkout (services used from them later carry no tax)
  select v_out || jsonb_build_object('packages', coalesce(round(sum(mt.sale_tax), 2), 0),
                                     'total', (v_out ->> 'total')::numeric + coalesce(round(sum(mt.sale_tax), 2), 0))
    into v_out
    from membership_transactions mt
   where mt.owner_id = v_owner and mt.transaction_id is not null and mt.type = 'payment'
     and mt.business_date between p_from and p_to
     and (p_branch is null or mt.branch_id = p_branch)
     and ((select public.my_branch_ids()) is null or array[mt.branch_id] <@ (select public.my_branch_ids()));
  return v_out;
end $function$;

-- public.tips_report
CREATE OR REPLACE FUNCTION public.tips_report(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_owner uuid := public.get_effective_owner_id(); v_tz text; r jsonb;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'reports_pnl') or public.member_can(v_owner, 'payroll') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'INVALID_DATES'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  with t as (
    select x.amount, x.staff_id, w.id as walk_in_id, w.payment_method, w.payment_split as split, w.business_date as d
      from walk_in_tips x join walk_ins w on w.id = x.walk_in_id
     where x.owner_id = v_owner and w.payment_status = 'paid'
       and w.business_date between p_from and p_to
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
$function$;

-- report_engine.visits
CREATE OR REPLACE FUNCTION report_engine.visits(c report_engine.ctx)
 RETURNS TABLE(k text, name text, phone text, d date, net numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select public.phone_key(w.client_phone), w.client_name, w.client_phone, w.business_date, coalesce(w.total, 0) - coalesce(w.tax_amount, 0)
    from walk_ins w where w.user_id = c.owner and w.payment_status = 'paid' and w.business_date <= c.d1 and public.phone_key(w.client_phone) <> ''
     and (c.br is null or w.branch_id = any (c.br))
  union all
  select public.phone_key(a.client_phone), a.client_name, a.client_phone, a.business_date, greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0)
    from appointments a where a.user_id = c.owner and a.payment_status = 'paid' and coalesce(a.status, '') <> 'cancelled' and a.business_date <= c.d1
     and public.phone_key(a.client_phone) <> '' and (c.br is null or a.branch_id = any (c.br))
     and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
$function$;

-- P&L report: explain spread costs and missing payroll
CREATE OR REPLACE FUNCTION report_engine.r_pnl(c report_engine.ctx)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with f as (select report_engine.pnl_figures(c) f),
  lines as (
    select 1 o, 'Revenue' sec, 'Gross sales' line, (f->>'gross')::numeric amt, false strong from f
    union all select 2, 'Revenue', 'Less discounts', -(f->>'discounts')::numeric, false from f
    union all select 3, 'Revenue', 'Net revenue', (f->>'net')::numeric, true from f
    union all select 4, 'Revenue', '   Services', (f->>'services')::numeric, false from f
    union all select 5, 'Revenue', '   Products', (f->>'products')::numeric, false from f
    union all select 6, 'Revenue', '   Memberships', (f->>'memberships')::numeric, false from f where (f->>'memberships')::numeric <> 0
    union all select 10, 'Cost of goods', 'Products used in services', -(f->>'cogs_services')::numeric, false from f
    union all select 11, 'Cost of goods', 'Products sold', -(f->>'cogs_products')::numeric, false from f
    union all select 12, 'Cost of goods', 'Salon use', -(f->>'cogs_salon_use')::numeric, false from f
    union all select 13, 'Cost of goods', 'Gross profit', (f->>'gross_profit')::numeric, true from f
    union all select 20, 'Expenses', 'Stock written off', -(f->>'writeoffs')::numeric, false from f where (f->>'writeoffs')::numeric <> 0
    union all select 21, 'Expenses', report_engine.exp_label(e->>'category') || case when (e->>'spread')::boolean then ' (share of the month)' else '' end,
                     -(e->>'amount')::numeric, false from f, jsonb_array_elements(f->'expenses') e
    union all select 40, 'Expenses', 'Payroll (share of the month)', -(f->>'payroll')::numeric, false from f where c.br is null
    union all select 50, 'Result', 'Net profit', (f->>'net_profit')::numeric, true from f
    union all select 60, 'Not revenue (for reference)', 'Tax collected', (f->>'tax')::numeric, false from f
    union all select 61, 'Not revenue (for reference)', 'Tips', (f->>'tips')::numeric, false from f
    union all select 62, 'Not revenue (for reference)', 'Gift cards sold (held for clients)', (f->>'gift_cards_sold')::numeric, false from f
    union all select 63, 'Not revenue (for reference)', 'Refunded sales (net)', (f->>'refunded_net')::numeric, false from f)
  select report_engine.out('Profit & loss',
    (select jsonb_build_array(report_engine.kpi('Net revenue', (f->>'net')::numeric), report_engine.kpi('Gross profit', (f->>'gross_profit')::numeric),
        report_engine.kpi('Expenses', (f->>'expenses_total')::numeric + (f->>'writeoffs')::numeric + (f->>'payroll')::numeric, 'money', 'Operating expenses, stock write-offs and payroll.'),
        report_engine.kpi('Net profit', (f->>'net_profit')::numeric), report_engine.kpi('Net margin', report_engine.pct((f->>'net_profit')::numeric, (f->>'net')::numeric), 'pct')) from f),
    jsonb_build_array(report_engine.col('section', 'Section'), report_engine.col('line', 'Line'), report_engine.col('amount', 'Amount', 'money'),
      report_engine.col('of_revenue', '% of net revenue', 'pct')),
    (select jsonb_agg(jsonb_build_object('section', sec, 'line', line, 'amount', round(amt, 2), 'of_revenue', report_engine.pct(amt, (select (f->>'net')::numeric from f)),
            '_strong', strong) order by o, line) from lines),
    null,
    (select jsonb_build_array(
       case when f->>'basis' = 'purchase' then 'Stock is counted as a cost when bought (Expenses → stock purchases).'
            else 'Stock is counted as a cost when used or sold, at the cost recorded on each movement.' end,
       'Monthly costs are spread across their month: payroll and the expense categories set to spread (Expenses → Settings), so a day or week carries its fair share.')
       || case when c.br is null and (f->>'payroll_missing_months')::int > 0
               then jsonb_build_array('Payroll has not been generated for ' || (f->>'payroll_missing_months') || ' month(s) in this period, so staff pay is not in this profit yet.')
               else '[]'::jsonb end
       || case when (f->>'pending_expenses')::int > 0 then jsonb_build_array((f->>'pending_expenses') || ' expense(s) awaiting approval are not included.') else '[]'::jsonb end
       || report_engine.branch_note(c) from f))
$function$;

-- ═══ Dashboard ═══════════════════════════════════════════════════════════════
-- Client and booking health for a period: the numbers a salon owner acts on.
create or replace function report_engine.dash_health(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with v as (   -- paid checkouts in the period, with a client phone
    select w.id, w.created_at, w.business_date, public.phone_key(w.client_phone) k,
           coalesce(w.service_total, 0) > 0 has_svc, coalesce(w.product_total, 0) > 0 has_prod
      from walk_ins w
     where w.user_id = c.owner and w.payment_status = 'paid' and w.business_date between c.d0 and c.d1
       and (c.br is null or w.branch_id = any (c.br))),
  ck as (select distinct k from v where k <> ''),
  first_seen as (select ck.k, (select min(w2.business_date) from walk_ins w2
                               where w2.user_id = c.owner and w2.payment_status = 'paid' and public.phone_key(w2.client_phone) = ck.k) f from ck),
  rebook as (   -- booked their next visit within a day of checking out
    select v.id, exists (select 1 from appointments a where a.user_id = c.owner and public.phone_key(a.client_phone) = v.k
                           and a.created_at between v.created_at - interval '2 hours' and v.created_at + interval '1 day'
                           and a.business_date > v.business_date and coalesce(a.status, '') <> 'cancelled') r
      from v where v.k <> '' and v.has_svc),
  ap as (select count(*) filter (where status = 'completed') done, count(*) filter (where status = 'no_show') ns,
                count(*) filter (where status = 'cancelled') canc, count(*) n
           from appointments where user_id = c.owner and business_date between c.d0 and c.d1 and (c.br is null or branch_id = any (c.br)))
  select jsonb_build_object(
    'clients', (select count(*) from ck),
    'clients_new', (select count(*) from first_seen where f between c.d0 and c.d1),
    'clients_returning', (select count(*) from first_seen where f < c.d0),
    'rebook_visits', (select count(*) from rebook), 'rebooked', (select count(*) filter (where r) from rebook),
    'service_checkouts', (select count(*) from v where has_svc), 'retail_attached', (select count(*) from v where has_svc and has_prod),
    'appointments_due', (select done + ns from ap), 'no_shows', (select ns from ap),
    'appointments_all', (select n from ap), 'cancelled', (select canc from ap))
$$;

-- Things that need the owner's or manager's attention now, each with where to go to deal with it.
-- Only items the caller may act on are listed.
create or replace function public.dashboard_attention(p_branches uuid[] default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); v_br uuid[]; v_today date; v_owner_me boolean; v_out jsonb := '[]'::jsonb;
  n int; amt numeric; v_mods jsonb; v_cur text;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  v_owner_me := auth.uid() = v_owner;
  if not (v_owner_me or (public.member_is_manager(v_owner) and (public.member_can(v_owner, 'dashboard') or public.member_can(v_owner, 'reports_pnl')))) then
    raise exception 'NOT_ALLOWED';
  end if;
  v_br := report_engine.resolve_branches(v_owner, p_branches);
  v_today := public.business_date_at(v_owner, case when array_length(v_br, 1) = 1 then v_br[1] end, now());
  select enabled_modules, salon_currency into v_mods, v_cur from profiles where id = v_owner;

  -- visits done but not paid (last 7 days): money not collected yet
  select count(*), coalesce(sum(greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0)), 0) into n, amt
    from appointments a
   where a.user_id = v_owner and a.status = 'completed' and coalesce(a.payment_status, 'unpaid') <> 'paid'
     and a.business_date between v_today - 6 and v_today and (v_br is null or a.branch_id = any (v_br))
     and not exists (select 1 from walk_ins w where w.appointment_id = a.id);
  if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'unpaid_visits', 'level', 'high', 'count', n, 'amount', round(amt, 2),
      'title', n || ' finished visit' || case when n = 1 then '' else 's' end || ' not paid yet', 'detail', 'Completed in the last 7 days with no checkout.', 'href', '/appointments')); end if;

  -- bookings today still waiting for confirmation
  select count(*) into n from appointments a
   where a.user_id = v_owner and a.status = 'pending' and a.business_date = v_today and (v_br is null or a.branch_id = any (v_br));
  if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'unconfirmed', 'level', 'medium', 'count', n,
      'title', n || ' booking' || case when n = 1 then '' else 's' end || ' today not confirmed', 'detail', 'Confirm them so clients get their reminder.', 'href', '/calendar')); end if;

  -- tills still open from an earlier day
  if public.shift_supervisor(v_owner) then
    select count(*) into n from shifts s where s.owner_id = v_owner and s.status = 'open'
       and public.business_date_at(v_owner, s.branch_id, s.opened_at) < v_today and (v_br is null or s.branch_id = any (v_br));
    if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'old_tills', 'level', 'high', 'count', n,
        'title', n || ' till' || case when n = 1 then '' else 's' end || ' left open from an earlier day', 'detail', 'Count and close them so cash adds up.', 'href', '/shifts')); end if;
  end if;

  -- expenses waiting for approval (owner approves)
  if v_owner_me and (v_mods is null or v_mods ? 'expenses') then
    select count(*), coalesce(sum(amount), 0) into n, amt from expenses e where e.user_id = v_owner and e.approval_status = 'pending' and (v_br is null or e.branch_id = any (v_br));
    if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'pending_expenses', 'level', 'medium', 'count', n, 'amount', round(amt, 2),
        'title', n || ' expense' || case when n = 1 then '' else 's' end || ' waiting for your approval', 'detail', 'They are not in your profit until approved.', 'href', '/expenses')); end if;
  end if;

  -- stock that has run low
  if (v_mods is null or v_mods ? 'inventory') and (v_owner_me or public.member_can(v_owner, 'inventory')) then
    select count(*) filter (where q <= 0), count(*) into amt, n from (
      select i.id, coalesce((select sum(sl.quantity) from stock_levels sl where sl.item_id = i.id and (v_br is null or sl.branch_id = any (v_br))), i.quantity, 0) q,
             i.reorder_level lvl
        from inventory_items i where i.user_id = v_owner) x
     where lvl > 0 and q <= lvl;
    if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'low_stock', 'level', case when amt > 0 then 'high' else 'medium' end, 'count', n,
        'title', n || ' product' || case when n = 1 then '' else 's' end || ' low on stock' || case when amt > 0 then ' (' || amt::int || ' out)' else '' end,
        'detail', 'Reorder before you run out.', 'href', '/reports?r=low_stock')); end if;
  end if;

  -- last month's payroll not done yet (owner)
  if v_owner_me and extract(day from v_today) >= 3 and exists (select 1 from staff where user_id = v_owner and coalesce(is_active, true))
     and not exists (select 1 from payroll_entries where user_id = v_owner and month = (date_trunc('month', v_today) - interval '1 month')::date) then
    v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'payroll', 'level', 'medium', 'count', 1,
      'title', 'Payroll for ' || to_char(date_trunc('month', v_today) - interval '1 month', 'FMMonth') || ' not generated',
      'detail', 'Staff pay is missing from last month’s profit until you do.', 'href', '/payroll'));
  end if;

  -- regulars drifting away (3+ visits, none in 60 days)
  if v_owner_me or public.member_can(v_owner, 'reports_pnl') then
    select count(*) into n from (
      select public.phone_key(w.client_phone) k, max(w.business_date) last_d, count(*) visits
        from walk_ins w where w.user_id = v_owner and w.payment_status = 'paid' and public.phone_key(w.client_phone) <> ''
         and (v_br is null or w.branch_id = any (v_br))
       group by 1) x where visits >= 3 and last_d between v_today - 120 and v_today - 60;
    if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'lapsed', 'level', 'low', 'count', n,
        'title', n || ' regular' || case when n = 1 then '' else 's' end || ' haven’t been back in 2 months', 'detail', 'A quick message often brings them back.', 'href', '/reports?r=lapsed_clients')); end if;
  end if;

  return jsonb_build_object('today', v_today, 'currency', v_cur, 'items', v_out);
end $$;
revoke all on function public.dashboard_attention(uuid[]) from public;
grant execute on function public.dashboard_attention(uuid[]) to authenticated;

create or replace function public.dashboard_finance(p_from date, p_to date, p_branches uuid[] default null,
                                                    p_prev_from date default null, p_prev_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); c report_engine.ctx; p report_engine.ctx; l report_engine.ctx;
  v_today date; v_days int; v_m30 jsonb; v_cash jsonb := null; v_open int := 0; v_exp numeric := 0;
  v_profit_ok boolean; v_pf jsonb; v_pp jsonb; v_out numeric; v_mods jsonb;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if not (auth.uid() = v_owner
          or (public.member_is_manager(v_owner) and (public.member_can(v_owner, 'dashboard') or public.member_can(v_owner, 'reports_pnl')))) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 731 then raise exception 'BAD_RANGE'; end if;
  c.owner := v_owner; c.opts := '{}'::jsonb; c.grp := 'day';
  select coalesce(salon_timezone, 'UTC'), coalesce(salon_currency, 'USD'), enabled_modules into c.tz, c.currency, v_mods from profiles where id = v_owner;
  c.br := report_engine.resolve_branches(v_owner, p_branches);
  c := report_engine.ctx_for(c, p_from, p_to);
  v_days := p_to - p_from + 1;
  p := report_engine.ctx_for(c, coalesce(p_prev_from, p_from - v_days), coalesce(p_prev_to, p_from - 1));
  -- the business day (one branch: that branch's; otherwise the salon's)
  v_today := public.business_date_at(v_owner, case when array_length(c.br, 1) = 1 then c.br[1] end, now());
  l := report_engine.ctx_for(c, v_today - 29, v_today);
  v_m30 := report_engine.money_full(l);

  -- Expected cash: open tills in the selected branches (supervisors only; tills are counted blind by staff)
  if public.shift_supervisor(v_owner) then
    select count(*), coalesce(sum((public.shift_summary(s.id) ->> 'expected_cash')::numeric), 0) into v_open, v_exp
      from shifts s where s.owner_id = v_owner and s.status = 'open' and (c.br is null or s.branch_id = any (c.br));
    v_cash := jsonb_build_object('open_tills', v_open, 'expected', case when v_open > 0 then round(v_exp, 2) end);
  end if;

  -- Profit: same figures as the Profit & loss report, for people who may see it
  v_profit_ok := (auth.uid() = v_owner or public.member_can(v_owner, 'reports_pnl')) and (v_mods is null or v_mods ? 'expenses');
  if v_profit_ok then
    v_pf := report_engine.pnl_figures(c); v_pp := report_engine.pnl_figures(p);
    -- money actually paid out in the period (not spread): approved expenses incl. stock bought, and payroll marked paid
    select coalesce(sum(amount), 0) into v_out from expenses
     where user_id = v_owner and coalesce(approval_status, 'approved') = 'approved' and expense_date between c.d0 and c.d1
       and (c.br is null or branch_id = any (c.br));
    if c.br is null then
      v_out := v_out + coalesce((select sum(total_payable) from payroll_entries where user_id = v_owner and is_paid and paid_date between c.d0 and c.d1), 0);
    end if;
  end if;

  return jsonb_build_object(
    'current',  report_engine.money_full(c) || report_engine.dash_extra(c) || report_engine.dash_health(c),
    'previous', report_engine.money_full(p) || report_engine.dash_extra(p) || report_engine.dash_health(p),
    'previous_range', jsonb_build_object('from', p.d0, 'to', p.d1),
    'last30', jsonb_build_object(
        'from', l.d0, 'to', l.d1,
        'avg_daily_net', round((v_m30->>'net')::numeric / 30, 2),
        'avg_daily_transactions', round((v_m30->>'transactions')::numeric / 30, 2),
        'avg_ticket', (v_m30->>'avg_ticket')::numeric,
        'avg_daily_tax', round((v_m30->>'tax')::numeric / 30, 2)),
    'profit', case when v_profit_ok then jsonb_build_object(
        'basis', v_pf->>'basis',
        'cogs', (v_pf->>'cogs')::numeric, 'gross_profit', (v_pf->>'gross_profit')::numeric,
        'expenses', (v_pf->>'expenses_total')::numeric + (v_pf->>'writeoffs')::numeric, 'payroll', (v_pf->>'payroll')::numeric,
        'net_profit', (v_pf->>'net_profit')::numeric, 'previous_net_profit', (v_pp->>'net_profit')::numeric,
        'payroll_missing_months', (v_pf->>'payroll_missing_months')::int, 'branch_filtered', c.br is not null,
        'money_in', (report_engine.dash_extra(c)->>'money_collected')::numeric, 'money_out', round(v_out, 2)) end,
    'cash_drawer', v_cash,
    'business_today', v_today,
    'all_branches', c.br is null,
    'currency', c.currency);
end $$;
revoke all on function public.dashboard_finance(date, date, uuid[], date, date) from public;
grant execute on function public.dashboard_finance(date, date, uuid[], date, date) to authenticated;

-- Emailed reports: send only once the business day has ended
CREATE OR REPLACE FUNCTION public.claim_due_reports(p_limit integer DEFAULT 50)
 RETURNS TABLE(owner_id uuid, kind text, period_start date, period_end date)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
begin
  return query
  with s as (
    select p.id, (now() at time zone coalesce(p.salon_timezone, 'UTC')) as local_now, p.created_at,
           coalesce(ns.report_hour, 8) as hour,
           coalesce(ns.daily_report, true) as d, coalesce(ns.weekly_report, true) as w, coalesce(ns.monthly_report, true) as m
      from profiles p left join notification_settings ns on ns.owner_id = p.id
     where (exists (select 1 from notification_recipients r where r.owner_id = p.id and r.is_active)
            or not exists (select 1 from notification_recipients r where r.owner_id = p.id))
       and coalesce(p.subscription_status, '') not in ('canceled', 'suspended', 'unpaid')
       and public.is_salon_owner(p.id)
  ), due as (
    select s.id, 'daily'::text as kind, (s.local_now::date - 1) as ps, (s.local_now::date - 1) as pe, s.local_now, s.hour, s.created_at
      from s where s.d
    union all
    select s.id, 'weekly', (date_trunc('week', s.local_now)::date - 7), (date_trunc('week', s.local_now)::date - 1), s.local_now, s.hour, s.created_at
      from s where s.w
    union all
    select s.id, 'monthly', (date_trunc('month', s.local_now)::date - interval '1 month')::date, (date_trunc('month', s.local_now)::date - 1), s.local_now, s.hour, s.created_at
      from s where s.m
  ), ready as (
    select * from due
     -- never before the last business day has ended (a salon open until 3 AM gets yesterday's report after 3 AM)
     where due.local_now >= (due.pe + 1)::timestamp + greatest(make_interval(hours => due.hour),
                                                             (select p.day_ends_at - time '00:00' from profiles p where p.id = due.id))
       and due.local_now::date <= due.pe + case due.kind when 'daily' then 1 when 'weekly' then 3 else 4 end
       and due.created_at::date <= due.pe
     limit p_limit
  ), claimed as (
    insert into report_runs (owner_id, kind, period_start, period_end)
    select r.id, r.kind, r.ps, r.pe from ready r
    on conflict do nothing
    returning report_runs.owner_id, report_runs.kind, report_runs.period_start, report_runs.period_end
  )
  select c.owner_id, c.kind, c.period_start, c.period_end from claimed c;
end $function$;
