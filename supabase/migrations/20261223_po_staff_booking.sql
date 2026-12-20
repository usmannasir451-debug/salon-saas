-- ════════════════════════════════════════════════════════════════════════════
-- 23 Dec: supplier purchase orders + goods received notes, services per staff
-- member, bookings with a different person per service, booking page options.
-- Safe to run more than once.
--
--   1. Purchase orders (draft → sent → partially received → completed / cancelled)
--      and goods received notes (GRN): each delivery against an order is an
--      ordinary purchase (same stock, cost and expense logic) linked to the order.
--   2. Which services each staff member does (no list = every service, as before).
--      Enforced for new bookings and when an appointment is given to someone else.
--   3. Online booking: a person per service, one plan per time slot; bookings that
--      need several people become linked appointments (one per person, back to back).
--   4. Booking page options: prices, durations, choosing a team member, policy, notes.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Purchase orders ─────────────────────────────────────────────────────
create table if not exists public.purchase_orders (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  branch_id    uuid references public.branches(id) on delete set null,
  supplier_id  uuid not null references public.suppliers(id) on delete restrict,
  number       int not null,
  status       text not null default 'draft' check (status in ('draft', 'sent', 'partial', 'completed', 'cancelled')),
  order_date   date not null default current_date,
  expected_on  date,
  notes        text,
  total        numeric(12,2) not null default 0,
  share_token  uuid not null default gen_random_uuid(),
  sent_at      timestamptz,
  closed_at    timestamptz,
  close_reason text,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists uq_purchase_orders_number on public.purchase_orders(owner_id, number);
create unique index if not exists uq_purchase_orders_token on public.purchase_orders(share_token);
create index if not exists idx_purchase_orders_owner on public.purchase_orders(owner_id, status, order_date desc);

create table if not exists public.purchase_order_lines (
  id           uuid primary key default gen_random_uuid(),
  owner_id     uuid not null references auth.users(id) on delete cascade,
  po_id        uuid not null references public.purchase_orders(id) on delete cascade,
  item_id      uuid references public.inventory_items(id) on delete set null,
  name         text not null,
  unit_label   text,                                  -- what it's ordered in (bottle, pcs …)
  quantity     numeric not null check (quantity > 0), -- ordered, in unit_label
  unit_cost    numeric(12,4) not null default 0 check (unit_cost >= 0),
  received     numeric not null default 0 check (received >= 0),
  sort         int not null default 0
);
create index if not exists idx_po_lines_po on public.purchase_order_lines(po_id);

alter table public.purchases add column if not exists po_id uuid references public.purchase_orders(id) on delete set null;
alter table public.purchases add column if not exists grn_number int;
alter table public.purchases add column if not exists share_token uuid not null default gen_random_uuid();
alter table public.purchases add column if not exists client_key text;
create unique index if not exists uq_purchases_grn on public.purchases(owner_id, grn_number) where grn_number is not null;
create unique index if not exists uq_purchases_token on public.purchases(share_token);
create unique index if not exists uq_purchases_client_key on public.purchases(owner_id, client_key) where client_key is not null;
create index if not exists idx_purchases_po on public.purchases(po_id) where po_id is not null;
alter table public.purchase_lines add column if not exists po_line_id uuid references public.purchase_order_lines(id) on delete set null;
alter table public.purchase_lines add column if not exists ordered_cost numeric(12,4);

-- read: the salon's team (location limits as for purchases); writes only through the functions below
do $$
declare t text;
begin
  foreach t in array array['purchase_orders', 'purchase_order_lines'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "Team reads" on public.%I', t);
    execute format('create policy "Team reads" on public.%I for select using (owner_id = public.get_effective_owner_id())', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;
drop policy if exists "Branch access" on public.purchase_orders;
create policy "Branch access" on public.purchase_orders as restrictive for all
  using ((select public.my_branch_ids()) is null or array[branch_id] <@ (select public.my_branch_ids()));
drop policy if exists "Branch access" on public.purchase_order_lines;
create policy "Branch access" on public.purchase_order_lines as restrictive for all
  using (exists (select 1 from public.purchase_orders o where o.id = po_id));

-- every delivery (purchase) gets a GRN number, per salon
create or replace function public.purchases_grn_number()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.kind = 'purchase' and new.grn_number is null then
    perform pg_advisory_xact_lock(hashtextextended('grn' || new.owner_id::text, 0));
    select coalesce(max(grn_number), 0) + 1 into new.grn_number from purchases where owner_id = new.owner_id;
  end if;
  return new;
end $$;
drop trigger if exists trg_purchases_grn_number on public.purchases;
create trigger trg_purchases_grn_number before insert on public.purchases
  for each row execute function public.purchases_grn_number();
-- earlier deliveries, numbered in the order they were recorded (once)
with n as (
  select id, row_number() over (partition by owner_id order by created_at, id)
         + coalesce((select max(p2.grn_number) from purchases p2 where p2.owner_id = p.owner_id), 0) as rn
    from purchases p where kind = 'purchase' and grn_number is null
)
update purchases p set grn_number = n.rn from n where p.id = n.id;

-- error texts the app shows (kept short, the app words them)
--   PO_NOT_FOUND, PO_LOCKED (only drafts / orders with nothing received can be edited), PO_CLOSED,
--   SUPPLIER_REQUIRED, DUPLICATE_PRODUCT, OVER_RECEIPT, NOTHING_RECEIVED, PRODUCT_NOT_FOUND

-- Create or edit an order. Lines are in each product's purchase unit (e.g. bottles).
create or replace function public.po_save(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  c record;
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  po purchase_orders%rowtype;
  v_supplier uuid := nullif(p ->> 'supplier_id', '')::uuid;
  v_item inventory_items%rowtype;
  v_qty numeric; v_cost numeric; v_total numeric := 0; v_n int := 0;
  v_seen uuid[] := '{}';
  x jsonb;
begin
  if v_id is not null then
    select * into po from purchase_orders where id = v_id and owner_id = public.get_effective_owner_id() for update;
    if po.id is null then raise exception 'PO_NOT_FOUND'; end if;
    select * into c from public.stock_context(po.branch_id);   -- permission + location access
    if po.status not in ('draft', 'sent') or exists (select 1 from purchase_order_lines l where l.po_id = po.id and l.received > 0) then
      raise exception 'PO_LOCKED';
    end if;
  else
    select * into c from public.stock_context(nullif(p ->> 'branch_id', '')::uuid);
  end if;
  if v_supplier is null or not exists (select 1 from suppliers where id = v_supplier and owner_id = c.o_owner) then raise exception 'SUPPLIER_REQUIRED'; end if;
  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 or jsonb_array_length(p -> 'lines') > 200 then raise exception 'EMPTY_ORDER'; end if;

  if v_id is null then
    perform pg_advisory_xact_lock(hashtextextended('po' || c.o_owner::text, 0));
    insert into purchase_orders (owner_id, branch_id, supplier_id, number, order_date, expected_on, notes, created_by)
    values (c.o_owner, c.o_branch, v_supplier,
            (select coalesce(max(number), 0) + 1 from purchase_orders where owner_id = c.o_owner),
            coalesce(nullif(p ->> 'order_date', '')::date, current_date), nullif(p ->> 'expected_on', '')::date,
            nullif(left(btrim(coalesce(p ->> 'notes', '')), 1000), ''), auth.uid())
    returning * into po;
  else
    update purchase_orders set supplier_id = v_supplier,
           order_date = coalesce(nullif(p ->> 'order_date', '')::date, order_date),
           expected_on = nullif(p ->> 'expected_on', '')::date,
           notes = nullif(left(btrim(coalesce(p ->> 'notes', '')), 1000), ''), updated_at = now()
     where id = po.id returning * into po;
    delete from purchase_order_lines where po_id = po.id;
  end if;

  for x in select * from jsonb_array_elements(p -> 'lines') loop
    select * into v_item from inventory_items where id = nullif(x ->> 'item_id', '')::uuid;
    if v_item.id is null or v_item.user_id is distinct from c.o_owner then raise exception 'PRODUCT_NOT_FOUND'; end if;
    if v_item.id = any(v_seen) then raise exception 'DUPLICATE_PRODUCT'; end if;
    v_seen := v_seen || v_item.id;
    v_qty := round(coalesce(nullif(x ->> 'quantity', '')::numeric, 0), 3);
    v_cost := round(coalesce(nullif(x ->> 'unit_cost', '')::numeric, 0), 4);
    if v_qty <= 0 or v_qty > 1000000 or v_cost < 0 or v_cost > 100000000 then raise exception 'BAD_QUANTITY'; end if;
    v_n := v_n + 1;
    insert into purchase_order_lines (owner_id, po_id, item_id, name, unit_label, quantity, unit_cost, sort)
    values (c.o_owner, po.id, v_item.id, v_item.name, coalesce(nullif(v_item.purchase_unit, ''), v_item.unit), v_qty, v_cost, v_n);
    v_total := v_total + v_qty * v_cost;
  end loop;
  update purchase_orders set total = round(v_total, 2) where id = po.id;

  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (c.o_owner, auth.uid(), case when v_id is null then 'po_create' else 'po_edit' end, 'purchase_order', po.id::text,
          jsonb_build_object('number', po.number, 'supplier', (select name from suppliers where id = v_supplier), 'total', round(v_total, 2), 'lines', v_n));
  return jsonb_build_object('id', po.id, 'number', po.number);
end $$;
revoke all on function public.po_save(jsonb) from public, anon;
grant execute on function public.po_save(jsonb) to authenticated;

-- send (draft → sent; sending again just updates when), cancel (nothing received yet),
-- close (part received, the rest isn't coming → completed)
create or replace function public.po_set_status(p_po uuid, p_action text, p_reason text default null)
returns text language plpgsql security definer set search_path = public as $$
declare po purchase_orders%rowtype; c record; v_got boolean; v_new text;
begin
  select * into po from purchase_orders where id = p_po and owner_id = public.get_effective_owner_id() for update;
  if po.id is null then raise exception 'PO_NOT_FOUND'; end if;
  select * into c from public.stock_context(po.branch_id);
  v_got := exists (select 1 from purchase_order_lines l where l.po_id = po.id and l.received > 0);
  if p_action = 'send' then
    if po.status not in ('draft', 'sent', 'partial') then raise exception 'PO_CLOSED'; end if;
    v_new := case when po.status = 'draft' then 'sent' else po.status end;
    update purchase_orders set status = v_new, sent_at = now(), updated_at = now() where id = po.id;
  elsif p_action = 'cancel' then
    if po.status not in ('draft', 'sent') then raise exception 'PO_CLOSED'; end if;
    if v_got then raise exception 'PO_LOCKED'; end if;
    v_new := 'cancelled';
    update purchase_orders set status = v_new, closed_at = now(), close_reason = nullif(left(btrim(coalesce(p_reason, '')), 300), ''), updated_at = now() where id = po.id;
  elsif p_action = 'close' then
    if po.status <> 'partial' then raise exception 'PO_CLOSED'; end if;
    v_new := 'completed';
    update purchase_orders set status = v_new, closed_at = now(),
           close_reason = coalesce(nullif(left(btrim(coalesce(p_reason, '')), 300), ''), 'Closed with items still outstanding'), updated_at = now()
     where id = po.id;
  else
    raise exception 'NOT_ALLOWED';
  end if;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (c.o_owner, auth.uid(), 'po_' || p_action, 'purchase_order', po.id::text,
          jsonb_build_object('number', po.number, 'from', po.status, 'to', v_new, 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  return v_new;
end $$;
revoke all on function public.po_set_status(uuid, text, text) from public, anon;
grant execute on function public.po_set_status(uuid, text, text) to authenticated;

-- A delivery against an order: a GRN. Quantities and costs are what actually arrived.
-- p: { po_id, client_key, received_on, reference, notes, record_expense, allow_over,
--      lines: [{ po_line_id, quantity, unit_cost, expiry_date }] }
create or replace function public.po_receive(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  po purchase_orders%rowtype;
  c record;
  l purchase_order_lines%rowtype;
  v_key text := nullif(left(btrim(coalesce(p ->> 'client_key', '')), 80), '');
  v_dup purchases%rowtype;
  v_lines jsonb := '[]'::jsonb;
  v_got jsonb := '{}'::jsonb;      -- po_line_id → quantity
  v_qty numeric; v_cost numeric;
  v_over boolean := coalesce((p ->> 'allow_over')::boolean, false);
  v_pid uuid;
  v_status text;
  x jsonb;
begin
  select * into po from purchase_orders where id = nullif(p ->> 'po_id', '')::uuid and owner_id = public.get_effective_owner_id() for update;
  if po.id is null then raise exception 'PO_NOT_FOUND'; end if;
  select * into c from public.stock_context(po.branch_id);
  -- the same delivery submitted twice (double click, retry after a lost connection): return the first
  if v_key is not null then
    select * into v_dup from purchases where owner_id = c.o_owner and client_key = v_key;
    if v_dup.id is not null then
      return jsonb_build_object('purchase_id', v_dup.id, 'grn_number', v_dup.grn_number, 'status', po.status, 'duplicate', true);
    end if;
  end if;
  if po.status not in ('draft', 'sent', 'partial') then raise exception 'PO_CLOSED'; end if;
  if jsonb_typeof(p -> 'lines') <> 'array' then raise exception 'NOTHING_RECEIVED'; end if;

  for x in select * from jsonb_array_elements(p -> 'lines') loop
    v_qty := round(coalesce(nullif(x ->> 'quantity', '')::numeric, 0), 3);
    if v_qty = 0 then continue; end if;
    select * into l from purchase_order_lines where id = nullif(x ->> 'po_line_id', '')::uuid and po_id = po.id;
    if l.id is null then raise exception 'PO_NOT_FOUND'; end if;
    if v_got ? l.id::text then raise exception 'DUPLICATE_PRODUCT'; end if;
    if l.item_id is null then raise exception 'PRODUCT_NOT_FOUND'; end if;
    v_cost := round(coalesce(nullif(x ->> 'unit_cost', '')::numeric, l.unit_cost), 4);
    if v_qty < 0 or v_cost < 0 or v_cost > 100000000 then raise exception 'BAD_QUANTITY'; end if;
    -- more than ordered needs an explicit OK; far more than ordered is a typing mistake
    if l.received + v_qty > l.quantity and not v_over then raise exception 'OVER_RECEIPT'; end if;
    if l.received + v_qty > greatest(l.quantity * 10, l.quantity + 1000) then raise exception 'BAD_QUANTITY'; end if;
    v_got := v_got || jsonb_build_object(l.id::text, v_qty);
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('item_id', l.item_id, 'quantity', v_qty, 'unit_cost', v_cost,
                                                               'expiry_date', nullif(x ->> 'expiry_date', '')));
  end loop;
  if jsonb_array_length(v_lines) = 0 then raise exception 'NOTHING_RECEIVED'; end if;

  -- stock, average cost, batches, expense: exactly as for any recorded purchase
  v_pid := public.record_purchase(jsonb_build_object(
    'branch_id', po.branch_id, 'supplier_id', po.supplier_id, 'kind', 'purchase',
    'reference', coalesce(nullif(btrim(coalesce(p ->> 'reference', '')), ''), 'PO-' || lpad(po.number::text, 4, '0')),
    'purchased_on', coalesce(nullif(p ->> 'received_on', ''), current_date::text),
    'notes', p ->> 'notes', 'record_expense', coalesce((p ->> 'record_expense')::boolean, false), 'lines', v_lines));
  update purchases set po_id = po.id, client_key = v_key where id = v_pid;
  -- link each delivered line to its order line (one line per product on an order)
  update purchase_lines pl set po_line_id = ol.id, ordered_cost = ol.unit_cost
    from purchase_order_lines ol
   where pl.purchase_id = v_pid and ol.po_id = po.id and ol.item_id = pl.item_id and v_got ? ol.id::text;
  update purchase_order_lines ol set received = round(ol.received + (v_got ->> ol.id::text)::numeric, 3)
   where ol.po_id = po.id and v_got ? ol.id::text;

  v_status := case when not exists (select 1 from purchase_order_lines ol where ol.po_id = po.id and ol.received < ol.quantity)
                   then 'completed' else 'partial' end;
  update purchase_orders set status = v_status, updated_at = now(),
         closed_at = case when v_status = 'completed' then now() end,
         sent_at = coalesce(sent_at, now())
   where id = po.id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (c.o_owner, auth.uid(), 'po_receive', 'purchase_order', po.id::text,
          jsonb_build_object('number', po.number, 'grn', (select grn_number from purchases where id = v_pid), 'status', v_status,
                             'lines', jsonb_array_length(v_lines), 'total', (select total from purchases where id = v_pid)));
  return jsonb_build_object('purchase_id', v_pid, 'grn_number', (select grn_number from purchases where id = v_pid), 'status', v_status, 'duplicate', false);
end $$;
revoke all on function public.po_receive(jsonb) from public, anon;
grant execute on function public.po_receive(jsonb) to authenticated;

-- What a PO or GRN document shows (screen, print, the supplier's link, email).
create or replace function public.po_doc_build(p_po uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'kind', 'po', 'id', o.id, 'number', 'PO-' || lpad(o.number::text, 4, '0'), 'status', o.status,
    'order_date', o.order_date, 'expected_on', o.expected_on, 'notes', o.notes, 'total', o.total,
    'share_token', o.share_token, 'sent_at', o.sent_at, 'close_reason', o.close_reason,
    'salon', jsonb_build_object('name', coalesce(pr.salon_name, 'Salon'), 'logo', pr.salon_logo_url,
                                'address', coalesce(b.address, pr.salon_address), 'phone', coalesce(b.phone, pr.salon_phone),
                                'email', pr.email, 'location', b.name,
                                'currency', coalesce(pr.salon_currency, 'USD'), 'locale', coalesce(pr.locale, 'en-US')),
    'supplier', jsonb_build_object('id', s.id, 'name', s.name, 'contact', s.contact_name, 'phone', s.phone, 'email', s.email, 'address', s.address),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'item_id', l.item_id, 'name', l.name, 'unit', l.unit_label,
                                                           'quantity', l.quantity, 'unit_cost', l.unit_cost, 'received', l.received,
                                                           'total', round(l.quantity * l.unit_cost, 2)) order by l.sort)
                         from purchase_order_lines l where l.po_id = o.id), '[]'::jsonb),
    'receipts', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'number', 'GRN-' || lpad(g.grn_number::text, 4, '0'),
                                                              'date', g.purchased_on, 'total', g.total, 'reference', g.reference) order by g.created_at)
                            from purchases g where g.po_id = o.id), '[]'::jsonb))
    from purchase_orders o
    join profiles pr on pr.id = o.owner_id
    left join suppliers s on s.id = o.supplier_id
    left join branches b on b.id = o.branch_id
   where o.id = p_po
