-- ============================================================================
-- SnipForce — Clients, Inventory, Memberships & Expenses upgrade (2026-11-29)
--
-- Clients:     one profile per phone number. client_directory() and
--              client_profile() compute visits, spend, favourite services,
--              memberships and upcoming bookings in the database (correct for
--              any data size; previously the browser added up the first 1000 rows).
-- Inventory:   atomic stock movements with clear types, and "service usage":
--              each service can use set amounts of products, deducted
--              automatically when a sale is completed at checkout.
-- Memberships: renewals (payment + allowance reset + next date), package sales
--              recorded as revenue, expired packages excluded.
-- Expenses:    custom categories can be saved (old check constraint removed),
--              approval only for expenses added by team members.
--
-- Run after 20261129c_calendar.sql. Safe to run more than once.
-- ============================================================================

-- ─── 0. Helpers ─────────────────────────────────────────────────────────────
-- Phone identity: digits only, last 10 digits (so "0300 1234567" and
-- "+92 300 1234567" are the same person). Shorter numbers are kept whole.
create or replace function public.phone_key(p text)
returns text
language sql immutable
as $$
  select case
    when p is null then null
    when length(regexp_replace(p, '\D', '', 'g')) = 0 then null
    when length(regexp_replace(p, '\D', '', 'g')) >= 10 then right(regexp_replace(p, '\D', '', 'g'), 10)
    else regexp_replace(p, '\D', '', 'g')
  end
$$;

create index if not exists idx_appointments_owner_phonekey on public.appointments (user_id, public.phone_key(client_phone));
create index if not exists idx_walkins_owner_phonekey on public.walk_ins (user_id, public.phone_key(client_phone));
create index if not exists idx_clients_owner_phonekey on public.clients (user_id, public.phone_key(phone));

-- The phone number is the client's identity. Names no longer have to be unique,
-- so two different clients called "Sara" can both be saved.
alter table public.clients drop constraint if exists clients_user_id_name_key;

-- Checkout now records which appointment it settled (prevents double counting a visit)
alter table public.walk_ins add column if not exists appointment_id uuid references public.appointments(id) on delete set null;

