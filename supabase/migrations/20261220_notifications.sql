-- ============================================================================
-- Business notifications and scheduled reports by email (December 2026)
--
--   notification_settings   — per salon: which emails are on, the hour reports
--                             go out, which report sections, alert thresholds
--   notification_recipients — who gets what (several addresses, each with topics)
--   notification_events     — things that happened (stock low/out, expiring
--                             stock, shift closed, refund, big discount, cash
--                             difference); written by triggers, deduplicated
--   report_runs             — one row per salon + report + period: a report is
--                             never built or sent twice
--   email_outbox            — every email to send, one per recipient, unique key,
--                             retried with back-off, delivery log for the salon
-- The /api/cron/notifications job (every 15 minutes) turns events and due
-- reports into outbox rows and sends them.
--
-- Topics: daily, weekly, monthly (reports), inventory, sales, alerts.
-- Safe to run more than once.
-- ============================================================================

-- ─── 1. Settings ────────────────────────────────────────────────────────────
create table if not exists public.notification_settings (
  owner_id           uuid primary key references auth.users(id) on delete cascade,
  daily_report       boolean not null default true,
  weekly_report      boolean not null default true,
  monthly_report     boolean not null default true,
  inventory_alerts   boolean not null default true,
  sales_updates      boolean not null default false,
  business_alerts    boolean not null default true,
  report_hour        smallint not null default 8 check (report_hour between 0 and 23),
  report_sections    text[] not null default array['sales','appointments','services','staff','products','expenses','clients','inventory','recommendations'],
  expiry_warn_days   smallint not null default 30 check (expiry_warn_days between 1 and 180),
  discount_alert_pct smallint not null default 25 check (discount_alert_pct between 1 and 100),
  updated_at         timestamptz not null default now()
);
alter table public.notification_settings enable row level security;
drop policy if exists "Owner manages notification settings" on public.notification_settings;
create policy "Owner manages notification settings" on public.notification_settings for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
grant select, insert, update on public.notification_settings to authenticated;
grant all on public.notification_settings to service_role;

-- ─── 2. Recipients ──────────────────────────────────────────────────────────
create table if not exists public.notification_recipients (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references auth.users(id) on delete cascade,
  email             text not null check (email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(email) <= 254),
  name              text,
  topics            text[] not null default array['daily','weekly','monthly','inventory','sales','alerts'],
  is_active         boolean not null default true,
  unsubscribe_token uuid not null default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  constraint notification_recipients_topics check (topics <@ array['daily','weekly','monthly','inventory','sales','alerts'])
);
create unique index if not exists uq_notification_recipient on public.notification_recipients(owner_id, lower(email));
create unique index if not exists uq_notification_unsub on public.notification_recipients(unsubscribe_token);
alter table public.notification_recipients enable row level security;
drop policy if exists "Owner manages recipients" on public.notification_recipients;
create policy "Owner manages recipients" on public.notification_recipients for all
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
grant select, insert, update, delete on public.notification_recipients to authenticated;
grant all on public.notification_recipients to service_role;

create or replace function public.notification_recipients_cap()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from notification_recipients where owner_id = new.owner_id) >= 10 then raise exception 'TOO_MANY_RECIPIENTS'; end if;
  return new;
end $$;
drop trigger if exists trg_notification_recipients_cap on public.notification_recipients;
create trigger trg_notification_recipients_cap before insert on public.notification_recipients
  for each row execute function public.notification_recipients_cap();

-- A salon owner's account (team members also have a profile row, for their login only)
create or replace function public.is_salon_owner(p_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from salon_members m where m.member_user_id = p_id and m.status in ('active', 'invited', 'pending'))
      or exists (select 1 from services s where s.user_id = p_id)
$$;
revoke all on function public.is_salon_owner(uuid) from public, anon;

-- team members' logins never get salon emails
delete from public.notification_recipients r
 where r.name = 'Owner' and not public.is_salon_owner(r.owner_id)
   and lower(r.email) = (select lower(btrim(email)) from public.profiles where id = r.owner_id);

