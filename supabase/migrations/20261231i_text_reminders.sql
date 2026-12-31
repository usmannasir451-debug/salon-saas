-- ============================================================================
-- SnipForce: appointment reminders by SMS or WhatsApp  (2026-12-31)
--
--   - text_settings: each salon's channel and who gets texts (owner), and its monthly allowance
--     (SnipForce admin only, 0 until set, because every text costs money)
--   - text_messages: one row per text, also what stops a reminder being sent twice
--   - text_optouts: numbers that replied STOP. The sender is shared, so it counts for every salon
--   - claim_due_texts(): what the reminders job sends (service role only)
--
-- Texts are only ever sent by the scheduled job for an existing appointment, never straight from a
-- public page, so nobody can run up the bill with fake bookings.
--
-- Run after 20261231h_campaigns.sql. Safe to run more than once.
-- ============================================================================

create table if not exists public.text_settings (
  owner_id      uuid primary key references public.profiles(id) on delete cascade,
  channel       text not null default 'off' check (channel in ('off', 'sms', 'whatsapp')),
  audience      text not null default 'all' check (audience in ('all', 'no_email')),
  monthly_limit integer not null default 0 check (monthly_limit between 0 and 100000),
  updated_at    timestamptz not null default now()
);
alter table public.text_settings enable row level security;
-- no policies on purpose: only through the functions below (nobody can raise their own allowance)
grant select, insert, update, delete on public.text_settings to authenticated;
grant select, insert, update, delete on public.text_settings to service_role;
grant select on public.text_settings to anon;

create table if not exists public.text_messages (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  client_name    text,
  phone          text not null,
  channel        text not null check (channel in ('sms', 'whatsapp')),
  dedupe_key     text not null,
  -- sending → sent → delivered / read, or failed (never left us) / undelivered (the network refused it) / skipped (not a number we can text)
  status         text not null default 'sending' check (status in ('sending', 'sent', 'delivered', 'read', 'undelivered', 'failed', 'skipped')),
  error          text,
  provider_id    text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (owner_id, dedupe_key)
);
create index if not exists idx_text_messages_owner on public.text_messages (owner_id, created_at desc);
create index if not exists idx_text_messages_sending on public.text_messages (created_at) where status = 'sending';
alter table public.text_messages enable row level security;
-- no policies on purpose: only through the functions below
grant select, insert, update, delete on public.text_messages to authenticated;
grant select, insert, update, delete on public.text_messages to service_role;
grant select on public.text_messages to anon;

create table if not exists public.text_optouts (
  phone      text primary key check (phone ~ '^[0-9]{7,15}$'),   -- full international number, digits only
  created_at timestamptz not null default now()
);
alter table public.text_optouts enable row level security;
-- no policies on purpose: the server only
grant select, insert, update, delete on public.text_optouts to authenticated;
grant select, insert, update, delete on public.text_optouts to service_role;
grant select on public.text_optouts to anon;

-- ─── When to text ───────────────────────────────────────────────────────────
-- The salon's reminder time, but only between 8:00 and 21:00 there: otherwise 8:00 the next morning
-- if that still leaves two hours, or else 20:00 the evening before.
create or replace function public.text_send_at(p_start timestamptz, p_hours integer, p_tz text)
returns timestamptz language plpgsql stable set search_path = public as $$
declare t timestamptz := p_start - make_interval(hours => p_hours); l timestamp; h int; m timestamptz;
begin
  l := t at time zone p_tz; h := extract(hour from l);
  if h >= 8 and h < 21 then return t; end if;
  m := ((l::date + (case when h >= 21 then 1 else 0 end)) + time '08:00') at time zone p_tz;
  if m <= p_start - interval '2 hours' then return m; end if;
  return ((l::date - (case when h < 8 then 1 else 0 end)) + time '20:00') at time zone p_tz;
end $$;

-- Texts used this calendar month. The ones that never left us don't count.
create or replace function public.texts_used(p_owner uuid)
returns integer language sql stable security definer set search_path = public as $$
  select count(*)::int from text_messages where owner_id = p_owner and status not in ('failed', 'skipped') and created_at >= date_trunc('month', now())
$$;

