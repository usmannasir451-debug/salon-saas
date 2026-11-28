-- ============================================================================
-- SnipForce calendar upgrade  (2026-11-29)
--
--   - appointments.duration_override : length set by resizing on the calendar
--   - staff_hours   : each team member's working hours (none = business hours)
--   - blocked_times : time off / blocked time for one person or the whole
--                     business (optionally one location)
--   - appointment_duration_min / appointment_conflicts / booking_slots now
--     respect all three, so online booking never offers time when someone is
--     off, and staff get a warning when booking into time off.
--
-- Run after 20261129b_reminders.sql. Safe to run more than once.
-- ============================================================================

-- ─── 1. Custom appointment length ───────────────────────────────────────────
alter table public.appointments add column if not exists duration_override int;
alter table public.appointments drop constraint if exists appointments_duration_override_check;
alter table public.appointments add constraint appointments_duration_override_check
  check (duration_override is null or duration_override between 5 and 720);

create or replace function public.appointment_duration_min(p_appt uuid)
returns int
language sql stable security definer
set search_path = public
as $$
  select greatest(5, coalesce(
    (select a.duration_override from public.appointments a where a.id = p_appt),
    nullif((select sum(coalesce(s.duration, 0)) from public.appointment_services x
              join public.services s on s.id = x.service_id where x.appointment_id = p_appt), 0),
    (select s.duration from public.services s join public.appointments a on a.service_id = s.id where a.id = p_appt),
    30))::int
$$;

-- ─── 2. Staff working hours ──────────────────────────────────────────────────
create table if not exists public.staff_hours (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  staff_id   uuid not null references public.staff(id) on delete cascade,
  weekday    smallint not null check (weekday between 0 and 6),
  starts     time not null,
  ends       time not null,
  created_at timestamptz not null default now(),
  check (ends > starts),
  unique (staff_id, weekday)
);
create index if not exists idx_staff_hours_owner on public.staff_hours(owner_id);

alter table public.staff_hours enable row level security;
drop policy if exists "Team reads staff hours" on public.staff_hours;
create policy "Team reads staff hours" on public.staff_hours
  for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Owner manages staff hours" on public.staff_hours;
create policy "Owner manages staff hours" on public.staff_hours
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid()
    and exists (select 1 from public.staff s where s.id = staff_id and s.user_id = auth.uid()));
grant select, insert, update, delete on public.staff_hours to authenticated;
grant select, insert, update, delete on public.staff_hours to service_role;

-- ─── 3. Blocked time / time off ─────────────────────────────────────────────
create table if not exists public.blocked_times (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  staff_id   uuid references public.staff(id) on delete cascade,      -- null = everyone
  branch_id  uuid references public.branches(id) on delete cascade,   -- null = all locations
  block_date date not null,
  starts     time not null default '00:00',
  ends       time not null default '23:59',
  reason     text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  check (ends > starts)
);
create index if not exists idx_blocked_times_owner_date on public.blocked_times(owner_id, block_date);

alter table public.blocked_times enable row level security;
drop policy if exists "Team reads blocked times" on public.blocked_times;
create policy "Team reads blocked times" on public.blocked_times
  for select using (owner_id = public.get_effective_owner_id());
-- any team member may block time (e.g. a manager booking a staff member's day off)
drop policy if exists "Team manages blocked times" on public.blocked_times;
create policy "Team manages blocked times" on public.blocked_times
  for all using (owner_id = public.get_effective_owner_id())
  with check (owner_id = public.get_effective_owner_id()
    and (staff_id is null or exists (select 1 from public.staff s where s.id = staff_id and s.user_id = owner_id))
    and (branch_id is null or exists (select 1 from public.branches b where b.id = branch_id and b.user_id = owner_id)));
grant select, insert, update, delete on public.blocked_times to authenticated;
grant select, insert, update, delete on public.blocked_times to service_role;

-- ─── 4. Conflicts now include time off and custom lengths ───────────────────
drop function if exists public.appointment_conflicts(uuid, date, time, int, uuid);
create or replace function public.appointment_conflicts(
  p_staff_id uuid,
  p_date date,
  p_time time,
  p_duration_min int,
  p_exclude uuid default null
)
returns table (id uuid, client_name text, appointment_time time, duration_min int)
language sql stable
as $$
  with appts as (
    select a.id, a.client_name, a.appointment_time, public.appointment_duration_min(a.id) as duration_min
      from public.appointments a
     where a.staff_id = p_staff_id
       and a.appointment_date = p_date
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude is null or a.id <> p_exclude)
  ),
  blocks as (
    select b.id, ('Time off' || coalesce(': ' || nullif(b.reason, ''), ''))::text as client_name, b.starts as appointment_time,
           (extract(epoch from (b.ends - b.starts)) / 60)::int as duration_min
      from public.blocked_times b
      join public.staff s on s.id = p_staff_id
     where b.owner_id = s.user_id and b.block_date = p_date
       and (b.staff_id = p_staff_id or b.staff_id is null)
  ),
  all_rows as (select * from appts union all select * from blocks)
  select * from all_rows r
   where r.appointment_time < (p_time + make_interval(mins => greatest(5, p_duration_min)))
     and (r.appointment_time + make_interval(mins => r.duration_min)) > p_time
   order by r.appointment_time
$$;
grant execute on function public.appointment_conflicts(uuid, date, time, int, uuid) to authenticated;

-- ─── 5. Online booking respects staff hours and time off ────────────────────
create or replace function public.booking_slots(
  p_slug text,
  p_branch_id uuid,
  p_service_ids uuid[],
  p_staff_id uuid,
  p_date date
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
  if v_duration is null or v_count <> cardinality(p_service_ids) then return; end if;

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
     where st.user_id = v_owner and coalesce(st.is_active, true) and st.online_bookable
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
