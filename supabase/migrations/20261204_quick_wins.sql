-- ════════════════════════════════════════════════════════════════════════════
-- 4 Dec 2026 — Quick wins
--   1. Processing & buffer time on services (online booking, conflicts, calendar)
--   2. "Arrived" and "In service" appointment statuses
--   3. Service categories and descriptions
--   4. Tips at checkout (not revenue; paid out through payroll)
--   5. Client "manage my booking" link (confirm / cancel / reschedule)
--   6. Waitlist (staff + online)
--   7. In-store gift cards (balance is a liability until used)
--   8. Demo data (load / clear)
-- Safe to run more than once. Run after 20261130_insights_staff_pricing.sql.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Processing & buffer time ────────────────────────────────────────────
-- A service of `duration` minutes: the stylist is free for `processing_minutes` that end
-- `finishing_minutes` before the end (e.g. colour: 45 apply, 45 processing, 30 finish).
-- Buffers block the stylist before / after (room reset, cleaning).
alter table public.services add column if not exists processing_minutes int not null default 0;
alter table public.services add column if not exists finishing_minutes  int not null default 0;
alter table public.services add column if not exists buffer_before      int not null default 0;
alter table public.services add column if not exists buffer_after       int not null default 0;
do $$ begin
  alter table public.services add constraint services_timing_check check (
    processing_minutes between 0 and 600 and finishing_minutes between 0 and 600
    and buffer_before between 0 and 120 and buffer_after between 0 and 120
    and (processing_minutes = 0 or processing_minutes + finishing_minutes <= coalesce(duration, 30) - 5));
exception when duplicate_object then null; end $$;

-- Minutes (relative to the start) when the stylist is busy, for services done one after another.
-- p_total = the appointment's actual length when it differs (custom length or option time).
create or replace function public.timing_segments(p_service_ids uuid[], p_total int default null)
returns table (s int, e int)
language plpgsql stable security definer
set search_path = public
as $$
declare
  r record;
  t int := 0;
  first_before int := null;
  last_after int := 0;
  segs int[][] := '{}';
  total int;
  i int;
begin
  for r in
    select coalesce(sv.duration, 30) as d, sv.processing_minutes as p, sv.finishing_minutes as f, sv.buffer_before as bb, sv.buffer_after as ba
      from unnest(p_service_ids) with ordinality as x(id, n)
      join public.services sv on sv.id = x.id
     order by x.n
  loop
    if first_before is null then first_before := r.bb; end if;
    last_after := r.ba;
    if r.p > 0 and r.p + r.f <= r.d - 5 then
      segs := segs || array[[t, t + r.d - r.p - r.f]];
      if r.f > 0 then segs := segs || array[[t + r.d - r.f, t + r.d]]; end if;
    else
      segs := segs || array[[t, t + r.d]];
    end if;
    t := t + r.d;
  end loop;
  if t = 0 then return; end if;
  total := greatest(5, coalesce(nullif(p_total, 0), t));
  if total > t then segs := segs || array[[t, total]]; end if;
  for i in 1 .. coalesce(array_length(segs, 1), 0) loop
    if segs[i][1] < total then
      s := segs[i][1]; e := least(segs[i][2], total); return next;
    end if;
  end loop;
  if coalesce(first_before, 0) > 0 then s := -first_before; e := 0; return next; end if;
  if last_after > 0 then s := total; e := total + last_after; return next; end if;
end;
$$;

-- The busy segments of an existing appointment, in minutes after midnight.
create or replace function public.appointment_segments(p_appt uuid)
returns table (s int, e int)
language sql stable security definer
set search_path = public
as $$
  with a as (
    select ap.id, ap.service_id, ap.duration_override,
           (extract(hour from ap.appointment_time) * 60 + extract(minute from ap.appointment_time))::int as m0
      from public.appointments ap where ap.id = p_appt
  ),
  ids as (
    select coalesce(
      (select array_agg(x.service_id order by x.ctid) from public.appointment_services x where x.appointment_id = a.id),
      case when a.service_id is not null then array[a.service_id] end) as arr,
      a.m0, a.duration_override
      from a
  )
  select ids.m0 + t.s, ids.m0 + t.e
    from ids, lateral public.timing_segments(ids.arr, ids.duration_override) t
   where ids.arr is not null
  union all
  -- no services at all: the plain length
  select ids.m0, ids.m0 + public.appointment_duration_min(p_appt) from ids where ids.arr is null
$$;
revoke all on function public.timing_segments(uuid[], int) from public, anon;
revoke all on function public.appointment_segments(uuid) from public, anon;
grant execute on function public.timing_segments(uuid[], int) to authenticated, service_role;
grant execute on function public.appointment_segments(uuid) to authenticated, service_role;

-- Conflicts for the staff booking forms, now aware of processing and buffers.
drop function if exists public.appointment_conflicts(uuid, date, time, int, uuid);
drop function if exists public.appointment_conflicts(uuid, date, time, int, uuid, uuid[]);
create or replace function public.appointment_conflicts(
  p_staff_id uuid,
  p_date date,
  p_time time,
  p_duration_min int,
  p_exclude uuid default null,
  p_service_ids uuid[] default null
)
returns table (id uuid, client_name text, appointment_time time, duration_min int)
language sql stable
as $$
  with me as (
    select (extract(hour from p_time) * 60 + extract(minute from p_time))::int as m0
  ),
  pattern as (
    select me.m0 + t.s as s, me.m0 + t.e as e
      from me, lateral public.timing_segments(p_service_ids, p_duration_min) t
     where coalesce(array_length(p_service_ids, 1), 0) > 0
    union all
    select me.m0, me.m0 + greatest(5, p_duration_min) from me
     where coalesce(array_length(p_service_ids, 1), 0) = 0
  ),
  appts as (
    select a.id, a.client_name, a.appointment_time, public.appointment_duration_min(a.id) as duration_min
      from public.appointments a
     where a.staff_id = p_staff_id
       and a.appointment_date = p_date
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude is null or a.id <> p_exclude)
       and exists (
         select 1 from public.appointment_segments(a.id) b, pattern p
          where b.s < p.e and b.e > p.s)
  ),
  blocks as (
    select b.id, ('Time off' || coalesce(': ' || nullif(b.reason, ''), ''))::text as client_name, b.starts as appointment_time,
           (extract(epoch from (b.ends - b.starts)) / 60)::int as duration_min
      from public.blocked_times b
      join public.staff s on s.id = p_staff_id
     where b.owner_id = s.user_id and b.block_date = p_date
       and (b.staff_id = p_staff_id or b.staff_id is null)
       and exists (
         select 1 from pattern p
          where (extract(hour from b.starts) * 60 + extract(minute from b.starts)) < p.e
            and (extract(hour from b.ends) * 60 + extract(minute from b.ends)) > p.s)
  )
  select * from appts union all select * from blocks
   order by 3