-- every salon starts with its signup email getting everything
insert into public.notification_recipients (owner_id, email, name)
select p.id, lower(btrim(p.email)), 'Owner'
  from public.profiles p
 where p.email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
   and public.is_salon_owner(p.id)
   and not exists (select 1 from public.notification_recipients r where r.owner_id = p.id)
on conflict do nothing;

-- New salons: until the owner saves a list, their signup email gets everything (see salon_recipients)
drop trigger if exists trg_notification_default_recipient on public.profiles;
drop function if exists public.notification_default_recipient();

-- Who gets a topic: the salon's active recipients for it; a salon with no list yet → the signup email
create or replace function public.salon_recipients(p_owner uuid, p_topic text)
returns table (email text, unsubscribe_token uuid)
language sql stable security definer set search_path = public as $$
  select r.email, r.unsubscribe_token from notification_recipients r
   where r.owner_id = p_owner and r.is_active and p_topic = any (r.topics)
  union all
  select lower(btrim(p.email)), null::uuid from profiles p
   where p.id = p_owner and public.is_salon_owner(p_owner) and p.email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     and not exists (select 1 from notification_recipients r where r.owner_id = p_owner)
$$;
revoke all on function public.salon_recipients(uuid, text) from public, anon, authenticated;
grant execute on function public.salon_recipients(uuid, text) to service_role;

-- ─── 3. Events, report runs, outbox ─────────────────────────────────────────
create table if not exists public.notification_events (
  id           bigserial primary key,
  owner_id     uuid not null references auth.users(id) on delete cascade,
  topic        text not null check (topic in ('inventory','sales','alerts')),
  kind         text not null,
  branch_id    uuid,
  dedupe_key   text not null,
  payload      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  processed_at timestamptz
);
create unique index if not exists uq_notification_event on public.notification_events(owner_id, dedupe_key);
create index if not exists idx_notification_events_pending on public.notification_events(created_at) where processed_at is null;
alter table public.notification_events enable row level security;   -- server only
grant all on public.notification_events to service_role;
grant usage, select on sequence public.notification_events_id_seq to service_role;

create table if not exists public.report_runs (
  owner_id     uuid not null references auth.users(id) on delete cascade,
  kind         text not null check (kind in ('daily','weekly','monthly')),
  period_start date not null,
  period_end   date not null,
  status       text not null default 'claimed' check (status in ('claimed','queued','skipped')),
  created_at   timestamptz not null default now(),
  primary key (owner_id, kind, period_start)
);
alter table public.report_runs enable row level security;   -- server only
grant all on public.report_runs to service_role;

create table if not exists public.email_outbox (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid references auth.users(id) on delete cascade,
  recipient       text not null,
  topic           text not null,
  subject         text not null,
  html            text not null,
  text_body       text,
  headers         jsonb,
  dedupe_key      text not null,
  status          text not null default 'queued' check (status in ('queued','sending','sent','failed')),
  attempts        smallint not null default 0,
  last_error      text,
  next_attempt_at timestamptz not null default now(),
  provider_id     text,
  created_at      timestamptz not null default now(),
  sent_at         timestamptz
);
create unique index if not exists uq_email_outbox_key on public.email_outbox(dedupe_key);
create index if not exists idx_email_outbox_due on public.email_outbox(next_attempt_at) where status in ('queued','sending');
create index if not exists idx_email_outbox_owner on public.email_outbox(owner_id, created_at desc);
alter table public.email_outbox enable row level security;
drop policy if exists "Owner reads email log" on public.email_outbox;
create policy "Owner reads email log" on public.email_outbox for select using (owner_id = auth.uid());
grant select on public.email_outbox to authenticated;
grant all on public.email_outbox to service_role;

-- ─── 4. Event triggers ──────────────────────────────────────────────────────
create or replace function public.notify_event(p_owner uuid, p_topic text, p_kind text, p_branch uuid, p_key text, p_payload jsonb)
returns void language sql security definer set search_path = public as $$
  insert into notification_events (owner_id, topic, kind, branch_id, dedupe_key, payload)
  values (p_owner, p_topic, p_kind, p_branch, p_key, coalesce(p_payload, '{}'::jsonb))
  on conflict (owner_id, dedupe_key) do nothing
