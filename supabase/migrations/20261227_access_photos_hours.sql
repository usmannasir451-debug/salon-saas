-- ════════════════════════════════════════════════════════════════════════════
-- 27 Dec: branch access audit, staff photos everywhere, overnight & split operating hours.
-- Safe to run more than once (after 20261226_queue_d.sql). Existing hours, bookings and users are kept.
--
--  A. Locations: My Queue only offers the user's own locations (user record ∩ staff record) and the
--     server refuses any other; inventory changes, time off and staff records respect the user's
--     locations in the database (not just in the menus).
--  B. Photos: one photo per team member (staff.photo_url) used everywhere; owner switch
--     profiles.show_staff_photos hides them on customer pages (booking, check-in, tracking, TV).
--  C. Hours: up to two sessions a day, a session may end after midnight (11:00 → 03:00), days can be
--     switched off. After-midnight time belongs to the day the session started ("operating day").
--     Booking, walk-in queue, staff availability and waiting times all use the same rules.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── C1. Operating hours: second session, open/closed days, overnight ───────
alter table public.business_hours add column if not exists opens2 time;
alter table public.business_hours add column if not exists closes2 time;
alter table public.business_hours add column if not exists is_open boolean not null default true;
alter table public.business_hours drop constraint if exists business_hours_check;      -- was: closes > opens
alter table public.business_hours drop constraint if exists business_hours_times;
alter table public.business_hours add constraint business_hours_times check (
  closes <> opens and ((opens2 is null) = (closes2 is null)) and (opens2 is null or opens2 <> closes2));
alter table public.staff_hours drop constraint if exists staff_hours_check;            -- was: ends > starts
alter table public.staff_hours drop constraint if exists staff_hours_times;
alter table public.staff_hours add constraint staff_hours_times check (ends <> starts);

create or replace function public.tmin(t time)
returns int language sql immutable as $$ select (extract(hour from t) * 60 + extract(minute from t))::int $$;

-- One day's sessions, in minutes from that day's midnight. A session can run past 24:00
-- (1620 = 3:00 the next morning). The location's own hours, else the salon's.
create or replace function public.op_sessions(p_owner uuid, p_branch uuid, p_date date)
returns table (s int, e int) language plpgsql stable security definer set search_path = public as $$
declare r business_hours%rowtype; v_dow int := extract(dow from p_date)::int; s1 int; e1 int; s2 int; e2 int;
begin
  if p_date is null then return; end if;
  if p_branch is not null and exists (select 1 from business_hours h where h.owner_id = p_owner and h.branch_id = p_branch) then
    select * into r from business_hours h where h.owner_id = p_owner and h.branch_id = p_branch and h.weekday = v_dow;
  else
    select * into r from business_hours h where h.owner_id = p_owner and h.branch_id is null and h.weekday = v_dow;
  end if;
  if r.id is null or not r.is_open then return; end if;
  s1 := public.tmin(r.opens); e1 := public.tmin(r.closes);
  if e1 <= s1 then e1 := e1 + 1440; end if;               -- closes after midnight
  s := s1; e := e1; return next;
  if r.opens2 is not null and r.closes2 is not null then
    s2 := public.tmin(r.opens2); if s2 < e1 then s2 := s2 + 1440; end if;
    e2 := public.tmin(r.closes2); while e2 <= s2 loop e2 := e2 + 1440; end loop;
    if s2 >= e1 and e2 <= s1 + 1440 then s := s2; e := e2; return next; end if;   -- never more than 24 hours in all
  end if;
end $$;
revoke all on function public.op_sessions(uuid, uuid, date) from public, anon, authenticated;

-- A team member's working window that day (their own hours; overnight allowed). has_schedule = they have any hours set.
create or replace function public.staff_window(p_staff uuid, p_date date, out has_schedule boolean, out ws int, out we int)
language plpgsql stable security definer set search_path = public as $$
begin
  has_schedule := exists (select 1 from staff_hours sh where sh.staff_id = p_staff);
  select public.tmin(sh.starts), public.tmin(sh.ends) into ws, we from staff_hours sh
   where sh.staff_id = p_staff and sh.weekday = extract(dow from p_date)::int limit 1;
  if we is not null and we <= ws then we := we + 1440; end if;
end $$;
revoke all on function public.staff_window(uuid, date) from public, anon, authenticated;

-- The operating day right now: at 1:00 am, a salon still open from the evening before is in that day
-- (minute 1500), otherwise it's the calendar day.
create or replace function public.op_now(p_owner uuid, p_branch uuid, out day date, out nowm int)
language plpgsql stable security definer set search_path = public as $$
declare v_local timestamp; m int;
begin
  select now() at time zone coalesce(salon_timezone, 'UTC') into v_local from profiles where id = p_owner;
  v_local := coalesce(v_local, now() at time zone 'UTC');
  m := public.tmin(v_local::time);
  if exists (select 1 from public.op_sessions(p_owner, p_branch, v_local::date - 1) x where x.e > m + 1440) then
    day := v_local::date - 1; nowm := m + 1440;
  else
    day := v_local::date; nowm := m;
  end if;
end $$;
revoke all on function public.op_now(uuid, uuid) from public, anon, authenticated;

create or replace function public.op_today(p_owner uuid, p_branch uuid)
returns date language sql stable security definer set search_path = public as $$ select (public.op_now(p_owner, p_branch)).day $$;
revoke all on function public.op_today(uuid, uuid) from public, anon, authenticated;

-- A slot time on an operating day → the real date and time. Times before the day's first opening are
-- after midnight (the next calendar day). p_offset = minutes later (for linked services).
create or replace function public.op_at(p_owner uuid, p_branch uuid, p_date date, p_time time, p_offset int default 0)
returns timestamp language plpgsql stable security definer set search_path = public as $$
declare bm int := public.tmin(p_time); v_first int;
begin
  select min(x.s) into v_first from public.op_sessions(p_owner, p_branch, p_date) x;
  if v_first is not null and bm < v_first then bm := bm + 1440; end if;
  return p_date::timestamp + make_interval(mins => bm + coalesce(p_offset, 0));
end $$;
revoke all on function public.op_at(uuid, uuid, date, time, int) from public, anon, authenticated;

-- ─── B1. Staff photos on customer pages: owner switch ───────────────────────
alter table public.profiles add column if not exists show_staff_photos boolean not null default true;

create or replace function public.customer_photo(p_owner uuid, p_url text)
returns text language sql stable security definer set search_path = public as $$
  select case when coalesce((select show_staff_photos from profiles where id = p_owner), true) then p_url end
$$;
revoke all on function public.customer_photo(uuid, text) from public, anon, authenticated;

-- ─── A1. Inventory changes stay inside the user's locations ─────────────────
-- (functions that record stock run as the system, so the check lives on the tables they write)
create or replace function public.branch_write_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_list uuid[];
begin
  if auth.uid() is null or public.is_service_role() then return coalesce(new, old); end if;
  v_list := public.my_branch_ids();
  if v_list is null then return coalesce(new, old); end if;                         -- owner / all locations
  -- only records that name another location are refused (no location = worked out by the stock functions,
  -- e.g. products a service uses up at checkout)
  if tg_op in ('UPDATE', 'DELETE') and old.branch_id is not null and not (old.branch_id = any (v_list)) then
    raise exception 'You don’t have access to that location (BRANCH_NOT_ALLOWED)';
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.branch_id is not null and not (new.branch_id = any (v_list)) then
    raise exception 'You don’t have access to that location (BRANCH_NOT_ALLOWED)';
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists trg_0_branch_write on public.purchases;
create trigger trg_0_branch_write before insert or update or delete on public.purchases for each row execute function public.branch_write_guard();
drop trigger if exists trg_0_branch_write on public.purchase_orders;
create trigger trg_0_branch_write before insert or update or delete on public.purchase_orders for each row execute function public.branch_write_guard();
drop trigger if exists trg_0_branch_write on public.stock_adjustments;
create trigger trg_0_branch_write before insert or update or delete on public.stock_adjustments for each row execute function public.branch_write_guard();

-- ─── A2. Time off: only for your own locations ──────────────────────────────
-- (salon-wide time off — no location — is for people who work at every location)
drop policy if exists "Branch access read" on public.blocked_times;
create policy "Branch access read" on public.blocked_times as restrictive for select
  using ((select public.my_branch_ids()) is null or branch_id is null or array[branch_id] <@ (select public.my_branch_ids()));
drop policy if exists "Branch access write" on public.blocked_times;
create policy "Branch access write" on public.blocked_times as restrictive for insert
  with check ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()));
drop policy if exists "Branch access change" on public.blocked_times;
create policy "Branch access change" on public.blocked_times as restrictive for update
  using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()))
  with check ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()));
drop policy if exists "Branch access delete" on public.blocked_times;
create policy "Branch access delete" on public.blocked_times as restrictive for delete
  using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()));

-- ─── A3. Staff records: people working at your locations ────────────────────
-- (staff with no locations set work everywhere, so everyone sees them)
drop policy if exists "Branch access read" on public.staff;
create policy "Branch access read" on public.staff as restrictive for select
  using ((select public.my_branch_ids()) is null or coalesce(cardinality(branch_ids), 0) = 0 or branch_ids && (select public.my_branch_ids()));
drop policy if exists "Branch access change" on public.staff;
create policy "Branch access change" on public.staff as restrictive for update
  using ((select public.my_branch_ids()) is null or coalesce(cardinality(branch_ids), 0) = 0 or branch_ids && (select public.my_branch_ids()));
drop policy if exists "Branch access delete" on public.staff;
create policy "Branch access delete" on public.staff as restrictive for delete
  using ((select public.my_branch_ids()) is null or (coalesce(cardinality(branch_ids), 0) > 0 and branch_ids <@ (select public.my_branch_ids())));
drop policy if exists "Branch access add" on public.staff;
create policy "Branch access add" on public.staff as restrictive for insert
  with check ((select public.my_branch_ids()) is null or (coalesce(cardinality(branch_ids), 0) > 0 and branch_ids <@ (select public.my_branch_ids())));

