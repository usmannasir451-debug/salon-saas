-- ═══════════════════════════════════════════════════════════════════════════════════════════════
-- Attendance & Payroll (one module)
--
--  * Time clock: clock in / out, breaks, late and early checked against each person's hours, overtime,
--    missing clock-outs. Past records change only through a correction (old and new values + reason),
--    approved by someone allowed to approve. A finalised pay period locks its attendance.
--  * Pay setup per person (salary, day rate, hourly rate or commission only) lives in its own protected table:
--    salary and commission are no longer readable by everyone who can see staff.
--  * Commission engine from paid sales (after discounts): service and product rates, per person, per service /
--    product, fixed amounts, tiers, target bonuses, clawback of later refunds. Every sale is listed.
--  * Pay runs per period (monthly, twice a month, every 2 weeks, weekly): generate → review → approve → paid,
--    with bonuses, allowances, deductions and advances approved separately, and payslips.
--  * Granular permissions, checked here in the database (the screens only hide what this refuses anyway).
--
-- Payroll used to be worked out in the browser and saved straight to payroll_entries. Those months are copied
-- into pay runs unchanged (payroll_entries is kept, read-only, as the original record) and profit now reads the
-- pay runs only, so staff cost is counted in one place.
-- ═══════════════════════════════════════════════════════════════════════════════════════════════

create schema if not exists payroll_engine;
revoke all on schema payroll_engine from public, anon, authenticated;

