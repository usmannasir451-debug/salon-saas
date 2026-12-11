-- ============================================================================
-- Inventory: stock per location, suppliers, purchases, returns, transfers and
-- expiry batches (December 2026)
--
-- One rule: every stock change is a row in stock_adjustments (the ledger).
-- A trigger on that table keeps everything else in step:
--   * stock_levels   — quantity of each product at each location
--   * stock_batches  — what's left of each delivery, with its expiry date
--   * inventory_items.quantity — the salon-wide total (sum of locations), kept
--     so every existing screen and report keeps working unchanged
-- Sales, service usage and refunds already write to the ledger (with the sale's
-- location); the new functions below do the rest.
--
-- Safe to run more than once.
-- ============================================================================

-- ─── 1. Columns on existing tables ──────────────────────────────────────────
alter table public.stock_adjustments add column if not exists branch_id   uuid references public.branches(id) on delete set null;
alter table public.stock_adjustments add column if not exists purchase_id uuid;
alter table public.stock_adjustments add column if not exists supplier_id uuid;
alter table public.stock_adjustments add column if not exists transfer_id uuid;
create index if not exists idx_stock_adj_branch on public.stock_adjustments(user_id, branch_id, created_at desc);
create index if not exists idx_stock_adj_item on public.stock_adjustments(item_id, created_at desc);

alter table public.stock_adjustments drop constraint if exists stock_adjustments_kind_check;
alter table public.stock_adjustments add constraint stock_adjustments_kind_check
  check (kind is null or kind in ('received', 'used', 'service', 'sold', 'damaged', 'count', 'transfer_out', 'transfer_in', 'returned'));

-- ─── 2. Suppliers ───────────────────────────────────────────────────────────
create table if not exists public.suppliers (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  name         text not null check (length(btrim(name)) between 1 and 120),
  contact_name text,
  phone        text,
  email        text,
  address      text,
  notes        text,
  is_active    boolean not null default true,
  created_at   timestamptz not null default now()
);
create unique index if not exists uq_suppliers_name on public.suppliers(owner_id, lower(btrim(name)));
alter table public.suppliers enable row level security;
drop policy if exists "Team reads suppliers" on public.suppliers;
create policy "Team reads suppliers" on public.suppliers for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Inventory team adds suppliers" on public.suppliers;
create policy "Inventory team adds suppliers" on public.suppliers for insert
  with check (owner_id = auth.uid() or public.member_can(owner_id, 'inventory'));
drop policy if exists "Inventory team edits suppliers" on public.suppliers;
create policy "Inventory team edits suppliers" on public.suppliers for update
  using (owner_id = auth.uid() or public.member_can(owner_id, 'inventory'))
  with check (owner_id = auth.uid() or public.member_can(owner_id, 'inventory'));
drop policy if exists "Managers delete suppliers" on public.suppliers;
create policy "Managers delete suppliers" on public.suppliers for delete
  using (owner_id = auth.uid() or public.member_is_manager(owner_id));
grant select, insert, update, delete on public.suppliers to authenticated, service_role;

alter table public.inventory_items add column if not exists supplier_id uuid references public.suppliers(id) on delete set null;

-- the old free-text supplier becomes a supplier record (once)
insert into public.suppliers (owner_id, name)
select distinct i.user_id, btrim(i.supplier)
  from public.inventory_items i
 where nullif(btrim(i.supplier), '') is not null and i.user_id is not null
on conflict do nothing;
update public.inventory_items i set supplier_id = s.id
  from public.suppliers s
 where i.supplier_id is null and nullif(btrim(i.supplier), '') is not null
   and s.owner_id = i.user_id and lower(btrim(s.name)) = lower(btrim(i.supplier));