-- ─── C2. Booking and queue engines on operating days ─────────────────────
CREATE OR REPLACE FUNCTION public.booking_slots_core(p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_id uuid, p_date date, p_extra_minutes integer, p_exclude uuid)
 RETURNS TABLE(slot time without time zone, staff_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v_tz text; v_now_local timestamp; v_earliest timestamp;
  v_lead int; v_max int; v_step int; v_duration int;
  v_dow int := extract(dow from p_date)::int;
  v_use_branch_hours boolean; v_count int;
begin
  if v_owner is null or p_date is null or coalesce(array_length(p_service_ids, 1), 0) = 0 then return; end if;
  select coalesce(salon_timezone, 'UTC'), booking_lead_minutes, booking_max_days, booking_slot_minutes
    into v_tz, v_lead, v_max, v_step from public.profiles where id = v_owner;
  v_now_local := now() at time zone v_tz;
  v_earliest  := v_now_local + make_interval(mins => v_lead);
  if p_date < public.op_today(v_owner, p_branch_id) or p_date > v_now_local::date + v_max then return; end if;
  if p_branch_id is not null and not exists (select 1 from public.branches b where b.id = p_branch_id and b.user_id = v_owner) then return; end if;
  select sum(coalesce(s.duration, 30)), count(*) into v_duration, v_count
    from public.services s where s.id = any(p_service_ids) and s.user_id = v_owner and s.online_bookable;
  if v_duration is null or v_count <> (select count(distinct x) from unnest(p_service_ids) x) then return; end if;
  v_duration := greatest(5, v_duration + least(greatest(coalesce(p_extra_minutes, 0), -240), 480));
  v_use_branch_hours := p_branch_id is not null and exists (
    select 1 from public.business_hours h where h.owner_id = v_owner and h.branch_id = p_branch_id);

  return query
  with pattern as (select t.s, t.e from public.timing_segments(p_service_ids, v_duration) t),
  candidates as (
    select st.id, (public.staff_window(st.id, p_date)).*
      from public.staff st
     where public.booking_staff_ok(st, v_owner, p_branch_id)
       and public.staff_does_all(st.id, p_service_ids)
       and (p_staff_id is null or st.id = p_staff_id)
  ),
  -- start times inside each session (a session may run past midnight: minutes over 1440)
  starts as (
    select x.s + m as tm from public.op_sessions(v_owner, p_branch_id, p_date) x, generate_series(0, x.e - x.s - v_duration, v_step) m
  ),
  busy as (
    select a.staff_id as sid, g.s + 1440 * (a.appointment_date - p_date) as s, g.e + 1440 * (a.appointment_date - p_date) as e
      from public.appointments a, lateral public.appointment_segments(a.id) g
     where a.user_id = v_owner and a.appointment_date between p_date - 1 and p_date + 1
       and a.staff_id in (select id from candidates)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude is null or a.id <> p_exclude)
    union all
    select c.id, public.tmin(b.starts) + 1440 * (b.block_date - p_date), public.tmin(b.ends) + 1440 * (b.block_date - p_date)
      from public.blocked_times b join candidates c on (b.staff_id = c.id or b.staff_id is null)
     where b.owner_id = v_owner and b.block_date between p_date and p_date + 1 and (b.branch_id is null or b.branch_id = p_branch_id)
    union all
    -- today: time the walk-in queue needs (24 Dec)
    select qb.staff_id, qb.s, qb.e from public.queue_busy(v_owner, p_date) qb where qb.staff_id in (select id from candidates)
  ),
  load as (select c.id, (select count(*) from busy b where b.sid = c.id) as n from candidates c),
  free as (
    select st.tm, c.id as sid, l.n
      from starts st cross join candidates c join load l on l.id = c.id
     where (p_date::timestamp + make_interval(mins => st.tm)) >= v_earliest
       and (not c.has_schedule or (c.ws is not null and st.tm >= c.ws and st.tm + v_duration <= c.we))
       and not exists (select 1 from busy b, pattern p where b.sid = c.id and b.s < st.tm + p.e and b.e > st.tm + p.s)
  )
  -- in operating-day order: after-midnight times come last
  select make_time((x.tm % 1440) / 60, x.tm % 60, 0), x.sid
    from (select distinct on (f.tm) f.tm, f.sid from free f order by f.tm, f.n, f.sid) x order by x.tm;
end;
$function$;

CREATE OR REPLACE FUNCTION public.booking_plan(p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_ids uuid[], p_date date, p_extras integer[] DEFAULT NULL::integer[], p_exclude_group uuid DEFAULT NULL::uuid)
 RETURNS TABLE(slot time without time zone, staff_id uuid, plan jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v_tz text; v_now_local timestamp; v_earliest timestamp;
  v_lead int; v_max int; v_step int;
  v_dow int := extract(dow from p_date)::int;
  v_use_branch_hours boolean;
  n int := coalesce(array_length(p_service_ids, 1), 0);
  v_dur int[] := '{}'; v_off int[] := '{}'; v_total int := 0;
  -- staff
  s_id uuid[] := '{}'; s_has boolean[] := '{}'; s_ws int[] := '{}'; s_we int[] := '{}'; s_load int[] := '{}'; s_order int[] := '{}';
  -- can staff k do item i? flattened [ (k-1)*n + i ]
  s_can boolean[] := '{}';
  -- busy segments per staff index
  b_k int[] := '{}'; b_s int[] := '{}'; b_e int[] := '{}';
  -- whole-booking pattern and per-item patterns (relative minutes)
  w_s int[] := '{}'; w_e int[] := '{}';
  i_i int[] := '{}'; i_s int[] := '{}'; i_e int[] := '{}';
  -- one person preferred for everything?
  v_one uuid; v_mixed boolean := false; v_any_pref boolean := false;
  h record; r record;
  t int; i int; k int; q int; j int; kk int;
  ok boolean; seg_s int; seg_e int;
  pick int[]; p_k int[]; p_s int[]; p_e int[];
  v_plan jsonb; blk jsonb; v_first uuid;
  ns int; m int;
begin
  if v_owner is null or p_date is null or n = 0 or n > 10 then return; end if;
  if p_staff_ids is not null and coalesce(array_length(p_staff_ids, 1), 0) <> n then return; end if;

  select coalesce(salon_timezone, 'UTC'), booking_lead_minutes, booking_max_days, booking_slot_minutes
    into v_tz, v_lead, v_max, v_step from profiles where id = v_owner;
  v_now_local := now() at time zone v_tz;
  v_earliest := v_now_local + make_interval(mins => v_lead);
  if p_date < public.op_today(v_owner, p_branch_id) or p_date > v_now_local::date + v_max then return; end if;
  if p_branch_id is not null and not exists (select 1 from branches b where b.id = p_branch_id and b.user_id = v_owner) then return; end if;

  -- services, in order, with their length (plus option minutes)
  for i in 1 .. n loop
    select coalesce(s.duration, 30) into ns from services s where s.id = p_service_ids[i] and s.user_id = v_owner and s.online_bookable;
    if ns is null then return; end if;
    ns := greatest(5, ns + least(greatest(coalesce(p_extras[i], 0), -240), 480));
    v_off := v_off || v_total; v_dur := v_dur || ns; v_total := v_total + ns;
    for r in select * from timing_segments(array[p_service_ids[i]], ns) loop
      i_i := i_i || i; i_s := i_s || r.s; i_e := i_e || r.e;
    end loop;
    if p_staff_ids is not null and p_staff_ids[i] is not null then
      v_any_pref := true;
      if v_one is null then v_one := p_staff_ids[i]; elsif v_one <> p_staff_ids[i] then v_mixed := true; end if;
    end if;
  end loop;
  if p_staff_ids is not null and v_any_pref and exists (select 1 from unnest(p_staff_ids) x where x is null) then v_mixed := true; end if;
  for r in select * from timing_segments(p_service_ids, v_total) loop
    w_s := w_s || r.s; w_e := w_e || r.e;
  end loop;

  -- team members who could take part, with their hours that day
  for r in
    select st.id,
           (public.staff_window(st.id, p_date)).has_schedule, (public.staff_window(st.id, p_date)).ws, (public.staff_window(st.id, p_date)).we
      from staff st
     where public.booking_staff_ok(st, v_owner, p_branch_id)
     order by st.name, st.id
  loop
    s_id := s_id || r.id; s_has := s_has || r.has_schedule; s_ws := s_ws || r.ws; s_we := s_we || r.we; s_load := s_load || 0;
    for i in 1 .. n loop
      s_can := s_can || public.staff_does(r.id, p_service_ids[i]);
    end loop;
  end loop;
  m := coalesce(array_length(s_id, 1), 0);
  if m = 0 then return; end if;
  -- a chosen person must be one of them and do that service
  if p_staff_ids is not null then
    for i in 1 .. n loop
      if p_staff_ids[i] is not null then
        k := array_position(s_id, p_staff_ids[i]);
        if k is null or not s_can[(k - 1) * n + i] then return; end if;
      end if;
    end loop;
  end if;

  -- what's already booked that day (and time off)
  for r in
    select array_position(s_id, a.staff_id) as k, g.s + 1440 * (a.appointment_date - p_date) as s, g.e + 1440 * (a.appointment_date - p_date) as e
      from appointments a, lateral appointment_segments(a.id) g
     where a.user_id = v_owner and a.appointment_date between p_date - 1 and p_date + 1 and a.staff_id = any(s_id)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude_group is null or a.group_id is distinct from p_exclude_group)
    union all
    select array_position(s_id, x.id), public.tmin(b.starts) + 1440 * (b.block_date - p_date), public.tmin(b.ends) + 1440 * (b.block_date - p_date)
      from blocked_times b join unnest(s_id) x(id) on (b.staff_id = x.id or b.staff_id is null)
     where b.owner_id = v_owner and b.block_date between p_date and p_date + 1 and (b.branch_id is null or b.branch_id = p_branch_id)
    union all
    -- today: time the walk-in queue needs (24 Dec)
    select array_position(s_id, qb.staff_id), qb.s, qb.e from public.queue_busy(v_owner, p_date) qb where qb.staff_id = any(s_id)
  loop
    b_k := b_k || r.k; b_s := b_s || r.s; b_e := b_e || r.e;
    s_load[r.k] := s_load[r.k] + 1;
  end loop;
  -- least busy first, so bookings spread across the team
  select array_agg(o.ix order by o.l, o.ix) into s_order from (select g.ix, s_load[g.ix] as l from generate_series(1, m) g(ix)) o;

  v_use_branch_hours := p_branch_id is not null and exists (select 1 from business_hours bh where bh.owner_id = v_owner and bh.branch_id = p_branch_id);

  -- each session that day (minutes past 1440 = after midnight)
  for h in
    select x.s as o, x.e as c from public.op_sessions(v_owner, p_branch_id, p_date) x order by 1
  loop
    t := h.o;
    while t + v_total <= h.c loop
      if (p_date + make_interval(mins => t)) >= v_earliest then
        v_plan := null;

        -- one person for everything (no preference, or the same person chosen for every service)
        if not v_mixed then
          foreach k in array s_order loop
            if v_one is not null and s_id[k] <> v_one then continue; end if;
            ok := true;
            for i in 1 .. n loop if not s_can[(k - 1) * n + i] then ok := false; exit; end if; end loop;
            if not ok then continue; end if;
            if s_has[k] and (s_ws[k] is null or t < s_ws[k] or t + v_total > s_we[k]) then continue; end if;
            for q in 1 .. coalesce(array_length(w_s, 1), 0) loop
              seg_s := t + w_s[q]; seg_e := t + w_e[q];
              for j in 1 .. coalesce(array_length(b_k, 1), 0) loop
                if b_k[j] = k and b_s[j] < seg_e and b_e[j] > seg_s then ok := false; exit; end if;
              end loop;
              exit when not ok;
            end loop;
            if ok then
              v_plan := jsonb_build_array(jsonb_build_object('staff_id', s_id[k], 'service_ids', to_jsonb(p_service_ids), 'offset', 0, 'duration', v_total));
              v_first := s_id[k];
              exit;
            end if;
          end loop;
        end if;

        -- otherwise a person per service, back to back
        if v_plan is null and n > 1 then
          pick := '{}'; p_k := '{}'; p_s := '{}'; p_e := '{}'; ok := true;
          for i in 1 .. n loop
            kk := null;
            -- try: the chosen person; else the previous service's person, then the least busy
            for k in select x from unnest(case
                       when p_staff_ids is not null and p_staff_ids[i] is not null then array[array_position(s_id, p_staff_ids[i])]
                       when i > 1 then array[pick[i - 1]] || array_remove(s_order, pick[i - 1])
                       else s_order end) x
            loop
              if not s_can[(k - 1) * n + i] then continue; end if;
              if s_has[k] and (s_ws[k] is null or t + v_off[i] < s_ws[k] or t + v_off[i] + v_dur[i] > s_we[k]) then continue; end if;
              ok := true;
              for q in 1 .. coalesce(array_length(i_i, 1), 0) loop
                continue when i_i[q] <> i;
                seg_s := t + v_off[i] + i_s[q]; seg_e := t + v_off[i] + i_e[q];
                for j in 1 .. coalesce(array_length(b_k, 1), 0) loop
                  if b_k[j] = k and b_s[j] < seg_e and b_e[j] > seg_s then ok := false; exit; end if;
                end loop;
                exit when not ok;
                -- the same person earlier in this booking (not straight before: that block is one appointment)
                for j in 1 .. coalesce(array_length(p_k, 1), 0) loop
                  if p_k[j] = k and p_s[j] < seg_e and p_e[j] > seg_s and not (i > 1 and pick[i - 1] = k) then ok := false; exit; end if;
                end loop;
                exit when not ok;
              end loop;
              if ok then kk := k; exit; end if;
            end loop;
            if kk is null then ok := false; exit; end if;
            pick := pick || kk;
            for q in 1 .. coalesce(array_length(i_i, 1), 0) loop
              continue when i_i[q] <> i;
              p_k := p_k || kk; p_s := p_s || (t + v_off[i] + i_s[q]); p_e := p_e || (t + v_off[i] + i_e[q]);
            end loop;
          end loop;
          if ok then
            -- services in a row with the same person become one appointment
            v_plan := '[]'::jsonb; blk := null;
            for i in 1 .. n loop
              if blk is not null and (blk ->> 'staff_id')::uuid = s_id[pick[i]] then
                blk := jsonb_set(jsonb_set(blk, '{service_ids}', (blk -> 'service_ids') || to_jsonb(p_service_ids[i])),
                                 '{duration}', to_jsonb((blk ->> 'duration')::int + v_dur[i]));
              else
                if blk is not null then v_plan := v_plan || jsonb_build_array(blk); end if;
                blk := jsonb_build_object('staff_id', s_id[pick[i]], 'service_ids', jsonb_build_array(p_service_ids[i]), 'offset', v_off[i], 'duration', v_dur[i]);
              end if;
            end loop;
            v_plan := v_plan || jsonb_build_array(blk);
            v_first := s_id[pick[1]];
          end if;
        end if;

        if v_plan is not null then
          slot := make_time((t % 1440) / 60, t % 60, 0); staff_id := v_first; plan := v_plan;
          return next;
        end if;
      end if;
      t := t + v_step;
    end loop;
  end loop;