$$;
revoke all on function public.notify_event(uuid, text, text, uuid, text, jsonb) from public, anon, authenticated;

-- stock crossing the reorder level or running out (once per product, location, kind and day)
create or replace function public.stock_levels_alert()
returns trigger language plpgsql security definer set search_path = public as $$
declare it record; v_kind text; v_day text;
begin
  if new.quantity >= old.quantity then return null; end if;
  select id, name, unit, coalesce(reorder_level, 0) as reorder_level into it from inventory_items where id = new.item_id;
  if it.id is null then return null; end if;
  if new.quantity <= 0 and old.quantity > 0 then v_kind := 'out_of_stock';
  elsif new.quantity <= it.reorder_level and old.quantity > it.reorder_level then v_kind := 'low_stock';
  else return null; end if;
  select to_char((now() at time zone coalesce(salon_timezone, 'UTC'))::date, 'YYYY-MM-DD') into v_day from profiles where id = new.owner_id;
  perform public.notify_event(new.owner_id, 'inventory', v_kind, new.branch_id,
    v_kind || ':' || new.item_id || ':' || coalesce(new.branch_id::text, '-') || ':' || coalesce(v_day, ''),
    jsonb_build_object('item_id', it.id, 'item', it.name, 'unit', it.unit, 'quantity', new.quantity, 'reorder_level', it.reorder_level,
                       'branch', (select name from branches where id = new.branch_id)));
  return null;
end $$;
drop trigger if exists trg_stock_levels_alert on public.stock_levels;
create trigger trg_stock_levels_alert after update of quantity on public.stock_levels
  for each row execute function public.stock_levels_alert();

-- a shift closed: takings summary (sales) and, if the drawer was off, an alert
create or replace function public.shift_closed_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_branch text; v_sales numeric; v_n int;
begin
  if new.status <> 'closed' or old.status = 'closed' then return null; end if;
  select name into v_branch from branches where id = new.branch_id;
  select coalesce(sum(amount), 0), count(*) filter (where kind = 'sale') into v_sales, v_n
    from pos_transactions where shift_id = new.id and kind in ('sale', 'refund', 'gift_card_sale', 'wallet_topup');
  perform public.notify_event(new.owner_id, 'sales', 'shift_closed', new.branch_id, 'shift_closed:' || new.id,
    jsonb_build_object('shift_id', new.id, 'branch', v_branch, 'opened_at', new.opened_at, 'closed_at', new.closed_at,
                       'closed_by', new.closed_by_name, 'takings', v_sales, 'sales', v_n,
                       'expected_cash', new.expected_cash, 'counted_cash', new.counted_cash, 'difference', new.difference));
  if abs(coalesce(new.difference, 0)) >= 0.01 then
    perform public.notify_event(new.owner_id, 'alerts', 'cash_difference', new.branch_id, 'cash_difference:' || new.id,
      jsonb_build_object('shift_id', new.id, 'branch', v_branch, 'closed_by', new.closed_by_name,
                         'expected_cash', new.expected_cash, 'counted_cash', new.counted_cash, 'difference', new.difference, 'note', new.closing_note));
  end if;
  return null;
end $$;
drop trigger if exists trg_shift_closed_notify on public.shifts;
create trigger trg_shift_closed_notify after update of status on public.shifts
  for each row execute function public.shift_closed_notify();

-- a refund was given
create or replace function public.refund_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_who text; v_reason text;
begin
  if new.kind <> 'refund' then return null; end if;
  select coalesce(display_name, email) into v_who from salon_members where member_user_id = new.created_by and owner_id = new.owner_id limit 1;
  select refund_reason into v_reason from walk_ins where id = new.walk_in_id;
  perform public.notify_event(new.owner_id, 'alerts', 'refund', new.branch_id, 'refund:' || new.id,
    jsonb_build_object('amount', abs(new.amount), 'invoice_no', new.invoice_no, 'client', new.client_name,
                       'by', coalesce(v_who, case when new.created_by = new.owner_id then 'Owner' end), 'reason', v_reason,
                       'branch', (select name from branches where id = new.branch_id)));
  return null;
