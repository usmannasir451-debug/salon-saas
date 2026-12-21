-- ════════════════════════════════════════════════════════════════════════════
-- 24 Dec: self check-in and live queue (Phase B).  Safe to run more than once.
--
--   1. A link per location: branches.slug  →  /book/<salon>/<location>
--   2. Queue settings per location (off until the owner turns check-in on)
--   3. Queue tickets: number per location per day, private tracking token
--   4. The planning engine (queue_sim): from "now", per staff member — fixed appointments,
--      hours, time off and what's being served — then waiting tickets in order.
--      Gives each ticket its estimated start and each person "available in N min".
--   5. Public: check-in page, live availability, join, tracking.  Team: board and actions.
--      Starting a ticket creates a normal appointment (checkout, commission and reports as usual).
--   6. Online booking keeps clear of time the queue needs today.
-- Locks: every join / call / start and every online booking for today takes the same
-- per-salon-per-day lock, so the queue and bookings can never be given the same time.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. A link per location ─────────────────────────────────────────────────
alter table public.branches add column if not exists slug text;

create or replace function public.slug_text(p text)
returns text language sql immutable as $$
  select coalesce(nullif(left(btrim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', '-', 'g'), '-'), 40), ''), 'location')
$$;

create or replace function public.branches_slug()
returns trigger language plpgsql security definer set search_path = public as $$
declare base text; cand text; n int := 1;
begin
  if new.slug is not null and btrim(new.slug) <> '' then
    new.slug := public.slug_text(new.slug);
    return new;
  end if;
  base := public.slug_text(new.name); cand := base;
  while exists (select 1 from branches b where b.user_id = new.user_id and b.slug = cand and b.id <> new.id) loop
    n := n + 1; cand := left(base, 36) || '-' || n;
  end loop;
  new.slug := cand;
  return new;
end $$;
drop trigger if exists trg_branches_slug on public.branches;
create trigger trg_branches_slug before insert or update of slug on public.branches
  for each row execute function public.branches_slug();
-- existing locations, oldest first, get a link once
do $$
declare r record; base text; cand text; n int;
begin
  for r in select id, user_id, name from branches where slug is null or slug = '' order by created_at loop
    base := public.slug_text(r.name); cand := base; n := 1;
    while exists (select 1 from branches b where b.user_id = r.user_id and b.slug = cand) loop
      n := n + 1; cand := left(base, 36) || '-' || n;
    end loop;
    update branches set slug = cand where id = r.id;
  end loop;
end $$;
create unique index if not exists uq_branches_slug on public.branches(user_id, slug);

-- ─── 2. Queue settings ──────────────────────────────────────────────────────
create table if not exists public.queue_settings (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null references auth.users(id) on delete cascade,
  branch_id          uuid references public.branches(id) on delete cascade,   -- null = every location
  checkin_enabled    boolean not null default false,  -- customers can join the queue themselves
  bookings_enabled   boolean not null default true,   -- "book for later" on the same page
  remote_join        boolean not null default true,   -- join from the link (not only the kiosk)
  grace_minutes      int not null default 5  check (grace_minutes between 1 and 60),
  missed_moves_back  int not null default 3  check (missed_moves_back between 0 and 50),
  max_missed         int not null default 2  check (max_missed between 1 and 10),
  overrun_minutes    int not null default 5  check (overrun_minutes between 0 and 60),
  max_waiting        int not null default 40 check (max_waiting between 1 and 500),
  updated_at         timestamptz not null default now()
);
create unique index if not exists uq_queue_settings on public.queue_settings(owner_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.queue_settings enable row level security;
drop policy if exists "Team reads" on public.queue_settings;
create policy "Team reads" on public.queue_settings for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Owner writes" on public.queue_settings;
create policy "Owner writes" on public.queue_settings for all using (owner_id = auth.uid()) with check (owner_id = auth.uid()
  and (branch_id is null or exists (select 1 from branches b where b.id = branch_id and b.user_id = auth.uid())));
grant select, insert, update, delete on public.queue_settings to authenticated;
grant all on public.queue_settings to service_role;

-- the location's own settings, else the salon-wide ones, else the defaults
create or replace function public.queue_cfg(p_owner uuid, p_branch uuid)
returns public.queue_settings language plpgsql stable security definer set search_path = public as $$
declare r queue_settings;
begin
  select * into r from queue_settings s where s.owner_id = p_owner and s.branch_id = p_branch;
  if r.id is null then select * into r from queue_settings s where s.owner_id = p_owner and s.branch_id is null; end if;
  if r.id is null then
    r.owner_id := p_owner; r.branch_id := p_branch; r.checkin_enabled := false; r.bookings_enabled := true; r.remote_join := true;
    r.grace_minutes := 5; r.missed_moves_back := 3; r.max_missed := 2; r.overrun_minutes := 5; r.max_waiting := 40;
  end if;
  return r;
end $$;
revoke all on function public.queue_cfg(uuid, uuid) from public, anon, authenticated;

-- same number however it's written: +92 300 1234567 = 0300-1234567 (last 10 digits)
create or replace function public.phone_key(p text)
returns text language sql immutable as $$ select right(regexp_replace(coalesce(p, ''), '\D', '', 'g'), 10) $$;

-- ─── 3. Tickets ─────────────────────────────────────────────────────────────
create table if not exists public.queue_tickets (
  id                 uuid primary key default gen_random_uuid(),
  owner_id           uuid not null references auth.users(id) on delete cascade,
  branch_id          uuid references public.branches(id) on delete set null,
  day                date not null,
  number             int not null,
  token              uuid not null default gen_random_uuid(),
  client_name        text not null check (length(btrim(client_name)) between 1 and 120),
  client_phone       text not null check (length(btrim(client_phone)) between 5 and 40),
  client_email       text,
  service_ids        uuid[] not null check (cardinality(service_ids) between 1 and 10),
  duration           int not null check (duration between 5 and 600),
  preferred_staff_id uuid references public.staff(id) on delete set null,     -- null = anyone
  staff_id           uuid references public.staff(id) on delete set null,     -- who called / serves them
  status             text not null default 'waiting' check (status in ('waiting', 'called', 'in_service', 'done', 'cancelled', 'no_show')),
  sort_key           numeric not null,                                        -- order in the queue
  missed             int not null default 0,
  source             text not null default 'online' check (source in ('online', 'kiosk', 'staff')),
  notes              text check (notes is null or length(notes) <= 500),
  appointment_id     uuid references public.appointments(id) on delete set null,
  joined_at          timestamptz not null default now(),
  called_at          timestamptz,
  started_at         timestamptz,
  finished_at        timestamptz,
  cancelled_at       timestamptz,
  cancel_reason      text,
  created_by         uuid,
  updated_at         timestamptz not null default now()
);
create unique index if not exists uq_queue_number on public.queue_tickets(owner_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), day, number);
create unique index if not exists uq_queue_token on public.queue_tickets(token);
create index if not exists idx_queue_today on public.queue_tickets(owner_id, day, status);
alter table public.queue_tickets enable row level security;
drop policy if exists "Team reads" on public.queue_tickets;
create policy "Team reads" on public.queue_tickets for select
  using (owner_id = public.get_effective_owner_id() and public.has_any_perm(owner_id, array['queue', 'appointments', 'calendar', 'walkin']));
drop policy if exists "Branch access" on public.queue_tickets;
create policy "Branch access" on public.queue_tickets as restrictive for all
  using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()));
grant select on public.queue_tickets to authenticated;
grant all on public.queue_tickets to service_role;

-- appointments made from the queue are marked as such
alter table public.appointments drop constraint if exists appointments_source_check;
alter table public.appointments add constraint appointments_source_check check (source in ('staff', 'online', 'queue'));

-- Queue permissions: everyone who works the front desk or the calendar gets the queue;
-- supervisors may also reorder it. Once per role (marker 'q1').
update public.team_roles r set permissions = (
  select array(select distinct x from unnest(
    r.permissions
    || case when r.permissions && array['appointments', 'calendar', 'walkin'] then array['queue'] else '{}'::text[] end
    || case when 'supervise' = any (r.permissions) then array['queue_manage'] else '{}'::text[] end
    || array['q1']) x order by 1))
 where not ('q1' = any (r.permissions));
update public.salon_members m set permissions = to_jsonb(array(select distinct x from unnest(
    array(select jsonb_array_elements_text(coalesce(m.permissions, '[]'::jsonb)))
    || case when coalesce(m.permissions, '[]'::jsonb) ?| array['appointments', 'calendar', 'walkin'] then array['queue'] else '{}'::text[] end
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'supervise' then array['queue_manage'] else '{}'::text[] end
    || array['q1']) x order by 1))
 where m.role_id is null and m.permissions is not null and jsonb_typeof(m.permissions) = 'array' and not (m.permissions ? 'q1');

-- ─── 4. The planning engine ─────────────────────────────────────────────────
-- Staff who can take walk-ins at this location today (bookable online or not).
create or replace function public.queue_staff_ok(p_staff staff, p_owner uuid, p_branch uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_staff.user_id = p_owner and coalesce(p_staff.is_active, true) and p_staff.provides_services
     and (p_branch is null or p_staff.branch_ids is null or cardinality(p_staff.branch_ids) = 0 or p_branch = any(p_staff.branch_ids))
$$;
revoke all on function public.queue_staff_ok(staff, uuid, uuid) from public, anon, authenticated;

-- Earliest start ≥ p_from for p_dur minutes for staff index k, inside [ws, we], clear of busy time.
-- Fixed time (appointments, time off) may be overlapped by up to p_overrun minutes at its start.
create or replace function public.q_fit(k int, p_from int, p_dur int, ws int, we int,
                                        b_k int[], b_s int[], b_e int[], b_fix boolean[], p_overrun int)
returns int language plpgsql immutable as $$
declare s int := greatest(p_from, ws); j int; moved boolean; guard int := 0; allow int;
begin
  if ws is null or we is null then return null; end if;
  loop
    guard := guard + 1;
    if guard > 500 or s + p_dur > we then return null; end if;
    moved := false;
    for j in 1 .. coalesce(array_length(b_k, 1), 0) loop
      allow := 0;
      if b_fix[j] then allow := p_overrun; end if;
      if b_k[j] = k and b_e[j] > s and b_s[j] + allow < s + p_dur then
        s := b_e[j]; moved := true;
      end if;
    end loop;
    exit when not moved;
  end loop;
  return s;
end $$;

-- Plan the rest of today for one location.
-- Returns { now, today, staff: [...], tickets: [{id, staff_id, start, end, ahead}], probe: [{staff_id, start}] }
-- probe = when each person could start p_probe (services) for someone joining now, after everyone waiting.
create or replace function public.queue_sim(p_owner uuid, p_branch uuid, p_probe uuid[] default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
  v_now := now() at time zone v_tz; v_today := v_now::date;
  nowm := (extract(hour from v_now) * 60 + extract(minute from v_now))::int;
  v_dow := extract(dow from v_today)::int;
  cfg := public.queue_cfg(p_owner, p_branch);

  -- opening hours today (the location's own, else the salon's)
  v_branch_hours := p_branch is not null and exists (select 1 from business_hours h where h.owner_id = p_owner and h.branch_id = p_branch);
  select min((extract(hour from h.opens) * 60 + extract(minute from h.opens))::int), max((extract(hour from h.closes) * 60 + extract(minute from h.closes))::int)
    into bh_o, bh_c
    from business_hours h
   where h.owner_id = p_owner and h.weekday = v_dow
     and ((v_branch_hours and h.branch_id = p_branch) or (not v_branch_hours and h.branch_id is null));

  -- who works here today, and when (their own hours inside opening hours)
  for r in
    select sf.id, sf.name,
           exists (select 1 from staff_hours sh where sh.staff_id = sf.id) as has_sched,
           (select (extract(hour from sh.starts) * 60 + extract(minute from sh.starts))::int from staff_hours sh where sh.staff_id = sf.id and sh.weekday = v_dow limit 1) as ws,
           (select (extract(hour from sh.ends) * 60 + extract(minute from sh.ends))::int from staff_hours sh where sh.staff_id = sf.id and sh.weekday = v_dow limit 1) as we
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
    -- appointments today (fixed); one being served right now counts from when it really started
    for r in
      select a.id, a.staff_id, a.status, a.started_at, (extract(hour from a.appointment_time) * 60 + extract(minute from a.appointment_time))::int as m0
        from appointments a
       where a.user_id = p_owner and a.appointment_date = v_today and a.staff_id = any(s_id)
         and coalesce(a.status, 'pending') not in ('cancelled', 'no_show', 'completed')
         and not exists (select 1 from queue_tickets q where q.appointment_id = a.id and q.status = 'done')
    loop
      k := array_position(s_id, r.staff_id);
      shift := 0;
      if r.status = 'in_service' and r.started_at is not null then
        shift := (extract(hour from r.started_at at time zone v_tz) * 60 + extract(minute from r.started_at at time zone v_tz))::int - r.m0;
      end if;
      mx := null;
      for seg in select g.s + shift as s, g.e + shift as e from appointment_segments(r.id) g loop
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
      select x.k, (extract(hour from b.starts) * 60 + extract(minute from b.starts))::int as s, (extract(hour from b.ends) * 60 + extract(minute from b.ends))::int as e
        from blocked_times b join (select g.ix as k, s_id[g.ix] as sid from generate_series(1, m) g(ix)) x on (b.staff_id = x.sid or b.staff_id is null)
       where b.owner_id = p_owner and b.block_date = v_today and (b.branch_id is null or b.branch_id is not distinct from p_branch)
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
end $$;
revoke all on function public.queue_sim(uuid, uuid, uuid[]) from public, anon, authenticated;
revoke all on function public.q_fit(int, int, int, int, int, int[], int[], int[], boolean[], int) from public, anon, authenticated;

-- Time the queue needs today, per person (for online booking): planned and called tickets.
create or replace function public.queue_busy(p_owner uuid, p_date date)
returns table (staff_id uuid, s int, e int)
language plpgsql stable security definer set search_path = public as $$
declare v_today date; b record; x jsonb;
begin
  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from profiles where id = p_owner;
  if p_date is distinct from v_today then return; end if;
  for b in select distinct q.branch_id from queue_tickets q where q.owner_id = p_owner and q.day = v_today and q.status in ('waiting', 'called') loop
    for x in select * from jsonb_array_elements(public.queue_sim(p_owner, b.branch_id) -> 'tickets') loop
      if x ->> 'staff_id' is not null and x ->> 'start' is not null then
        staff_id := (x ->> 'staff_id')::uuid; s := (x ->> 'start')::int; e := (x ->> 'end')::int;
        return next;
      end if;
    end loop;
  end loop;
end $$;
revoke all on function public.queue_busy(uuid, date) from public, anon, authenticated;

-- Called customers who didn't come within the grace time: back a few places, or a no-show.
create or replace function public.queue_expire(p_owner uuid, p_branch uuid)
returns int language plpgsql volatile security definer set search_path = public as $$
declare cfg queue_settings := public.queue_cfg(p_owner, p_branch); t record; n int := 0; v_key numeric;
begin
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
end $$;

create or replace function public.queue_missed(p_ticket uuid, cfg queue_settings)
returns text language plpgsql volatile security definer set search_path = public as $$
declare t queue_tickets%rowtype; v_key numeric;
begin
  select * into t from queue_tickets where id = p_ticket for update;
  if t.missed + 1 >= cfg.max_missed then
    update queue_tickets set status = 'no_show', missed = missed + 1, staff_id = null, updated_at = now(),
           cancelled_at = now(), cancel_reason = 'Didn’t come when called' where id = t.id;
    return 'no_show';
  end if;
  -- the sort key of the Nth person waiting after them (or the end of the queue)
  select q.sort_key into v_key from queue_tickets q
   where q.owner_id = t.owner_id and q.branch_id is not distinct from t.branch_id and q.day = t.day and q.status = 'waiting' and q.sort_key > t.sort_key
   order by q.sort_key offset greatest(cfg.missed_moves_back - 1, 0) limit 1;
  if v_key is null or cfg.missed_moves_back = 0 then
    select coalesce(max(q.sort_key), t.sort_key) into v_key from queue_tickets q
     where q.owner_id = t.owner_id and q.branch_id is not distinct from t.branch_id and q.day = t.day and q.status = 'waiting';
    if cfg.missed_moves_back = 0 then v_key := t.sort_key - 0.0005; end if;
  end if;
  update queue_tickets set status = 'waiting', missed = missed + 1, staff_id = null, called_at = null, updated_at = now(),
         sort_key = v_key + 0.0005 where id = t.id;
  return 'waiting';
end $$;
revoke all on function public.queue_expire(uuid, uuid) from public, anon, authenticated;
revoke all on function public.queue_missed(uuid, queue_settings) from public, anon, authenticated;

-- ─── 5a. Public: check-in page, availability, join, tracking ────────────────
-- p_branch: the location's link name, or null/'main' for a salon without locations
create or replace function public.checkin_branch(p_owner uuid, p_branch text)
returns uuid language sql stable security definer set search_path = public as $$
  select b.id from branches b where b.user_id = p_owner and (b.slug = lower(p_branch) or b.id::text = p_branch) limit 1
$$;
revoke all on function public.checkin_branch(uuid, text) from public, anon, authenticated;

create or replace function public.checkin_page(p_slug text, p_branch text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
    'queue_staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation,
                     'services', case when st.all_services then null else coalesce((select jsonb_agg(x.service_id) from staff_services x where x.staff_id = st.id), '[]'::jsonb) end)
                     order by st.name)
                   from staff st where public.queue_staff_ok(st, v_owner, v_branch)), '[]'::jsonb));
