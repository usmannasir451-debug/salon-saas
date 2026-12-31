-- ═════════════════════════════════════════════════════════════════════════════
-- Email campaigns (31 Dec 2026). Run after 20261231g. Safe to run twice.
--
-- * campaigns: one-off emails to a group of clients, plus two automatic ones per salon: birthday and win-back.
-- * campaign_sends: one row per client and email. It has its own queue, separate from booking emails and alerts,
--   so a large campaign never delays them. The same client never gets the same campaign twice.
-- * Consent: clients.marketing_consent is 'yes', 'no' or empty (never asked). By default only clients who said yes
--   are emailed; the owner can choose to include those who were never asked, where the law allows it.
--   Every email has an unsubscribe link. An address that unsubscribed goes on marketing_optouts and stays out,
--   even if the client is deleted, imported again or merged.
-- * Needs the "campaigns" permission and access to every location. Nobody gets it automatically.
-- ═════════════════════════════════════════════════════════════════════════════

-- ─── 1. Consent ─────────────────────────────────────────────────────────────
alter table public.clients add column if not exists marketing_consent text;
alter table public.clients add column if not exists marketing_consent_at timestamptz;
alter table public.clients add column if not exists marketing_consent_source text;
alter table public.clients drop constraint if exists clients_marketing_consent_check;
alter table public.clients add constraint clients_marketing_consent_check check (marketing_consent in ('yes', 'no'));

-- Consent is only recorded by the functions below (with when and how), never by editing the client directly.
create or replace function public.client_consent_guard()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.marketing_consent := null; new.marketing_consent_at := null; new.marketing_consent_source := null;
  else
    new.marketing_consent := old.marketing_consent; new.marketing_consent_at := old.marketing_consent_at; new.marketing_consent_source := old.marketing_consent_source;
  end if;
  return new;
end $$;
drop trigger if exists trg_client_consent_guard on public.clients;
create trigger trg_client_consent_guard before insert or update of marketing_consent, marketing_consent_at, marketing_consent_source
  on public.clients for each row execute function public.client_consent_guard();

create table if not exists public.marketing_optouts (
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  email      text not null check (email = lower(btrim(email))),
  source     text not null default 'client',
  created_at timestamptz not null default now(),
  primary key (owner_id, email)
);
alter table public.marketing_optouts enable row level security;
-- no policies on purpose: only through the functions below
grant select, insert, update, delete on public.marketing_optouts to authenticated;
grant select, insert, update, delete on public.marketing_optouts to service_role;
grant select on public.marketing_optouts to anon;

create table if not exists public.campaign_settings (
  owner_id       uuid primary key references public.profiles(id) on delete cascade,
  audience_rule  text not null default 'opted_in' check (audience_rule in ('opted_in', 'not_opted_out')),
  ask_on_booking boolean not null default true,
  updated_at     timestamptz not null default now()
);
alter table public.campaign_settings enable row level security;
drop policy if exists "Team reads campaign settings" on public.campaign_settings;
create policy "Team reads campaign settings" on public.campaign_settings for select
  using (owner_id = (select public.get_effective_owner_id()) and public.has_perm(owner_id, 'campaigns'));
grant select, insert, update, delete on public.campaign_settings to authenticated;
grant select, insert, update, delete on public.campaign_settings to service_role;
grant select on public.campaign_settings to anon;

