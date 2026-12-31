-- ============================================================================
-- SnipForce: the client app  (2026-12-31)
--
-- Each salon gets its own app for clients at /my/<booking link>. It installs from the browser. A client
-- signs in and sees only their own visits, balances, forms and receipts at that one salon.
--
-- Who gets in:
--   - a one-time code sent to the email the salon has for the client, or
--   - a one-time link or QR code the team makes on the client's profile (also for clients without an email).
--   A phone number alone is never enough.
--   An email typed on a public page (online booking, self check-in) only opens the bookings made with that
--   email, until that person has been in for one of them or the team confirms the address. Otherwise anybody
--   could book with somebody else's number and read their history.
--   Codes, links and sessions are stored as hashes only.
--
-- Everything the client's phone asks for goes through our server (service role). Off until the owner
-- switches the feature on.
--
-- Run after 20261231i_text_reminders.sql. Safe to run more than once.
-- ============================================================================
begin;

-- ─── 1. Where a client's email came from ────────────────────────────────────
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'clients' and column_name = 'email_unconfirmed') then
    alter table public.clients add column email_unconfirmed boolean not null default false;
    -- clients that were created by an online booking or a self check-in: nobody at the salon has checked the email
    update public.clients c set email_unconfirmed = true
     where nullif(btrim(c.email), '') is not null
       and (exists (select 1 from public.appointments a where a.user_id = c.user_id and a.source = 'online' and public.phone_key(a.client_phone) = public.phone_key(c.phone)
                       and lower(btrim(a.client_email)) = lower(btrim(c.email)) and a.created_at between c.created_at - interval '5 seconds' and c.created_at + interval '5 seconds')
         or exists (select 1 from public.queue_tickets q where q.owner_id = c.user_id and q.created_by is null and public.phone_key(q.client_phone) = public.phone_key(c.phone)
                       and lower(btrim(q.client_email)) = lower(btrim(c.email)) and q.joined_at between c.created_at - interval '5 seconds' and c.created_at + interval '5 seconds'));
  end if;
end $$;
create index if not exists idx_clients_owner_email on public.clients (user_id, lower(btrim(email))) where email is not null;

create or replace function public.client_email_source()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.email is distinct from old.email then
    if nullif(btrim(coalesce(new.email, '')), '') is null then new.email_unconfirmed := false;
    elsif auth.uid() is null and not public.is_service_role() then new.email_unconfirmed := true;   -- typed on a public page
    else -- the team typed it, unless it was copied from an unconfirmed record of the same person (merging duplicates)
      new.email_unconfirmed := exists (select 1 from clients o where o.user_id = new.user_id and o.id <> new.id and o.email_unconfirmed
        and lower(btrim(o.email)) = lower(btrim(new.email)) and public.phone_key(o.phone) = public.phone_key(new.phone));
    end if;
  elsif current_user in ('authenticated', 'anon') then new.email_unconfirmed := old.email_unconfirmed;  -- only client_app_email_ok() confirms it
  end if;
  return new;
end $$;
drop trigger if exists trg_client_email_source on public.clients;
create trigger trg_client_email_source before insert or update of email, email_unconfirmed on public.clients
  for each row execute function public.client_email_source();

-- Does this email really belong to this client?
create or replace function public.client_email_trusted(p_client uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select not c.email_unconfirmed or exists (
           select 1 from appointments a where a.user_id = c.user_id and a.source = 'online' and a.status = 'completed'
              and public.phone_key(a.client_phone) = public.phone_key(c.phone) and lower(btrim(a.client_email)) = lower(btrim(c.email)))
    from clients c where c.id = p_client), false)
$$;

-- ─── 2. Tables ──────────────────────────────────────────────────────────────
create table if not exists public.client_app_sessions (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references public.profiles(id) on delete cascade,
  client_id    uuid not null references public.clients(id) on delete cascade,
  email        text,                       -- signed in with this address; null = with the team's link
  token_hash   text not null unique,
  device       text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  revoked_at   timestamptz
);
create index if not exists idx_client_app_sessions_client on public.client_app_sessions (client_id) where revoked_at is null;
alter table public.client_app_sessions enable row level security;
-- no policies on purpose, here and below: only through the functions
grant select, insert, update, delete on public.client_app_sessions to authenticated;
grant select, insert, update, delete on public.client_app_sessions to service_role;
grant select on public.client_app_sessions to anon;

create table if not exists public.client_app_codes (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  email      text not null,
  session_id uuid references public.client_app_sessions(id) on delete cascade,   -- set: a signed-in client is adding this email
  code_hash  text not null,
  attempts   smallint not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at    timestamptz
);
create index if not exists idx_client_app_codes on public.client_app_codes (owner_id, email, created_at desc);
alter table public.client_app_codes enable row level security;
grant select, insert, update, delete on public.client_app_codes to authenticated;
grant select, insert, update, delete on public.client_app_codes to service_role;
grant select on public.client_app_codes to anon;