end $$;
revoke all on function public.checkin_page(text, text) from public;
grant execute on function public.checkin_page(text, text) to anon, authenticated, service_role;

-- Who can serve these services, and when, for someone joining now.
-- status: now | soon | later | busy (serving, then free at …) | off (not today / can't fit before closing)
create or replace function public.checkin_availability(p_slug text, p_branch text, p_service_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.booking_owner(p_slug); v_branch uuid; sim jsonb; nowm int; x jsonb; s jsonb; out jsonb := '[]'::jsonb; best int; st int;
begin
  if v_owner is null or coalesce(cardinality(p_service_ids), 0) = 0 or cardinality(p_service_ids) > 10 then return null; end if;
  v_branch := public.checkin_branch(v_owner, p_branch);
  if exists (select 1 from unnest(p_service_ids) i where not exists (select 1 from services v where v.id = i and v.user_id = v_owner and v.online_bookable)) then return null; end if;
  sim := public.queue_sim(v_owner, v_branch, p_service_ids);
  nowm := (sim ->> 'now')::int;
  for x in select * from jsonb_array_elements(sim -> 'probe') loop
    continue when not (x ->> 'does')::boolean;
    select y into s from jsonb_array_elements(sim -> 'staff') y where y ->> 'id' = x ->> 'staff_id';
    st := (x ->> 'start')::int;
    if st is not null and (best is null or st < best) then best := st; end if;
    out := out || jsonb_build_object('staff_id', x ->> 'staff_id', 'name', s ->> 'name',
      'wait', case when st is null then null else greatest(st - nowm, 0) end,
      'status', case when st is null then 'off' when st - nowm <= 2 then 'now' when (s ->> 'serving')::boolean then 'busy' when st - nowm <= 30 then 'soon' else 'later' end,
      'waiting', (s ->> 'waiting')::int);
  end loop;
  return jsonb_build_object('now', nowm, 'duration', sim -> 'duration', 'any_wait', case when best is null then null else greatest(best - nowm, 0) end, 'staff', out);
end $$;
revoke all on function public.checkin_availability(text, text, uuid[]) from public;
grant execute on function public.checkin_availability(text, text, uuid[]) to anon, authenticated, service_role;

-- Join the queue (customers from the link or kiosk; the team through queue_add).
create or replace function public.queue_join_core(p_owner uuid, p_branch uuid, p_name text, p_phone text, p_email text,
                                                  p_service_ids uuid[], p_staff_id uuid, p_source text, p_notes text, p_public boolean)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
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
  v_today := (now() at time zone v_tz)::date;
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
end $$;
revoke all on function public.queue_join_core(uuid, uuid, text, text, text, uuid[], uuid, text, text, boolean) from public, anon, authenticated;

create or replace function public.queue_join(p_slug text, p_branch text, p_name text, p_phone text, p_email text,
                                             p_service_ids uuid[], p_staff_id uuid, p_source text default 'online')
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_owner uuid := public.booking_owner(p_slug); v_branch uuid;
begin
  if v_owner is null then raise exception 'BOOKING_UNAVAILABLE'; end if;
  v_branch := public.checkin_branch(v_owner, p_branch);
  if v_branch is null and exists (select 1 from branches where user_id = v_owner) then raise exception 'BOOKING_UNAVAILABLE'; end if;
  return public.queue_join_core(v_owner, v_branch, p_name, p_phone, p_email, p_service_ids, p_staff_id,
                                case when p_source = 'kiosk' then 'kiosk' else 'online' end, null, true);
end $$;
revoke all on function public.queue_join(text, text, text, text, text, uuid[], uuid, text) from public;
grant execute on function public.queue_join(text, text, text, text, text, uuid[], uuid, text) to anon, authenticated, service_role;

-- The customer's own ticket. Nothing about anyone else except how many are ahead.
create or replace function public.queue_track(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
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
    'preferred', t.preferred_staff_id is not null, 'missed', t.missed,
    'business', jsonb_build_object('name', coalesce(p.salon_name, 'Salon'), 'logo', p.salon_logo_url, 'color', p.salon_primary_color,
                                   'phone', coalesce((select b.phone from branches b where b.id = t.branch_id), p.salon_phone),
                                   'locale', coalesce(p.locale, 'en-US'), 'time_format', coalesce(p.time_format, '12h'),
                                   'grace_minutes', (public.queue_cfg(t.owner_id, t.branch_id)).grace_minutes),
    'branch', (select b.name from branches b where b.id = t.branch_id),
    'can_cancel', t.status in ('waiting', 'called'));
end $$;
revoke all on function public.queue_track(uuid) from public;
grant execute on function public.queue_track(uuid) to anon, authenticated, service_role;

create or replace function public.queue_cancel_by_token(p_token uuid)
returns text language plpgsql volatile security definer set search_path = public as $$
declare t queue_tickets%rowtype;
begin
  select * into t from queue_tickets where token = p_token for update;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  if t.status not in ('waiting', 'called') then raise exception 'NOT_ALLOWED'; end if;
  update queue_tickets set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Cancelled by the customer', updated_at = now() where id = t.id;
  insert into notifications (user_id, type, title, message, link)
  values (t.owner_id, 'new_appointment', 'Left the queue', t.client_name || ' (#' || t.number || ') left the queue', '/queue');
  return 'cancelled';
end $$;
revoke all on function public.queue_cancel_by_token(uuid) from public;
grant execute on function public.queue_cancel_by_token(uuid) to anon, authenticated, service_role;

-- ─── 5b. Team: the board and its actions ────────────────────────────────────
create or replace function public.queue_guard(p_owner uuid, p_branch uuid, p_perm text default 'queue')
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_owner is null or not public.has_perm(p_owner, p_perm) then raise exception 'NOT_ALLOWED'; end if;
  if p_branch is not null and not exists (select 1 from branches b where b.id = p_branch and b.user_id = p_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if not public.can_access_branch(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
end $$;
revoke all on function public.queue_guard(uuid, uuid, text) from public, anon, authenticated;

-- Everything the Queue page shows for one location, today.
create or replace function public.queue_board(p_branch uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); cfg queue_settings; sim jsonb; v_today date; v_tz text;
begin
  perform public.queue_guard(v_owner, p_branch);
  if p_branch is null and exists (select 1 from branches where user_id = v_owner) then raise exception 'CHOOSE_LOCATION'; end if;
  perform public.queue_expire(v_owner, p_branch);
  cfg := public.queue_cfg(v_owner, p_branch);
  sim := public.queue_sim(v_owner, p_branch);
  v_today := (sim ->> 'today')::date;
  return jsonb_build_object(
    'now', sim -> 'now', 'today', v_today, 'opens', sim -> 'opens', 'closes', sim -> 'closes',
    'settings', to_jsonb(cfg) - 'owner_id' - 'id',
    'can_manage', public.has_perm(v_owner, 'queue_manage'),
    'staff', sim -> 'staff',
    'tickets', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'number', q.number, 'status', q.status, 'client_name', q.client_name, 'client_phone', q.client_phone,
        'service_ids', to_jsonb(q.service_ids), 'duration', q.duration, 'preferred_staff_id', q.preferred_staff_id, 'staff_id', q.staff_id,
        'source', q.source, 'notes', q.notes, 'missed', q.missed, 'joined_at', q.joined_at, 'called_at', q.called_at, 'started_at', q.started_at,
        'finished_at', q.finished_at, 'appointment_id', q.appointment_id, 'token', q.token,
        'paid', exists (select 1 from appointments a where a.id = q.appointment_id and a.status = 'completed'),
        'plan_staff_id', (select y ->> 'staff_id' from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = q.id::text),
        'plan_start', (select (y ->> 'start')::int from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = q.id::text),
        'ahead', (select (y ->> 'ahead')::int from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = q.id::text))
        order by q.sort_key, q.number)
      from queue_tickets q where q.owner_id = v_owner and q.branch_id is not distinct from p_branch and q.day = v_today), '[]'::jsonb),
    -- booked clients who have arrived today (they're served at their appointment time)
    'arrived', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'client_name', a.client_name, 'staff_id', a.staff_id, 'status', a.status,
        'time', to_char(a.appointment_time, 'HH24:MI'), 'arrived_at', a.arrived_at) order by a.appointment_time)
      from appointments a where a.user_id = v_owner and a.appointment_date = v_today and a.branch_id is not distinct from p_branch
        and a.status in ('arrived', 'in_service') and a.source <> 'queue'), '[]'::jsonb));