-- ─── 3. Purchases (deliveries in) and returns to suppliers ─────────────────
create table if not exists public.purchases (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  branch_id    uuid references public.branches(id) on delete set null,
  supplier_id  uuid references public.suppliers(id) on delete set null,
  kind         text not null default 'purchase' check (kind in ('purchase', 'return')),
  reference    text,
  purchased_on date not null default current_date,
  notes        text,
  total        numeric(12,2) not null default 0,
  expense_id   uuid references public.expenses(id) on delete set null,
  created_by   uuid,
  created_at   timestamptz not null default now()
);
create index if not exists idx_purchases_owner on public.purchases(owner_id, purchased_on desc);
create table if not exists public.purchase_lines (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references auth.users(id) on delete cascade,
  purchase_id uuid not null references public.purchases(id) on delete cascade,
  item_id     uuid references public.inventory_items(id) on delete set null,
  name        text,
  quantity    numeric not null check (quantity > 0),
  unit_cost   numeric(12,4) not null default 0 check (unit_cost >= 0),
  expiry_date date
);
create index if not exists idx_purchase_lines_purchase on public.purchase_lines(purchase_id);

-- ─── 4. Stock per location and expiry batches ───────────────────────────────
create table if not exists public.stock_levels (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users(id) on delete cascade,
  item_id    uuid not null references public.inventory_items(id) on delete cascade,
  branch_id  uuid references public.branches(id) on delete cascade,
  quantity   numeric not null default 0,
  updated_at timestamptz not null default now()
);
create unique index if not exists uq_stock_levels on public.stock_levels(item_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists idx_stock_levels_owner on public.stock_levels(owner_id, branch_id);

create table if not exists public.stock_batches (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references auth.users(id) on delete cascade,
  item_id           uuid not null references public.inventory_items(id) on delete cascade,
  branch_id         uuid references public.branches(id) on delete cascade,
  purchase_id       uuid references public.purchases(id) on delete set null,
  expiry_date       date,
  quantity_received numeric not null default 0,
  quantity_left     numeric not null default 0 check (quantity_left >= 0),
  created_at        timestamptz not null default now()
);
create index if not exists idx_stock_batches_item on public.stock_batches(item_id, branch_id) where quantity_left > 0;
create index if not exists idx_stock_batches_expiry on public.stock_batches(owner_id, expiry_date) where quantity_left > 0 and expiry_date is not null;

-- read access: the salon's team; location limits as everywhere else; writes only through the functions below
do $$
declare t text;
begin
  foreach t in array array['stock_levels', 'stock_batches', 'purchases', 'purchase_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Team reads" on public.%I', t);
    execute format('create policy "Team reads" on public.%I for select using (owner_id = public.get_effective_owner_id())', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
  foreach t in array array['stock_levels', 'stock_batches', 'purchases'] loop
    execute format('drop policy if exists "Branch access" on public.%I', t);
    execute format('create policy "Branch access" on public.%I as restrictive for all
      using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()))
      with check ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()))', t);
  end loop;
end $$;
drop policy if exists "Branch access" on public.purchase_lines;
create policy "Branch access" on public.purchase_lines as restrictive for all
  using (exists (select 1 from public.purchases p where p.id = purchase_id));   -- visible when its purchase is
drop policy if exists "Branch access" on public.stock_adjustments;
create policy "Branch access" on public.stock_adjustments as restrictive for all
  using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()))
  with check ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()));