create table if not exists public.client_app_links (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  client_id  uuid not null references public.clients(id) on delete cascade,
  token_hash text not null unique,
  created_by uuid,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  used_at    timestamptz
);
alter table public.client_app_links enable row level security;
grant select, insert, update, delete on public.client_app_links to authenticated;
grant select, insert, update, delete on public.client_app_links to service_role;
grant select on public.client_app_links to anon;

create table if not exists public.client_app_push (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  session_id uuid not null references public.client_app_sessions(id) on delete cascade,
  endpoint   text not null unique check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh     text not null check (length(p256dh) between 80 and 100),
  auth       text not null check (length(auth) between 20 and 30),
  lang       text not null default 'en' check (lang in ('en', 'ar')),
  fails      smallint not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists idx_client_app_push_session on public.client_app_push (session_id);
alter table public.client_app_push enable row level security;
grant select, insert, update, delete on public.client_app_push to authenticated;
grant select, insert, update, delete on public.client_app_push to service_role;
grant select on public.client_app_push to anon;

-- one row per notification: what stops the same one being sent twice
create table if not exists public.client_app_notices (
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  dedupe_key text not null,
  created_at timestamptz not null default now(),
  primary key (owner_id, dedupe_key)
);
alter table public.client_app_notices enable row level security;
grant select, insert, update, delete on public.client_app_notices to authenticated;
grant select, insert, update, delete on public.client_app_notices to service_role;
grant select on public.client_app_notices to anon;

-- ─── 3. The salon behind a link ─────────────────────────────────────────────
create or replace function public.client_app_owner(p_slug text)
returns uuid language sql stable security definer set search_path = public as $$
  select p.id from profiles p where lower(p.booking_slug) = lower(btrim(p_slug)) and public.account_is_active(p.id) and public.salon_feature(p.id, 'client_app', false) limit 1
$$;

-- What anybody may see: the sign-in page and the app's name and icon.
create or replace function public.client_app_brand(p_slug text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('slug', p.booking_slug, 'name', coalesce(nullif(btrim(p.salon_name), ''), 'Your salon'), 'logo', p.salon_logo_url, 'phone', p.salon_phone,
                            'locale', coalesce(p.locale, 'en-US'), 'booking', p.booking_enabled)
    from profiles p where p.id = public.client_app_owner(p_slug)
$$;

-- ─── 4. Signing in (server only) ────────────────────────────────────────────
-- A new code. 'send' is false for an address we don't know or one that has asked too often: the server
-- must answer the visitor the same way every time, so nobody can find out who is a client.
create or replace function public.client_app_code(p_slug text, p_email text, p_code_hash text, p_session text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.client_app_owner(p_slug); v_email text := lower(btrim(coalesce(p_email, ''))); s client_app_sessions%rowtype; v_send boolean := false;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  if v_owner is null then return null; end if;
  if p_session is not null then
    s := public.client_app_session(p_slug, p_session);
    if s.id is null then raise exception 'SIGNED_OUT'; end if;
    if s.email is not null and not public.client_email_trusted(s.client_id) then raise exception 'NOT_ALLOWED'; end if;
  end if;
  if public.valid_email(v_email) then
    perform pg_advisory_xact_lock(hashtextextended('client_app_code' || v_owner || v_email, 0));
    v_send := (s.id is not null or exists (select 1 from clients where user_id = v_owner and lower(btrim(email)) = v_email and public.phone_key(phone) is not null))
      and (select count(*) filter (where created_at > now() - interval '1 hour') < 5 and count(*) < 10
             from client_app_codes where owner_id = v_owner and email = v_email and created_at > now() - interval '1 day')
      -- one client can't use the app to send codes to a list of addresses
      and (s.id is null or (select count(*) < 5 from client_app_codes c join client_app_sessions x on x.id = c.session_id where x.client_id = s.client_id and c.created_at > now() - interval '1 day'));
  end if;
  if v_send then
    delete from client_app_codes where created_at < now() - interval '2 days';
    insert into client_app_codes (owner_id, email, session_id, code_hash) values (v_owner, v_email, s.id, p_code_hash);
  end if;
  return (select jsonb_build_object('send', v_send, 'email', v_email, 'salon', coalesce(nullif(btrim(p.salon_name), ''), 'Your salon'), 'logo', p.salon_logo_url, 'reply_to', p.email) from profiles p where p.id = v_owner);
end $$;

-- Is the code right? Every wrong try counts against all of this address's live codes. Returns the code's id.
create or replace function public.client_app_check_code(p_owner uuid, p_email text, p_code_hash text, p_session uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('client_app_code' || p_owner || p_email, 0));
  select id into v_id from client_app_codes where owner_id = p_owner and email = p_email and session_id is not distinct from p_session
     and used_at is null and expires_at > now() and attempts < 5 and code_hash = p_code_hash limit 1;
  if v_id is null then
    update client_app_codes set attempts = attempts + 1 where owner_id = p_owner and email = p_email and session_id is not distinct from p_session and used_at is null and expires_at > now() and attempts < 5;
  else
    update client_app_codes set used_at = now() where owner_id = p_owner and email = p_email and session_id is not distinct from p_session and used_at is null;
  end if;
  return v_id;
end $$;

create or replace function public.client_app_verify(p_slug text, p_email text, p_code_hash text, p_token_hash text, p_device text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.client_app_owner(p_slug); v_email text := lower(btrim(coalesce(p_email, ''))); v_client uuid;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  if v_owner is null or public.client_app_check_code(v_owner, v_email, p_code_hash, null) is null then return false; end if;
  -- a family can share an address: start with whoever was here last, they can switch in the app
  select c.id into v_client from clients c where c.user_id = v_owner and lower(btrim(c.email)) = v_email and public.phone_key(c.phone) is not null
   order by public.client_email_trusted(c.id) desc, (select max(w.created_at) from walk_ins w where w.user_id = v_owner and public.phone_key(w.client_phone) = public.phone_key(c.phone)) desc nulls last, c.created_at desc limit 1;
  if v_client is null then return false; end if;
  insert into client_app_sessions (owner_id, client_id, email, token_hash, device) values (v_owner, v_client, v_email, p_token_hash, left(p_device, 80));
  return true;
end $$;

create or replace function public.client_app_connect(p_slug text, p_link_hash text, p_token_hash text, p_device text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.client_app_owner(p_slug); l client_app_links%rowtype;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  update client_app_links set used_at = now() where owner_id = v_owner and token_hash = p_link_hash and used_at is null and expires_at > now() returning * into l;
  if l.id is null then return false; end if;
  insert into client_app_sessions (owner_id, client_id, token_hash, device) values (v_owner, l.client_id, p_token_hash, left(p_device, 80));
  return true;
end $$;

-- The signed-in device, if it still counts: not signed out, used in the last 180 days, and the client still has that email.
create or replace function public.client_app_session(p_slug text, p_token_hash text)
returns public.client_app_sessions language sql stable security definer set search_path = public as $$
  select s.* from client_app_sessions s join clients c on c.id = s.client_id and c.user_id = s.owner_id
   where s.token_hash = p_token_hash and s.owner_id = public.client_app_owner(p_slug) and s.revoked_at is null and s.last_seen_at > now() - interval '180 days'
     and (s.email is null or lower(btrim(c.email)) = s.email) and public.phone_key(c.phone) is not null
$$;

-- ─── 5. What a client sees (server only) ────────────────────────────────────
create or replace function public.client_app_data(p_slug text, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  s client_app_sessions%rowtype; c clients%rowtype; p profiles%rowtype; v_key text; v_limited boolean; v_now timestamp; a record; b jsonb;
  v_up jsonb := '[]'::jsonb; v_past jsonb; v_names jsonb; v_wallet boolean; v_consent text;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  s := public.client_app_session(p_slug, p_token_hash);
  if s.id is null then return null; end if;
  if s.last_seen_at < now() - interval '6 hours' then update client_app_sessions set last_seen_at = now() where id = s.id; end if;
  select * into c from clients where id = s.client_id;
  select * into p from profiles where id = s.owner_id;
  v_key := public.phone_key(c.phone);
  v_limited := s.email is not null and not public.client_email_trusted(c.id);
  v_now := now() at time zone coalesce(p.salon_timezone, 'UTC');

  -- upcoming: a booking in several parts counts once, by its first part
  for a in select x.manage_token as token from appointments x
            where x.user_id = p.id and public.phone_key(x.client_phone) = v_key and (not v_limited or lower(btrim(x.client_email)) = s.email)
              and coalesce(x.status, 'pending') in ('pending', 'confirmed', 'arrived', 'in_service') and x.appointment_date between v_now::date - 1 and v_now::date + 400
              and x.appointment_date + x.appointment_time > v_now - interval '3 hours' and x.manage_token is not null
              and not exists (select 1 from appointments e where x.group_id is not null and e.group_id = x.group_id and e.user_id = x.user_id and (e.appointment_date, e.appointment_time, e.id) < (x.appointment_date, x.appointment_time, x.id))
            order by x.appointment_date, x.appointment_time limit 10 loop
    b := public.manage_booking(a.token);
    if b is not null then
      v_up := v_up || jsonb_build_array((b -> 'appointment') || jsonb_build_object('token', a.token, 'can_change', b -> 'can_change', 'address', b -> 'business' -> 'address',
        'forms', coalesce((select jsonb_agg(f) from jsonb_array_elements(public.manage_booking_forms(a.token)) f where f ->> 'status' = 'pending'), '[]'::jsonb)));
    end if;
  end loop;

  select coalesce(jsonb_agg(v.j order by v.ts desc), '[]'::jsonb) into v_past from (
    select x.* from (
      select w.created_at as ts, jsonb_build_object('kind', 'sale', 'id', w.id, 'date', coalesce(w.business_date, (w.created_at at time zone coalesce(p.salon_timezone, 'UTC'))::date),
               'amount', w.total, 'refunded', w.payment_status = 'refunded', 'staff', (select name from staff where id = w.staff_id), 'staff_id', w.staff_id,
               'branch', (select name from branches where id = w.branch_id), 'branch_id', w.branch_id,
               'services', coalesce((select jsonb_agg(coalesce(ws.service_name, sv.name) order by ws.created_at, ws.id) from walk_in_services ws left join services sv on sv.id = ws.service_id where ws.walk_in_id = w.id), '[]'::jsonb),
               'products', coalesce((select jsonb_agg(wp.name order by wp.created_at, wp.id) from walk_in_products wp where wp.walk_in_id = w.id), '[]'::jsonb),
               'again', coalesce((select jsonb_agg(distinct sv.id) from walk_in_services ws join services sv on sv.id = ws.service_id and sv.online_bookable where ws.walk_in_id = w.id), '[]'::jsonb),
               'receipt', (select t.receipt_token from pos_transactions t where t.walk_in_id = w.id and t.kind = 'sale' order by t.created_at limit 1),
               'rating', (select r.rating from reviews r where r.walk_in_id = w.id or r.appointment_id = w.appointment_id order by r.created_at desc limit 1),
               'can_rate', w.staff_id is not null and w.payment_status = 'paid' and w.created_at > now() - interval '30 days') as j
        from walk_ins w where w.user_id = p.id and public.phone_key(w.client_phone) = v_key and w.payment_status in ('paid', 'refunded')
         and (not v_limited or exists (select 1 from appointments x where x.id = w.appointment_id and lower(btrim(x.client_email)) = s.email))
      union all
      select (x.appointment_date + x.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC'), jsonb_build_object('kind', 'appointment', 'id', x.id, 'date', x.appointment_date,
               'amount', null, 'refunded', false, 'staff', (select name from staff where id = x.staff_id), 'staff_id', x.staff_id,
               'branch', (select name from branches where id = x.branch_id), 'branch_id', x.branch_id,
               'services', coalesce((select jsonb_agg(sv.name order by sv.name) from appointment_services z join services sv on sv.id = z.service_id where z.appointment_id = x.id), '[]'::jsonb),
               'products', '[]'::jsonb,
               'again', coalesce((select jsonb_agg(distinct sv.id) from appointment_services z join services sv on sv.id = z.service_id and sv.online_bookable where z.appointment_id = x.id), '[]'::jsonb),
               'receipt', null, 'rating', (select r.rating from reviews r where r.appointment_id = x.id order by r.created_at desc limit 1),
               'can_rate', x.staff_id is not null and x.appointment_date > v_now::date - 30)
        from appointments x where x.user_id = p.id and public.phone_key(x.client_phone) = v_key and x.status = 'completed'
         and (not v_limited or lower(btrim(x.client_email)) = s.email) and not exists (select 1 from walk_ins w where w.appointment_id = x.id)
    ) x order by x.ts desc limit 60) v;

  if exists (select 1 from campaign_settings where owner_id = p.id) and public.salon_feature(p.id, 'campaigns') and nullif(btrim(coalesce(c.email, '')), '') is not null then
    v_consent := case when exists (select 1 from marketing_optouts o where o.owner_id = p.id and o.email = lower(btrim(c.email))) then 'no' else coalesce(c.marketing_consent, 'no') end;
  end if;
  v_wallet := public.salon_feature(p.id, 'wallet') or c.wallet_balance > 0;
  select coalesce(jsonb_object_agg(id::text, name), '{}'::jsonb) into v_names from services where user_id = p.id;

  return jsonb_build_object(
    'business', jsonb_build_object('name', coalesce(nullif(btrim(p.salon_name), ''), 'Your salon'), 'logo', p.salon_logo_url, 'phone', p.salon_phone, 'address', p.salon_address, 'country', p.country,
      'currency', coalesce(p.salon_currency, 'USD'), 'locale', coalesce(p.locale, 'en-US'), 'time_format', coalesce(p.time_format, '12h'), 'today', v_now::date, 'now', to_char(v_now, 'HH24:MI'),
      'booking', p.booking_enabled, 'reviews', public.salon_feature(p.id, 'review_prompt')),
    'me', jsonb_build_object('id', c.id, 'name', c.name, 'phone', c.phone, 'email', c.email, 'birthday', case when v_limited then null else c.birthday end, 'limited', v_limited, 'marketing', v_consent,
      'others', case when s.email is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name) order by o.name) from clients o
                   where o.user_id = p.id and o.id <> c.id and lower(btrim(o.email)) = s.email and public.phone_key(o.phone) is not null), '[]'::jsonb) end),
    'upcoming', v_up,
    'visits', v_past,
    'loyalty', case when not v_limited and (p.loyalty_enabled or c.loyalty_balance > 0) then jsonb_build_object('balance', c.loyalty_balance, 'earn_pct', case when p.loyalty_enabled then p.loyalty_earn_pct end) end,
    'wallet', case when not v_limited and v_wallet then jsonb_build_object('balance', c.wallet_balance, 'entries', coalesce((select jsonb_agg(jsonb_build_object('kind', l.kind, 'amount', l.amount, 'at', l.created_at) order by l.created_at desc)
                 from (select * from wallet_ledger where client_id = c.id order by created_at desc limit 12) l), '[]'::jsonb)) end,
    'memberships', case when v_limited then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('name', mp.name, 'status', m.status, 'renews', m.next_billing_date, 'discount', mp.discount_percentage,
                 'left', (select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(v_names ->> k, 'Service'), 'n', v::numeric) order by v_names ->> k), '[]'::jsonb) from jsonb_each_text(coalesce(m.services_remaining, '{}'::jsonb)) e(k, v) where v ~ '^[0-9.]+$'))
                 order by m.created_at desc) from client_memberships m join membership_plans mp on mp.id = m.plan_id
                 where m.owner_id = p.id and public.phone_key(m.client_phone) = v_key and m.status in ('active', 'paused')), '[]'::jsonb) end,
    'packages', case when v_limited then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('name', k.name, 'expires', cp.expiry_date,
                 'left', (select coalesce(jsonb_agg(jsonb_build_object('name', coalesce(v_names ->> kk, 'Service'), 'n', v::numeric) order by v_names ->> kk), '[]'::jsonb) from jsonb_each_text(coalesce(cp.services_remaining, '{}'::jsonb)) e(kk, v) where v ~ '^[0-9.]+$'))
                 order by cp.expiry_date nulls last) from client_packages cp join packages k on k.id = cp.package_id
                 where cp.owner_id = p.id and public.phone_key(cp.client_phone) = v_key and cp.status = 'active' and (cp.expiry_date is null or cp.expiry_date >= v_now::date)), '[]'::jsonb) end);