end $$;
revoke all on function public.queue_board(uuid) from public, anon;
grant execute on function public.queue_board(uuid) to authenticated;

-- Add a walk-in from the front desk (works even when self check-in is off).
create or replace function public.queue_add(p_branch uuid, p_name text, p_phone text, p_service_ids uuid[], p_staff_id uuid, p_notes text default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  perform public.queue_guard(v_owner, p_branch);
  if p_branch is null and exists (select 1 from branches where user_id = v_owner) then raise exception 'CHOOSE_LOCATION'; end if;
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and user_id = v_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  return public.queue_join_core(v_owner, p_branch, p_name, p_phone, null, p_service_ids, p_staff_id, 'staff', p_notes, false);
end $$;
revoke all on function public.queue_add(uuid, text, text, uuid[], uuid, text) from public, anon;
grant execute on function public.queue_add(uuid, text, text, uuid[], uuid, text) to authenticated;

-- Call the next customer for a team member: the first one waiting who chose them, or "anyone"
-- whose services they do — in queue order, so nobody is skipped unfairly.
create or replace function public.queue_call_next(p_branch uuid, p_staff uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_today date; t queue_tickets%rowtype;
begin
  perform public.queue_guard(v_owner, p_branch);
  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from profiles where id = v_owner;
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
  update queue_tickets set status = 'called', staff_id = p_staff, called_at = now(), updated_at = now() where id = t.id;
  return jsonb_build_object('id', t.id, 'number', t.number, 'client_name', t.client_name);
end $$;
revoke all on function public.queue_call_next(uuid, uuid) from public, anon;
grant execute on function public.queue_call_next(uuid, uuid) to authenticated;

-- One ticket: call | recall | uncall | start | complete | missed | cancel | reassign | up | down
create or replace function public.queue_act(p_ticket uuid, p_action text, p_staff uuid default null, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); t queue_tickets%rowtype; cfg queue_settings; v_today date; v_tz text;
  v_staff uuid; v_appt uuid; v_now timestamp; v_other queue_tickets%rowtype; v_res text; v_total numeric;
begin
  select * into t from queue_tickets where id = p_ticket and owner_id = v_owner;
  if t.id is null then raise exception 'NOT_FOUND'; end if;
  perform public.queue_guard(v_owner, t.branch_id, case when p_action in ('up', 'down') then 'queue_manage' else 'queue' end);
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  v_now := now() at time zone v_tz; v_today := v_now::date;
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || v_today::text, 0));
  select * into t from queue_tickets where id = p_ticket for update;
  cfg := public.queue_cfg(v_owner, t.branch_id);
  v_staff := coalesce(p_staff, t.staff_id, t.preferred_staff_id);

  if p_action = 'call' then
    if t.status not in ('waiting', 'called') then raise exception 'NOT_ALLOWED'; end if;
    if v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
    if not public.staff_does_all(v_staff, t.service_ids) then raise exception 'STAFF_NOT_ELIGIBLE'; end if;
    update queue_tickets set status = 'called', staff_id = v_staff, called_at = now(), updated_at = now() where id = t.id;
  elsif p_action = 'recall' then
    if t.status <> 'called' then raise exception 'NOT_ALLOWED'; end if;
    update queue_tickets set called_at = now(), updated_at = now() where id = t.id;
  elsif p_action = 'uncall' then
    if t.status <> 'called' then raise exception 'NOT_ALLOWED'; end if;
    update queue_tickets set status = 'waiting', staff_id = null, called_at = null, updated_at = now() where id = t.id;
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
            v_today, date_trunc('minute', v_now)::time, 'in_service', 'queue',
            'Walk-in #' || t.number || coalesce(E'\n' || t.notes, ''), v_total, t.joined_at, now())
    returning id into v_appt;
    insert into appointment_services (appointment_id, service_id, user_id, price)
    select v_appt, x, v_owner, public.service_unit_price(v_owner, x, v_staff) from unnest(t.service_ids) with ordinality u(x, n) order by n;
    update queue_tickets set status = 'in_service', staff_id = v_staff, called_at = coalesce(called_at, now()),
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
end $$;
revoke all on function public.queue_act(uuid, text, uuid, text) from public, anon;
grant execute on function public.queue_act(uuid, text, uuid, text) to authenticated;

