-- ============================================================================
-- SnipForce — Users & roles, branch access, retail sales and accounting
-- (2026-11-29)
--
--  1. Custom roles: owners create roles (name + page access + appointment
--     visibility + delete rights) and assign one role to many users. Staff
--     (people who do services) stay separate from users (people who log in).
--     Fixes: every login used to be saved as role 'staff', so cashiers saw
--     "No appointments assigned to you" and could not submit reviews.
--  2. Branch access: a user can be given all branches or any selection of
--     branches. Enforced in the database (restrictive RLS) for appointments,
--     sales and expenses.
--  3. Retail products at checkout: products have a selling price; checkout can
--     sell products alongside services; stock goes down automatically.
--  4. Costing: every stock movement records its unit cost; receiving stock
--     updates the weighted-average cost.
--  5. Refunds: a sale can be refunded (products go back on the shelf).
--  6. Reports: pnl_report() and sales_report() compute revenue (services vs
--     products), cost of goods used/sold, write-offs, expenses and payroll in
--     the database. Stock purchases are an asset, not an expense, until used.
--
-- Run after 20261129d_clients_inventory_memberships.sql. Safe to run again.
-- ============================================================================

-- ─── 0. Permission helpers ──────────────────────────────────────────────────
-- Active team member of p_owner whose role grants p_perm (owners are handled
-- by the existing "auth.uid() = user_id" part of each policy).
create or replace function public.member_can(p_owner uuid, p_perm text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from salon_members m
     where m.member_user_id = auth.uid() and m.owner_id = p_owner and m.status = 'active'
       and (p_perm is null or coalesce(m.permissions, '[]'::jsonb) ? p_perm)
  )
$$;
grant execute on function public.member_can(uuid, text) to authenticated;

-- Managers (roles allowed to delete records)
create or replace function public.member_is_manager(p_owner uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from salon_members m
     where m.member_user_id = auth.uid() and m.owner_id = p_owner and m.status = 'active'
       and m.role in ('manager', 'regional_manager')
  )
$$;
grant execute on function public.member_is_manager(uuid) to authenticated;

-- ─── 1. Roles ───────────────────────────────────────────────────────────────
create table if not exists public.team_roles (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references public.profiles(id) on delete cascade,
  name              text not null check (length(trim(name)) between 1 and 60),
  description       text,
  permissions       text[] not null default '{}',
  appointment_scope text not null default 'all' check (appointment_scope in ('all', 'own')),
  can_delete        boolean not null default false,
  created_at        timestamptz not null default now()
);
create unique index if not exists idx_team_roles_owner_name on public.team_roles (owner_id, lower(name));

alter table public.team_roles enable row level security;
drop policy if exists "Team reads roles" on public.team_roles;
create policy "Team reads roles" on public.team_roles
  for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Owner manages roles" on public.team_roles;
create policy "Owner manages roles" on public.team_roles
  for all using (owner_id = auth.uid()) with check (owner_id = auth.uid());
grant select, insert, update, delete on public.team_roles to authenticated, service_role;

alter table public.salon_members add column if not exists role_id uuid references public.team_roles(id) on delete set null;
alter table public.salon_members add column if not exists branch_ids uuid[];

-- The legacy role column keeps every existing rule working:
--   own appointments only → 'staff', can delete → 'manager', otherwise 'receptionist'
create or replace function public.role_level(p_scope text, p_can_delete boolean)
returns text language sql immutable as $$
  select case when p_scope = 'own' then 'staff' when p_can_delete then 'manager' else 'receptionist' end
$$;

create or replace function public.sync_member_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare r team_roles%rowtype;
begin
  if new.role_id is not null then
    select * into r from team_roles where id = new.role_id;
    if r.id is null or r.owner_id <> new.owner_id then
      raise exception 'ROLE_NOT_FOUND';
    end if;
    new.role := public.role_level(r.appointment_scope, r.can_delete);
    new.permissions := to_jsonb(r.permissions);
  end if;
  -- callers that only set the old single branch column still work
  if tg_op = 'INSERT' then
    if new.branch_ids is null and new.branch_id is not null then new.branch_ids := array[new.branch_id]; end if;
  elsif new.branch_id is distinct from old.branch_id and new.branch_ids is not distinct from old.branch_ids then
    new.branch_ids := case when new.branch_id is null then null else array[new.branch_id] end;
  end if;
  -- keep the old single-branch column in step (first selected branch)
  if new.branch_ids is not null and cardinality(new.branch_ids) = 0 then new.branch_ids := null; end if;
  new.branch_id := case when new.branch_ids is null then null else new.branch_ids[1] end;
  return new;