-- ─── 2. Campaigns and their queue ───────────────────────────────────────────
create table if not exists public.campaigns (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null references public.profiles(id) on delete cascade,
  kind          text not null check (kind in ('broadcast', 'birthday', 'win_back')),
  name          text not null check (length(name) between 1 and 120),
  subject       text not null check (length(subject) between 1 and 150),
  body          text not null check (length(body) between 1 and 5000),
  book_button   boolean not null default true,
  audience      jsonb not null default '{}'::jsonb,
  days_before   integer not null default 0 check (days_before between 0 and 21),
  inactive_days integer not null default 60 check (inactive_days between 14 and 730),
  -- one-off: draft → scheduled → sending → sent (or cancelled); automatic: paused / active
  status        text not null default 'draft' check (status in ('draft', 'scheduled', 'sending', 'sent', 'cancelled', 'paused', 'active')),
  scheduled_at  timestamptz,
  claimed_at    timestamptz,
  queued_at     timestamptz,
  finished_at   timestamptz,
  last_run_on   date,
  left_out      integer not null default 0,   -- not sent because the monthly limit was reached
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check ((kind = 'broadcast') = (status not in ('paused', 'active')))
);
create unique index if not exists campaigns_one_of_each_auto on public.campaigns (owner_id, kind) where kind <> 'broadcast';
create index if not exists idx_campaigns_owner on public.campaigns (owner_id, created_at desc);
create index if not exists idx_campaigns_due on public.campaigns (status) where status in ('scheduled', 'sending', 'active');
alter table public.campaigns enable row level security;
drop policy if exists "Team reads campaigns" on public.campaigns;
create policy "Team reads campaigns" on public.campaigns for select
  using (owner_id = (select public.get_effective_owner_id()) and public.has_perm(owner_id, 'campaigns'));
grant select, insert, update, delete on public.campaigns to authenticated;
grant select, insert, update, delete on public.campaigns to service_role;
grant select on public.campaigns to anon;

create table if not exists public.campaign_sends (
  id              uuid primary key default gen_random_uuid(),
  campaign_id     uuid not null references public.campaigns(id) on delete cascade,
  owner_id        uuid not null references public.profiles(id) on delete cascade,
  client_key      text,
  client_name     text,
  email           text not null,
  dedupe_key      text not null,
  token           uuid not null default gen_random_uuid() unique,
  status          text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed', 'skipped', 'cancelled')),
  attempts        smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  provider_id     text,
  error           text,
  sent_at         timestamptz,
  unsubscribed_at timestamptz,
  created_at      timestamptz not null default now(),
  unique (owner_id, dedupe_key)
);
create index if not exists idx_campaign_sends_queue on public.campaign_sends (next_attempt_at) where status in ('queued', 'sending');
create index if not exists idx_campaign_sends_campaign on public.campaign_sends (campaign_id, status);
create index if not exists idx_campaign_sends_owner on public.campaign_sends (owner_id, created_at);
create index if not exists idx_campaign_sends_sent on public.campaign_sends (sent_at) where sent_at is not null;
alter table public.campaign_sends enable row level security;
-- no policies on purpose: only through the functions below
grant select, insert, update, delete on public.campaign_sends to authenticated;
grant select, insert, update, delete on public.campaign_sends to service_role;
grant select on public.campaign_sends to anon;

-- ─── 3. Helpers ─────────────────────────────────────────────────────────────
create or replace function public.valid_email(p text)
returns boolean language sql immutable as $$ select coalesce(length(btrim(p)) <= 254 and btrim(p) ~ '^[^\s@<>"'',;]+@[^\s@<>"'',;]+\.[^\s@<>"'',;]{2,}$', false) $$;

-- Emails a salon may send in any 30 days, so one account can't harm delivery for everyone.
create or replace function public.campaign_limit() returns integer language sql immutable as $$ select 5000 $$;

create or replace function public.campaign_owner()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v uuid := public.get_effective_owner_id();
begin
  -- campaigns go to clients of every location, so people limited to some locations can't send them
  if v is null or not public.has_perm(v, 'campaigns') or public.my_branch_ids() is not null or not public.salon_feature(v, 'campaigns') then raise exception 'NOT_ALLOWED'; end if;
  return v;
end $$;