-- Front-desk settings for a location (owner only)
create or replace function public.queue_save_settings(p_branch uuid, p jsonb)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if auth.uid() is null or public.get_effective_owner_id() <> auth.uid() then raise exception 'NOT_ALLOWED'; end if;
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and user_id = auth.uid()) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  insert into queue_settings (owner_id, branch_id, checkin_enabled, bookings_enabled, remote_join, grace_minutes, missed_moves_back, max_missed, overrun_minutes, max_waiting)
  values (auth.uid(), p_branch,
          coalesce((p ->> 'checkin_enabled')::boolean, false), coalesce((p ->> 'bookings_enabled')::boolean, true), coalesce((p ->> 'remote_join')::boolean, true),
          coalesce((p ->> 'grace_minutes')::int, 5), coalesce((p ->> 'missed_moves_back')::int, 3), coalesce((p ->> 'max_missed')::int, 2),
          coalesce((p ->> 'overrun_minutes')::int, 5), coalesce((p ->> 'max_waiting')::int, 40))
  on conflict (owner_id, (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid))) do update set
    checkin_enabled = excluded.checkin_enabled, bookings_enabled = excluded.bookings_enabled, remote_join = excluded.remote_join,
    grace_minutes = excluded.grace_minutes, missed_moves_back = excluded.missed_moves_back, max_missed = excluded.max_missed,
    overrun_minutes = excluded.overrun_minutes, max_waiting = excluded.max_waiting, updated_at = now();