end;
$$;
drop trigger if exists trg_sync_member_role on public.salon_members;
create trigger trg_sync_member_role before insert or update on public.salon_members
  for each row execute function public.sync_member_role();

-- Editing a role updates everyone who has it
create or replace function public.propagate_role_change()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update salon_members
     set role = public.role_level(new.appointment_scope, new.can_delete),
         permissions = to_jsonb(new.permissions)
   where role_id = new.id;
  return new;
end;
$$;
drop trigger if exists trg_propagate_role_change on public.team_roles;
create trigger trg_propagate_role_change after update on public.team_roles
  for each row execute function public.propagate_role_change();

-- Starter roles (owners can edit, rename, delete or add more)
create or replace function public.ensure_default_roles(p_owner uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare v_owner uuid := coalesce(p_owner, auth.uid());
begin
  if v_owner is null then return; end if;
  if p_owner is not null and not public.is_service_role() and p_owner <> auth.uid() then raise exception 'NOT_ALLOWED'; end if;
  if exists (select 1 from team_roles where owner_id = v_owner) then return; end if;
  insert into team_roles (owner_id, name, description, permissions, appointment_scope, can_delete) values
    (v_owner, 'Manager', 'Runs a branch: everything except billing, settings, users and payroll.',
      array['dashboard','calendar','appointments','walkin','clients','memberships','reviews','services','inventory','staff','performance','attendance','expenses','reports_pnl','branches'], 'all', true),
    (v_owner, 'Receptionist', 'Front desk: calendar, bookings, checkout and clients.',
      array['calendar','appointments','walkin','clients','memberships','reviews'], 'all', false),
    (v_owner, 'Cashier', 'Takes payments and checks clients in.',
      array['calendar','appointments','walkin','clients','memberships'], 'all', false),
    (v_owner, 'Stylist', 'Sees only the appointments assigned to them.',
      array['calendar','appointments'], 'own', false);
end;
$$;
grant execute on function public.ensure_default_roles(uuid) to authenticated;

-- Move existing users onto roles (keeps what they could already open)
do $$
declare
  m record;
  v_role uuid;
  v_perms text[];
  v_scope text;
  v_n int;
begin
  for m in select * from salon_members where role_id is null loop
    perform public.ensure_default_roles(m.owner_id);
    v_perms := coalesce((select array_agg(x order by x) from jsonb_array_elements_text(coalesce(m.permissions, '[]'::jsonb)) x), '{}');
    v_role := null;
    if m.role in ('manager', 'regional_manager') then
      select id into v_role from team_roles where owner_id = m.owner_id and name = 'Manager';
    elsif m.role = 'receptionist' then
      select id into v_role from team_roles where owner_id = m.owner_id and name = 'Receptionist';
    elsif m.role = 'cashier' then
      select id into v_role from team_roles where owner_id = m.owner_id and name = 'Cashier';
    end if;
    if v_role is null then
      -- logins created from the old Team page: role 'staff' + a list of pages
      v_scope := case when m.staff_id is not null and v_perms <@ array['appointments','calendar'] then 'own' else 'all' end;
      if cardinality(v_perms) = 0 then v_perms := array['calendar','appointments','walkin','clients']; end if;
      select id into v_role from team_roles
       where owner_id = m.owner_id and appointment_scope = v_scope
         and (select array_agg(x order by x) from unnest(permissions) x) = v_perms
       limit 1;
      if v_role is null then
        select count(*) into v_n from team_roles where owner_id = m.owner_id and name like 'Custom access%';
        insert into team_roles (owner_id, name, description, permissions, appointment_scope, can_delete)
        values (m.owner_id, 'Custom access' || case when v_n > 0 then ' ' || (v_n + 1) else '' end,
                'Created from an existing login''s settings.', v_perms, v_scope, false)
        returning id into v_role;
      end if;
    end if;
    update salon_members
       set role_id = v_role,
           branch_ids = case when m.branch_id is not null then array[m.branch_id] else null end
     where id = m.id;
  end loop;
end $$;

-- Users are linked to a staff profile only when needed ("own appointments")
-- — the trigger above maps everything else to branch-wide visibility.

-- Team members may save clients and reviews during checkout whatever their role
drop policy if exists clients_insert on public.clients;
create policy clients_insert on public.clients for insert
  with check (auth.uid() = user_id or public.member_can(user_id, null));
drop policy if exists clients_update on public.clients;
create policy clients_update on public.clients for update
  using (auth.uid() = user_id or public.member_can(user_id, null));
drop policy if exists reviews_insert on public.reviews;
create policy reviews_insert on public.reviews for insert
  with check (auth.uid() = user_id or public.member_can(user_id, null));

-- Expenses: anyone with Expenses access can add (needs owner approval); managers edit/delete
-- (the older blanket "any team member" policies are replaced by these)
drop policy if exists "Insert salon expenses" on public.expenses;
drop policy if exists "Update salon expenses" on public.expenses;
drop policy if exists "Delete salon expenses" on public.expenses;
drop policy if exists "Delete salon clients" on public.clients;
drop policy if exists expenses_insert on public.expenses;
create policy expenses_insert on public.expenses for insert
  with check (auth.uid() = user_id or public.member_can(user_id, 'expenses'));
drop policy if exists expenses_update on public.expenses;
create policy expenses_update on public.expenses for update
  using (auth.uid() = user_id or public.member_is_manager(user_id));
drop policy if exists expenses_delete on public.expenses;
create policy expenses_delete on public.expenses for delete
  using (auth.uid() = user_id or public.member_is_manager(user_id));

create or replace function public.expense_approval_default()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- only the owner's own entries are approved straight away
  if auth.uid() is not null and auth.uid() is distinct from new.user_id then
    new.approval_status := 'pending';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_expense_approval_default on public.expenses;
create trigger trg_expense_approval_default before insert on public.expenses
  for each row execute function public.expense_approval_default();

-- Inventory: anyone whose role includes Inventory
drop policy if exists inventory_items_insert on public.inventory_items;
create policy inventory_items_insert on public.inventory_items for insert
  with check (auth.uid() = user_id or public.member_can(user_id, 'inventory'));
drop policy if exists inventory_items_update on public.inventory_items;
create policy inventory_items_update on public.inventory_items for update
  using (auth.uid() = user_id or public.member_can(user_id, 'inventory'));
drop policy if exists inventory_items_delete on public.inventory_items;
create policy inventory_items_delete on public.inventory_items for delete
  using (auth.uid() = user_id or public.member_is_manager(user_id));
drop policy if exists stock_adj_insert on public.stock_adjustments;
create policy stock_adj_insert on public.stock_adjustments for insert
  with check (auth.uid() = user_id or public.member_can(user_id, 'inventory'));

-- ─── 2. Branch access ───────────────────────────────────────────────────────
create or replace function public.can_access_branch(p_branch uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select p_branch is null
      or public.is_service_role()
      or not exists (select 1 from salon_members m where m.member_user_id = auth.uid() and m.status = 'active')
      or exists (
        select 1 from salon_members m
         where m.member_user_id = auth.uid() and m.status = 'active'
           and (m.branch_ids is null or p_branch = any (m.branch_ids))
      )
$$;
grant execute on function public.can_access_branch(uuid) to authenticated, anon;

-- The branches the signed-in user may use (null = all)
create or replace function public.my_branch_ids()
returns uuid[]
language sql stable security definer
set search_path = public
as $$
  select m.branch_ids from salon_members m where m.member_user_id = auth.uid() and m.status = 'active' limit 1
$$;
grant execute on function public.my_branch_ids() to authenticated;

-- Restrictive policies are ANDed with the existing ones (owners are unaffected)
drop policy if exists "Branch access" on public.appointments;
create policy "Branch access" on public.appointments as restrictive for all
  using (public.can_access_branch(branch_id)) with check (public.can_access_branch(branch_id));
drop policy if exists "Branch access" on public.walk_ins;
create policy "Branch access" on public.walk_ins as restrictive for all
  using (public.can_access_branch(branch_id)) with check (public.can_access_branch(branch_id));
drop policy if exists "Branch access" on public.expenses;
create policy "Branch access" on public.expenses as restrictive for all
  using (public.can_access_branch(branch_id)) with check (public.can_access_branch(branch_id));

-- ─── 3. Retail products ─────────────────────────────────────────────────────
alter table public.inventory_items add column if not exists selling_price numeric check (selling_price is null or selling_price >= 0);
alter table public.inventory_items add column if not exists sell_in_pos boolean not null default false;

alter table public.walk_ins add column if not exists service_total numeric;
alter table public.walk_ins add column if not exists product_total numeric not null default 0;
update public.walk_ins set service_total = subtotal where service_total is null;

create table if not exists public.walk_in_products (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  walk_in_id  uuid not null references public.walk_ins(id) on delete cascade,
  item_id     uuid references public.inventory_items(id) on delete set null,
  name        text not null,
  quantity    numeric not null check (quantity > 0),
  unit_price  numeric not null check (unit_price >= 0),
  unit_cost   numeric not null default 0,
  total       numeric not null,
  created_at  timestamptz not null default now()
);
create index if not exists idx_walk_in_products_walkin on public.walk_in_products(walk_in_id);
create index if not exists idx_walk_in_products_owner on public.walk_in_products(user_id, created_at);
alter table public.walk_in_products enable row level security;
drop policy if exists "Team reads product lines" on public.walk_in_products;
create policy "Team reads product lines" on public.walk_in_products
  for select using (user_id = public.get_effective_owner_id());
drop policy if exists "Team adds product lines" on public.walk_in_products;
create policy "Team adds product lines" on public.walk_in_products
  for insert with check (user_id = public.get_effective_owner_id()
    and exists (select 1 from public.walk_ins w where w.id = walk_in_products.walk_in_id and w.user_id = walk_in_products.user_id));
drop policy if exists "Owner removes product lines" on public.walk_in_products;
create policy "Owner removes product lines" on public.walk_in_products
  for delete using (user_id = auth.uid());
grant select, insert, delete on public.walk_in_products to authenticated;
grant all on public.walk_in_products to service_role;

-- ─── 4. Costing ─────────────────────────────────────────────────────────────
alter table public.stock_adjustments add column if not exists unit_cost numeric;
update public.stock_adjustments s set unit_cost = i.cost_price
  from public.inventory_items i where i.id = s.item_id and s.unit_cost is null;

-- Selling a product: price/cost/name taken from the product, stock goes down
create or replace function public.sell_product_line()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare it inventory_items%rowtype; v_new numeric;
begin
  if new.item_id is null then return new; end if;
  select * into it from inventory_items where id = new.item_id and user_id = new.user_id for update;
  if it.id is null then raise exception 'PRODUCT_NOT_FOUND'; end if;
  new.name := it.name;
  new.unit_cost := coalesce(it.cost_price, 0);
  new.total := round(new.quantity * new.unit_price, 2);
  update inventory_items set quantity = greatest(0, coalesce(quantity, 0) - new.quantity) where id = it.id returning quantity into v_new;
  insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, walk_in_id, unit_cost)
  values (new.user_id, it.id, -new.quantity, 'Sold at checkout', 'Checkout', 'sold', v_new, new.walk_in_id, new.unit_cost);
  return new;
end;
$$;
drop trigger if exists trg_sell_product_line on public.walk_in_products;
create trigger trg_sell_product_line before insert on public.walk_in_products
  for each row execute function public.sell_product_line();

-- Service consumption now records the cost of what was used
create or replace function public.consume_service_products()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare r record; v_new numeric;
begin
  for r in
    select sp.item_id, sp.quantity, s.name as service_name, i.cost_price
      from service_products sp join services s on s.id = sp.service_id join inventory_items i on i.id = sp.item_id
     where sp.service_id = new.service_id and sp.owner_id = new.user_id
  loop
    update inventory_items set quantity = greatest(0, coalesce(quantity, 0) - r.quantity)
     where id = r.item_id and user_id = new.user_id
     returning quantity into v_new;
    if found then
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, walk_in_id, unit_cost)
      values (new.user_id, r.item_id, -r.quantity, 'Used for ' || r.service_name, 'Automatic', 'service', v_new, new.walk_in_id, coalesce(r.cost_price, 0));
    end if;
  end loop;
  return new;