-- ─── The job (service role only) ────────────────────────────────────────────
create or replace function public.claim_due_texts(p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  -- two overlapping runs take turns, so the allowance can't be overshot
  perform pg_advisory_xact_lock(hashtextextended('claim_due_texts', 0));
  -- interrupted before we heard back: it may have been sent, so never send it again
  update text_messages set status = 'failed', error = 'Interrupted', updated_at = now() where status = 'sending' and created_at < now() - interval '15 minutes';

  with s as materialized (
    select t.owner_id, t.channel, t.audience, t.monthly_limit - public.texts_used(t.owner_id) as room
      from text_settings t where t.channel <> 'off' and t.monthly_limit > 0 and public.account_is_active(t.owner_id)),
  due as (
    select a.id, a.user_id, a.client_name, a.client_phone, s.channel, s.room, x.start_at,
           'reminder:' || a.id || ':' || a.appointment_date || ':' || to_char(a.appointment_time, 'HH24:MI') as dedupe
      from s
      join profiles p on p.id = s.owner_id
      join appointments a on a.user_id = s.owner_id
      cross join lateral (select (a.appointment_date + a.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC') as start_at) x
      cross join lateral (select public.text_send_at(x.start_at, p.reminder_hours_before, coalesce(p.salon_timezone, 'UTC')) as send_at) w
     where s.room > 0
       and a.appointment_date between (now() at time zone 'UTC')::date - 1 and (now() at time zone 'UTC')::date + 4
       and coalesce(a.status, 'pending') in ('pending', 'confirmed')
       and length(coalesce(public.phone_key(a.client_phone), '')) between 6 and 14
       and w.send_at <= now() and x.start_at > now() + interval '30 minutes'
       and extract(hour from now() at time zone coalesce(p.salon_timezone, 'UTC')) between 8 and 20
       -- booked after the reminder was due: they've only just booked
       and a.created_at < w.send_at
       -- a booking in several parts: only the first one
       and not exists (select 1 from appointments e where a.group_id is not null and e.group_id = a.group_id and e.id <> a.id
                          and coalesce(e.status, 'pending') in ('pending', 'confirmed') and (e.appointment_date, e.appointment_time, e.id) < (a.appointment_date, a.appointment_time, a.id))
       and (s.audience = 'all' or not (public.valid_email(a.client_email)
             or exists (select 1 from clients c where c.user_id = a.user_id and public.phone_key(c.phone) = public.phone_key(a.client_phone) and public.valid_email(c.email))))),
  fresh as (
    select d.*, row_number() over (partition by d.user_id order by d.start_at, d.id) as n
      from due d where not exists (select 1 from text_messages m where m.owner_id = d.user_id and m.dedupe_key = d.dedupe)),
  ins as (
    insert into text_messages (owner_id, appointment_id, client_name, phone, channel, dedupe_key)
    select user_id, id, client_name, client_phone, channel, dedupe from fresh where n <= room order by start_at limit greatest(0, least(p_limit, 500))
    on conflict (owner_id, dedupe_key) do nothing
    returning *)
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'phone', i.phone, 'channel', i.channel, 'client_name', i.client_name,
           'date', a.appointment_date, 'time', to_char(a.appointment_time, 'HH24:MI'), 'token', a.manage_token,
           'salon', p.salon_name, 'country', p.country, 'locale', p.locale, 'time_format', p.time_format)), '[]'::jsonb)
    into v from ins i join appointments a on a.id = i.appointment_id join profiles p on p.id = i.owner_id;
  return v;
end $$;

-- What happened to a text. Reports can arrive late, twice or in the wrong order, so a text only moves forward.
create or replace function public.text_result(p_id uuid, p_status text, p_provider_id text default null, p_error text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  update text_messages set status = p_status, provider_id = coalesce(provider_id, p_provider_id), error = left(p_error, 200), updated_at = now()
   where id = p_id
     and (case status when 'sending' then 0 when 'sent' then 1 when 'failed' then 2 when 'skipped' then 9 when 'undelivered' then 3 when 'delivered' then 3 else 4 end)
       < (case p_status when 'sending' then 0 when 'sent' then 1 when 'failed' then 2 when 'skipped' then 9 when 'undelivered' then 3 when 'delivered' then 3 else 4 end);
  update text_messages set provider_id = p_provider_id where id = p_id and provider_id is null and p_provider_id is not null;
end $$;

-- ─── The owner's settings ───────────────────────────────────────────────────
create or replace function public.text_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null or v_owner <> auth.uid() then raise exception 'OWNER_ONLY'; end if;
  return (select jsonb_build_object('channel', coalesce(t.channel, 'off'), 'audience', coalesce(t.audience, 'all'), 'limit', coalesce(t.monthly_limit, 0),
            'used', public.texts_used(v_owner),
            'recent', (select coalesce(jsonb_agg(r order by r.created_at desc), '[]'::jsonb) from (
               select id, client_name, channel, status, error, created_at from text_messages where owner_id = v_owner order by created_at desc limit 10) r))
     from (select 1) one left join text_settings t on t.owner_id = v_owner);
end $$;

create or replace function public.text_settings_save(p_channel text, p_audience text)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null or v_owner <> auth.uid() then raise exception 'OWNER_ONLY'; end if;
  insert into text_settings (owner_id, channel, audience) values (v_owner, p_channel, p_audience)
  on conflict (owner_id) do update set channel = excluded.channel, audience = excluded.audience, updated_at = now();
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'update_settings', 'settings', 'text_reminders', jsonb_build_object('text_reminders', p_channel, 'sent_to', p_audience));
end $$;

-- The booking page says so when the number will be used for a text.
create or replace function public.booking_texts_on(p_slug text)
returns text language sql stable security definer set search_path = public as $$
  select t.channel from text_settings t where t.owner_id = public.booking_owner(p_slug) and t.channel <> 'off' and t.monthly_limit > 0
$$;

revoke all on function public.texts_used(uuid), public.claim_due_texts(integer), public.text_result(uuid, text, text, text), public.text_send_at(timestamptz, integer, text) from public, anon, authenticated;
grant execute on function public.texts_used(uuid), public.claim_due_texts(integer), public.text_result(uuid, text, text, text), public.text_send_at(timestamptz, integer, text) to service_role;
revoke all on function public.text_overview(), public.text_settings_save(text, text) from public, anon;
grant execute on function public.text_overview(), public.text_settings_save(text, text) to authenticated, service_role;
revoke all on function public.booking_texts_on(text) from public;
grant execute on function public.booking_texts_on(text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
