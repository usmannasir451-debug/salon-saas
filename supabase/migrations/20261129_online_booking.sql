-- ============================================================================
-- SnipForce online booking  (2026-11-29)
--
--   - Per-business booking settings + public link (profiles.booking_*)
--   - Opening hours per business, optionally per location (business_hours)
--   - services.online_bookable / staff.online_bookable
--   - appointments.source ('staff' | 'online') and client_email
--   - Public, read-safe RPCs for the booking page:
--       booking_page(slug)          → business, locations, services, staff, hours
--       booking_slots(...)          → free start times for a day
--       booking_create(...)         → creates the appointment atomically
--     They are SECURITY DEFINER and expose only what a client needs to book;
--     no other client's name, phone or appointment details ever leave the DB.
--
-- Run after 20261128_saas_foundation.sql. Safe to run more than once.
-- ============================================================================

-- ─── 1. Settings ─────────────────────────────────────────────────────────────
alter table public.profiles add column if not exists booking_enabled boolean not null default false;
alter table public.profiles add column if not exists booking_slug text;
alter table public.profiles add column if not exists booking_auto_confirm boolean not null default true;
alter table public.profiles add column if not exists booking_lead_minutes int not null default 120;
alter table public.profiles add column if not exists booking_max_days int not null default 60;
alter table public.profiles add column if not exists booking_slot_minutes int not null default 15;
alter table public.profiles add column if not exists booking_require_email boolean not null default false;
alter table public.profiles add column if not exists booking_note text;

create unique index if not exists profiles_booking_slug_key on public.profiles (lower(booking_slug)) where booking_slug is not null;

alter table public.profiles drop constraint if exists profiles_booking_slug_format;
alter table public.profiles add constraint profiles_booking_slug_format
  check (booking_slug is null or booking_slug ~ '^[a-z0-9]([a-z0-9-]{1,38})[a-z0-9]$');
alter table public.profiles drop constraint if exists profiles_booking_limits;
alter table public.profiles add constraint profiles_booking_limits check (
  booking_lead_minutes between 0 and 10080 and
  booking_max_days between 1 and 365 and
  booking_slot_minutes in (5, 10, 15, 20, 30, 60)
);

alter table public.services add column if not exists online_bookable boolean not null default true;
alter table public.staff add column if not exists online_bookable boolean not null default true;

alter table public.appointments add column if not exists source text not null default 'staff';
alter table public.appointments add column if not exists client_email text;
alter table public.appointments drop constraint if exists appointments_source_check;
alter table public.appointments add constraint appointments_source_check check (source in ('staff', 'online'));
create index if not exists idx_appointments_staff_date on public.appointments (staff_id, appointment_date);

-- ─── 2. Opening hours ────────────────────────────────────────────────────────
-- branch_id null = default hours for every location; a location with its own
-- rows uses those instead. A weekday with no row is closed.
create table if not exists public.business_hours (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  branch_id  uuid references public.branches(id) on delete cascade,
  weekday    smallint not null check (weekday between 0 and 6),   -- 0 = Sunday
  opens      time not null,
  closes     time not null,
  created_at timestamptz not null default now(),
  check (closes > opens)
);
create unique index if not exists business_hours_unique
  on public.business_hours (owner_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), weekday);

alter table public.business_hours enable row level security;
drop policy if exists "Team reads business hours" on public.business_hours;
create policy "Team reads business hours" on public.business_hours
  for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Owner manages business hours" on public.business_hours;
create policy "Owner manages business hours" on public.business_hours
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
grant select, insert, update, delete on public.business_hours to authenticated;
grant select, insert, update, delete on public.business_hours to service_role;

-- Sensible default hours for every existing business (Mon–Sat 10:00–19:00) so
-- turning booking on works immediately. Owners edit these in Settings → Online booking.
insert into public.business_hours (owner_id, branch_id, weekday, opens, closes)
select p.id, null, d, '10:00', '19:00'
  from public.profiles p cross join generate_series(1, 6) d
 where not exists (select 1 from public.salon_members m where m.member_user_id = p.id)
   and not exists (select 1 from public.business_hours h where h.owner_id = p.id)
on conflict do nothing;

-- ─── 3. Helpers ──────────────────────────────────────────────────────────────
-- Is this business allowed to take bookings right now? (mirrors lib/billing/access.ts)
create or replace function public.account_is_active(p_owner uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select coalesce((
    select case
      when p.subscription_status = 'suspended' then false
      when p.billing_mode = 'manual' then true
      when p.subscription_status in ('active', 'past_due') then true
      when p.subscription_status = 'trialing' then p.trial_ends_at is null or p.trial_ends_at > now()
      else false
    end
    from public.profiles p where p.id = p_owner
  ), false)
$$;

-- Duration of an existing appointment in minutes (same rule as appointment_conflicts)
create or replace function public.appointment_duration_min(p_appt uuid)
returns int
language sql stable security definer
set search_path = public
as $$
  select greatest(5, coalesce(
    nullif((select sum(coalesce(s.duration, 0)) from public.appointment_services x
              join public.services s on s.id = x.service_id where x.appointment_id = p_appt), 0),
    (select s.duration from public.services s join public.appointments a on a.service_id = s.id where a.id = p_appt),
    30))::int
$$;

create or replace function public.booking_owner(p_slug text)
returns uuid
language sql stable security definer
set search_path = public
as $$
  select p.id from public.profiles p
   where lower(p.booking_slug) = lower(p_slug) and p.booking_enabled
     and public.account_is_active(p.id)
   limit 1
$$;

-- ─── 4. Public: page data ────────────────────────────────────────────────────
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
      'today', (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date
    ),
    'branches', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'address', b.address) order by b.created_at)
                            from public.branches b where b.user_id = v_owner), '[]'::jsonb),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'duration', coalesce(s.duration, 30), 'price', coalesce(s.price, 0)) order by s.name)
                            from public.services s where s.user_id = v_owner and s.online_bookable), '[]'::jsonb),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation) order by st.name)
                         from public.staff st where st.user_id = v_owner and coalesce(st.is_active, true) and st.online_bookable), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('branch_id', h.branch_id, 'weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'), 'closes', to_char(h.closes, 'HH24:MI')) order by h.weekday)
                         from public.business_hours h where h.owner_id = v_owner), '[]'::jsonb)
  ) into v
  from public.profiles p where p.id = v_owner;
  return v;
