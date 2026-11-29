-- ============================================================================
-- SnipForce 2026-11-30
--   1. Staff who don't take appointments (cashiers, managers, admin): attendance
--      and payroll yes; booking, checkout assignment and plan staff limits no
--   2. Payroll rules the owner controls (absent / half day / leave / holiday)
--   3. Stylist levels with a price per level (Junior / Senior …), optional
--   4. Service customizations: questions with price and duration changes
--   5. Online booking prices and times follow levels and customizations;
--      every booking stores the price agreed with the client
--   6. Sales report uses the price actually charged per service
--   7. P&L: legacy stock without a recorded cost uses the item's cost; owner can
--      choose to count stock when it's used/sold (default) or when it's bought
--   8. insights_facts(): the numbers behind Business Insights
-- Safe to run more than once. Nothing changes for salons that don't turn these on.
-- ============================================================================

-- ─── 1. Service vs non-service staff ────────────────────────────────────────
alter table public.staff add column if not exists provides_services boolean not null default true;

-- Plan staff limits count people who take appointments only
create or replace function public.enforce_staff_limit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_limit int;
  v_count int;
begin
  if public.is_service_role() then return new; end if;
  if not coalesce(new.is_active, true) or not coalesce(new.provides_services, true) then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.is_active, true) and coalesce(old.provides_services, true) then return new; end if;
  select max_staff into v_limit from public.profiles where id = new.user_id;
  if v_limit is null then return new; end if;
  select count(*) into v_count from public.staff
   where user_id = new.user_id and is_active and provides_services and id <> new.id;
  if v_count >= v_limit then
    raise exception 'Your plan allows % active staff member(s) who take appointments. Upgrade your plan to add more.', v_limit
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_enforce_staff_limit on public.staff;
create trigger trg_enforce_staff_limit
  before insert or update of is_active, provides_services on public.staff
  for each row execute function public.enforce_staff_limit();

-- ─── 2. Payroll rules ───────────────────────────────────────────────────────
-- {"day_basis":"working_days"|"calendar_days","absent":"deduct"|"none","half_day":"deduct_half"|"none",
--  "leave":"paid"|"unpaid"|"allowance","holiday":"paid"|"unpaid","unmarked":"paid"|"absent"}
alter table public.profiles add column if not exists payroll_policy jsonb not null default '{}'::jsonb;
alter table public.payroll_entries add column if not exists deduction_breakdown jsonb;

-- ─── 3. Stylist levels ──────────────────────────────────────────────────────
alter table public.profiles add column if not exists level_pricing_enabled boolean not null default false;

