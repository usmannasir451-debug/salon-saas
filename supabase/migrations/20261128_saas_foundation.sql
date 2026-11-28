-- ============================================================================
-- SnipForce SaaS foundation  (2026-11-28)
--
--   1. Security hardening
--      - protect billing/entitlement columns on profiles from client edits
--      - stop storing plaintext passwords
--      - stop owners from attaching arbitrary auth users to their team
--      - enforce branch / staff limits in the database
--   2. Regional settings (country, locale, date/time format, tax mode)
--   3. Plans & prices (DB-driven, editable from /admin)
--   4. Stripe subscriptions, invoices and webhook idempotency
--   5. Leads (demo requests) extensions
--   6. Support tickets + messages
--   7. Activity tracking for the admin usage view
--
-- Safe to run more than once. Existing accounts are marked billing_mode='manual'
-- so they keep working exactly as today until you move them to Stripe.
-- ============================================================================

-- ─── 0. helper: is the current request made with the service role? ──────────
create or replace function public.is_service_role()
returns boolean
language sql stable
as $$
  -- PostgREST requests carry a JWT role; the service role (server code, Stripe
  -- webhook, admin panel) is privileged. Direct DB sessions with no JWT (SQL
  -- editor, migrations, the auth service's own triggers) are privileged too,
  -- but never a session that came in through the API as anon/authenticated.
  select case
    when coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
                  nullif(current_setting('request.jwt.claim.role', true), '')) is not null
      then coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
                    nullif(current_setting('request.jwt.claim.role', true), '')) = 'service_role'
    else session_user <> 'authenticator'
  end
$$;

-- ─── 1. profiles: new columns ────────────────────────────────────────────────
alter table public.profiles add column if not exists billing_mode text not null default 'stripe';
alter table public.profiles add column if not exists plan_id text;
alter table public.profiles add column if not exists trial_ends_at timestamptz;
alter table public.profiles add column if not exists onboarding_completed_at timestamptz;
alter table public.profiles add column if not exists business_type text;
alter table public.profiles add column if not exists country text;
alter table public.profiles add column if not exists locale text default 'en-US';
alter table public.profiles add column if not exists date_format text default 'dd MMM yyyy';
alter table public.profiles add column if not exists time_format text default '12h';
alter table public.profiles add column if not exists week_starts_on smallint default 1;
alter table public.profiles add column if not exists tax_inclusive boolean default false;
alter table public.profiles add column if not exists tax_label text default 'Tax';
alter table public.profiles add column if not exists last_active_at timestamptz;
alter table public.profiles add column if not exists signup_source text;

-- Everyone who exists before self-serve billing is a manually managed account.
update public.profiles set billing_mode = 'manual'
 where billing_mode = 'stripe' and created_at < '2026-11-28'::timestamptz
   and plan_id is null;

alter table public.profiles drop constraint if exists profiles_billing_mode_check;
alter table public.profiles add constraint profiles_billing_mode_check
  check (billing_mode in ('manual', 'stripe'));

-- widen subscription_status to cover Stripe states
alter table public.profiles drop constraint if exists profiles_subscription_status_check;
alter table public.profiles add constraint profiles_subscription_status_check
  check (subscription_status in ('active', 'trialing', 'past_due', 'canceled', 'incomplete', 'suspended'));

-- Safe defaults for any new profile row: a new account starts on a 14-day
-- trial with Solo limits. The admin panel overrides these for manual accounts.
alter table public.profiles alter column subscription_status set default 'trialing';
alter table public.profiles alter column trial_ends_at set default (now() + interval '14 days');
alter table public.profiles alter column max_branches set default 1;
alter table public.profiles alter column max_staff set default 3;

alter table public.profiles drop constraint if exists profiles_time_format_check;
alter table public.profiles add constraint profiles_time_format_check check (time_format in ('12h', '24h'));

-- ─── 1a. Stop storing plaintext passwords ────────────────────────────────────
update public.profiles set last_set_password = null where last_set_password is not null;
update public.salon_members set last_set_password = null where last_set_password is not null;