$$;
revoke all on function public.po_doc_build(uuid) from public, anon, authenticated;

create or replace function public.grn_doc_build(p_purchase uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'kind', 'grn', 'id', g.id, 'number', 'GRN-' || lpad(g.grn_number::text, 4, '0'),
    'po_number', case when o.id is not null then 'PO-' || lpad(o.number::text, 4, '0') end, 'po_id', o.id,
    'date', g.purchased_on, 'reference', g.reference, 'notes', g.notes, 'total', g.total, 'share_token', g.share_token,
    'salon', jsonb_build_object('name', coalesce(pr.salon_name, 'Salon'), 'logo', pr.salon_logo_url,
                                'address', coalesce(b.address, pr.salon_address), 'phone', coalesce(b.phone, pr.salon_phone),
                                'email', pr.email, 'location', b.name,
                                'currency', coalesce(pr.salon_currency, 'USD'), 'locale', coalesce(pr.locale, 'en-US')),
    'supplier', jsonb_build_object('id', s.id, 'name', coalesce(s.name, 'No supplier'), 'contact', s.contact_name, 'phone', s.phone, 'email', s.email, 'address', s.address),
    'lines', coalesce((select jsonb_agg(jsonb_build_object(
                          'name', coalesce(pl.name, 'Deleted product'),
                          'unit', coalesce(ol.unit_label, coalesce(nullif(i.purchase_unit, ''), i.unit)),
                          'quantity', pl.quantity, 'unit_cost', pl.unit_cost, 'expiry_date', pl.expiry_date,
                          'ordered', ol.quantity, 'ordered_cost', pl.ordered_cost, 'received_total', ol.received,
                          'total', round(pl.quantity * pl.unit_cost, 2)) order by ol.sort nulls last, pl.name)
                         from purchase_lines pl
                         left join purchase_order_lines ol on ol.id = pl.po_line_id
                         left join inventory_items i on i.id = pl.item_id
                        where pl.purchase_id = g.id), '[]'::jsonb))
    from purchases g
    join profiles pr on pr.id = g.owner_id
    left join purchase_orders o on o.id = g.po_id
    left join suppliers s on s.id = g.supplier_id
    left join branches b on b.id = g.branch_id
   where g.id = p_purchase and g.kind = 'purchase'