$$;
grant execute on function public.appointment_conflicts(uuid, date, time, int, uuid, uuid[]) to authenticated;

-- Online booking slots: a time is free when none of the new booking's busy segments
-- (processing gaps excluded, buffers included) overlaps another booking's busy segments or time off.
create or replace function public.booking_slots_core(
  p_slug text,
  p_branch_id uuid,
  p_service_ids uuid[],
  p_staff_id uuid,
  p_date date,
  p_extra_minutes int,
  p_exclude uuid       -- an appointment being moved (it doesn't block itself)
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
  pattern as (
    select t.s, t.e from public.timing_segments(p_service_ids, v_duration) t
  ),
  candidates as (
    select st.id,
           exists (select 1 from public.staff_hours sh where sh.staff_id = st.id) as has_schedule,
           (select sh.starts from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_start,
           (select sh.ends   from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_end
      from public.staff st
     where st.user_id = v_owner and coalesce(st.is_active, true) and st.online_bookable and st.provides_services
       and (p_staff_id is null or st.id = p_staff_id)
  ),
  starts as (
    select (h.opens + make_interval(mins => m))::time as t,
           (extract(hour from h.opens) * 60 + extract(minute from h.opens))::int + m as tm
      from hours h,
           generate_series(0, (extract(epoch from (h.closes - h.opens)) / 60)::int - v_duration, v_step) m
  ),
  busy as (
    select a.staff_id as sid, g.s, g.e
      from public.appointments a, lateral public.appointment_segments(a.id) g
     where a.user_id = v_owner and a.appointment_date = p_date
       and a.staff_id in (select id from candidates)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude is null or a.id <> p_exclude)
    union all
    select c.id,
           (extract(hour from b.starts) * 60 + extract(minute from b.starts))::int,
           (extract(hour from b.ends) * 60 + extract(minute from b.ends))::int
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
         select 1 from busy b, pattern p
          where b.sid = c.id
            and b.s < st.tm + p.e
            and b.e > st.tm + p.s
       )
  )
  select distinct on (f.t) f.t, f.sid
    from free f
   order by f.t, f.n, f.sid;
end;
$$;
revoke all on function public.booking_slots_core(text, uuid, uuid[], uuid, date, int, uuid) from public, anon, authenticated;

create or replace function public.booking_slots(
  p_slug text,
  p_branch_id uuid,
  p_service_ids uuid[],
  p_staff_id uuid,
  p_date date,
  p_extra_minutes int default 0
)
returns table (slot time, staff_id uuid)
language sql stable security definer
set search_path = public
as $$
  select * from public.booking_slots_core(p_slug, p_branch_id, p_service_ids, p_staff_id, p_date, coalesce(p_extra_minutes, 0), null)
$$;
grant execute on function public.booking_slots(text, uuid, uuid[], uuid, date, int) to anon, authenticated, service_role;

-- ─── 2. "Arrived" and "In service" statuses ─────────────────────────────────
alter table public.appointments drop constraint if exists appointments_status_check;
alter table public.appointments add constraint appointments_status_check
  check (status in ('pending', 'confirmed', 'arrived', 'in_service', 'completed', 'cancelled', 'no_show'));
alter table public.appointments add column if not exists arrived_at timestamptz;
alter table public.appointments add column if not exists started_at timestamptz;

-- ─── 3. Service categories and descriptions ─────────────────────────────────
create table if not exists public.service_categories (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  name       text not null check (length(btrim(name)) between 1 and 60),
  sort       int  not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists service_categories_owner_name on public.service_categories (owner_id, lower(name));
alter table public.service_categories enable row level security;
drop policy if exists "Team reads categories" on public.service_categories;
create policy "Team reads categories" on public.service_categories for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Team manages categories" on public.service_categories;
create policy "Team manages categories" on public.service_categories for all
  using (owner_id = public.get_effective_owner_id()) with check (owner_id = public.get_effective_owner_id());
grant select, insert, update, delete on public.service_categories to authenticated;
grant select, insert, update, delete on public.service_categories to service_role;

alter table public.services add column if not exists category_id uuid references public.service_categories(id) on delete set null;
alter table public.services add column if not exists description text;
alter table public.services add column if not exists sort int not null default 0;
do $$ begin
  alter table public.services add constraint services_description_len check (description is null or length(description) <= 1000);
exception when duplicate_object then null; end $$;

-- a service may only use its own salon's category
create or replace function public.check_service_category()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.category_id is not null and not exists (
    select 1 from public.service_categories c where c.id = new.category_id and c.owner_id = new.user_id) then
    raise exception 'INVALID_CATEGORY';
  end if;
  return new;
end $$;
drop trigger if exists services_check_category on public.services;
create trigger services_check_category before insert or update of category_id on public.services
  for each row execute function public.check_service_category();

-- ─── 4. Tips (kept out of revenue; paid to staff through payroll) ───────────
alter table public.walk_ins add column if not exists tip_amount numeric(12,2) not null default 0;
do $$ begin
  alter table public.walk_ins add constraint walk_ins_tip_nonneg check (tip_amount >= 0);
exception when duplicate_object then null; end $$;

create table if not exists public.walk_in_tips (
  id          uuid primary key default gen_random_uuid(),
  walk_in_id  uuid not null references public.walk_ins(id) on delete cascade,
  owner_id    uuid not null references public.profiles(id) on delete cascade,
  staff_id    uuid references public.staff(id) on delete set null,
  amount      numeric(12,2) not null check (amount > 0),
  created_at  timestamptz not null default now()
);
create index if not exists walk_in_tips_owner_staff on public.walk_in_tips (owner_id, staff_id, created_at);
alter table public.walk_in_tips enable row level security;
drop policy if exists "Team reads tips" on public.walk_in_tips;
create policy "Team reads tips" on public.walk_in_tips for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Checkout adds tips" on public.walk_in_tips;
create policy "Checkout adds tips" on public.walk_in_tips for insert with check (
  owner_id = public.get_effective_owner_id()
  and exists (select 1 from public.walk_ins w where w.id = walk_in_id and w.user_id = owner_id));
drop policy if exists "Managers change tips" on public.walk_in_tips;
create policy "Managers change tips" on public.walk_in_tips for delete using (
  owner_id = public.get_effective_owner_id() and (owner_id = auth.uid() or public.member_is_manager(owner_id)));
grant select, insert, delete on public.walk_in_tips to authenticated;
grant all on public.walk_in_tips to service_role;

alter table public.payroll_entries add column if not exists tips numeric(12,2) not null default 0;

-- ─── 5. "Manage my booking" link ────────────────────────────────────────────
alter table public.appointments add column if not exists manage_token uuid default gen_random_uuid();
update public.appointments set manage_token = gen_random_uuid() where manage_token is null;
create unique index if not exists appointments_manage_token on public.appointments (manage_token);
alter table public.appointments add column if not exists client_confirmed_at timestamptz;
-- clients may cancel / reschedule online until this many hours before (null = they must call)
alter table public.profiles add column if not exists booking_change_hours int default 24;
alter table public.profiles add column if not exists booking_waitlist_enabled boolean not null default true;
do $$ begin
  alter table public.profiles add constraint profiles_booking_change_hours check (booking_change_hours is null or booking_change_hours between 0 and 720);
exception when duplicate_object then null; end $$;

-- Everything the client's "manage my booking" page needs. Anyone with the link (an unguessable token) can use it.
create or replace function public.manage_booking(p_token uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  a record; p record;
  v_ids uuid[];
  v_now timestamp; v_start timestamp;
  v_can boolean;
begin
  select * into a from public.appointments where manage_token = p_token;
  if not found then return null; end if;
  select * into p from public.profiles where id = a.user_id;
  v_ids := coalesce((select array_agg(x.service_id order by x.ctid) from public.appointment_services x where x.appointment_id = a.id),
                    case when a.service_id is not null then array[a.service_id] end, '{}');
  v_now := now() at time zone coalesce(p.salon_timezone, 'UTC');
  v_start := a.appointment_date + a.appointment_time;
  v_can := p.booking_change_hours is not null
           and coalesce(a.status, 'pending') in ('pending', 'confirmed')
           and v_start - make_interval(hours => p.booking_change_hours) > v_now;
  return jsonb_build_object(
    'business', jsonb_build_object(
      'name', coalesce(p.salon_name, 'Your salon'), 'logo', p.salon_logo_url, 'color', p.salon_primary_color,
      'phone', coalesce((select b.phone from public.branches b where b.id = a.branch_id), p.salon_phone),
      'address', coalesce((select b.address from public.branches b where b.id = a.branch_id), p.salon_address),
      'currency', coalesce(p.salon_currency, 'USD'), 'locale', coalesce(p.locale, 'en-US'),
      'time_format', coalesce(p.time_format, '12h'), 'week_starts_on', coalesce(p.week_starts_on, 1),
      'today', v_now::date, 'max_days', p.booking_max_days, 'slug', case when p.booking_enabled then p.booking_slug end,
      'change_hours', p.booking_change_hours),
    'appointment', jsonb_build_object(
      'date', a.appointment_date, 'time', to_char(a.appointment_time, 'HH24:MI'), 'status', coalesce(a.status, 'pending'),
      'client_name', a.client_name, 'confirmed_by_client', a.client_confirmed_at is not null,
      'staff', (select st.name from public.staff st where st.id = a.staff_id),
      'branch', (select b.name from public.branches b where b.id = a.branch_id),
      'services', coalesce((select string_agg(sv.name, ', ' order by x.n) from unnest(v_ids) with ordinality x(id, n) join public.services sv on sv.id = x.id), ''),
      'duration', public.appointment_duration_min(a.id),
      'total', a.total_amount),
    'can_change', v_can,
    -- rescheduling online needs the booking page on and every service bookable online
    'can_reschedule', v_can and p.booking_enabled and coalesce(array_length(v_ids, 1), 0) > 0
                      and not exists (select 1 from public.services sv where sv.id = any(v_ids) and not sv.online_bookable)
  );
end;
$$;

-- Free times for moving the booking (it doesn't block itself; same staff member when one was assigned).
create or replace function public.manage_booking_slots(p_token uuid, p_date date)
returns table (slot time, staff_id uuid)
language plpgsql stable security definer
set search_path = public
as $$
declare
  a record; v_slug text; v_ids uuid[]; v_base int;
begin
  select * into a from public.appointments where manage_token = p_token;
  if not found or coalesce(a.status, 'pending') not in ('pending', 'confirmed') then return; end if;
  select booking_slug into v_slug from public.profiles where id = a.user_id and booking_enabled;
  if v_slug is null then return; end if;
  v_ids := coalesce((select array_agg(x.service_id order by x.ctid) from public.appointment_services x where x.appointment_id = a.id),
                    case when a.service_id is not null then array[a.service_id] end);
  if v_ids is null then return; end if;
  select sum(coalesce(duration, 30)) into v_base from public.services where id = any(v_ids);
  return query select * from public.booking_slots_core(v_slug, a.branch_id, v_ids, a.staff_id, p_date,
                                                       coalesce(a.duration_override, v_base) - v_base, a.id);
end;
$$;

-- The client's actions. Returns what the emails need.
create or replace function public.manage_booking_act(p_token uuid, p_action text, p_date date default null, p_time time default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  a record; p record; info jsonb; v_staff uuid;
  v_old_date date; v_old_time time;
begin
  info := public.manage_booking(p_token);
  if info is null then raise exception 'NOT_FOUND'; end if;
  select * into a from public.appointments where manage_token = p_token for update;
  select * into p from public.profiles where id = a.user_id;
  v_old_date := a.appointment_date; v_old_time := a.appointment_time;

  if p_action = 'confirm' then
    if coalesce(a.status, 'pending') not in ('pending', 'confirmed') then raise exception 'NOT_ALLOWED'; end if;
    update public.appointments set client_confirmed_at = now() where id = a.id;

  elsif p_action = 'cancel' then
    if not (info->>'can_change')::boolean then raise exception 'TOO_LATE'; end if;
    update public.appointments
       set status = 'cancelled',
           notes = btrim(coalesce(notes, '') || E'\n' || 'Cancelled by the client online')
     where id = a.id;
    insert into public.notifications (user_id, type, title, message, link)
    values (a.user_id, 'new_appointment', 'Booking cancelled by client',
            a.client_name || ' cancelled ' || to_char(a.appointment_date, 'Dy DD Mon') || ' at ' || to_char(a.appointment_time, 'HH24:MI'), '/calendar');

  elsif p_action = 'reschedule' then
    if not (info->>'can_reschedule')::boolean then raise exception 'TOO_LATE'; end if;
    if p_date is null or p_time is null then raise exception 'SLOT_TAKEN'; end if;
    select s.staff_id into v_staff from public.manage_booking_slots(p_token, p_date) s where s.slot = p_time limit 1;
    if not found then raise exception 'SLOT_TAKEN'; end if;
    update public.appointments
       set appointment_date = p_date, appointment_time = p_time,
           staff_id = coalesce(a.staff_id, v_staff),
           reminder_sent_at = null, client_confirmed_at = null
     where id = a.id;
    insert into public.notifications (user_id, type, title, message, link)
    values (a.user_id, 'new_appointment', 'Booking moved by client',
            a.client_name || ' moved ' || to_char(v_old_date, 'Dy DD Mon') || ' ' || to_char(v_old_time, 'HH24:MI')
            || ' to ' || to_char(p_date, 'Dy DD Mon') || ' ' || to_char(p_time, 'HH24:MI'), '/calendar');
  else
    raise exception 'NOT_ALLOWED';
  end if;

  return jsonb_build_object(
    'action', p_action, 'appointment_id', a.id, 'owner_id', a.user_id,
    'client_name', a.client_name, 'client_email', a.client_email,
    'salon_name', coalesce(p.salon_name, 'Your salon'), 'salon_email', p.email, 'salon_logo', p.salon_logo_url,
    'old_date', v_old_date, 'old_time', to_char(v_old_time, 'HH24:MI'),
    'date', coalesce(p_date, v_old_date), 'time', to_char(coalesce(p_time, v_old_time), 'HH24:MI'),
    'services', info->'appointment'->>'services', 'locale', coalesce(p.locale, 'en-US'), 'time_format', coalesce(p.time_format, '12h'));
end;
$$;
revoke all on function public.manage_booking(uuid) from public;
revoke all on function public.manage_booking_slots(uuid, date) from public;
revoke all on function public.manage_booking_act(uuid, text, date, time) from public;
grant execute on function public.manage_booking(uuid) to anon, authenticated, service_role;
grant execute on function public.manage_booking_slots(uuid, date) to anon, authenticated, service_role;
grant execute on function public.manage_booking_act(uuid, text, date, time) to anon, authenticated, service_role;

-- ─── 6. Waitlist ────────────────────────────────────────────────────────────
create table if not exists public.waitlist_entries (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles(id) on delete cascade,
  branch_id      uuid references public.branches(id) on delete set null,
  client_name    text not null check (length(btrim(client_name)) between 1 and 120),
  client_phone   text not null check (length(btrim(client_phone)) between 5 and 40),
  client_email   text,
  service_ids    uuid[] not null default '{}',
  staff_id       uuid references public.staff(id) on delete set null,   -- null = anyone
  date_from      date not null,
  date_to        date not null,
  time_of_day    text not null default 'any' check (time_of_day in ('any', 'morning', 'afternoon', 'evening')),
  notes          text check (notes is null or length(notes) <= 500),
  status         text not null default 'open' check (status in ('open', 'booked', 'closed')),
  source         text not null default 'staff' check (source in ('staff', 'online')),
  appointment_id uuid references public.appointments(id) on delete set null,
  contacted_at   timestamptz,
  created_at     timestamptz not null default now(),
  check (date_to >= date_from and date_to <= date_from + 90)
);
create index if not exists waitlist_open on public.waitlist_entries (owner_id, status, date_from, date_to);
alter table public.waitlist_entries enable row level security;
drop policy if exists "Team reads waitlist" on public.waitlist_entries;
create policy "Team reads waitlist" on public.waitlist_entries for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Front desk manages waitlist" on public.waitlist_entries;
create policy "Front desk manages waitlist" on public.waitlist_entries for all
  using (owner_id = public.get_effective_owner_id()
         and (owner_id = auth.uid() or public.member_can(owner_id, 'appointments') or public.member_can(owner_id, 'calendar') or public.member_is_manager(owner_id)))
  with check (owner_id = public.get_effective_owner_id()
         and (owner_id = auth.uid() or public.member_can(owner_id, 'appointments') or public.member_can(owner_id, 'calendar') or public.member_is_manager(owner_id)));
grant select, insert, update, delete on public.waitlist_entries to authenticated;
grant all on public.waitlist_entries to service_role;

-- staff and services on an entry must belong to the same salon
create or replace function public.check_waitlist_refs()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.staff_id is not null and not exists (select 1 from public.staff s where s.id = new.staff_id and s.user_id = new.owner_id) then
    raise exception 'INVALID_REFERENCE';
  end if;
  if new.branch_id is not null and not exists (select 1 from public.branches b where b.id = new.branch_id and b.user_id = new.owner_id) then
    raise exception 'INVALID_REFERENCE';
  end if;
  if exists (select 1 from unnest(new.service_ids) x where not exists (select 1 from public.services s where s.id = x and s.user_id = new.owner_id)) then
    raise exception 'INVALID_REFERENCE';
  end if;
  return new;
end $$;
drop trigger if exists waitlist_check_refs on public.waitlist_entries;
create trigger waitlist_check_refs before insert or update on public.waitlist_entries
  for each row execute function public.check_waitlist_refs();

-- Clients join from the booking page when no time suits them.
create or replace function public.booking_waitlist_join(
  p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_id uuid,
  p_date_from date, p_date_to date, p_time_of_day text,
  p_name text, p_phone text, p_email text, p_notes text)
returns uuid
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  p record; v_today date; v_id uuid;
begin
  if v_owner is null then raise exception 'BOOKING_UNAVAILABLE'; end if;
  select * into p from public.profiles where id = v_owner;
  if not p.booking_waitlist_enabled then raise exception 'BOOKING_UNAVAILABLE'; end if;
  v_today := (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date;
  if p_date_from is null or p_date_to is null or p_date_from < v_today or p_date_to < p_date_from
     or p_date_to > v_today + coalesce(p.booking_max_days, 60) or p_date_to > p_date_from + 30 then
    raise exception 'INVALID_DATES';
  end if;
  if length(btrim(coalesce(p_name, ''))) < 2 or length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) < 7 then
    raise exception 'INVALID_DETAILS';
  end if;
  if coalesce(array_length(p_service_ids, 1), 0) = 0
     or exists (select 1 from unnest(p_service_ids) x where not exists (
          select 1 from public.services s where s.id = x and s.user_id = v_owner and s.online_bookable)) then
    raise exception 'INVALID_SERVICE';
  end if;
  if p_staff_id is not null and not exists (
       select 1 from public.staff s where s.id = p_staff_id and s.user_id = v_owner and s.online_bookable and s.provides_services and coalesce(s.is_active, true)) then
    raise exception 'INVALID_STAFF';
  end if;
  -- at most 3 open entries per phone number
  if (select count(*) from public.waitlist_entries w where w.owner_id = v_owner and w.status = 'open'
        and public.phone_key(w.client_phone) = public.phone_key(p_phone)) >= 3 then
    raise exception 'TOO_MANY';
  end if;
  insert into public.waitlist_entries (owner_id, branch_id, client_name, client_phone, client_email, service_ids, staff_id,
                                       date_from, date_to, time_of_day, notes, source)
  values (v_owner, p_branch_id, btrim(p_name), btrim(p_phone), nullif(btrim(coalesce(p_email, '')), ''), p_service_ids, p_staff_id,
          p_date_from, p_date_to, case when p_time_of_day in ('morning', 'afternoon', 'evening') then p_time_of_day else 'any' end,
          nullif(left(btrim(coalesce(p_notes, '')), 500), ''), 'online')
  returning id into v_id;
  insert into public.notifications (user_id, type, title, message, link)
  values (v_owner, 'new_appointment', 'New waitlist request',
          btrim(p_name) || ' wants ' || to_char(p_date_from, 'DD Mon') || case when p_date_to > p_date_from then '–' || to_char(p_date_to, 'DD Mon') else '' end, '/calendar?waitlist=1');
  return v_id;
end;
$$;
revoke all on function public.booking_waitlist_join(text, uuid, uuid[], uuid, date, date, text, text, text, text, text) from public;
grant execute on function public.booking_waitlist_join(text, uuid, uuid[], uuid, date, date, text, text, text, text, text) to anon, authenticated, service_role;

-- ─── 7. Gift cards (in store) ───────────────────────────────────────────────
-- The unused balance is money owed to clients (a liability): selling a card is not revenue;
-- the services and products it later pays for are.
create table if not exists public.gift_cards (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles(id) on delete cascade,
  branch_id       uuid references public.branches(id) on delete set null,
  code            text not null check (code ~ '^[A-Z0-9-]{4,24}$'),
  initial_amount  numeric(12,2) not null check (initial_amount > 0 and initial_amount <= 100000),
  balance         numeric(12,2) not null check (balance >= 0),
  status          text not null default 'active' check (status in ('active', 'void')),
  payment_method  text,
  purchaser_name  text, purchaser_phone text,
  recipient_name  text, recipient_phone text,
  note            text check (note is null or length(note) <= 300),
  expires_on      date,
  sold_by         uuid,
  created_at      timestamptz not null default now(),
  check (balance <= initial_amount)
);
create unique index if not exists gift_cards_owner_code on public.gift_cards (owner_id, code);
create table if not exists public.gift_card_transactions (
  id          uuid primary key default gen_random_uuid(),
  card_id     uuid not null references public.gift_cards(id) on delete cascade,
  owner_id    uuid not null references public.profiles(id) on delete cascade,
  kind        text not null check (kind in ('issue', 'redeem', 'reverse', 'void')),
  amount      numeric(12,2) not null,           -- + adds to the balance, − takes from it
  walk_in_id  uuid references public.walk_ins(id) on delete set null,
  reversed_by uuid references public.gift_card_transactions(id),
  created_by  uuid,
  created_at  timestamptz not null default now()
);
create index if not exists gift_card_tx_card on public.gift_card_transactions (card_id, created_at);
alter table public.gift_cards enable row level security;
alter table public.gift_card_transactions enable row level security;
drop policy if exists "Team reads gift cards" on public.gift_cards;
create policy "Team reads gift cards" on public.gift_cards for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Team reads gift card history" on public.gift_card_transactions;
create policy "Team reads gift card history" on public.gift_card_transactions for select using (owner_id = public.get_effective_owner_id());
grant select on public.gift_cards, public.gift_card_transactions to authenticated;
grant all on public.gift_cards, public.gift_card_transactions to service_role;
-- (no insert/update policies: balances change only through the functions below)

alter table public.walk_ins add column if not exists gift_card_amount numeric(12,2) not null default 0;
do $$ begin
  alter table public.walk_ins add constraint walk_ins_gift_nonneg check (gift_card_amount >= 0);
exception when duplicate_object then null; end $$;

create or replace function public.gift_card_can_use(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_owner = auth.uid() or public.member_can(p_owner, 'walkin') or public.member_is_manager(p_owner)
$$;

create or replace function public.gift_card_issue(
  p_amount numeric, p_code text, p_payment_method text,
  p_purchaser_name text, p_purchaser_phone text, p_recipient_name text, p_recipient_phone text,
  p_note text, p_expires_on date, p_branch_id uuid)
returns public.gift_cards
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  v_card public.gift_cards;
  v_alpha text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000 then raise exception 'INVALID_AMOUNT'; end if;
  if p_branch_id is not null and not exists (select 1 from public.branches b where b.id = p_branch_id and b.user_id = v_owner) then
    raise exception 'INVALID_REFERENCE';
  end if;
  if v_code = '' then
    loop
      v_code := 'GC-';
      for i in 1..8 loop v_code := v_code || substr(v_alpha, 1 + floor(random() * length(v_alpha))::int, 1); end loop;
      exit when not exists (select 1 from public.gift_cards where owner_id = v_owner and code = v_code);
    end loop;
  elsif v_code !~ '^[A-Z0-9-]{4,24}$' then
    raise exception 'INVALID_CODE';
  elsif exists (select 1 from public.gift_cards where owner_id = v_owner and code = v_code) then
    raise exception 'CODE_TAKEN';
  end if;
  insert into public.gift_cards (owner_id, branch_id, code, initial_amount, balance, payment_method,
                                 purchaser_name, purchaser_phone, recipient_name, recipient_phone, note, expires_on, sold_by)
  values (v_owner, p_branch_id, v_code, round(p_amount, 2), round(p_amount, 2), nullif(p_payment_method, ''),
          nullif(btrim(coalesce(p_purchaser_name, '')), ''), nullif(btrim(coalesce(p_purchaser_phone, '')), ''),
          nullif(btrim(coalesce(p_recipient_name, '')), ''), nullif(btrim(coalesce(p_recipient_phone, '')), ''),
          nullif(left(btrim(coalesce(p_note, '')), 300), ''), p_expires_on, auth.uid())
  returning * into v_card;
  insert into public.gift_card_transactions (card_id, owner_id, kind, amount, created_by)
  values (v_card.id, v_owner, 'issue', v_card.initial_amount, auth.uid());
  return v_card;
end;
$$;

create or replace function public.gift_card_lookup(p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  c public.gift_cards;
  v_today date;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into c from public.gift_cards where owner_id = v_owner and code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  if not found then return null; end if;
  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from public.profiles where id = v_owner;
  return jsonb_build_object('id', c.id, 'code', c.code, 'balance', c.balance, 'initial', c.initial_amount, 'status', c.status,
                            'expires_on', c.expires_on, 'expired', c.expires_on is not null and c.expires_on < v_today,
                            'recipient_name', c.recipient_name);
end;
$$;

-- Takes money off a card (locked, so two tills can't spend the same balance). Returns the transaction id.
create or replace function public.gift_card_redeem(p_code text, p_amount numeric)
returns uuid
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  c public.gift_cards; v_tx uuid; v_today date;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'INVALID_AMOUNT'; end if;
  select * into c from public.gift_cards
   where owner_id = v_owner and code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g')) for update;
  if not found then raise exception 'CARD_NOT_FOUND'; end if;
  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from public.profiles where id = v_owner;
  if c.status <> 'active' then raise exception 'CARD_VOID'; end if;
  if c.expires_on is not null and c.expires_on < v_today then raise exception 'CARD_EXPIRED'; end if;
  if round(p_amount, 2) > c.balance then raise exception 'INSUFFICIENT_BALANCE'; end if;
  update public.gift_cards set balance = balance - round(p_amount, 2) where id = c.id;
  insert into public.gift_card_transactions (card_id, owner_id, kind, amount, created_by)
  values (c.id, v_owner, 'redeem', -round(p_amount, 2), auth.uid()) returning id into v_tx;
  return v_tx;
end;
$$;

-- Links a redemption to the sale it paid for (once).
create or replace function public.gift_card_attach(p_tx uuid, p_walk_in uuid)
returns void
language plpgsql volatile security definer
set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if not exists (select 1 from public.walk_ins w where w.id = p_walk_in and w.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  update public.gift_card_transactions set walk_in_id = p_walk_in
   where id = p_tx and owner_id = v_owner and kind = 'redeem' and walk_in_id is null;
end;
$$;

-- Puts a redemption back on the card (checkout failed, or the sale was refunded).
create or replace function public.gift_card_reverse(p_tx uuid)
returns void
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  t public.gift_card_transactions; v_new uuid;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into t from public.gift_card_transactions where id = p_tx and owner_id = v_owner for update;
  if not found or t.kind <> 'redeem' then raise exception 'NOT_FOUND'; end if;
  if t.reversed_by is not null then return; end if;
  -- a redemption already tied to a sale is only reversed with that sale's refund (manager)
  if t.walk_in_id is not null and not (v_owner = auth.uid() or public.member_is_manager(v_owner)) then raise exception 'NOT_ALLOWED'; end if;
  update public.gift_cards set balance = least(initial_amount, balance - t.amount) where id = t.card_id;
  insert into public.gift_card_transactions (card_id, owner_id, kind, amount, walk_in_id, created_by)
  values (t.card_id, v_owner, 'reverse', -t.amount, t.walk_in_id, auth.uid()) returning id into v_new;
  update public.gift_card_transactions set reversed_by = v_new where id = t.id;
end;
$$;

-- Owner / manager can cancel a card (e.g. sold by mistake and refunded).
create or replace function public.gift_card_void(p_card uuid)
returns void
language plpgsql volatile security definer
set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); c public.gift_cards;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_is_manager(v_owner)) then raise exception 'NOT_ALLOWED'; end if;
  select * into c from public.gift_cards where id = p_card and owner_id = v_owner for update;
  if not found or c.status = 'void' then return; end if;
  update public.gift_cards set status = 'void', balance = 0 where id = c.id;
  insert into public.gift_card_transactions (card_id, owner_id, kind, amount, created_by)
  values (c.id, v_owner, 'void', -c.balance, auth.uid());
end;
$$;
revoke all on function public.gift_card_can_use(uuid) from public, anon;
revoke all on function public.gift_card_issue(numeric, text, text, text, text, text, text, text, date, uuid) from public, anon;
revoke all on function public.gift_card_lookup(text) from public, anon;
revoke all on function public.gift_card_redeem(text, numeric) from public, anon;
revoke all on function public.gift_card_attach(uuid, uuid) from public, anon;
revoke all on function public.gift_card_reverse(uuid) from public, anon;
revoke all on function public.gift_card_void(uuid) from public, anon;
grant execute on function public.gift_card_can_use(uuid) to authenticated;
grant execute on function public.gift_card_issue(numeric, text, text, text, text, text, text, text, date, uuid) to authenticated;
grant execute on function public.gift_card_lookup(text) to authenticated;
grant execute on function public.gift_card_redeem(text, numeric) to authenticated;
grant execute on function public.gift_card_attach(uuid, uuid) to authenticated;
grant execute on function public.gift_card_reverse(uuid) to authenticated;
grant execute on function public.gift_card_void(uuid) to authenticated;

-- Sales report: tips and gift cards (both kept out of revenue)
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
    -- money taken per payment method: sale total less any gift card part, plus tips; gift cards as their own line
    'by_method', coalesce((select json_agg(x order by x.amount desc) from (
        select method, round(sum(amount), 2) as amount, count(*)::int as n from (
          select coalesce(payment_method, 'other') as method, coalesce(total, 0) - coalesce(gift_card_amount, 0) + coalesce(tip_amount, 0) as amount
            from paid where coalesce(total, 0) - coalesce(gift_card_amount, 0) + coalesce(tip_amount, 0) > 0
          union all
          select 'gift_card', gift_card_amount from paid where coalesce(gift_card_amount, 0) > 0) m
        group by method) x), '[]'::json),
    'tips', (select coalesce(round(sum(tip_amount), 2), 0) from paid),
    'gift_card_redeemed', (select coalesce(round(sum(gift_card_amount), 2), 0) from paid),
    'gift_cards_sold', (select coalesce(round(sum(g.initial_amount), 2), 0) from gift_cards g
                         where g.owner_id = v_owner and (g.created_at at time zone v_tz)::date between p_from and p_to
                           and (p_branch is null or g.branch_id = p_branch))
  ) into v_out;
  return v_out;
end;
$$;

-- Booking page: categories, descriptions, waitlist and change window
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
      'level_pricing', p.level_pricing_enabled,
      'waitlist', p.booking_waitlist_enabled,
      'change_hours', p.booking_change_hours
    ),
    'branches', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'address', b.address) order by b.created_at)
                            from public.branches b where b.user_id = v_owner), '[]'::jsonb),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'duration', coalesce(s.duration, 30), 'price', coalesce(s.price, 0),
                                                       'description', s.description, 'category_id', s.category_id)
                                    order by coalesce(c.sort, 2147483647), c.name, s.sort, s.name)
                            from public.services s left join public.service_categories c on c.id = s.category_id
                           where s.user_id = v_owner and s.online_bookable), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.sort, c.name)
                              from public.service_categories c where c.owner_id = v_owner
                               and exists (select 1 from public.services s where s.category_id = c.id and s.online_bookable)), '[]'::jsonb),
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