end $$;
revoke all on function public.queue_save_settings(uuid, jsonb) from public, anon;
grant execute on function public.queue_save_settings(uuid, jsonb) to authenticated;


-- ─── 6. Online booking keeps clear of the queue today ──────────────────────
-- (same as 23 Dec, plus the queue's reserved time)
create or replace function public.booking_plan(
  p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_ids uuid[], p_date date,
  p_extras int[] default null, p_exclude_group uuid default null
)
returns table (slot time, staff_id uuid, plan jsonb)
language plpgsql stable security definer set search_path = public
as $$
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
  if p_date < v_now_local::date or p_date > v_now_local::date + v_max then return; end if;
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
           exists (select 1 from staff_hours sh where sh.staff_id = st.id) as has_schedule,
           (select (extract(hour from sh.starts) * 60 + extract(minute from sh.starts))::int from staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow limit 1) as ws,
           (select (extract(hour from sh.ends) * 60 + extract(minute from sh.ends))::int from staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow limit 1) as we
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
    select array_position(s_id, a.staff_id) as k, g.s, g.e
      from appointments a, lateral appointment_segments(a.id) g
     where a.user_id = v_owner and a.appointment_date = p_date and a.staff_id = any(s_id)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude_group is null or a.group_id is distinct from p_exclude_group)
    union all
    select array_position(s_id, x.id),
           (extract(hour from b.starts) * 60 + extract(minute from b.starts))::int,
           (extract(hour from b.ends) * 60 + extract(minute from b.ends))::int
      from blocked_times b join unnest(s_id) x(id) on (b.staff_id = x.id or b.staff_id is null)
     where b.owner_id = v_owner and b.block_date = p_date and (b.branch_id is null or b.branch_id = p_branch_id)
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

  for h in
    select (extract(hour from bh.opens) * 60 + extract(minute from bh.opens))::int as o,
           (extract(hour from bh.closes) * 60 + extract(minute from bh.closes))::int as c
      from business_hours bh
     where bh.owner_id = v_owner and bh.weekday = v_dow
       and ((v_use_branch_hours and bh.branch_id = p_branch_id) or (not v_use_branch_hours and bh.branch_id is null))
     order by 1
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
          slot := make_time(t / 60, t % 60, 0); staff_id := v_first; plan := v_plan;
          return next;
        end if;
      end if;
      t := t + v_step;
    end loop;
  end loop;