$$;
revoke all on function public.grn_doc_build(uuid) from public, anon, authenticated;

-- for the team (anyone who can see Inventory, within their locations)
create or replace function public.po_document(p_po uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); o purchase_orders%rowtype;
begin
  select * into o from purchase_orders where id = p_po and owner_id = v_owner;
  if o.id is null or not public.can_access_branch(o.branch_id) or not public.has_any_perm(v_owner, array['inventory', 'inventory_manage']) then return null; end if;
  return public.po_doc_build(p_po);
end $$;
create or replace function public.grn_document(p_purchase uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); g purchases%rowtype;
begin
  select * into g from purchases where id = p_purchase and owner_id = v_owner;
  if g.id is null or not public.can_access_branch(g.branch_id) or not public.has_any_perm(v_owner, array['inventory', 'inventory_manage']) then return null; end if;
  return public.grn_doc_build(p_purchase);
end $$;
revoke all on function public.po_document(uuid) from public, anon;
revoke all on function public.grn_document(uuid) from public, anon;
grant execute on function public.po_document(uuid) to authenticated;
grant execute on function public.grn_document(uuid) to authenticated;

-- the supplier's copy from the private link (drafts aren't shared; no internal ids)
create or replace function public.public_po_document(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from purchase_orders where share_token = p_token and status <> 'draft';
  if v_id is null then return null; end if;
  return public.po_doc_build(v_id) - 'id' - 'share_token' - 'receipts' #- '{supplier,id}';
end $$;
create or replace function public.public_grn_document(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from purchases where share_token = p_token and kind = 'purchase';
  if v_id is null then return null; end if;
  return public.grn_doc_build(v_id) - 'id' - 'share_token' - 'po_id' #- '{supplier,id}';
end $$;
revoke all on function public.public_po_document(uuid) from public;
revoke all on function public.public_grn_document(uuid) from public;
grant execute on function public.public_po_document(uuid) to anon, authenticated, service_role;
grant execute on function public.public_grn_document(uuid) to anon, authenticated, service_role;


-- ─── 2. Services each staff member does ─────────────────────────────────────
alter table public.staff add column if not exists all_services boolean not null default true;
create table if not exists public.staff_services (
  owner_id   uuid not null references auth.users(id) on delete cascade,
  staff_id   uuid not null references public.staff(id) on delete cascade,
  service_id uuid not null references public.services(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (staff_id, service_id)
);
create index if not exists idx_staff_services_service on public.staff_services(service_id);
alter table public.staff_services enable row level security;
drop policy if exists "Team reads" on public.staff_services;
create policy "Team reads" on public.staff_services for select using (owner_id = public.get_effective_owner_id());
drop policy if exists "Staff managers add" on public.staff_services;
create policy "Staff managers add" on public.staff_services for insert
  with check (owner_id = public.get_effective_owner_id() and public.has_any_perm(owner_id, array['staff_manage', 'services_manage'])
              and exists (select 1 from staff s where s.id = staff_id and s.user_id = owner_id)
              and exists (select 1 from services v where v.id = service_id and v.user_id = owner_id));
drop policy if exists "Staff managers remove" on public.staff_services;
create policy "Staff managers remove" on public.staff_services for delete
  using (owner_id = public.get_effective_owner_id() and public.has_any_perm(owner_id, array['staff_manage', 'services_manage']));
grant select, insert, delete on public.staff_services to authenticated;
grant select, insert, update, delete on public.staff_services to service_role;

-- can this person do this service? (nobody limited = everyone does everything, as before)
create or replace function public.staff_does(p_staff uuid, p_service uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_staff is null or p_service is null
      or coalesce((select s.all_services from staff s where s.id = p_staff), true)
      or exists (select 1 from staff_services x where x.staff_id = p_staff and x.service_id = p_service)
$$;
create or replace function public.staff_does_all(p_staff uuid, p_services uuid[])
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(bool_and(public.staff_does(p_staff, x)), true) from unnest(coalesce(p_services, '{}')) x
$$;
revoke all on function public.staff_does(uuid, uuid) from public, anon;
revoke all on function public.staff_does_all(uuid, uuid[]) from public, anon;
grant execute on function public.staff_does(uuid, uuid) to authenticated, service_role;
grant execute on function public.staff_does_all(uuid, uuid[]) to authenticated, service_role;

-- New bookings, and giving an appointment to someone else, must match what that person does.
-- (Existing appointments are left as they are; moving one in time is always allowed.)
create or replace function public.appointment_services_check_staff()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_staff uuid; v_sname text; v_vname text;
begin
  select staff_id into v_staff from appointments where id = new.appointment_id;
  if v_staff is not null and not public.staff_does(v_staff, new.service_id) then
    select name into v_sname from staff where id = v_staff;
    select name into v_vname from services where id = new.service_id;
    raise exception 'STAFF_NOT_ELIGIBLE' using detail = coalesce(v_sname, 'This team member') || ' doesn’t do ' || coalesce(v_vname, 'this service');
  end if;
  return new;
end $$;
drop trigger if exists trg_appointment_services_check_staff on public.appointment_services;
create trigger trg_appointment_services_check_staff before insert on public.appointment_services
  for each row execute function public.appointment_services_check_staff();

create or replace function public.appointments_check_staff()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_bad uuid; v_sname text; v_vname text;
begin
  if new.staff_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.staff_id is not distinct from old.staff_id then return new; end if;
  if tg_op = 'UPDATE' and coalesce(new.status, 'pending') in ('cancelled', 'no_show', 'completed') then return new; end if;
  select x into v_bad from (
    select x.service_id as x from appointment_services x where x.appointment_id = new.id
    union all select new.service_id where new.service_id is not null
  ) s where not public.staff_does(new.staff_id, x) limit 1;
  if v_bad is not null then
    select name into v_sname from staff where id = new.staff_id;
    select name into v_vname from services where id = v_bad;
    raise exception 'STAFF_NOT_ELIGIBLE' using detail = coalesce(v_sname, 'This team member') || ' doesn’t do ' || coalesce(v_vname, 'this service');
  end if;
  return new;
end $$;
drop trigger if exists trg_appointments_check_staff on public.appointments;
create trigger trg_appointments_check_staff before insert or update of staff_id on public.appointments
  for each row execute function public.appointments_check_staff();


-- ─── 3. Bookings with a person per service ──────────────────────────────────
-- Appointments made together (one per person, back to back) share a group.
alter table public.appointments add column if not exists group_id uuid;
create index if not exists idx_appointments_group on public.appointments(group_id) where group_id is not null;

-- Booking page options
alter table public.profiles add column if not exists booking_show_prices boolean not null default true;
alter table public.profiles add column if not exists booking_show_durations boolean not null default true;
alter table public.profiles add column if not exists booking_staff_choice text not null default 'optional';
alter table public.profiles drop constraint if exists profiles_booking_staff_choice_check;
alter table public.profiles add constraint profiles_booking_staff_choice_check check (booking_staff_choice in ('optional', 'required', 'hidden'));
alter table public.profiles add column if not exists booking_policy text;
alter table public.profiles add column if not exists booking_notes_enabled boolean not null default true;
alter table public.profiles drop constraint if exists profiles_booking_policy_len;
alter table public.profiles add constraint profiles_booking_policy_len check (booking_policy is null or length(booking_policy) <= 2000);

-- The staff the booking page offers: active, bookable online, doing services, working at this location.
create or replace function public.booking_staff_ok(p_staff staff, p_owner uuid, p_branch uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_staff.user_id = p_owner and coalesce(p_staff.is_active, true) and p_staff.online_bookable and p_staff.provides_services
     and (p_branch is null or p_staff.branch_ids is null or cardinality(p_staff.branch_ids) = 0 or p_branch = any(p_staff.branch_ids))
$$;
revoke all on function public.booking_staff_ok(staff, uuid, uuid) from public, anon, authenticated;

-- Free times for a booking where each service may have its own person.
-- p_staff_ids lines up with p_service_ids (null = anyone who does it); p_extras = option minutes per service.
-- For each start time: first tries one person for everything (the usual case), otherwise a person per
-- service, back to back. plan = [{staff_id, service_ids, offset, duration}], one entry per person in a row.
create or replace function public.booking_plan(
  p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_ids uuid[], p_date date,
  p_extras int[] default null, p_exclude_group uuid default null
)
returns table (slot time, staff_id uuid, plan jsonb)
language plpgsql stable security definer set search_path = public
as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v_tz text; v_now_local timestamp; v_earliest timestamp;
  v_lead int; v_max int; v_step int;
  v_dow int := extract(dow from p_date)::int;
  v_use_branch_hours boolean;
  n int := coalesce(array_length(p_service_ids, 1), 0);
  v_dur int[] := '{}'; v_off int[] := '{}'; v_total int := 0;
  -- staff
  s_id uuid[] := '{}'; s_has boolean[] := '{}'; s_ws int[] := '{}'; s_we int[] := '{}'; s_load int[] := '{}'; s_order int[] := '{}';
  -- can staff k do item i? flattened [ (k-1)*n + i ]
  s_can boolean[] := '{}';
  -- busy segments per staff index
  b_k int[] := '{}'; b_s int[] := '{}'; b_e int[] := '{}';
  -- whole-booking pattern and per-item patterns (relative minutes)
  w_s int[] := '{}'; w_e int[] := '{}';
  i_i int[] := '{}'; i_s int[] := '{}'; i_e int[] := '{}';
  -- one person preferred for everything?
  v_one uuid; v_mixed boolean := false; v_any_pref boolean := false;
  h record; r record;
  t int; i int; k int; q int; j int; kk int;
  ok boolean; seg_s int; seg_e int;
  pick int[]; p_k int[]; p_s int[]; p_e int[];
  v_plan jsonb; blk jsonb; v_first uuid;
  ns int; m int;
begin
  if v_owner is null or p_date is null or n = 0 or n > 10 then return; end if;
  if p_staff_ids is not null and coalesce(array_length(p_staff_ids, 1), 0) <> n then return; end if;

  select coalesce(salon_timezone, 'UTC'), booking_lead_minutes, booking_max_days, booking_slot_minutes
    into v_tz, v_lead, v_max, v_step from profiles where id = v_owner;
  v_now_local := now() at time zone v_tz;
  v_earliest := v_now_local + make_interval(mins => v_lead);
  if p_date < v_now_local::date or p_date > v_now_local::date + v_max then return; end if;
  if p_branch_id is not null and not exists (select 1 from branches b where b.id = p_branch_id and b.user_id = v_owner) then return; end if;

  -- services, in order, with their length (plus option minutes)
  for i in 1 .. n loop
    select coalesce(s.duration, 30) into ns from services s where s.id = p_service_ids[i] and s.user_id = v_owner and s.online_bookable;
    if ns is null then return; end if;
    ns := greatest(5, ns + least(greatest(coalesce(p_extras[i], 0), -240), 480));
    v_off := v_off || v_total; v_dur := v_dur || ns; v_total := v_total + ns;
    for r in select * from timing_segments(array[p_service_ids[i]], ns) loop
      i_i := i_i || i; i_s := i_s || r.s; i_e := i_e || r.e;
    end loop;
    if p_staff_ids is not null and p_staff_ids[i] is not null then
      v_any_pref := true;
      if v_one is null then v_one := p_staff_ids[i]; elsif v_one <> p_staff_ids[i] then v_mixed := true; end if;
    end if;
  end loop;
  if p_staff_ids is not null and v_any_pref and exists (select 1 from unnest(p_staff_ids) x where x is null) then v_mixed := true; end if;
  for r in select * from timing_segments(p_service_ids, v_total) loop
    w_s := w_s || r.s; w_e := w_e || r.e;
  end loop;

  -- team members who could take part, with their hours that day
  for r in
    select st.id,
           exists (select 1 from staff_hours sh where sh.staff_id = st.id) as has_schedule,
           (select (extract(hour from sh.starts) * 60 + extract(minute from sh.starts))::int from staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow limit 1) as ws,
           (select (extract(hour from sh.ends) * 60 + extract(minute from sh.ends))::int from staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow limit 1) as we
      from staff st
     where public.booking_staff_ok(st, v_owner, p_branch_id)
     order by st.name, st.id
  loop
    s_id := s_id || r.id; s_has := s_has || r.has_schedule; s_ws := s_ws || r.ws; s_we := s_we || r.we; s_load := s_load || 0;
    for i in 1 .. n loop
      s_can := s_can || public.staff_does(r.id, p_service_ids[i]);
    end loop;
  end loop;
  m := coalesce(array_length(s_id, 1), 0);
  if m = 0 then return; end if;
  -- a chosen person must be one of them and do that service
  if p_staff_ids is not null then
    for i in 1 .. n loop
      if p_staff_ids[i] is not null then
        k := array_position(s_id, p_staff_ids[i]);
        if k is null or not s_can[(k - 1) * n + i] then return; end if;
      end if;
    end loop;
  end if;

  -- what's already booked that day (and time off)
  for r in
    select array_position(s_id, a.staff_id) as k, g.s, g.e
      from appointments a, lateral appointment_segments(a.id) g
     where a.user_id = v_owner and a.appointment_date = p_date and a.staff_id = any(s_id)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude_group is null or a.group_id is distinct from p_exclude_group)
    union all
    select array_position(s_id, x.id),
           (extract(hour from b.starts) * 60 + extract(minute from b.starts))::int,
           (extract(hour from b.ends) * 60 + extract(minute from b.ends))::int
      from blocked_times b join unnest(s_id) x(id) on (b.staff_id = x.id or b.staff_id is null)
     where b.owner_id = v_owner and b.block_date = p_date and (b.branch_id is null or b.branch_id = p_branch_id)
  loop
    b_k := b_k || r.k; b_s := b_s || r.s; b_e := b_e || r.e;
    s_load[r.k] := s_load[r.k] + 1;
  end loop;
  -- least busy first, so bookings spread across the team
  select array_agg(o.ix order by o.l, o.ix) into s_order from (select g.ix, s_load[g.ix] as l from generate_series(1, m) g(ix)) o;

  v_use_branch_hours := p_branch_id is not null and exists (select 1 from business_hours bh where bh.owner_id = v_owner and bh.branch_id = p_branch_id);

  for h in
    select (extract(hour from bh.opens) * 60 + extract(minute from bh.opens))::int as o,
           (extract(hour from bh.closes) * 60 + extract(minute from bh.closes))::int as c
      from business_hours bh
     where bh.owner_id = v_owner and bh.weekday = v_dow
       and ((v_use_branch_hours and bh.branch_id = p_branch_id) or (not v_use_branch_hours and bh.branch_id is null))
     order by 1
  loop
    t := h.o;
    while t + v_total <= h.c loop
      if (p_date + make_interval(mins => t)) >= v_earliest then
        v_plan := null;

        -- one person for everything (no preference, or the same person chosen for every service)
        if not v_mixed then
          foreach k in array s_order loop
            if v_one is not null and s_id[k] <> v_one then continue; end if;
            ok := true;
            for i in 1 .. n loop if not s_can[(k - 1) * n + i] then ok := false; exit; end if; end loop;
            if not ok then continue; end if;
            if s_has[k] and (s_ws[k] is null or t < s_ws[k] or t + v_total > s_we[k]) then continue; end if;
            for q in 1 .. coalesce(array_length(w_s, 1), 0) loop
              seg_s := t + w_s[q]; seg_e := t + w_e[q];
              for j in 1 .. coalesce(array_length(b_k, 1), 0) loop
                if b_k[j] = k and b_s[j] < seg_e and b_e[j] > seg_s then ok := false; exit; end if;
              end loop;
              exit when not ok;
            end loop;
            if ok then
              v_plan := jsonb_build_array(jsonb_build_object('staff_id', s_id[k], 'service_ids', to_jsonb(p_service_ids), 'offset', 0, 'duration', v_total));
              v_first := s_id[k];
              exit;
            end if;
          end loop;
        end if;

        -- otherwise a person per service, back to back
        if v_plan is null and n > 1 then
          pick := '{}'; p_k := '{}'; p_s := '{}'; p_e := '{}'; ok := true;
          for i in 1 .. n loop
            kk := null;
            -- try: the chosen person; else the previous service's person, then the least busy
            for k in select x from unnest(case
                       when p_staff_ids is not null and p_staff_ids[i] is not null then array[array_position(s_id, p_staff_ids[i])]
                       when i > 1 then array[pick[i - 1]] || array_remove(s_order, pick[i - 1])
                       else s_order end) x
            loop
              if not s_can[(k - 1) * n + i] then continue; end if;
              if s_has[k] and (s_ws[k] is null or t + v_off[i] < s_ws[k] or t + v_off[i] + v_dur[i] > s_we[k]) then continue; end if;
              ok := true;
              for q in 1 .. coalesce(array_length(i_i, 1), 0) loop
                continue when i_i[q] <> i;
                seg_s := t + v_off[i] + i_s[q]; seg_e := t + v_off[i] + i_e[q];
                for j in 1 .. coalesce(array_length(b_k, 1), 0) loop
                  if b_k[j] = k and b_s[j] < seg_e and b_e[j] > seg_s then ok := false; exit; end if;
                end loop;
                exit when not ok;
                -- the same person earlier in this booking (not straight before: that block is one appointment)
                for j in 1 .. coalesce(array_length(p_k, 1), 0) loop
                  if p_k[j] = k and p_s[j] < seg_e and p_e[j] > seg_s and not (i > 1 and pick[i - 1] = k) then ok := false; exit; end if;
                end loop;
                exit when not ok;
              end loop;
              if ok then kk := k; exit; end if;
            end loop;
            if kk is null then ok := false; exit; end if;
            pick := pick || kk;
            for q in 1 .. coalesce(array_length(i_i, 1), 0) loop
              continue when i_i[q] <> i;
              p_k := p_k || kk; p_s := p_s || (t + v_off[i] + i_s[q]); p_e := p_e || (t + v_off[i] + i_e[q]);
            end loop;
          end loop;
          if ok then
            -- services in a row with the same person become one appointment
            v_plan := '[]'::jsonb; blk := null;
            for i in 1 .. n loop
              if blk is not null and (blk ->> 'staff_id')::uuid = s_id[pick[i]] then
                blk := jsonb_set(jsonb_set(blk, '{service_ids}', (blk -> 'service_ids') || to_jsonb(p_service_ids[i])),
                                 '{duration}', to_jsonb((blk ->> 'duration')::int + v_dur[i]));
              else
                if blk is not null then v_plan := v_plan || jsonb_build_array(blk); end if;
                blk := jsonb_build_object('staff_id', s_id[pick[i]], 'service_ids', jsonb_build_array(p_service_ids[i]), 'offset', v_off[i], 'duration', v_dur[i]);
              end if;
            end loop;
            v_plan := v_plan || jsonb_build_array(blk);
            v_first := s_id[pick[1]];
          end if;
        end if;

        if v_plan is not null then
          slot := make_time(t / 60, t % 60, 0); staff_id := v_first; plan := v_plan;
          return next;
        end if;
      end if;
      t := t + v_step;
    end loop;
  end loop;
end;
$$;
revoke all on function public.booking_plan(text, uuid, uuid[], uuid[], date, int[], uuid) from public;
grant execute on function public.booking_plan(text, uuid, uuid[], uuid[], date, int[], uuid) to anon, authenticated, service_role;

-- The older one-person slot list (still used by the waitlist and older pages): same rules on who can take it.
create or replace function public.booking_slots_core(
  p_slug text, p_branch_id uuid, p_service_ids uuid[], p_staff_id uuid, p_date date, p_extra_minutes int, p_exclude uuid
)
returns table (slot time, staff_id uuid)
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v_tz text; v_now_local timestamp; v_earliest timestamp;
  v_lead int; v_max int; v_step int; v_duration int;
  v_dow int := extract(dow from p_date)::int;
  v_use_branch_hours boolean; v_count int;
begin
  if v_owner is null or p_date is null or coalesce(array_length(p_service_ids, 1), 0) = 0 then return; end if;
  select coalesce(salon_timezone, 'UTC'), booking_lead_minutes, booking_max_days, booking_slot_minutes
    into v_tz, v_lead, v_max, v_step from public.profiles where id = v_owner;
  v_now_local := now() at time zone v_tz;
  v_earliest  := v_now_local + make_interval(mins => v_lead);
  if p_date < v_now_local::date or p_date > v_now_local::date + v_max then return; end if;
  if p_branch_id is not null and not exists (select 1 from public.branches b where b.id = p_branch_id and b.user_id = v_owner) then return; end if;
  select sum(coalesce(s.duration, 30)), count(*) into v_duration, v_count
    from public.services s where s.id = any(p_service_ids) and s.user_id = v_owner and s.online_bookable;
  if v_duration is null or v_count <> (select count(distinct x) from unnest(p_service_ids) x) then return; end if;
  v_duration := greatest(5, v_duration + least(greatest(coalesce(p_extra_minutes, 0), -240), 480));
  v_use_branch_hours := p_branch_id is not null and exists (
    select 1 from public.business_hours h where h.owner_id = v_owner and h.branch_id = p_branch_id);

  return query
  with hours as (
    select h.opens, h.closes from public.business_hours h
     where h.owner_id = v_owner and h.weekday = v_dow
       and ((v_use_branch_hours and h.branch_id = p_branch_id) or (not v_use_branch_hours and h.branch_id is null))
  ),
  pattern as (select t.s, t.e from public.timing_segments(p_service_ids, v_duration) t),
  candidates as (
    select st.id,
           exists (select 1 from public.staff_hours sh where sh.staff_id = st.id) as has_schedule,
           (select sh.starts from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_start,
           (select sh.ends   from public.staff_hours sh where sh.staff_id = st.id and sh.weekday = v_dow) as w_end
      from public.staff st
     where public.booking_staff_ok(st, v_owner, p_branch_id)
       and public.staff_does_all(st.id, p_service_ids)
       and (p_staff_id is null or st.id = p_staff_id)
  ),
  starts as (
    select (h.opens + make_interval(mins => m))::time as t,
           (extract(hour from h.opens) * 60 + extract(minute from h.opens))::int + m as tm
      from hours h, generate_series(0, (extract(epoch from (h.closes - h.opens)) / 60)::int - v_duration, v_step) m
  ),
  busy as (
    select a.staff_id as sid, g.s, g.e
      from public.appointments a, lateral public.appointment_segments(a.id) g
     where a.user_id = v_owner and a.appointment_date = p_date
       and a.staff_id in (select id from candidates)
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (p_exclude is null or a.id <> p_exclude)
    union all
    select c.id, (extract(hour from b.starts) * 60 + extract(minute from b.starts))::int,
           (extract(hour from b.ends) * 60 + extract(minute from b.ends))::int
      from public.blocked_times b join candidates c on (b.staff_id = c.id or b.staff_id is null)
     where b.owner_id = v_owner and b.block_date = p_date and (b.branch_id is null or b.branch_id = p_branch_id)
  ),
  load as (select c.id, (select count(*) from busy b where b.sid = c.id) as n from candidates c),
  free as (
    select st.t, c.id as sid, l.n
      from starts st cross join candidates c join load l on l.id = c.id
     where (p_date + st.t) >= v_earliest
       and (not c.has_schedule or (c.w_start is not null and st.t >= c.w_start and st.t + make_interval(mins => v_duration) <= c.w_end))
       and not exists (select 1 from busy b, pattern p where b.sid = c.id and b.s < st.tm + p.e and b.e > st.tm + p.s)
  )
  select distinct on (f.t) f.t, f.sid from free f order by f.t, f.n, f.sid;
end;
$$;
revoke all on function public.booking_slots_core(text, uuid, uuid[], uuid, date, int, uuid) from public, anon, authenticated;

-- Booking page data: who does what, and the page options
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
      'today', (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date,
      'level_pricing', p.level_pricing_enabled,
      'waitlist', p.booking_waitlist_enabled,
      'change_hours', p.booking_change_hours,
      'show_prices', p.booking_show_prices,
      'show_durations', p.booking_show_durations,
      'staff_choice', p.booking_staff_choice,
      'policy', p.booking_policy,
      'notes_enabled', p.booking_notes_enabled
    ),
    'branches', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'address', b.address) order by b.created_at)
                            from public.branches b where b.user_id = v_owner), '[]'::jsonb),
    'services', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'duration', coalesce(s.duration, 30), 'price', coalesce(s.price, 0),
                                                       'description', s.description, 'category_id', s.category_id)
                                    order by coalesce(c.sort, 2147483647), c.name, s.sort, s.name)
                            from public.services s left join public.service_categories c on c.id = s.category_id
                           where s.user_id = v_owner and s.online_bookable), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) order by c.sort, c.name)
                              from public.service_categories c where c.owner_id = v_owner
                               and exists (select 1 from public.services s where s.category_id = c.id and s.online_bookable)), '[]'::jsonb),
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation,
                                                           'level_id', case when p.level_pricing_enabled then st.level_id end,
                                                           'level', case when p.level_pricing_enabled then (select l.name from public.staff_levels l where l.id = st.level_id) end,
                                                           -- null = does every service
                                                           'services', case when st.all_services then null else
                                                             coalesce((select jsonb_agg(x.service_id) from public.staff_services x where x.staff_id = st.id), '[]'::jsonb) end,
                                                           'branch_ids', case when st.branch_ids is null or cardinality(st.branch_ids) = 0 then null else to_jsonb(st.branch_ids) end)
                                         order by st.name)
                         from public.staff st where public.booking_staff_ok(st, v_owner, null)), '[]'::jsonb),
    'level_prices', case when p.level_pricing_enabled then coalesce((select jsonb_agg(jsonb_build_object('service_id', lp.service_id, 'level_id', lp.level_id, 'price', lp.price))
                         from public.service_level_prices lp where lp.owner_id = v_owner), '[]'::jsonb) else '[]'::jsonb end,
    'questions', coalesce((select jsonb_agg(jsonb_build_object(
                             'id', q.id, 'service_id', q.service_id, 'label', q.label, 'kind', q.kind, 'required', q.required,
                             'choices', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'label', c.label, 'price_delta', c.price_delta, 'duration_delta', c.duration_delta) order by c.sort, c.label)
                                                    from public.service_question_choices c where c.question_id = q.id), '[]'::jsonb))
                             order by q.sort, q.created_at)
                           from public.service_questions q where q.owner_id = v_owner), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(jsonb_build_object('branch_id', h.branch_id, 'weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'), 'closes', to_char(h.closes, 'HH24:MI')) order by h.weekday)
                         from public.business_hours h where h.owner_id = v_owner), '[]'::jsonb)
  ) into v
  from public.profiles p where p.id = v_owner;
  return v;