end;
$$;

-- adjust_stock gains an optional unit cost for deliveries (weighted-average cost)
drop function if exists public.adjust_stock(uuid, text, numeric, numeric, text);
create or replace function public.adjust_stock(p_item uuid, p_kind text, p_delta numeric, p_set_to numeric default null, p_note text default null, p_unit_cost numeric default null)
returns numeric
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_item inventory_items%rowtype;
  v_new numeric;
  v_change numeric;
  v_who text;
  v_cost numeric;
begin
  select * into v_item from inventory_items where id = p_item for update;
  if v_item.id is null or v_item.user_id is distinct from v_owner then raise exception 'NOT_ALLOWED'; end if;
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'inventory') then raise exception 'NOT_ALLOWED'; end if;
  if p_kind not in ('received', 'used', 'sold', 'damaged', 'count') then raise exception 'BAD_KIND'; end if;

  if p_kind = 'count' then
    if p_set_to is null or p_set_to < 0 then raise exception 'BAD_QUANTITY'; end if;
    v_new := p_set_to;
  else
    if p_delta is null or p_delta = 0 then raise exception 'BAD_QUANTITY'; end if;
    v_new := greatest(0, coalesce(v_item.quantity, 0) + case when p_kind = 'received' then abs(p_delta) else -abs(p_delta) end);
  end if;
  v_change := v_new - coalesce(v_item.quantity, 0);

  v_cost := coalesce(v_item.cost_price, 0);
  if p_kind = 'received' and p_unit_cost is not null and p_unit_cost >= 0 then
    -- weighted average of what was on the shelf and what just arrived
    v_cost := case when coalesce(v_item.quantity, 0) + abs(p_delta) > 0
                   then round((coalesce(v_item.quantity, 0) * coalesce(v_item.cost_price, 0) + abs(p_delta) * p_unit_cost) / (coalesce(v_item.quantity, 0) + abs(p_delta)), 4)
                   else p_unit_cost end;
    update inventory_items set quantity = v_new, cost_price = v_cost where id = p_item;
  else
    update inventory_items set quantity = v_new where id = p_item;
  end if;

  select coalesce(display_name, email) into v_who from salon_members where member_user_id = auth.uid() and owner_id = v_owner limit 1;
  insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, unit_cost)
  values (v_owner, p_item, v_change,
          coalesce(nullif(trim(p_note), ''), case p_kind when 'received' then 'Stock received' when 'used' then 'Used in salon' when 'sold' then 'Sold to client' when 'damaged' then 'Damaged / expired' else 'Stock count' end),
          coalesce(v_who, 'Owner'), p_kind, v_new,
          case when p_kind = 'received' and p_unit_cost is not null then p_unit_cost else coalesce(v_item.cost_price, 0) end);
  return v_new;
