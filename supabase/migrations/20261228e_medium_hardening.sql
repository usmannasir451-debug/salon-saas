-- 20261228e_medium_hardening.sql
-- Pre-launch audit, Medium/Low database items. Idempotent and non-destructive:
-- no rows are deleted or merged; existing data is never rewritten except where noted.
--   M-1  sales refused at the data layer when the subscription doesn't allow selling
--   M-2  deleting a service/product keeps sales and stock history (and its name / cost)
--   M-4  one client per normalised phone number (skipped, with a notice, if duplicates exist)
--   M-7  no negative prices or expense amounts (new rows; existing rows not re-checked)
--   M-8  indexes on the foreign keys reports filter and join on
--   L-4  logos and expense-receipts storage buckets created by the migration

-- ─── M-1: subscription enforced in the database ─────────────────────────────
-- Mirrors lib/billing/access.ts accessState() exactly, so the database refuses
-- a sale only when the app itself would send the owner to the billing page.
create or replace function public.account_can_sell(p_owner uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when p.subscription_status = 'suspended' then false
      when p.billing_mode = 'manual' then true
      when p.subscription_status in ('active', 'past_due') then true
      when p.subscription_status = 'trialing' then
        p.trial_ends_at is null
        or p.trial_ends_at > now()
        or (p.trial_ends_at > now() - interval '2 days'
            and exists (select 1 from public.subscriptions s
                         where s.owner_id = p.id and s.stripe_subscription_id is not null
                           and s.status in ('trialing', 'active', 'past_due')))
      else false
    end
    from public.profiles p where p.id = p_owner
  ), false)
$$;

create or replace function public.require_selling_account()
returns trigger language plpgsql security definer set search_path = public as $$
declare j jsonb := to_jsonb(new); v_owner uuid;
begin
  if public.is_service_role() then return new; end if;
  if j ->> 'kind' = 'refund' then return new; end if;        -- refunds always allowed (customers get money back)
  v_owner := coalesce(j ->> 'user_id', j ->> 'owner_id')::uuid;
  if v_owner is not null and not public.account_can_sell(v_owner) then
    raise exception 'ACCOUNT_INACTIVE';
  end if;
  return new;
end $$;

drop trigger if exists trg_0a_selling_account on public.walk_ins;
create trigger trg_0a_selling_account before insert on public.walk_ins
  for each row execute function public.require_selling_account();
drop trigger if exists trg_0a_selling_account on public.pos_transactions;
create trigger trg_0a_selling_account before insert on public.pos_transactions
  for each row execute function public.require_selling_account();

-- ─── M-2: catalogue deletes keep history ────────────────────────────────────
alter table public.walk_in_services add column if not exists service_name text;

-- Before a service is deleted, stamp its name on past sale lines; before a product is
-- deleted, freeze its cost on stock history (so past COGS doesn't change).
create or replace function public.keep_service_history()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.walk_in_services set service_name = old.name
   where service_id = old.id and service_name is null;
  return old;
end $$;
drop trigger if exists trg_keep_service_history on public.services;
create trigger trg_keep_service_history before delete on public.services
  for each row execute function public.keep_service_history();

create or replace function public.keep_item_history()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.stock_adjustments set unit_cost = coalesce(unit_cost, old.cost_price)
   where item_id = old.id and unit_cost is null;
  return old;
end $$;
drop trigger if exists trg_keep_item_history on public.inventory_items;
create trigger trg_keep_item_history before delete on public.inventory_items
  for each row execute function public.keep_item_history();

-- History rows now survive the delete (the link is cleared instead of the row being removed).
do $$
declare r record;
begin
  for r in
    select c.conrelid::regclass::text as tbl, a.attname as col, c.conname, c.confrelid::regclass::text as ref
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confdeltype = 'c'
       and (c.conrelid::regclass::text, a.attname) in
           (('walk_in_services','service_id'), ('appointment_services','service_id'), ('stock_adjustments','item_id'))
  loop
    execute format('alter table public.%I alter column %I drop not null', r.tbl, r.col);
    execute format('alter table public.%I drop constraint %I', r.tbl, r.conname);
    execute format('alter table public.%I add constraint %I foreign key (%I) references public.%I(id) on delete set null',
                   r.tbl, r.conname, r.col, r.ref);
  end loop;
end $$;

-- ─── M-4: one client per normalised phone ───────────────────────────────────
do $$
declare v_dups int;
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'clients_owner_phonekey_unique') then
    select count(*) into v_dups from (
      select 1 from public.clients where public.phone_key(phone) <> ''
       group by user_id, public.phone_key(phone) having count(*) > 1) x;
    if v_dups = 0 then
      create unique index clients_owner_phonekey_unique on public.clients (user_id, public.phone_key(phone))
        where public.phone_key(phone) <> '';
    else
      raise notice 'M-4 skipped: % client phone numbers already have duplicate records. Nothing was changed. Merge them, then run this file again.', v_dups;
    end if;
  end if;
end $$;

