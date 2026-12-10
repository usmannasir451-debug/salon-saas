-- ═══════════════════════════════════════════════════════════════════════════
-- 14 Dec 2026 — Shifts and the cash register (Phase 5)
-- Run AFTER 20261213_wallet.sql. Safe to run more than once.
--   • A shift = one cash drawer (one per location) from opening float to closing count.
--   • Every till transaction (sale, refund, gift card sale, wallet top-up) is linked to the
--     location's open shift. With the "shifts" feature on, payments need an open shift.
--   • Cash in / cash out / tips paid to staff are recorded against the shift.
--   • Expected cash = opening float + cash payments (refunds negative) + cash in − cash out − tips paid.
--   • The feature is OFF by default, so nothing changes until a salon turns it on.
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.shifts (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null references public.profiles(id) on delete cascade,
  branch_id       uuid references public.branches(id) on delete cascade,
  status          text not null default 'open' check (status in ('open', 'closed')),
  opened_at       timestamptz not null default now(),
  opened_by       uuid default auth.uid(),
  opened_by_name  text,
  opening_float   numeric(12,2) not null default 0 check (opening_float >= 0),
  opening_note    text,
  closed_at       timestamptz,
  closed_by       uuid,
  closed_by_name  text,
  expected_cash   numeric(12,2),
  counted_cash    numeric(12,2) check (counted_cash is null or counted_cash >= 0),
  difference      numeric(12,2),
  closing_note    text
);
create index if not exists shifts_owner on public.shifts (owner_id, opened_at desc);
-- one open shift per location (no location = the salon's main drawer)
create unique index if not exists shifts_one_open on public.shifts (owner_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid)) where status = 'open';
alter table public.shifts enable row level security;
revoke all on public.shifts from anon, authenticated;

create table if not exists public.shift_cash_moves (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  shift_id   uuid not null references public.shifts(id) on delete cascade,
  kind       text not null check (kind in ('cash_in', 'cash_out', 'tips_payout')),
  amount     numeric(12,2) not null check (amount > 0),
  reason     text,
  staff_id   uuid references public.staff(id) on delete set null,
  staff_name text,
  created_by uuid default auth.uid(),
  created_by_name text,
  created_at timestamptz not null default now()
);
create index if not exists shift_cash_moves_shift on public.shift_cash_moves (shift_id, created_at);
alter table public.shift_cash_moves enable row level security;
revoke all on public.shift_cash_moves from anon, authenticated;

alter table public.pos_transactions add column if not exists shift_id uuid references public.shifts(id) on delete set null;
create index if not exists pos_transactions_shift on public.pos_transactions (shift_id);