end;
$function$;

CREATE OR REPLACE FUNCTION public.booking_create(p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_id uuid, p_date date, p_time time without time zone, p_name text, p_phone text, p_email text, p_notes text, p_answers jsonb DEFAULT NULL::jsonb, p_staff_ids uuid[] DEFAULT NULL::uuid[], p_policy_ok boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.booking_owner(p_slug);
  prof profiles%rowtype;
  v_status text;
  v_name text := btrim(coalesce(p_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_ids uuid[];
  v_staff uuid[];
  v_extras int[] := '{}';
  v_sid uuid;
  v_q record;
  v_custom jsonb := '[]'::jsonb;
  v_opts jsonb := '{}'::jsonb;
  v_opt_price jsonb := '{}'::jsonb;
  v_opt_dur jsonb := '{}'::jsonb;
  v_plan jsonb; blk jsonb;
  v_group uuid;
  v_first uuid; v_id uuid;
  v_bids uuid[]; v_bstaff uuid; v_base int; v_dur int; v_btotal numeric;
  v_total numeric := 0;
  v_staff_names text; v_services text;
  i int;
begin
  if v_owner is null then raise exception 'BOOKING_UNAVAILABLE' using errcode = 'P0001'; end if;
  select * into prof from profiles where id = v_owner;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'INVALID_NAME' using errcode = 'P0001'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 6 or length(v_phone) > 30 then raise exception 'INVALID_PHONE' using errcode = 'P0001'; end if;
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'INVALID_EMAIL' using errcode = 'P0001'; end if;
  if prof.booking_require_email and v_email is null then raise exception 'EMAIL_REQUIRED' using errcode = 'P0001'; end if;
  if nullif(btrim(coalesce(prof.booking_policy, '')), '') is not null and not coalesce(p_policy_ok, false) then raise exception 'POLICY_REQUIRED' using errcode = 'P0001'; end if;

  -- each service once, in the order chosen
  select array_agg(x order by n) into v_ids from (select x, min(n) n from unnest(p_service_ids) with ordinality u(x, n) group by x) d;
  if coalesce(array_length(v_ids, 1), 0) = 0 or array_length(v_ids, 1) > 10 then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;

  -- who: the salon may hide the choice (always assigned) or require it
  if prof.booking_staff_choice = 'hidden' then
    v_staff := null;
  elsif p_staff_ids is not null and coalesce(array_length(p_staff_ids, 1), 0) = coalesce(array_length(p_service_ids, 1), 0) then
    select array_agg(p_staff_ids[array_position(p_service_ids, x)] order by n) into v_staff from unnest(v_ids) with ordinality u(x, n);
  elsif p_staff_id is not null then
    v_staff := array_fill(p_staff_id, array[array_length(v_ids, 1)]);
  end if;
  if prof.booking_staff_choice = 'required' and (v_staff is null or exists (select 1 from unnest(v_staff) x where x is null)) then
    raise exception 'STAFF_REQUIRED' using errcode = 'P0001';
  end if;

  -- options: validate answers for every service, extra time and price per service
  foreach v_sid in array v_ids loop
    select * into v_q from public.service_options_quote(v_owner, v_sid, coalesce(p_answers -> v_sid::text, '{}'::jsonb));
    if v_q.missing_required then raise exception 'OPTIONS_REQUIRED' using errcode = 'P0001'; end if;
    v_extras := v_extras || coalesce(v_q.duration_delta, 0)::int;
    v_opts := v_opts || jsonb_build_object(v_sid::text, v_q.summary);
    v_opt_price := v_opt_price || jsonb_build_object(v_sid::text, v_q.price_delta);
    v_opt_dur := v_opt_dur || jsonb_build_object(v_sid::text, v_q.duration_delta);
    select v_custom || coalesce((select jsonb_agg(x || jsonb_build_object('service_id', v_sid)) from jsonb_array_elements(v_q.summary) x), '[]'::jsonb)
      into v_custom;
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || p_date::text, 0));

  if (select count(distinct coalesce(a.group_id, a.id)) from public.appointments a
       where a.user_id = v_owner and a.source = 'online'
         and regexp_replace(coalesce(a.client_phone, ''), '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')
         and a.appointment_date >= (now() at time zone 'UTC')::date - 1
         and coalesce(a.status, 'pending') in ('pending', 'confirmed')) >= 3 then
    raise exception 'TOO_MANY_BOOKINGS' using errcode = 'P0001';
  end if;
  if (select count(distinct coalesce(a.group_id, a.id)) from public.appointments a
       where a.user_id = v_owner and a.source = 'online' and a.created_at > now() - interval '1 hour') >= 40 then
    raise exception 'RATE_LIMITED' using errcode = 'P0001';
  end if;

  select bp.plan into v_plan from public.booking_plan(p_slug, p_branch_id, v_ids, v_staff, p_date, v_extras) bp where bp.slot = p_time limit 1;
  if v_plan is null then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;

  v_status := case when prof.booking_auto_confirm then 'confirmed' else 'pending' end;
  if jsonb_array_length(v_plan) > 1 then v_group := gen_random_uuid(); end if;

  -- one appointment per person, back to back
  for blk in select * from jsonb_array_elements(v_plan) loop
    select array_agg(x::uuid) into v_bids from jsonb_array_elements_text(blk -> 'service_ids') x;
    v_bstaff := (blk ->> 'staff_id')::uuid;
    v_dur := (blk ->> 'duration')::int;
    select coalesce(sum(coalesce(s.duration, 30)), 30) into v_base from services s, unnest(v_bids) x where s.id = x;
    v_btotal := 0;
    foreach v_sid in array v_bids loop
      v_btotal := v_btotal + public.service_unit_price(v_owner, v_sid, v_bstaff) + coalesce((v_opt_price ->> v_sid::text)::numeric, 0);
    end loop;
    v_total := v_total + v_btotal;

    insert into public.appointments (user_id, client_name, client_phone, client_email, branch_id, staff_id, service_id,
                                     appointment_date, appointment_time, status, notes, source,
                                     total_amount, duration_override, customizations, group_id)
    values (v_owner, v_name, v_phone, v_email, p_branch_id, v_bstaff, v_bids[1],
            public.op_at(v_owner, p_branch_id, p_date, p_time, (blk ->> 'offset')::int)::date, public.op_at(v_owner, p_branch_id, p_date, p_time, (blk ->> 'offset')::int)::time, v_status,
            case when prof.booking_notes_enabled then nullif(left(btrim(coalesce(p_notes, '')), 1000), '') end, 'online',
            v_btotal, case when v_dur <> v_base then greatest(5, v_dur) end,
            (select jsonb_agg(c) from jsonb_array_elements(v_custom) c where (c ->> 'service_id')::uuid = any(v_bids)),
            v_group)
    returning id into v_id;
    v_first := coalesce(v_first, v_id);

    insert into public.appointment_services (appointment_id, service_id, user_id, price, options)
    select v_id, sid, v_owner,
           public.service_unit_price(v_owner, sid, v_bstaff) + coalesce((v_opt_price ->> sid::text)::numeric, 0),
           nullif(v_opts -> sid::text, '[]'::jsonb)
      from unnest(v_bids) with ordinality u(sid, n) order by n;
  end loop;

  if not exists (select 1 from public.clients c where c.user_id = v_owner
                   and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')) then
    insert into public.clients (user_id, name, phone, email) values (v_owner, v_name, v_phone, v_email)
    on conflict do nothing;
  end if;

  select string_agg(st.name, ' & ' order by (b ->> 'offset')::int) into v_staff_names
    from jsonb_array_elements(v_plan) b join public.staff st on st.id = (b ->> 'staff_id')::uuid;
  select string_agg(s.name, ', ' order by n) into v_services from unnest(v_ids) with ordinality u(x, n) join public.services s on s.id = u.x;

  insert into public.notifications (user_id, type, title, message, link)
  values (v_owner, 'new_appointment',
          case when prof.booking_auto_confirm then 'New online booking' else 'Online booking to confirm' end,
          v_name || ' booked ' || v_services || ' with ' || coalesce(v_staff_names, 'your team') || ' on ' ||
            to_char(public.op_at(v_owner, p_branch_id, p_date, p_time)::date, 'Dy DD Mon') || ' at ' || to_char(p_time, 'HH24:MI'),
          '/appointments');

  return jsonb_build_object(
    'id', v_first, 'status', v_status, 'staff_name', v_staff_names, 'services', v_services,
    'date', public.op_at(v_owner, p_branch_id, p_date, p_time)::date, 'time', to_char(p_time, 'HH24:MI'), 'owner_id', v_owner,
    'total', v_total, 'customizations', v_custom, 'appointments', jsonb_array_length(v_plan),
    'plan', v_plan
  );
end;
$function$;

CREATE OR REPLACE FUNCTION public.manage_booking_act(p_token uuid, p_action text, p_date date DEFAULT NULL::date, p_time time without time zone DEFAULT NULL::time without time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  a record; p record; info jsonb; v_staff uuid;
  v_old_date date; v_old_time time;
  v_appts uuid[];
begin
  info := public.manage_booking(p_token);
  if info is null then raise exception 'NOT_FOUND'; end if;
  select * into a from public.appointments where manage_token = p_token for update;
  select * into p from public.profiles where id = a.user_id;
  select array_agg(x.id) into v_appts from public.appointments x
   where x.id = a.id or (a.group_id is not null and x.group_id = a.group_id and x.user_id = a.user_id);
  v_old_date := (info -> 'appointment' ->> 'date')::date; v_old_time := (info -> 'appointment' ->> 'time')::time;

  if p_action = 'confirm' then
    if coalesce(a.status, 'pending') not in ('pending', 'confirmed') then raise exception 'NOT_ALLOWED'; end if;
    update public.appointments set client_confirmed_at = now() where id = any(v_appts) and coalesce(status, 'pending') in ('pending', 'confirmed');

  elsif p_action = 'cancel' then
    if not (info->>'can_change')::boolean then raise exception 'TOO_LATE'; end if;
    update public.appointments
       set status = 'cancelled',
           notes = btrim(coalesce(notes, '') || E'\n' || 'Cancelled by the client online')
     where id = any(v_appts) and coalesce(status, 'pending') in ('pending', 'confirmed');
    insert into public.notifications (user_id, type, title, message, link)
    values (a.user_id, 'new_appointment', 'Booking cancelled by client',
            a.client_name || ' cancelled ' || to_char(v_old_date, 'Dy DD Mon') || ' at ' || to_char(v_old_time, 'HH24:MI'), '/calendar');

  elsif p_action = 'reschedule' then
    if not (info->>'can_reschedule')::boolean then raise exception 'TOO_LATE'; end if;
    if p_date is null or p_time is null then raise exception 'SLOT_TAKEN'; end if;
    select s.staff_id into v_staff from public.manage_booking_slots(p_token, p_date) s where s.slot = p_time limit 1;
    if not found then raise exception 'SLOT_TAKEN'; end if;
    update public.appointments
       set appointment_date = public.op_at(a.user_id, a.branch_id, p_date, p_time)::date, appointment_time = p_time,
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
$function$;

CREATE OR REPLACE FUNCTION public.queue_sim(p_owner uuid, p_branch uuid, p_probe uuid[] DEFAULT NULL::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz text; v_now timestamp; v_today date; nowm int; v_dow int;
  cfg queue_settings;
  bh_o int; bh_c int; v_branch_hours boolean;
  s_id uuid[] := '{}'; s_name text[] := '{}'; s_ws int[] := '{}'; s_we int[] := '{}'; s_serving int[] := '{}'; s_until int[] := '{}';
  b_k int[] := '{}'; b_s int[] := '{}'; b_e int[] := '{}'; b_fix boolean[] := '{}';
  m int; k int; best int; best_k int; st int; r record; t record; seg record;
  shift int; mx int;
  out_t jsonb := '[]'::jsonb; out_s jsonb := '[]'::jsonb; out_p jsonb := '[]'::jsonb;
  probe_dur int;
  t_staff uuid[] := '{}'; t_start int[] := '{}';
begin
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = p_owner;
  v_now := now() at time zone v_tz;
  select o.day, o.nowm into v_today, nowm from public.op_now(p_owner, p_branch) o;   -- after midnight: still the evening's day
  v_dow := extract(dow from v_today)::int;
  cfg := public.queue_cfg(p_owner, p_branch);

  -- opening hours today: first opening → last closing (the break between sessions is blocked below)
  select min(x.s), max(x.e) into bh_o, bh_c from public.op_sessions(p_owner, p_branch, v_today) x;

  -- who works here today, and when (their own hours inside opening hours)
  for r in
    select sf.id, sf.name,
           (public.staff_window(sf.id, v_today)).has_schedule as has_sched, (public.staff_window(sf.id, v_today)).ws, (public.staff_window(sf.id, v_today)).we
      from staff sf where public.queue_staff_ok(sf, p_owner, p_branch) order by sf.name, sf.id
  loop
    s_id := s_id || r.id; s_name := s_name || r.name; s_serving := s_serving || 0; s_until := s_until || null::int;
    if bh_o is null then s_ws := s_ws || null::int; s_we := s_we || null::int;
    elsif r.has_sched then
      s_ws := s_ws || case when r.ws is null then null else greatest(r.ws, bh_o) end;
      s_we := s_we || case when r.we is null then null else least(r.we, bh_c) end;
    else s_ws := s_ws || bh_o; s_we := s_we || bh_c;
    end if;
  end loop;
  m := coalesce(array_length(s_id, 1), 0);

  if m > 0 then
    -- the break between two sessions: nobody can be booked into it
    for r in
      select g.ix as k, x.e as s, lead(x.s) over (order by x.s) as e
        from public.op_sessions(p_owner, p_branch, v_today) x cross join generate_series(1, m) g(ix)
    loop
      continue when r.e is null;
      b_k := b_k || r.k; b_s := b_s || r.s; b_e := b_e || r.e; b_fix := b_fix || false;
    end loop;
    -- appointments today (fixed); one being served right now counts from when it really started
    for r in
      select a.id, a.staff_id, a.status, a.started_at, a.appointment_date - v_today as dd,
             public.tmin(a.appointment_time) + 1440 * (a.appointment_date - v_today) as m0
        from appointments a
       where a.user_id = p_owner and a.appointment_date between v_today - 1 and v_today + 1 and a.staff_id = any(s_id)
         and coalesce(a.status, 'pending') not in ('cancelled', 'no_show', 'completed')
         and not exists (select 1 from queue_tickets q where q.appointment_id = a.id and q.status = 'done')
    loop
      k := array_position(s_id, r.staff_id);
      shift := 0;
      if r.status = 'in_service' and r.started_at is not null then
        shift := floor(extract(epoch from (r.started_at at time zone v_tz) - v_today::timestamp) / 60)::int - r.m0;
      end if;
      mx := null;
      for seg in select g.s + 1440 * r.dd + shift as s, g.e + 1440 * r.dd + shift as e from appointment_segments(r.id) g loop
        b_k := b_k || k; b_s := b_s || seg.s; b_e := b_e || seg.e; b_fix := b_fix || true;
        mx := greatest(coalesce(mx, seg.e), seg.e);
      end loop;
      if r.status = 'in_service' then
        -- running over (up to 15 min): assume 5 more minutes; longer means it's waiting for payment
        if mx is not null and mx <= nowm and mx > nowm - 15 then
          b_k := b_k || k; b_s := b_s || nowm; b_e := b_e || nowm + 5; b_fix := b_fix || true; mx := nowm + 5;
        end if;
        if mx is not null and mx > nowm then s_serving[k] := 1; s_until[k] := greatest(coalesce(s_until[k], mx), mx); end if;
      end if;
    end loop;
    -- time off
    for r in
      select x.k, public.tmin(b.starts) + 1440 * (b.block_date - v_today) as s, public.tmin(b.ends) + 1440 * (b.block_date - v_today) as e
        from blocked_times b join (select g.ix as k, s_id[g.ix] as sid from generate_series(1, m) g(ix)) x on (b.staff_id = x.sid or b.staff_id is null)
       where b.owner_id = p_owner and b.block_date between v_today and v_today + 1 and (b.branch_id is null or b.branch_id is not distinct from p_branch)
    loop
      b_k := b_k || r.k; b_s := b_s || r.s; b_e := b_e || r.e; b_fix := b_fix || true;
    end loop;
    -- called (not started yet): that person is about to serve them
    for t in
      select q.* from queue_tickets q
       where q.owner_id = p_owner and q.branch_id is not distinct from p_branch and q.day = v_today and q.status = 'called' and q.staff_id = any(s_id)
       order by q.sort_key
    loop
      k := array_position(s_id, t.staff_id);
      st := public.q_fit(k, nowm, t.duration, -1, 100000, b_k, b_s, b_e, b_fix, cfg.overrun_minutes);
      st := coalesce(st, nowm);
      b_k := b_k || k; b_s := b_s || st; b_e := b_e || st + t.duration; b_fix := b_fix || false;
      t_staff := t_staff || t.staff_id; t_start := t_start || st;
      out_t := out_t || jsonb_build_object('id', t.id, 'staff_id', t.staff_id, 'start', st, 'end', st + t.duration);
      s_serving[k] := greatest(s_serving[k], 1);
    end loop;
  end if;

  -- waiting tickets, in queue order: the chosen person, else whoever can start soonest
  for t in
    select q.* from queue_tickets q
     where q.owner_id = p_owner and q.branch_id is not distinct from p_branch and q.day = v_today and q.status = 'waiting'
     order by q.sort_key, q.number
  loop
    best := null; best_k := null;
    for k in 1 .. m loop
      continue when t.preferred_staff_id is not null and s_id[k] <> t.preferred_staff_id;
      continue when not public.staff_does_all(s_id[k], t.service_ids);
      st := public.q_fit(k, nowm, t.duration, s_ws[k], s_we[k], b_k, b_s, b_e, b_fix, cfg.overrun_minutes);
      if st is not null and (best is null or st < best) then best := st; best_k := k; end if;
    end loop;
    if best_k is not null then
      b_k := b_k || best_k; b_s := b_s || best; b_e := b_e || best + t.duration; b_fix := b_fix || false;
      t_staff := t_staff || s_id[best_k]; t_start := t_start || best;
    end if;
    out_t := out_t || jsonb_build_object('id', t.id, 'staff_id', case when best_k is not null then s_id[best_k] end, 'start', best,
                                         'end', case when best is not null then best + t.duration end);
  end loop;

  -- people ahead: tickets planned with the same person that start earlier
  select coalesce(jsonb_agg(x || jsonb_build_object('ahead', (
           select count(*) from jsonb_array_elements(out_t) y
            where y ->> 'staff_id' = x ->> 'staff_id' and (y ->> 'start')::int < (x ->> 'start')::int))), '[]'::jsonb)
    into out_t from jsonb_array_elements(out_t) x;

  -- when could each person start the asked-for services for someone joining now?
  if p_probe is not null and cardinality(p_probe) > 0 then
    select coalesce(sum(coalesce(s.duration, 30)), 0)::int into probe_dur from services s where s.id = any(p_probe) and s.user_id = p_owner;
    probe_dur := greatest(probe_dur, 5);
  end if;
  for k in 1 .. m loop
    if probe_dur is not null then
      st := case when public.staff_does_all(s_id[k], p_probe) then public.q_fit(k, nowm, probe_dur, s_ws[k], s_we[k], b_k, b_s, b_e, b_fix, cfg.overrun_minutes) end;
      out_p := out_p || jsonb_build_object('staff_id', s_id[k], 'start', st, 'does', public.staff_does_all(s_id[k], p_probe));
    end if;
    out_s := out_s || jsonb_build_object('id', s_id[k], 'name', s_name[k], 'works_from', s_ws[k], 'works_until', s_we[k],
      'working_now', s_ws[k] is not null and nowm >= s_ws[k] - 5 and nowm < s_we[k],
      'serving', s_serving[k] = 1, 'serving_until', s_until[k],
      'waiting', (select count(*) from unnest(t_staff) z where z = s_id[k]));
  end loop;

  return jsonb_build_object('now', nowm, 'today', v_today, 'opens', bh_o, 'closes', bh_c, 'duration', probe_dur,
                            'staff', out_s, 'tickets', out_t, 'probe', out_p);
end $function$;

-- ─── C3 / A4 / B2. Operating day in the queue, own locations, customer photos ───
CREATE OR REPLACE FUNCTION public.queue_expire(p_owner uuid, p_branch uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare cfg queue_settings := public.queue_cfg(p_owner, p_branch); t record; n int := 0; v_key numeric;
begin
  -- tickets left from earlier days (customers who never came back): closed, not counted as served (26 Dec)
  update queue_tickets q set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Day ended', updated_at = now()
   where q.owner_id = p_owner and q.status in ('waiting', 'called')
     and q.day < public.op_today(p_owner, q.branch_id);
  for t in
    select * from queue_tickets q
     where q.owner_id = p_owner and q.branch_id is not distinct from p_branch and q.status = 'called'
       and q.called_at < now() - make_interval(mins => cfg.grace_minutes)
     for update skip locked
  loop
    perform public.queue_missed(t.id, cfg);
    n := n + 1;
  end loop;
  return n;
end $function$;

CREATE OR REPLACE FUNCTION public.queue_busy(p_owner uuid, p_date date)
 RETURNS TABLE(staff_id uuid, s integer, e integer)
 LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare b record; x jsonb;
begin
  -- only for the operating day that's happening now, per location
  for b in select distinct q.branch_id from queue_tickets q
            where q.owner_id = p_owner and q.day = p_date and q.status in ('waiting', 'called') loop
    continue when p_date is distinct from public.op_today(p_owner, b.branch_id);
    for x in select * from jsonb_array_elements(public.queue_sim(p_owner, b.branch_id) -> 'tickets') loop
      if x ->> 'staff_id' is not null and x ->> 'start' is not null then
        staff_id := (x ->> 'staff_id')::uuid; s := (x ->> 'start')::int; e := (x ->> 'end')::int;
        return next;
      end if;
    end loop;
  end loop;
end $function$;

CREATE OR REPLACE FUNCTION public.queue_join_core(p_owner uuid, p_branch uuid, p_name text, p_phone text, p_email text, p_service_ids uuid[], p_staff_id uuid, p_source text, p_notes text, p_public boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  cfg queue_settings := public.queue_cfg(p_owner, p_branch);
  v_tz text; v_today date; v_name text := btrim(coalesce(p_name, '')); v_phone text := btrim(coalesce(p_phone, ''));
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_ids uuid[]; v_dur int; v_num int; t queue_tickets%rowtype; sim jsonb; x jsonb; v_client uuid;
begin
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'INVALID_NAME'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 6 or length(v_phone) > 30 then raise exception 'INVALID_PHONE'; end if;
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'INVALID_EMAIL'; end if;
  select array_agg(d.sid order by d.pos) into v_ids from (select u.sid, min(u.pos) pos from unnest(p_service_ids) with ordinality u(sid, pos) group by u.sid) d;
  if coalesce(cardinality(v_ids), 0) = 0 or cardinality(v_ids) > 10 then raise exception 'SERVICES_REQUIRED'; end if;
  select count(*), sum(coalesce(duration, 30)) into strict v_num, v_dur from services where id = any(v_ids) and user_id = p_owner and (not p_public or online_bookable);
  if v_num <> cardinality(v_ids) then raise exception 'SERVICES_REQUIRED'; end if;
  if p_staff_id is not null and not exists (select 1 from staff st where st.id = p_staff_id and public.queue_staff_ok(st, p_owner, p_branch) and public.staff_does_all(st.id, v_ids)) then
    raise exception 'STAFF_NOT_ELIGIBLE';
  end if;

  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = p_owner;
  v_today := public.op_today(p_owner, p_branch);
  perform pg_advisory_xact_lock(hashtextextended(p_owner::text || v_today::text, 0));
  perform public.queue_expire(p_owner, p_branch);

  if p_public then
    if not cfg.checkin_enabled then raise exception 'CHECKIN_OFF'; end if;
    if not cfg.remote_join and p_source <> 'kiosk' then raise exception 'CHECKIN_AT_SALON'; end if;
    if (select count(*) from queue_tickets q where q.owner_id = p_owner and q.branch_id is not distinct from p_branch and q.day = v_today and q.status = 'waiting') >= cfg.max_waiting then
      raise exception 'QUEUE_FULL';
    end if;
    if (select count(*) from queue_tickets q where q.owner_id = p_owner and q.branch_id is not distinct from p_branch and q.joined_at > now() - interval '10 minutes' and q.source <> 'staff') >= 30 then
      raise exception 'RATE_LIMITED';
    end if;
  end if;
  -- one place in the queue per phone number
  if exists (select 1 from queue_tickets q where q.owner_id = p_owner and q.day = v_today and q.status in ('waiting', 'called', 'in_service')
               and public.phone_key(q.client_phone) = public.phone_key(v_phone)) then
    raise exception 'ALREADY_IN_QUEUE';
  end if;

  select coalesce(max(number), 0) + 1 into v_num from queue_tickets q
   where q.owner_id = p_owner and q.branch_id is not distinct from p_branch and q.day = v_today;
  -- known client (matched by phone), else a new client record
  select c.id into v_client from clients c
   where c.user_id = p_owner and public.phone_key(c.phone) = public.phone_key(v_phone) limit 1;
  if v_client is null then
    insert into clients (user_id, name, phone, email) values (p_owner, v_name, v_phone, v_email) on conflict do nothing returning id into v_client;
  end if;

  insert into queue_tickets (owner_id, branch_id, day, number, client_name, client_phone, client_email, service_ids, duration,
                             preferred_staff_id, sort_key, source, notes, created_by)
  values (p_owner, p_branch, v_today, v_num, v_name, v_phone, v_email, v_ids, greatest(v_dur, 5),
          p_staff_id, extract(epoch from clock_timestamp())::numeric, p_source, nullif(left(btrim(coalesce(p_notes, '')), 500), ''), auth.uid())
  returning * into t;

  -- someone must be able to fit them in today (a team member adding by hand may still queue them)
  sim := public.queue_sim(p_owner, p_branch);
  select y into x from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = t.id::text;
  if p_public and (x ->> 'start') is null then raise exception 'NO_TIME_TODAY'; end if;

  if p_public then
    insert into notifications (user_id, type, title, message, link)
    values (p_owner, 'new_appointment', 'Joined the queue', v_name || ' joined the queue (#' || v_num || ')', '/queue');
  end if;
  return jsonb_build_object('id', t.id, 'token', t.token, 'number', t.number,
    'wait', case when x ->> 'start' is null then null else greatest((x ->> 'start')::int - (sim ->> 'now')::int, 0) end,
    'staff_id', x ->> 'staff_id', 'ahead', (x ->> 'ahead')::int);
end $function$;

CREATE OR REPLACE FUNCTION public.queue_act(p_ticket uuid, p_action text, p_staff uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id(); t queue_tickets%rowtype; cfg queue_settings; v_today date; v_tz text;
  v_staff uuid; v_me uuid; v_appt uuid; v_now timestamp; v_other queue_tickets%rowtype; v_res text; v_total numeric;
begin
  select * into t from queue_tickets where id = p_ticket and owner_id = v_owner;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  if p_action in ('up', 'down') or public.has_perm(v_owner, 'queue') then
    perform public.queue_guard(v_owner, t.branch_id, case when p_action in ('up', 'down') then 'queue_manage' else 'queue' end);
  else
    -- a team member on their own phone: only their own customers, only these steps (25 Dec)
    v_me := public.my_staff_id(v_owner);
    if v_me is null or p_action not in ('call', 'recall', 'uncall', 'missed', 'start', 'complete')
       or (p_staff is not null and p_staff <> v_me)
       or not coalesce(t.staff_id = v_me
                       or (t.status = 'waiting' and t.staff_id is null
                           and (t.preferred_staff_id = v_me or (t.preferred_staff_id is null and public.staff_does_all(v_me, t.service_ids)))), false) then
      raise exception 'NOT_ALLOWED';
    end if;
    perform public.queue_guard_staff(v_owner, t.branch_id, v_me);
    p_staff := v_me;
  end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  v_now := now() at time zone v_tz; v_today := public.op_today(v_owner, t.branch_id);
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || v_today::text, 0));
  select * into t from queue_tickets where id = p_ticket for update;
  cfg := public.queue_cfg(v_owner, t.branch_id);
  v_staff := coalesce(p_staff, t.staff_id, t.preferred_staff_id);

  if p_action = 'call' then
    if t.status not in ('waiting', 'called') then raise exception 'NOT_ALLOWED'; end if;
    if v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
    if not public.staff_does_all(v_staff, t.service_ids) then raise exception 'STAFF_NOT_ELIGIBLE'; end if;
    update queue_tickets set status = 'called', staff_id = v_staff, station_id = public.staff_station(v_staff), called_at = now(), updated_at = now() where id = t.id;
  elsif p_action = 'recall' then
    if t.status <> 'called' then raise exception 'NOT_ALLOWED'; end if;
    update queue_tickets set called_at = now(), updated_at = now() where id = t.id;
  elsif p_action = 'uncall' then
    if t.status <> 'called' then raise exception 'NOT_ALLOWED'; end if;
    update queue_tickets set status = 'waiting', staff_id = null, station_id = null, called_at = null, updated_at = now() where id = t.id;
  elsif p_action = 'missed' then
    if t.status not in ('called', 'waiting') then raise exception 'NOT_ALLOWED'; end if;
    v_res := public.queue_missed(t.id, cfg);
  elsif p_action = 'start' then
    if t.status not in ('waiting', 'called') then raise exception 'NOT_ALLOWED'; end if;
    if v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
    if not public.staff_does_all(v_staff, t.service_ids) then raise exception 'STAFF_NOT_ELIGIBLE'; end if;
    if exists (select 1 from queue_tickets q where q.owner_id = v_owner and q.day = v_today and q.staff_id = v_staff and q.status = 'in_service') then
      raise exception 'STAFF_BUSY';
    end if;
    -- a normal appointment from now: calendar, checkout, commission and reports as usual
    select coalesce(sum(public.service_unit_price(v_owner, x, v_staff)), 0) into v_total from unnest(t.service_ids) x;
    insert into appointments (user_id, client_name, client_phone, client_email, branch_id, staff_id, service_id,
                              appointment_date, appointment_time, status, source, notes, total_amount, arrived_at, started_at)
    values (v_owner, t.client_name, t.client_phone, t.client_email, t.branch_id, v_staff, t.service_ids[1],
            v_now::date, date_trunc('minute', v_now)::time, 'in_service', 'queue',
            'Walk-in #' || t.number || coalesce(E'\n' || t.notes, ''), v_total, t.joined_at, now())
    returning id into v_appt;
    insert into appointment_services (appointment_id, service_id, user_id, price)
    select v_appt, x, v_owner, public.service_unit_price(v_owner, x, v_staff) from unnest(t.service_ids) with ordinality u(x, n) order by n;
    update queue_tickets set status = 'in_service', staff_id = v_staff, station_id = public.staff_station(v_staff), called_at = coalesce(called_at, now()),
           started_at = now(), appointment_id = v_appt, updated_at = now() where id = t.id;
  elsif p_action = 'complete' then
    if t.status <> 'in_service' then raise exception 'NOT_ALLOWED'; end if;
    update queue_tickets set status = 'done', finished_at = now(), updated_at = now() where id = t.id;
    -- the chair is free from now: the appointment's length becomes what it really took
    update appointments set duration_override = greatest(5, ceil(extract(epoch from (now() - coalesce(t.started_at, now()))) / 60)::int)
     where id = t.appointment_id and status = 'in_service';
  elsif p_action = 'cancel' then
    if t.status not in ('waiting', 'called') then raise exception 'NOT_ALLOWED'; end if;
    update queue_tickets set status = 'cancelled', cancelled_at = now(), cancel_reason = nullif(left(btrim(coalesce(p_reason, '')), 200), ''),
           updated_at = now() where id = t.id;
  elsif p_action = 'reassign' then
    if t.status not in ('waiting', 'called') then raise exception 'NOT_ALLOWED'; end if;
    if p_staff is not null and not exists (select 1 from staff st where st.id = p_staff and public.queue_staff_ok(st, v_owner, t.branch_id) and public.staff_does_all(st.id, t.service_ids)) then
      raise exception 'STAFF_NOT_ELIGIBLE';
    end if;
    update queue_tickets set preferred_staff_id = p_staff,
           staff_id = case when status = 'called' then coalesce(p_staff, staff_id) end, updated_at = now() where id = t.id;
  elsif p_action in ('up', 'down') then
    if t.status <> 'waiting' then raise exception 'NOT_ALLOWED'; end if;
    select * into v_other from queue_tickets q
     where q.owner_id = v_owner and q.branch_id is not distinct from t.branch_id and q.day = t.day and q.status = 'waiting' and q.id <> t.id
       and case when p_action = 'up' then q.sort_key < t.sort_key else q.sort_key > t.sort_key end
     order by case when p_action = 'up' then -q.sort_key else q.sort_key end limit 1 for update;
    if v_other.id is not null then
      update queue_tickets set sort_key = v_other.sort_key, updated_at = now() where id = t.id;
      update queue_tickets set sort_key = t.sort_key, updated_at = now() where id = v_other.id;
    end if;
  else
    raise exception 'NOT_ALLOWED';
  end if;

  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'queue_' || p_action, 'queue_ticket', t.id::text,
          jsonb_build_object('number', t.number, 'client', t.client_name, 'staff', (select name from staff where id = coalesce(p_staff, v_staff)), 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  return jsonb_build_object('id', t.id, 'status', (select status from queue_tickets where id = t.id), 'appointment_id', coalesce(v_appt, t.appointment_id));
end $function$;

CREATE OR REPLACE FUNCTION public.staff_station(p_staff uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select coalesce(
    (select x.station_id from queue_staff_station x join staff st on st.id = x.staff_id join profiles p on p.id = st.user_id
       join queue_stations s on s.id = x.station_id and s.is_active
      where x.staff_id = p_staff and x.day = public.op_today(st.user_id, null)),
    (select st.default_station_id from staff st join queue_stations s on s.id = st.default_station_id and s.is_active where st.id = p_staff))
$function$;

CREATE OR REPLACE FUNCTION public.queue_display(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare d queue_displays%rowtype; p profiles%rowtype; v_today date; cfg queue_settings; sim jsonb;
begin
  select * into d from queue_displays where token = p_token;
  if d.id is null then return null; end if;
  select * into p from profiles where id = d.owner_id;
  if not public.account_is_active(d.owner_id) then return null; end if;
  v_today := public.op_today(d.owner_id, d.branch_id);
  cfg := public.queue_cfg(d.owner_id, d.branch_id);
  sim := public.queue_sim(d.owner_id, d.branch_id);
  return jsonb_build_object(
    'business', jsonb_build_object('name', coalesce(p.salon_name, 'Salon'), 'logo', p.salon_logo_url, 'color', p.salon_primary_color,
                                   'time_format', coalesce(p.time_format, '12h'), 'locale', coalesce(p.locale, 'en-US')),
    'branch', (select b.name from branches b where b.id = d.branch_id),
    -- the join link (QR on screen) only when customers may check themselves in
    'join', case when cfg.checkin_enabled and p.booking_enabled and p.booking_slug is not null
                 then jsonb_build_object('slug', p.booking_slug, 'branch', coalesce((select b.slug from branches b where b.id = d.branch_id), 'main')) end,
    'now', sim -> 'now',
    'serving', coalesce((select jsonb_agg(jsonb_build_object(
        'number', q.number, 'name', public.queue_short_name(q.client_name), 'status', q.status,
        'staff', split_part(btrim(st.name), ' ', 1), 'photo', public.customer_photo(d.owner_id, st.photo_url), 'station', s.name, 'since', coalesce(q.started_at, q.called_at)) order by q.status = 'called' desc, q.called_at desc)
      from queue_tickets q left join staff st on st.id = q.staff_id left join queue_stations s on s.id = q.station_id
      where q.owner_id = d.owner_id and q.branch_id is not distinct from d.branch_id and q.day = v_today and q.status in ('called', 'in_service')), '[]'::jsonb),
    'next', coalesce((select jsonb_agg(x order by (x ->> 'pos')::numeric) from (
        select jsonb_build_object('number', q.number, 'name', public.queue_short_name(q.client_name), 'pos', q.sort_key,
               'wait', (select greatest((y ->> 'start')::int - (sim ->> 'now')::int, 0) from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = q.id::text)) x
          from queue_tickets q
         where q.owner_id = d.owner_id and q.branch_id is not distinct from d.branch_id and q.day = v_today and q.status = 'waiting'
         order by q.sort_key limit 8) z), '[]'::jsonb),
    'waiting', (select count(*) from queue_tickets q where q.owner_id = d.owner_id and q.branch_id is not distinct from d.branch_id and q.day = v_today and q.status = 'waiting'));
end $function$;

CREATE OR REPLACE FUNCTION public.my_set_station(p_station uuid, p_staff uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_owner uuid := public.get_effective_owner_id(); v_staff uuid := coalesce(p_staff, public.my_staff_id(v_owner)); v_today date;
begin
  if v_staff is null or not public.queue_can_serve(v_owner, v_staff) then raise exception 'NOT_ALLOWED'; end if;
  if p_station is not null and not exists (select 1 from queue_stations s where s.id = p_station and s.owner_id = v_owner and s.is_active
                                             and (s.branch_id is null or public.can_access_branch(s.branch_id))) then raise exception 'NOT_FOUND'; end if;
  v_today := public.op_today(v_owner, null);
  insert into queue_staff_station (staff_id, owner_id, station_id, day) values (v_staff, v_owner, p_station, v_today)
  on conflict (staff_id) do update set station_id = excluded.station_id, day = excluded.day;
  -- whoever they're serving or calling right now moves with them
  update queue_tickets set station_id = p_station, updated_at = now()
   where owner_id = v_owner and staff_id = v_staff and day = v_today and status in ('called', 'in_service');
end $function$;

CREATE OR REPLACE FUNCTION public.queue_call_next(p_branch uuid, p_staff uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_owner uuid := public.get_effective_owner_id(); v_today date; t queue_tickets%rowtype;
begin
  perform public.queue_guard_staff(v_owner, p_branch, p_staff);
  v_today := public.op_today(v_owner, p_branch);
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || v_today::text, 0));
  perform public.queue_expire(v_owner, p_branch);
  if not exists (select 1 from staff st where st.id = p_staff and public.queue_staff_ok(st, v_owner, p_branch)) then raise exception 'STAFF_NOT_ELIGIBLE'; end if;
  if exists (select 1 from queue_tickets q where q.owner_id = v_owner and q.day = v_today and q.staff_id = p_staff and q.status = 'called') then
    raise exception 'ALREADY_CALLED';
  end if;
  select * into t from queue_tickets q
   where q.owner_id = v_owner and q.branch_id is not distinct from p_branch and q.day = v_today and q.status = 'waiting'
     and (q.preferred_staff_id = p_staff or (q.preferred_staff_id is null and public.staff_does_all(p_staff, q.service_ids)))
   order by q.sort_key, q.number limit 1 for update;
  if t.id is null then raise exception 'QUEUE_EMPTY'; end if;
  update queue_tickets set status = 'called', staff_id = p_staff, station_id = public.staff_station(p_staff), called_at = now(), updated_at = now() where id = t.id;
  return jsonb_build_object('id', t.id, 'number', t.number, 'client_name', t.client_name);
end $function$;

CREATE OR REPLACE FUNCTION public.queue_report(p_branch uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id(); v_money boolean; v_tz text;
begin
  if v_owner is null or not (public.has_perm(v_owner, 'queue_manage') or public.has_perm(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'BAD_RANGE'; end if;
  if p_branch is not null and not exists (select 1 from branches b where b.id = p_branch and b.user_id = v_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_branch is not null and not public.can_access_branch(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  v_money := public.has_perm(v_owner, 'reports_pnl');
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  return (
    with t as (
      select q.*,
             -- minutes from joining until called (or started, if started without calling)
             case when coalesce(q.called_at, q.started_at) is not null and q.status in ('in_service', 'done')
                  then extract(epoch from coalesce(q.called_at, q.started_at) - q.joined_at) / 60 end as wait_min,
             case when q.status = 'done' and q.started_at is not null and q.finished_at is not null
                  then extract(epoch from q.finished_at - q.started_at) / 60 end as service_min,
             (select w.total from walk_ins w where w.appointment_id = q.appointment_id and w.refunded_at is null and q.appointment_id is not null
               order by w.created_at limit 1) as paid_total
        from queue_tickets q
       where q.owner_id = v_owner and q.day between p_from and p_to
         and (case when p_branch is not null then q.branch_id = p_branch
                   else (q.branch_id is null or public.can_access_branch(q.branch_id)) end)
    )
    select jsonb_build_object(
      'from', p_from, 'to', p_to, 'money', v_money,
      'today', public.op_today(v_owner, p_branch),
      'format', (select jsonb_build_object('currency', coalesce(salon_currency, 'USD'), 'locale', coalesce(locale, 'en-US'), 'time_format', coalesce(time_format, '12h'))
                   from profiles where id = v_owner),
      'totals', (select jsonb_build_object(
          'joined', count(*),
          'served', count(*) filter (where status = 'done'),
          'in_progress', count(*) filter (where status in ('waiting', 'called', 'in_service')),
          'no_show', count(*) filter (where status = 'no_show'),
          'left', count(*) filter (where status = 'cancelled' and cancel_reason = 'Cancelled by the customer'),
          'removed', count(*) filter (where status = 'cancelled' and coalesce(cancel_reason, '') not in ('Cancelled by the customer', 'Day ended')),
          'day_ended', count(*) filter (where status = 'cancelled' and cancel_reason = 'Day ended'),
          'missed_once', count(*) filter (where missed > 0),
          'asked_for_someone', count(*) filter (where preferred_staff_id is not null),
          'avg_wait', round(avg(wait_min)::numeric, 1),
          'median_wait', round((percentile_cont(0.5) within group (order by wait_min))::numeric, 1),
          'within_15', count(*) filter (where wait_min <= 15),
          'with_wait', count(wait_min),
          'avg_service', round(avg(service_min)::numeric, 1),
          'paid', count(*) filter (where paid_total is not null),
          'sales', case when v_money then coalesce(sum(paid_total), 0) end) from t),
      'sources', (select coalesce(jsonb_object_agg(source, n), '{}'::jsonb) from (select source, count(*) n from t group by source) s),
      'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'joined', coalesce(x.joined, 0), 'served', coalesce(x.served, 0),
                                                       'avg_wait', x.avg_wait) order by d), '[]'::jsonb)
                 from generate_series(p_from, p_to, interval '1 day') d
                 left join (select day, count(*) joined, count(*) filter (where status = 'done') served, round(avg(wait_min)::numeric, 1) avg_wait
                              from t group by day) x on x.day = d::date),
      'hours', (select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'joined', coalesce(x.n, 0), 'avg_wait', x.avg_wait) order by h), '[]'::jsonb)
                  from generate_series(0, 23) h
                  left join (select extract(hour from joined_at at time zone v_tz)::int hr, count(*) n, round(avg(wait_min)::numeric, 1) avg_wait
                               from t group by 1) x on x.hr = h),
      'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'served', x.served, 'asked_for', x.asked,
                                                        'avg_service', x.avg_service, 'avg_wait', x.avg_wait,
                                                        'sales', case when v_money then x.sales end) order by x.served desc, s.name), '[]'::jsonb)
                  from (select staff_id, count(*) filter (where status = 'done') served, count(*) filter (where preferred_staff_id = staff_id) asked,
                               round(avg(service_min)::numeric, 1) avg_service, round(avg(wait_min)::numeric, 1) avg_wait, coalesce(sum(paid_total), 0) sales
                          from t where staff_id is not null and status in ('done', 'in_service') group by staff_id) x
                  join staff s on s.id = x.staff_id),
      'services', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'count', x.n) order by x.n desc, v.name), '[]'::jsonb)
                     from (select u.sid, count(*) n from t, unnest(t.service_ids) u(sid) where t.status = 'done' group by u.sid order by n desc limit 10) x
                     join services v on v.id = x.sid)
    ) );