create table if not exists public.staff_levels (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users(id) on delete cascade,
  name       text not null check (length(btrim(name)) between 1 and 40),
  sort       int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists staff_levels_owner_name on public.staff_levels (owner_id, lower(name));

alter table public.staff add column if not exists level_id uuid references public.staff_levels(id) on delete set null;

create table if not exists public.service_level_prices (
  service_id uuid not null references public.services(id) on delete cascade,
  level_id   uuid not null references public.staff_levels(id) on delete cascade,
  owner_id   uuid not null references auth.users(id) on delete cascade,
  price      numeric(12,2) not null check (price >= 0),
  primary key (service_id, level_id)
);

-- ─── 4. Service customizations ──────────────────────────────────────────────
create table if not exists public.service_questions (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  label      text not null check (length(btrim(label)) between 2 and 160),
  kind       text not null default 'single' check (kind in ('single', 'multi')),
  required   boolean not null default true,
  sort       int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists service_questions_service on public.service_questions (service_id);

create table if not exists public.service_question_choices (
  id             uuid primary key default gen_random_uuid(),
  question_id    uuid not null references public.service_questions(id) on delete cascade,
  owner_id       uuid not null references auth.users(id) on delete cascade,
  label          text not null check (length(btrim(label)) between 1 and 120),
  price_delta    numeric(12,2) not null default 0,
  duration_delta int not null default 0 check (duration_delta between -240 and 480),
  sort           int not null default 0
);
create index if not exists service_question_choices_q on public.service_question_choices (question_id);

-- ─── RLS: everyone on the team reads; owner, managers and Services-page users edit ──
do $$
declare t text;
begin
  foreach t in array array['staff_levels', 'service_level_prices', 'service_questions', 'service_question_choices'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Team reads" on public.%I', t);
    execute format('drop policy if exists "Editors manage" on public.%I', t);
    execute format('create policy "Team reads" on public.%I for select using (owner_id = public.get_effective_owner_id())', t);
    execute format($p$create policy "Editors manage" on public.%I for all
      using (owner_id = public.get_effective_owner_id()
             and (auth.uid() = owner_id or public.member_can(owner_id, 'services') or public.member_is_manager(owner_id)))
      with check (owner_id = public.get_effective_owner_id()
             and (auth.uid() = owner_id or public.member_can(owner_id, 'services') or public.member_is_manager(owner_id)))$p$, t);
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
  end loop;
end $$;

-- children must point at the same business
create or replace function public.check_pricing_refs()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'service_level_prices' then
    if not exists (select 1 from services where id = new.service_id and user_id = new.owner_id)
       or not exists (select 1 from staff_levels where id = new.level_id and owner_id = new.owner_id) then
      raise exception 'INVALID_REFERENCE';
    end if;
  elsif tg_table_name = 'service_questions' then
    if not exists (select 1 from services where id = new.service_id and user_id = new.owner_id) then raise exception 'INVALID_REFERENCE'; end if;
  elsif tg_table_name = 'service_question_choices' then
    if not exists (select 1 from service_questions where id = new.question_id and owner_id = new.owner_id) then raise exception 'INVALID_REFERENCE'; end if;
  end if;
  return new;
end $$;
drop trigger if exists trg_check_refs on public.service_level_prices;
create trigger trg_check_refs before insert or update on public.service_level_prices for each row execute function public.check_pricing_refs();
drop trigger if exists trg_check_refs on public.service_questions;
create trigger trg_check_refs before insert or update on public.service_questions for each row execute function public.check_pricing_refs();
drop trigger if exists trg_check_refs on public.service_question_choices;
create trigger trg_check_refs before insert or update on public.service_question_choices for each row execute function public.check_pricing_refs();

-- staff.level_id must be one of the business's own levels
create or replace function public.check_staff_level()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.level_id is not null and not exists (select 1 from staff_levels where id = new.level_id and owner_id = new.user_id) then
    raise exception 'INVALID_LEVEL';
  end if;
  return new;
end $$;
drop trigger if exists trg_check_staff_level on public.staff;
create trigger trg_check_staff_level before insert or update of level_id on public.staff for each row execute function public.check_staff_level();

-- ─── 5. Prices actually agreed / charged ────────────────────────────────────
alter table public.appointments add column if not exists customizations jsonb;
alter table public.appointment_services add column if not exists price numeric(12,2);
alter table public.appointment_services add column if not exists options jsonb;
alter table public.walk_in_services add column if not exists price numeric(12,2);
alter table public.walk_in_services add column if not exists options jsonb;

-- Price of one service with a given staff member (level price when turned on)
create or replace function public.service_unit_price(p_owner uuid, p_service uuid, p_staff uuid)
returns numeric
language sql stable security definer
set search_path = public
as $$
  select coalesce(
    (select lp.price from service_level_prices lp
       join staff st on st.level_id = lp.level_id and st.id = p_staff and st.user_id = p_owner
       join profiles p on p.id = p_owner and p.level_pricing_enabled
      where lp.service_id = p_service),
    (select coalesce(s.price, 0) from services s where s.id = p_service and s.user_id = p_owner),
    0)
$$;

-- Validate answers for one service: {questionId: [choiceId, …]} → price/duration change + summary
create or replace function public.service_options_quote(p_owner uuid, p_service uuid, p_answers jsonb)
returns table (price_delta numeric, duration_delta int, summary jsonb, missing_required boolean)
language plpgsql stable security definer
set search_path = public
as $$
declare
  q record;
  v_ids uuid[];
  v_price numeric := 0;
  v_dur int := 0;
  v_sum jsonb := '[]'::jsonb;
  v_missing boolean := false;
  c record;
begin
  for q in select * from service_questions where service_id = p_service and owner_id = p_owner order by sort, created_at loop
    v_ids := array(select (x)::uuid from jsonb_array_elements_text(coalesce(p_answers -> q.id::text, '[]'::jsonb)) x
                    where x ~ '^[0-9a-f-]{36}$');
    if q.kind = 'single' and coalesce(array_length(v_ids, 1), 0) > 1 then v_ids := v_ids[1:1]; end if;
    -- only this question's own choices count (anything else sent is ignored)
    v_ids := array(select id from service_question_choices where question_id = q.id and id = any(v_ids));
    if coalesce(array_length(v_ids, 1), 0) = 0 then
      if q.required then v_missing := true; end if;
      continue;
    end if;
    for c in select * from service_question_choices where question_id = q.id and id = any(v_ids) order by sort loop
      v_price := v_price + c.price_delta;
      v_dur := v_dur + c.duration_delta;
      v_sum := v_sum || jsonb_build_object('question', q.label, 'answer', c.label, 'price_delta', c.price_delta, 'duration_delta', c.duration_delta);
    end loop;
  end loop;
  return query select v_price, v_dur, v_sum, v_missing;
end;
$$;
revoke all on function public.service_unit_price(uuid, uuid, uuid) from public, anon;
revoke all on function public.service_options_quote(uuid, uuid, jsonb) from public, anon;
grant execute on function public.service_unit_price(uuid, uuid, uuid) to authenticated, service_role;
grant execute on function public.service_options_quote(uuid, uuid, jsonb) to authenticated, service_role;

-- ─── Online booking: page data ──────────────────────────────────────────────
create or replace function public.booking_page(p_slug text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v jsonb;
begin
  if v_owner is null then return null; end if;
  select jsonb_build_object(
    'business', jsonb_build_object(
      'name', coalesce(p.salon_name, 'Book an appointment'),
      'logo', p.salon_logo_url,
      'color', p.salon_primary_color,
      'currency', coalesce(p.salon_currency, 'USD'),
      'locale', coalesce(p.locale, 'en-US'),
      'timezone', coalesce(p.salon_timezone, 'UTC'),
      'time_format', coalesce(p.time_format, '12h'),
      'week_starts_on', coalesce(p.week_starts_on, 1),
      'phone', p.salon_phone,
      'address', p.salon_address,
      'note', p.booking_note,
      'auto_confirm', p.booking_auto_confirm,
      'require_email', p.booking_require_email,
      'max_days', p.booking_max_days,
      'today', (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date,
      'level_pricing', p.level_pricing_enabled
    ),
    'branches', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'address', b.address) order by b.created_at)
                            from public.branches b where b.user_id = v_owner), '[]'::jsonb),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'duration', coalesce(s.duration, 30), 'price', coalesce(s.price, 0)) order by s.name)
                            from public.services s where s.user_id = v_owner and s.online_bookable), '[]'::jsonb),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation,
                                                           'level_id', case when p.level_pricing_enabled then st.level_id end,
                                                           'level', case when p.level_pricing_enabled then (select l.name from public.staff_levels l where l.id = st.level_id) end)
                                         order by st.name)
                         from public.staff st where st.user_id = v_owner and coalesce(st.is_active, true) and st.online_bookable and st.provides_services), '[]'::jsonb),
    'level_prices', case when p.level_pricing_enabled then coalesce((select jsonb_agg(jsonb_build_object('service_id', lp.service_id, 'level_id', lp.level_id, 'price', lp.price))
                         from public.service_level_prices lp where lp.owner_id = v_owner), '[]'::jsonb) else '[]'::jsonb end,
    'questions', coalesce((select jsonb_agg(jsonb_build_object(
                             'id', q.id, 'service_id', q.service_id, 'label', q.label, 'kind', q.kind, 'required', q.required,
                             'choices', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label, 'price_delta', c.price_delta, 'duration_delta', c.duration_delta) order by c.sort, c.label)
                                                    from public.service_question_choices c where c.question_id = q.id), '[]'::jsonb))
                             order by q.sort, q.created_at)
                           from public.service_questions q where q.owner_id = v_owner), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('branch_id', h.branch_id, 'weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'), 'closes', to_char(h.closes, 'HH24:MI')) order by h.weekday)
                         from public.business_hours h where h.owner_id = v_owner), '[]'::jsonb)
  ) into v
  from public.profiles p where p.id = v_owner;
  return v;