-- Internal: the salon's clients with what groups and automatic emails need. Runs as whoever get_effective_owner_id() says.
create or replace function public.campaign_people_build(p_owner uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  with c as (
    select distinct on (public.phone_key(x.phone)) public.phone_key(x.phone) as k, x.marketing_consent
      from clients x where x.user_id = p_owner and public.phone_key(x.phone) is not null order by public.phone_key(x.phone), x.created_at desc),
  last as (select s.email, max(s.created_at) as at from campaign_sends s where s.owner_id = p_owner and s.status in ('queued', 'sending', 'sent') and s.created_at > now() - interval '60 days' group by s.email)
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', d.key, 'name', d.name, 'phone', d.phone, 'email', d.email, 'birthday', d.birthday, 'first_visit', d.first_visit, 'last_visit', d.last_visit,
    'visits', d.visits, 'spend', d.spend, 'avg_ticket', d.avg_ticket, 'avg_gap_days', d.avg_gap_days, 'no_shows', d.no_shows, 'upcoming', d.upcoming,
    'service_ids', d.service_ids, 'membership', d.membership, 'package', d.package,
    'consent', case when o.email is not null then 'no' else c.marketing_consent end,
    'emailable', public.valid_email(d.email), 'last_campaign', last.at)), '[]'::jsonb)
    from public.client_directory() d
    left join c on c.k = d.key
    left join marketing_optouts o on o.owner_id = p_owner and o.email = lower(btrim(d.email))
    left join last on last.email = lower(btrim(d.email))
$$;

-- For the Campaigns page.
create or replace function public.campaign_people()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin return public.campaign_people_build(public.campaign_owner()); end $$;