-- ─── Permissions ─────────────────────────────────────────────────────────────────────────────
-- Attendance: attendance (see records) · attendance_mark (clock in/out, mark today) · attendance_edit (correct past
--   records) · attendance_approve (approve corrections) · attendance_reports (history, timesheets, summaries) ·
--   attendance_settings
-- Payroll: payroll (see payroll and salaries) · payroll_generate · payroll_adjust (bonuses, deductions, advances) ·
--   payroll_approve (approve / finalise) · payroll_pay (mark paid) · payslips · payroll_reports (staff cost) ·
--   payroll_comp (pay setup and pay rules) · payroll_commission (commission rules)
-- Team members from before custom roles (no permission list) keep what their role had: managers used attendance.
create or replace function public.ap_can(p_owner uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select p_owner is not null and (
    auth.uid() = p_owner or public.is_service_role()
    or exists (
      select 1 from salon_members m
       where m.member_user_id = auth.uid() and m.owner_id = p_owner and m.status = 'active'
         and (coalesce(m.permissions, '[]'::jsonb) ? p_perm
              or (coalesce(m.permissions, '[]'::jsonb) = '[]'::jsonb and m.role = 'manager'
                  and p_perm in ('attendance', 'attendance_mark', 'attendance_edit', 'attendance_approve', 'attendance_reports')))))
$$;
revoke all on function public.ap_can(uuid, text) from public, anon;
grant execute on function public.ap_can(uuid, text) to authenticated;

-- may the caller see this staff member under their location limits (same rule as the staff list)
create or replace function public.ap_staff_ok(p_staff uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from staff s
                  where s.id = p_staff
                    and (public.my_branch_ids() is null or coalesce(cardinality(s.branch_ids), 0) = 0
                         or s.branch_ids && public.my_branch_ids()))
$$;

create or replace function payroll_engine.need(p_owner uuid, p_perm text)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_owner is null or not public.ap_can(p_owner, p_perm) then
    raise exception 'NOT_ALLOWED' using detail = p_perm;
  end if;
end $$;

-- Keep what people could already do: the old Attendance page let managers (roles with Supervisor) mark and change
-- attendance, so roles with Attendance + Supervisor get the new attendance actions (not its settings, not payroll).
update public.team_roles set permissions = array(select distinct x from unnest(permissions || array['attendance_mark', 'attendance_edit', 'attendance_approve', 'attendance_reports']) x)
 where 'attendance' = any (permissions) and 'supervise' = any (permissions)
   and not ('attendance_mark' = any (permissions));
update public.salon_members m set permissions = (select jsonb_agg(distinct x) from jsonb_array_elements_text(
         m.permissions || '["attendance_mark", "attendance_edit", "attendance_approve", "attendance_reports"]'::jsonb) x)
 where m.role_id is null and m.role = 'manager' and coalesce(m.permissions, '[]'::jsonb) ? 'attendance'
   and not (m.permissions ? 'attendance_mark');

-- ─── Settings ────────────────────────────────────────────────────────────────────────────────
alter table public.profiles add column if not exists attendance_policy jsonb not null default '{}'::jsonb;

create or replace function payroll_engine.att_pol(p_owner uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'late_grace', least(greatest(coalesce((r ->> 'late_grace')::int, 5), 0), 120),
    'early_grace', least(greatest(coalesce((r ->> 'early_grace')::int, 5), 0), 120),
    'day_hours', least(greatest(coalesce((r ->> 'day_hours')::numeric, 8), 1), 16),
    'overtime_min', least(greatest(coalesce((r ->> 'overtime_min')::int, 15), 0), 240),
    'corrections_need_approval', coalesce((r ->> 'corrections_need_approval')::boolean, true))
    from (select case when jsonb_typeof(attendance_policy) = 'object' then attendance_policy else '{}'::jsonb end r
            from profiles where id = p_owner) x
$$;

create or replace function payroll_engine.pay_pol(p_owner uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    -- the existing pay rules (Payroll → Pay rules)
    'day_basis', case when r ->> 'day_basis' in ('working_days', 'calendar_days') then r ->> 'day_basis' else 'working_days' end,
    'absent', case when r ->> 'absent' in ('deduct', 'none') then r ->> 'absent' else 'deduct' end,
    'half_day', case when r ->> 'half_day' in ('deduct_half', 'none') then r ->> 'half_day' else 'deduct_half' end,
    'leave', case when r ->> 'leave' in ('paid', 'unpaid', 'allowance') then r ->> 'leave' else 'paid' end,
    'holiday', case when r ->> 'holiday' in ('paid', 'unpaid') then r ->> 'holiday' else 'paid' end,
    'unmarked', case when r ->> 'unmarked' in ('paid', 'absent') then r ->> 'unmarked' else 'paid' end,
    -- new
    'frequency', case when r ->> 'frequency' in ('monthly', 'semi_monthly', 'biweekly', 'weekly') then r ->> 'frequency' else 'monthly' end,
    'anchor', coalesce(case when r ->> 'anchor' ~ '^\d{4}-\d{2}-\d{2}$' then r ->> 'anchor' end, '2024-01-01'),
    'overtime_multiplier', least(greatest(coalesce((r ->> 'overtime_multiplier')::numeric, 1.5), 1), 5),
    'late_deduct', case when r ->> 'late_deduct' in ('none', 'minutes') then r ->> 'late_deduct' else 'none' end,
    'commission_base', case when r ->> 'commission_base' in ('after_discount', 'before_discount') then r ->> 'commission_base' else 'after_discount' end,
    'product_base', case when r ->> 'product_base' in ('sale', 'margin') then r ->> 'product_base' else 'sale' end,
    'tips_in_pay', coalesce((r ->> 'tips_in_pay')::boolean, false))
    from (select case when jsonb_typeof(payroll_policy) = 'object' then payroll_policy else '{}'::jsonb end r
            from profiles where id = p_owner) x
$$;

-- ─── Pay setup (protected) ───────────────────────────────────────────────────────────────────
create table if not exists public.staff_pay (
  staff_id uuid primary key references public.staff(id) on delete cascade deferrable initially deferred,
  owner_id uuid not null,
  pay_type text not null default 'monthly' check (pay_type in ('monthly', 'daily', 'hourly', 'commission')),
  base_rate numeric(12,2) not null default 0 check (base_rate >= 0),
  overtime_eligible boolean not null default false,
  overtime_rate numeric(12,2) check (overtime_rate is null or overtime_rate >= 0),
  service_commission_pct numeric(5,2) not null default 0 check (service_commission_pct between 0 and 100),
  product_commission_pct numeric(5,2) not null default 0 check (product_commission_pct between 0 and 100),
  service_tiers jsonb not null default '[]'::jsonb check (jsonb_typeof(service_tiers) = 'array'),
  tier_mode text not null default 'whole' check (tier_mode in ('whole', 'bracket')),
  targets jsonb not null default '[]'::jsonb check (jsonb_typeof(targets) = 'array'),
  leave_allowance integer check (leave_allowance is null or leave_allowance between 0 and 366),
  updated_at timestamptz not null default now(),
  updated_by uuid
);
create index if not exists staff_pay_owner_idx on public.staff_pay (owner_id);

alter table public.staff_pay enable row level security;
drop policy if exists "Pay: read" on public.staff_pay;
create policy "Pay: read" on public.staff_pay for select to authenticated
  using ((public.ap_can(owner_id, 'payroll') or public.ap_can(owner_id, 'payroll_comp')) and public.ap_staff_ok(staff_id));
revoke insert, update, delete, truncate on public.staff_pay from anon, authenticated;
revoke all on public.staff_pay from anon;
grant select on public.staff_pay to authenticated;

-- Keep a private copy of the old pay columns before they are emptied (staff are readable by the whole team)
create table if not exists payroll_engine.legacy_staff_pay as
  select id as staff_id, user_id as owner_id, salary_type, fixed_amount, basic_salary, commission_percentage, commission_rate,
         leave_allowance, now() as copied_at
    from public.staff where false;
insert into payroll_engine.legacy_staff_pay (staff_id, owner_id, salary_type, fixed_amount, basic_salary, commission_percentage, commission_rate, leave_allowance, copied_at)
select s.id, s.user_id, s.salary_type, s.fixed_amount, s.basic_salary, s.commission_percentage, s.commission_rate, s.leave_allowance, now()
  from public.staff s
 where not exists (select 1 from payroll_engine.legacy_staff_pay l where l.staff_id = s.id);

insert into public.staff_pay (staff_id, owner_id, pay_type, base_rate, service_commission_pct, leave_allowance)
select s.id, s.user_id,
       case when s.salary_type = 'commission' then 'commission' else 'monthly' end,
       case when s.salary_type = 'commission' then 0 else coalesce(nullif(s.fixed_amount, 0), nullif(s.basic_salary, 0), 0) end,
       case when s.salary_type in ('commission', 'both') then least(coalesce(nullif(s.commission_percentage, 0), nullif(s.commission_rate, 0), 0), 100) else 0 end,
       s.leave_allowance
  from public.staff s
 where not exists (select 1 from public.staff_pay p where p.staff_id = s.id)
   and (s.salary_type is not null or coalesce(s.fixed_amount, 0) <> 0 or coalesce(s.basic_salary, 0) <> 0
        or coalesce(s.commission_percentage, 0) <> 0 or coalesce(s.commission_rate, 0) <> 0 or s.leave_allowance is not null);

do $$
declare n int;
begin
  select count(*) into n from public.staff s
   where (coalesce(s.fixed_amount, 0) <> 0 or coalesce(s.commission_percentage, 0) <> 0 or coalesce(s.basic_salary, 0) <> 0)
     and not exists (select 1 from public.staff_pay p where p.staff_id = s.id);
  if n > 0 then raise exception 'PAY_COPY_INCOMPLETE: % staff', n; end if;
end $$;
set constraints all immediate;

-- From now on pay is never kept on the staff row. Anything still written there (an older screen, the staff import)
-- moves into staff_pay if the person may set pay, and is dropped otherwise.
alter table public.staff alter column salary_type drop default;
alter table public.staff alter column fixed_amount drop default;
alter table public.staff alter column basic_salary drop default;
alter table public.staff alter column commission_percentage drop default;
alter table public.staff alter column leave_allowance drop default;

create or replace function payroll_engine.staff_pay_capture()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_base numeric; v_pct numeric;
begin
  v_base := coalesce(nullif(new.fixed_amount, 0), nullif(new.basic_salary, 0));
  v_pct := coalesce(nullif(new.commission_percentage, 0), nullif(new.commission_rate, 0));
  if (v_base is not null or v_pct is not null or new.leave_allowance is not null or new.salary_type in ('commission', 'both'))
     and public.ap_can(new.user_id, 'payroll_comp') then
    insert into staff_pay as p (staff_id, owner_id, pay_type, base_rate, service_commission_pct, leave_allowance, updated_by)
    values (new.id, new.user_id,
            case when new.salary_type = 'commission' then 'commission' else 'monthly' end,
            case when new.salary_type = 'commission' then 0 else coalesce(v_base, 0) end,
            case when new.salary_type in ('commission', 'both') then least(coalesce(v_pct, 0), 100) else 0 end,
            new.leave_allowance, auth.uid())
    on conflict (staff_id) do update set
      pay_type = case when new.salary_type = 'commission' then 'commission'
                      when new.salary_type in ('fixed', 'both') and p.pay_type = 'commission' then 'monthly' else p.pay_type end,
      base_rate = case when new.salary_type = 'commission' then p.base_rate when v_base is not null then v_base else p.base_rate end,
      service_commission_pct = case when v_pct is not null and new.salary_type in ('commission', 'both') then least(v_pct, 100) else p.service_commission_pct end,
      leave_allowance = coalesce(new.leave_allowance, p.leave_allowance),
      updated_at = now(), updated_by = auth.uid();
  end if;
  new.salary_type := null; new.fixed_amount := null; new.basic_salary := null;
  new.commission_percentage := null; new.commission_rate := 0; new.leave_allowance := null;
  return new;
end $$;
drop trigger if exists staff_pay_capture on public.staff;
create trigger staff_pay_capture before insert or update on public.staff
  for each row execute function payroll_engine.staff_pay_capture();

-- empty the old columns (the values are now in staff_pay and in the private copy above)
update public.staff set salary_type = null
 where salary_type is not null or fixed_amount is not null or basic_salary is not null
    or commission_percentage is not null or commission_rate <> 0 or leave_allowance is not null;
set constraints all immediate;


-- ─── Commission rules ────────────────────────────────────────────────────────────────────────
create table if not exists public.commission_rules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  applies_to text not null check (applies_to in ('service', 'product')),
  service_id uuid references public.services(id) on delete cascade,
  item_id uuid references public.inventory_items(id) on delete cascade,
  staff_id uuid references public.staff(id) on delete cascade,
  rate_type text not null check (rate_type in ('percent', 'fixed')),
  rate numeric(12,2) not null check (rate >= 0 and (rate_type = 'fixed' or rate <= 100)),
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check ((applies_to = 'service' and service_id is not null and item_id is null) or (applies_to = 'product' and item_id is not null and service_id is null))
);
create unique index if not exists commission_rules_one on public.commission_rules
  (owner_id, applies_to, coalesce(service_id, item_id), coalesce(staff_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.commission_rules enable row level security;
drop policy if exists "Commission rules: read" on public.commission_rules;
create policy "Commission rules: read" on public.commission_rules for select to authenticated
  using (public.ap_can(owner_id, 'payroll') or public.ap_can(owner_id, 'payroll_commission'));
revoke all on public.commission_rules from anon;
revoke insert, update, delete, truncate on public.commission_rules from authenticated;
grant select on public.commission_rules to authenticated;

-- ─── Time clock ──────────────────────────────────────────────────────────────────────────────
create table if not exists public.time_entries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  staff_id uuid not null references public.staff(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  business_date date not null,
  clock_in timestamptz not null,
  clock_out timestamptz,
  breaks jsonb not null default '[]'::jsonb check (jsonb_typeof(breaks) = 'array'),
  break_minutes integer not null default 0 check (break_minutes >= 0),
  source text not null default 'clock' check (source in ('clock', 'correction')),
  note text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_by uuid,
  updated_at timestamptz,
  check (clock_out is null or (clock_out > clock_in and clock_out - clock_in <= interval '24 hours'))
);
create unique index if not exists time_entries_one_open on public.time_entries (staff_id) where clock_out is null;
create index if not exists time_entries_day on public.time_entries (owner_id, business_date);
create index if not exists time_entries_staff_day on public.time_entries (staff_id, business_date);

-- daily status (present, half day, absent, leave, holiday) stays in attendance; it gains paid/unpaid leave and who changed it
alter table public.attendance add column if not exists leave_kind text check (leave_kind is null or leave_kind in ('paid', 'unpaid'));
alter table public.attendance add column if not exists source text not null default 'manual';
alter table public.attendance add column if not exists updated_by uuid;
alter table public.attendance add column if not exists updated_at timestamptz;
create index if not exists attendance_staff_date on public.attendance (staff_id, date);

create table if not exists public.attendance_corrections (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  staff_id uuid not null references public.staff(id) on delete cascade,
  business_date date not null,
  kind text not null check (kind in ('edit_entry', 'add_entry', 'delete_entry', 'status')),
  entry_id uuid references public.time_entries(id) on delete set null,
  original jsonb,
  proposed jsonb not null default '{}'::jsonb,
  reason text not null check (length(btrim(reason)) between 3 and 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_by uuid default auth.uid(),
  requested_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text
);
create index if not exists attendance_corrections_owner on public.attendance_corrections (owner_id, status, business_date);

-- reads follow the attendance permission and location limits; every change goes through the functions below
alter table public.time_entries enable row level security;
alter table public.attendance_corrections enable row level security;
drop policy if exists "Time: read" on public.time_entries;
create policy "Time: read" on public.time_entries for select to authenticated
  using (public.ap_can(owner_id, 'attendance') and public.ap_staff_ok(staff_id));
drop policy if exists "Corrections: read" on public.attendance_corrections;
create policy "Corrections: read" on public.attendance_corrections for select to authenticated
  using (public.ap_can(owner_id, 'attendance') and public.ap_staff_ok(staff_id));
revoke all on public.time_entries, public.attendance_corrections from anon;
revoke insert, update, delete, truncate on public.time_entries, public.attendance_corrections from authenticated;
grant select on public.time_entries, public.attendance_corrections to authenticated;

-- attendance: anyone on the team could change it with a direct call; now only through att_mark / corrections
drop policy if exists attendance_select on public.attendance;
drop policy if exists attendance_insert on public.attendance;
drop policy if exists attendance_update on public.attendance;
drop policy if exists attendance_delete on public.attendance;
drop policy if exists "Attendance: read" on public.attendance;
create policy "Attendance: read" on public.attendance for select to authenticated
  using (public.ap_can(owner_id, 'attendance') and public.ap_staff_ok(staff_id));
revoke all on public.attendance from anon;
revoke insert, update, delete, truncate on public.attendance from authenticated;
grant select on public.attendance to authenticated;

-- ─── Pay runs ────────────────────────────────────────────────────────────────────────────────
create table if not exists public.payroll_runs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  period_start date not null,
  period_end date not null,
  frequency text not null check (frequency in ('monthly', 'semi_monthly', 'biweekly', 'weekly')),
  branch_id uuid references public.branches(id) on delete restrict,
  status text not null default 'draft' check (status in ('draft', 'approved', 'paid')),
  source text not null default 'engine' check (source in ('engine', 'legacy')),
  generated_at timestamptz not null default now(),
  generated_by uuid,
  approved_at timestamptz,
  approved_by uuid,
  note text,
  check (period_end >= period_start and period_end - period_start <= 31)
);
create unique index if not exists payroll_runs_one on public.payroll_runs
  (owner_id, period_start, period_end, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid));

create table if not exists public.payroll_items (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.payroll_runs(id) on delete cascade,
  owner_id uuid not null,
  staff_id uuid references public.staff(id) on delete set null,
  staff_name text not null,
  period_start date not null,
  period_end date not null,
  pay_type text not null,
  base_rate numeric(12,2) not null default 0,
  basis_days integer, employed_days integer, worked_days numeric(6,1), worked_minutes integer, overtime_minutes integer,
  late_minutes integer, late_days integer, absent_days numeric(6,1), leave_paid_days numeric(6,1), leave_unpaid_days numeric(6,1), missing_punches integer,
  base_pay numeric(12,2) not null default 0,
  attendance_deduction numeric(12,2) not null default 0,
  overtime_pay numeric(12,2) not null default 0,
  service_revenue numeric(12,2) not null default 0,
  product_revenue numeric(12,2) not null default 0,
  service_commission numeric(12,2) not null default 0,
  product_commission numeric(12,2) not null default 0,
  commission_clawback numeric(12,2) not null default 0,
  target_bonus numeric(12,2) not null default 0,
  bonuses numeric(12,2) not null default 0,
  allowances numeric(12,2) not null default 0,
  deductions numeric(12,2) not null default 0,
  advances numeric(12,2) not null default 0,
  tips numeric(12,2) not null default 0,
  earnings numeric(12,2) not null default 0,     -- base + overtime + commission (after clawback) + target bonus + bonuses + allowances
  net_pay numeric(12,2) not null default 0,      -- earnings − deductions − advances (+ tips when tips are paid through payroll)
  status text not null default 'draft' check (status in ('draft', 'approved', 'paid')),
  paid_on date, paid_method text, paid_reference text, paid_by uuid, paid_at timestamptz,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create unique index if not exists payroll_items_one on public.payroll_items (staff_id, period_start, period_end);
create index if not exists payroll_items_run on public.payroll_items (run_id);
create index if not exists payroll_items_owner_period on public.payroll_items (owner_id, period_start, period_end);

create table if not exists public.payroll_lines (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.payroll_items(id) on delete cascade,
  owner_id uuid not null,
  kind text not null check (kind in ('service', 'product', 'clawback')),
  walk_in_id uuid,
  appointment_id uuid,
  business_date date,
  description text,
  base numeric(12,2) not null default 0,
  rate_type text, rate numeric(12,2), rule text,
  amount numeric(12,2) not null default 0
);
create index if not exists payroll_lines_item on public.payroll_lines (item_id);
create index if not exists payroll_lines_walk_in on public.payroll_lines (walk_in_id) where walk_in_id is not null;

create table if not exists public.payroll_adjustments (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  staff_id uuid not null references public.staff(id) on delete cascade,
  kind text not null check (kind in ('bonus', 'allowance', 'deduction', 'advance')),
  amount numeric(12,2) not null check (amount > 0),
  effective_date date not null,
  note text not null check (length(btrim(note)) between 2 and 300),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  item_id uuid references public.payroll_items(id) on delete set null,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text
);
create index if not exists payroll_adjustments_owner on public.payroll_adjustments (owner_id, staff_id, effective_date);

-- who may see a run's people: everyone with payroll access; people limited to locations only see runs for those locations
create or replace function public.ap_run_ok(p_run uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from payroll_runs r where r.id = p_run
                    and (public.my_branch_ids() is null or r.branch_id = any (public.my_branch_ids())))
$$;

alter table public.payroll_runs enable row level security;
alter table public.payroll_items enable row level security;
alter table public.payroll_lines enable row level security;
alter table public.payroll_adjustments enable row level security;
drop policy if exists "Runs: read" on public.payroll_runs;
create policy "Runs: read" on public.payroll_runs for select to authenticated
  using (public.ap_can(owner_id, 'payroll') and public.ap_run_ok(id));
drop policy if exists "Items: read" on public.payroll_items;
create policy "Items: read" on public.payroll_items for select to authenticated
  using (public.ap_can(owner_id, 'payroll') and public.ap_run_ok(run_id));
drop policy if exists "Lines: read" on public.payroll_lines;
create policy "Lines: read" on public.payroll_lines for select to authenticated
  using (public.ap_can(owner_id, 'payroll') and exists (select 1 from payroll_items i where i.id = item_id and public.ap_run_ok(i.run_id)));
drop policy if exists "Adjustments: read" on public.payroll_adjustments;
create policy "Adjustments: read" on public.payroll_adjustments for select to authenticated
  using (public.ap_can(owner_id, 'payroll') and public.ap_staff_ok(staff_id)
         and (public.my_branch_ids() is null or exists (select 1 from staff s where s.id = staff_id and s.branch_ids && public.my_branch_ids())));
revoke all on public.payroll_runs, public.payroll_items, public.payroll_lines, public.payroll_adjustments from anon;
revoke insert, update, delete, truncate on public.payroll_runs, public.payroll_items, public.payroll_lines, public.payroll_adjustments from authenticated;
grant select on public.payroll_runs, public.payroll_items, public.payroll_lines, public.payroll_adjustments to authenticated;

-- the old table: read-only from now on (kept as the original record of past months)
drop policy if exists payroll_insert on public.payroll_entries;
drop policy if exists payroll_update on public.payroll_entries;
drop policy if exists payroll_select on public.payroll_entries;
drop policy if exists "Module access" on public.payroll_entries;
drop policy if exists "Payroll (legacy): read" on public.payroll_entries;
create policy "Payroll (legacy): read" on public.payroll_entries for select to authenticated using (public.ap_can(user_id, 'payroll'));
revoke insert, update, delete, truncate on public.payroll_entries from anon, authenticated;

-- copy the months made with the old Payroll page into pay runs, unchanged
insert into public.payroll_runs (owner_id, period_start, period_end, frequency, status, source, generated_at, approved_at, note)
select pe.user_id, pe.month, (pe.month + interval '1 month - 1 day')::date, 'monthly',
       case when bool_and(pe.is_paid) then 'paid' else 'approved' end, 'legacy', min(pe.created_at), min(pe.created_at),
       'Made with the earlier Payroll page'
  from public.payroll_entries pe
 where not exists (select 1 from public.payroll_runs r where r.owner_id = pe.user_id and r.period_start = pe.month and r.branch_id is null)
 group by pe.user_id, pe.month;

insert into public.payroll_items (run_id, owner_id, staff_id, staff_name, period_start, period_end, pay_type, base_rate,
       basis_days, worked_days, base_pay, attendance_deduction, service_revenue, service_commission, tips, earnings, net_pay,
       status, paid_on, paid_method, paid_at, detail, created_at)
select r.id, pe.user_id, pe.staff_id, coalesce(s.name, 'Former staff'), pe.month, r.period_end,
       case when coalesce(pe.fixed_salary, 0) = 0 and coalesce(pe.commission_earned, 0) > 0 then 'commission' else 'monthly' end,
       coalesce(pe.fixed_salary, 0) + coalesce(pe.attendance_deduction, 0),
       pe.attendance_working_days, pe.attendance_present_days,
       coalesce(pe.fixed_salary, 0), coalesce(pe.attendance_deduction, 0), coalesce(pe.revenue_generated, 0), coalesce(pe.commission_earned, 0),
       coalesce(pe.tips, 0), coalesce(pe.fixed_salary, 0) + coalesce(pe.commission_earned, 0), coalesce(pe.total_payable, 0),
       case when pe.is_paid then 'paid' else 'approved' end, pe.paid_date, pe.paid_method,
       case when pe.is_paid then coalesce(pe.paid_date::timestamptz, pe.created_at) end,
       jsonb_strip_nulls(jsonb_build_object('legacy', true, 'notes', pe.notes, 'attendance', pe.attendance_detail, 'prorata', pe.prorata_detail,
                                            'deduction_breakdown', pe.deduction_breakdown)),
       pe.created_at
  from public.payroll_entries pe
  join public.payroll_runs r on r.owner_id = pe.user_id and r.period_start = pe.month and r.branch_id is null and r.source = 'legacy'
  left join public.staff s on s.id = pe.staff_id
 where not exists (select 1 from public.payroll_items i where i.staff_id = pe.staff_id and i.period_start = pe.month);

-- ═══ Periods ═══════════════════════════════════════════════════════════════════════════════════
-- The pay period that contains a date, for the salon's frequency. Weekly and two-weekly periods count from an anchor
-- date (a Monday by default) so they never drift.
create or replace function payroll_engine.period_of(p_owner uuid, p_date date, out period_start date, out period_end date, out frequency text)
language plpgsql stable security definer set search_path = public as $$
declare pol jsonb := payroll_engine.pay_pol(p_owner); v_anchor date; v_len int;
begin
  frequency := pol ->> 'frequency';
  if frequency = 'monthly' then
    period_start := date_trunc('month', p_date)::date; period_end := (period_start + interval '1 month - 1 day')::date;
  elsif frequency = 'semi_monthly' then
    if extract(day from p_date) <= 15 then period_start := date_trunc('month', p_date)::date; period_end := period_start + 14;
    else period_start := date_trunc('month', p_date)::date + 15; period_end := (date_trunc('month', p_date) + interval '1 month - 1 day')::date; end if;
  else
    v_anchor := (pol ->> 'anchor')::date; v_len := case when frequency = 'weekly' then 7 else 14 end;
    period_start := v_anchor + (floor((p_date - v_anchor)::numeric / v_len) * v_len)::int;
    period_end := period_start + v_len - 1;
  end if;
end $$;

-- salary for one period: a monthly salary is per month; shorter periods get their share of a year's pay
create or replace function payroll_engine.period_factor(p_freq text)
returns numeric language sql immutable as $$
  select case p_freq when 'monthly' then 1 when 'semi_monthly' then 0.5 when 'biweekly' then 12 / 26.0 when 'weekly' then 12 / 52.0 else 1 end
$$;

-- a finalised (approved or paid) pay period locks that person's attendance and adjustments
create or replace function payroll_engine.locked(p_staff uuid, p_date date)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from payroll_items i join payroll_runs r on r.id = i.run_id
                  where i.staff_id = p_staff and p_date between i.period_start and i.period_end and r.status in ('approved', 'paid'))
$$;

-- ═══ One row per day for one person: schedule, status, time worked, late / early / overtime ════════
create or replace function payroll_engine.days(p_owner uuid, p_staff uuid, p_d0 date, p_d1 date)
returns table (d date, basis boolean, has_sched boolean, ws int, we int, sched_min int, status text, leave_kind text, note text,
               entries int, open_entries int, worked_min int, first_in int, last_out int, late_min int, early_min int, ot_min int)
language sql stable security definer set search_path = public as $$
  with ap as (select payroll_engine.att_pol(p_owner) a, payroll_engine.pay_pol(p_owner) p),
  tz as (select coalesce(salon_timezone, 'UTC') tz from profiles where id = p_owner),
  hs as (select exists (select 1 from staff_hours h where h.staff_id = p_staff) has),
  st as (select coalesce(cardinality(s.branch_ids), 0) nb, s.branch_ids from staff s where s.id = p_staff),
  owd as (select coalesce(array_agg(distinct b.weekday::int), '{}'::int[]) wd from business_hours b
           where b.owner_id = p_owner and b.is_open is not false
             and (b.branch_id is null or (select nb from st) = 0 or b.branch_id = any (coalesce((select branch_ids from st), '{}'::uuid[])))),
  cal as (select g::date d from generate_series(p_d0, p_d1, interval '1 day') g),
  sh as (select distinct on (c.d) c.d, public.tmin(h.starts) ws,
                case when public.tmin(h.ends) <= public.tmin(h.starts) then public.tmin(h.ends) + 1440 else public.tmin(h.ends) end we
           from cal c join staff_hours h on h.staff_id = p_staff and h.weekday = extract(dow from c.d)::int
          order by c.d, h.starts),
  e as (select t.business_date d, count(*)::int n, (count(*) filter (where t.clock_out is null))::int open_n,
               coalesce(sum(greatest(0, extract(epoch from t.clock_out - t.clock_in) / 60 - t.break_minutes)) filter (where t.clock_out is not null), 0)::int worked,
               min(extract(epoch from (t.clock_in at time zone (select tz from tz)) - t.business_date::timestamp) / 60)::int fin,
               max(extract(epoch from (t.clock_out at time zone (select tz from tz)) - t.business_date::timestamp) / 60)::int lout
          from time_entries t where t.staff_id = p_staff and t.business_date between p_d0 and p_d1 group by 1),
  b as (
    select c.d,
           case when (select p from ap) ->> 'day_basis' = 'calendar_days' then true
                when (select has from hs) then sh.d is not null
                when cardinality((select wd from owd)) > 0 then extract(dow from c.d)::int = any (coalesce((select wd from owd), '{}'::int[]))
                else extract(dow from c.d)::int between 1 and 6 end basis,
           (select has from hs) has_sched, sh.ws, sh.we,
           a.status a_status, a.leave_kind, a.notes, coalesce(e.n, 0) n, coalesce(e.open_n, 0) open_n, coalesce(e.worked, 0) worked, e.fin, e.lout
      from cal c left join sh on sh.d = c.d left join e on e.d = c.d
      left join attendance a on a.staff_id = p_staff and a.date = c.d)
  select b.d, b.basis, b.has_sched, b.ws, b.we,
         case when not b.basis then 0 when b.ws is not null then b.we - b.ws else round(((select a from ap) ->> 'day_hours')::numeric * 60)::int end,
         coalesce(b.a_status, case when b.n > 0 then 'present' end),
         b.leave_kind, b.notes, b.n, b.open_n, b.worked, b.fin, b.lout,
         case when b.ws is not null and b.fin is not null and b.fin > b.ws + ((select a from ap) ->> 'late_grace')::int then b.fin - b.ws else 0 end,
         case when b.we is not null and b.n > 0 and b.open_n = 0 and b.lout is not null and b.lout < b.we - ((select a from ap) ->> 'early_grace')::int
              then b.we - b.lout else 0 end,
         case when b.worked > 0 then
           case when b.worked - (case when not b.basis then 0 when b.ws is not null then b.we - b.ws else round(((select a from ap) ->> 'day_hours')::numeric * 60)::int end)
                     >= greatest(((select a from ap) ->> 'overtime_min')::int, 1)
                then b.worked - (case when not b.basis then 0 when b.ws is not null then b.we - b.ws else round(((select a from ap) ->> 'day_hours')::numeric * 60)::int end)
                else 0 end
         else 0 end
    from b order by b.d
$$;

-- ═══ Commission: every paid sale of the period, with the rule that priced it ═════════════════════
-- Sales count on their business date and only when paid. The base is the line's share of the sale after discounts
-- and loyalty points (or before, if the salon pays on list price); products can pay on profit (price − cost).
-- The most specific rule wins: this person + this service/product, then this service/product for everyone, then the
-- person's own rate (service rate can be tiered). Refunds of sales already paid in an earlier run come back as clawback.
create or replace function payroll_engine.commission(p_owner uuid, p_staff uuid, p_d0 date, p_d1 date, p_exclude_run uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  pol jsonb := payroll_engine.pay_pol(p_owner);
  pay staff_pay%rowtype;
  v_lines jsonb; v_t numeric; v_pct numeric; v_total numeric; v_tiers jsonb; v_rev numeric; v_bonus numeric; v_claw jsonb;
begin
  select * into pay from staff_pay where staff_id = p_staff;
  with w as (
    select w.id, w.business_date d, w.discount_amount, w.loyalty_redeemed, w.service_id, w.service_total,
           case when coalesce(nullif(w.subtotal, 0), coalesce(w.service_total, 0) + coalesce(w.product_total, 0)) > 0
                then greatest(0, 1 - (coalesce(w.discount_amount, 0) + coalesce(w.loyalty_redeemed, 0))
                                     / coalesce(nullif(w.subtotal, 0), coalesce(w.service_total, 0) + coalesce(w.product_total, 0)))
                else 0 end f
      from walk_ins w
     where w.user_id = p_owner and w.staff_id = p_staff and w.payment_status = 'paid' and w.business_date between p_d0 and p_d1),
  raw as (
    select 'service'::text kind, w.id walk_in_id, null::uuid appointment_id, w.d, s.service_id ref, coalesce(s.service_name, sv.name, 'Service') descr,
           1::numeric qty, coalesce(s.price, 0) gross, round(coalesce(s.price, 0) * w.f, 2) net, 0::numeric cost
      from w join walk_in_services s on s.walk_in_id = w.id left join services sv on sv.id = s.service_id
    union all
    select 'service', w.id, null, w.d, w.service_id, coalesce(sv.name, 'Service'), 1, coalesce(w.service_total, 0), round(coalesce(w.service_total, 0) * w.f, 2), 0
      from w left join services sv on sv.id = w.service_id
     where coalesce(w.service_total, 0) > 0 and not exists (select 1 from walk_in_services s where s.walk_in_id = w.id)
    union all
    select 'product', w.id, null, w.d, p.item_id, coalesce(p.name, 'Product'), coalesce(p.quantity, 1), coalesce(p.total, 0), round(coalesce(p.total, 0) * w.f, 2),
           coalesce(p.unit_cost, 0) * coalesce(p.quantity, 1)
      from w join walk_in_products p on p.walk_in_id = w.id
    union all
    -- appointments paid without a checkout sale (same rule as the sales reports)
    select 'service', null, a.id, a.business_date, a.service_id, coalesce(sv.name, 'Appointment'), 1, coalesce(a.total_amount, 0),
           greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0), 0
      from appointments a left join services sv on sv.id = a.service_id
     where a.user_id = p_owner and a.staff_id = p_staff and a.payment_status = 'paid' and coalesce(a.status, '') <> 'cancelled'
       and a.business_date between p_d0 and p_d1
       and not exists (select 1 from walk_ins x where x.appointment_id = a.id)
       and not exists (select 1 from walk_ins x where x.user_id = p_owner and x.appointment_id is null
                         and public.phone_key(x.client_phone) = public.phone_key(a.client_phone) and x.business_date = a.business_date)),
  based as (
    select r.*,
           case when r.kind = 'product' and pol ->> 'product_base' = 'margin'
                then greatest(0, (case when pol ->> 'commission_base' = 'before_discount' then r.gross else r.net end) - r.cost)
                else case when pol ->> 'commission_base' = 'before_discount' then r.gross else r.net end end base
      from raw r),
  ruled as (
    select b.*, cr.id rule_id, cr.rate_type, cr.rate, case when cr.staff_id is not null then 'person + item' when cr.id is not null then 'item' end rule_scope
      from based b
      left join lateral (select c.* from commission_rules c
                          where c.owner_id = p_owner and c.active and c.applies_to = b.kind and coalesce(c.service_id, c.item_id) = b.ref
                            and (c.staff_id = p_staff or c.staff_id is null)
                          order by (c.staff_id is null) limit 1) cr on true)
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'walk_in_id', walk_in_id, 'appointment_id', appointment_id, 'd', d, 'ref', ref,
                                               'description', descr, 'qty', qty, 'gross', gross, 'net', net, 'base', round(base, 2),
                                               'rule_id', rule_id, 'rate_type', rate_type, 'rate', rate, 'rule', rule_scope) order by d, kind), '[]'::jsonb)
    into v_lines from ruled;

  -- the person's own service rate: tiers (or one flat rate), measured on the service sales that use it
  v_tiers := case when jsonb_array_length(coalesce(pay.service_tiers, '[]'::jsonb)) > 0 then pay.service_tiers
                  else jsonb_build_array(jsonb_build_object('from', 0, 'pct', coalesce(pay.service_commission_pct, 0))) end;
  select coalesce(sum((l ->> 'base')::numeric), 0) into v_t from jsonb_array_elements(v_lines) l
   where l ->> 'kind' = 'service' and l ->> 'rule_id' is null;
  select coalesce((select (t ->> 'pct')::numeric from jsonb_array_elements(v_tiers) t
                    where coalesce((t ->> 'from')::numeric, 0) <= v_t order by coalesce((t ->> 'from')::numeric, 0) desc limit 1), 0) into v_pct;
  if coalesce(pay.tier_mode, 'whole') = 'bracket' and jsonb_array_length(v_tiers) > 1 then
    select coalesce(sum(greatest(0, least(v_t, coalesce(nf, v_t)) - f) * p / 100), 0) into v_total
      from (select coalesce((t ->> 'from')::numeric, 0) f, coalesce((t ->> 'pct')::numeric, 0) p,
                   lead(coalesce((t ->> 'from')::numeric, 0)) over (order by coalesce((t ->> 'from')::numeric, 0)) nf
              from jsonb_array_elements(v_tiers) t) x;
  else
    v_total := v_t * v_pct / 100;
  end if;

  select coalesce(jsonb_agg(l || jsonb_build_object('amount',
           round(case
             when l ->> 'rule_id' is not null and l ->> 'rate_type' = 'fixed' then (l ->> 'rate')::numeric * (l ->> 'qty')::numeric
             when l ->> 'rule_id' is not null then (l ->> 'base')::numeric * (l ->> 'rate')::numeric / 100
             when l ->> 'kind' = 'product' then (l ->> 'base')::numeric * coalesce(pay.product_commission_pct, 0) / 100
             when v_t > 0 then (l ->> 'base')::numeric * v_total / v_t
             else 0 end, 2),
           'rate_type', coalesce(l ->> 'rate_type', 'percent'),
           'rate', coalesce((l ->> 'rate')::numeric, case when l ->> 'kind' = 'product' then coalesce(pay.product_commission_pct, 0)
                                                          when v_t > 0 then round(v_total / v_t * 100, 2) else 0 end),
           'rule', coalesce(l ->> 'rule', case when l ->> 'kind' = 'product' then 'product rate' else 'own rate' end))), '[]'::jsonb)
    into v_lines from jsonb_array_elements(v_lines) l;

  -- refunds of sales that were paid out in an earlier run
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'clawback', 'walk_in_id', x.walk_in_id, 'd', x.refund_d,
           'description', 'Refund of a sale paid on ' || to_char(x.sale_d, 'DD Mon YYYY'), 'base', 0, 'amount', -x.amt, 'rule', 'refund')), '[]'::jsonb)
    into v_claw
    from (select pl.walk_in_id, w.refund_business_date refund_d, w.business_date sale_d, sum(pl.amount) amt
            from payroll_lines pl join payroll_items i on i.id = pl.item_id join walk_ins w on w.id = pl.walk_in_id
           where i.staff_id = p_staff and pl.kind in ('service', 'product') and i.period_end < p_d0
             and (p_exclude_run is null or i.run_id <> p_exclude_run)
             and w.payment_status = 'refunded' and w.refund_business_date between p_d0 and p_d1
             and not exists (select 1 from payroll_lines c join payroll_items ci on ci.id = c.item_id
                              where c.kind = 'clawback' and c.walk_in_id = pl.walk_in_id and ci.staff_id = p_staff
                                and (p_exclude_run is null or ci.run_id <> p_exclude_run))
           group by 1, 2, 3 having sum(pl.amount) <> 0) x;

  select coalesce(sum((l ->> 'net')::numeric), 0) into v_rev from jsonb_array_elements(v_lines) l;
  select coalesce(max((t ->> 'bonus')::numeric), 0) into v_bonus from jsonb_array_elements(coalesce(pay.targets, '[]'::jsonb)) t
   where coalesce((t ->> 'revenue')::numeric, 0) > 0 and v_rev >= (t ->> 'revenue')::numeric;

  return jsonb_build_object(
    'lines', v_lines || v_claw,
    'service_revenue', (select coalesce(sum((l ->> 'net')::numeric), 0) from jsonb_array_elements(v_lines) l where l ->> 'kind' = 'service'),
    'product_revenue', (select coalesce(sum((l ->> 'net')::numeric), 0) from jsonb_array_elements(v_lines) l where l ->> 'kind' = 'product'),
    'service_commission', (select coalesce(sum((l ->> 'amount')::numeric), 0) from jsonb_array_elements(v_lines) l where l ->> 'kind' = 'service'),
    'product_commission', (select coalesce(sum((l ->> 'amount')::numeric), 0) from jsonb_array_elements(v_lines) l where l ->> 'kind' = 'product'),
    'clawback', (select coalesce(sum((l ->> 'amount')::numeric), 0) from jsonb_array_elements(v_claw) l),
    'own_rate_sales', round(v_t, 2), 'own_rate_pct', v_pct, 'tier_mode', coalesce(pay.tier_mode, 'whole'), 'tiered', jsonb_array_length(v_tiers) > 1,
    'target_revenue', round(v_rev, 2), 'target_bonus', v_bonus);