end;
$$;

-- ─── Online booking: free slots (staff hours + time off from the calendar update;
--     customizations can make a visit longer; non-service staff never offered) ──
drop function if exists public.booking_slots(text, uuid, uuid[], uuid, date);
create or replace function public.booking_slots(
  p_slug text,
  p_branch_id uuid,
  p_service_ids uuid[],
  p_staff_id uuid,
  p_date date,
  p_extra_minutes int default 0
)
returns table (slot time, staff_id uuid)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v_tz text;
  v_now_local timestamp;
  v_earliest timestamp;
  v_lead int; v_max int; v_step int;
  v_duration int;
  v_dow int := extract(dow from p_date)::int;
  v_use_branch_hours boolean;
  v_count int;
begin
  if v_owner is null or p_date is null or coalesce(array_length(p_service_ids, 1), 0) = 0 then return; end if;

  select coalesce(salon_timezone, 'UTC'), booking_lead_minutes, booking_max_days, booking_slot_minutes
    into v_tz, v_lead, v_max, v_step
    from public.profiles where id = v_owner;

  v_now_local := now() at time zone v_tz;
  v_earliest  := v_now_local + make_interval(mins => v_lead);
  if p_date < v_now_local::date or p_date > v_now_local::date + v_max then return; end if;

  if p_branch_id is not null and not exists (select 1 from public.branches b where b.id = p_branch_id and b.user_id = v_owner) then return; end if;

  select sum(coalesce(s.duration, 30)), count(*) into v_duration, v_count
    from public.services s where s.id = any(p_service_ids) and s.user_id = v_owner and s.online_bookable;
  if v_duration is null or v_count <> (select count(distinct x) from unnest(p_service_ids) x) then return; end if;
  v_duration := greatest(5, v_duration + least(greatest(coalesce(p_extra_minutes, 0), -240), 480));

  v_use_branch_hours := p_branch_id is not null and exists (
    select 1 from public.business_hours h where h.owner_id = v_owner and h.branch_id = p_branch_id);

  return query
  with hours as (
    select h.opens, h.closes from public.business_hours h
     where h.owner_id = v_owner and h.weekday = v_dow
       and ((v_use_branch_hours and h.branch_id = p_branch_id) or (not v_use_branch_hours and h.branch_id is null))
  ),
  candidates as (
    select st.id,
           -- staff with their own schedule use it (no row today = day off); otherwise business hours
           exists (select 1 from public.staff_hours sh where sh.staff_id = st.id) as has_schedule,
           (select sh.starts from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_start,
           (select sh.ends   from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_end
      from public.staff st
     where st.user_id = v_owner and coalesce(st.is_active, true) and st.online_bookable and st.provides_services
       and (p_staff_id is null or st.id = p_staff_id)
  ),
  starts as (
    select (h.opens + make_interval(mins => m))::time as t
      from hours h,
           generate_series(0, (extract(epoch from (h.closes - h.opens)) / 60)::int - v_duration, v_step) m
  ),
  busy as (
    select a.staff_id as sid, a.appointment_time as s,
           case when a.appointment_time + make_interval(mins => public.appointment_duration_min(a.id)) < a.appointment_time
                then '23:59:59'::time
                else a.appointment_time + make_interval(mins => public.appointment_duration_min(a.id)) end as e
      from public.appointments a
     where a.user_id = v_owner and a.appointment_date = p_date
       and a.staff_id in (select id from candidates)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
    union all
    -- time off: for that person, or for everyone (optionally only this location)
    select c.id, b.starts, b.ends
      from public.blocked_times b
      join candidates c on (b.staff_id = c.id or b.staff_id is null)
     where b.owner_id = v_owner and b.block_date = p_date
       and (b.branch_id is null or b.branch_id = p_branch_id)
  ),
  load as (
    select c.id, (select count(*) from busy b where b.sid = c.id) as n from candidates c
  ),
  free as (
    select st.t, c.id as sid, l.n
      from starts st cross join candidates c join load l on l.id = c.id
     where (p_date + st.t) >= v_earliest
       and (not c.has_schedule or (c.w_start is not null and st.t >= c.w_start and st.t + make_interval(mins => v_duration) <= c.w_end))
       and not exists (
         select 1 from busy b
          where b.sid = c.id
            and b.s < st.t + make_interval(mins => v_duration)
            and b.e > st.t
       )
  )
  select distinct on (f.t) f.t, f.sid
    from free f
   order by f.t, f.n, f.sid;
end;
$$;

-- ─── Online booking: create (price and duration worked out on the server) ───
drop function if exists public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text);
create or replace function public.booking_create(
  p_slug text,
  p_branch_id uuid,
  p_service_ids uuid[],
  p_staff_id uuid,
  p_date date,
  p_time time,
  p_name text,
  p_phone text,
  p_email text,
  p_notes text,
  p_answers jsonb default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v_staff uuid;
  v_auto boolean; v_req_email boolean;
  v_status text;
  v_id uuid;
  v_name text := btrim(coalesce(p_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_staff_name text;
  v_services text;
  v_sid uuid;
  v_q record;
  v_extra int := 0;
  v_base_dur int;
  v_total numeric := 0;
  v_unit numeric;
  v_custom jsonb := '[]'::jsonb;
  v_opts jsonb := '{}'::jsonb;
  v_opt_price jsonb := '{}'::jsonb;
begin
  if v_owner is null then raise exception 'BOOKING_UNAVAILABLE' using errcode = 'P0001'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'INVALID_NAME' using errcode = 'P0001'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 6 or length(v_phone) > 30 then raise exception 'INVALID_PHONE' using errcode = 'P0001'; end if;
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'INVALID_EMAIL' using errcode = 'P0001'; end if;

  select booking_auto_confirm, booking_require_email into v_auto, v_req_email from public.profiles where id = v_owner;
  if v_req_email and v_email is null then raise exception 'EMAIL_REQUIRED' using errcode = 'P0001'; end if;

  -- customizations: validate answers for every service, add up extra time
  foreach v_sid in array (select array_agg(distinct x) from unnest(p_service_ids) x) loop
    select * into v_q from public.service_options_quote(v_owner, v_sid, coalesce(p_answers -> v_sid::text, '{}'::jsonb));
    if v_q.missing_required then raise exception 'OPTIONS_REQUIRED' using errcode = 'P0001'; end if;
    v_extra := v_extra + v_q.duration_delta;
    v_opts := v_opts || jsonb_build_object(v_sid::text, v_q.summary);
    v_opt_price := v_opt_price || jsonb_build_object(v_sid::text, v_q.price_delta);
    select v_custom || coalesce((select jsonb_agg(x || jsonb_build_object('service_id', v_sid)) from jsonb_array_elements(v_q.summary) x), '[]'::jsonb)
      into v_custom;
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || p_date::text, 0));

  if (select count(*) from public.appointments a
       where a.user_id = v_owner and a.source = 'online'
         and regexp_replace(coalesce(a.client_phone, ''), '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')
         and a.appointment_date >= (now() at time zone 'UTC')::date - 1
         and coalesce(a.status, 'pending') in ('pending', 'confirmed')) >= 3 then
    raise exception 'TOO_MANY_BOOKINGS' using errcode = 'P0001';
  end if;
  if (select count(*) from public.appointments a
       where a.user_id = v_owner and a.source = 'online' and a.created_at > now() - interval '1 hour') >= 40 then
    raise exception 'RATE_LIMITED' using errcode = 'P0001';
  end if;

  select s.staff_id into v_staff
    from public.booking_slots(p_slug, p_branch_id, p_service_ids, p_staff_id, p_date, v_extra) s
   where s.slot = p_time
   limit 1;
  if v_staff is null then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;

  v_status := case when v_auto then 'confirmed' else 'pending' end;
  select coalesce(sum(coalesce(s.duration, 30)), 30) into v_base_dur from public.services s, unnest(p_service_ids) x where s.id = x;

  -- price per service: level price for the person doing it (if turned on) + chosen options
  foreach v_sid in array p_service_ids loop
    v_total := v_total + public.service_unit_price(v_owner, v_sid, v_staff) + coalesce((v_opt_price ->> v_sid::text)::numeric, 0);
  end loop;

  insert into public.appointments (user_id, client_name, client_phone, client_email, branch_id, staff_id, service_id,
                                   appointment_date, appointment_time, status, notes, source,
                                   total_amount, duration_override, customizations)
  values (v_owner, v_name, v_phone, v_email, p_branch_id, v_staff, p_service_ids[1],
          p_date, p_time, v_status, nullif(left(btrim(coalesce(p_notes, '')), 1000), ''), 'online',
          v_total, case when v_extra <> 0 then greatest(5, v_base_dur + v_extra) end,
          case when jsonb_array_length(v_custom) > 0 then v_custom end)
  returning id into v_id;

  insert into public.appointment_services (appointment_id, service_id, user_id, price, options)
  select v_id, sid, v_owner,
         public.service_unit_price(v_owner, sid, v_staff) + coalesce((v_opt_price ->> sid::text)::numeric, 0),
         nullif(v_opts -> sid::text, '[]'::jsonb)
    from unnest(p_service_ids) sid;

  if not exists (select 1 from public.clients c where c.user_id = v_owner
                   and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')) then
    insert into public.clients (user_id, name, phone, email) values (v_owner, v_name, v_phone, v_email)
    on conflict do nothing;
  end if;

  select st.name into v_staff_name from public.staff st where st.id = v_staff;
  select string_agg(s.name, ', ' order by s.name) into v_services from public.services s where s.id = any(p_service_ids);

  insert into public.notifications (user_id, type, title, message, link)
  values (v_owner, 'new_appointment',
          case when v_auto then 'New online booking' else 'Online booking to confirm' end,
          v_name || ' booked ' || v_services || ' with ' || coalesce(v_staff_name, 'your team') || ' on ' ||
            to_char(p_date, 'Dy DD Mon') || ' at ' || to_char(p_time, 'HH24:MI'),
          '/appointments');

  return jsonb_build_object(
    'id', v_id, 'status', v_status, 'staff_name', v_staff_name, 'services', v_services,
    'date', p_date, 'time', to_char(p_time, 'HH24:MI'), 'owner_id', v_owner,
    'total', v_total, 'customizations', v_custom
  );
end;
$$;

revoke all on function public.booking_page(text) from public;
revoke all on function public.booking_slots(text, uuid, uuid[], uuid, date, int) from public;
revoke all on function public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text, jsonb) from public;
grant execute on function public.booking_page(text) to anon, authenticated, service_role;
grant execute on function public.booking_slots(text, uuid, uuid[], uuid, date, int) to anon, authenticated, service_role;
grant execute on function public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text, jsonb) to anon, authenticated, service_role;

-- ─── 6. Sales report: price actually charged per service line ──────────────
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
    'tax', (select coalesce(sum(tax_amount), 0) from paid),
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
    'by_method', coalesce((select json_agg(x order by x.amount desc) from (
        select coalesce(payment_method, 'other') as method, round(sum(total), 2) as amount, count(*)::int as n from paid group by 1) x), '[]'::json)
  ) into v_out;
  return v_out;