end $$;

-- Name, phone and email for the booking page, so a signed-in client doesn't type them again.
create or replace function public.client_app_me(p_slug text, p_token_hash text)
returns jsonb language sql stable security definer set search_path = public as $$
  select case when public.is_service_role() then (select jsonb_build_object('name', c.name, 'phone', c.phone, 'email', coalesce(s.email, c.email))
    from public.client_app_session(p_slug, p_token_hash) s join clients c on c.id = s.client_id) end
$$;

-- ─── 6. What a client can change (server only) ──────────────────────────────
create or replace function public.client_app_act(p_slug text, p_token_hash text, p_action text, p jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare s client_app_sessions%rowtype; c clients%rowtype; v_key text; v_limited boolean; v_staff uuid; v_walk uuid; v_appt uuid; v_n int; v_id uuid; v_text text; v_email text;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  s := public.client_app_session(p_slug, p_token_hash);
  if s.id is null then raise exception 'SIGNED_OUT'; end if;
  select * into c from clients where id = s.client_id for update;
  v_key := public.phone_key(c.phone);
  v_limited := s.email is not null and not public.client_email_trusted(c.id);

  if p_action = 'signout' then
    update client_app_sessions set revoked_at = now() where id = s.id;
    delete from client_app_push where session_id = s.id;

  elsif p_action = 'switch' then
    v_id := (p ->> 'client')::uuid;
    if s.email is null or not exists (select 1 from clients o where o.id = v_id and o.user_id = s.owner_id and lower(btrim(o.email)) = s.email and public.phone_key(o.phone) is not null) then raise exception 'NOT_ALLOWED'; end if;
    update client_app_sessions set client_id = v_id where id = s.id;

  elsif p_action = 'marketing' then
    v_email := lower(btrim(c.email));
    if not public.valid_email(v_email) then raise exception 'NO_EMAIL'; end if;
    if (p ->> 'on')::boolean then
      update clients set marketing_consent = 'yes', marketing_consent_at = now(), marketing_consent_source = 'app' where id = c.id;
      delete from marketing_optouts where owner_id = s.owner_id and email = v_email;
    else
      insert into marketing_optouts (owner_id, email, source) values (s.owner_id, v_email, 'client') on conflict do nothing;
      update clients set marketing_consent = 'no', marketing_consent_at = now(), marketing_consent_source = 'client' where user_id = s.owner_id and lower(btrim(email)) = v_email;
      update campaign_sends set status = 'skipped', error = 'Unsubscribed' where owner_id = s.owner_id and email = v_email and status = 'queued';
    end if;

  elsif p_action = 'birthday' then
    if v_limited then raise exception 'NOT_ALLOWED'; end if;
    if nullif(p ->> 'birthday', '')::date not between date '1900-01-01' and current_date then raise exception 'INVALID_BIRTHDAY'; end if;
    update clients set birthday = nullif(p ->> 'birthday', '')::date where id = c.id;

  elsif p_action = 'rate' then
    v_id := (p ->> 'id')::uuid; v_n := (p ->> 'rating')::int; v_text := nullif(left(btrim(coalesce(p ->> 'comment', '')), 500), '');
    if v_n is null or v_n not between 1 and 5 or not public.salon_feature(s.owner_id, 'review_prompt') then raise exception 'NOT_ALLOWED'; end if;
    if p ->> 'kind' = 'sale' then
      select w.id, w.appointment_id, w.staff_id into v_walk, v_appt, v_staff from walk_ins w
       where w.id = v_id and w.user_id = s.owner_id and public.phone_key(w.client_phone) = v_key and w.payment_status = 'paid' and w.created_at > now() - interval '30 days'
         and (not v_limited or exists (select 1 from appointments x where x.id = w.appointment_id and lower(btrim(x.client_email)) = s.email));
    else
      select x.id, x.staff_id into v_appt, v_staff from appointments x where x.id = v_id and x.user_id = s.owner_id and public.phone_key(x.client_phone) = v_key and x.status = 'completed'
         and x.appointment_date > current_date - 31 and (not v_limited or lower(btrim(x.client_email)) = s.email);
    end if;
    if v_staff is null then raise exception 'NOT_ALLOWED'; end if;
    if exists (select 1 from reviews r where r.walk_in_id = v_walk or r.appointment_id = v_appt) then raise exception 'ALREADY_RATED'; end if;
    insert into reviews (user_id, staff_id, appointment_id, walk_in_id, rating, comment, client_name) values (s.owner_id, v_staff, v_appt, v_walk, v_n, v_text, c.name);
    insert into notifications (user_id, type, title, message, link)
    values (s.owner_id, 'new_review', 'New review', c.name || ' gave ' || (select name from staff where id = v_staff) || ' ' || v_n || case when v_n = 1 then ' star' else ' stars' end, '/reviews');

  elsif p_action = 'push_on' then
    -- a shared phone: the notifications belong to whoever is signed in now
    insert into client_app_push (owner_id, session_id, endpoint, p256dh, auth, lang) values (s.owner_id, s.id, p ->> 'endpoint', p ->> 'p256dh', p ->> 'auth', case when p ->> 'lang' = 'ar' then 'ar' else 'en' end)
    on conflict (endpoint) do update set owner_id = excluded.owner_id, session_id = excluded.session_id, p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang, fails = 0;
    delete from client_app_push where session_id = s.id and id not in (select id from client_app_push where session_id = s.id order by created_at desc limit 3);

  elsif p_action = 'push_off' then
    delete from client_app_push where session_id = s.id;
  else raise exception 'NOT_ALLOWED';
  end if;
end $$;

-- A signed-in client adds or changes their email, after typing the code we sent there.
create or replace function public.client_app_email_set(p_slug text, p_token_hash text, p_email text, p_code_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare s client_app_sessions%rowtype; v_email text := lower(btrim(coalesce(p_email, ''))); v_old text;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  s := public.client_app_session(p_slug, p_token_hash);
  if s.id is null then raise exception 'SIGNED_OUT'; end if;
  if s.email is not null and not public.client_email_trusted(s.client_id) then raise exception 'NOT_ALLOWED'; end if;
  if public.client_app_check_code(s.owner_id, v_email, p_code_hash, s.id) is null then return false; end if;
  select email into v_old from clients where id = s.client_id for update;
  update clients set email = v_email where id = s.client_id;
  update clients set email_unconfirmed = false where id = s.client_id;
  update client_app_sessions set email = v_email where id = s.id;
  insert into audit_log (user_id, action, entity_type, entity_id, details)
  values (s.owner_id, 'client_email_changed', 'client', s.client_id::text, jsonb_build_object('client', (select name from clients where id = s.client_id), 'by', 'the client, in the app'));
  return true;
end $$;

-- ─── 7. Notifications (server only) ─────────────────────────────────────────
-- The devices that get a notification about this appointment.
create or replace function public.client_app_devices(p_appointment uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth, 'lang', d.lang, 'slug', p.booking_slug, 'salon', coalesce(p.salon_name, 'Your salon'),
           'date', a.appointment_date, 'time', to_char(a.appointment_time, 'HH24:MI'), 'locale', coalesce(p.locale, 'en-US'), 'time_format', coalesce(p.time_format, '12h'))), '[]'::jsonb)
    from appointments a join profiles p on p.id = a.user_id
    join clients c on c.user_id = a.user_id and public.phone_key(c.phone) = public.phone_key(a.client_phone)
    join client_app_sessions s on s.client_id = c.id and s.revoked_at is null and s.last_seen_at > now() - interval '180 days'
     and (s.email is null or (lower(btrim(c.email)) = s.email and (public.client_email_trusted(c.id) or lower(btrim(a.client_email)) = s.email)))
    join client_app_push d on d.session_id = s.id
   where a.id = p_appointment and public.is_service_role() and public.salon_feature(p.id, 'client_app', false) and public.account_is_active(p.id)