end;
$$;
revoke all on function public.adjust_stock(uuid, text, numeric, numeric, text, numeric) from public, anon;
grant execute on function public.adjust_stock(uuid, text, numeric, numeric, text, numeric) to authenticated;

-- ─── 5. Refunds ─────────────────────────────────────────────────────────────
alter table public.walk_ins drop constraint if exists walk_ins_payment_status_check;
alter table public.walk_ins add constraint walk_ins_payment_status_check check (payment_status in ('unpaid', 'paid', 'refunded'));
alter table public.walk_ins add column if not exists refunded_at timestamptz;
alter table public.walk_ins add column if not exists refund_reason text;

create or replace function public.refund_sale(p_walk_in uuid, p_reason text default null, p_restock boolean default true)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  w walk_ins%rowtype;
  r record;
  v_new numeric;
begin
  select * into w from walk_ins where id = p_walk_in for update;
  if w.id is null or w.user_id is distinct from v_owner or not public.can_access_branch(w.branch_id) then raise exception 'NOT_ALLOWED'; end if;
  if auth.uid() <> v_owner and not public.member_is_manager(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if w.payment_status = 'refunded' then raise exception 'ALREADY_REFUNDED'; end if;

  update walk_ins set payment_status = 'refunded', refunded_at = now(), refund_reason = nullif(trim(p_reason), '') where id = w.id;

  if p_restock then
    for r in select item_id, quantity, unit_cost from walk_in_products where walk_in_id = w.id and item_id is not null loop
      update inventory_items set quantity = coalesce(quantity, 0) + r.quantity where id = r.item_id returning quantity into v_new;
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, walk_in_id, unit_cost)
      values (v_owner, r.item_id, r.quantity, 'Returned (refund)', 'Refund', 'sold', v_new, w.id, r.unit_cost);
    end loop;
  end if;
  -- loyalty earned on the sale is taken back
  if w.client_phone is not null then
    update clients c set loyalty_balance = greatest(0, coalesce(c.loyalty_balance, 0) - coalesce((
             select sum(amount) from loyalty_transactions t where t.reference_id = w.id and t.transaction_type = 'earned'), 0))
     where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(w.client_phone);
  end if;