end $function$;

CREATE OR REPLACE FUNCTION public.my_queue(p_branch uuid DEFAULT NULL::uuid, p_staff uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id(); v_staff uuid; st staff%rowtype; v_branch uuid; v_today date; sim jsonb; nowm int;
  v_branches jsonb;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  v_staff := coalesce(p_staff, public.my_staff_id(v_owner));
  if v_staff is null then
    -- not linked to a staff record: the queue team can pick someone, others get an explanation
    return jsonb_build_object('linked', false, 'can_pick', public.has_perm(v_owner, 'queue'),
      'staff', case when public.has_perm(v_owner, 'queue') then (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.name), '[]'::jsonb)
                    from staff s where s.user_id = v_owner and coalesce(s.is_active, true) and s.provides_services) end);
  end if;
  if not public.queue_can_serve(v_owner, v_staff) then raise exception 'NOT_ALLOWED'; end if;
  select * into st from staff where id = v_staff and user_id = v_owner;
  if st.id is null then raise exception 'NOT_FOUND'; end if;

  select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name) order by b.name), '[]'::jsonb) into v_branches
    from branches b where b.user_id = v_owner and (st.branch_ids is null or cardinality(st.branch_ids) = 0 or b.id = any(st.branch_ids))
     and public.can_access_branch(b.id);   -- and the signed-in user's own locations (27 Dec)
  if jsonb_array_length(v_branches) = 0 and exists (select 1 from branches b where b.user_id = v_owner) then raise exception 'NO_LOCATION'; end if;
  v_today := public.op_today(v_owner, null);
  v_branch := case
    when p_branch is not null and exists (select 1 from jsonb_array_elements(v_branches) x where x ->> 'id' = p_branch::text) then p_branch
    -- otherwise where someone is waiting for them today, else their first location
    else coalesce((select q.branch_id from queue_tickets q where q.owner_id = v_owner and q.day = v_today and q.status = 'waiting'
                     and q.preferred_staff_id = v_staff and exists (select 1 from jsonb_array_elements(v_branches) x where x ->> 'id' = q.branch_id::text)
                   order by q.sort_key limit 1),
                  -- or where they last served today
                  (select q.branch_id from queue_tickets q where q.owner_id = v_owner and q.day = v_today and q.staff_id = v_staff
                     and exists (select 1 from jsonb_array_elements(v_branches) x where x ->> 'id' = q.branch_id::text)
                   order by coalesce(q.finished_at, q.started_at, q.called_at) desc nulls last limit 1),
                  (select (x ->> 'id')::uuid from jsonb_array_elements(v_branches) x limit 1)) end;
  -- where they're serving / calling right now wins
  v_branch := coalesce((select q.branch_id from queue_tickets q where q.owner_id = v_owner and q.staff_id = v_staff and q.status in ('called', 'in_service')
                         and exists (select 1 from jsonb_array_elements(v_branches) x where x ->> 'id' = q.branch_id::text)
                         and q.day = v_today limit 1), v_branch);
  perform public.queue_guard_staff(v_owner, v_branch, v_staff);
  perform public.queue_expire(v_owner, v_branch);
  sim := public.queue_sim(v_owner, v_branch);
  v_today := (sim ->> 'today')::date; nowm := (sim ->> 'now')::int;

  return jsonb_build_object(
    'linked', true, 'now', nowm, 'today', v_today, 'branch_id', v_branch, 'branches', v_branches,
    'time_format', (select coalesce(time_format, '12h') from profiles where id = v_owner),
    'me', jsonb_build_object('id', st.id, 'name', st.name, 'photo', st.photo_url, 'station_id', public.staff_station(st.id),
                             'state', (select y from jsonb_array_elements(sim -> 'staff') y where y ->> 'id' = st.id::text)),
    'stations', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.sort, s.name)
                 from queue_stations s where s.owner_id = v_owner and s.is_active and s.branch_id is not distinct from v_branch), '[]'::jsonb),
    'mine', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'number', q.number, 'status', q.status, 'client_name', q.client_name, 'notes', q.notes,
        'services', (select string_agg(s.name, ', ' order by u.n) from unnest(q.service_ids) with ordinality u(id, n) join services s on s.id = u.id),
        'duration', q.duration, 'called_at', q.called_at, 'started_at', q.started_at, 'missed', q.missed) order by q.status desc)
      from queue_tickets q where q.owner_id = v_owner and q.day = v_today and q.staff_id = v_staff and q.status in ('called', 'in_service')), '[]'::jsonb),
    -- who they could call next: asked for them, or "anyone" whose services they do — in queue order
    'next', coalesce((select jsonb_agg(x order by (x ->> 'pos')::numeric) from (
        select jsonb_build_object('id', q.id, 'number', q.number, 'client_name', public.queue_short_name(q.client_name),
               'services', (select string_agg(s.name, ', ' order by u.n) from unnest(q.service_ids) with ordinality u(id, n) join services s on s.id = u.id),
               'for_me', q.preferred_staff_id = v_staff, 'duration', q.duration, 'joined_at', q.joined_at, 'pos', q.sort_key,
               'planned_me', (select y ->> 'staff_id' from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = q.id::text) = v_staff::text,
               'start', (select (y ->> 'start')::int from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = q.id::text)) x
          from queue_tickets q
         where q.owner_id = v_owner and q.branch_id is not distinct from v_branch and q.day = v_today and q.status = 'waiting'
           and (q.preferred_staff_id = v_staff or (q.preferred_staff_id is null and public.staff_does_all(v_staff, q.service_ids)))
         order by q.sort_key limit 10) z), '[]'::jsonb),
    'waiting_total', (select count(*) from queue_tickets q where q.owner_id = v_owner and q.branch_id is not distinct from v_branch and q.day = v_today and q.status = 'waiting'),
    -- their booked clients still to come today
    'appointments', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'time', to_char(a.appointment_time, 'HH24:MI'), 'client_name', a.client_name, 'status', a.status,
        'services', coalesce((select string_agg(s.name, ', ') from appointment_services x join services s on s.id = x.service_id where x.appointment_id = a.id),
                             (select s.name from services s where s.id = a.service_id))) order by a.appointment_time)
      from appointments a where a.user_id = v_owner and a.appointment_date = v_today and a.staff_id = v_staff and a.source <> 'queue'
        and a.status in ('pending', 'confirmed', 'arrived', 'in_service')), '[]'::jsonb),
    'done_today', (select count(*) from queue_tickets q where q.owner_id = v_owner and q.day = v_today and q.staff_id = v_staff and q.status = 'done'));