-- ─── M-7: no negative amounts (new and edited rows) ─────────────────────────
do $$
declare r record;
begin
  for r in select * from (values
      ('expenses','amount'), ('services','price'), ('packages','price'), ('membership_plans','price'),
      ('deals','price'), ('inventory_items','cost_price'), ('inventory_items','selling_price')) v(tbl, col)
  loop
    if exists (select 1 from information_schema.columns where table_schema='public' and table_name=r.tbl and column_name=r.col)
       and not exists (select 1 from pg_constraint where conname = r.tbl || '_' || r.col || '_not_negative') then
      execute format('alter table public.%I add constraint %I check (%I is null or %I >= 0) not valid',
                     r.tbl, r.tbl || '_' || r.col || '_not_negative', r.col, r.col);
    end if;
  end loop;
end $$;

-- ─── M-8: indexes for report filters and joins ──────────────────────────────
create index if not exists idx_walk_ins_branch        on public.walk_ins (branch_id);
create index if not exists idx_walk_ins_staff         on public.walk_ins (staff_id);
create index if not exists idx_walk_ins_appointment   on public.walk_ins (appointment_id);
create index if not exists idx_appointments_branch    on public.appointments (branch_id);
create index if not exists idx_appointments_service   on public.appointments (service_id);
create index if not exists idx_wis_service            on public.walk_in_services (service_id);
create index if not exists idx_pos_tx_branch          on public.pos_transactions (branch_id);
create index if not exists idx_pos_tx_refund_of       on public.pos_transactions (refund_of);
create index if not exists idx_gct_walk_in            on public.gift_card_transactions (walk_in_id);
create index if not exists idx_stock_adj_walk_in      on public.stock_adjustments (walk_in_id);
create index if not exists idx_tips_walk_in           on public.walk_in_tips (walk_in_id);
create index if not exists idx_tips_staff             on public.walk_in_tips (staff_id);
create index if not exists idx_client_mem_owner_phone on public.client_memberships (owner_id, client_phone);
create index if not exists idx_client_pkg_owner_phone on public.client_packages (owner_id, client_phone);

-- ─── L-4: storage buckets the app uploads to ────────────────────────────────
-- Public pictures/receipts under <salon id>/...; written only inside the salon's own folder.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('logos', 'logos', true) on conflict (id) do nothing;
    insert into storage.buckets (id, name, public) values ('expense-receipts', 'expense-receipts', true) on conflict (id) do nothing;

    execute 'drop policy if exists "salon logos read" on storage.objects';
    execute 'create policy "salon logos read" on storage.objects for select using (bucket_id = ''logos'')';
    execute 'drop policy if exists "salon logos write" on storage.objects';
    execute $p$create policy "salon logos write" on storage.objects for all to authenticated
      using (bucket_id = 'logos' and (storage.foldername(name))[1] = public.get_effective_owner_id()::text
             and (auth.uid() = public.get_effective_owner_id() or public.member_is_manager(public.get_effective_owner_id())))
      with check (bucket_id = 'logos' and (storage.foldername(name))[1] = public.get_effective_owner_id()::text
             and (auth.uid() = public.get_effective_owner_id() or public.member_is_manager(public.get_effective_owner_id())))$p$;

    execute 'drop policy if exists "expense receipts read" on storage.objects';
    execute 'create policy "expense receipts read" on storage.objects for select using (bucket_id = ''expense-receipts'')';
    execute 'drop policy if exists "expense receipts write" on storage.objects';
    execute $p$create policy "expense receipts write" on storage.objects for all to authenticated
      using (bucket_id = 'expense-receipts' and (storage.foldername(name))[1] = public.get_effective_owner_id()::text
             and (auth.uid() = public.get_effective_owner_id() or public.member_can(public.get_effective_owner_id(), 'expenses')
                  or public.member_is_manager(public.get_effective_owner_id())))
      with check (bucket_id = 'expense-receipts' and (storage.foldername(name))[1] = public.get_effective_owner_id()::text
             and (auth.uid() = public.get_effective_owner_id() or public.member_can(public.get_effective_owner_id(), 'expenses')
                  or public.member_is_manager(public.get_effective_owner_id())))$p$;
  end if;
end $$;