end;
$$;
revoke all on function public.booking_plan(text, uuid, uuid[], uuid[], date, int[], uuid) from public;
grant execute on function public.booking_plan(text, uuid, uuid[], uuid[], date, int[], uuid) to anon, authenticated, service_role;

create or replace function public.booking_slots_core(
  p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_id uuid, p_date date, p_extra_minutes int, p_exclude uuid
)
returns table (slot time, staff_id uuid)
language plpgsql stable security definer
set search_path = public
as $$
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
  pattern as (select t.s, t.e from public.timing_segments(p_service_ids, v_duration) t),
  candidates as (
    select st.id,
           exists (select 1 from public.staff_hours sh where sh.staff_id = st.id) as has_schedule,
           (select sh.starts from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_start,
           (select sh.ends   from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_end
      from public.staff st
     where public.booking_staff_ok(st, v_owner, p_branch_id)
       and public.staff_does_all(st.id, p_service_ids)
       and (p_staff_id is null or st.id = p_staff_id)
  ),
  starts as (
    select (h.opens + make_interval(mins => m))::time as t,
           (extract(hour from h.opens) * 60 + extract(minute from h.opens))::int + m as tm
      from hours h, generate_series(0, (extract(epoch from (h.closes - h.opens)) / 60)::int - v_duration, v_step) m
  ),
  busy as (
    select a.staff_id as sid, g.s, g.e
      from public.appointments a, lateral public.appointment_segments(a.id) g
     where a.user_id = v_owner and a.appointment_date = p_date
       and a.staff_id in (select id from candidates)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude is null or a.id <> p_exclude)
    union all
    select c.id, (extract(hour from b.starts) * 60 + extract(minute from b.starts))::int,
           (extract(hour from b.ends) * 60 + extract(minute from b.ends))::int
      from public.blocked_times b join candidates c on (b.staff_id = c.id or b.staff_id is null)
     where b.owner_id = v_owner and b.block_date = p_date and (b.branch_id is null or b.branch_id = p_branch_id)
    union all
    -- today: time the walk-in queue needs (24 Dec)
    select qb.staff_id, qb.s, qb.e from public.queue_busy(v_owner, p_date) qb where qb.staff_id in (select id from candidates)
  ),
  load as (select c.id, (select count(*) from busy b where b.sid = c.id) as n from candidates c),
  free as (
    select st.t, c.id as sid, l.n
      from starts st cross join candidates c join load l on l.id = c.id
     where (p_date + st.t) >= v_earliest
       and (not c.has_schedule or (c.w_start is not null and st.t >= c.w_start and st.t + make_interval(mins => v_duration) <= c.w_end))
       and not exists (select 1 from busy b, pattern p where b.sid = c.id and b.s < st.tm + p.e and b.e > st.tm + p.s)
  )
  select distinct on (f.t) f.t, f.sid from free f order by f.t, f.n, f.sid;
end;
$$;
revoke all on function public.booking_slots_core(text, uuid, uuid[], uuid, date, int, uuid) from public, anon, authenticated;