-- ─── Helpers ─────────────────────────────────────────────────────────────────
create or replace function public.shifts_on(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.salon_feature(p_owner, 'shifts', false)
$$;
revoke all on function public.shifts_on(uuid) from public, anon;
grant execute on function public.shifts_on(uuid) to authenticated;

create or replace function public.shift_staff(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_owner is not null and (p_owner = auth.uid() or public.member_can(p_owner, 'walkin') or public.member_is_manager(p_owner))
$$;
revoke all on function public.shift_staff(uuid) from public, anon;

-- can see the expected cash before the drawer is counted (owner, managers)
create or replace function public.shift_supervisor(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_owner is not null and (p_owner = auth.uid() or public.member_is_manager(p_owner))
$$;
revoke all on function public.shift_supervisor(uuid) from public, anon;

create or replace function public.actor_name(p_owner uuid)
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select nullif(btrim(m.display_name), '') from salon_members m where m.owner_id = p_owner and m.member_user_id = auth.uid() limit 1),
                  (select nullif(btrim(pr.full_name), '') from profiles pr where pr.id = auth.uid()),
                  (select u.email from auth.users u where u.id = auth.uid()))
$$;
revoke all on function public.actor_name(uuid) from public, anon, authenticated;

-- ─── Every till transaction goes to the location's open shift ────────────────
create or replace function public.pos_tx_shift()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.shift_id is null then
    select s.id into new.shift_id from shifts s
     where s.owner_id = new.owner_id and s.status = 'open' and s.branch_id is not distinct from new.branch_id limit 1;
  end if;
  if new.shift_id is null and public.shifts_on(new.owner_id) then
    raise exception 'NO_OPEN_SHIFT';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_pos_tx_shift on public.pos_transactions;
create trigger trg_pos_tx_shift before insert on public.pos_transactions for each row execute function public.pos_tx_shift();

-- ─── The numbers of one shift (shared by the live view, closing and the report) ─
create or replace function public.shift_summary(p_shift uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  s shifts%rowtype; v_cash numeric; v_in numeric; v_out numeric; v_tips_paid numeric; v_expected numeric;
begin
  select * into s from shifts where id = p_shift;
  if not found then return null; end if;
  select coalesce(sum(pp.amount), 0) into v_cash from pos_payments pp join pos_transactions t on t.id = pp.transaction_id
   where t.shift_id = s.id and pp.method_type = 'cash';
  select coalesce(sum(amount) filter (where kind = 'cash_in'), 0), coalesce(sum(amount) filter (where kind = 'cash_out'), 0),
         coalesce(sum(amount) filter (where kind = 'tips_payout'), 0)
    into v_in, v_out, v_tips_paid from shift_cash_moves where shift_id = s.id;
  v_expected := round(s.opening_float + v_cash + v_in - v_out - v_tips_paid, 2);
  return jsonb_build_object(
    'id', s.id, 'status', s.status, 'branch_id', s.branch_id, 'branch', (select name from branches where id = s.branch_id),
    'opened_at', s.opened_at, 'opened_by_name', s.opened_by_name, 'opening_float', s.opening_float, 'opening_note', s.opening_note,
    'closed_at', s.closed_at, 'closed_by_name', s.closed_by_name, 'counted_cash', s.counted_cash, 'closing_note', s.closing_note,
    'expected_cash', case when s.status = 'closed' then s.expected_cash else v_expected end,
    'difference', s.difference,
    'cash_payments', v_cash, 'cash_in', v_in, 'cash_out', v_out, 'tips_paid', v_tips_paid,
    'sales', (select jsonb_build_object('count', count(*), 'total', coalesce(sum(coalesce(w.total, t.amount)), 0))
                from pos_transactions t left join walk_ins w on w.id = t.walk_in_id where t.shift_id = s.id and t.kind = 'sale'),
    'refunds', (select jsonb_build_object('count', count(*), 'total', coalesce(-sum(t.amount), 0)) from pos_transactions t where t.shift_id = s.id and t.kind = 'refund'),
    'gift_cards_sold', (select coalesce(sum(t.amount), 0) from pos_transactions t where t.shift_id = s.id and t.kind = 'gift_card_sale'),
    'wallet_topups', (select coalesce(sum(t.amount), 0) from pos_transactions t where t.shift_id = s.id and t.kind = 'wallet_topup'),
    'transactions', (select count(*) from pos_transactions t where t.shift_id = s.id),
    'by_method', coalesce((select jsonb_agg(x order by x.amount desc) from (
        select pp.method, max(pp.method_type) as type,
               coalesce((select m ->> 'label' from profiles pr, jsonb_array_elements(case when jsonb_typeof(pr.payment_methods) = 'array' then pr.payment_methods else '[]'::jsonb end) m
                          where pr.id = s.owner_id and m ->> 'value' = pp.method limit 1),
                        case pp.method when 'gift_card' then 'Gift card' when 'wallet' then 'Wallet' else initcap(replace(pp.method, '_', ' ')) end) as label,
               round(sum(pp.amount), 2) as amount
          from pos_payments pp join pos_transactions t on t.id = pp.transaction_id
         where t.shift_id = s.id group by pp.method) x), '[]'::jsonb),
    -- tips earned in this shift per stylist, and tips paid out in cash
    'tips', coalesce((select jsonb_agg(x order by x.earned desc) from (
        select coalesce(w.staff_id::text, '') as staff_id, coalesce(st.name, 'No stylist') as name, round(sum(w.tip_amount), 2) as earned,
               coalesce((select sum(cm.amount) from shift_cash_moves cm where cm.shift_id = s.id and cm.kind = 'tips_payout' and cm.staff_id = w.staff_id), 0) as paid
          from pos_transactions t join walk_ins w on w.id = t.walk_in_id left join staff st on st.id = w.staff_id
         where t.shift_id = s.id and t.kind = 'sale' and coalesce(w.tip_amount, 0) > 0 and coalesce(w.payment_status, 'paid') = 'paid'
         group by w.staff_id, st.name) x), '[]'::jsonb),
    'moves', coalesce((select jsonb_agg(jsonb_build_object('id', cm.id, 'kind', cm.kind, 'amount', cm.amount, 'reason', cm.reason, 'staff_name', cm.staff_name,
                                                          'by', cm.created_by_name, 'at', cm.created_at) order by cm.created_at)
                         from shift_cash_moves cm where cm.shift_id = s.id), '[]'::jsonb),
    'salon', (select jsonb_build_object('name', coalesce(nullif(p.salon_name, ''), 'Salon'), 'logo_url', p.salon_logo_url) from profiles p where p.id = s.owner_id),
    'timezone', (select coalesce(salon_timezone, 'UTC') from profiles where id = s.owner_id),
    'currency', (select coalesce(salon_currency, 'USD') from profiles where id = s.owner_id)
  );
end;
$$;
revoke all on function public.shift_summary(uuid) from public, anon, authenticated;

-- ─── The open shift for a location (what Checkout and the Shifts page show) ──
create or replace function public.shift_current(p_branch uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_id uuid; r jsonb;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if p_branch is not null and not public.can_access_branch(p_branch) then raise exception 'NOT_ALLOWED'; end if;
  select id into v_id from shifts where owner_id = v_owner and status = 'open' and branch_id is not distinct from p_branch;
  if v_id is null then return jsonb_build_object('enabled', public.shifts_on(v_owner), 'shift', null); end if;
  r := public.shift_summary(v_id);
  -- the expected cash is for the person who checks the count, not the one counting
  if not public.shift_supervisor(v_owner) then r := r - 'expected_cash'; end if;
  return jsonb_build_object('enabled', public.shifts_on(v_owner), 'shift', r, 'can_see_expected', public.shift_supervisor(v_owner));
end;
$$;
revoke all on function public.shift_current(uuid) from public, anon;
grant execute on function public.shift_current(uuid) to authenticated;

create or replace function public.shift_open(p_branch uuid, p_float numeric, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_id uuid;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if p_branch is not null and (not exists (select 1 from branches b where b.id = p_branch and b.user_id = v_owner) or not public.can_access_branch(p_branch)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if coalesce(p_float, -1) < 0 or p_float > 10000000 then raise exception 'INVALID_AMOUNT'; end if;
  if exists (select 1 from shifts where owner_id = v_owner and status = 'open' and branch_id is not distinct from p_branch) then
    raise exception 'SHIFT_ALREADY_OPEN';
  end if;
  insert into shifts (owner_id, branch_id, opening_float, opening_note, opened_by_name)
  values (v_owner, p_branch, round(p_float, 2), nullif(left(btrim(coalesce(p_note, '')), 300), ''), public.actor_name(v_owner))
  returning id into v_id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'shift_open', 'shift', v_id::text, jsonb_build_object('float', round(p_float, 2), 'branch', p_branch));
  return public.shift_current(p_branch);
exception when unique_violation then raise exception 'SHIFT_ALREADY_OPEN';
end;
$$;
revoke all on function public.shift_open(uuid, numeric, text) from public, anon;
grant execute on function public.shift_open(uuid, numeric, text) to authenticated;

-- cash in / cash out / tips paid to staff
create or replace function public.shift_cash_move(p_shift uuid, p_kind text, p_amount numeric, p_reason text default null, p_staff uuid default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); s shifts%rowtype; v_staff text;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into s from shifts where id = p_shift and owner_id = v_owner for update;
  if not found or (s.branch_id is not null and not public.can_access_branch(s.branch_id)) then raise exception 'NOT_ALLOWED'; end if;
  if s.status <> 'open' then raise exception 'SHIFT_CLOSED'; end if;
  if p_kind not in ('cash_in', 'cash_out', 'tips_payout') then raise exception 'INVALID_KIND'; end if;
  if coalesce(round(p_amount, 2), 0) <= 0 or p_amount > 10000000 then raise exception 'INVALID_AMOUNT'; end if;
  if p_kind = 'tips_payout' then
    select name into v_staff from staff where id = p_staff and user_id = v_owner;
    if v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
  elsif length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'REASON_REQUIRED';
  end if;
  insert into shift_cash_moves (owner_id, shift_id, kind, amount, reason, staff_id, staff_name, created_by_name)
  values (v_owner, s.id, p_kind, round(p_amount, 2), nullif(left(btrim(coalesce(p_reason, '')), 300), ''),
          case when p_kind = 'tips_payout' then p_staff end, v_staff, public.actor_name(v_owner));
  return public.shift_current(s.branch_id);
end;
$$;
revoke all on function public.shift_cash_move(uuid, text, numeric, text, uuid) from public, anon;
grant execute on function public.shift_cash_move(uuid, text, numeric, text, uuid) to authenticated;

-- close: count the drawer; the difference is worked out here
create or replace function public.shift_close(p_shift uuid, p_counted numeric, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); s shifts%rowtype; v_sum jsonb; v_expected numeric;
begin
  if not public.shift_staff(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into s from shifts where id = p_shift and owner_id = v_owner for update;
  if not found or (s.branch_id is not null and not public.can_access_branch(s.branch_id)) then raise exception 'NOT_ALLOWED'; end if;
  if s.status <> 'open' then raise exception 'SHIFT_CLOSED'; end if;
  if coalesce(p_counted, -1) < 0 or p_counted > 100000000 then raise exception 'INVALID_AMOUNT'; end if;
  v_sum := public.shift_summary(s.id);
  v_expected := (v_sum ->> 'expected_cash')::numeric;
  update shifts set status = 'closed', closed_at = now(), closed_by = auth.uid(), closed_by_name = public.actor_name(v_owner),
                    expected_cash = v_expected, counted_cash = round(p_counted, 2), difference = round(p_counted - v_expected, 2),
                    closing_note = nullif(left(btrim(coalesce(p_note, '')), 500), '')
   where id = s.id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'shift_close', 'shift', s.id::text, jsonb_build_object('expected', v_expected, 'counted', round(p_counted, 2)));
  return public.shift_summary(s.id);
end;
$$;
revoke all on function public.shift_close(uuid, numeric, text) from public, anon;
grant execute on function public.shift_close(uuid, numeric, text) to authenticated;

-- a shift's report (closed: everyone on the team who handles the till; open: supervisors see expected cash)
create or replace function public.shift_report(p_shift uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); s shifts%rowtype; r jsonb;
begin
  if not (public.shift_staff(v_owner) or public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  select * into s from shifts where id = p_shift and owner_id = v_owner;
  if not found or (s.branch_id is not null and not public.can_access_branch(s.branch_id)) then raise exception 'NOT_ALLOWED'; end if;
  r := public.shift_summary(s.id);
  if s.status = 'open' and not public.shift_supervisor(v_owner) then r := r - 'expected_cash'; end if;
  return r;
end;
$$;
revoke all on function public.shift_report(uuid) from public, anon;
grant execute on function public.shift_report(uuid) to authenticated;

-- past shifts
create or replace function public.shift_list(p_from date, p_to date, p_branch uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_tz text;
begin
  if not (public.shift_staff(v_owner) or public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', s.id, 'status', s.status, 'branch', (select name from branches where id = s.branch_id), 'opened_at', s.opened_at, 'opened_by_name', s.opened_by_name,
      'closed_at', s.closed_at, 'closed_by_name', s.closed_by_name, 'opening_float', s.opening_float,
      'expected_cash', case when s.status = 'closed' or public.shift_supervisor(v_owner) then coalesce(s.expected_cash, (public.shift_summary(s.id) ->> 'expected_cash')::numeric) end,
      'counted_cash', s.counted_cash, 'difference', s.difference,
      'sales', (select coalesce(sum(coalesce(w.total, t.amount)), 0) from pos_transactions t left join walk_ins w on w.id = t.walk_in_id where t.shift_id = s.id and t.kind = 'sale'))
      order by s.opened_at desc)
    from shifts s
   where s.owner_id = v_owner and (s.opened_at at time zone v_tz)::date between p_from and p_to
     and (p_branch is null or s.branch_id = p_branch) and public.can_access_branch(s.branch_id)), '[]'::jsonb);
end;
$$;
revoke all on function public.shift_list(date, date, uuid) from public, anon;
grant execute on function public.shift_list(date, date, uuid) to authenticated;
