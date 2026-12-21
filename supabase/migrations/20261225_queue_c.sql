-- ════════════════════════════════════════════════════════════════════════════
-- 25 Dec: walk-in queue, Phase C. Safe to run more than once (after 20261224_queue.sql).
--   1. Chairs/stations per location; each team member has a usual chair and can pick today's
--   2. Staff photos (staff.photo_url, storage bucket "staff-photos")
--   3. TV screen: a secret link per location (queue_display) — numbers, first name + initial, chair
--   4. Team member's own phone view (my_queue): their customer, who's next, call / start / finish.
--      Stylists may run only their OWN walk-ins; the full queue still needs the Queue permission.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Chairs / stations ───────────────────────────────────────────────────
create table if not exists public.queue_stations (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users(id) on delete cascade,
  branch_id  uuid references public.branches(id) on delete cascade,
  name       text not null check (length(btrim(name)) between 1 and 40),
  sort       int not null default 0,
  is_active  boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists idx_queue_stations on public.queue_stations(owner_id, branch_id, sort);
alter table public.queue_stations enable row level security;
drop policy if exists "Team reads" on public.queue_stations;
create policy "Team reads" on public.queue_stations for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Owner writes" on public.queue_stations;
create policy "Owner writes" on public.queue_stations for all using (owner_id = auth.uid()) with check (owner_id = auth.uid()
  and (branch_id is null or exists (select 1 from branches b where b.id = branch_id and b.user_id = auth.uid())));
grant select, insert, update, delete on public.queue_stations to authenticated;
grant all on public.queue_stations to service_role;

alter table public.staff add column if not exists photo_url text;
alter table public.staff add column if not exists default_station_id uuid references public.queue_stations(id) on delete set null;
alter table public.queue_tickets add column if not exists station_id uuid references public.queue_stations(id) on delete set null;

-- today's chair, chosen on the phone view (falls back to the usual chair)
create table if not exists public.queue_staff_station (
  staff_id   uuid primary key references public.staff(id) on delete cascade,
  owner_id   uuid not null references auth.users(id) on delete cascade,
  station_id uuid references public.queue_stations(id) on delete cascade,
  day        date not null
);
alter table public.queue_staff_station enable row level security;
drop policy if exists "Team reads" on public.queue_staff_station;
create policy "Team reads" on public.queue_staff_station for select using (owner_id = public.get_effective_owner_id());
grant select on public.queue_staff_station to authenticated;
grant all on public.queue_staff_station to service_role;

create or replace function public.staff_station(p_staff uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select x.station_id from queue_staff_station x join staff st on st.id = x.staff_id join profiles p on p.id = st.user_id
       join queue_stations s on s.id = x.station_id and s.is_active
      where x.staff_id = p_staff and x.day = (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date),
    (select st.default_station_id from staff st join queue_stations s on s.id = st.default_station_id and s.is_active where st.id = p_staff))
$$;
revoke all on function public.staff_station(uuid) from public, anon, authenticated;

-- ─── 2. Staff photos ────────────────────────────────────────────────────────
-- Public pictures in bucket "staff-photos", path <salon id>/<staff id>-<time>.<ext>.
-- Upload/replace/delete: the owner or anyone allowed to manage staff, inside their own salon's folder.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('staff-photos', 'staff-photos', true)
    on conflict (id) do update set public = true;
    -- 2 MB, pictures only (when this Supabase version has the limit columns)
    if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
      execute $u$update storage.buckets set file_size_limit = 2097152, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'] where id = 'staff-photos'$u$;
    end if;
    execute 'drop policy if exists "staff photos read" on storage.objects';
    execute 'create policy "staff photos read" on storage.objects for select using (bucket_id = ''staff-photos'')';
    execute 'drop policy if exists "staff photos write" on storage.objects';
    execute $p$create policy "staff photos write" on storage.objects for insert to authenticated
      with check (bucket_id = 'staff-photos' and (storage.foldername(name))[1] = public.get_effective_owner_id()::text
                  and public.has_perm(public.get_effective_owner_id(), 'staff_manage'))$p$;
    execute 'drop policy if exists "staff photos change" on storage.objects';
    execute $p$create policy "staff photos change" on storage.objects for update to authenticated
      using (bucket_id = 'staff-photos' and (storage.foldername(name))[1] = public.get_effective_owner_id()::text
             and public.has_perm(public.get_effective_owner_id(), 'staff_manage'))$p$;
    execute 'drop policy if exists "staff photos delete" on storage.objects';
    execute $p$create policy "staff photos delete" on storage.objects for delete to authenticated
      using (bucket_id = 'staff-photos' and (storage.foldername(name))[1] = public.get_effective_owner_id()::text
             and public.has_perm(public.get_effective_owner_id(), 'staff_manage'))$p$;
  end if;
end $$;

-- ─── 3. Who is this team member? ────────────────────────────────────────────
-- The staff record linked to the signed-in team login (Team → Users & roles → linked staff member),
-- or, for the owner, the staff record linked to their own login.
create or replace function public.my_staff_id(p_owner uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select coalesce(
    (select m.staff_id from salon_members m join staff st on st.id = m.staff_id and st.user_id = p_owner
      where m.owner_id = p_owner and m.member_user_id = auth.uid() and m.status = 'active' limit 1),
    (select st.id from staff st where st.user_id = p_owner and st.linked_user_id = auth.uid() limit 1))
$$;
revoke all on function public.my_staff_id(uuid) from public, anon;
grant execute on function public.my_staff_id(uuid) to authenticated;

-- May the caller act for this team member? The queue permission covers everyone;
-- otherwise only yourself, if you can see your own appointments.
create or replace function public.queue_can_serve(p_owner uuid, p_staff uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.has_perm(p_owner, 'queue')
      or (p_staff is not null and p_staff = public.my_staff_id(p_owner) and public.has_any_perm(p_owner, array['appointments', 'calendar']))
$$;
revoke all on function public.queue_can_serve(uuid, uuid) from public, anon, authenticated;

create or replace function public.queue_guard_staff(p_owner uuid, p_branch uuid, p_staff uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_owner is null or not public.queue_can_serve(p_owner, p_staff) then raise exception 'NOT_ALLOWED'; end if;
  if p_branch is not null and not exists (select 1 from branches b where b.id = p_branch and b.user_id = p_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  -- a team member serving their own customers may work at any location they're set up for
  if public.has_perm(p_owner, 'queue') and not public.can_access_branch(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
end $$;
revoke all on function public.queue_guard_staff(uuid, uuid, uuid) from public, anon, authenticated;

-- ─── 4. TV screen link per location ─────────────────────────────────────────
create table if not exists public.queue_displays (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users(id) on delete cascade,
  branch_id  uuid references public.branches(id) on delete cascade,
  token      uuid not null default gen_random_uuid(),
  created_at timestamptz not null default now()
);
create unique index if not exists uq_queue_displays on public.queue_displays(owner_id, (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)));
create unique index if not exists uq_queue_displays_token on public.queue_displays(token);
alter table public.queue_displays enable row level security;   -- only through the functions below
grant all on public.queue_displays to service_role;

-- the screen link for a location (made on first use); p_reset = new link, the old one stops working (owner)
create or replace function public.queue_display_link(p_branch uuid, p_reset boolean default false)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_token uuid;
begin
  perform public.queue_guard(v_owner, p_branch);
  if p_reset and v_owner <> auth.uid() then raise exception 'NOT_ALLOWED'; end if;
  if p_reset then
    update queue_displays set token = gen_random_uuid(), created_at = now()
     where owner_id = v_owner and branch_id is not distinct from p_branch returning token into v_token;
  end if;
  if v_token is null then
    select token into v_token from queue_displays where owner_id = v_owner and branch_id is not distinct from p_branch;
  end if;
  if v_token is null then
    insert into queue_displays (owner_id, branch_id) values (v_owner, p_branch)
    on conflict (owner_id, (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid))) do nothing returning token into v_token;
    if v_token is null then select token into v_token from queue_displays where owner_id = v_owner and branch_id is not distinct from p_branch; end if;
  end if;
  return v_token;
end $$;
revoke all on function public.queue_display_link(uuid, boolean) from public, anon;
grant execute on function public.queue_display_link(uuid, boolean) to authenticated;

-- What the TV shows. Numbers, first name + initial, team member's first name, chair. Never phones.
create or replace function public.queue_display(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare d queue_displays%rowtype; p profiles%rowtype; v_today date; cfg queue_settings; sim jsonb;
begin
  select * into d from queue_displays where token = p_token;
  if d.id is null then return null; end if;
  select * into p from profiles where id = d.owner_id;
  if not public.account_is_active(d.owner_id) then return null; end if;
  v_today := (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date;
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
        'staff', split_part(btrim(st.name), ' ', 1), 'station', s.name, 'since', coalesce(q.started_at, q.called_at)) order by q.status = 'called' desc, q.called_at desc)
      from queue_tickets q left join staff st on st.id = q.staff_id left join queue_stations s on s.id = q.station_id
      where q.owner_id = d.owner_id and q.branch_id is not distinct from d.branch_id and q.day = v_today and q.status in ('called', 'in_service')), '[]'::jsonb),
    'next', coalesce((select jsonb_agg(x order by (x ->> 'pos')::numeric) from (
        select jsonb_build_object('number', q.number, 'name', public.queue_short_name(q.client_name), 'pos', q.sort_key,
               'wait', (select greatest((y ->> 'start')::int - (sim ->> 'now')::int, 0) from jsonb_array_elements(sim -> 'tickets') y where y ->> 'id' = q.id::text)) x
          from queue_tickets q
         where q.owner_id = d.owner_id and q.branch_id is not distinct from d.branch_id and q.day = v_today and q.status = 'waiting'
         order by q.sort_key limit 8) z), '[]'::jsonb),
    'waiting', (select count(*) from queue_tickets q where q.owner_id = d.owner_id and q.branch_id is not distinct from d.branch_id and q.day = v_today and q.status = 'waiting'));
end $$;
revoke all on function public.queue_display(uuid) from public;
grant execute on function public.queue_display(uuid) to anon, authenticated, service_role;

-- "Ali Raza Khan" → "Ali K."
create or replace function public.queue_short_name(p text)
returns text language sql immutable as $$
  select case when array_length(w, 1) > 1 then w[1] || ' ' || upper(left(w[array_length(w, 1)], 1)) || '.' else coalesce(w[1], '') end
    from (select regexp_split_to_array(btrim(coalesce(p, '')), '\s+') w) s
$$;

-- ─── 5. A team member's own queue (phone view) ──────────────────────────────
create or replace function public.my_set_station(p_station uuid, p_staff uuid default null)
returns void language plpgsql volatile security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_staff uuid := coalesce(p_staff, public.my_staff_id(v_owner)); v_today date;
begin
  if v_staff is null or not public.queue_can_serve(v_owner, v_staff) then raise exception 'NOT_ALLOWED'; end if;
  if p_station is not null and not exists (select 1 from queue_stations s where s.id = p_station and s.owner_id = v_owner and s.is_active) then raise exception 'NOT_FOUND'; end if;
  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from profiles where id = v_owner;
  insert into queue_staff_station (staff_id, owner_id, station_id, day) values (v_staff, v_owner, p_station, v_today)
  on conflict (staff_id) do update set station_id = excluded.station_id, day = excluded.day;
  -- whoever they're serving or calling right now moves with them
  update queue_tickets set station_id = p_station, updated_at = now()
   where owner_id = v_owner and staff_id = v_staff and day = v_today and status in ('called', 'in_service');
end $$;
revoke all on function public.my_set_station(uuid, uuid) from public, anon;
grant execute on function public.my_set_station(uuid, uuid) to authenticated;

create or replace function public.my_queue(p_branch uuid default null, p_staff uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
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
    from branches b where b.user_id = v_owner and (st.branch_ids is null or cardinality(st.branch_ids) = 0 or b.id = any(st.branch_ids));
  v_today := (now() at time zone coalesce((select salon_timezone from profiles where id = v_owner), 'UTC'))::date;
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
end $$;
revoke all on function public.my_queue(uuid, uuid) from public, anon;
grant execute on function public.my_queue(uuid, uuid) to authenticated;

-- ─── 6. Existing queue functions, now with chairs, photos and own-customer actions ──
-- (same as 24 Dec apart from: chair saved when calling/starting; stylists may call/start/finish their
--  own customers; the board, tracking page and check-in page carry chairs and photos)
create or replace function public.queue_act(p_ticket uuid, p_action text, p_staff uuid default null, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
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
  v_now := now() at time zone v_tz; v_today := v_now::date;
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
            v_today, date_trunc('minute', v_now)::time, 'in_service', 'queue',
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
end $$;

create or replace function public.queue_call_next(p_branch uuid, p_staff uuid)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_today date; t queue_tickets%rowtype;
begin
  perform public.queue_guard_staff(v_owner, p_branch, p_staff);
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
  update queue_tickets set status = 'called', staff_id = p_staff, station_id = public.staff_station(p_staff), called_at = now(), updated_at = now() where id = t.id;
  return jsonb_build_object('id', t.id, 'number', t.number, 'client_name', t.client_name);
end $$;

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
    'staff_photo', (select st.photo_url from staff st where st.id = v_staff),
    'station', (select s.name from queue_stations s where s.id = t.station_id),
    'preferred', t.preferred_staff_id is not null, 'missed', t.missed,
    'business', jsonb_build_object('name', coalesce(p.salon_name, 'Salon'), 'logo', p.salon_logo_url, 'color', p.salon_primary_color,
                                   'phone', coalesce((select b.phone from branches b where b.id = t.branch_id), p.salon_phone),
                                   'locale', coalesce(p.locale, 'en-US'), 'time_format', coalesce(p.time_format, '12h'),
                                   'grace_minutes', (public.queue_cfg(t.owner_id, t.branch_id)).grace_minutes),
    'branch', (select b.name from branches b where b.id = t.branch_id),
    'can_cancel', t.status in ('waiting', 'called'));
end $$;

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
    'staff', (select coalesce(jsonb_agg(y || jsonb_build_object('photo', st.photo_url, 'station_id', public.staff_station(st.id))), '[]'::jsonb)
                from jsonb_array_elements(sim -> 'staff') y join staff st on st.id = (y ->> 'id')::uuid),
    'stations', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by s.sort, s.name)
                 from queue_stations s where s.owner_id = v_owner and s.is_active and s.branch_id is not distinct from p_branch), '[]'::jsonb),
    'tickets', coalesce((select jsonb_agg(jsonb_build_object(
        'id', q.id, 'number', q.number, 'status', q.status, 'client_name', q.client_name, 'client_phone', q.client_phone,
        'service_ids', to_jsonb(q.service_ids), 'duration', q.duration, 'preferred_staff_id', q.preferred_staff_id, 'staff_id', q.staff_id,
        'source', q.source, 'notes', q.notes, 'missed', q.missed, 'joined_at', q.joined_at, 'called_at', q.called_at, 'started_at', q.started_at,
        'finished_at', q.finished_at, 'appointment_id', q.appointment_id, 'token', q.token, 'station_id', q.station_id,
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
    'queue_staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation, 'photo', st.photo_url,
                     'services', case when st.all_services then null else coalesce((select jsonb_agg(x.service_id) from staff_services x where x.staff_id = st.id), '[]'::jsonb) end)
                     order by st.name)
                   from staff st where public.queue_staff_ok(st, v_owner, v_branch)), '[]'::jsonb));
end $$;