$$;

create or replace function public.claim_due_push(p_limit integer default 200)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  delete from client_app_notices where created_at < now() - interval '60 days';
  with due as (
    select a.id, a.user_id, 'reminder:' || a.id || ':' || a.appointment_date || ':' || to_char(a.appointment_time, 'HH24:MI') as dedupe, x.start_at
      from profiles p
      join appointments a on a.user_id = p.id
      cross join lateral (select (a.appointment_date + a.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC') as start_at) x
      cross join lateral (select public.text_send_at(x.start_at, p.reminder_hours_before, coalesce(p.salon_timezone, 'UTC')) as send_at) w
     where p.reminders_enabled and public.salon_feature(p.id, 'client_app', false) and exists (select 1 from client_app_push d where d.owner_id = p.id)
       and a.appointment_date between (now() at time zone 'UTC')::date - 1 and (now() at time zone 'UTC')::date + 4
       and coalesce(a.status, 'pending') in ('pending', 'confirmed') and w.send_at <= now() and x.start_at > now() + interval '30 minutes'
       and extract(hour from now() at time zone coalesce(p.salon_timezone, 'UTC')) between 8 and 20 and a.created_at < w.send_at
       and not exists (select 1 from appointments e where a.group_id is not null and e.group_id = a.group_id and e.id <> a.id
                          and coalesce(e.status, 'pending') in ('pending', 'confirmed') and (e.appointment_date, e.appointment_time, e.id) < (a.appointment_date, a.appointment_time, a.id))),
  ready as (select d.*, public.client_app_devices(d.id) as devices from due d
             where not exists (select 1 from client_app_notices n where n.owner_id = d.user_id and n.dedupe_key = d.dedupe)),
  ins as (insert into client_app_notices (owner_id, dedupe_key) select user_id, dedupe from ready where jsonb_array_length(devices) > 0 order by start_at limit greatest(0, least(p_limit, 500))
          on conflict do nothing returning owner_id, dedupe_key)
  select coalesce(jsonb_agg(x), '[]'::jsonb) into v from ins i join ready r on r.user_id = i.owner_id and r.dedupe = i.dedupe_key cross join lateral jsonb_array_elements(r.devices) x;
  return v;
end $$;

-- p_ok: delivered; p_gone: the phone no longer accepts them
create or replace function public.client_app_push_result(p_id uuid, p_ok boolean, p_gone boolean default false)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  if p_gone then delete from client_app_push where id = p_id;
  elsif p_ok then update client_app_push set fails = 0 where id = p_id and fails > 0;
  else
    update client_app_push set fails = fails + 1 where id = p_id;
    delete from client_app_push where id = p_id and fails >= 10;
  end if;
end $$;

-- ─── 8. The team's side (a client's profile) ────────────────────────────────
create or replace function public.client_app_client(p_key text, p_perms text[])
returns public.clients language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); c clients%rowtype;
begin
  if v_owner is null or not public.has_any_perm(v_owner, p_perms) then raise exception 'NOT_ALLOWED'; end if;
  select * into c from clients where user_id = v_owner and public.phone_key(phone) = public.phone_key(p_key)
     and (public.my_branch_ids() is null or branch_ids && public.my_branch_ids()) order by created_at desc limit 1;
  return c;