end;
$$;

-- ─── 5. Public: free slots for one day ───────────────────────────────────────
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

  -- branch must belong to the business (or be null when it has no locations)
  if p_branch_id is not null and not exists (select 1 from public.branches b where b.id = p_branch_id and b.user_id = v_owner) then return; end if;

  -- every requested service must be a bookable service of this business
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
    select st.id from public.staff st
     where st.user_id = v_owner and coalesce(st.is_active, true) and st.online_bookable
       and (p_staff_id is null or st.id = p_staff_id)
  ),
  starts as (
    -- minute offsets from opening time; the whole service must finish by closing
    select (h.opens + make_interval(mins => m))::time as t
      from hours h,
           generate_series(0, (extract(epoch from (h.closes - h.opens)) / 60)::int - v_duration, v_step) m
  ),
  busy as (
    select a.staff_id, a.appointment_time as s,
           -- clamp to end of day so a late appointment never "wraps" past midnight
           case when a.appointment_time + make_interval(mins => public.appointment_duration_min(a.id)) < a.appointment_time
                then '23:59:59'::time
                else a.appointment_time + make_interval(mins => public.appointment_duration_min(a.id)) end as e
      from public.appointments a
     where a.user_id = v_owner and a.appointment_date = p_date
       and a.staff_id in (select id from candidates)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
  ),
  load as (
    select c.id, (select count(*) from busy b where b.staff_id = c.id) as n from candidates c
  ),
  free as (
    select st.t, c.id as sid, l.n
      from starts st cross join candidates c join load l on l.id = c.id
     where (p_date + st.t) >= v_earliest
       and not exists (
         select 1 from busy b
          where b.staff_id = c.id
            and b.s < st.t + make_interval(mins => v_duration)
            and b.e > st.t
       )
  )
  select distinct on (f.t) f.t, f.sid
    from free f
   order by f.t, f.n, f.sid;   -- "anyone": give the slot to the least-busy person
end;
$$;

-- ─── 6. Public: create the booking ───────────────────────────────────────────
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
  p_notes text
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
begin
  if v_owner is null then raise exception 'BOOKING_UNAVAILABLE' using errcode = 'P0001'; end if;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'INVALID_NAME' using errcode = 'P0001'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 6 or length(v_phone) > 30 then raise exception 'INVALID_PHONE' using errcode = 'P0001'; end if;
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'INVALID_EMAIL' using errcode = 'P0001'; end if;

  select booking_auto_confirm, booking_require_email into v_auto, v_req_email from public.profiles where id = v_owner;
  if v_req_email and v_email is null then raise exception 'EMAIL_REQUIRED' using errcode = 'P0001'; end if;

  -- One booking decision at a time per business per day, so two clients can't take the same slot
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || p_date::text, 0));

  -- abuse limits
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

  -- the slot must still be free (re-checked inside the lock)
  select s.staff_id into v_staff
    from public.booking_slots(p_slug, p_branch_id, p_service_ids, p_staff_id, p_date) s
   where s.slot = p_time
   limit 1;
  if v_staff is null then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;

  v_status := case when v_auto then 'confirmed' else 'pending' end;

  insert into public.appointments (user_id, client_name, client_phone, client_email, branch_id, staff_id, service_id,
                                   appointment_date, appointment_time, status, notes, source)
  values (v_owner, v_name, v_phone, v_email, p_branch_id, v_staff, p_service_ids[1],
          p_date, p_time, v_status, nullif(left(btrim(coalesce(p_notes, '')), 1000), ''), 'online')
  returning id into v_id;

  insert into public.appointment_services (appointment_id, service_id, user_id)
  select v_id, sid, v_owner from unnest(p_service_ids) sid;

  -- add to the client list if new
  if not exists (select 1 from public.clients c where c.user_id = v_owner
                   and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')) then
    -- some databases enforce unique client names per business; never let that block a booking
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
    'date', p_date, 'time', to_char(p_time, 'HH24:MI'), 'owner_id', v_owner
  );
end;
$$;

-- Public RPCs: callable by anyone (they validate the slug and expose nothing private)
revoke all on function public.booking_page(text) from public;
revoke all on function public.booking_slots(text, uuid, uuid[], uuid, date) from public;
revoke all on function public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text) from public;
grant execute on function public.booking_page(text) to anon, authenticated, service_role;
grant execute on function public.booking_slots(text, uuid, uuid[], uuid, date) to anon, authenticated, service_role;
grant execute on function public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text) to anon, authenticated, service_role;
-- internal helpers stay private
revoke all on function public.account_is_active(uuid) from public, anon, authenticated;
revoke all on function public.booking_owner(text) from public, anon, authenticated;
revoke all on function public.appointment_duration_min(uuid) from public, anon;
grant execute on function public.appointment_duration_min(uuid) to authenticated, service_role;

-- ─── 7. Plans: online booking is included in every plan ─────────────────────
update public.plans
   set features = jsonb_insert(features, '{3}', '"Online booking page"'::jsonb),
       modules  = case when modules ? 'booking' then modules else modules || '["booking"]'::jsonb end
 where not (features ? 'Online booking page');