-- ─── 8. Demo data ───────────────────────────────────────────────────────────
-- Sample services, team, clients, bookings and sales so a new salon can try everything.
-- Every row made is recorded here and removed by demo_data_clear(); real data is never touched.
create table if not exists public.demo_records (
  owner_id uuid not null references public.profiles(id) on delete cascade,
  tbl      text not null,
  row_id   uuid not null,
  primary key (owner_id, tbl, row_id)
);
alter table public.demo_records enable row level security;
drop policy if exists "Owner reads demo records" on public.demo_records;
create policy "Owner reads demo records" on public.demo_records for select using (owner_id = public.get_effective_owner_id());
grant select on public.demo_records to authenticated;
grant all on public.demo_records to service_role;

create or replace function public.demo_data_load()
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  v_today date; v_tz text;
  c_hair uuid; c_nails uuid;
  s_cut uuid; s_colour uuid; s_blow uuid; s_mani uuid; s_pedi uuid;
  st1 uuid; st2 uuid;
  v_id uuid; v_staff int := 0;
  names text[] := array['Ayesha Malik', 'Sara Ahmed', 'Emma Wilson', 'Olivia Brown', 'Hina Raza', 'Mia Johnson'];
  phones text[] := array['+1 555 0101', '+1 555 0102', '+1 555 0103', '+1 555 0104', '+1 555 0105', '+1 555 0106'];
  i int;