end $$;

-- ═══ Pay for one person and one period ══════════════════════════════════════════════════════════
-- Monthly salary: the period's salary ÷ working days is a day's pay; days before joining are not paid; absences,
--   unpaid leave and (optionally) late minutes are deducted by the pay rules. Same rules as the earlier Payroll page.
-- Day rate: paid per day worked (half day = ½), plus paid leave and holidays.
-- Hourly: paid for clocked time (a day marked present without clocking counts its scheduled hours), plus paid leave.
-- Overtime (if the person is eligible): minutes beyond the day's schedule, at their overtime rate or the hourly
--   equivalent × the salon's multiplier. Commission from the engine above; adjustments only once approved.
create or replace function payroll_engine.calc(p_owner uuid, p_staff uuid, p_d0 date, p_d1 date, p_freq text, p_exclude_run uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  pol jsonb := payroll_engine.pay_pol(p_owner);
  pay staff_pay%rowtype; s staff%rowtype;
  r record; com jsonb;
  v_today date := public.business_date_at(p_owner, null, now());
  v_type text; v_rate numeric;
  v_basis int := 0; v_employed int := 0; v_deducted numeric := 0; v_unpaid_leave numeric := 0; v_paid_leave numeric := 0;
  v_absent numeric := 0; v_worked_days numeric := 0; v_worked_min int := 0; v_ot_min int := 0; v_late_min int := 0; v_late_days int := 0;
  v_missing int := 0; v_paid_days numeric := 0; v_paid_min numeric := 0; v_late_ded numeric := 0; v_ot_pay numeric := 0;
  v_leave_used int; v_typ_min numeric; v_day_rate numeric := 0; v_min_rate numeric; v_earned numeric := 0; v_base_pay numeric := 0;
  v_att_ded numeric := 0; v_counts jsonb := '{"present":0,"half_day":0,"absent":0,"leave":0,"holiday":0,"unmarked":0}'::jsonb;
  v_status text; v_leave_paid boolean; v_mult numeric := (pol ->> 'overtime_multiplier')::numeric;
  v_bon numeric; v_allow numeric; v_ded numeric; v_adv numeric; v_adj jsonb; v_tips numeric; v_earnings numeric; v_net numeric;
begin
  select * into s from staff where id = p_staff and user_id = p_owner;
  if s.id is null then return null; end if;
  select * into pay from staff_pay where staff_id = p_staff;
  v_type := coalesce(pay.pay_type, 'commission');
  v_rate := coalesce(pay.base_rate, 0);

  select count(*) into v_leave_used from attendance a
   where a.staff_id = p_staff and a.status = 'leave' and a.leave_kind is null
     and a.date >= date_trunc('year', p_d0)::date and a.date < p_d0;
  select coalesce(avg(x.sched_min) filter (where x.basis and x.sched_min > 0), (payroll_engine.att_pol(p_owner) ->> 'day_hours')::numeric * 60)
    into v_typ_min from payroll_engine.days(p_owner, p_staff, p_d0, p_d1) x;

  for r in select * from payroll_engine.days(p_owner, p_staff, p_d0, p_d1) loop
    if r.basis then v_basis := v_basis + 1; end if;
    continue when s.joining_date is not null and r.d < s.joining_date;
    if r.basis then v_employed := v_employed + 1; end if;
    v_status := case when r.status is not null then r.status when r.basis and r.d < v_today then 'unmarked' end;
    v_worked_min := v_worked_min + r.worked_min;
    v_ot_min := v_ot_min + r.ot_min;
    if r.late_min > 0 then v_late_min := v_late_min + r.late_min; v_late_days := v_late_days + 1; end if;
    if r.open_entries > 0 and r.d < v_today then v_missing := v_missing + 1; end if;
    if v_status is not null and v_status <> 'late' then
      v_counts := jsonb_set(v_counts, array[v_status], to_jsonb(coalesce((v_counts ->> v_status)::int, 0) + 1));
    elsif v_status = 'late' then
      v_counts := jsonb_set(v_counts, '{present}', to_jsonb((v_counts ->> 'present')::int + 1));
    end if;
    v_min_rate := null;
    -- leave: an explicit paid / unpaid choice on the day wins, otherwise the pay rule (allowance counts through the year)
    v_leave_paid := null;
    if v_status = 'leave' then
      v_leave_paid := case when r.leave_kind = 'paid' then true when r.leave_kind = 'unpaid' then false
                           when pol ->> 'leave' = 'paid' then true when pol ->> 'leave' = 'unpaid' then false
                           else (v_leave_used + 1) <= coalesce(pay.leave_allowance, 0) end;
      if r.leave_kind is null and pol ->> 'leave' = 'allowance' then v_leave_used := v_leave_used + 1; end if;
      if v_leave_paid then v_paid_leave := v_paid_leave + 1; else v_unpaid_leave := v_unpaid_leave + 1; end if;
    end if;
    if v_status in ('present', 'late') then v_worked_days := v_worked_days + 1;
    elsif v_status = 'half_day' then v_worked_days := v_worked_days + 0.5;
    elsif v_status = 'absent' or (v_status = 'unmarked' and pol ->> 'unmarked' = 'absent') then v_absent := v_absent + 1; end if;

    if v_type = 'monthly' and r.basis then
      v_deducted := v_deducted + case
        when v_status = 'absent' and pol ->> 'absent' = 'deduct' then 1
        when v_status = 'half_day' and pol ->> 'half_day' = 'deduct_half' then 0.5
        when v_status = 'holiday' and pol ->> 'holiday' = 'unpaid' then 1
        when v_status = 'unmarked' and pol ->> 'unmarked' = 'absent' and pol ->> 'absent' = 'deduct' then 1
        when v_status = 'leave' and not v_leave_paid then 1
        else 0 end;
    elsif v_type = 'daily' then
      v_paid_days := v_paid_days + case
        when v_status in ('present', 'late') then 1 when v_status = 'half_day' then 0.5
        when v_status = 'leave' and v_leave_paid then 1
        when v_status = 'holiday' and pol ->> 'holiday' = 'paid' and r.basis then 1 else 0 end;
    elsif v_type = 'hourly' then
      v_paid_min := v_paid_min + case
        when r.entries > 0 then r.worked_min
        when v_status in ('present', 'late') then coalesce(nullif(r.sched_min, 0), v_typ_min)
        when v_status = 'half_day' then coalesce(nullif(r.sched_min, 0), v_typ_min) / 2
        when v_status = 'leave' and v_leave_paid then coalesce(nullif(r.sched_min, 0), v_typ_min)
        when v_status = 'holiday' and pol ->> 'holiday' = 'paid' and r.basis then coalesce(nullif(r.sched_min, 0), v_typ_min)
        else 0 end;
    end if;
  end loop;

  -- base pay
  if v_type = 'monthly' then
    v_day_rate := case when v_basis > 0 then v_rate * payroll_engine.period_factor(p_freq) / v_basis else 0 end;
    v_earned := v_day_rate * v_employed;
    if pol ->> 'late_deduct' = 'minutes' and v_typ_min > 0 then v_late_ded := v_late_min * v_day_rate / v_typ_min; end if;
    v_att_ded := least(v_earned, v_day_rate * v_deducted + v_late_ded);
    v_base_pay := v_earned - v_att_ded;
    v_min_rate := case when v_typ_min > 0 then v_day_rate / v_typ_min else 0 end;
  elsif v_type = 'daily' then
    v_day_rate := v_rate;
    v_earned := v_rate * v_paid_days;
    if pol ->> 'late_deduct' = 'minutes' and v_typ_min > 0 then v_late_ded := v_late_min * v_rate / v_typ_min; end if;
    v_att_ded := least(v_earned, v_late_ded);
    v_base_pay := v_earned - v_att_ded;
    v_min_rate := case when v_typ_min > 0 then v_rate / v_typ_min else 0 end;
  elsif v_type = 'hourly' then
    v_min_rate := v_rate / 60;
    -- overtime minutes are paid below at the overtime rate when the person is eligible
    v_base_pay := (v_paid_min - case when pay.overtime_eligible then least(v_ot_min, v_paid_min) else 0 end) * v_min_rate;
    v_earned := v_base_pay;
  end if;
  if coalesce(pay.overtime_eligible, false) and v_ot_min > 0 and v_type <> 'commission' then
    v_ot_pay := v_ot_min * coalesce(pay.overtime_rate / 60, coalesce(v_min_rate, 0) * v_mult);
  end if;

  com := payroll_engine.commission(p_owner, p_staff, p_d0, p_d1, p_exclude_run);

  -- approved adjustments dated in the period that are not already in another finished run
  select coalesce(sum(amount) filter (where kind = 'bonus'), 0), coalesce(sum(amount) filter (where kind = 'allowance'), 0),
         coalesce(sum(amount) filter (where kind = 'deduction'), 0), coalesce(sum(amount) filter (where kind = 'advance'), 0),
         coalesce(jsonb_agg(id), '[]'::jsonb)
    into v_bon, v_allow, v_ded, v_adv, v_adj
    from payroll_adjustments a
   where a.staff_id = p_staff and a.status = 'approved' and a.effective_date between p_d0 and p_d1
     and (a.item_id is null or exists (select 1 from payroll_items i where i.id = a.item_id and i.run_id is not distinct from p_exclude_run));

  select coalesce(sum(t.amount), 0) into v_tips
    from walk_in_tips t join walk_ins w on w.id = t.walk_in_id
   where t.owner_id = p_owner and t.staff_id = p_staff and w.payment_status = 'paid' and w.business_date between p_d0 and p_d1;

  v_earnings := round(v_base_pay, 2) + round(v_ot_pay, 2) + (com ->> 'service_commission')::numeric + (com ->> 'product_commission')::numeric
              + (com ->> 'clawback')::numeric + (com ->> 'target_bonus')::numeric + v_bon + v_allow;
  v_net := v_earnings - v_ded - v_adv + case when (pol ->> 'tips_in_pay')::boolean then v_tips else 0 end;

  return jsonb_build_object(
    'staff_id', p_staff, 'staff_name', s.name, 'pay_type', v_type, 'base_rate', v_rate, 'configured', pay.staff_id is not null,
    'basis_days', v_basis, 'employed_days', v_employed, 'worked_days', v_worked_days, 'worked_minutes', v_worked_min,
    'overtime_minutes', v_ot_min, 'late_minutes', v_late_min, 'late_days', v_late_days, 'absent_days', v_absent,
    'leave_paid_days', v_paid_leave, 'leave_unpaid_days', v_unpaid_leave, 'missing_punches', v_missing,
    'base_pay', round(v_base_pay, 2), 'attendance_deduction', round(v_att_ded, 2), 'overtime_pay', round(v_ot_pay, 2),
    'service_revenue', (com ->> 'service_revenue')::numeric, 'product_revenue', (com ->> 'product_revenue')::numeric,
    'service_commission', (com ->> 'service_commission')::numeric, 'product_commission', (com ->> 'product_commission')::numeric,
    'commission_clawback', (com ->> 'clawback')::numeric, 'target_bonus', (com ->> 'target_bonus')::numeric,
    'bonuses', v_bon, 'allowances', v_allow, 'deductions', v_ded, 'advances', v_adv, 'tips', v_tips,
    'earnings', round(v_earnings, 2), 'net_pay', round(v_net, 2),
    'lines', com -> 'lines', 'adjustment_ids', v_adj,
    'detail', jsonb_build_object(
      'counts', v_counts, 'day_rate', round(v_day_rate, 2), 'deducted_days', v_deducted, 'late_deduction', round(v_late_ded, 2),
      'paid_days', v_paid_days, 'paid_hours', round(v_paid_min / 60, 2), 'overtime_rate_hour', round(coalesce(pay.overtime_rate, coalesce(v_min_rate, 0) * 60 * v_mult), 2),
      'overtime_eligible', coalesce(pay.overtime_eligible, false), 'joining_date', s.joining_date,
      'period_factor', payroll_engine.period_factor(p_freq), 'policy', pol,
      'commission', com - 'lines', 'tips_in_pay', (pol ->> 'tips_in_pay')::boolean,
      'unfinished', p_d1 >= v_today));
end $$;

-- ═══ Settings for the screens ══════════════════════════════════════════════════════════════════
create or replace function public.ap_context()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_today date; cur record; prev record; v_perms jsonb; k text;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  v_perms := '[]'::jsonb;
  foreach k in array array['attendance', 'attendance_mark', 'attendance_edit', 'attendance_approve', 'attendance_reports', 'attendance_settings',
                           'payroll', 'payroll_generate', 'payroll_adjust', 'payroll_approve', 'payroll_pay', 'payslips', 'payroll_reports',
                           'payroll_comp', 'payroll_commission'] loop
    if public.ap_can(v_owner, k) then v_perms := v_perms || to_jsonb(k); end if;
  end loop;
  if jsonb_array_length(v_perms) = 0 then raise exception 'NOT_ALLOWED'; end if;
  v_today := public.business_date_at(v_owner, null, now());
  select * into cur from payroll_engine.period_of(v_owner, v_today);
  select * into prev from payroll_engine.period_of(v_owner, cur.period_start - 1);
  return jsonb_build_object(
    'perms', v_perms, 'today', v_today, 'branches', public.my_branch_ids(),
    'attendance_policy', payroll_engine.att_pol(v_owner),
    'pay_policy', case when v_perms ?| array['payroll', 'payroll_comp', 'payroll_commission'] then payroll_engine.pay_pol(v_owner) end,
    'period', jsonb_build_object('start', cur.period_start, 'end', cur.period_end, 'frequency', cur.frequency),
    'previous_period', jsonb_build_object('start', prev.period_start, 'end', prev.period_end, 'frequency', prev.frequency),
    'currency', (select salon_currency from profiles where id = v_owner),
    'timezone', (select coalesce(salon_timezone, 'UTC') from profiles where id = v_owner),
    'salon_name', (select coalesce(salon_name, full_name) from profiles where id = v_owner));
end $$;

create or replace function public.payroll_period_of(p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); r record;
begin
  if not (public.ap_can(v_owner, 'payroll') or public.ap_can(v_owner, 'payroll_comp')) then raise exception 'NOT_ALLOWED'; end if;
  select * into r from payroll_engine.period_of(v_owner, p_date);
  return jsonb_build_object('start', r.period_start, 'end', r.period_end, 'frequency', r.frequency);
end $$;

create or replace function public.attendance_settings_save(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v jsonb;
begin
  perform payroll_engine.need(v_owner, 'attendance_settings');
  if jsonb_typeof(p) <> 'object' then raise exception 'INVALID'; end if;
  v := jsonb_build_object(
    'late_grace', (p ->> 'late_grace')::int, 'early_grace', (p ->> 'early_grace')::int, 'day_hours', (p ->> 'day_hours')::numeric,
    'overtime_min', (p ->> 'overtime_min')::int, 'corrections_need_approval', (p ->> 'corrections_need_approval')::boolean);
  update profiles set attendance_policy = coalesce(attendance_policy, '{}'::jsonb) || jsonb_strip_nulls(v) where id = v_owner;
  return payroll_engine.att_pol(v_owner);
end $$;

create or replace function public.payroll_settings_save(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v jsonb := '{}'::jsonb; k text;
begin
  perform payroll_engine.need(v_owner, 'payroll_comp');
  if jsonb_typeof(p) <> 'object' then raise exception 'INVALID'; end if;
  foreach k in array array['day_basis', 'absent', 'half_day', 'leave', 'holiday', 'unmarked', 'frequency', 'anchor', 'late_deduct', 'commission_base', 'product_base'] loop
    if p ? k then v := v || jsonb_build_object(k, p ->> k); end if;
  end loop;
  if p ? 'overtime_multiplier' then v := v || jsonb_build_object('overtime_multiplier', (p ->> 'overtime_multiplier')::numeric); end if;
  if p ? 'tips_in_pay' then v := v || jsonb_build_object('tips_in_pay', (p ->> 'tips_in_pay')::boolean); end if;
  if v ? 'anchor' and (v ->> 'anchor') !~ '^\d{4}-\d{2}-\d{2}$' then raise exception 'INVALID_ANCHOR'; end if;
  update profiles set payroll_policy = coalesce(case when jsonb_typeof(payroll_policy) = 'object' then payroll_policy end, '{}'::jsonb) || v where id = v_owner;
  return payroll_engine.pay_pol(v_owner);
end $$;

-- ═══ Pay setup and commission rules ════════════════════════════════════════════════════════════
create or replace function public.staff_pay_save(p_staff uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_tiers jsonb; v_targets jsonb; v_row staff_pay%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payroll_comp');
  if not exists (select 1 from staff where id = p_staff and user_id = v_owner) or not public.ap_staff_ok(p_staff) then raise exception 'NOT_FOUND'; end if;
  if coalesce(p ->> 'pay_type', 'monthly') not in ('monthly', 'daily', 'hourly', 'commission') then raise exception 'INVALID_PAY_TYPE'; end if;
  -- tiers: up to 6, rising thresholds from 0, 0–100 %
  select coalesce(jsonb_agg(jsonb_build_object('from', round(greatest(coalesce((t ->> 'from')::numeric, 0), 0), 2), 'pct', (t ->> 'pct')::numeric)
                            order by coalesce((t ->> 'from')::numeric, 0)), '[]'::jsonb)
    into v_tiers from jsonb_array_elements(case when jsonb_typeof(p -> 'service_tiers') = 'array' then p -> 'service_tiers' else '[]'::jsonb end) t;
  if jsonb_array_length(v_tiers) > 6 then raise exception 'TOO_MANY_TIERS'; end if;
  if exists (select 1 from jsonb_array_elements(v_tiers) t where (t ->> 'pct') is null or (t ->> 'pct')::numeric not between 0 and 100) then raise exception 'INVALID_TIER'; end if;
  if jsonb_array_length(v_tiers) > 0 and (v_tiers -> 0 ->> 'from')::numeric <> 0 then raise exception 'FIRST_TIER_FROM_ZERO'; end if;
  if (select count(distinct t ->> 'from') from jsonb_array_elements(v_tiers) t) <> jsonb_array_length(v_tiers) then raise exception 'DUPLICATE_TIER'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('revenue', round((t ->> 'revenue')::numeric, 2), 'bonus', round((t ->> 'bonus')::numeric, 2))
                            order by (t ->> 'revenue')::numeric), '[]'::jsonb)
    into v_targets from jsonb_array_elements(case when jsonb_typeof(p -> 'targets') = 'array' then p -> 'targets' else '[]'::jsonb end) t;
  if jsonb_array_length(v_targets) > 6 then raise exception 'TOO_MANY_TARGETS'; end if;
  if exists (select 1 from jsonb_array_elements(v_targets) t where (t ->> 'revenue') is null or (t ->> 'revenue')::numeric <= 0
                                                               or (t ->> 'bonus') is null or (t ->> 'bonus')::numeric < 0) then raise exception 'INVALID_TARGET'; end if;
  insert into staff_pay as sp (staff_id, owner_id, pay_type, base_rate, overtime_eligible, overtime_rate, service_commission_pct, product_commission_pct,
                               service_tiers, tier_mode, targets, leave_allowance, updated_at, updated_by)
  values (p_staff, v_owner, coalesce(p ->> 'pay_type', 'monthly'), round(coalesce((p ->> 'base_rate')::numeric, 0), 2),
          coalesce((p ->> 'overtime_eligible')::boolean, false), round((p ->> 'overtime_rate')::numeric, 2),
          coalesce((p ->> 'service_commission_pct')::numeric, 0), coalesce((p ->> 'product_commission_pct')::numeric, 0),
          v_tiers, case when p ->> 'tier_mode' = 'bracket' then 'bracket' else 'whole' end, v_targets,
          (p ->> 'leave_allowance')::int, now(), auth.uid())
  on conflict (staff_id) do update set
    pay_type = excluded.pay_type, base_rate = excluded.base_rate, overtime_eligible = excluded.overtime_eligible, overtime_rate = excluded.overtime_rate,
    service_commission_pct = excluded.service_commission_pct, product_commission_pct = excluded.product_commission_pct,
    service_tiers = excluded.service_tiers, tier_mode = excluded.tier_mode, targets = excluded.targets,
    leave_allowance = excluded.leave_allowance, updated_at = now(), updated_by = auth.uid()
  returning * into v_row;
  return to_jsonb(v_row);
end $$;

create or replace function public.commission_rule_save(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_id uuid; v_applies text := p ->> 'applies_to';
begin
  perform payroll_engine.need(v_owner, 'payroll_commission');
  if v_applies not in ('service', 'product') or coalesce(p ->> 'rate_type', '') not in ('percent', 'fixed') then raise exception 'INVALID'; end if;
  if (p ->> 'rate')::numeric is null or (p ->> 'rate')::numeric < 0 or (p ->> 'rate_type' = 'percent' and (p ->> 'rate')::numeric > 100) then raise exception 'INVALID_RATE'; end if;
  if v_applies = 'service' and not exists (select 1 from services where id = (p ->> 'ref_id')::uuid and user_id = v_owner) then raise exception 'NOT_FOUND'; end if;
  if v_applies = 'product' and not exists (select 1 from inventory_items where id = (p ->> 'ref_id')::uuid and user_id = v_owner) then raise exception 'NOT_FOUND'; end if;
  if p ->> 'staff_id' is not null and not exists (select 1 from staff where id = (p ->> 'staff_id')::uuid and user_id = v_owner) then raise exception 'NOT_FOUND'; end if;
  if p ->> 'id' is not null then
    update commission_rules set applies_to = v_applies,
           service_id = case when v_applies = 'service' then (p ->> 'ref_id')::uuid end, item_id = case when v_applies = 'product' then (p ->> 'ref_id')::uuid end,
           staff_id = (p ->> 'staff_id')::uuid, rate_type = p ->> 'rate_type', rate = round((p ->> 'rate')::numeric, 2),
           active = coalesce((p ->> 'active')::boolean, true), updated_at = now(), updated_by = auth.uid()
     where id = (p ->> 'id')::uuid and owner_id = v_owner returning id into v_id;
    if v_id is null then raise exception 'NOT_FOUND'; end if;
  else
    insert into commission_rules (owner_id, applies_to, service_id, item_id, staff_id, rate_type, rate, active, updated_by)
    values (v_owner, v_applies, case when v_applies = 'service' then (p ->> 'ref_id')::uuid end, case when v_applies = 'product' then (p ->> 'ref_id')::uuid end,
            (p ->> 'staff_id')::uuid, p ->> 'rate_type', round((p ->> 'rate')::numeric, 2), coalesce((p ->> 'active')::boolean, true), auth.uid())
    returning id into v_id;
  end if;
  return v_id;
exception when unique_violation then raise exception 'RULE_EXISTS';
end $$;

create or replace function public.commission_rule_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  perform payroll_engine.need(v_owner, 'payroll_commission');
  delete from commission_rules where id = p_id and owner_id = v_owner;
end $$;

-- ═══ Attendance ════════════════════════════════════════════════════════════════════════════════
create or replace function payroll_engine.branch_check(p_owner uuid, p_branch uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if p_branch is null then
    if public.my_branch_ids() is not null then raise exception 'BRANCH_REQUIRED'; end if;
    return;
  end if;
  if not exists (select 1 from branches where id = p_branch and user_id = p_owner)
     or (public.my_branch_ids() is not null and not p_branch = any (public.my_branch_ids())) then
    raise exception 'BRANCH_NOT_ALLOWED';
  end if;
end $$;

create or replace function payroll_engine.entry_json(t time_entries)
returns jsonb language sql stable as $$
  select jsonb_build_object('id', t.id, 'clock_in', t.clock_in, 'clock_out', t.clock_out, 'breaks', t.breaks, 'break_minutes', t.break_minutes,
                            'branch_id', t.branch_id, 'source', t.source, 'note', t.note,
                            'on_break', exists (select 1 from jsonb_array_elements(t.breaks) b where b ->> 'end' is null))
$$;

-- The day sheet: everyone the caller may see, their hours, status, punches and flags.
create or replace function public.att_day(p_date date, p_branch uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_today date; v_rows jsonb;
begin
  perform payroll_engine.need(v_owner, 'attendance');
  if p_branch is not null then perform payroll_engine.branch_check(v_owner, p_branch); end if;
  v_today := public.business_date_at(v_owner, p_branch, now());
  select coalesce(jsonb_agg(x order by x ->> 'name'), '[]'::jsonb) into v_rows from (
    select jsonb_build_object(
      'staff_id', s.id, 'name', s.name, 'designation', s.designation, 'photo_url', s.photo_url, 'branch_ids', s.branch_ids, 'active', coalesce(s.is_active, true),
      'basis', d.basis, 'ws', d.ws, 'we', d.we, 'sched_min', d.sched_min, 'status', d.status, 'leave_kind', d.leave_kind, 'note', d.note,
      'worked_min', d.worked_min, 'late_min', d.late_min, 'early_min', d.early_min, 'ot_min', d.ot_min, 'open', d.open_entries > 0,
      'missing_out', d.open_entries > 0 and p_date < v_today,
      'unmarked', d.status is null and d.basis and p_date < v_today,
      'locked', payroll_engine.locked(s.id, p_date),
      'entries', coalesce((select jsonb_agg(payroll_engine.entry_json(t) order by t.clock_in) from time_entries t
                            where t.staff_id = s.id and t.business_date = p_date), '[]'::jsonb),
      'open_entry', (select payroll_engine.entry_json(t) from time_entries t where t.staff_id = s.id and t.clock_out is null limit 1)) x
      from staff s
      cross join lateral payroll_engine.days(v_owner, s.id, p_date, p_date) d
     where s.user_id = v_owner and public.ap_staff_ok(s.id)
       and (p_branch is null or coalesce(cardinality(s.branch_ids), 0) = 0 or p_branch = any (s.branch_ids))
       and (coalesce(s.is_active, true) or exists (select 1 from time_entries t where t.staff_id = s.id and t.business_date = p_date))) q;
  return jsonb_build_object('date', p_date, 'today', v_today, 'staff', v_rows,
    'pending_corrections', (select count(*) from attendance_corrections c where c.owner_id = v_owner and c.status = 'pending' and public.ap_staff_ok(c.staff_id)),
    'missing_clock_outs', (select count(*) from time_entries t where t.owner_id = v_owner and t.clock_out is null and t.business_date < v_today and public.ap_staff_ok(t.staff_id)));
end $$;

-- Clock in / out and breaks, always "now" (anything else is a correction)
create or replace function public.att_clock(p_staff uuid, p_action text, p_branch uuid default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); s staff%rowtype; t time_entries%rowtype; v_d date; v_now timestamptz := now(); v_breaks jsonb;
begin
  perform payroll_engine.need(v_owner, 'attendance_mark');
  select * into s from staff where id = p_staff and user_id = v_owner;
  if s.id is null or not public.ap_staff_ok(p_staff) then raise exception 'NOT_FOUND'; end if;
  if p_action not in ('in', 'out', 'break_start', 'break_end') then raise exception 'INVALID_ACTION'; end if;
  perform pg_advisory_xact_lock(hashtext('clock:' || p_staff));
  select * into t from time_entries where staff_id = p_staff and clock_out is null for update;

  if p_action = 'in' then
    if not coalesce(s.is_active, true) then raise exception 'STAFF_INACTIVE'; end if;
    if p_branch is null and exists (select 1 from branches where user_id = v_owner) and public.my_branch_ids() is not null then raise exception 'BRANCH_REQUIRED'; end if;
    if p_branch is not null then perform payroll_engine.branch_check(v_owner, p_branch); end if;
    if t.id is not null then
      raise exception '%', case when t.business_date < public.business_date_at(v_owner, t.branch_id, v_now) then 'OPEN_FROM_EARLIER' else 'ALREADY_IN' end
        using detail = t.business_date::text;
    end if;
    v_d := public.business_date_at(v_owner, p_branch, v_now);
    if payroll_engine.locked(p_staff, v_d) then raise exception 'PERIOD_FINALISED'; end if;
    insert into time_entries (owner_id, staff_id, branch_id, business_date, clock_in, note, created_by)
    values (v_owner, p_staff, p_branch, v_d, v_now, nullif(btrim(p_note), ''), auth.uid()) returning * into t;
    insert into attendance (owner_id, staff_id, date, status, branch_id, source, updated_by, updated_at)
    values (v_owner, p_staff, v_d, 'present', p_branch, 'clock', auth.uid(), v_now)
    on conflict (owner_id, staff_id, date) do update set status = 'present', source = 'clock', updated_by = auth.uid(), updated_at = v_now
      where attendance.status in ('absent', 'leave', 'holiday');
    return payroll_engine.entry_json(t);
  end if;

  if t.id is null then raise exception 'NOT_CLOCKED_IN'; end if;
  -- closing a shift (or a break) that started earlier is always allowed: it never changes a finalised pay run
  v_breaks := t.breaks;
  if p_action = 'break_start' then
    if exists (select 1 from jsonb_array_elements(v_breaks) b where b ->> 'end' is null) then raise exception 'ALREADY_ON_BREAK'; end if;
    v_breaks := v_breaks || jsonb_build_array(jsonb_build_object('start', v_now));
  else
    -- end a running break (also on clock-out)
    select coalesce(jsonb_agg(case when b ->> 'end' is null then b || jsonb_build_object('end', v_now) else b end), '[]'::jsonb)
      into v_breaks from jsonb_array_elements(v_breaks) b;
    if p_action = 'break_end' and v_breaks = t.breaks then raise exception 'NOT_ON_BREAK'; end if;
  end if;
  if p_action = 'out' and v_now - t.clock_in > interval '24 hours' then raise exception 'TOO_LONG_USE_CORRECTION'; end if;
  update time_entries set
    breaks = v_breaks,
    break_minutes = (select coalesce(sum(greatest(0, extract(epoch from (b ->> 'end')::timestamptz - (b ->> 'start')::timestamptz) / 60)), 0)::int
                       from jsonb_array_elements(v_breaks) b where b ->> 'end' is not null),
    clock_out = case when p_action = 'out' then v_now else clock_out end,
    note = coalesce(nullif(btrim(p_note), ''), note),
    updated_by = auth.uid(), updated_at = v_now
   where id = t.id returning * into t;
  return payroll_engine.entry_json(t);
end $$;

-- Daily status for today or a coming day (leave, holiday, absent …); past days go through a correction
create or replace function public.att_mark(p_staff uuid[], p_date date, p_status text, p_leave_kind text default null, p_note text default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_id uuid; n int := 0;
begin
  perform payroll_engine.need(v_owner, 'attendance_mark');
  if p_date < public.business_date_at(v_owner, null, now()) then raise exception 'USE_CORRECTION'; end if;
  if p_date > public.business_date_at(v_owner, null, now()) + 366 then raise exception 'INVALID_DATE'; end if;
  if p_status is not null and p_status not in ('present', 'half_day', 'absent', 'leave', 'holiday') then raise exception 'INVALID_STATUS'; end if;
  if p_leave_kind is not null and (p_leave_kind not in ('paid', 'unpaid') or p_status is distinct from 'leave') then raise exception 'INVALID_LEAVE'; end if;
  foreach v_id in array coalesce(p_staff, '{}'::uuid[]) loop
    if not exists (select 1 from staff where id = v_id and user_id = v_owner) or not public.ap_staff_ok(v_id) then raise exception 'NOT_FOUND'; end if;
    if payroll_engine.locked(v_id, p_date) then raise exception 'PERIOD_FINALISED'; end if;
    if p_status is null then
      delete from attendance where owner_id = v_owner and staff_id = v_id and date = p_date;
    else
      insert into attendance (owner_id, staff_id, date, status, leave_kind, notes, source, updated_by, updated_at)
      values (v_owner, v_id, p_date, p_status, p_leave_kind, nullif(btrim(p_note), ''), 'manual', auth.uid(), now())
      on conflict (owner_id, staff_id, date) do update set status = excluded.status, leave_kind = excluded.leave_kind,
        notes = coalesce(excluded.notes, attendance.notes), source = 'manual', updated_by = auth.uid(), updated_at = now();
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;

-- apply an approved correction (checks again: the day may have been finalised or other punches added meanwhile)
create or replace function payroll_engine.apply_correction(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare c attendance_corrections%rowtype; v_in timestamptz; v_out timestamptz; v_br int; v_branch uuid; v_d date;
begin
  select * into c from attendance_corrections where id = p_id for update;
  if payroll_engine.locked(c.staff_id, c.business_date) then raise exception 'PERIOD_FINALISED'; end if;
  if c.kind = 'status' then
    if c.proposed ->> 'status' is null then
      delete from attendance where owner_id = c.owner_id and staff_id = c.staff_id and date = c.business_date;
    else
      insert into attendance (owner_id, staff_id, date, status, leave_kind, notes, source, updated_by, updated_at)
      values (c.owner_id, c.staff_id, c.business_date, c.proposed ->> 'status', c.proposed ->> 'leave_kind', c.reason, 'correction', auth.uid(), now())
      on conflict (owner_id, staff_id, date) do update set status = excluded.status, leave_kind = excluded.leave_kind,
        source = 'correction', updated_by = auth.uid(), updated_at = now();
    end if;
    return;
  end if;
  if c.kind = 'delete_entry' then
    delete from time_entries where id = c.entry_id and staff_id = c.staff_id;
    if not found then raise exception 'ENTRY_GONE'; end if;
    return;
  end if;
  v_in := (c.proposed ->> 'clock_in')::timestamptz; v_out := (c.proposed ->> 'clock_out')::timestamptz;
  v_br := coalesce((c.proposed ->> 'break_minutes')::int, 0);
  v_branch := case when c.kind = 'edit_entry' then (select branch_id from time_entries where id = c.entry_id) else (c.proposed ->> 'branch_id')::uuid end;
  v_d := public.business_date_at(c.owner_id, v_branch, v_in);
  if v_d <> c.business_date then raise exception 'WRONG_DAY' using detail = v_d::text; end if;
  if exists (select 1 from time_entries t where t.staff_id = c.staff_id and t.id is distinct from c.entry_id
              and tstzrange(t.clock_in, coalesce(t.clock_out, 'infinity')) && tstzrange(v_in, v_out)) then raise exception 'OVERLAPS_ANOTHER_ENTRY'; end if;
  if c.kind = 'edit_entry' then
    update time_entries set clock_in = v_in, clock_out = v_out, break_minutes = v_br, breaks = '[]'::jsonb, source = 'correction',
           updated_by = auth.uid(), updated_at = now()
     where id = c.entry_id and staff_id = c.staff_id;
    if not found then raise exception 'ENTRY_GONE'; end if;
  else
    insert into time_entries (owner_id, staff_id, branch_id, business_date, clock_in, clock_out, break_minutes, source, note, created_by)
    values (c.owner_id, c.staff_id, v_branch, v_d, v_in, v_out, v_br, 'correction', c.reason, auth.uid());
    insert into attendance (owner_id, staff_id, date, status, branch_id, source, updated_by, updated_at)
    values (c.owner_id, c.staff_id, v_d, 'present', v_branch, 'correction', auth.uid(), now())
    on conflict (owner_id, staff_id, date) do update set status = 'present', source = 'correction', updated_by = auth.uid(), updated_at = now()
      where attendance.status in ('absent', 'leave', 'holiday');
  end if;
end $$;

-- Correct a past (or today's) record. Applied at once when the person may approve, or when the salon
-- doesn't ask for approval; otherwise it waits for someone who may approve.
create or replace function public.att_correct(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); v_staff uuid := (p ->> 'staff_id')::uuid; v_d date := (p ->> 'date')::date;
  v_kind text := p ->> 'kind'; v_entry uuid := (p ->> 'entry_id')::uuid; t time_entries%rowtype; a attendance%rowtype;
  v_in timestamptz; v_out timestamptz; v_br int; v_orig jsonb; v_prop jsonb; v_id uuid; v_auto boolean; v_branch uuid;
begin
  perform payroll_engine.need(v_owner, 'attendance_edit');
  if not exists (select 1 from staff where id = v_staff and user_id = v_owner) or not public.ap_staff_ok(v_staff) then raise exception 'NOT_FOUND'; end if;
  if v_kind not in ('edit_entry', 'add_entry', 'delete_entry', 'status') then raise exception 'INVALID_KIND'; end if;
  if v_d is null or v_d > public.business_date_at(v_owner, null, now()) or v_d < public.business_date_at(v_owner, null, now()) - 400 then raise exception 'INVALID_DATE'; end if;
  if length(btrim(coalesce(p ->> 'reason', ''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  if payroll_engine.locked(v_staff, v_d) then raise exception 'PERIOD_FINALISED'; end if;

  if v_kind in ('edit_entry', 'delete_entry') then
    select * into t from time_entries where id = v_entry and staff_id = v_staff and business_date = v_d;
    if t.id is null then raise exception 'ENTRY_NOT_FOUND'; end if;
    v_orig := jsonb_build_object('clock_in', t.clock_in, 'clock_out', t.clock_out, 'break_minutes', t.break_minutes, 'branch_id', t.branch_id);
  end if;
  if v_kind in ('edit_entry', 'add_entry') then
    v_in := (p ->> 'clock_in')::timestamptz; v_out := (p ->> 'clock_out')::timestamptz; v_br := coalesce((p ->> 'break_minutes')::int, 0);
    if v_in is null or v_out is null then raise exception 'TIMES_REQUIRED'; end if;
    if v_out <= v_in then raise exception 'OUT_BEFORE_IN'; end if;
    if v_out - v_in > interval '24 hours' then raise exception 'TOO_LONG'; end if;
    if v_out > now() + interval '1 minute' then raise exception 'IN_THE_FUTURE'; end if;
    if v_br < 0 or v_br * interval '1 minute' >= v_out - v_in then raise exception 'INVALID_BREAK'; end if;
    v_branch := case when v_kind = 'edit_entry' then t.branch_id else (p ->> 'branch_id')::uuid end;
    if v_kind = 'add_entry' and v_branch is not null then perform payroll_engine.branch_check(v_owner, v_branch); end if;
    if v_kind = 'add_entry' and v_branch is null and public.my_branch_ids() is not null then raise exception 'BRANCH_REQUIRED'; end if;
    if public.business_date_at(v_owner, v_branch, v_in) <> v_d then raise exception 'WRONG_DAY' using detail = public.business_date_at(v_owner, v_branch, v_in)::text; end if;
    if exists (select 1 from time_entries x where x.staff_id = v_staff and x.id is distinct from v_entry
                and tstzrange(x.clock_in, coalesce(x.clock_out, 'infinity')) && tstzrange(v_in, v_out)) then raise exception 'OVERLAPS_ANOTHER_ENTRY'; end if;
    v_prop := jsonb_build_object('clock_in', v_in, 'clock_out', v_out, 'break_minutes', v_br, 'branch_id', v_branch);
  elsif v_kind = 'status' then
    if p ->> 'status' is not null and p ->> 'status' not in ('present', 'half_day', 'absent', 'leave', 'holiday') then raise exception 'INVALID_STATUS'; end if;
    if p ->> 'leave_kind' is not null and (p ->> 'leave_kind' not in ('paid', 'unpaid') or p ->> 'status' is distinct from 'leave') then raise exception 'INVALID_LEAVE'; end if;
    select * into a from attendance where owner_id = v_owner and staff_id = v_staff and date = v_d;
    v_orig := case when a.id is not null then jsonb_build_object('status', a.status, 'leave_kind', a.leave_kind) end;
    v_prop := jsonb_build_object('status', p ->> 'status', 'leave_kind', p ->> 'leave_kind');
  else
    v_prop := '{}'::jsonb;
  end if;

  if exists (select 1 from attendance_corrections c where c.staff_id = v_staff and c.business_date = v_d and c.status = 'pending'
              and c.kind = v_kind and c.entry_id is not distinct from v_entry and v_kind <> 'add_entry') then raise exception 'ALREADY_PENDING'; end if;

  insert into attendance_corrections (owner_id, staff_id, business_date, kind, entry_id, original, proposed, reason, requested_by)
  values (v_owner, v_staff, v_d, v_kind, v_entry, v_orig, v_prop, btrim(p ->> 'reason'), auth.uid()) returning id into v_id;

  v_auto := public.ap_can(v_owner, 'attendance_approve') or not (payroll_engine.att_pol(v_owner) ->> 'corrections_need_approval')::boolean;
  if v_auto then
    perform payroll_engine.apply_correction(v_id);
    update attendance_corrections set status = 'approved', decided_by = auth.uid(), decided_at = now(),
           decision_note = case when public.ap_can(v_owner, 'attendance_approve') then 'Applied by an approver' else 'Approval not required' end
     where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'status', case when v_auto then 'approved' else 'pending' end);
end $$;

create or replace function public.att_correction_decide(p_id uuid, p_approve boolean, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); c attendance_corrections%rowtype;
begin
  perform payroll_engine.need(v_owner, 'attendance_approve');
  select * into c from attendance_corrections where id = p_id and owner_id = v_owner for update;
  if c.id is null or not public.ap_staff_ok(c.staff_id) then raise exception 'NOT_FOUND'; end if;
  if c.status <> 'pending' then raise exception 'ALREADY_DECIDED'; end if;
  if p_approve then perform payroll_engine.apply_correction(p_id); end if;
  update attendance_corrections set status = case when p_approve then 'approved' else 'rejected' end,
         decided_by = auth.uid(), decided_at = now(), decision_note = nullif(btrim(p_note), '')
   where id = p_id;
  return jsonb_build_object('id', p_id, 'status', case when p_approve then 'approved' else 'rejected' end);
end $$;

-- Corrections with names (who asked, who decided) for the review list
create or replace function payroll_engine.person_name(p_owner uuid, p_user uuid)
returns text language sql stable security definer set search_path = public as $$
  select case when p_user is null then null when p_user = p_owner then 'Owner'
              else coalesce((select coalesce(nullif(m.display_name, ''), m.email) from salon_members m where m.owner_id = p_owner and m.member_user_id = p_user limit 1), 'Team member') end
$$;

create or replace function public.att_corrections_list(p_status text default null, p_from date default null, p_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  perform payroll_engine.need(v_owner, 'attendance');
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'staff_id', c.staff_id, 'staff_name', s.name, 'business_date', c.business_date, 'kind', c.kind, 'entry_id', c.entry_id,
      'original', c.original, 'proposed', c.proposed, 'reason', c.reason, 'status', c.status, 'requested_at', c.requested_at,
      'requested_by', payroll_engine.person_name(v_owner, c.requested_by), 'mine', c.requested_by = auth.uid(),
      'decided_at', c.decided_at, 'decided_by', payroll_engine.person_name(v_owner, c.decided_by), 'decision_note', c.decision_note,
      'locked', payroll_engine.locked(c.staff_id, c.business_date))
      order by (c.status = 'pending') desc, c.requested_at desc)
    from (select x.* from attendance_corrections x
           where x.owner_id = v_owner and public.ap_staff_ok(x.staff_id)
             and (p_status is null or x.status = p_status)
             and (p_from is null or x.business_date >= p_from) and (p_to is null or x.business_date <= p_to)
           order by (x.status = 'pending') desc, x.requested_at desc limit 500) c
    join staff s on s.id = c.staff_id), '[]'::jsonb);
end $$;

-- History: one row per person per day, or totals per person (needs "attendance history & reports")
create or replace function public.att_timesheet(p_from date, p_to date, p_staff uuid default null, p_branch uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_today date; v jsonb;
begin
  perform payroll_engine.need(v_owner, 'attendance_reports');
  if p_to < p_from or p_to - p_from > 92 then raise exception 'INVALID_DATES'; end if;
  if p_branch is not null then perform payroll_engine.branch_check(v_owner, p_branch); end if;
  v_today := public.business_date_at(v_owner, p_branch, now());
  select coalesce(jsonb_agg(jsonb_build_object(
           'staff_id', s.id, 'name', s.name, 'designation', s.designation,
           'days', (select jsonb_agg(jsonb_build_object(
                      'd', d.d, 'basis', d.basis, 'ws', d.ws, 'we', d.we, 'sched_min', d.sched_min,
                      'status', case when d.status is null and d.basis and d.d < v_today then 'unmarked' else d.status end,
                      'leave_kind', d.leave_kind, 'worked_min', d.worked_min, 'late_min', d.late_min, 'early_min', d.early_min, 'ot_min', d.ot_min,
                      'missing_out', d.open_entries > 0 and d.d < v_today, 'first_in', d.first_in, 'last_out', d.last_out, 'entries', d.entries) order by d.d)
                      from payroll_engine.days(v_owner, s.id, p_from, p_to) d),
           'totals', (select jsonb_build_object(
                      'basis_days', count(*) filter (where d.basis),
                      'present', count(*) filter (where d.status in ('present', 'late')),
                      'half_day', count(*) filter (where d.status = 'half_day'),
                      'absent', count(*) filter (where d.status = 'absent'),
                      'leave', count(*) filter (where d.status = 'leave'),
                      'holiday', count(*) filter (where d.status = 'holiday'),
                      'unmarked', count(*) filter (where d.status is null and d.basis and d.d < v_today and (s.joining_date is null or d.d >= s.joining_date)),
                      'late_days', count(*) filter (where d.late_min > 0), 'late_min', coalesce(sum(d.late_min), 0),
                      'early_days', count(*) filter (where d.early_min > 0),
                      'worked_min', coalesce(sum(d.worked_min), 0), 'ot_min', coalesce(sum(d.ot_min), 0),
                      'missing_out', count(*) filter (where d.open_entries > 0 and d.d < v_today))
                      from payroll_engine.days(v_owner, s.id, p_from, p_to) d)) order by s.name), '[]'::jsonb)
    into v
    from staff s
   where s.user_id = v_owner and public.ap_staff_ok(s.id) and (p_staff is null or s.id = p_staff)
     and (p_branch is null or coalesce(cardinality(s.branch_ids), 0) = 0 or p_branch = any (s.branch_ids))
     and (coalesce(s.is_active, true) or exists (select 1 from time_entries t where t.staff_id = s.id and t.business_date between p_from and p_to)
          or exists (select 1 from attendance a where a.staff_id = s.id and a.date between p_from and p_to));
  return jsonb_build_object('from', p_from, 'to', p_to, 'today', v_today, 'staff', v);
end $$;

-- ═══ Pay runs ═══════════════════════════════════════════════════════════════════════════════════
-- Who is in a run: everyone with pay set up (or who earned commission, or has an adjustment) for the period,
-- active or not if they worked in it. A run for a location takes the people of that location; a salon-wide run
-- takes everyone not already in another run for an overlapping period.
create or replace function public.payroll_generate(p_start date, p_end date, p_branch uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); v_mine uuid[] := public.my_branch_ids();
  per record; v_run payroll_runs%rowtype; s record; c jsonb; v_item uuid; v_skipped jsonb := '[]'::jsonb; n int := 0;
begin
  perform payroll_engine.need(v_owner, 'payroll_generate');
  select * into per from payroll_engine.period_of(v_owner, p_start);
  if per.period_start <> p_start or per.period_end <> p_end then raise exception 'INVALID_PERIOD'; end if;
  if p_start > public.business_date_at(v_owner, null, now()) then raise exception 'PERIOD_NOT_STARTED'; end if;
  if v_mine is not null and (p_branch is null or not p_branch = any (v_mine)) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_branch is not null and not exists (select 1 from branches where id = p_branch and user_id = v_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  perform pg_advisory_xact_lock(hashtext('payroll:' || v_owner::text));

  select * into v_run from payroll_runs
   where owner_id = v_owner and period_start = p_start and period_end = p_end and branch_id is not distinct from p_branch for update;
  if v_run.id is not null and v_run.status <> 'draft' then raise exception 'RUN_FINALISED'; end if;
  if v_run.id is null then
    insert into payroll_runs (owner_id, period_start, period_end, frequency, branch_id, generated_by)
    values (v_owner, p_start, p_end, per.frequency, p_branch, auth.uid()) returning * into v_run;
  else
    delete from payroll_items where run_id = v_run.id;
    update payroll_runs set generated_at = now(), generated_by = auth.uid(), frequency = per.frequency where id = v_run.id;
  end if;

  for s in
    select st.* from staff st
     where st.user_id = v_owner
       and (p_branch is null or p_branch = any (st.branch_ids))
       and (coalesce(st.is_active, true)
            or exists (select 1 from time_entries t where t.staff_id = st.id and t.business_date between p_start and p_end)
            or exists (select 1 from walk_ins w where w.staff_id = st.id and w.user_id = v_owner and w.business_date between p_start and p_end)
            or exists (select 1 from payroll_adjustments a where a.staff_id = st.id and a.status = 'approved' and a.effective_date between p_start and p_end))
     order by st.name
  loop
    if exists (select 1 from payroll_items i where i.staff_id = s.id and i.run_id <> v_run.id
                and daterange(i.period_start, i.period_end, '[]') && daterange(p_start, p_end, '[]')) then
      v_skipped := v_skipped || jsonb_build_object('staff_id', s.id, 'name', s.name, 'reason', 'Already in another pay run for these dates');
      continue;
    end if;
    c := payroll_engine.calc(v_owner, s.id, p_start, p_end, per.frequency, v_run.id);
    continue when c is null;
    if not (c ->> 'configured')::boolean and (c ->> 'earnings')::numeric = 0 and (c ->> 'net_pay')::numeric = 0 then continue; end if;
    if (c ->> 'configured')::boolean and (c ->> 'earnings')::numeric = 0 and (c ->> 'net_pay')::numeric = 0 and (c ->> 'worked_minutes')::int = 0
       and (c ->> 'base_rate')::numeric = 0 and not coalesce(s.is_active, true) then continue; end if;
    insert into payroll_items (run_id, owner_id, staff_id, staff_name, period_start, period_end, pay_type, base_rate,
           basis_days, employed_days, worked_days, worked_minutes, overtime_minutes, late_minutes, late_days, absent_days,
           leave_paid_days, leave_unpaid_days, missing_punches, base_pay, attendance_deduction, overtime_pay,
           service_revenue, product_revenue, service_commission, product_commission, commission_clawback, target_bonus,
           bonuses, allowances, deductions, advances, tips, earnings, net_pay, status, detail)
    values (v_run.id, v_owner, s.id, s.name, p_start, p_end, c ->> 'pay_type', (c ->> 'base_rate')::numeric,
           (c ->> 'basis_days')::int, (c ->> 'employed_days')::int, (c ->> 'worked_days')::numeric, (c ->> 'worked_minutes')::int,
           (c ->> 'overtime_minutes')::int, (c ->> 'late_minutes')::int, (c ->> 'late_days')::int, (c ->> 'absent_days')::numeric,
           (c ->> 'leave_paid_days')::numeric, (c ->> 'leave_unpaid_days')::numeric, (c ->> 'missing_punches')::int,
           (c ->> 'base_pay')::numeric, (c ->> 'attendance_deduction')::numeric, (c ->> 'overtime_pay')::numeric,
           (c ->> 'service_revenue')::numeric, (c ->> 'product_revenue')::numeric, (c ->> 'service_commission')::numeric,
           (c ->> 'product_commission')::numeric, (c ->> 'commission_clawback')::numeric, (c ->> 'target_bonus')::numeric,
           (c ->> 'bonuses')::numeric, (c ->> 'allowances')::numeric, (c ->> 'deductions')::numeric, (c ->> 'advances')::numeric,
           (c ->> 'tips')::numeric, (c ->> 'earnings')::numeric, (c ->> 'net_pay')::numeric, 'draft', c -> 'detail')
    returning id into v_item;
    insert into payroll_lines (item_id, owner_id, kind, walk_in_id, appointment_id, business_date, description, base, rate_type, rate, rule, amount)
    select v_item, v_owner, l ->> 'kind', (l ->> 'walk_in_id')::uuid, (l ->> 'appointment_id')::uuid, (l ->> 'd')::date, l ->> 'description',
           coalesce((l ->> 'base')::numeric, 0), l ->> 'rate_type', (l ->> 'rate')::numeric, l ->> 'rule', coalesce((l ->> 'amount')::numeric, 0)
      from jsonb_array_elements(c -> 'lines') l
     where coalesce((l ->> 'amount')::numeric, 0) <> 0 or coalesce((l ->> 'base')::numeric, 0) <> 0;
    update payroll_adjustments set item_id = v_item where id in (select (x #>> '{}')::uuid from jsonb_array_elements(c -> 'adjustment_ids') x);
    n := n + 1;
  end loop;

  if n = 0 and not exists (select 1 from payroll_items where run_id = v_run.id) then
    delete from payroll_runs where id = v_run.id;
    return jsonb_build_object('run_id', null, 'people', 0, 'skipped', v_skipped);
  end if;
  return jsonb_build_object('run_id', v_run.id, 'people', n, 'skipped', v_skipped);
end $$;

-- the same figures for one person without saving anything (pay so far this period, or a check before generating)
create or replace function public.payroll_preview(p_staff uuid, p_start date, p_end date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); per record;
begin
  perform payroll_engine.need(v_owner, 'payroll');
  if not exists (select 1 from staff where id = p_staff and user_id = v_owner) or not public.ap_staff_ok(p_staff) then raise exception 'NOT_FOUND'; end if;
  if public.my_branch_ids() is not null and not exists (select 1 from staff where id = p_staff and branch_ids && public.my_branch_ids()) then raise exception 'NOT_FOUND'; end if;
  if p_end < p_start or p_end - p_start > 31 then raise exception 'INVALID_DATES'; end if;
  select * into per from payroll_engine.period_of(v_owner, p_start);
  return payroll_engine.calc(v_owner, p_staff, p_start, p_end, per.frequency, null);
end $$;

create or replace function public.payroll_runs_list(p_limit int default 24)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  perform payroll_engine.need(v_owner, 'payroll');
  return coalesce((
    select jsonb_agg(x order by x ->> 'period_start' desc, x ->> 'branch_name') from (
      select jsonb_build_object(
        'id', r.id, 'period_start', r.period_start, 'period_end', r.period_end, 'frequency', r.frequency, 'branch_id', r.branch_id,
        'branch_name', (select name from branches b where b.id = r.branch_id), 'status', r.status, 'source', r.source,
        'generated_at', r.generated_at, 'approved_at', r.approved_at,
        'people', (select count(*) from payroll_items i where i.run_id = r.id),
        'paid_people', (select count(*) from payroll_items i where i.run_id = r.id and i.status = 'paid'),
        'earnings', (select coalesce(sum(earnings), 0) from payroll_items i where i.run_id = r.id),
        'net_pay', (select coalesce(sum(net_pay), 0) from payroll_items i where i.run_id = r.id),
        'unpaid', (select coalesce(sum(net_pay), 0) from payroll_items i where i.run_id = r.id and i.status <> 'paid'),
        'pending_adjustments', (select count(*) from payroll_adjustments a join payroll_items i on i.staff_id = a.staff_id and i.run_id = r.id
                                 where a.status = 'pending' and a.effective_date between r.period_start and r.period_end),
        -- something changed after the draft was made: regenerate to include it
        'stale', r.status = 'draft' and (
          exists (select 1 from payroll_adjustments a where a.owner_id = r.owner_id and a.status = 'approved' and a.item_id is null
                     and a.effective_date between r.period_start and r.period_end and a.decided_at > r.generated_at
                     and (r.branch_id is null or exists (select 1 from staff s where s.id = a.staff_id and r.branch_id = any (s.branch_ids))))
          or exists (select 1 from attendance_corrections c join payroll_items i on i.staff_id = c.staff_id and i.run_id = r.id
                      where c.status = 'approved' and c.decided_at > r.generated_at and c.business_date between r.period_start and r.period_end))) x
        from payroll_runs r
       where r.owner_id = v_owner and public.ap_run_ok(r.id)
       order by r.period_start desc limit greatest(1, least(coalesce(p_limit, 24), 200))) q), '[]'::jsonb);
end $$;

create or replace function public.payroll_run_approve(p_run uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); r payroll_runs%rowtype; v_neg text;
begin
  perform payroll_engine.need(v_owner, 'payroll_approve');
  select * into r from payroll_runs where id = p_run and owner_id = v_owner for update;
  if r.id is null or not public.ap_run_ok(p_run) then raise exception 'NOT_FOUND'; end if;
  if r.status <> 'draft' then raise exception 'NOT_DRAFT'; end if;
  -- approving locks the period's attendance, so it waits for the period's last day
  if public.business_date_at(v_owner, r.branch_id, now()) < r.period_end then raise exception 'PERIOD_NOT_FINISHED'; end if;
  select string_agg(staff_name, ', ') into v_neg from payroll_items where run_id = p_run and net_pay < 0;
  if v_neg is not null then raise exception 'NEGATIVE_PAY' using detail = v_neg; end if;
  update payroll_runs set status = 'approved', approved_at = now(), approved_by = auth.uid() where id = p_run;
  update payroll_items set status = 'approved' where run_id = p_run;
end $$;

create or replace function public.payroll_run_reopen(p_run uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); r payroll_runs%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payroll_approve');
  select * into r from payroll_runs where id = p_run and owner_id = v_owner for update;
  if r.id is null or not public.ap_run_ok(p_run) then raise exception 'NOT_FOUND'; end if;
  if r.status <> 'approved' then raise exception 'NOT_APPROVED'; end if;
  if r.source = 'legacy' then raise exception 'LEGACY_RUN'; end if;
  if exists (select 1 from payroll_items where run_id = p_run and status = 'paid') then raise exception 'HAS_PAID_PEOPLE'; end if;
  update payroll_runs set status = 'draft', approved_at = null, approved_by = null where id = p_run;
  update payroll_items set status = 'draft' where run_id = p_run;
end $$;

create or replace function public.payroll_run_discard(p_run uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); r payroll_runs%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payroll_generate');
  select * into r from payroll_runs where id = p_run and owner_id = v_owner for update;
  if r.id is null or not public.ap_run_ok(p_run) then raise exception 'NOT_FOUND'; end if;
  if r.status <> 'draft' then raise exception 'NOT_DRAFT'; end if;
  delete from payroll_runs where id = p_run;
end $$;

create or replace function public.payroll_mark_paid(p_items uuid[], p_method text, p_paid_on date default null, p_reference text default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); n int; v_runs uuid[];
begin
  perform payroll_engine.need(v_owner, 'payroll_pay');
  if coalesce(btrim(p_method), '') = '' or length(p_method) > 40 then raise exception 'METHOD_REQUIRED'; end if;
  if coalesce(p_paid_on, current_date) > public.business_date_at(v_owner, null, now()) + 1 then raise exception 'INVALID_DATE'; end if;
  if exists (select 1 from payroll_items i join payroll_runs r on r.id = i.run_id
              where i.id = any (p_items) and (i.owner_id <> v_owner or r.status = 'draft' or i.status = 'paid' or not public.ap_run_ok(r.id))) then
    raise exception 'NOT_PAYABLE';
  end if;
  update payroll_items set status = 'paid', paid_on = coalesce(p_paid_on, public.business_date_at(v_owner, null, now())),
         paid_method = btrim(p_method), paid_reference = nullif(btrim(p_reference), ''), paid_by = auth.uid(), paid_at = now()
   where id = any (p_items) and owner_id = v_owner;
  get diagnostics n = row_count;
  select array_agg(distinct run_id) into v_runs from payroll_items where id = any (p_items);
  update payroll_runs r set status = 'paid' where r.id = any (v_runs)
     and not exists (select 1 from payroll_items i where i.run_id = r.id and i.status <> 'paid');
  return n;
end $$;

create or replace function public.payroll_unmark_paid(p_item uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); i payroll_items%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payroll_pay');
  select * into i from payroll_items where id = p_item and owner_id = v_owner for update;
  if i.id is null or not public.ap_run_ok(i.run_id) then raise exception 'NOT_FOUND'; end if;
  if i.status <> 'paid' then raise exception 'NOT_PAID'; end if;
  update payroll_items set status = 'approved', paid_on = null, paid_method = null, paid_reference = null, paid_by = null, paid_at = null where id = p_item;
  update payroll_runs set status = 'approved' where id = i.run_id and status = 'paid';
end $$;

-- ═══ Bonuses, allowances, deductions and advances ════════════════════════════════════════════════
-- Entered by someone who may adjust pay; they count once approved (at once if the person entering may approve).
-- An advance is money already given; it is taken back from the pay of the period it is dated in.
create or replace function payroll_engine.adj_staff_ok(p_staff uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select public.ap_staff_ok(p_staff)
     and (public.my_branch_ids() is null or exists (select 1 from staff s where s.id = p_staff and s.branch_ids && public.my_branch_ids()))
$$;

create or replace function public.payroll_adjustment_save(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_staff uuid := (p ->> 'staff_id')::uuid; v_date date := (p ->> 'effective_date')::date;
        v_amt numeric := round((p ->> 'amount')::numeric, 2); v_id uuid := (p ->> 'id')::uuid; old payroll_adjustments%rowtype; v_appr boolean;
begin
  perform payroll_engine.need(v_owner, 'payroll_adjust');
  if not exists (select 1 from staff where id = v_staff and user_id = v_owner) or not payroll_engine.adj_staff_ok(v_staff) then raise exception 'NOT_FOUND'; end if;
  if coalesce(p ->> 'kind', '') not in ('bonus', 'allowance', 'deduction', 'advance') then raise exception 'INVALID_KIND'; end if;
  if v_amt is null or v_amt <= 0 or v_amt > 100000000 then raise exception 'INVALID_AMOUNT'; end if;
  if v_date is null or v_date > public.business_date_at(v_owner, null, now()) + 366 then raise exception 'INVALID_DATE'; end if;
  if length(btrim(coalesce(p ->> 'note', ''))) < 2 then raise exception 'NOTE_REQUIRED'; end if;
  if payroll_engine.locked(v_staff, v_date) then raise exception 'PERIOD_FINALISED'; end if;
  v_appr := public.ap_can(v_owner, 'payroll_approve');
  if v_id is not null then
    select * into old from payroll_adjustments where id = v_id and owner_id = v_owner for update;
    if old.id is null or not payroll_engine.adj_staff_ok(old.staff_id) then raise exception 'NOT_FOUND'; end if;
    if payroll_engine.locked(old.staff_id, old.effective_date) then raise exception 'PERIOD_FINALISED'; end if;
    update payroll_adjustments set staff_id = v_staff, kind = p ->> 'kind', amount = v_amt, effective_date = v_date, note = btrim(p ->> 'note'),
           status = case when v_appr then 'approved' else 'pending' end, item_id = null,
           decided_by = case when v_appr then auth.uid() end, decided_at = case when v_appr then now() end, decision_note = null
     where id = v_id;
  else
    insert into payroll_adjustments (owner_id, staff_id, kind, amount, effective_date, note, status, created_by, decided_by, decided_at)
    values (v_owner, v_staff, p ->> 'kind', v_amt, v_date, btrim(p ->> 'note'), case when v_appr then 'approved' else 'pending' end,
            auth.uid(), case when v_appr then auth.uid() end, case when v_appr then now() end)
    returning id into v_id;
  end if;
  return jsonb_build_object('id', v_id, 'status', case when v_appr then 'approved' else 'pending' end);
end $$;

create or replace function public.payroll_adjustment_decide(p_id uuid, p_approve boolean, p_note text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); a payroll_adjustments%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payroll_approve');
  select * into a from payroll_adjustments where id = p_id and owner_id = v_owner for update;
  if a.id is null or not payroll_engine.adj_staff_ok(a.staff_id) then raise exception 'NOT_FOUND'; end if;
  if a.status <> 'pending' then raise exception 'ALREADY_DECIDED'; end if;
  if p_approve and payroll_engine.locked(a.staff_id, a.effective_date) then raise exception 'PERIOD_FINALISED'; end if;
  update payroll_adjustments set status = case when p_approve then 'approved' else 'rejected' end, decided_by = auth.uid(), decided_at = now(),
         decision_note = nullif(btrim(p_note), '') where id = p_id;
end $$;

create or replace function public.payroll_adjustment_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); a payroll_adjustments%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payroll_adjust');
  select * into a from payroll_adjustments where id = p_id and owner_id = v_owner for update;
  if a.id is null or not payroll_engine.adj_staff_ok(a.staff_id) then raise exception 'NOT_FOUND'; end if;
  if payroll_engine.locked(a.staff_id, a.effective_date) then raise exception 'PERIOD_FINALISED'; end if;
  if a.status = 'approved' and not public.ap_can(v_owner, 'payroll_approve') then raise exception 'NOT_ALLOWED'; end if;
  delete from payroll_adjustments where id = p_id;
end $$;

-- ═══ Payslip ═════════════════════════════════════════════════════════════════════════════════════
create or replace function public.payroll_payslip(p_item uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); i payroll_items%rowtype; r payroll_runs%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payslips');
  select * into i from payroll_items where id = p_item and owner_id = v_owner;
  if i.id is null or not public.ap_run_ok(i.run_id) then raise exception 'NOT_FOUND'; end if;
  select * into r from payroll_runs where id = i.run_id;
  return jsonb_build_object(
    'item', to_jsonb(i), 'run', jsonb_build_object('status', r.status, 'frequency', r.frequency, 'branch', (select name from branches where id = r.branch_id), 'source', r.source),
    'staff', (select jsonb_build_object('name', s.name, 'designation', s.designation, 'phone', s.phone, 'joining_date', s.joining_date) from staff s where s.id = i.staff_id),
    'salon', (select jsonb_build_object('name', coalesce(salon_name, full_name), 'currency', salon_currency) from profiles where id = v_owner),
    'adjustments', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'amount', amount, 'note', note, 'date', effective_date) order by effective_date)
                               from payroll_adjustments where item_id = p_item), '[]'::jsonb),
    'commission', (select jsonb_build_object('lines', count(*), 'services', count(*) filter (where kind = 'service'),
                                             'products', count(*) filter (where kind = 'product'), 'clawbacks', count(*) filter (where kind = 'clawback'))
                     from payroll_lines where item_id = p_item));
end $$;

-- ═══ Staff cost insights ═════════════════════════════════════════════════════════════════════════
-- From pay runs (what was actually calculated), against the sales the same people made in those periods.
create or replace function public.payroll_insights(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_rev numeric;
begin
  perform payroll_engine.need(v_owner, 'payroll_reports');
  if p_to < p_from or p_to - p_from > 731 then raise exception 'INVALID_DATES'; end if;
  -- revenue for the staff-cost ratio, for people who may also see sales reports (whole salon only)
  if public.my_branch_ids() is null and (auth.uid() = v_owner or public.member_can(v_owner, 'reports_pnl')) then
    begin
      v_rev := (public.sales_report(p_from, p_to, null) ->> 'total')::numeric;
    exception when others then v_rev := null;
    end;
  end if;
  return jsonb_build_object(
    'revenue', v_rev,
    'periods', coalesce((
      select jsonb_agg(jsonb_build_object('period_start', ps, 'period_end', pe, 'people', n, 'base', b, 'overtime', ot, 'commission', cm, 'bonuses', bo,
                                          'deductions', de, 'earnings', ea, 'net_pay', np, 'paid', pd) order by ps)
        from (select i.period_start ps, i.period_end pe, count(*) n, sum(i.base_pay) b, sum(i.overtime_pay) ot,
                     sum(i.service_commission + i.product_commission + i.commission_clawback) cm, sum(i.target_bonus + i.bonuses + i.allowances) bo,
                     sum(i.deductions) de, sum(i.earnings) ea, sum(i.net_pay) np, sum(i.net_pay) filter (where i.status = 'paid') pd
                from payroll_items i
               where i.owner_id = v_owner and i.period_start <= p_to and i.period_end >= p_from and public.ap_run_ok(i.run_id)
               group by 1, 2) x), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object('staff_id', staff_id, 'name', nm, 'earnings', ea, 'commission', cm, 'overtime', ot, 'sales', sales,
                                          'cost_pct', case when sales > 0 then round(ea / sales * 100, 1) end, 'periods', n) order by ea desc)
        from (select i.staff_id, max(i.staff_name) nm, sum(i.earnings) ea, sum(i.service_commission + i.product_commission + i.commission_clawback) cm,
                     sum(i.overtime_pay) ot, sum(i.service_revenue + i.product_revenue) sales, count(*) n
                from payroll_items i
               where i.owner_id = v_owner and i.period_start <= p_to and i.period_end >= p_from and public.ap_run_ok(i.run_id)
               group by 1) y), '[]'::jsonb));
end $$;

-- ═══ Profit reads staff pay from pay runs only ══════════════════════════════════════════════════
create or replace function report_engine.costs(p_owner uuid, p_from date, p_to date, p_br uuid[], p_basis text)
returns jsonb language sql stable set search_path = public as $$
  with sp as (select coalesce((select expense_spread from profiles where id = p_owner), '[]'::jsonb) s),
  e as (
    select x.category, x.amount, x.expense_date,
           -- monthly: bills set to repeat every month, or a category the owner spreads (rent, utilities by default)
           (coalesce(x.category, '') <> 'inventory'
            and (x.is_recurring or x.recurring_source_id is not null or (x.category is not null and (select s from sp) ? x.category))) as monthly,
           date_trunc('month', x.expense_date)::date as m0
      from expenses x
     where x.user_id = p_owner and coalesce(x.approval_status, 'approved') = 'approved'
       and x.expense_date between date_trunc('month', p_from)::date and (date_trunc('month', p_to) + interval '1 month - 1 day')::date
       and (x.category <> 'inventory' or p_basis = 'purchase')
       and (p_br is null or x.branch_id = any (p_br))),
  s as (
    select category, monthly,
           case when monthly then amount * greatest(0, least(p_to, (m0 + interval '1 month - 1 day')::date) - greatest(p_from, m0) + 1)::numeric
                                     / extract(day from (m0 + interval '1 month - 1 day'))::numeric
                when expense_date between p_from and p_to then amount else 0 end as amt,
           (expense_date between p_from and p_to) as dated_in
      from e),
  agg as (
    select category, round(sum(amt), 2) amount, count(*) filter (where dated_in or monthly)::int n, bool_or(monthly) spread
      from s group by category having round(sum(amt), 2) <> 0),
  -- staff pay from pay runs (generated, approved or paid), spread across the days of each pay period:
  -- earnings less deductions (an advance is not a cost of its own: it is part of the pay it is taken back from)
  pay as (
    select coalesce(sum((i.earnings - i.deductions) * greatest(0, least(p_to, i.period_end) - greatest(p_from, i.period_start) + 1)::numeric
                        / (i.period_end - i.period_start + 1)::numeric), 0) amt,
           count(*) n
      from payroll_items i
     where i.owner_id = p_owner and p_br is null and i.period_start <= p_to and i.period_end >= p_from)
  select jsonb_build_object(
    'expenses', coalesce((select jsonb_agg(jsonb_build_object('category', category, 'amount', amount, 'n', n, 'spread', spread) order by amount desc) from agg), '[]'::jsonb),
    'expenses_total', coalesce((select round(sum(amount), 2) from agg), 0),
    'payroll', round((select amt from pay), 2),
    'payroll_entries', (select n from pay),
    -- months in the period that no pay run covers yet (their staff cost is not in the profit)
    'payroll_missing_months', (select count(*) from generate_series(date_trunc('month', p_from), date_trunc('month', p_to), interval '1 month') g(m)
                                where p_br is null
                                  and not exists (select 1 from payroll_items i where i.owner_id = p_owner
                                                     and i.period_start <= (g.m + interval '1 month - 1 day')::date and i.period_end >= g.m::date)
                                  and exists (select 1 from staff st where st.user_id = p_owner)),
    'spread_categories', (select s from sp))
$$;

-- Patch functions in place (each change checks that the text it replaces is there, so nothing is changed silently)
create or replace function payroll_engine.patch(p_fn regprocedure, p_old text, p_new text)
returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn);
begin
  if position(p_old in d) = 0 and position(p_new in d) > 0 then return; end if;   -- already applied (migration run twice)
  if position(p_old in d) = 0 then raise exception 'PATCH_TEXT_NOT_FOUND in %: %', p_fn, left(p_old, 80); end if;
  execute replace(d, p_old, p_new);
end $$;

-- dashboard: money paid out = pay marked paid (+ advances handed out) instead of the old table
select payroll_engine.patch('public.dashboard_finance(date,date,uuid[],date,date)'::regprocedure,
  'coalesce((select sum(total_payable) from payroll_entries where user_id = v_owner and is_paid and paid_date between c.d0 and c.d1), 0)',
  'coalesce((select sum(net_pay) from payroll_items where owner_id = v_owner and status = ''paid'' and paid_on between c.d0 and c.d1), 0)
        + coalesce((select sum(amount) from payroll_adjustments where owner_id = v_owner and kind = ''advance'' and status = ''approved'' and effective_date between c.d0 and c.d1), 0)');

-- dashboard "Needs attention": pay not worked out, waiting for approval, not paid; corrections to approve, missing clock-outs
do $$
declare d text := pg_get_functiondef('public.dashboard_attention(uuid[])'::regprocedure); i0 int; i1 int; blk text;
begin
  if position('payroll_draft' in d) > 0 then return; end if;   -- already applied
  i0 := position('  -- last month''s payroll not done yet (owner)' in d);
  i1 := position('  -- regulars drifting away' in d);
  if i0 = 0 or i1 = 0 or i1 < i0 then raise exception 'PATCH_TEXT_NOT_FOUND in dashboard_attention'; end if;
  blk := $b$  -- pay: last period not worked out, a run waiting for approval, people not paid yet
  if (v_mods is null or v_mods ? 'payroll') and public.ap_can(v_owner, 'payroll') then
    declare pp record; v_np int; v_amt numeric;
    begin
      select * into pp from payroll_engine.period_of(v_owner, (select q.period_start from payroll_engine.period_of(v_owner, v_today) q) - 1);
      if v_today - pp.period_end >= 2
         and exists (select 1 from staff_pay sp join staff s on s.id = sp.staff_id
                      where sp.owner_id = v_owner and coalesce(s.is_active, true)
                        and (sp.base_rate > 0 or sp.service_commission_pct > 0 or sp.product_commission_pct > 0 or jsonb_array_length(sp.service_tiers) > 0))
         and not exists (select 1 from payroll_items i where i.owner_id = v_owner and i.period_start <= pp.period_end and i.period_end >= pp.period_start) then
        v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'payroll', 'level', 'medium', 'count', 1,
          'title', 'Pay for ' || to_char(pp.period_start, 'FMDD Mon') || ' – ' || to_char(pp.period_end, 'FMDD Mon') || ' not worked out',
          'detail', 'Staff pay is missing from that period’s profit until you generate it.', 'href', '/payroll'));
      end if;
      if public.ap_can(v_owner, 'payroll_approve') then
        select count(*) into v_np from payroll_runs r where r.owner_id = v_owner and r.status = 'draft' and r.period_end <= v_today and public.ap_run_ok(r.id);
        if v_np > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'payroll_draft', 'level', 'medium', 'count', v_np,
          'title', v_np || ' pay run' || case when v_np = 1 then '' else 's' end || ' waiting for approval', 'detail', 'Check the breakdown, then approve.', 'href', '/payroll')); end if;
      end if;
      if public.ap_can(v_owner, 'payroll_pay') then
        select count(*), coalesce(sum(i.net_pay), 0) into v_np, v_amt from payroll_items i join payroll_runs r on r.id = i.run_id
         where i.owner_id = v_owner and i.status = 'approved' and r.source = 'engine' and public.ap_run_ok(r.id);
        if v_np > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'payroll_unpaid', 'level', 'medium', 'count', v_np, 'amount', round(v_amt, 2),
          'title', v_np || ' ' || case when v_np = 1 then 'person' else 'people' end || ' not paid yet', 'detail', 'Approved pay waiting to be marked paid.', 'href', '/payroll')); end if;
      end if;
    end;
  end if;

  -- attendance: corrections waiting for approval, clock-outs missing from earlier days
  if (v_mods is null or v_mods ? 'attendance') and public.ap_can(v_owner, 'attendance') then
    if public.ap_can(v_owner, 'attendance_approve') then
      select count(*) into n from attendance_corrections c where c.owner_id = v_owner and c.status = 'pending' and public.ap_staff_ok(c.staff_id);
      if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'att_corrections', 'level', 'medium', 'count', n,
        'title', n || ' attendance correction' || case when n = 1 then '' else 's' end || ' to approve', 'detail', 'Approve or reject them so pay is right.', 'href', '/attendance?tab=corrections')); end if;
    end if;
    select count(*) into n from time_entries t where t.owner_id = v_owner and t.clock_out is null and t.business_date < v_today and public.ap_staff_ok(t.staff_id);
    if n > 0 then v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'att_missing', 'level', 'high', 'count', n,
      'title', n || ' missing clock-out' || case when n = 1 then '' else 's' end, 'detail', 'Someone is still clocked in from an earlier day.', 'href', '/attendance')); end if;
  end if;