end $$;
drop trigger if exists trg_refund_notify on public.pos_transactions;
create trigger trg_refund_notify after insert on public.pos_transactions
  for each row execute function public.refund_notify();

-- a manual discount at or above the salon's alert level, given by someone other than the owner
create or replace function public.big_discount_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_pct numeric; v_level numeric; v_who text;
begin
  if coalesce(new.discount_value, 0) <= 0 or new.discount_type not in ('percentage', 'fixed') or auth.uid() = new.user_id then return null; end if;
  v_pct := case when new.discount_type = 'percentage' then new.discount_value else round(new.discount_value * 100 / nullif(new.subtotal, 0), 1) end;
  select coalesce((select discount_alert_pct from notification_settings where owner_id = new.user_id), 25) into v_level;
  if coalesce(v_pct, 0) < v_level then return null; end if;
  select coalesce(display_name, email) into v_who from salon_members where member_user_id = auth.uid() and owner_id = new.user_id limit 1;
  perform public.notify_event(new.user_id, 'alerts', 'big_discount', new.branch_id, 'big_discount:' || new.id,
    jsonb_build_object('pct', v_pct, 'amount', new.discount_amount, 'subtotal', new.subtotal, 'client', new.client_name,
                       'reason', new.discount_reason, 'by', v_who, 'branch', (select name from branches where id = new.branch_id)));
  return null;
end $$;
drop trigger if exists trg_big_discount_notify on public.walk_ins;
create trigger trg_big_discount_notify after insert on public.walk_ins
  for each row execute function public.big_discount_notify();

-- ─── 5. Server functions used by the cron job (service role only) ──────────

-- Expiring and expired stock: one event per batch per stage (soon / within a week / expired)
create or replace function public.queue_expiry_events(p_owner uuid)
returns int language plpgsql security definer set search_path = public as $$
declare v_today date; v_days int; v_n int := 0; b record; v_stage text; v_left int;
begin
  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from profiles where id = p_owner;
  select coalesce((select expiry_warn_days from notification_settings where owner_id = p_owner), 30) into v_days;
  for b in select s.id, s.item_id, s.branch_id, s.expiry_date, s.quantity_left, i.name, i.unit, br.name as branch
             from stock_batches s join inventory_items i on i.id = s.item_id left join branches br on br.id = s.branch_id
            where s.owner_id = p_owner and s.quantity_left > 0 and s.expiry_date is not null and s.expiry_date <= v_today + v_days loop
    v_left := b.expiry_date - v_today;
    v_stage := case when v_left < 0 then 'expired' when v_left <= 7 then 'week' else 'soon' end;
    insert into notification_events (owner_id, topic, kind, branch_id, dedupe_key, payload)
    values (p_owner, 'inventory', case when v_stage = 'expired' then 'expired' else 'expiring' end, b.branch_id,
            'expiry:' || b.id || ':' || v_stage,
            jsonb_build_object('item_id', b.item_id, 'item', b.name, 'unit', b.unit, 'quantity', b.quantity_left,
                               'expiry_date', b.expiry_date, 'days_left', v_left, 'branch', b.branch))
    on conflict (owner_id, dedupe_key) do nothing;
    if found then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end $$;
revoke all on function public.queue_expiry_events(uuid) from public, anon, authenticated;
grant execute on function public.queue_expiry_events(uuid) to service_role;