-- ─── M-2 (reports): sales_report keeps deleted services under their saved name ─
CREATE OR REPLACE FUNCTION public.sales_report(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out json;
begin
  if v_owner is null then return null; end if;
  -- reports: owner, or a role with Reports; a location filter must be one of theirs (rows are limited by table rules too)
  if auth.uid() is not null and auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl') then raise exception 'NOT_ALLOWED'; end if;
  if not public.branch_param_ok(p_branch) then raise exception 'NOT_ALLOWED'; end if;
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
  svc_lines as (
    select ws.service_id, coalesce(sv.name, ws.service_name, 'Deleted service') as name, p.id as sale_id,
           p.svc_net * coalesce(ws.price, sv.price) / nullif(sum(coalesce(ws.price, sv.price)) over (partition by p.id), 0) as amount
      from paid p join walk_in_services ws on ws.walk_in_id = p.id left join services sv on sv.id = ws.service_id
  ),
  prod_lines as (
    select l.item_id, l.name, l.quantity, p.id as sale_id,
           p.prod_net * l.total / nullif(sum(l.total) over (partition by p.id), 0) as amount,
           l.quantity * l.unit_cost as cost
      from paid p join walk_in_products l on l.walk_in_id = p.id
  ),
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
  sold as (
    select g.* from gift_cards g
     where g.owner_id = v_owner and g.refunded_at is null
       and (g.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or g.branch_id = p_branch)
  ),
  memb as (
    select coalesce(sum(t.amount), 0) as amt from membership_transactions t
     where t.owner_id = v_owner and t.revenue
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
    'tax', (select coalesce(sum(tax_amount), 0) from paid) + (select coalesce(sum(sale_tax), 0) from sold),
    'services', (select coalesce(round(sum(svc_net), 2), 0) from paid) + (select amt from appt),
    'products', (select coalesce(round(sum(prod_net), 2), 0) from paid),
    'memberships', (select amt from memb),
    'total', (select coalesce(round(sum(net), 2), 0) from paid) + (select amt from appt) + (select amt from memb),
    'with_products', (select count(*) from paid where prod_gross > 0),
    'by_service', coalesce((select json_agg(x order by x.amount desc) from (
        select service_id as id, name, count(*)::int as qty, round(sum(amount), 2) as amount from svc_lines group by service_id, name) x), '[]'::json),
    'by_product', coalesce((select json_agg(x order by x.amount desc) from (
        select item_id as id, name, sum(quantity) as qty, round(sum(amount), 2) as amount, round(sum(cost), 2) as cost from prod_lines group by item_id, name) x), '[]'::json),
    'by_day', coalesce((select json_agg(x order by x.d) from (
        select d, round(sum(svc_net), 2) as services, round(sum(prod_net), 2) as products from paid group by d) x), '[]'::json),
    -- money taken per payment method, from the till's payment lines (split payments counted per method;
    -- 'gift_card' = paid with a gift card). Refunded sales and refunded gift cards are left out, as elsewhere in this report.
    'by_method', coalesce((select json_agg(x order by x.amount desc) from (
        select pp.method, round(sum(pp.amount), 2) as amount, count(distinct t.id)::int as n
          from pos_transactions t join pos_payments pp on pp.transaction_id = t.id
          left join walk_ins w on w.id = t.walk_in_id
         where t.owner_id = v_owner and t.kind in ('sale', 'gift_card_sale', 'package_sale') and pp.amount > 0
           and (t.created_at at time zone v_tz)::date between p_from and p_to
           and (p_branch is null or t.branch_id = p_branch)
           and (t.kind in ('gift_card_sale', 'package_sale') or coalesce(w.payment_status, 'paid') = 'paid')
           and not (t.kind = 'gift_card_sale' and exists (select 1 from gift_cards g where g.transaction_id = t.id)
                    and not exists (select 1 from gift_cards g where g.transaction_id = t.id and g.refunded_at is null))
         group by pp.method) x), '[]'::json),
    'tips', (select coalesce(round(sum(tip_amount), 2), 0) from paid),
    'gift_card_redeemed', (select coalesce(round(sum(gift_card_amount), 2), 0) from paid),
    'gift_cards_sold', (select coalesce(round(sum(initial_amount), 2), 0) from sold),
    'gift_card_sale_tax', (select coalesce(round(sum(sale_tax), 2), 0) from sold),
    -- packages and memberships sold at checkout (counted as sales when sold) and the tax charged on them
    'packages_sold', (select coalesce(round(sum(mt.amount), 2), 0) from membership_transactions mt
                       where mt.owner_id = v_owner and mt.transaction_id is not null and mt.type = 'payment'
                         and (mt.created_at at time zone v_tz)::date between p_from and p_to and (p_branch is null or mt.branch_id = p_branch)),
    'package_sale_tax', (select coalesce(round(sum(mt.sale_tax), 2), 0) from membership_transactions mt
                       where mt.owner_id = v_owner and mt.transaction_id is not null and mt.type = 'payment'
                         and (mt.created_at at time zone v_tz)::date between p_from and p_to and (p_branch is null or mt.branch_id = p_branch)),
    -- wallet: money clients put in (owed to them, not sales) and wallet money spent on sales (already inside the sales above)
    'wallet_topped_up', (select coalesce(round(sum(l.amount), 2), 0) from wallet_ledger l
                          where l.owner_id = v_owner and l.kind in ('topup', 'change') and (l.created_at at time zone v_tz)::date between p_from and p_to
                            and (p_branch is null or l.branch_id = p_branch)),
    'wallet_used', (select coalesce(round(sum(pp.amount), 2), 0) from pos_transactions t join pos_payments pp on pp.transaction_id = t.id
                     left join walk_ins w on w.id = t.walk_in_id
                    where t.owner_id = v_owner and t.kind = 'sale' and pp.method = 'wallet' and coalesce(w.payment_status, 'paid') = 'paid'
                      and (t.created_at at time zone v_tz)::date between p_from and p_to and (p_branch is null or t.branch_id = p_branch))
  ) into v_out;
  return v_out;
end;
$function$;