end $$;

create or replace function public.client_app_status(p_key text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare c clients%rowtype := public.client_app_client(p_key, array['clients', 'clients_edit']);
begin
  if c.id is null then return null; end if;
  return jsonb_build_object('slug', (select booking_slug from profiles where id = c.user_id), 'email', nullif(btrim(coalesce(c.email, '')), ''), 'email_ok', public.client_email_trusted(c.id),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('device', s.device, 'since', s.created_at, 'last', s.last_seen_at) order by s.last_seen_at desc), '[]'::jsonb) from client_app_sessions s
                 where s.client_id = c.id and s.revoked_at is null and s.last_seen_at > now() - interval '180 days' and (s.email is null or lower(btrim(c.email)) = s.email)));
end $$;

-- A link that signs this client in, once, within 24 hours. Earlier unused links stop working.
create or replace function public.client_app_invite(p_key text)
returns text language plpgsql security definer set search_path = public as $$
declare c clients%rowtype := public.client_app_client(p_key, array['clients_edit']); v text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if c.id is null then raise exception 'CLIENT_NOT_FOUND'; end if;
  if not public.salon_feature(c.user_id, 'client_app', false) then raise exception 'APP_OFF'; end if;
  delete from client_app_links where client_id = c.id and used_at is null;
  insert into client_app_links (owner_id, client_id, token_hash, created_by) values (c.user_id, c.id, encode(sha256(convert_to(v, 'UTF8')), 'hex'), auth.uid());
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details) values (c.user_id, auth.uid(), 'client_app_invite', 'client', c.id::text, jsonb_build_object('client', c.name));
  return v;