-- The salon's main location: its first one (null when it has none)
create or replace function public.default_branch(p_owner uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select id from branches where user_id = p_owner order by created_at, id limit 1
$$;
revoke all on function public.default_branch(uuid) from public, anon;
grant execute on function public.default_branch(uuid) to authenticated, service_role;

-- ─── 5. The ledger trigger ──────────────────────────────────────────────────
create or replace function public.stock_ledger_apply()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_level public.stock_levels;
  v_new numeric;
  v_take numeric;
  b record;
begin
  if new.item_id is null then return new; end if;
  -- location: the one given, else the sale's, else the salon's main location
  if new.branch_id is null and new.walk_in_id is not null then
    select branch_id into new.branch_id from walk_ins where id = new.walk_in_id;
  end if;
  if new.branch_id is null then new.branch_id := public.default_branch(new.user_id); end if;
  if new.branch_id is not null and not exists (select 1 from branches where id = new.branch_id and user_id = new.user_id) then
    raise exception 'BRANCH_NOT_ALLOWED';
  end if;
  if auth.uid() is not null and not public.is_service_role() and not public.can_access_branch(new.branch_id) then
    raise exception 'BRANCH_NOT_ALLOWED';
  end if;

  insert into stock_levels (owner_id, item_id, branch_id, quantity) values (new.user_id, new.item_id, new.branch_id, 0)
  on conflict (item_id, (coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid))) do nothing;
  select * into v_level from stock_levels
   where item_id = new.item_id and branch_id is not distinct from new.branch_id for update;

  v_new := greatest(0, v_level.quantity + coalesce(new.adjustment, 0));
  update stock_levels set quantity = v_new, updated_at = now() where id = v_level.id;
  new.quantity_after := v_new;

  -- stock going out: oldest expiry first; batches never hold more than is on the shelf
  v_take := greatest(-coalesce(new.adjustment, 0), 0);
  for b in select id, quantity_left from stock_batches
            where item_id = new.item_id and branch_id is not distinct from new.branch_id and quantity_left > 0
            order by expiry_date nulls last, created_at for update loop
    exit when v_take <= 0;
    update stock_batches set quantity_left = quantity_left - least(v_take, b.quantity_left) where id = b.id;
    v_take := v_take - least(v_take, b.quantity_left);
  end loop;
  v_take := coalesce((select sum(quantity_left) from stock_batches
                       where item_id = new.item_id and branch_id is not distinct from new.branch_id and quantity_left > 0), 0) - v_new;
  if v_take > 0 then
    for b in select id, quantity_left from stock_batches
              where item_id = new.item_id and branch_id is not distinct from new.branch_id and quantity_left > 0
              order by expiry_date nulls last, created_at for update loop
      exit when v_take <= 0;
      update stock_batches set quantity_left = quantity_left - least(v_take, b.quantity_left) where id = b.id;
      v_take := v_take - least(v_take, b.quantity_left);
    end loop;
  end if;

  update inventory_items set quantity = (select coalesce(sum(quantity), 0) from stock_levels where item_id = new.item_id)
   where id = new.item_id;
  return new;
end $$;

-- a location removed: its stock goes with it, so the salon total is recounted
create or replace function public.stock_levels_recount()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update inventory_items set quantity = (select coalesce(sum(quantity), 0) from stock_levels where item_id = old.item_id)
   where id = old.item_id;
  return null;
end $$;

-- ─── 6. Existing stock moves to each salon's main location (once) ──────────
update public.stock_adjustments a set branch_id = w.branch_id
  from public.walk_ins w
 where a.branch_id is null and a.walk_in_id = w.id and w.branch_id is not null;
update public.stock_adjustments a set branch_id = public.default_branch(a.user_id)
 where a.branch_id is null and public.default_branch(a.user_id) is not null;

insert into public.stock_levels (owner_id, item_id, branch_id, quantity)
select i.user_id, i.id, public.default_branch(i.user_id), greatest(coalesce(i.quantity, 0), 0)
  from public.inventory_items i
 where i.user_id is not null
   and not exists (select 1 from public.stock_levels l where l.item_id = i.id);

-- a salon that adds its first location later: stock kept without a location moves there
create or replace function public.stock_adopt_first_branch()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from branches where user_id = new.user_id) = 1 then
    update stock_levels l set branch_id = new.id
     where l.owner_id = new.user_id and l.branch_id is null;
    update stock_batches set branch_id = new.id where owner_id = new.user_id and branch_id is null;
    update stock_adjustments set branch_id = new.id where user_id = new.user_id and branch_id is null;
  end if;
  return null;
end $$;
drop trigger if exists trg_stock_adopt_first_branch on public.branches;
create trigger trg_stock_adopt_first_branch after insert on public.branches
  for each row execute function public.stock_adopt_first_branch();

drop trigger if exists trg_stock_ledger_apply on public.stock_adjustments;
create trigger trg_stock_ledger_apply before insert on public.stock_adjustments
  for each row execute function public.stock_ledger_apply();