end $function$;

CREATE OR REPLACE FUNCTION public.queue_guard_staff(p_owner uuid, p_branch uuid, p_staff uuid)
 RETURNS void
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if p_owner is null or not public.queue_can_serve(p_owner, p_staff) then raise exception 'NOT_ALLOWED'; end if;
  if p_branch is not null and not exists (select 1 from branches b where b.id = p_branch and b.user_id = p_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  -- a team member serving their own customers may work at any location they're set up for
  -- everyone, including a stylist on their phone, stays inside their own locations (27 Dec)
  if p_branch is not null and not public.can_access_branch(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
end $function$;

CREATE OR REPLACE FUNCTION public.booking_page(p_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      'today', public.op_today(p.id, null),
      'level_pricing', p.level_pricing_enabled,
      'waitlist', p.booking_waitlist_enabled,
      'change_hours', p.booking_change_hours,
      'show_prices', p.booking_show_prices,
      'show_durations', p.booking_show_durations,
      'staff_choice', p.booking_staff_choice,
      'policy', p.booking_policy,
      'notes_enabled', p.booking_notes_enabled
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
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation, 'photo', public.customer_photo(p.id, st.photo_url),
                                                           'level_id', case when p.level_pricing_enabled then st.level_id end,
                                                           'level', case when p.level_pricing_enabled then (select l.name from public.staff_levels l where l.id = st.level_id) end,
                                                           -- null = does every service
                                                           'services', case when st.all_services then null else
                                                             coalesce((select jsonb_agg(x.service_id) from public.staff_services x where x.staff_id = st.id), '[]'::jsonb) end,
                                                           'branch_ids', case when st.branch_ids is null or cardinality(st.branch_ids) = 0 then null else to_jsonb(st.branch_ids) end)
                                         order by st.name)
                         from public.staff st where public.booking_staff_ok(st, v_owner, null)), '[]'::jsonb),
    'level_prices', case when p.level_pricing_enabled then coalesce((select jsonb_agg(jsonb_build_object('service_id', lp.service_id, 'level_id', lp.level_id, 'price', lp.price))
                         from public.service_level_prices lp where lp.owner_id = v_owner), '[]'::jsonb) else '[]'::jsonb end,
    'questions', coalesce((select jsonb_agg(jsonb_build_object(
                             'id', q.id, 'service_id', q.service_id, 'label', q.label, 'kind', q.kind, 'required', q.required,
                             'choices', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label, 'price_delta', c.price_delta, 'duration_delta', c.duration_delta) order by c.sort, c.label)
                                                    from public.service_question_choices c where c.question_id = q.id), '[]'::jsonb))
                             order by q.sort, q.created_at)
                           from public.service_questions q where q.owner_id = v_owner), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('branch_id', h.branch_id, 'weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'), 'closes', to_char(h.closes, 'HH24:MI'), 'opens2', to_char(h.opens2, 'HH24:MI'), 'closes2', to_char(h.closes2, 'HH24:MI')) order by h.weekday)
                         from public.business_hours h where h.owner_id = v_owner and h.is_open), '[]'::jsonb)
  ) into v
  from public.profiles p where p.id = v_owner;
  return v;