end;
$$;
grant execute on function public.refund_sale(uuid, text, boolean) to authenticated;

-- ─── 6. Reports ─────────────────────────────────────────────────────────────
-- Sales split into services and products, net of discounts, excluding tax.
create or replace function public.sales_report(p_from date, p_to date, p_branch uuid default null)
returns json
language plpgsql stable
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out json;
begin
  if v_owner is null then return null; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  with s as (
    select w.*,
           (w.created_at at time zone v_tz)::date as d,
           coalesce(w.subtotal, 0) as gross,
           coalesce(w.product_total, 0) as prod_gross,
           greatest(coalesce(w.subtotal, 0) - coalesce(w.product_total, 0), 0) as svc_gross,
           coalesce(w.total, 0) - coalesce(w.tax_amount, 0) as net
      from walk_ins w
     where w.user_id = v_owner
       and (w.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or w.branch_id = p_branch)
  ),
  paid as (
    select *, case when gross > 0 then net * prod_gross / gross else 0 end as prod_net,
              case when gross > 0 then net * svc_gross / gross else net end as svc_net
      from s where payment_status = 'paid'
  ),
  svc_lines as (   -- each service line's share of its sale's net amount
    select ws.service_id, sv.name, p.id as sale_id,
           sv.price::numeric as list_price,
           p.svc_net * sv.price / nullif(sum(sv.price) over (partition by p.id), 0) as amount
      from paid p join walk_in_services ws on ws.walk_in_id = p.id join services sv on sv.id = ws.service_id
  ),
  prod_lines as (
    select l.item_id, l.name, l.quantity, p.id as sale_id,
           p.prod_net * l.total / nullif(sum(l.total) over (partition by p.id), 0) as amount,
           l.quantity * l.unit_cost as cost
      from paid p join walk_in_products l on l.walk_in_id = p.id
  ),
  -- appointments marked paid outside checkout (older records) count as service sales
  appt as (
    select coalesce(sum(greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0)), 0) as amt, count(*) as n
      from appointments a
     where a.user_id = v_owner and a.payment_status = 'paid' and coalesce(a.status, '') <> 'cancelled'
       and a.appointment_date between p_from and p_to
       and (p_branch is null or a.branch_id = p_branch)
       and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
       and not exists (select 1 from walk_ins w where w.user_id = v_owner and w.appointment_id is null
                         and public.phone_key(w.client_phone) = public.phone_key(a.client_phone)
                         and (w.created_at at time zone v_tz)::date = a.appointment_date)
  ),
  memb as (
    select coalesce(sum(t.amount), 0) as amt from membership_transactions t
     where t.owner_id = v_owner and t.type = 'payment'
       and (t.created_at at time zone v_tz)::date between p_from and p_to
       and p_branch is null
  )
  select json_build_object(
    'from', p_from, 'to', p_to,
    'sales', (select count(*) from paid) + (select n from appt),
    'refunds', (select count(*) from s where payment_status = 'refunded'),
    'refunded_amount', (select coalesce(sum(net), 0) from s where payment_status = 'refunded'),
    'gross', (select coalesce(sum(gross), 0) from paid),
    'discounts', (select coalesce(sum(discount_amount), 0) + coalesce(sum(loyalty_redeemed), 0) from paid),
    'tax', (select coalesce(sum(tax_amount), 0) from paid),
    'services', (select coalesce(round(sum(svc_net), 2), 0) from paid) + (select amt from appt),
    'products', (select coalesce(round(sum(prod_net), 2), 0) from paid),
    'memberships', (select amt from memb),
    'total', (select coalesce(round(sum(net), 2), 0) from paid) + (select amt from appt) + (select amt from memb),
    'by_service', coalesce((select json_agg(x order by x.amount desc) from (
        select service_id as id, name, count(*)::int as qty, round(sum(amount), 2) as amount from svc_lines group by service_id, name) x), '[]'::json),
    'by_product', coalesce((select json_agg(x order by x.amount desc) from (
        select item_id as id, name, sum(quantity) as qty, round(sum(amount), 2) as amount, round(sum(cost), 2) as cost from prod_lines group by item_id, name) x), '[]'::json),
    'by_day', coalesce((select json_agg(x order by x.d) from (
        select d, round(sum(svc_net), 2) as services, round(sum(prod_net), 2) as products from paid group by d) x), '[]'::json),
    'by_method', coalesce((select json_agg(x order by x.amount desc) from (
        select coalesce(payment_method, 'other') as method, round(sum(total), 2) as amount, count(*)::int as n from paid group by 1) x), '[]'::json)
  ) into v_out;
  return v_out;