end;
$$;

-- Create an online booking. p_staff_ids: a person per service (null = anyone), or p_staff_id for all.
drop function if exists public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text, jsonb);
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
  p_notes text,
  p_answers jsonb default null,
  p_staff_ids uuid[] default null,
  p_policy_ok boolean default null
)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  prof profiles%rowtype;
  v_status text;
  v_name text := btrim(coalesce(p_name, ''));
  v_phone text := btrim(coalesce(p_phone, ''));
  v_email text := lower(nullif(btrim(coalesce(p_email, '')), ''));
  v_ids uuid[];
  v_staff uuid[];
  v_extras int[] := '{}';
  v_sid uuid;
  v_q record;
  v_custom jsonb := '[]'::jsonb;
  v_opts jsonb := '{}'::jsonb;
  v_opt_price jsonb := '{}'::jsonb;
  v_opt_dur jsonb := '{}'::jsonb;
  v_plan jsonb; blk jsonb;
  v_group uuid;
  v_first uuid; v_id uuid;
  v_bids uuid[]; v_bstaff uuid; v_base int; v_dur int; v_btotal numeric;
  v_total numeric := 0;
  v_staff_names text; v_services text;
  i int;
begin
  if v_owner is null then raise exception 'BOOKING_UNAVAILABLE' using errcode = 'P0001'; end if;
  select * into prof from profiles where id = v_owner;
  if length(v_name) < 2 or length(v_name) > 120 then raise exception 'INVALID_NAME' using errcode = 'P0001'; end if;
  if length(regexp_replace(v_phone, '\D', '', 'g')) < 6 or length(v_phone) > 30 then raise exception 'INVALID_PHONE' using errcode = 'P0001'; end if;
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$' then raise exception 'INVALID_EMAIL' using errcode = 'P0001'; end if;
  if prof.booking_require_email and v_email is null then raise exception 'EMAIL_REQUIRED' using errcode = 'P0001'; end if;
  if nullif(btrim(coalesce(prof.booking_policy, '')), '') is not null and not coalesce(p_policy_ok, false) then raise exception 'POLICY_REQUIRED' using errcode = 'P0001'; end if;

  -- each service once, in the order chosen
  select array_agg(x order by n) into v_ids from (select x, min(n) n from unnest(p_service_ids) with ordinality u(x, n) group by x) d;
  if coalesce(array_length(v_ids, 1), 0) = 0 or array_length(v_ids, 1) > 10 then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;

  -- who: the salon may hide the choice (always assigned) or require it
  if prof.booking_staff_choice = 'hidden' then
    v_staff := null;
  elsif p_staff_ids is not null and coalesce(array_length(p_staff_ids, 1), 0) = coalesce(array_length(p_service_ids, 1), 0) then
    select array_agg(p_staff_ids[array_position(p_service_ids, x)] order by n) into v_staff from unnest(v_ids) with ordinality u(x, n);
  elsif p_staff_id is not null then
    v_staff := array_fill(p_staff_id, array[array_length(v_ids, 1)]);
  end if;
  if prof.booking_staff_choice = 'required' and (v_staff is null or exists (select 1 from unnest(v_staff) x where x is null)) then
    raise exception 'STAFF_REQUIRED' using errcode = 'P0001';
  end if;

  -- options: validate answers for every service, extra time and price per service
  foreach v_sid in array v_ids loop
    select * into v_q from public.service_options_quote(v_owner, v_sid, coalesce(p_answers -> v_sid::text, '{}'::jsonb));
    if v_q.missing_required then raise exception 'OPTIONS_REQUIRED' using errcode = 'P0001'; end if;
    v_extras := v_extras || coalesce(v_q.duration_delta, 0)::int;
    v_opts := v_opts || jsonb_build_object(v_sid::text, v_q.summary);
    v_opt_price := v_opt_price || jsonb_build_object(v_sid::text, v_q.price_delta);
    v_opt_dur := v_opt_dur || jsonb_build_object(v_sid::text, v_q.duration_delta);
    select v_custom || coalesce((select jsonb_agg(x || jsonb_build_object('service_id', v_sid)) from jsonb_array_elements(v_q.summary) x), '[]'::jsonb)
      into v_custom;
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(v_owner::text || p_date::text, 0));

  if (select count(distinct coalesce(a.group_id, a.id)) from public.appointments a
       where a.user_id = v_owner and a.source = 'online'
         and regexp_replace(coalesce(a.client_phone, ''), '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')
         and a.appointment_date >= (now() at time zone 'UTC')::date - 1
         and coalesce(a.status, 'pending') in ('pending', 'confirmed')) >= 3 then
    raise exception 'TOO_MANY_BOOKINGS' using errcode = 'P0001';
  end if;
  if (select count(distinct coalesce(a.group_id, a.id)) from public.appointments a
       where a.user_id = v_owner and a.source = 'online' and a.created_at > now() - interval '1 hour') >= 40 then
    raise exception 'RATE_LIMITED' using errcode = 'P0001';
  end if;

  select bp.plan into v_plan from public.booking_plan(p_slug, p_branch_id, v_ids, v_staff, p_date, v_extras) bp where bp.slot = p_time limit 1;
  if v_plan is null then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;

  v_status := case when prof.booking_auto_confirm then 'confirmed' else 'pending' end;
  if jsonb_array_length(v_plan) > 1 then v_group := gen_random_uuid(); end if;

  -- one appointment per person, back to back
  for blk in select * from jsonb_array_elements(v_plan) loop
    select array_agg(x::uuid) into v_bids from jsonb_array_elements_text(blk -> 'service_ids') x;
    v_bstaff := (blk ->> 'staff_id')::uuid;
    v_dur := (blk ->> 'duration')::int;
    select coalesce(sum(coalesce(s.duration, 30)), 30) into v_base from services s, unnest(v_bids) x where s.id = x;
    v_btotal := 0;
    foreach v_sid in array v_bids loop
      v_btotal := v_btotal + public.service_unit_price(v_owner, v_sid, v_bstaff) + coalesce((v_opt_price ->> v_sid::text)::numeric, 0);
    end loop;
    v_total := v_total + v_btotal;

    insert into public.appointments (user_id, client_name, client_phone, client_email, branch_id, staff_id, service_id,
                                     appointment_date, appointment_time, status, notes, source,
                                     total_amount, duration_override, customizations, group_id)
    values (v_owner, v_name, v_phone, v_email, p_branch_id, v_bstaff, v_bids[1],
            p_date, p_time + make_interval(mins => (blk ->> 'offset')::int), v_status,
            case when prof.booking_notes_enabled then nullif(left(btrim(coalesce(p_notes, '')), 1000), '') end, 'online',
            v_btotal, case when v_dur <> v_base then greatest(5, v_dur) end,
            (select jsonb_agg(c) from jsonb_array_elements(v_custom) c where (c ->> 'service_id')::uuid = any(v_bids)),
            v_group)
    returning id into v_id;
    v_first := coalesce(v_first, v_id);

    insert into public.appointment_services (appointment_id, service_id, user_id, price, options)
    select v_id, sid, v_owner,
           public.service_unit_price(v_owner, sid, v_bstaff) + coalesce((v_opt_price ->> sid::text)::numeric, 0),
           nullif(v_opts -> sid::text, '[]'::jsonb)
      from unnest(v_bids) with ordinality u(sid, n) order by n;
  end loop;

  if not exists (select 1 from public.clients c where c.user_id = v_owner
                   and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = regexp_replace(v_phone, '\D', '', 'g')) then
    insert into public.clients (user_id, name, phone, email) values (v_owner, v_name, v_phone, v_email)
    on conflict do nothing;
  end if;

  select string_agg(st.name, ' & ' order by (b ->> 'offset')::int) into v_staff_names
    from jsonb_array_elements(v_plan) b join public.staff st on st.id = (b ->> 'staff_id')::uuid;
  select string_agg(s.name, ', ' order by n) into v_services from unnest(v_ids) with ordinality u(x, n) join public.services s on s.id = u.x;

  insert into public.notifications (user_id, type, title, message, link)
  values (v_owner, 'new_appointment',
          case when prof.booking_auto_confirm then 'New online booking' else 'Online booking to confirm' end,
          v_name || ' booked ' || v_services || ' with ' || coalesce(v_staff_names, 'your team') || ' on ' ||
            to_char(p_date, 'Dy DD Mon') || ' at ' || to_char(p_time, 'HH24:MI'),
          '/appointments');

  return jsonb_build_object(
    'id', v_first, 'status', v_status, 'staff_name', v_staff_names, 'services', v_services,
    'date', p_date, 'time', to_char(p_time, 'HH24:MI'), 'owner_id', v_owner,
    'total', v_total, 'customizations', v_custom, 'appointments', jsonb_array_length(v_plan),
    'plan', v_plan
  );