-- ─── 1. Client directory ────────────────────────────────────────────────────
-- One row per client (phone). A "visit" is a completed checkout (walk-in sale)
-- or a completed/paid appointment that was not checked out through the POS.
drop function if exists public.client_directory();
create or replace function public.client_directory()
returns table (
  key text, name text, phone text, email text, birthday date, notes text,
  first_visit date, last_visit date, visits int, spend numeric, avg_ticket numeric,
  avg_gap_days int, no_shows int, cancellations int,
  next_appointment date, upcoming int,
  top_service text, service_ids uuid[],
  membership text, package text, loyalty numeric, created date
)
language sql stable
set search_path = public
as $$
  with o as (select public.get_effective_owner_id() as id),
  ts as (select (now() at time zone coalesce((select salon_timezone from profiles where id = (select id from o)), 'UTC'))::date as today),
  sales as (
    select w.id, phone_key(w.client_phone) as k, w.client_name as nm, w.client_phone as ph,
           (w.created_at at time zone coalesce((select salon_timezone from profiles where id = (select id from o)), 'UTC'))::date as d,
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
$$;
grant execute on function public.client_directory() to authenticated;

-- ─── 2. Client profile ──────────────────────────────────────────────────────
create or replace function public.client_profile(p_key text)
returns json
language plpgsql stable
set search_path = public
as $$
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
        select 'sale' as kind, w.id, (w.created_at at time zone v_tz)::date as d, w.created_at as ts,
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
          select ws.service_id, (w.created_at at time zone v_tz)::date as d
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
$$;
grant execute on function public.client_profile(text) to authenticated;

-- Save notes / birthday / email / name for a client (creates the client record if needed)
create or replace function public.client_save_details(p_key text, p_name text, p_phone text, p_email text, p_birthday date, p_notes text)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_id uuid;
  v_name text;
begin
  if v_owner is null or public.phone_key(p_key) is null then raise exception 'NOT_ALLOWED'; end if;
  select id into v_id from clients where user_id = v_owner and phone_key(phone) = phone_key(p_key) order by created_at desc limit 1;
  if v_id is null then
    v_name := coalesce(nullif(trim(p_name), ''), 'Client ' || right(phone_key(p_key), 4));
    insert into clients(user_id, name, phone, email, birthday, notes)
    values (v_owner, v_name, nullif(trim(p_phone), ''), nullif(trim(p_email), ''), p_birthday, nullif(trim(p_notes), ''));
  else
    update clients set name = coalesce(nullif(trim(p_name), ''), name), email = nullif(trim(p_email), ''),
           birthday = p_birthday, notes = nullif(trim(p_notes), '')
     where id = v_id;
  end if;
end;
$$;
grant execute on function public.client_save_details(text, text, text, text, date, text) to authenticated;

-- ─── 3. Inventory ───────────────────────────────────────────────────────────
alter table public.stock_adjustments add column if not exists kind text;
alter table public.stock_adjustments add column if not exists quantity_after numeric;
alter table public.stock_adjustments add column if not exists walk_in_id uuid references public.walk_ins(id) on delete set null;
alter table public.stock_adjustments drop constraint if exists stock_adjustments_kind_check;
alter table public.stock_adjustments add constraint stock_adjustments_kind_check
  check (kind is null or kind in ('received', 'used', 'service', 'sold', 'damaged', 'count'));

-- Which products a service uses, and how much per service
create table if not exists public.service_products (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  item_id    uuid not null references public.inventory_items(id) on delete cascade,
  quantity   numeric not null check (quantity > 0),
  created_at timestamptz not null default now(),
  unique (service_id, item_id)
);
create index if not exists idx_service_products_owner on public.service_products(owner_id);
alter table public.service_products enable row level security;
drop policy if exists "Team reads service products" on public.service_products;
create policy "Team reads service products" on public.service_products
  for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Owner manages service products" on public.service_products;
create policy "Owner manages service products" on public.service_products
  for all using (owner_id = auth.uid())
  with check (owner_id = auth.uid()
    and exists (select 1 from public.services s where s.id = service_id and s.user_id = auth.uid())
    and exists (select 1 from public.inventory_items i where i.id = item_id and i.user_id = auth.uid()));
grant select, insert, update, delete on public.service_products to authenticated, service_role;

-- One atomic stock movement. p_delta for in/out, or p_set_to for a stock count.
create or replace function public.adjust_stock(p_item uuid, p_kind text, p_delta numeric, p_set_to numeric default null, p_note text default null)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_item inventory_items%rowtype;
  v_new numeric;
  v_change numeric;
  v_role text;
  v_who text;
begin
  select * into v_item from inventory_items where id = p_item for update;
  if v_item.id is null or v_item.user_id is distinct from v_owner then raise exception 'NOT_ALLOWED'; end if;
  -- owners and managers manage stock (same rule as before)
  if auth.uid() <> v_owner then
    select role into v_role from salon_members where member_user_id = auth.uid() and owner_id = v_owner and status = 'active';
    if coalesce(v_role, '') not in ('manager', 'regional_manager') then raise exception 'NOT_ALLOWED'; end if;
  end if;
  if p_kind not in ('received', 'used', 'sold', 'damaged', 'count') then raise exception 'BAD_KIND'; end if;

  if p_kind = 'count' then
    if p_set_to is null or p_set_to < 0 then raise exception 'BAD_QUANTITY'; end if;
    v_new := p_set_to;
  else
    if p_delta is null or p_delta = 0 then raise exception 'BAD_QUANTITY'; end if;
    v_new := greatest(0, coalesce(v_item.quantity, 0) + case when p_kind = 'received' then abs(p_delta) else -abs(p_delta) end);
  end if;
  v_change := v_new - coalesce(v_item.quantity, 0);

  update inventory_items set quantity = v_new where id = p_item;
  select coalesce(display_name, email) into v_who from salon_members where member_user_id = auth.uid() and owner_id = v_owner limit 1;
  insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after)
  values (v_owner, p_item, v_change,
          coalesce(nullif(trim(p_note), ''), case p_kind when 'received' then 'Stock received' when 'used' then 'Used in salon' when 'sold' then 'Sold to client' when 'damaged' then 'Damaged / expired' else 'Stock count' end),
          coalesce(v_who, 'Owner'), p_kind, v_new);
  return v_new;