-- For the sending job.
create or replace function public.campaign_people_for(p_owner uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  -- act as the owner for client_directory() (this transaction only)
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', p_owner)::text, true);
  perform set_config('request.jwt.claim.sub', p_owner::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  return public.campaign_people_build(p_owner);
end $$;

-- ─── 4. The page ────────────────────────────────────────────────────────────
create or replace function public.campaigns_overview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.campaign_owner(); p profiles%rowtype;
begin
  select * into p from profiles where id = v_owner;
  return jsonb_build_object(
    'salon', jsonb_build_object('name', p.salon_name, 'has_address', nullif(btrim(coalesce(p.salon_address, '')), '') is not null, 'booking', p.booking_enabled and p.booking_slug is not null,
                                'timezone', coalesce(p.salon_timezone, 'UTC'), 'locale', coalesce(p.locale, 'en-US'), 'today', (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date),
    'settings', (select jsonb_build_object('audience_rule', coalesce(s.audience_rule, 'opted_in'), 'ask_on_booking', coalesce(s.ask_on_booking, true), 'saved', s.owner_id is not null)
                   from (select 1) x left join campaign_settings s on s.owner_id = v_owner),
    'can_set_rule', auth.uid() = v_owner,
    'limit', public.campaign_limit(),
    'used', (select count(*) from campaign_sends where owner_id = v_owner and created_at > now() - interval '30 days' and status in ('queued', 'sending', 'sent')),
    'campaigns', coalesce((select jsonb_agg(to_jsonb(c) - 'owner_id' - 'claimed_at' - 'created_by' || jsonb_build_object('results', (
        select jsonb_build_object('sent', count(*) filter (where s.status = 'sent'), 'waiting', count(*) filter (where s.status in ('queued', 'sending')),
                                  'failed', count(*) filter (where s.status = 'failed'), 'unsubscribed', count(*) filter (where s.unsubscribed_at is not null),
                                  -- booked or came in within 30 days of the email: not proof the email caused it
                                  'returned', count(distinct s.client_key) filter (where s.status = 'sent' and (
                                     exists (select 1 from appointments a where a.user_id = v_owner and public.phone_key(a.client_phone) = s.client_key and a.created_at between s.sent_at and s.sent_at + interval '30 days' and coalesce(a.status, '') <> 'cancelled')
                                  or exists (select 1 from walk_ins w where w.user_id = v_owner and public.phone_key(w.client_phone) = s.client_key and w.created_at between s.sent_at and s.sent_at + interval '30 days' and coalesce(w.payment_status, '') <> 'refunded'))))
          from campaign_sends s where s.campaign_id = c.id)) order by c.created_at desc)
      from (select * from campaigns x where x.owner_id = v_owner order by x.kind = 'broadcast', x.created_at desc limit 60) c), '[]'::jsonb));
end $$;

create or replace function public.campaign_settings_save(p_rule text, p_ask boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.campaign_owner(); v_old text;
begin
  if p_rule not in ('opted_in', 'not_opted_out') then raise exception 'INVALID_CAMPAIGN'; end if;
  select audience_rule into v_old from campaign_settings where owner_id = v_owner;
  -- who may be emailed is a legal choice: the owner's
  if p_rule is distinct from coalesce(v_old, 'opted_in') and auth.uid() is distinct from v_owner then raise exception 'OWNER_ONLY'; end if;
  insert into campaign_settings (owner_id, audience_rule, ask_on_booking) values (v_owner, p_rule, coalesce(p_ask, true))
  on conflict (owner_id) do update set audience_rule = excluded.audience_rule, ask_on_booking = excluded.ask_on_booking, updated_at = now();
  if p_rule is distinct from coalesce(v_old, 'opted_in') then
    insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
    values (v_owner, auth.uid(), 'campaign_audience_rule', 'campaign_settings', v_owner::text, jsonb_build_object('from', coalesce(v_old, 'opted_in'), 'to', p_rule));
  end if;
end $$;

create or replace function public.campaign_save(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.campaign_owner(); v_id uuid := nullif(p ->> 'id', '')::uuid; v_kind text := coalesce(p ->> 'kind', 'broadcast'); c campaigns%rowtype;
  v_name text := btrim(coalesce(p ->> 'name', '')); v_subject text := btrim(regexp_replace(coalesce(p ->> 'subject', ''), '\s+', ' ', 'g')); v_body text := btrim(coalesce(p ->> 'body', ''));
  v_aud jsonb := case when jsonb_typeof(p -> 'audience') = 'object' then p -> 'audience' else '{}'::jsonb end;
begin
  if v_kind not in ('broadcast', 'birthday', 'win_back') or v_subject = '' or length(v_subject) > 150 or v_body = '' or length(v_body) > 5000 or length(v_aud::text) > 2000 then raise exception 'INVALID_CAMPAIGN'; end if;
  if v_name = '' then v_name := left(v_subject, 120); end if;
  insert into campaign_settings (owner_id) values (v_owner) on conflict do nothing;
  if v_id is null and v_kind <> 'broadcast' then select id into v_id from campaigns where owner_id = v_owner and kind = v_kind; end if;
  if v_id is null then
    insert into campaigns (owner_id, kind, name, subject, body, book_button, audience, days_before, inactive_days, status, created_by)
    values (v_owner, v_kind, left(v_name, 120), v_subject, v_body, coalesce((p ->> 'book_button')::boolean, true), v_aud,
            coalesce((p ->> 'days_before')::int, 0), coalesce((p ->> 'inactive_days')::int, 60), case when v_kind = 'broadcast' then 'draft' else 'paused' end, auth.uid())
    returning id into v_id;
  else
    select * into c from campaigns where id = v_id and owner_id = v_owner for update;
    if not found or c.kind <> v_kind then raise exception 'NOT_FOUND'; end if;
    if c.kind = 'broadcast' and c.status <> 'draft' then raise exception 'ALREADY_SENT'; end if;
    update campaigns set name = left(v_name, 120), subject = v_subject, body = v_body, book_button = coalesce((p ->> 'book_button')::boolean, c.book_button), audience = v_aud,
           days_before = coalesce((p ->> 'days_before')::int, c.days_before), inactive_days = coalesce((p ->> 'inactive_days')::int, c.inactive_days), updated_at = now()
     where id = v_id;
  end if;
  return v_id;
end $$;

create or replace function public.campaign_need_address(p_owner uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  -- marketing emails must carry the sender's postal address in many countries
  if not exists (select 1 from profiles where id = p_owner and nullif(btrim(coalesce(salon_address, '')), '') is not null) then raise exception 'ADDRESS_REQUIRED'; end if;
end $$;

create or replace function public.campaign_schedule(p_id uuid, p_at timestamptz default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.campaign_owner(); c campaigns%rowtype;
begin
  select * into c from campaigns where id = p_id and owner_id = v_owner and kind = 'broadcast' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if c.status <> 'draft' then raise exception 'ALREADY_SENT'; end if;
  if p_at is not null and (p_at < now() - interval '5 minutes' or p_at > now() + interval '1 year') then raise exception 'INVALID_TIME'; end if;
  perform public.campaign_need_address(v_owner);
  update campaigns set status = 'scheduled', scheduled_at = coalesce(p_at, now()), updated_at = now() where id = p_id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'campaign_scheduled', 'campaign', p_id::text, jsonb_build_object('name', c.name, 'at', coalesce(p_at, now())));
end $$;

-- Automatic emails: on or off.
create or replace function public.campaign_set_active(p_id uuid, p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.campaign_owner();
begin
  if p_on then perform public.campaign_need_address(v_owner); end if;
  update campaigns set status = case when p_on then 'active' else 'paused' end, updated_at = now() where id = p_id and owner_id = v_owner and kind <> 'broadcast';
  if not found then raise exception 'NOT_FOUND'; end if;
  if not p_on then update campaign_sends set status = 'cancelled' where campaign_id = p_id and status = 'queued'; end if;
end $$;

-- Not sent yet → back to a draft. Being sent → what's still waiting is stopped.
create or replace function public.campaign_cancel(p_id uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.campaign_owner(); c campaigns%rowtype;
begin
  select * into c from campaigns where id = p_id and owner_id = v_owner and kind = 'broadcast' for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if c.status = 'scheduled' then
    update campaigns set status = 'draft', scheduled_at = null, updated_at = now() where id = p_id; return 'draft';
  elsif c.status = 'sending' then
    update campaign_sends set status = 'cancelled' where campaign_id = p_id and status = 'queued';
    update campaigns set status = 'cancelled', finished_at = now(), updated_at = now() where id = p_id; return 'cancelled';
  end if;
  raise exception 'ALREADY_SENT';
end $$;

create or replace function public.campaign_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.campaign_owner();
begin
  delete from campaigns where id = p_id and owner_id = v_owner and kind = 'broadcast' and status = 'draft';
  if not found then raise exception 'ALREADY_SENT'; end if;
end $$;

-- ─── 5. A client's choice ───────────────────────────────────────────────────
create or replace function public.client_marketing(p_key text)
returns jsonb language sql stable security definer set search_path = public as $$
  with o as (select public.get_effective_owner_id() as id)
  select jsonb_build_object('consent', case when x.email is not null then 'no' else c.marketing_consent end, 'at', coalesce(x.created_at, c.marketing_consent_at),
                            'source', case when x.email is not null then x.source else c.marketing_consent_source end, 'has_email', public.valid_email(c.email))
    from clients c left join marketing_optouts x on x.owner_id = c.user_id and x.email = lower(btrim(c.email))
   where c.user_id = (select id from o) and public.phone_key(c.phone) = public.phone_key(p_key) and public.has_any_perm((select id from o), array['clients', 'clients_edit', 'campaigns'])
     and (public.my_branch_ids() is null or c.branch_ids && public.my_branch_ids())
   order by c.created_at desc limit 1
$$;

create or replace function public.client_marketing_set(p_key text, p_consent text)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); c clients%rowtype;
begin
  if v_owner is null or not public.has_any_perm(v_owner, array['clients_edit', 'campaigns']) then raise exception 'NOT_ALLOWED'; end if;
  if p_consent is not null and p_consent not in ('yes', 'no') then raise exception 'INVALID_CONSENT'; end if;
  select * into c from clients where user_id = v_owner and public.phone_key(phone) = public.phone_key(p_key)
     and (public.my_branch_ids() is null or branch_ids && public.my_branch_ids()) order by created_at desc limit 1;
  if not found then raise exception 'CLIENT_NOT_FOUND'; end if;
  -- a client who unsubscribed can agree again, but can't be put back to "not asked"
  if p_consent is null and ((c.marketing_consent = 'no' and c.marketing_consent_source = 'client')
     or exists (select 1 from marketing_optouts where owner_id = v_owner and email = lower(btrim(c.email)) and source = 'client')) then raise exception 'CLIENT_UNSUBSCRIBED'; end if;
  update clients set marketing_consent = p_consent, marketing_consent_at = now(), marketing_consent_source = 'team' where id = c.id;
  if public.valid_email(c.email) then
    if p_consent = 'no' then insert into marketing_optouts (owner_id, email, source) values (v_owner, lower(btrim(c.email)), 'team') on conflict do nothing;
    else delete from marketing_optouts where owner_id = v_owner and email = lower(btrim(c.email)); end if;
  end if;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'marketing_consent', 'client', c.id::text, jsonb_build_object('client', c.name, 'consent', coalesce(p_consent, 'not asked')));
end $$;

-- The unticked box on the booking page: shown only once the salon uses campaigns.
create or replace function public.booking_marketing_ask(p_slug text)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select s.ask_on_booking and public.salon_feature(s.owner_id, 'campaigns') from campaign_settings s where s.owner_id = public.booking_owner(p_slug)), false)
$$;

-- The client ticked it. Only right after booking, and only for the client whose email it is.
create or replace function public.booking_marketing_yes(p_token uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare a appointments%rowtype; v_n int;
begin
  select * into a from appointments where manage_token = p_token and source = 'online' and created_at > now() - interval '1 hour';
  if not found or not public.valid_email(a.client_email) then return false; end if;
  update clients set marketing_consent = 'yes', marketing_consent_at = now(), marketing_consent_source = 'booking'
   where user_id = a.user_id and public.phone_key(phone) = public.phone_key(a.client_phone) and lower(btrim(email)) = lower(btrim(a.client_email));
  get diagnostics v_n = row_count;
  if v_n > 0 then delete from marketing_optouts where owner_id = a.user_id and email = lower(btrim(a.client_email)); end if;
  return v_n > 0;
end $$;

-- ─── 6. Sending (the server job only) ───────────────────────────────────────
-- What's due: scheduled one-off emails, and each automatic email once a day between 9:00 and 20:00 salon time.
create or replace function public.campaign_claim_due(p_campaign uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  with ok as (
    select c.id, c.kind, (now() at time zone coalesce(p.salon_timezone, 'UTC')) as local_now
      from campaigns c join profiles p on p.id = c.owner_id
     where c.status in ('scheduled', 'sending', 'active') and (p_campaign is null or c.id = p_campaign)
       and public.account_is_active(c.owner_id) and public.salon_feature(c.owner_id, 'campaigns')
       and case c.status
             when 'scheduled' then c.scheduled_at <= now()
             -- the job stopped before the list was made: take it up again (nobody is listed twice)
             when 'sending' then c.queued_at is null and c.claimed_at < now() - interval '10 minutes'
             else extract(hour from now() at time zone coalesce(p.salon_timezone, 'UTC')) between 9 and 19
                  and c.last_run_on is distinct from (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date end
     limit 50 for update of c skip locked),
  up as (
    update campaigns c set status = case when c.kind = 'broadcast' then 'sending' else c.status end, claimed_at = now(),
           last_run_on = case when c.kind <> 'broadcast' then ok.local_now::date else c.last_run_on end
      from ok where c.id = ok.id returning c.*, ok.local_now::date as today)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'owner_id', u.owner_id, 'kind', u.kind, 'audience', u.audience, 'days_before', u.days_before, 'inactive_days', u.inactive_days,
           'today', u.today, 'rule', coalesce((select s.audience_rule from campaign_settings s where s.owner_id = u.owner_id), 'opted_in'))), '[]'::jsonb) into v from up u;
  return v;
end $$;

-- Something went wrong while making the list: try again on the next run.
create or replace function public.campaign_release(p_campaign uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  update campaigns set claimed_at = now() - interval '11 minutes', last_run_on = case when kind <> 'broadcast' then null else last_run_on end where id = p_campaign and queued_at is null;
end $$;

-- Lists the chosen clients for a campaign, checking each one's consent again.
create or replace function public.campaign_enqueue(p_campaign uuid, p_people jsonb)
returns integer language plpgsql security definer set search_path = public as $$
declare c campaigns%rowtype; v_rule text; v_room int; v_n int; v_want int;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  select * into c from campaigns where id = p_campaign for update;
  if not found or c.status not in ('sending', 'active') then return 0; end if;
  perform pg_advisory_xact_lock(hashtextextended('campaign' || c.owner_id::text, 0));
  v_rule := coalesce((select audience_rule from campaign_settings where owner_id = c.owner_id), 'opted_in');
  v_room := greatest(public.campaign_limit() - (select count(*) from campaign_sends where owner_id = c.owner_id and created_at > now() - interval '30 days' and status in ('queued', 'sending', 'sent'))::int, 0);
  create temp table if not exists pg_temp.campaign_new (email text, name text, key text, dedupe text) on commit drop;
  truncate pg_temp.campaign_new;
  insert into pg_temp.campaign_new
  select distinct on (lower(btrim(x ->> 'email'))) lower(btrim(x ->> 'email')), left(x ->> 'name', 200), x ->> 'key', x ->> 'dedupe'
    from jsonb_array_elements(p_people) x
   where public.valid_email(x ->> 'email') and coalesce(x ->> 'dedupe', '') <> ''
     and not exists (select 1 from marketing_optouts o where o.owner_id = c.owner_id and o.email = lower(btrim(x ->> 'email')))
     and not exists (select 1 from campaign_sends s where s.owner_id = c.owner_id and s.dedupe_key = x ->> 'dedupe')
     and case v_rule when 'opted_in' then coalesce((select k.marketing_consent from clients k where k.user_id = c.owner_id and public.phone_key(k.phone) = x ->> 'key' order by k.created_at desc limit 1), '') = 'yes'
                     else coalesce((select k.marketing_consent from clients k where k.user_id = c.owner_id and public.phone_key(k.phone) = x ->> 'key' order by k.created_at desc limit 1), '') <> 'no' end
   order by lower(btrim(x ->> 'email'));
  select count(*) into v_want from pg_temp.campaign_new;
  insert into campaign_sends (campaign_id, owner_id, client_key, client_name, email, dedupe_key)
  select c.id, c.owner_id, n.key, n.name, n.email, n.dedupe from pg_temp.campaign_new n limit v_room
  on conflict (owner_id, dedupe_key) do nothing;
  get diagnostics v_n = row_count;
  update campaigns set queued_at = now(), left_out = left_out + greatest(v_want - v_room, 0),
         status = case when kind = 'broadcast' and not exists (select 1 from campaign_sends s where s.campaign_id = c.id and s.status in ('queued', 'sending')) then 'sent' else status end,
         finished_at = case when kind = 'broadcast' and not exists (select 1 from campaign_sends s where s.campaign_id = c.id and s.status in ('queued', 'sending')) then now() else finished_at end
   where id = c.id;
  return v_n;
end $$;

-- The next emails to send, with all that's needed to write them. Anyone who has said no meanwhile is dropped.
create or replace function public.campaign_claim_sends(p_limit integer default 100, p_campaign uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  -- interrupted while sending: we can't know if it went out, and sending twice is worse than not at all
  update campaign_sends set status = 'failed', error = 'Interrupted' where status = 'sending' and next_attempt_at < now();
  update campaign_sends s set status = 'skipped', error = 'Unsubscribed' where s.status = 'queued' and (p_campaign is null or s.campaign_id = p_campaign)
     and exists (select 1 from marketing_optouts o where o.owner_id = s.owner_id and o.email = s.email);
  with pick as (
    select s.id from campaign_sends s where s.status = 'queued' and s.next_attempt_at <= now() and (p_campaign is null or s.campaign_id = p_campaign)
       and public.account_is_active(s.owner_id) order by s.next_attempt_at, s.id limit greatest(p_limit, 0) for update skip locked),
  up as (update campaign_sends s set status = 'sending', attempts = s.attempts + 1, next_attempt_at = now() + interval '30 minutes' from pick where s.id = pick.id returning s.*)
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'campaign_id', u.campaign_id, 'email', u.email, 'name', u.client_name, 'token', u.token, 'attempts', u.attempts,
      'subject', c.subject, 'body', c.body, 'book_button', c.book_button, 'salon_name', coalesce(p.salon_name, 'Your salon'), 'salon_logo', p.salon_logo_url, 'salon_email', p.email,
      'salon_address', p.salon_address, 'salon_phone', p.salon_phone, 'booking_slug', case when p.booking_enabled then p.booking_slug end)), '[]'::jsonb) into v
    from up u join campaigns c on c.id = u.campaign_id join profiles p on p.id = u.owner_id;
  return v;
end $$;

-- p: [{id, ok, provider_id, error, retry}]
create or replace function public.campaign_finish_sends(p jsonb)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  update campaign_sends s set
    status = case when (x ->> 'ok')::boolean then 'sent' when coalesce((x ->> 'retry')::boolean, false) and s.attempts < 8 then 'queued' else 'failed' end,
    sent_at = case when (x ->> 'ok')::boolean then now() end, provider_id = x ->> 'provider_id', error = left(x ->> 'error', 300),
    next_attempt_at = case when coalesce((x ->> 'retry')::boolean, false) then now() + interval '1 hour' else s.next_attempt_at end
    from jsonb_array_elements(p) x where s.id = (x ->> 'id')::uuid and s.status = 'sending';
  update campaigns c set status = 'sent', finished_at = now()
   where c.kind = 'broadcast' and c.status = 'sending' and c.queued_at is not null and c.id in (select s.campaign_id from campaign_sends s join jsonb_array_elements(p) x on s.id = (x ->> 'id')::uuid)
     and not exists (select 1 from campaign_sends s where s.campaign_id = c.id and s.status in ('queued', 'sending'));
end $$;

create or replace function public.campaign_sent_today()
returns integer language sql stable security definer set search_path = public as $$
  select count(*)::int from campaign_sends where sent_at >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC'
$$;

-- The link in every campaign email.
create or replace function public.campaign_unsubscribe(p_token uuid, p_do boolean default true)
returns text language plpgsql security definer set search_path = public as $$
declare s campaign_sends%rowtype; v_name text;
begin
  if not public.is_service_role() then raise exception 'NOT_ALLOWED'; end if;
  select * into s from campaign_sends where token = p_token;
  if not found then return null; end if;
  select coalesce(salon_name, 'the salon') into v_name from profiles where id = s.owner_id;
  if p_do then
    insert into marketing_optouts (owner_id, email, source) values (s.owner_id, s.email, 'client') on conflict do nothing;
    update clients set marketing_consent = 'no', marketing_consent_at = now(), marketing_consent_source = 'client'
     where user_id = s.owner_id and lower(btrim(email)) = s.email and marketing_consent is distinct from 'no';
    update campaign_sends set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = s.id;
    update campaign_sends set status = 'skipped', error = 'Unsubscribed' where owner_id = s.owner_id and email = s.email and status = 'queued';
  end if;
  return v_name;
end $$;

-- ─── 7. Who may call what ───────────────────────────────────────────────────
revoke all on function public.client_consent_guard(), public.campaign_owner(), public.campaign_people_build(uuid), public.campaign_need_address(uuid) from public, anon, authenticated;
revoke all on function public.campaign_people(), public.campaigns_overview(), public.campaign_settings_save(text, boolean), public.campaign_save(jsonb), public.campaign_schedule(uuid, timestamptz),
  public.campaign_set_active(uuid, boolean), public.campaign_cancel(uuid), public.campaign_delete(uuid), public.client_marketing(text), public.client_marketing_set(text, text) from public, anon;
grant execute on function public.campaign_people(), public.campaigns_overview(), public.campaign_settings_save(text, boolean), public.campaign_save(jsonb), public.campaign_schedule(uuid, timestamptz),
  public.campaign_set_active(uuid, boolean), public.campaign_cancel(uuid), public.campaign_delete(uuid), public.client_marketing(text), public.client_marketing_set(text, text) to authenticated, service_role;
revoke all on function public.campaign_people_for(uuid), public.campaign_claim_due(uuid), public.campaign_release(uuid), public.campaign_enqueue(uuid, jsonb), public.campaign_claim_sends(integer, uuid),
  public.campaign_finish_sends(jsonb), public.campaign_sent_today(), public.campaign_unsubscribe(uuid, boolean) from public, anon, authenticated;
grant execute on function public.campaign_people_for(uuid), public.campaign_claim_due(uuid), public.campaign_release(uuid), public.campaign_enqueue(uuid, jsonb), public.campaign_claim_sends(integer, uuid),
  public.campaign_finish_sends(jsonb), public.campaign_sent_today(), public.campaign_unsubscribe(uuid, boolean) to service_role;
revoke all on function public.booking_marketing_yes(uuid) from public, anon, authenticated;
grant execute on function public.booking_marketing_yes(uuid) to service_role;
grant execute on function public.booking_marketing_ask(text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