drop trigger if exists trg_stock_levels_recount on public.stock_levels;
create trigger trg_stock_levels_recount after delete on public.stock_levels
  for each row execute function public.stock_levels_recount();

-- ─── 7. Functions the app calls ─────────────────────────────────────────────
-- Who may manage stock, and at which location (null input → the only/main location)
create or replace function public.stock_context(p_branch uuid, out o_owner uuid, out o_branch uuid, out o_who text)
language plpgsql stable security definer set search_path = public as $$
begin
  o_owner := public.get_effective_owner_id();
  if o_owner is null or (auth.uid() <> o_owner and not public.member_can(o_owner, 'inventory')) then raise exception 'NOT_ALLOWED'; end if;
  o_branch := coalesce(public.resolve_branch(o_owner, p_branch), public.default_branch(o_owner));
  if (select count(*) from branches where user_id = o_owner) > 1 and p_branch is null and public.my_branch_ids() is null then
    raise exception 'CHOOSE_LOCATION';
  end if;
  if o_branch is not null and not exists (select 1 from branches where id = o_branch and user_id = o_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if not public.can_access_branch(o_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  select coalesce(display_name, email) into o_who from salon_members where member_user_id = auth.uid() and owner_id = o_owner limit 1;
  o_who := coalesce(o_who, 'Owner');
end $$;
revoke all on function public.stock_context(uuid) from public, anon;

create or replace function public.stock_at(p_item uuid, p_branch uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((select quantity from stock_levels where item_id = p_item and branch_id is not distinct from p_branch), 0)
$$;
revoke all on function public.stock_at(uuid, uuid) from public, anon;

-- One stock change at a location: received, used, sold, damaged, or a count (set to)
drop function if exists public.adjust_stock(uuid, text, numeric, numeric, text, numeric);
create or replace function public.adjust_stock(p_item uuid, p_kind text, p_delta numeric, p_set_to numeric default null,
                                               p_note text default null, p_unit_cost numeric default null, p_branch uuid default null)
returns numeric language plpgsql security definer set search_path = public as $$
declare
  c record;
  v_item inventory_items%rowtype;
  v_have numeric;
  v_change numeric;
  v_cost numeric;
  v_new numeric;
begin
  select * into c from public.stock_context(p_branch);
  select * into v_item from inventory_items where id = p_item for update;
  if v_item.id is null or v_item.user_id is distinct from c.o_owner then raise exception 'NOT_ALLOWED'; end if;
  if p_kind not in ('received', 'used', 'sold', 'damaged', 'count') then raise exception 'BAD_KIND'; end if;
  v_have := public.stock_at(p_item, c.o_branch);

  if p_kind = 'count' then
    if p_set_to is null or p_set_to < 0 then raise exception 'BAD_QUANTITY'; end if;
    v_change := p_set_to - v_have;
    if v_change = 0 then return p_set_to; end if;
  else
    if p_delta is null or p_delta = 0 then raise exception 'BAD_QUANTITY'; end if;
    v_change := case when p_kind = 'received' then abs(p_delta) else -least(abs(p_delta), v_have) end;
    if v_change = 0 then raise exception 'NOT_ENOUGH_STOCK'; end if;
  end if;

  v_cost := coalesce(v_item.cost_price, 0);
  if p_kind = 'received' and p_unit_cost is not null and p_unit_cost >= 0 then
    v_cost := case when coalesce(v_item.quantity, 0) + v_change > 0
                   then round((greatest(coalesce(v_item.quantity, 0), 0) * coalesce(v_item.cost_price, 0) + v_change * p_unit_cost) / (greatest(coalesce(v_item.quantity, 0), 0) + v_change), 4)
                   else p_unit_cost end;
    update inventory_items set cost_price = v_cost where id = p_item;
  end if;

  insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, unit_cost, branch_id)
  values (c.o_owner, p_item, v_change,
          coalesce(nullif(trim(p_note), ''), case p_kind when 'received' then 'Stock received' when 'used' then 'Used in salon' when 'sold' then 'Sold to client' when 'damaged' then 'Damaged / expired' else 'Stock count' end),
          c.o_who, p_kind,
          case when p_kind = 'received' and p_unit_cost is not null then p_unit_cost else coalesce(v_item.cost_price, 0) end,
          c.o_branch)
  returning quantity_after into v_new;
  return v_new;
end $$;
revoke all on function public.adjust_stock(uuid, text, numeric, numeric, text, numeric, uuid) from public, anon;
grant execute on function public.adjust_stock(uuid, text, numeric, numeric, text, numeric, uuid) to authenticated;

-- Move stock between two locations (expiry dates travel with it)
create or replace function public.transfer_stock(p_item uuid, p_from uuid, p_to uuid, p_qty numeric, p_note text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c record;
  v_item inventory_items%rowtype;
  v_tid uuid := gen_random_uuid();
  v_left numeric := p_qty;
  v_take numeric;
  b record;
  v_moves jsonb := '[]'::jsonb;
  x jsonb;
begin
  select * into c from public.stock_context(p_from);
  if p_from is null or p_to is null or p_from = p_to then raise exception 'BAD_TRANSFER'; end if;
  if not exists (select 1 from branches where id = p_to and user_id = c.o_owner) or not public.can_access_branch(p_to) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  select * into v_item from inventory_items where id = p_item for update;
  if v_item.id is null or v_item.user_id is distinct from c.o_owner then raise exception 'NOT_ALLOWED'; end if;
  if p_qty is null or p_qty <= 0 then raise exception 'BAD_QUANTITY'; end if;
  if public.stock_at(p_item, p_from) < p_qty then raise exception 'NOT_ENOUGH_STOCK'; end if;

  -- which batches leave (same order the ledger uses)
  for b in select expiry_date, quantity_left from stock_batches
            where item_id = p_item and branch_id = p_from and quantity_left > 0
            order by expiry_date nulls last, created_at loop
    exit when v_left <= 0;
    v_take := least(v_left, b.quantity_left);
    v_moves := v_moves || jsonb_build_object('expiry', b.expiry_date, 'qty', v_take);
    v_left := v_left - v_take;
  end loop;

  insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, unit_cost, branch_id, transfer_id)
  values (c.o_owner, p_item, -p_qty, coalesce(nullif(trim(p_note), ''), 'Sent to ' || (select name from branches where id = p_to)),
          c.o_who, 'transfer_out', coalesce(v_item.cost_price, 0), p_from, v_tid);
  insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, unit_cost, branch_id, transfer_id)
  values (c.o_owner, p_item, p_qty, coalesce(nullif(trim(p_note), ''), 'Received from ' || (select name from branches where id = p_from)),
          c.o_who, 'transfer_in', coalesce(v_item.cost_price, 0), p_to, v_tid);
  for x in select * from jsonb_array_elements(v_moves) loop
    insert into stock_batches (owner_id, item_id, branch_id, expiry_date, quantity_received, quantity_left)
    values (c.o_owner, p_item, p_to, nullif(x ->> 'expiry', '')::date, (x ->> 'qty')::numeric, (x ->> 'qty')::numeric);
  end loop;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (c.o_owner, auth.uid(), 'stock_transfer', 'inventory_item', p_item::text, jsonb_build_object('from', p_from, 'to', p_to, 'qty', p_qty));
  return v_tid;
end $$;
revoke all on function public.transfer_stock(uuid, uuid, uuid, numeric, text) from public, anon;
grant execute on function public.transfer_stock(uuid, uuid, uuid, numeric, text) to authenticated;

-- A delivery from a supplier (kind purchase) or stock sent back (kind return).
-- p: {branch_id, supplier_id, kind, reference, purchased_on, notes, record_expense,
--     lines: [{item_id, quantity, unit_cost, expiry_date}]}
create or replace function public.record_purchase(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  c record;
  v_kind text := coalesce(nullif(p ->> 'kind', ''), 'purchase');
  v_supplier uuid := nullif(p ->> 'supplier_id', '')::uuid;
  v_date date := coalesce(nullif(p ->> 'purchased_on', '')::date, current_date);
  v_ref text := nullif(left(btrim(coalesce(p ->> 'reference', '')), 60), '');
  v_sname text;
  v_id uuid;
  v_total numeric := 0;
  v_item inventory_items%rowtype;
  v_qty numeric;
  v_cost numeric;
  v_exp date;
  v_have numeric;
  v_exp_id uuid;
  v_first text;
  x jsonb;
begin
  select * into c from public.stock_context(nullif(p ->> 'branch_id', '')::uuid);
  if v_kind not in ('purchase', 'return') then raise exception 'BAD_KIND'; end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 or jsonb_array_length(p -> 'lines') > 200 then raise exception 'EMPTY_ORDER'; end if;
  if v_supplier is not null then
    select name into v_sname from suppliers where id = v_supplier and owner_id = c.o_owner;
    if v_sname is null then raise exception 'INVALID_REFERENCE'; end if;
  end if;
  if v_kind = 'return' and v_supplier is null then raise exception 'SUPPLIER_REQUIRED'; end if;

  insert into purchases (owner_id, branch_id, supplier_id, kind, reference, purchased_on, notes, created_by)
  values (c.o_owner, c.o_branch, v_supplier, v_kind, v_ref, v_date, nullif(left(btrim(coalesce(p ->> 'notes', '')), 500), ''), auth.uid())
  returning id into v_id;

  for x in select * from jsonb_array_elements(p -> 'lines') loop
    select * into v_item from inventory_items where id = nullif(x ->> 'item_id', '')::uuid for update;
    if v_item.id is null or v_item.user_id is distinct from c.o_owner then raise exception 'PRODUCT_NOT_FOUND'; end if;
    v_qty := round(coalesce((x ->> 'quantity')::numeric, 0), 3);
    v_cost := round(coalesce(nullif(x ->> 'unit_cost', '')::numeric, v_item.cost_price, 0), 4);
    v_exp := nullif(x ->> 'expiry_date', '')::date;
    if v_qty <= 0 or v_cost < 0 then raise exception 'BAD_QUANTITY'; end if;

    insert into purchase_lines (owner_id, purchase_id, item_id, name, quantity, unit_cost, expiry_date)
    values (c.o_owner, v_id, v_item.id, v_item.name, v_qty, v_cost, v_exp);
    v_first := coalesce(v_first, 'Stock: ' || v_item.name || ' × ' || trim(to_char(v_qty, 'FM999999990.###')));
    v_total := v_total + v_qty * v_cost;

    if v_kind = 'purchase' then
      -- average cost of what's on the shelf and what arrived
      update inventory_items set cost_price = case when greatest(coalesce(quantity, 0), 0) + v_qty > 0
          then round((greatest(coalesce(quantity, 0), 0) * coalesce(cost_price, 0) + v_qty * v_cost) / (greatest(coalesce(quantity, 0), 0) + v_qty), 4)
          else v_cost end,
          supplier_id = coalesce(supplier_id, v_supplier)
       where id = v_item.id;
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, unit_cost, branch_id, purchase_id, supplier_id)
      values (c.o_owner, v_item.id, v_qty, concat_ws(' · ', 'Purchase', v_sname, v_ref), c.o_who, 'received', v_cost, c.o_branch, v_id, v_supplier);
      insert into stock_batches (owner_id, item_id, branch_id, purchase_id, expiry_date, quantity_received, quantity_left)
      values (c.o_owner, v_item.id, c.o_branch, v_id, v_exp, v_qty, v_qty);
    else
      v_have := public.stock_at(v_item.id, c.o_branch);
      if v_have < v_qty then raise exception 'NOT_ENOUGH_STOCK'; end if;
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, unit_cost, branch_id, purchase_id, supplier_id)
      values (c.o_owner, v_item.id, -v_qty, concat_ws(' · ', 'Returned to supplier', v_sname, v_ref), c.o_who, 'returned', v_cost, c.o_branch, v_id, v_supplier);
    end if;
  end loop;
  v_total := round(v_total, 2);

  -- optionally record what was paid as an expense (Expenses → Inventory)
  if v_kind = 'purchase' and coalesce((p ->> 'record_expense')::boolean, false) and v_total > 0 then
    insert into expenses (user_id, category, description, amount, expense_date, branch_id, paid_by)
    values (c.o_owner, 'inventory',
            left(concat_ws(' · ', case when jsonb_array_length(p -> 'lines') = 1 then v_first
                                       else 'Stock purchase (' || jsonb_array_length(p -> 'lines') || ' products)' end, v_sname, v_ref), 200),
            v_total, v_date, c.o_branch, c.o_who)
    returning id into v_exp_id;
  end if;
  update purchases set total = v_total, expense_id = v_exp_id where id = v_id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (c.o_owner, auth.uid(), 'stock_' || v_kind, 'purchase', v_id::text,
          jsonb_build_object('supplier', v_sname, 'reference', v_ref, 'total', v_total, 'lines', jsonb_array_length(p -> 'lines')));
  return v_id;