-- ─── 1b. Protect billing + entitlement columns ───────────────────────────────
-- A salon owner may still update their own profile (name, logo, currency…),
-- but only the service role (server code / Stripe webhook / admin) may change
-- what they pay for or are allowed to use.
create or replace function public.protect_profile_columns()
returns trigger
language plpgsql
as $$
begin
  if public.is_service_role() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.subscription_status := 'trialing';
    new.billing_mode        := 'stripe';
    new.plan_id             := null;
    new.max_branches        := 1;
    new.max_staff           := 3;
    new.trial_ends_at       := now() + interval '14 days';
    new.last_set_password   := null;
    return new;
  end if;

  new.subscription_status := old.subscription_status;
  new.billing_mode        := old.billing_mode;
  new.plan_id             := old.plan_id;
  new.trial_ends_at       := old.trial_ends_at;
  new.max_branches        := old.max_branches;
  new.max_staff           := old.max_staff;
  new.enabled_modules     := old.enabled_modules;
  new.last_set_password   := null;
  new.email               := old.email;
  return new;
end;
$$;

drop trigger if exists trg_protect_profile_columns on public.profiles;
create trigger trg_protect_profile_columns
  before insert or update on public.profiles
  for each row execute function public.protect_profile_columns();

-- ─── 1c. salon_members: owners may not attach / swap auth users themselves ──
-- Linking a login (member_user_id) is done only by server code, which first
-- checks that the email isn't another salon's owner or member.
create or replace function public.protect_salon_member_columns()
returns trigger
language plpgsql
as $$
begin
  if public.is_service_role() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.member_user_id    := null;
    new.status            := 'pending';
    new.last_set_password := null;
    return new;
  end if;

  new.member_user_id    := old.member_user_id;
  new.owner_id          := old.owner_id;
  new.email             := old.email;
  new.last_set_password := null;
  -- owners can deactivate / reactivate a linked member, but cannot activate
  -- a pending invite that nobody accepted
  if old.member_user_id is null and new.status = 'active' then
    new.status := old.status;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_protect_salon_member_columns on public.salon_members;
create trigger trg_protect_salon_member_columns
  before insert or update on public.salon_members
  for each row execute function public.protect_salon_member_columns();

-- ─── 1d. Enforce branch / staff limits in the database ──────────────────────
create or replace function public.enforce_branch_limit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_limit int;
  v_count int;
begin
  if public.is_service_role() then return new; end if;
  select max_branches into v_limit from public.profiles where id = new.user_id;
  if v_limit is null then return new; end if;
  select count(*) into v_count from public.branches where user_id = new.user_id;
  if v_count >= v_limit then
    raise exception 'Your plan allows % location(s). Upgrade your plan to add more.', v_limit
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_branch_limit on public.branches;
create trigger trg_enforce_branch_limit
  before insert on public.branches
  for each row execute function public.enforce_branch_limit();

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
  if tg_op = 'UPDATE' and (old.is_active or not new.is_active) then return new; end if;
  if tg_op = 'INSERT' and not coalesce(new.is_active, true) then return new; end if;
  select max_staff into v_limit from public.profiles where id = new.user_id;
  if v_limit is null then return new; end if;
  select count(*) into v_count from public.staff where user_id = new.user_id and is_active;
  if v_count >= v_limit then
    raise exception 'Your plan allows % active staff member(s). Upgrade your plan to add more.', v_limit
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_enforce_staff_limit on public.staff;
create trigger trg_enforce_staff_limit
  before insert or update of is_active on public.staff
  for each row execute function public.enforce_staff_limit();