end $$;

create or replace function public.client_app_signout_all(p_key text)
returns void language plpgsql security definer set search_path = public as $$
declare c clients%rowtype := public.client_app_client(p_key, array['clients_edit']);
begin
  if c.id is null then raise exception 'CLIENT_NOT_FOUND'; end if;
  delete from client_app_push where session_id in (select id from client_app_sessions where client_id = c.id);
  update client_app_sessions set revoked_at = now() where client_id = c.id and revoked_at is null;
  delete from client_app_links where client_id = c.id and used_at is null;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details) values (c.user_id, auth.uid(), 'client_app_signout', 'client', c.id::text, jsonb_build_object('client', c.name));
end $$;

create or replace function public.client_app_email_ok(p_key text)
returns void language plpgsql security definer set search_path = public as $$
declare c clients%rowtype := public.client_app_client(p_key, array['clients_edit']);
begin
  if c.id is null then raise exception 'CLIENT_NOT_FOUND'; end if;
  update clients set email_unconfirmed = false where id = c.id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details) values (c.user_id, auth.uid(), 'client_email_confirmed', 'client', c.id::text, jsonb_build_object('client', c.name));
end $$;

-- ─── 9. Who may call what ───────────────────────────────────────────────────
revoke all on function public.client_email_source(), public.client_email_trusted(uuid), public.client_app_owner(text), public.client_app_code(text, text, text, text), public.client_app_check_code(uuid, text, text, uuid),
  public.client_app_verify(text, text, text, text, text), public.client_app_connect(text, text, text, text), public.client_app_session(text, text), public.client_app_data(text, text), public.client_app_me(text, text),
  public.client_app_act(text, text, text, jsonb), public.client_app_email_set(text, text, text, text), public.client_app_devices(uuid), public.claim_due_push(integer), public.client_app_push_result(uuid, boolean, boolean),
  public.client_app_client(text, text[]) from public, anon, authenticated;
grant execute on function public.client_app_code(text, text, text, text), public.client_app_verify(text, text, text, text, text), public.client_app_connect(text, text, text, text), public.client_app_data(text, text),
  public.client_app_me(text, text), public.client_app_act(text, text, text, jsonb), public.client_app_email_set(text, text, text, text), public.client_app_devices(uuid), public.claim_due_push(integer),
  public.client_app_push_result(uuid, boolean, boolean) to service_role;
revoke all on function public.client_app_brand(text) from public;
grant execute on function public.client_app_brand(text) to anon, authenticated, service_role;
revoke all on function public.client_app_status(text), public.client_app_invite(text), public.client_app_signout_all(text), public.client_app_email_ok(text) from public, anon;
grant execute on function public.client_app_status(text), public.client_app_invite(text), public.client_app_signout_all(text), public.client_app_email_ok(text) to authenticated;

commit;
notify pgrst, 'reload schema';