begin
  if v_owner is null or not exists (select 1 from public.profiles where id = v_owner)
     or exists (select 1 from public.salon_members m where m.member_user_id = v_owner and m.status = 'active') then raise exception 'NOT_ALLOWED'; end if;
  if exists (select 1 from public.demo_records where owner_id = v_owner) then raise exception 'DEMO_ALREADY_LOADED'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from public.profiles where id = v_owner;
  v_today := (now() at time zone v_tz)::date;

  insert into public.service_categories (owner_id, name, sort) values (v_owner, 'Hair (demo)', 900) returning id into c_hair;
  insert into public.service_categories (owner_id, name, sort) values (v_owner, 'Nails (demo)', 901) returning id into c_nails;
  insert into public.demo_records values (v_owner, 'service_categories', c_hair), (v_owner, 'service_categories', c_nails);

  insert into public.services (user_id, name, duration, price, online_bookable, category_id, description)
  values (v_owner, 'Haircut & style', 45, 40, true, c_hair, 'Wash, cut and blow-dry finish.') returning id into s_cut;
  insert into public.services (user_id, name, duration, price, online_bookable, category_id, description, processing_minutes, finishing_minutes)
  values (v_owner, 'Full colour', 120, 95, true, c_hair, 'Root-to-tip colour. Your stylist can take another client while it processes.', 45, 30) returning id into s_colour;
  insert into public.services (user_id, name, duration, price, online_bookable, category_id)
  values (v_owner, 'Blow-dry', 30, 25, true, c_hair) returning id into s_blow;
  insert into public.services (user_id, name, duration, price, online_bookable, category_id, buffer_after)
  values (v_owner, 'Gel manicure', 45, 35, true, c_nails, 10) returning id into s_mani;
  insert into public.services (user_id, name, duration, price, online_bookable, category_id, buffer_after)
  values (v_owner, 'Spa pedicure', 60, 45, true, c_nails, 10) returning id into s_pedi;
  insert into public.demo_records values (v_owner, 'services', s_cut), (v_owner, 'services', s_colour), (v_owner, 'services', s_blow),
                                         (v_owner, 'services', s_mani), (v_owner, 'services', s_pedi);

  -- staff (as many as the plan allows, at most 2)
  begin
    insert into public.staff (user_id, name, phone, designation, is_active, online_bookable, provides_services, salary_type, commission_percentage)
    values (v_owner, 'Nadia (demo)', '+1 555 0190', 'Senior stylist', true, true, true, 'commission', 40) returning id into st1;
    insert into public.demo_records values (v_owner, 'staff', st1); v_staff := 1;
  exception when others then st1 := null; end;
  begin
    insert into public.staff (user_id, name, phone, designation, is_active, online_bookable, provides_services, salary_type, commission_percentage)
    values (v_owner, 'Leo (demo)', '+1 555 0191', 'Nail technician', true, true, true, 'commission', 35) returning id into st2;
    insert into public.demo_records values (v_owner, 'staff', st2); v_staff := v_staff + 1;
  exception when others then st2 := null; end;
  if st1 is null then st1 := (select id from public.staff where user_id = v_owner and coalesce(is_active, true) and provides_services order by created_at limit 1); end if;
  if st2 is null then st2 := st1; end if;

  for i in 1..6 loop
    insert into public.clients (user_id, name, phone, notes) values (v_owner, names[i] || ' (demo)', phones[i], 'Sample client') returning id into v_id;
    insert into public.demo_records values (v_owner, 'clients', v_id);
  end loop;

  -- today and the next days
  insert into public.appointments (user_id, client_name, client_phone, service_id, staff_id, appointment_date, appointment_time, status, source, total_amount)
  values (v_owner, names[1] || ' (demo)', phones[1], s_colour, st1, v_today, '10:00', 'arrived', 'staff', 95) returning id into v_id;
  insert into public.appointment_services (appointment_id, service_id, user_id) values (v_id, s_colour, v_owner);
  insert into public.demo_records values (v_owner, 'appointments', v_id);
  insert into public.appointments (user_id, client_name, client_phone, service_id, staff_id, appointment_date, appointment_time, status, source, total_amount)
  values (v_owner, names[2] || ' (demo)', phones[2], s_blow, st1, v_today, '11:00', 'confirmed', 'online', 25) returning id into v_id;
  insert into public.appointment_services (appointment_id, service_id, user_id) values (v_id, s_blow, v_owner);
  insert into public.demo_records values (v_owner, 'appointments', v_id);
  insert into public.appointments (user_id, client_name, client_phone, service_id, staff_id, appointment_date, appointment_time, status, source, total_amount)
  values (v_owner, names[3] || ' (demo)', phones[3], s_mani, st2, v_today, '12:30', 'pending', 'online', 35) returning id into v_id;
  insert into public.appointment_services (appointment_id, service_id, user_id) values (v_id, s_mani, v_owner);
  insert into public.demo_records values (v_owner, 'appointments', v_id);
  insert into public.appointments (user_id, client_name, client_phone, service_id, staff_id, appointment_date, appointment_time, status, source, total_amount)
  values (v_owner, names[4] || ' (demo)', phones[4], s_cut, st1, v_today + 1, '14:00', 'confirmed', 'staff', 40) returning id into v_id;
  insert into public.appointment_services (appointment_id, service_id, user_id) values (v_id, s_cut, v_owner);
  insert into public.demo_records values (v_owner, 'appointments', v_id);
  insert into public.appointments (user_id, client_name, client_phone, service_id, staff_id, appointment_date, appointment_time, status, source, total_amount)
  values (v_owner, names[5] || ' (demo)', phones[5], s_pedi, st2, v_today + 2, '16:00', 'confirmed', 'online', 45) returning id into v_id;
  insert into public.appointment_services (appointment_id, service_id, user_id) values (v_id, s_pedi, v_owner);
  insert into public.demo_records values (v_owner, 'appointments', v_id);

  -- a few past visits and sales, so reports and insights have something to show
  for i in 1..6 loop
    insert into public.appointments (user_id, client_name, client_phone, service_id, staff_id, appointment_date, appointment_time, status, source, total_amount, payment_status)
    values (v_owner, names[i] || ' (demo)', phones[i], case when i % 2 = 0 then s_mani else s_cut end, case when i % 2 = 0 then st2 else st1 end,
            v_today - (i * 3), '11:00', 'completed', 'staff', case when i % 2 = 0 then 35 else 40 end, 'paid') returning id into v_id;
    insert into public.demo_records values (v_owner, 'appointments', v_id);
    insert into public.walk_ins (user_id, client_name, client_phone, service_id, staff_id, payment_method, subtotal, discount_amount, total,
                                 payment_status, created_at, service_total, product_total, tax_amount, appointment_id, tip_amount)
    values (v_owner, names[i] || ' (demo)', phones[i], case when i % 2 = 0 then s_mani else s_cut end, case when i % 2 = 0 then st2 else st1 end,
            'card', case when i % 2 = 0 then 35 else 40 end, 0, case when i % 2 = 0 then 35 else 40 end, 'paid',
            ((v_today - (i * 3)) + time '12:00') at time zone v_tz, case when i % 2 = 0 then 35 else 40 end, 0, 0, v_id, case when i <= 3 then 5 else 0 end)
    returning id into v_id;
    insert into public.walk_in_services (walk_in_id, service_id, user_id, price) values (v_id, case when i % 2 = 0 then s_mani else s_cut end, v_owner, case when i % 2 = 0 then 35 else 40 end);
    insert into public.demo_records values (v_owner, 'walk_ins', v_id);
  end loop;

  return jsonb_build_object('services', 5, 'staff', v_staff, 'clients', 6, 'appointments', 11, 'sales', 6);