$b$;
  execute substr(d, 1, i0 - 1) || blk || substr(d, i1);
end $$;

-- old dashboard entry rule let only managers see "Needs attention"; people with pay or attendance approval rights see their items too
select payroll_engine.patch('public.dashboard_attention(uuid[])'::regprocedure,
  'if not (v_owner_me or (public.member_is_manager(v_owner) and (public.member_can(v_owner, ''dashboard'') or public.member_can(v_owner, ''reports_pnl'')))) then',
  'if not (v_owner_me or (public.member_is_manager(v_owner) and (public.member_can(v_owner, ''dashboard'') or public.member_can(v_owner, ''reports_pnl'')))
          or (public.member_can(v_owner, ''dashboard'') and (public.ap_can(v_owner, ''payroll'') or public.ap_can(v_owner, ''attendance_approve'')))) then');

-- platform admin usage: payroll in use = any pay run
select payroll_engine.patch('public.admin_business_usage()'::regprocedure,
  'exists (select 1 from public.payroll_entries pe where pe.user_id = o.id)',
  'exists (select 1 from public.payroll_runs pr where pr.owner_id = o.id)');

-- staff import: pay is compared with (and saved to) the protected pay setup, and only by people who may set pay
create or replace function public.staff_pay_legacy(p_staff uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('salary_type', case when sp.pay_type = 'commission' then 'commission' when sp.service_commission_pct > 0 then 'both' else 'fixed' end,
                            'fixed_amount', case when sp.pay_type = 'commission' then 0 else sp.base_rate end,
                            'commission_percentage', sp.service_commission_pct)
    from staff_pay sp where sp.staff_id = p_staff and public.ap_can(sp.owner_id, 'payroll_comp')
$$;
revoke all on function public.staff_pay_legacy(uuid) from public, anon;
grant execute on function public.staff_pay_legacy(uuid) to authenticated;

select payroll_engine.patch('public.import_staff(jsonb,boolean,boolean)'::regprocedure,
  'if v_pay in (''fixed'', ''commission'', ''both'') and v_pay is distinct from cur.salary_type then v_set := v_set || jsonb_build_object(''salary_type'', v_pay); v_ch := public.imp_change(v_ch, ''Pay type'', cur.salary_type, v_pay); end if;',
  'if public.ap_can(v_owner, ''payroll_comp'') and v_pay in (''fixed'', ''commission'', ''both'') and v_pay is distinct from (public.staff_pay_legacy(cur.id) ->> ''salary_type'') then v_set := v_set || jsonb_build_object(''salary_type'', v_pay); v_ch := public.imp_change(v_ch, ''Pay type'', public.staff_pay_legacy(cur.id) ->> ''salary_type'', v_pay); end if;');
select payroll_engine.patch('public.import_staff(jsonb,boolean,boolean)'::regprocedure,
  'if public.imp_num(r ->> ''fixed_salary'') is not null and round(public.imp_num(r ->> ''fixed_salary''), 2) is distinct from cur.fixed_amount then',
  'if public.ap_can(v_owner, ''payroll_comp'') and public.imp_num(r ->> ''fixed_salary'') is not null and round(public.imp_num(r ->> ''fixed_salary''), 2) is distinct from (public.staff_pay_legacy(cur.id) ->> ''fixed_amount'')::numeric then');
select payroll_engine.patch('public.import_staff(jsonb,boolean,boolean)'::regprocedure,
  'v_ch := public.imp_change(v_ch, ''Fixed salary'', cur.fixed_amount::text,',
  'v_ch := public.imp_change(v_ch, ''Fixed salary'', public.staff_pay_legacy(cur.id) ->> ''fixed_amount'',');
select payroll_engine.patch('public.import_staff(jsonb,boolean,boolean)'::regprocedure,
  'if public.imp_num(r ->> ''commission_pct'') is not null and round(public.imp_num(r ->> ''commission_pct''), 2) is distinct from cur.commission_percentage then',
  'if public.ap_can(v_owner, ''payroll_comp'') and public.imp_num(r ->> ''commission_pct'') is not null and round(public.imp_num(r ->> ''commission_pct''), 2) is distinct from (public.staff_pay_legacy(cur.id) ->> ''commission_percentage'')::numeric then');
select payroll_engine.patch('public.import_staff(jsonb,boolean,boolean)'::regprocedure,
  'v_ch := public.imp_change(v_ch, ''Commission %'', cur.commission_percentage::text,',
  'v_ch := public.imp_change(v_ch, ''Commission %'', public.staff_pay_legacy(cur.id) ->> ''commission_percentage'',');

-- ═══ Staff reports ═══════════════════════════════════════════════════════════════════════════════
-- Staff performance: commission comes from the commission engine (the same as pay runs) and is shown only to people
-- who may see payroll; everyone else gets the report without it.
create or replace function report_engine.r_staff_performance(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $function$
  with ok as (select public.ap_can(c.owner, 'payroll') v),
  p as (select * from report_engine.sales(c) where paid),
  ap as (select * from report_engine.appt_sales(c)),
  svc_cnt as (select p.staff_id, count(*) n from p join walk_in_services ws on ws.walk_in_id = p.id group by 1),
  u as (select staff_id, id, client_key, svc_net, prod_net, net from p
        union all select staff_id, id, client_key, net, 0, net from ap),
  g as (select staff_id, count(*) tx, count(distinct nullif(client_key, '')) clients, sum(svc_net) svc, sum(prod_net) prod, sum(net) net from u group by 1),
  tips as (select t.staff_id, sum(t.amount) amt from walk_in_tips t join p on p.id = t.walk_in_id group by 1),
  ab as (select staff_id, count(*) filter (where status = 'completed') done, count(*) filter (where status = 'no_show') ns,
                count(*) filter (where status <> 'cancelled') kept from report_engine.appts(c) group by 1),
  r as (select g.*, st.name, coalesce(sc.n, 0) + (select count(*) from ap where ap.staff_id is not distinct from g.staff_id) services,
               coalesce(tp.amt, 0) tips, coalesce(ab.done, 0) done, coalesce(ab.ns, 0) ns, coalesce(ab.kept, 0) kept,
               case when (select v from ok) and g.staff_id is not null then
                 (select (x ->> 'service_commission')::numeric + (x ->> 'product_commission')::numeric
                    from (select payroll_engine.commission(c.owner, g.staff_id, c.d0, c.d1) x) q) end commission
          from g left join staff st on st.id = g.staff_id left join svc_cnt sc on sc.staff_id is not distinct from g.staff_id
          left join tips tp on tp.staff_id is not distinct from g.staff_id left join ab on ab.staff_id is not distinct from g.staff_id)
  select report_engine.out('Staff performance',
    jsonb_build_array(report_engine.kpi('Net revenue', (select coalesce(sum(net), 0) from r)), report_engine.kpi('Services performed', (select coalesce(sum(services), 0) from r), 'int'),
      report_engine.kpi('Tips', (select coalesce(sum(tips), 0) from r)))
    || case when (select v from ok) then jsonb_build_array(report_engine.kpi('Commission earned', (select coalesce(sum(commission), 0) from r), 'money',
                   'From paid sales with each person’s commission rules — the same figures pay runs use.')) else '[]'::jsonb end,
    jsonb_build_array(report_engine.col('name', 'Staff'), report_engine.col('services', 'Services', 'int'), report_engine.col('clients', 'Clients', 'int'),
      report_engine.col('transactions', 'Sales', 'int'), report_engine.col('service_rev', 'Service revenue', 'money'), report_engine.col('product_rev', 'Product revenue', 'money'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('avg_ticket', 'Avg sale', 'money'), report_engine.col('tips', 'Tips', 'money'))
    || case when (select v from ok) then jsonb_build_array(report_engine.col('commission', 'Commission', 'money')) else '[]'::jsonb end
    || jsonb_build_array(report_engine.col('no_show_rate', 'No-show %', 'pct')),
    (select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name', coalesce(name, 'Unassigned'), 'services', services, 'clients', clients, 'transactions', tx,
            'service_rev', round(svc, 2), 'product_rev', round(prod, 2), 'net', round(net, 2), 'avg_ticket', round(net / nullif(tx, 0), 2), 'tips', round(tips, 2),
            'commission', round(commission, 2), 'no_show_rate', report_engine.pct(ns, kept))) order by net desc) from r),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'series', jsonb_build_array(jsonb_build_object('key', 'service_rev', 'label', 'Services'),
      jsonb_build_object('key', 'product_rev', 'label', 'Products')), 'stacked', true),
    jsonb_build_array('Each sale is credited to the stylist on the bill.')
    || case when (select v from ok) and c.br is not null then jsonb_build_array('Commission counts each person’s sales at every location, as their pay does.') else '[]'::jsonb end
    || report_engine.branch_note(c))