end;
$$;
grant execute on function public.sales_report(date, date, uuid) to authenticated;

-- Profit & loss: revenue − cost of products used/sold − write-offs − expenses − payroll.
-- Stock purchases are not expenses here: they become cost when the stock is used or sold.
create or replace function public.pnl_report(p_from date, p_to date, p_branch uuid default null)
returns json
language plpgsql stable
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_sales json;
  v_cogs_service numeric; v_cogs_sold numeric; v_cogs_used numeric; v_writeoffs numeric;
  v_purchases numeric; v_stock_value numeric;
  v_exp json; v_exp_total numeric; v_payroll numeric; v_revenue numeric;
begin
  if v_owner is null then return null; end if;
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl') then raise exception 'NOT_ALLOWED'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  v_sales := public.sales_report(p_from, p_to, p_branch);
  v_revenue := coalesce((v_sales->>'total')::numeric, 0);

  -- stock movements in the period, valued at the cost recorded on each movement
  select
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, 0)) filter (where a.kind = 'service'), 0),
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, 0)) filter (where a.kind = 'sold'), 0),
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, 0)) filter (where a.kind = 'used'), 0),
    coalesce(sum(-a.adjustment * coalesce(a.unit_cost, 0)) filter (where a.kind in ('damaged', 'count')), 0),
    coalesce(sum(a.adjustment * coalesce(a.unit_cost, 0)) filter (where a.kind = 'received'), 0)
    into v_cogs_service, v_cogs_sold, v_cogs_used, v_writeoffs, v_purchases
    from stock_adjustments a
    left join walk_ins w on w.id = a.walk_in_id
   where a.user_id = v_owner
     and (a.created_at at time zone v_tz)::date between p_from and p_to
     and (p_branch is null or w.branch_id = p_branch);

  select coalesce(sum(coalesce(quantity, 0) * coalesce(cost_price, 0)), 0) into v_stock_value
    from inventory_items where user_id = v_owner;

  -- operating expenses (approved, in the period, excluding stock purchases)
  select coalesce(json_agg(x order by x.amount desc), '[]'::json), coalesce(sum(x.amount), 0) into v_exp, v_exp_total from (
    select category, round(sum(amount), 2) as amount, count(*)::int as n
      from expenses
     where user_id = v_owner
       and expense_date between p_from and p_to
       and coalesce(approval_status, 'approved') = 'approved'
       and category <> 'inventory'
       and (p_branch is null or branch_id = p_branch)
     group by category) x;

  -- payroll for months that overlap the period (business-wide)
  select coalesce(sum(total_payable), 0) into v_payroll from payroll_entries
   where user_id = v_owner and p_branch is null
     and month between date_trunc('month', p_from)::date and p_to;

  return json_build_object(
    'from', p_from, 'to', p_to, 'branch', p_branch,
    'sales', v_sales,
    'revenue', v_revenue,
    'cogs', json_build_object('services', round(v_cogs_service, 2), 'products_sold', round(v_cogs_sold, 2), 'salon_use', round(v_cogs_used, 2),
                              'total', round(v_cogs_service + v_cogs_sold + v_cogs_used, 2)),
    'gross_profit', round(v_revenue - v_cogs_service - v_cogs_sold - v_cogs_used, 2),
    'writeoffs', round(v_writeoffs, 2),
    'expenses', v_exp,
    'expenses_total', round(v_exp_total, 2),
    'payroll', round(v_payroll, 2),
    'net_profit', round(v_revenue - v_cogs_service - v_cogs_sold - v_cogs_used - v_writeoffs - v_exp_total - v_payroll, 2),
    'stock_purchases', round(v_purchases, 2),
    'stock_value', round(v_stock_value, 2),
    'pending_expenses', (select count(*) from expenses where user_id = v_owner and expense_date between p_from and p_to and approval_status = 'pending')
  );
end;
$$;
grant execute on function public.pnl_report(date, date, uuid) to authenticated;