-- ─── 2. Plans & prices ───────────────────────────────────────────────────────
create table if not exists public.plans (
  id              text primary key,                 -- 'solo', 'studio', 'growth'
  name            text not null,
  tagline         text,
  description     text,
  max_branches    int,                              -- null = unlimited
  max_staff       int,                              -- null = unlimited
  extra_branch_allowed boolean not null default false,
  modules         jsonb not null default '[]'::jsonb,
  features        jsonb not null default '[]'::jsonb, -- marketing bullet points
  highlight       boolean not null default false,
  is_public       boolean not null default true,
  is_active       boolean not null default true,
  sort_order      int not null default 0,
  trial_days      int not null default 14,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create table if not exists public.plan_prices (
  id              uuid primary key default gen_random_uuid(),
  plan_id         text not null references public.plans(id) on delete cascade,
  kind            text not null default 'base' check (kind in ('base', 'extra_branch')),
  currency        text not null default 'usd',
  interval_months int  not null check (interval_months in (1, 6, 12)),
  amount_cents    int  not null check (amount_cents >= 0),
  stripe_price_id text unique,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (plan_id, kind, currency, interval_months)
);

alter table public.plans enable row level security;
alter table public.plan_prices enable row level security;

drop policy if exists "Plans are public" on public.plans;
create policy "Plans are public" on public.plans for select using (is_active and is_public);
drop policy if exists "Plan prices are public" on public.plan_prices;
create policy "Plan prices are public" on public.plan_prices for select using (is_active);

grant select, insert, update, delete on public.plans to authenticated;
grant select, insert, update, delete on public.plans to service_role;
grant select on public.plans to anon;
grant select, insert, update, delete on public.plan_prices to authenticated;
grant select, insert, update, delete on public.plan_prices to service_role;
grant select on public.plan_prices to anon;

-- Default catalogue (edit from /admin → Plans; Stripe prices are created on first checkout)
insert into public.plans (id, name, tagline, description, max_branches, max_staff, extra_branch_allowed, modules, features, highlight, sort_order)
values
 ('solo', 'Solo', 'For independent professionals',
  'Everything you need to run a one-chair business.', 1, 3, false,
  '["dashboard","appointments","calendar","walkin","services","staff","clients","reviews","settings","team_members","branches"]',
  '["1 location","Up to 3 staff","Calendar, appointments & walk-ins","Point of sale & receipts","Client profiles & loyalty","Email support"]',
  false, 1),
 ('studio', 'Studio', 'For established salons and spas',
  'The complete toolkit for a busy single location.', 1, 12, true,
  '["dashboard","appointments","calendar","walkin","services","staff","clients","reviews","settings","team_members","branches","memberships","inventory","expenses","payroll","attendance","reports_pnl","performance"]',
  '["1 location (add more for $39/mo)","Up to 12 staff","Everything in Solo","Memberships & packages","Inventory, expenses & payroll","P&L and staff performance reports","Priority support"]',
  true, 2),
 ('growth', 'Growth', 'For multi-location businesses',
  'Central control for groups with several locations.', 3, 40, true,
  '["dashboard","appointments","calendar","walkin","services","staff","clients","reviews","settings","team_members","branches","memberships","inventory","expenses","payroll","attendance","reports_pnl","performance"]',
  '["Up to 3 locations (add more for $39/mo)","Up to 40 staff","Everything in Studio","Location-level permissions & reporting","Regional manager role","Onboarding call with our team"]',
  false, 3)
on conflict (id) do nothing;

insert into public.plan_prices (plan_id, kind, currency, interval_months, amount_cents) values
 ('solo',   'base', 'usd', 1,  2900), ('solo',   'base', 'usd', 6, 15660), ('solo',   'base', 'usd', 12, 27840),
 ('studio', 'base', 'usd', 1,  6900), ('studio', 'base', 'usd', 6, 37260), ('studio', 'base', 'usd', 12, 66240),
 ('growth', 'base', 'usd', 1, 14900), ('growth', 'base', 'usd', 6, 80460), ('growth', 'base', 'usd', 12, 143040),
 ('studio', 'extra_branch', 'usd', 1, 3900), ('studio', 'extra_branch', 'usd', 6, 21060), ('studio', 'extra_branch', 'usd', 12, 37440),
 ('growth', 'extra_branch', 'usd', 1, 3900), ('growth', 'extra_branch', 'usd', 6, 21060), ('growth', 'extra_branch', 'usd', 12, 37440)
on conflict (plan_id, kind, currency, interval_months) do nothing;

-- ─── 3. Subscriptions, invoices, webhook events ─────────────────────────────
create table if not exists public.subscriptions (
  owner_id               uuid primary key references public.profiles(id) on delete cascade,
  stripe_customer_id     text unique,
  stripe_subscription_id text unique,
  plan_id                text references public.plans(id),
  interval_months        int,
  currency               text,
  status                 text not null default 'incomplete',
  extra_branches         int not null default 0,
  mrr_cents              int not null default 0,  -- normalised monthly value
  current_period_end     timestamptz,
  trial_end              timestamptz,
  cancel_at_period_end   boolean not null default false,
  canceled_at            timestamptz,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create table if not exists public.billing_invoices (
  id                 text primary key,            -- Stripe invoice id
  owner_id           uuid references public.profiles(id) on delete set null,
  stripe_customer_id text,
  number             text,
  status             text,
  currency           text,
  amount_due_cents   int,
  amount_paid_cents  int,
  hosted_invoice_url text,
  invoice_pdf        text,
  period_start       timestamptz,
  period_end         timestamptz,
  created_at         timestamptz not null default now()
);

create table if not exists public.billing_events (
  id           text primary key,                  -- Stripe event id (idempotency)
  type         text not null,
  owner_id     uuid,
  payload      jsonb,
  received_at  timestamptz not null default now(),
  processed_at timestamptz,
  error        text
);

alter table public.subscriptions enable row level security;
alter table public.billing_invoices enable row level security;
alter table public.billing_events enable row level security;

drop policy if exists "Owner reads own subscription" on public.subscriptions;
create policy "Owner reads own subscription" on public.subscriptions
  for select using (owner_id = auth.uid());
drop policy if exists "Owner reads own invoices" on public.billing_invoices;
create policy "Owner reads own invoices" on public.billing_invoices
  for select using (owner_id = auth.uid());
-- billing_events: service role only (no policies)

grant select, insert, update, delete on public.subscriptions to authenticated;
grant select, insert, update, delete on public.subscriptions to service_role;
grant select on public.subscriptions to anon;
grant select, insert, update, delete on public.billing_invoices to authenticated;
grant select, insert, update, delete on public.billing_invoices to service_role;
grant select on public.billing_invoices to anon;
grant select, insert, update, delete on public.billing_events to authenticated;
grant select, insert, update, delete on public.billing_events to service_role;
grant select on public.billing_events to anon;

-- ─── 4. Leads ────────────────────────────────────────────────────────────────
alter table public.leads add column if not exists email text;
alter table public.leads add column if not exists business_type text;
alter table public.leads add column if not exists country text;
alter table public.leads add column if not exists staff_count text;
alter table public.leads add column if not exists preferred_time text;
alter table public.leads add column if not exists kind text default 'demo';
alter table public.leads alter column city drop not null;
alter table public.leads alter column source drop not null;
alter table public.leads alter column branches drop not null;
-- leads are written by server code only; remove the open anon insert
drop policy if exists "Anyone can submit a lead" on public.leads;

-- ─── 5. Support tickets ──────────────────────────────────────────────────────
create sequence if not exists public.support_ticket_number_seq start 1001;

create table if not exists public.support_tickets (
  id                uuid primary key default gen_random_uuid(),
  number            bigint not null unique default nextval('public.support_ticket_number_seq'),
  owner_id          uuid references public.profiles(id) on delete set null,
  requester_email   text not null,
  requester_name    text,
  subject           text not null,
  category          text not null default 'general',
  priority          text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  status            text not null default 'open'   check (status in ('open', 'pending', 'resolved', 'closed')),
  channel           text not null default 'email'  check (channel in ('email', 'in_app', 'web', 'admin')),
  assigned_to       text,
  first_response_at timestamptz,
  resolved_at       timestamptz,
  last_message_at   timestamptz not null default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

create table if not exists public.support_messages (
  id               uuid primary key default gen_random_uuid(),
  ticket_id        uuid not null references public.support_tickets(id) on delete cascade,
  kind             text not null check (kind in ('inbound', 'outbound', 'note')),
  author_email     text,
  author_name      text,
  body_text        text,
  body_html        text,
  email_message_id text unique,
  created_at       timestamptz not null default now()
);

create index if not exists idx_support_tickets_owner on public.support_tickets(owner_id);
create index if not exists idx_support_tickets_status on public.support_tickets(status);
create index if not exists idx_support_messages_ticket on public.support_messages(ticket_id);

alter table public.support_tickets enable row level security;
alter table public.support_messages enable row level security;

-- customers can read their own tickets and non-internal messages; all writes go through server code
drop policy if exists "Owner reads own tickets" on public.support_tickets;
create policy "Owner reads own tickets" on public.support_tickets
  for select using (owner_id = get_effective_owner_id());
drop policy if exists "Owner reads own ticket messages" on public.support_messages;
create policy "Owner reads own ticket messages" on public.support_messages
  for select using (
    kind <> 'note' and exists (
      select 1 from public.support_tickets t
       where t.id = ticket_id and t.owner_id = get_effective_owner_id()
    )
  );

grant select, insert, update, delete on public.support_tickets to authenticated;
grant select, insert, update, delete on public.support_tickets to service_role;
grant select on public.support_tickets to anon;
grant select, insert, update, delete on public.support_messages to authenticated;
grant select, insert, update, delete on public.support_messages to service_role;
grant select on public.support_messages to anon;
grant usage, select on sequence public.support_ticket_number_seq to service_role;

-- ─── 6. Activity tracking ───────────────────────────────────────────────────
alter table public.salon_members add column if not exists last_active_at timestamptz;

create or replace function public.touch_last_active()
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  update public.salon_members set last_active_at = now()
   where member_user_id = auth.uid()
     and (last_active_at is null or last_active_at < now() - interval '15 minutes');
  -- last_active_at is not a protected column, so the trigger lets it through
  update public.profiles set last_active_at = now()
   where id = public.get_effective_owner_id()
     and (last_active_at is null or last_active_at < now() - interval '15 minutes');
end;
$$;

grant execute on function public.touch_last_active() to authenticated;

-- ─── 7. Account access lookup (used by middleware for owners AND team members)
create or replace function public.get_account_access()
returns table (
  owner_id uuid,
  is_owner boolean,
  subscription_status text,
  billing_mode text,
  trial_ends_at timestamptz,
  onboarding_completed_at timestamptz,
  plan_id text
)
language sql stable security definer
set search_path = public
as $$
  select p.id,
         p.id = auth.uid(),
         p.subscription_status,
         p.billing_mode,
         p.trial_ends_at,
         p.onboarding_completed_at,
         p.plan_id
    from public.profiles p
   where p.id = public.get_effective_owner_id()
$$;

grant execute on function public.get_account_access() to authenticated;

-- Existing accounts already set up their salon; don't send them through onboarding again.
update public.profiles set onboarding_completed_at = coalesce(onboarding_completed_at, created_at)
 where billing_mode = 'manual';

-- ─── 8. Server-only helper: find a login by email (replaces listUsers paging) ─
create or replace function public.find_auth_user_id_by_email(p_email text)
returns uuid
language sql stable security definer
set search_path = public, auth
as $$
  select id from auth.users where lower(email) = lower(p_email) limit 1
$$;
revoke all on function public.find_auth_user_id_by_email(text) from public, anon, authenticated;
grant execute on function public.find_auth_user_id_by_email(text) to service_role;

-- ─── 9. Admin analytics (service role only) ─────────────────────────────────
create or replace function public.admin_business_usage()
returns table (
  owner_id uuid,
  branches bigint,
  staff_active bigint,
  logins bigint,
  clients bigint,
  appts_30d bigint,
  walkins_30d bigint,
  uses_memberships boolean,
  uses_inventory boolean,
  uses_expenses boolean,
  uses_payroll boolean
)
language sql stable security definer
set search_path = public
as $$
  with owners as (
    select p.id from public.profiles p
     where not exists (select 1 from public.salon_members m where m.member_user_id = p.id)
  )
  select o.id,
    (select count(*) from public.branches b where b.user_id = o.id),
    (select count(*) from public.staff s where s.user_id = o.id and coalesce(s.is_active, true)),
    (select count(*) from public.salon_members m where m.owner_id = o.id and m.status = 'active') + 1,
    (select count(*) from public.clients c where c.user_id = o.id),
    (select count(*) from public.appointments a where a.user_id = o.id and a.created_at > now() - interval '30 days'),
    (select count(*) from public.walk_ins w where w.user_id = o.id and w.created_at > now() - interval '30 days'),
    exists (select 1 from public.client_memberships cm where cm.owner_id = o.id),
    exists (select 1 from public.inventory_items i where i.user_id = o.id),
    exists (select 1 from public.expenses e where e.user_id = o.id),
    exists (select 1 from public.payroll_entries pe where pe.user_id = o.id)
  from owners o
$$;
revoke all on function public.admin_business_usage() from public, anon, authenticated;
grant execute on function public.admin_business_usage() to service_role;

-- ─── 10. Double-booking check ───────────────────────────────────────────────
-- Returns appointments for the same staff member that overlap the proposed slot.
-- Runs with the caller's permissions, so RLS limits it to their own business.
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
    select a.id, a.client_name, a.appointment_time,
           greatest(5, coalesce(
             nullif((select sum(coalesce(s.duration, 0)) from public.appointment_services x
                       join public.services s on s.id = x.service_id where x.appointment_id = a.id), 0),
             (select s.duration from public.services s where s.id = a.service_id),
             30))::int as duration_min
      from public.appointments a
     where a.staff_id = p_staff_id
       and a.appointment_date = p_date
       and a.status not in ('cancelled', 'no_show')
       and (p_exclude is null or a.id <> p_exclude)
  )
  select * from appts
   where appts.appointment_time < (p_time + make_interval(mins => greatest(5, p_duration_min)))
     and (appts.appointment_time + make_interval(mins => appts.duration_min)) > p_time
   order by appts.appointment_time
$$;
grant execute on function public.appointment_conflicts(uuid, date, time, int, uuid) to authenticated;

-- ─── 11. POS: store tax collected at checkout ───────────────────────────────
-- walk_ins.total now includes tax so it equals the amount collected; tax_amount
-- records the tax part. Older rows keep tax_amount = 0 (their receipts added tax on top).
alter table public.walk_ins add column if not exists tax_amount numeric not null default 0;