-- Reports that are due now (salon's local time past its report hour), claimed so no other run builds them.
-- daily = yesterday; weekly = last Monday–Sunday (sent Monday, up to 2 days late);
-- monthly = last calendar month (sent on the 1st, up to 3 days late).
create or replace function public.claim_due_reports(p_limit int default 50)
returns table (owner_id uuid, kind text, period_start date, period_end date)
language plpgsql security definer set search_path = public as $$
#variable_conflict use_column
begin
  return query
  with s as (
    select p.id, (now() at time zone coalesce(p.salon_timezone, 'UTC')) as local_now, p.created_at,
           coalesce(ns.report_hour, 8) as hour,
           coalesce(ns.daily_report, true) as d, coalesce(ns.weekly_report, true) as w, coalesce(ns.monthly_report, true) as m
      from profiles p left join notification_settings ns on ns.owner_id = p.id
     where (exists (select 1 from notification_recipients r where r.owner_id = p.id and r.is_active)
            or not exists (select 1 from notification_recipients r where r.owner_id = p.id))
       and coalesce(p.subscription_status, '') not in ('canceled', 'suspended', 'unpaid')
       and public.is_salon_owner(p.id)
  ), due as (
    select s.id, 'daily'::text as kind, (s.local_now::date - 1) as ps, (s.local_now::date - 1) as pe, s.local_now, s.hour, s.created_at
      from s where s.d
    union all
    select s.id, 'weekly', (date_trunc('week', s.local_now)::date - 7), (date_trunc('week', s.local_now)::date - 1), s.local_now, s.hour, s.created_at
      from s where s.w
    union all
    select s.id, 'monthly', (date_trunc('month', s.local_now)::date - interval '1 month')::date, (date_trunc('month', s.local_now)::date - 1), s.local_now, s.hour, s.created_at
      from s where s.m
  ), ready as (
    select * from due
     where due.local_now >= (due.pe + 1)::timestamp + make_interval(hours => due.hour)
       and due.local_now::date <= due.pe + case due.kind when 'daily' then 1 when 'weekly' then 3 else 4 end
       and due.created_at::date <= due.pe
     limit p_limit
  ), claimed as (
    insert into report_runs (owner_id, kind, period_start, period_end)
    select r.id, r.kind, r.ps, r.pe from ready r
    on conflict do nothing
    returning report_runs.owner_id, report_runs.kind, report_runs.period_start, report_runs.period_end
  )
  select c.owner_id, c.kind, c.period_start, c.period_end from claimed c;
end $$;
revoke all on function public.claim_due_reports(int) from public, anon, authenticated;
grant execute on function public.claim_due_reports(int) to service_role;

-- Everything a report needs, computed as the salon owner would see it
create or replace function public.report_data(p_owner uuid, p_from date, p_to date)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_days int := p_to - p_from + 1;
  v_prev_from date := p_from - (p_to - p_from + 1);
  v_prev_to date := p_from - 1;
  v_tz text;
  v_out jsonb;
  v_next_day date := p_to + 1;
begin
  if not public.is_service_role() and coalesce(current_user, '') not in ('postgres', 'service_role') then raise exception 'NOT_ALLOWED'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = p_owner;
  -- act as the owner for the report functions (this transaction only)
  perform set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', p_owner)::text, true);
  perform set_config('request.jwt.claim.sub', p_owner::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  v_out := jsonb_build_object(
    'from', p_from, 'to', p_to, 'days', v_days,
    'current', public.pnl_report(p_from, p_to, null),
    'previous', public.pnl_report(v_prev_from, v_prev_to, null),
    'facts', public.insights_facts(p_from, p_to, null),
    'previous_facts', public.insights_facts(v_prev_from, v_prev_to, null),
    'next_day_bookings', (select count(*) from appointments a where a.user_id = p_owner and a.appointment_date = v_next_day
                            and coalesce(a.status, '') not in ('cancelled', 'canceled', 'no_show')),
    'expenses', (select coalesce(jsonb_agg(jsonb_build_object('category', e.category, 'amount', e.amount, 'description', e.description) order by e.amount desc), '[]'::jsonb)
                   from (select category, description, amount from expenses
                          where user_id = p_owner and expense_date between p_from and p_to and coalesce(approval_status, 'approved') = 'approved'
                          order by amount desc limit 8) e),
    'stock', (select jsonb_build_object(
                'low', coalesce(jsonb_agg(jsonb_build_object('item', i.name, 'unit', i.unit, 'quantity', l.quantity, 'branch', b.name) order by l.quantity)
                         filter (where l.quantity > 0 and l.quantity <= coalesce(i.reorder_level, 0)), '[]'::jsonb),
                'out', coalesce(jsonb_agg(jsonb_build_object('item', i.name, 'branch', b.name)) filter (where l.quantity <= 0), '[]'::jsonb),
                'value', coalesce(round(sum(greatest(l.quantity, 0) * coalesce(i.cost_price, 0)), 2), 0))
                from stock_levels l join inventory_items i on i.id = l.item_id left join branches b on b.id = l.branch_id
               where l.owner_id = p_owner),
    'expiring', (select coalesce(jsonb_agg(jsonb_build_object('item', i.name, 'unit', i.unit, 'quantity', s.quantity_left, 'expiry_date', s.expiry_date, 'branch', b.name) order by s.expiry_date), '[]'::jsonb)
                   from stock_batches s join inventory_items i on i.id = s.item_id left join branches b on b.id = s.branch_id
                  where s.owner_id = p_owner and s.quantity_left > 0 and s.expiry_date is not null
                    and s.expiry_date <= (now() at time zone v_tz)::date + 30),
    'purchases', (select coalesce(round(sum(total), 2), 0) from purchases where owner_id = p_owner and kind = 'purchase' and purchased_on between p_from and p_to)
  );
  return v_out;
end $$;
revoke all on function public.report_data(uuid, date, date) from public, anon, authenticated;
grant execute on function public.report_data(uuid, date, date) to service_role;

-- Outbox: take the next emails to send (each attempt counted); stuck "sending" rows are retried after 10 minutes
create or replace function public.claim_outbox(p_limit int default 50)
returns setof public.email_outbox language sql security definer set search_path = public as $$
  update email_outbox o set status = 'sending', attempts = o.attempts + 1, next_attempt_at = now() + interval '10 minutes'
   where o.id in (select id from email_outbox
                   where (status = 'queued' or status = 'sending') and next_attempt_at <= now()
                   order by next_attempt_at limit p_limit for update skip locked)
  returning o.*
$$;
revoke all on function public.claim_outbox(int) from public, anon, authenticated;
grant execute on function public.claim_outbox(int) to service_role;

-- Outbox: record the result. Failures wait 5, 20, 60, 180 minutes; after 5 attempts the email is marked failed.
create or replace function public.finish_outbox(p_id uuid, p_ok boolean, p_provider_id text default null, p_error text default null)
returns void language sql security definer set search_path = public as $$
  update email_outbox set
    status = case when p_ok then 'sent' when attempts >= 5 then 'failed' else 'queued' end,
    sent_at = case when p_ok then now() end,
    provider_id = coalesce(p_provider_id, provider_id),
    last_error = case when p_ok then null else left(p_error, 500) end,
    next_attempt_at = case when p_ok then next_attempt_at
                           else now() + (case attempts when 1 then 5 when 2 then 20 when 3 then 60 else 180 end) * interval '1 minute' end
   where id = p_id
$$;
revoke all on function public.finish_outbox(uuid, boolean, text, text) from public, anon, authenticated;
grant execute on function public.finish_outbox(uuid, boolean, text, text) to service_role;

-- Unsubscribe link in emails (no sign-in needed): turns that address off
create or replace function public.notification_unsubscribe(p_token uuid)
returns text language plpgsql security definer set search_path = public as $$
declare v_email text;
begin
  update notification_recipients set is_active = false where unsubscribe_token = p_token returning email into v_email;
  return v_email;
end $$;
revoke all on function public.notification_unsubscribe(uuid) from public;
grant execute on function public.notification_unsubscribe(uuid) to anon, authenticated, service_role;

-- housekeeping: keep 90 days of processed events and sent emails
create or replace function public.notification_cleanup()
returns void language sql security definer set search_path = public as $$
  delete from notification_events where processed_at < now() - interval '90 days';
  delete from email_outbox where status in ('sent', 'failed') and created_at < now() - interval '90 days';
  delete from report_runs where created_at < now() - interval '400 days';
$$;
revoke all on function public.notification_cleanup() from public, anon, authenticated;
grant execute on function public.notification_cleanup() to service_role;