$function$;

-- Staff productivity: days present also counts days someone clocked in
create or replace function report_engine.r_staff_productivity(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $function$
  with p as (select staff_id, d, net, client_key, id from report_engine.sales(c) where paid
             union all select staff_id, d, net, client_key, id from report_engine.appt_sales(c)),
  svc as (select s.staff_id, count(*) n from report_engine.sales(c) s join walk_in_services ws on ws.walk_in_id = s.id where s.paid group by 1),
  att as (select staff_id, count(distinct d) present from (
            select staff_id, date d from attendance
             where owner_id = c.owner and date between c.d0 and c.d1 and status in ('present', 'late', 'half_day') and (c.br is null or branch_id = any (c.br))
            union all
            select staff_id, business_date from time_entries
             where owner_id = c.owner and business_date between c.d0 and c.d1 and (c.br is null or branch_id = any (c.br))) x group by 1),
  g as (select staff_id, count(distinct d) days, count(*) tx, count(distinct nullif(client_key, '')) clients, sum(net) net from p group by 1)
  select report_engine.out('Staff productivity',
    jsonb_build_array(report_engine.kpi('Avg revenue per working day', (select sum(net) / nullif(sum(days), 0) from g))),
    jsonb_build_array(report_engine.col('name', 'Staff'), report_engine.col('days', 'Days with sales', 'int'), report_engine.col('present', 'Days present', 'int'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('per_day', 'Revenue per day', 'money'), report_engine.col('sales_day', 'Sales per day', 'num'),
      report_engine.col('services_day', 'Services per day', 'num'), report_engine.col('clients', 'Clients', 'int')),
    (select jsonb_agg(jsonb_build_object('name', coalesce(st.name, 'Unassigned'), 'days', g.days, 'present', att.present, 'net', round(g.net, 2),
            'per_day', round(g.net / nullif(g.days, 0), 2), 'sales_day', round(g.tx::numeric / nullif(g.days, 0), 1),
            'services_day', round(coalesce(svc.n, 0)::numeric / nullif(g.days, 0), 1), 'clients', g.clients) order by g.net / nullif(g.days, 0) desc nulls last)
       from g left join staff st on st.id = g.staff_id left join att on att.staff_id = g.staff_id left join svc on svc.staff_id is not distinct from g.staff_id),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'series', jsonb_build_array(jsonb_build_object('key', 'per_day', 'label', 'Revenue per day'))),
    jsonb_build_array('Days with sales = days the stylist had at least one paid sale. Days present comes from Attendance (marked or clocked in).'))
$function$;

-- ═══ Grants ═════════════════════════════════════════════════════════════════════════════════════
do $$
declare f text;
begin
  -- the private engine: callable only from the functions above
  for f in select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'payroll_engine' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
  end loop;
  foreach f in array array[
    'public.ap_staff_ok(uuid)', 'public.ap_run_ok(uuid)', 'public.ap_context()', 'public.payroll_period_of(date)', 'public.attendance_settings_save(jsonb)', 'public.payroll_settings_save(jsonb)',
    'public.staff_pay_save(uuid,jsonb)', 'public.commission_rule_save(jsonb)', 'public.commission_rule_delete(uuid)',
    'public.att_day(date,uuid)', 'public.att_clock(uuid,text,uuid,text)', 'public.att_mark(uuid[],date,text,text,text)',
    'public.att_correct(jsonb)', 'public.att_correction_decide(uuid,boolean,text)', 'public.att_corrections_list(text,date,date)', 'public.att_timesheet(date,date,uuid,uuid)',
    'public.payroll_generate(date,date,uuid)', 'public.payroll_preview(uuid,date,date)', 'public.payroll_runs_list(integer)',
    'public.payroll_run_approve(uuid)', 'public.payroll_run_reopen(uuid)', 'public.payroll_run_discard(uuid)',
    'public.payroll_mark_paid(uuid[],text,date,text)', 'public.payroll_unmark_paid(uuid)',
    'public.payroll_adjustment_save(jsonb)', 'public.payroll_adjustment_decide(uuid,boolean,text)', 'public.payroll_adjustment_delete(uuid)',
    'public.payroll_payslip(uuid)', 'public.payroll_insights(date,date)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

drop function payroll_engine.patch(regprocedure, text, text);