end;
$$;

-- ─── 7. P&L: cost fallback for older stock, choice of stock cost basis ─────
alter table public.profiles add column if not exists pnl_stock_basis text not null default 'usage';
alter table public.profiles drop constraint if exists profiles_pnl_stock_basis_check;
alter table public.profiles add constraint profiles_pnl_stock_basis_check check (pnl_stock_basis in ('usage', 'purchase'));

drop function if exists public.pnl_report(date, date, uuid);
create or replace function public.pnl_report(p_from date, p_to date, p_branch uuid default null, p_basis text default null)
returns json
language plpgsql stable
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_basis text;
  v_sales json;
  v_cogs_service numeric; v_cogs_sold numeric; v_cogs_used numeric; v_writeoffs numeric;
  v_purchases numeric; v_stock_value numeric; v_stock_exp numeric;
  v_exp json; v_exp_total numeric; v_payroll numeric; v_revenue numeric;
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
     and (a.created_at at time zone v_tz)::date between p_from and p_to
     and (p_branch is null or w.branch_id = p_branch);

  select coalesce(sum(greatest(coalesce(quantity, 0), 0) * coalesce(cost_price, 0)), 0) into v_stock_value
    from inventory_items where user_id = v_owner;

  -- stock purchases paid for (Expenses → Stock purchases)
  select coalesce(sum(amount), 0) into v_stock_exp from expenses
   where user_id = v_owner and expense_date between p_from and p_to
     and coalesce(approval_status, 'approved') = 'approved' and category = 'inventory'
     and (p_branch is null or branch_id = p_branch);

  -- operating expenses; stock purchases join them only on the "when bought" basis
  select coalesce(json_agg(x order by x.amount desc), '[]'::json), coalesce(sum(x.amount), 0) into v_exp, v_exp_total from (
    select category, round(sum(amount), 2) as amount, count(*)::int as n
      from expenses
     where user_id = v_owner
       and expense_date between p_from and p_to
       and coalesce(approval_status, 'approved') = 'approved'
       and (category <> 'inventory' or v_basis = 'purchase')
       and (p_branch is null or branch_id = p_branch)
     group by category) x;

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

  select coalesce(sum(total_payable), 0) into v_payroll from payroll_entries
   where user_id = v_owner and p_branch is null
     and month between date_trunc('month', p_from)::date and p_to;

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
    'pending_expenses', (select count(*) from expenses where user_id = v_owner and expense_date between p_from and p_to
                           and approval_status = 'pending' and (p_branch is null or branch_id = p_branch))
  );