end;
$$;
revoke all on function public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text, jsonb, uuid[], boolean) from public;
grant execute on function public.booking_create(text, uuid, uuid[], uuid, date, time, text, text, text, text, jsonb, uuid[], boolean) to anon, authenticated, service_role;
revoke all on function public.booking_page(text) from public;
grant execute on function public.booking_page(text) to anon, authenticated, service_role;

-- The client's "manage my booking" link: a booking made of several linked appointments is
-- shown, confirmed and cancelled as one. Moving it online needs a single appointment.
create or replace function public.manage_booking(p_token uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  a record; p record;
  v_appts uuid[];
  v_ids uuid[];
  v_now timestamp; v_start timestamp;
  v_can boolean;
begin
  select * into a from public.appointments where manage_token = p_token;
  if not found then return null; end if;
  select * into p from public.profiles where id = a.user_id;
  -- the whole booking: its linked appointments, earliest first
  select array_agg(x.id order by x.appointment_time, x.id) into v_appts
    from public.appointments x
   where x.id = a.id or (a.group_id is not null and x.group_id = a.group_id and x.user_id = a.user_id);
  select * into a from public.appointments where id = v_appts[1];
  v_ids := coalesce((select array_agg(x.service_id order by ap.appointment_time, x.ctid)
                       from public.appointment_services x join public.appointments ap on ap.id = x.appointment_id
                      where x.appointment_id = any(v_appts)),
                    (select array_agg(ap.service_id order by ap.appointment_time) from public.appointments ap where ap.id = any(v_appts) and ap.service_id is not null),
                    '{}');
  v_now := now() at time zone coalesce(p.salon_timezone, 'UTC');
  v_start := a.appointment_date + a.appointment_time;
  v_can := p.booking_change_hours is not null
           and coalesce(a.status, 'pending') in ('pending', 'confirmed')
           and v_start - make_interval(hours => p.booking_change_hours) > v_now;
  return jsonb_build_object(
    'business', jsonb_build_object(
      'name', coalesce(p.salon_name, 'Your salon'), 'logo', p.salon_logo_url, 'color', p.salon_primary_color,
      'phone', coalesce((select b.phone from public.branches b where b.id = a.branch_id), p.salon_phone),
      'address', coalesce((select b.address from public.branches b where b.id = a.branch_id), p.salon_address),
      'currency', coalesce(p.salon_currency, 'USD'), 'locale', coalesce(p.locale, 'en-US'),
      'time_format', coalesce(p.time_format, '12h'), 'week_starts_on', coalesce(p.week_starts_on, 1),
      'today', v_now::date, 'max_days', p.booking_max_days, 'slug', case when p.booking_enabled then p.booking_slug end,
      'change_hours', p.booking_change_hours),
    'appointment', jsonb_build_object(
      'date', a.appointment_date, 'time', to_char(a.appointment_time, 'HH24:MI'), 'status', coalesce(a.status, 'pending'),
      'client_name', a.client_name, 'confirmed_by_client', a.client_confirmed_at is not null,
      'staff', (select string_agg(st.name, ' & ' order by ap.appointment_time) from public.appointments ap join public.staff st on st.id = ap.staff_id where ap.id = any(v_appts)),
      'branch', (select b.name from public.branches b where b.id = a.branch_id),
      'services', coalesce((select string_agg(sv.name, ', ' order by x.n) from unnest(v_ids) with ordinality x(id, n) join public.services sv on sv.id = x.id), ''),
      'duration', (select max(extract(epoch from (ap.appointment_time - a.appointment_time)) / 60 + public.appointment_duration_min(ap.id))::int
                     from public.appointments ap where ap.id = any(v_appts)),
      'total', (select sum(coalesce(ap.total_amount, 0)) from public.appointments ap where ap.id = any(v_appts))),
    'can_change', v_can,
    'can_reschedule', v_can and p.booking_enabled and coalesce(array_length(v_ids, 1), 0) > 0
                      and coalesce(array_length(v_appts, 1), 0) = 1
                      and not exists (select 1 from public.services sv where sv.id = any(v_ids) and not sv.online_bookable)
  );
end;
$$;

create or replace function public.manage_booking_act(p_token uuid, p_action text, p_date date default null, p_time time default null)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  a record; p record; info jsonb; v_staff uuid;
  v_old_date date; v_old_time time;
  v_appts uuid[];
begin
  info := public.manage_booking(p_token);
  if info is null then raise exception 'NOT_FOUND'; end if;
  select * into a from public.appointments where manage_token = p_token for update;
  select * into p from public.profiles where id = a.user_id;
  select array_agg(x.id) into v_appts from public.appointments x
   where x.id = a.id or (a.group_id is not null and x.group_id = a.group_id and x.user_id = a.user_id);
  v_old_date := (info -> 'appointment' ->> 'date')::date; v_old_time := (info -> 'appointment' ->> 'time')::time;

  if p_action = 'confirm' then
    if coalesce(a.status, 'pending') not in ('pending', 'confirmed') then raise exception 'NOT_ALLOWED'; end if;
    update public.appointments set client_confirmed_at = now() where id = any(v_appts) and coalesce(status, 'pending') in ('pending', 'confirmed');

  elsif p_action = 'cancel' then
    if not (info->>'can_change')::boolean then raise exception 'TOO_LATE'; end if;
    update public.appointments
       set status = 'cancelled',
           notes = btrim(coalesce(notes, '') || E'\n' || 'Cancelled by the client online')
     where id = any(v_appts) and coalesce(status, 'pending') in ('pending', 'confirmed');
    insert into public.notifications (user_id, type, title, message, link)
    values (a.user_id, 'new_appointment', 'Booking cancelled by client',
            a.client_name || ' cancelled ' || to_char(v_old_date, 'Dy DD Mon') || ' at ' || to_char(v_old_time, 'HH24:MI'), '/calendar');

  elsif p_action = 'reschedule' then
    if not (info->>'can_reschedule')::boolean then raise exception 'TOO_LATE'; end if;
    if p_date is null or p_time is null then raise exception 'SLOT_TAKEN'; end if;
    select s.staff_id into v_staff from public.manage_booking_slots(p_token, p_date) s where s.slot = p_time limit 1;
    if not found then raise exception 'SLOT_TAKEN'; end if;
    update public.appointments
       set appointment_date = p_date, appointment_time = p_time,
           staff_id = coalesce(a.staff_id, v_staff),
           reminder_sent_at = null, client_confirmed_at = null
     where id = a.id;
    insert into public.notifications (user_id, type, title, message, link)
    values (a.user_id, 'new_appointment', 'Booking moved by client',
            a.client_name || ' moved ' || to_char(v_old_date, 'Dy DD Mon') || ' ' || to_char(v_old_time, 'HH24:MI')
            || ' to ' || to_char(p_date, 'Dy DD Mon') || ' ' || to_char(p_time, 'HH24:MI'), '/calendar');
  else
    raise exception 'NOT_ALLOWED';
  end if;

  return jsonb_build_object(
    'action', p_action, 'appointment_id', a.id, 'owner_id', a.user_id,
    'client_name', a.client_name, 'client_email', a.client_email,
    'salon_name', coalesce(p.salon_name, 'Your salon'), 'salon_email', p.email, 'salon_logo', p.salon_logo_url,
    'old_date', v_old_date, 'old_time', to_char(v_old_time, 'HH24:MI'),
    'date', coalesce(p_date, v_old_date), 'time', to_char(coalesce(p_time, v_old_time), 'HH24:MI'),
    'services', info->'appointment'->>'services', 'locale', coalesce(p.locale, 'en-US'), 'time_format', coalesce(p.time_format, '12h'));
end;
$$;
revoke all on function public.manage_booking(uuid) from public;
revoke all on function public.manage_booking_act(uuid, text, date, time) from public;
grant execute on function public.manage_booking(uuid) to anon, authenticated, service_role;
grant execute on function public.manage_booking_act(uuid, text, date, time) to anon, authenticated, service_role;

-- Reminders: one email per booking (the earliest of linked appointments), listing every service and person.
create or replace function public.claim_due_reminders(p_limit int default 200)
returns table (
  appointment_id uuid, owner_id uuid, client_name text, client_email text, appointment_date date, appointment_time time,
  services text, staff_name text, branch_name text, branch_address text, salon_name text, salon_email text,
  salon_phone text, salon_address text, locale text, time_format text, booking_slug text
)
language plpgsql volatile security definer
set search_path = public
as $$
begin
  return query
  with candidates as (
    select a.id, a.group_id,
           coalesce(nullif(a.client_email, ''), (
             select c.email from public.clients c
              where c.user_id = a.user_id and nullif(c.email, '') is not null
                and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = regexp_replace(coalesce(a.client_phone, ''), '\D', '', 'g')
                and coalesce(a.client_phone, '') <> ''
              limit 1)) as email
      from public.appointments a
      join public.profiles p on p.id = a.user_id
     where a.reminder_sent_at is null
       and coalesce(a.status, 'pending') in ('pending', 'confirmed')
       and p.reminders_enabled
       and public.account_is_active(p.id)
       and a.appointment_date between (now() at time zone 'UTC')::date - 1 and (now() at time zone 'UTC')::date + 3
       and ((a.appointment_date + a.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC'))
             between now() + interval '30 minutes' and now() + make_interval(hours => p.reminder_hours_before)
       and a.created_at < ((a.appointment_date + a.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC'))
                          - make_interval(hours => p.reminder_hours_before)
       -- linked appointments: only the first one of the booking sends
       and not exists (select 1 from public.appointments e
                        where a.group_id is not null and e.group_id = a.group_id and e.id <> a.id
                          and coalesce(e.status, 'pending') in ('pending', 'confirmed')
                          and (e.appointment_time, e.id) < (a.appointment_time, a.id))
     order by a.appointment_date, a.appointment_time
     limit p_limit
     for update of a skip locked
  ),
  claimed as (
    update public.appointments a
       set reminder_sent_at = now()
      from candidates c
     where (a.id = c.id or (c.group_id is not null and a.group_id = c.group_id))
       and c.email is not null and c.email ~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'
    returning a.id, c.id as lead_id, c.email
  )
  select a.id, a.user_id, a.client_name, cl.email, a.appointment_date, a.appointment_time,
         coalesce((select string_agg(s.name, ', ' order by ap.appointment_time, s.name)
                     from public.appointments ap join public.appointment_services x on x.appointment_id = ap.id join public.services s on s.id = x.service_id
                    where ap.id = a.id or (a.group_id is not null and ap.group_id = a.group_id and coalesce(ap.status, 'pending') in ('pending', 'confirmed'))),
                  (select s.name from public.services s where s.id = a.service_id)),
         coalesce((select string_agg(st2.name, ' & ' order by ap.appointment_time)
                     from public.appointments ap join public.staff st2 on st2.id = ap.staff_id
                    where a.group_id is not null and ap.group_id = a.group_id and coalesce(ap.status, 'pending') in ('pending', 'confirmed')), st.name),
         b.name, b.address,
         p.salon_name, p.email, p.salon_phone, p.salon_address, coalesce(p.locale, 'en-US'), coalesce(p.time_format, '12h'),
         case when p.booking_enabled then p.booking_slug end
    from (select distinct on (lead_id) lead_id, email from claimed) cl
    join public.appointments a on a.id = cl.lead_id
    join public.profiles p on p.id = a.user_id
    left join public.staff st on st.id = a.staff_id
    left join public.branches b on b.id = a.branch_id;
end;
$$;
revoke all on function public.claim_due_reminders(int) from public, anon, authenticated;
grant execute on function public.claim_due_reminders(int) to service_role;