end;
$function$;

CREATE OR REPLACE FUNCTION public.checkin_page(p_slug text, p_branch text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v_branch uuid; cfg queue_settings; sim jsonb; v_page jsonb; v_open boolean;
begin
  if v_owner is null then return null; end if;
  v_branch := public.checkin_branch(v_owner, p_branch);
  if v_branch is null and (coalesce(p_branch, 'main') <> 'main' or exists (select 1 from branches where user_id = v_owner)) then return null; end if;
  cfg := public.queue_cfg(v_owner, v_branch);
  sim := public.queue_sim(v_owner, v_branch);
  v_open := sim ->> 'opens' is not null and (sim ->> 'now')::int < (sim ->> 'closes')::int and (sim ->> 'now')::int >= (sim ->> 'opens')::int - 30;
  v_page := public.booking_page(p_slug);
  return v_page || jsonb_build_object(
    'branch', (select jsonb_build_object('id', b.id, 'name', b.name, 'address', b.address, 'phone', b.phone, 'slug', b.slug) from branches b where b.id = v_branch),
    'queue', jsonb_build_object(
      'enabled', cfg.checkin_enabled, 'bookings', cfg.bookings_enabled and coalesce((select booking_enabled from profiles where id = v_owner), false),
      'remote', cfg.remote_join, 'open', v_open, 'grace_minutes', cfg.grace_minutes,
      'waiting', (select count(*) from jsonb_array_elements(sim -> 'tickets') x),
      'opens', sim -> 'opens', 'closes', sim -> 'closes', 'now', sim -> 'now'),
    -- everyone who takes walk-ins here (not only those bookable online), with what they do
    'queue_staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation, 'photo', public.customer_photo(v_owner, st.photo_url),
                     'services', case when st.all_services then null else coalesce((select jsonb_agg(x.service_id) from staff_services x where x.staff_id = st.id), '[]'::jsonb) end)
                     order by st.name)
                   from staff st where public.queue_staff_ok(st, v_owner, v_branch)), '[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.queue_track(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare t queue_tickets%rowtype; p profiles%rowtype; sim jsonb; x jsonb; v_staff uuid; v_wait int; v_ahead int; v_phase text;