end;
$$;
grant execute on function public.pnl_report(date, date, uuid, text) to authenticated;

-- ─── 8. Business Insights: the facts behind each insight ───────────────────
create or replace function public.insights_facts(p_from date, p_to date, p_branch uuid default null)
returns json
language plpgsql stable security definer
set search_path = public
as $$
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
     where a.user_id = v_owner and a.appointment_date between p_from and p_to
       and (p_branch is null or a.branch_id = p_branch)
  ),
  appts8 as (   -- last 8 weeks, for weekday patterns
    select a.appointment_date from appointments a
     where a.user_id = v_owner and a.appointment_date between p_to - 55 and p_to
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_branch is null or a.branch_id = p_branch)
  ),
  sales as (
    select w.*, (w.created_at at time zone v_tz)::date as d from walk_ins w
     where w.user_id = v_owner and w.payment_status = 'paid'
       and (p_branch is null or w.branch_id = p_branch)
  ),
  visits as (   -- one row per client per visit day, all time (for new vs returning / lapsed)
    select public.phone_key(client_phone) as k, d from sales where public.phone_key(client_phone) <> ''
    union
    select public.phone_key(a.client_phone), a.appointment_date from appointments a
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
    'open_weekdays', coalesce((select json_agg(distinct h.weekday) from business_hours h where h.owner_id = v_owner), '[]'::json),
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
               and (a.created_at at time zone v_tz)::date between p_to - 59 and p_to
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
$$;
revoke all on function public.insights_facts(date, date, uuid) from public, anon;
grant execute on function public.insights_facts(date, date, uuid) to authenticated;