end;
$$;

create or replace function public.demo_data_clear()
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := auth.uid();
  n int := 0; k int;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  -- anything made on top of demo records (tips, gift card links, stock use) goes with them
  delete from public.walk_ins w using public.demo_records d where d.owner_id = v_owner and d.tbl = 'walk_ins' and w.id = d.row_id and w.user_id = v_owner;
  get diagnostics k = row_count; n := n + k;
  delete from public.appointments a using public.demo_records d where d.owner_id = v_owner and d.tbl = 'appointments' and a.id = d.row_id and a.user_id = v_owner;
  get diagnostics k = row_count; n := n + k;
  -- bookings someone added later for demo staff or demo services, and their sales
  delete from public.walk_ins w where w.user_id = v_owner and (
    w.staff_id in (select row_id from public.demo_records where owner_id = v_owner and tbl = 'staff')
    or w.service_id in (select row_id from public.demo_records where owner_id = v_owner and tbl = 'services'));
  delete from public.appointments a where a.user_id = v_owner and (
    a.staff_id in (select row_id from public.demo_records where owner_id = v_owner and tbl = 'staff')
    or a.service_id in (select row_id from public.demo_records where owner_id = v_owner and tbl = 'services'));
  delete from public.clients c using public.demo_records d where d.owner_id = v_owner and d.tbl = 'clients' and c.id = d.row_id and c.user_id = v_owner;
  get diagnostics k = row_count; n := n + k;
  delete from public.services s using public.demo_records d where d.owner_id = v_owner and d.tbl = 'services' and s.id = d.row_id and s.user_id = v_owner;
  get diagnostics k = row_count; n := n + k;
  delete from public.staff s using public.demo_records d where d.owner_id = v_owner and d.tbl = 'staff' and s.id = d.row_id and s.user_id = v_owner;
  get diagnostics k = row_count; n := n + k;
  delete from public.service_categories c using public.demo_records d where d.owner_id = v_owner and d.tbl = 'service_categories' and c.id = d.row_id and c.owner_id = v_owner;
  delete from public.demo_records where owner_id = v_owner;
  return jsonb_build_object('removed', n);
end;
$$;
revoke all on function public.demo_data_load() from public, anon;
revoke all on function public.demo_data_clear() from public, anon;
grant execute on function public.demo_data_load() to authenticated;
grant execute on function public.demo_data_clear() to authenticated;