begin
  select * into t from queue_tickets where token = p_token;
  if t.id is null then return null; end if;
  select * into p from profiles where id = t.owner_id;
  if t.status in ('waiting', 'called') then
    sim := public.queue_sim(t.owner_id, t.branch_id);
    select y into x from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = t.id::text;
    v_staff := coalesce(t.staff_id, (x ->> 'staff_id')::uuid);
    v_wait := case when x ->> 'start' is null then null else greatest((x ->> 'start')::int - (sim ->> 'now')::int, 0) end;
    v_ahead := (x ->> 'ahead')::int;
  else
    v_staff := t.staff_id;
  end if;
  v_phase := case t.status
    when 'waiting' then case when v_ahead = 0 and coalesce(v_wait, 99) <= 5 then 'next' when coalesce(v_wait, 99) <= 15 then 'almost' else 'waiting' end
    else t.status end;
  return jsonb_build_object(
    'number', t.number, 'status', t.status, 'phase', v_phase, 'day', t.day, 'joined_at', t.joined_at, 'called_at', t.called_at,
    'first_name', split_part(btrim(t.client_name), ' ', 1),
    'services', (select string_agg(s.name, ', ' order by u.n) from unnest(t.service_ids) with ordinality u(id, n) join services s on s.id = u.id),
    'duration', t.duration, 'wait', v_wait, 'ahead', v_ahead,
    'staff', (select st.name from staff st where st.id = v_staff),
    'staff_photo', public.customer_photo(t.owner_id, (select st.photo_url from staff st where st.id = v_staff)),
    'station', (select s.name from queue_stations s where s.id = t.station_id),
    'preferred', t.preferred_staff_id is not null, 'missed', t.missed,
    'business', jsonb_build_object('name', coalesce(p.salon_name, 'Salon'), 'logo', p.salon_logo_url, 'color', p.salon_primary_color,
                                   'phone', coalesce((select b.phone from branches b where b.id = t.branch_id), p.salon_phone),
                                   'locale', coalesce(p.locale, 'en-US'), 'time_format', coalesce(p.time_format, '12h'),
                                   'grace_minutes', (public.queue_cfg(t.owner_id, t.branch_id)).grace_minutes),
    'branch', (select b.name from branches b where b.id = t.branch_id),
    'can_cancel', t.status in ('waiting', 'called'));
end $function$;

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
$function$;