end $$;
revoke all on function public.record_purchase(jsonb) from public, anon;
grant execute on function public.record_purchase(jsonb) to authenticated;

-- ─── 8. Stock report for a period ───────────────────────────────────────────
-- Per product (at one location, or all the user can see): opening and closing
-- stock, what came in and went out by type, values at cost, value by category,
-- and stock expiring by the end of the period (+30 days).
-- Runs with the caller's own access (location limits apply).
create or replace function public.stock_report(p_from date, p_to date, p_branch uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out jsonb;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if auth.uid() <> v_owner and not (public.member_can(v_owner, 'inventory') or public.member_can(v_owner, 'reports_pnl') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if not public.branch_param_ok(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'BAD_RANGE'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  with mv as (
    select a.item_id, a.branch_id, a.kind, a.adjustment, coalesce(a.unit_cost, i.cost_price, 0) as cost, a.quantity_after, a.created_at,
           (a.created_at at time zone v_tz)::date as d
      from stock_adjustments a join inventory_items i on i.id = a.item_id
     where a.user_id = v_owner and (p_branch is null or a.branch_id = p_branch)
  ), pairs as (   -- every product × location that has stock or movements
    select l.item_id, l.branch_id from stock_levels l where l.owner_id = v_owner and (p_branch is null or l.branch_id = p_branch)
    union
    select distinct item_id, branch_id from mv
  ), per as (
    select p.item_id, p.branch_id,
      -- stock at the start: the last level before the period; else before the first movement; else today's level
      coalesce(
        (select m.quantity_after from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id and m.d < p_from order by m.created_at desc limit 1),
        (select m.quantity_after - m.adjustment from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id and m.d >= p_from order by m.created_at limit 1),
        (select l.quantity from stock_levels l where l.item_id = p.item_id and l.branch_id is not distinct from p.branch_id), 0) as opening,
      coalesce(
        (select m.quantity_after from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id and m.d <= p_to order by m.created_at desc limit 1),
        case when exists (select 1 from mv m where m.item_id = p.item_id and m.branch_id is not distinct from p.branch_id) then 0
             else (select l.quantity from stock_levels l where l.item_id = p.item_id and l.branch_id is not distinct from p.branch_id) end, 0) as closing
      from pairs p
  ), flows as (
    select item_id,
      sum(adjustment) filter (where kind = 'received') as received,
      sum(adjustment * cost) filter (where kind = 'received') as received_value,
      sum(-adjustment) filter (where kind = 'sold' and adjustment < 0) - coalesce(sum(adjustment) filter (where kind = 'sold' and adjustment > 0), 0) as sold,
      sum(-adjustment * cost) filter (where kind = 'sold') as sold_cost,
      sum(-adjustment) filter (where kind = 'service') as service,
      sum(-adjustment * cost) filter (where kind = 'service') as service_cost,
      sum(-adjustment) filter (where kind = 'used') as used,
      sum(-adjustment * cost) filter (where kind = 'used') as used_cost,
      sum(-adjustment) filter (where kind = 'damaged' or (kind = 'count' and adjustment < 0)) as written_off,
      sum(-adjustment * cost) filter (where kind = 'damaged' or (kind = 'count' and adjustment < 0)) as written_off_cost,
      sum(adjustment) filter (where kind = 'count' and adjustment > 0) as counted_up,
      sum(adjustment) filter (where kind = 'transfer_in') as transfer_in,
      sum(-adjustment) filter (where kind = 'transfer_out') as transfer_out,
      sum(-adjustment) filter (where kind = 'returned') as returned,
      sum(-adjustment * cost) filter (where kind = 'returned') as returned_value
      from mv where d between p_from and p_to group by item_id
  ), items as (
    select i.id, i.name, i.category, i.unit, coalesce(i.cost_price, 0) as cost_price, coalesce(i.reorder_level, 0) as reorder_level,
           sum(per.opening) as opening, sum(per.closing) as closing, f.*
      from per join inventory_items i on i.id = per.item_id
      left join flows f on f.item_id = per.item_id
     group by i.id, i.name, i.category, i.unit, i.cost_price, i.reorder_level, f.item_id, f.received, f.received_value, f.sold, f.sold_cost, f.service, f.service_cost,
              f.used, f.used_cost, f.written_off, f.written_off_cost, f.counted_up, f.transfer_in, f.transfer_out, f.returned, f.returned_value
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to, 'branch', p_branch,
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', id, 'name', name, 'category', category, 'unit', unit, 'cost_price', cost_price, 'reorder_level', reorder_level,
        'opening', round(opening, 3), 'closing', round(closing, 3), 'closing_value', round(greatest(closing, 0) * cost_price, 2),
        'received', round(coalesce(received, 0), 3), 'received_value', round(coalesce(received_value, 0), 2),
        'sold', round(coalesce(sold, 0), 3), 'sold_cost', round(coalesce(sold_cost, 0), 2),
        'service', round(coalesce(service, 0), 3), 'service_cost', round(coalesce(service_cost, 0), 2),
        'used', round(coalesce(used, 0), 3), 'used_cost', round(coalesce(used_cost, 0), 2),
        'written_off', round(coalesce(written_off, 0), 3), 'written_off_cost', round(coalesce(written_off_cost, 0), 2),
        'found', round(coalesce(counted_up, 0), 3),
        'transfer_in', round(coalesce(transfer_in, 0), 3), 'transfer_out', round(coalesce(transfer_out, 0), 3),
        'returned', round(coalesce(returned, 0), 3), 'returned_value', round(coalesce(returned_value, 0), 2)) order by name) from items), '[]'::jsonb),
    'expiring', coalesce((select jsonb_agg(jsonb_build_object('item', i.name, 'unit', i.unit, 'quantity', s.quantity_left, 'expiry_date', s.expiry_date,
                          'branch_id', s.branch_id, 'value', round(s.quantity_left * coalesce(i.cost_price, 0), 2)) order by s.expiry_date)
                 from stock_batches s join inventory_items i on i.id = s.item_id
                where s.owner_id = v_owner and s.quantity_left > 0 and s.expiry_date is not null and s.expiry_date <= p_to + 30
                  and (p_branch is null or s.branch_id = p_branch)), '[]'::jsonb),
    'purchases', coalesce((select jsonb_agg(jsonb_build_object('supplier', coalesce(su.name, 'No supplier'), 'total', t.total, 'n', t.n) order by t.total desc)
                  from (select supplier_id, round(sum(total), 2) as total, count(*) as n from purchases
                         where owner_id = v_owner and kind = 'purchase' and purchased_on between p_from and p_to and (p_branch is null or branch_id = p_branch)
                         group by supplier_id) t left join suppliers su on su.id = t.supplier_id), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;
revoke all on function public.stock_report(date, date, uuid) from public, anon;
grant execute on function public.stock_report(date, date, uuid) to authenticated;