end;
$$;
revoke all on function public.adjust_stock(uuid, text, numeric, numeric, text) from public, anon;
grant execute on function public.adjust_stock(uuid, text, numeric, numeric, text) to authenticated;

-- Automatic deduction when a service is sold at checkout
create or replace function public.consume_service_products()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  v_new numeric;
begin
  for r in
    select sp.item_id, sp.quantity, s.name as service_name
      from service_products sp join services s on s.id = sp.service_id
     where sp.service_id = new.service_id and sp.owner_id = new.user_id
  loop
    update inventory_items set quantity = greatest(0, coalesce(quantity, 0) - r.quantity)
     where id = r.item_id and user_id = new.user_id
     returning quantity into v_new;
    if found then
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, walk_in_id)
      values (new.user_id, r.item_id, -r.quantity, 'Used for ' || r.service_name, 'Automatic', 'service', v_new, new.walk_in_id);
    end if;
  end loop;
  return new;
end;
$$;
drop trigger if exists trg_consume_service_products on public.walk_in_services;
create trigger trg_consume_service_products after insert on public.walk_in_services
  for each row execute function public.consume_service_products();

-- ─── 4. Memberships & packages ──────────────────────────────────────────────
alter table public.client_packages add column if not exists amount_paid numeric;
alter table public.membership_transactions alter column membership_id drop not null;
alter table public.membership_transactions add column if not exists client_package_id uuid references public.client_packages(id) on delete cascade;
alter table public.membership_transactions drop constraint if exists membership_transactions_type_check;
alter table public.membership_transactions add constraint membership_transactions_type_check
  check (type in ('payment', 'service_redemption', 'balance_credit', 'renewal'));

-- Renew a membership: record the payment, refill the allowance (or top up the
-- prepaid balance) and move the next renewal date forward one period.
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

-- Packages past their expiry date are no longer active
update public.client_packages set status = 'expired' where status = 'active' and expiry_date < current_date;

-- ─── 5. Expenses ────────────────────────────────────────────────────────────
-- The old check only allowed 7 fixed categories, so custom categories could never be saved.
alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses alter column approval_status set default 'approved';
alter table public.expenses add column if not exists recurring_source_id uuid references public.expenses(id) on delete set null;
alter table public.expenses add column if not exists payment_method text;

-- ─── 6. Checkout client lookup ──────────────────────────────────────────────
-- Finds a client by phone however it was typed ("0300 1234567", "+92 300 1234567",
-- "3001234567"…) so checkout picks up their name, loyalty, memberships and packages.
create or replace function public.client_lookup(p_phone text)
returns json
language sql stable
set search_path = public
as $$
  with o as (select public.get_effective_owner_id() as id), k as (select public.phone_key(p_phone) as v)
  select case when (select v from k) is null or length((select v from k)) < 7 then null else json_build_object(
    'key', (select v from k),
    'client', (select json_build_object('name', c.name, 'phone', c.phone, 'loyalty_balance', coalesce(c.loyalty_balance, 0))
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

-- Payment methods come from each salon's settings, not a fixed list
alter table public.walk_ins drop constraint if exists walk_ins_payment_method_check;
alter table public.walk_ins add constraint walk_ins_payment_method_check
  check (payment_method is null or payment_method ~ '^[a-z0-9_]{2,40}$');

-- Member discounts applied automatically at checkout are recorded as 'membership'
alter table public.walk_ins drop constraint if exists walk_ins_discount_reason_check;
alter table public.walk_ins add constraint walk_ins_discount_reason_check
  check (discount_reason is null or discount_reason in ('loyalty', 'promo', 'staff_discount', 'birthday', 'other', 'membership'));
