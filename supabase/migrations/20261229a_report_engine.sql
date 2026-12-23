-- 20261229a_report_engine.sql
-- One server-side report engine for the Reports hub, Business Insights and the dashboard.
--
-- public.run_report(key, from, to, branches[], options) returns every report in one shape:
--   { title, summary:[{label,value,type,hint}], columns:[{key,label,type}], rows:[...], chart:{...}, notes:[...] }
-- The screen, the Excel file and the PDF all render that same object, so they always agree.
--
-- Money definitions (the same everywhere; Net revenue equals sales_report.total):
--   Net revenue  = what the salon earned: paid sales after discounts, excluding tax and tips
--                  (+ paid appointments billed without a checkout, + membership revenue).
--   Discounts    = manual/deal discounts + loyalty points redeemed + appointment discounts.
--   Gross sales  = Net revenue + Discounts (list price before discounts; no tax, no tips).
--   Tax          = tax collected for the tax authority (sales + gift cards + packages sold). Never revenue.
--   Tips         = passed to staff. Never revenue.
--   Gift cards and wallet top-ups sold are money held for clients (liabilities), not sales.
--   Refunded sales leave the period they were sold in; refunds are reported on their own.
--
-- Security: run_report checks the Reports permission and resolves branches server-side.
-- A branch-limited user only ever gets their own branches; asking for any other raises
-- BRANCH_NOT_ALLOWED. Helpers live in the private schema report_engine (not exposed by the API).
-- Idempotent and read-only: creates functions, a schema and one type; changes no data.

create schema if not exists report_engine;
revoke all on schema report_engine from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on schema report_engine from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on schema report_engine from authenticated'; end if;
end $$;

drop type if exists report_engine.ctx cascade;
create type report_engine.ctx as (
  owner uuid, tz text, currency text,
  d0 date, d1 date, t0 timestamptz, t1 timestamptz,
  br uuid[],           -- null = no branch restriction (owner / all-locations staff, "All branches")
  grp text,            -- day | week | month (time series grouping)
  opts jsonb
);

-- ─── Branch scope ────────────────────────────────────────────────────────────
create or replace function report_engine.resolve_branches(p_owner uuid, p_branches uuid[])
returns uuid[] language plpgsql stable set search_path = public as $$
declare v_mine uuid[] := public.my_branch_ids(); v_req uuid[];
begin
  select array_agg(distinct b) into v_req from unnest(coalesce(p_branches, '{}'::uuid[])) b where b is not null;
  if v_req is null then return v_mine; end if;                         -- "All branches" = everything this user may see
  if exists (select 1 from unnest(v_req) b where not exists (select 1 from branches x where x.id = b and x.user_id = p_owner)) then
    raise exception 'BRANCH_NOT_ALLOWED';
  end if;
  if v_mine is not null and not (v_req <@ v_mine) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  return v_req;
end $$;

-- ─── Small builders ──────────────────────────────────────────────────────────
create or replace function report_engine.bucket(p_d date, p_grp text)
returns date language sql immutable as $$ select date_trunc(coalesce(p_grp, 'day'), p_d)::date $$;

create or replace function report_engine.col(p_key text, p_label text, p_type text default 'text')
returns jsonb language sql immutable as $$ select jsonb_build_object('key', p_key, 'label', p_label, 'type', p_type) $$;

create or replace function report_engine.kpi(p_label text, p_value numeric, p_type text default 'money', p_hint text default null)
returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('label', p_label, 'value', round(coalesce(p_value, 0), 2), 'type', p_type, 'hint', p_hint)) $$;

create or replace function report_engine.pct(p_part numeric, p_whole numeric)
returns numeric language sql immutable as $$ select case when coalesce(p_whole, 0) = 0 then 0 else round(100 * coalesce(p_part, 0) / p_whole, 1) end $$;

create or replace function report_engine.out(p_title text, p_summary jsonb, p_columns jsonb, p_rows jsonb,
                                             p_chart jsonb default null, p_notes jsonb default '[]'::jsonb)
returns jsonb language sql immutable as $$
  select jsonb_build_object('title', p_title, 'summary', coalesce(p_summary, '[]'::jsonb), 'columns', coalesce(p_columns, '[]'::jsonb),
                            'rows', coalesce(p_rows, '[]'::jsonb), 'chart', p_chart, 'notes', coalesce(p_notes, '[]'::jsonb)) $$;

create or replace function report_engine.branch_note(c report_engine.ctx)
returns jsonb language sql stable as $$
  select case when c.br is null then '[]'::jsonb else jsonb_build_array(
    'Branch filter: membership revenue, prepaid balance spending and payroll aren’t tied to a branch, so they’re only included when All branches is selected by someone with access to every branch.') end $$;

-- ─── Sale-level data (one row per checkout), shared by all money reports ─────
-- net = total − tax (tips are stored outside total); service/product split follows sales_report.
create or replace function report_engine.sales(c report_engine.ctx)
returns table (id uuid, d date, at timestamptz, branch_id uuid, staff_id uuid, client_key text, client_name text, client_phone text,
               appointment_id uuid, paid boolean, refunded boolean, gross numeric, svc_gross numeric, prod_gross numeric,
               discount numeric, loyalty numeric, tax numeric, service_tax numeric, product_tax numeric, tip numeric,
               net numeric, total numeric, svc_net numeric, prod_net numeric, service_total numeric,
               payment_method text, payment_split jsonb, gift_card_amount numeric, refunded_at timestamptz, refund_reason text,
               service_tax_rate numeric, product_tax_rate numeric, deal_id uuid, discount_reason text, discount_type text)
language sql stable set search_path = public as $$
  select w.id, (w.created_at at time zone c.tz)::date, w.created_at, w.branch_id, w.staff_id, public.phone_key(w.client_phone),
         w.client_name, w.client_phone, w.appointment_id, w.payment_status = 'paid', w.payment_status = 'refunded',
         coalesce(w.subtotal, 0),
         greatest(coalesce(w.subtotal, 0) - coalesce(w.product_total, 0), 0),
         coalesce(w.product_total, 0),
         coalesce(w.discount_amount, 0), coalesce(w.loyalty_redeemed, 0), coalesce(w.tax_amount, 0),
         w.service_tax, w.product_tax, coalesce(w.tip_amount, 0),
         coalesce(w.total, 0) - coalesce(w.tax_amount, 0), coalesce(w.total, 0),
         case when coalesce(w.subtotal, 0) > 0
              then (coalesce(w.total, 0) - coalesce(w.tax_amount, 0)) * greatest(coalesce(w.subtotal, 0) - coalesce(w.product_total, 0), 0) / w.subtotal
              else coalesce(w.total, 0) - coalesce(w.tax_amount, 0) end,
         case when coalesce(w.subtotal, 0) > 0
              then (coalesce(w.total, 0) - coalesce(w.tax_amount, 0)) * coalesce(w.product_total, 0) / w.subtotal else 0 end,
         coalesce(w.service_total, w.total, 0),
         w.payment_method, w.payment_split, coalesce(w.gift_card_amount, 0), w.refunded_at, w.refund_reason,
         w.service_tax_rate, w.product_tax_rate, w.deal_id, w.discount_reason, w.discount_type
    from walk_ins w
   where w.user_id = c.owner and w.created_at >= c.t0 and w.created_at < c.t1
     and (c.br is null or w.branch_id = any (c.br))
     and w.payment_status in ('paid', 'refunded')
$$;

-- Paid appointments billed without a checkout sale (same rule as sales_report)
create or replace function report_engine.appt_sales(c report_engine.ctx)
returns table (id uuid, d date, branch_id uuid, staff_id uuid, service_id uuid, client_key text, client_name text,
               gross numeric, discount numeric, net numeric)
language sql stable set search_path = public as $$
  select a.id, a.appointment_date, a.branch_id, a.staff_id, a.service_id, public.phone_key(a.client_phone), a.client_name,
         coalesce(a.total_amount, 0), least(coalesce(a.discount_amount, 0), coalesce(a.total_amount, 0)),
         greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0)
    from appointments a
   where a.user_id = c.owner and a.payment_status = 'paid' and coalesce(a.status, '') <> 'cancelled'
     and a.appointment_date between c.d0 and c.d1
     and (c.br is null or a.branch_id = any (c.br))
     and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
     and not exists (select 1 from walk_ins w where w.user_id = c.owner and w.appointment_id is null
                       and public.phone_key(w.client_phone) = public.phone_key(a.client_phone)
                       and (w.created_at at time zone c.tz)::date = a.appointment_date)
$$;

-- Membership revenue (memberships sold, renewals, prepaid balance spent). No branch: only with "All branches".
create or replace function report_engine.memb_revenue(c report_engine.ctx)
returns table (d date, amount numeric, type text)
language sql stable set search_path = public as $$
  select (t.created_at at time zone c.tz)::date, t.amount, t.type
    from membership_transactions t
   where t.owner_id = c.owner and t.revenue and t.created_at >= c.t0 and t.created_at < c.t1 and c.br is null
$$;

-- expense category names as the app shows them (custom categories: first letter capitalised)
create or replace function report_engine.exp_label(p text)
returns text language sql immutable as $$
  select case p
    when 'rent' then 'Rent' when 'utilities' then 'Utilities' when 'salon_materials' then 'Salon supplies'
    when 'marketing' then 'Marketing' when 'staff_refreshments' then 'Staff refreshments' when 'miscellaneous' then 'Miscellaneous'
    when 'maintenance' then 'Repairs & maintenance' when 'inventory' then 'Stock purchases'
    when 'stock_received' then 'Stock received (no expense recorded)'
    else upper(left(replace(coalesce(p, 'other'), '_', ' '), 1)) || substr(replace(coalesce(p, 'other'), '_', ' '), 2) end
$$;

-- The headline money figures for a period. Every screen uses these.
create or replace function report_engine.money(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with s as (select * from report_engine.sales(c)),
       p as (select * from s where paid),
       a as (select * from report_engine.appt_sales(c)),
       m as (select * from report_engine.memb_revenue(c)),
       gc as (select coalesce(sum(g.sale_tax), 0) as tax, coalesce(sum(g.initial_amount), 0) as sold, count(*) as n from gift_cards g
               where g.owner_id = c.owner and g.refunded_at is null and g.created_at >= c.t0 and g.created_at < c.t1
                 and (c.br is null or g.branch_id = any (c.br))),
       pk as (select coalesce(sum(t.sale_tax), 0) as tax, coalesce(sum(t.amount), 0) as sold from membership_transactions t
               where t.owner_id = c.owner and t.transaction_id is not null and t.type = 'payment'
                 and t.created_at >= c.t0 and t.created_at < c.t1 and (c.br is null or t.branch_id = any (c.br)))
  select jsonb_build_object(
    'net',         round((select coalesce(sum(net), 0) from p) + (select coalesce(sum(net), 0) from a) + (select coalesce(sum(amount), 0) from m), 2),
    'discounts',   round((select coalesce(sum(discount + loyalty), 0) from p) + (select coalesce(sum(discount), 0) from a), 2),
    'manual_discounts', round((select coalesce(sum(discount), 0) from p) + (select coalesce(sum(discount), 0) from a), 2),
    'loyalty',     round((select coalesce(sum(loyalty), 0) from p), 2),
    'services',    round((select coalesce(sum(svc_net), 0) from p) + (select coalesce(sum(net), 0) from a), 2),
    'products',    round((select coalesce(sum(prod_net), 0) from p), 2),
    'memberships', round((select coalesce(sum(amount), 0) from m), 2),
    'tax_sales',   round((select coalesce(sum(tax), 0) from p), 2),
    'tax_gift_cards', round((select tax from gc), 2),
    'tax_packages',   round((select tax from pk), 2),
    'tips',        round((select coalesce(sum(tip), 0) from p), 2),
    'transactions',(select count(*) from p) + (select count(*) from a),
    'checkouts',   (select count(*) from p),
    'refunds',     (select count(*) from s where refunded),
    'refunded_net',round((select coalesce(sum(net), 0) from s where refunded), 2),
    'refunded_total', round((select coalesce(sum(total + tip), 0) from s where refunded), 2),
    'gift_cards_sold', round((select sold from gc), 2),
    'packages_sold',   round((select sold from pk), 2),
    'clients',     (select count(distinct k) from (select client_key k from p where client_key <> '' union select client_key from a where client_key <> '') x)
  )
$$;

-- gross / tax totals derived once so every caller agrees
create or replace function report_engine.money_full(c report_engine.ctx)
returns jsonb language sql stable as $$
  select m || jsonb_build_object(
    'gross', round((m->>'net')::numeric + (m->>'discounts')::numeric, 2),
    'tax',   round((m->>'tax_sales')::numeric + (m->>'tax_gift_cards')::numeric + (m->>'tax_packages')::numeric, 2),
    'avg_ticket', case when (m->>'transactions')::int > 0 then round((m->>'net')::numeric / (m->>'transactions')::int, 2) else 0 end)
  from report_engine.money(c) m
$$;

-- ─── Shared report pieces ────────────────────────────────────────────────────
create or replace function report_engine.money_kpis(m jsonb)
returns jsonb language sql immutable as $$
  select jsonb_build_array(
    report_engine.kpi('Gross sales', (m->>'gross')::numeric, 'money', 'List price of services and products sold, before discounts. Excludes tax and tips.'),
    report_engine.kpi('Discounts', (m->>'discounts')::numeric, 'money', 'Manual and deal discounts, loyalty points redeemed and appointment discounts.'),
    report_engine.kpi('Net revenue', (m->>'net')::numeric, 'money', 'Gross sales minus discounts. What the salon earned; excludes tax collected and tips.'),
    report_engine.kpi('Tax collected', (m->>'tax')::numeric, 'money', 'Collected on behalf of the tax authority. Not revenue.'),
    report_engine.kpi('Tips', (m->>'tips')::numeric, 'money', 'Passed to staff. Not revenue.'),
    report_engine.kpi('Transactions', (m->>'transactions')::numeric, 'int', 'Completed checkouts plus paid appointments billed without a checkout.'),
    report_engine.kpi('Average transaction', (m->>'avg_ticket')::numeric, 'money', 'Net revenue ÷ transactions.'),
    report_engine.kpi('Refunded sales', (m->>'refunds')::numeric, 'int', 'Sales made in this period that were later refunded. They are not counted in revenue.'))
$$;

-- every bucket in the period, so charts and tables have no gaps
create or replace function report_engine.buckets(c report_engine.ctx)
returns table (b date) language sql stable as $$
  select g::date from generate_series(report_engine.bucket(c.d0, c.grp)::timestamp, report_engine.bucket(c.d1, c.grp)::timestamp,
                                      ('1 ' || c.grp)::interval) g
$$;

create or replace function report_engine.method_label(p_owner uuid, p_method text)
returns text language sql stable set search_path = public as $$
  select coalesce(
    (select m ->> 'label' from profiles pr, jsonb_array_elements(case when jsonb_typeof(pr.payment_methods) = 'array' then pr.payment_methods else '[]'::jsonb end) m
      where pr.id = p_owner and m ->> 'value' = p_method limit 1),
    case p_method when 'gift_card' then 'Gift card' when 'wallet' then 'Client wallet' when null then 'Not recorded'
                  else initcap(replace(coalesce(p_method, 'not recorded'), '_', ' ')) end)
$$;

create or replace function report_engine.branch_name(p_id uuid)
returns text language sql stable set search_path = public as $$
  select coalesce((select name from branches where id = p_id), 'No branch')
$$;

-- ═══ SALES ═══════════════════════════════════════════════════════════════════
create or replace function report_engine.r_sales_summary(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with s as (select * from report_engine.sales(c)),
  parts as (
    select report_engine.bucket(d, c.grp) b, count(*) filter (where paid) tx, coalesce(sum(net) filter (where paid), 0) net,
           coalesce(sum(discount + loyalty) filter (where paid), 0) disc, coalesce(sum(tax) filter (where paid), 0) tax,
           coalesce(sum(tip) filter (where paid), 0) tip, count(*) filter (where refunded) ref
      from s group by 1
    union all select report_engine.bucket(d, c.grp), count(*), sum(net), sum(discount), 0, 0, 0 from report_engine.appt_sales(c) group by 1
    union all select report_engine.bucket(d, c.grp), 0, sum(amount), 0, 0, 0, 0 from report_engine.memb_revenue(c) group by 1
    union all select report_engine.bucket((g.created_at at time zone c.tz)::date, c.grp), 0, 0, 0, sum(coalesce(g.sale_tax, 0)), 0, 0
                from gift_cards g where g.owner_id = c.owner and g.refunded_at is null and g.created_at >= c.t0 and g.created_at < c.t1
                 and (c.br is null or g.branch_id = any (c.br)) group by 1
    union all select report_engine.bucket((t.created_at at time zone c.tz)::date, c.grp), 0, 0, 0, sum(coalesce(t.sale_tax, 0)), 0, 0
                from membership_transactions t where t.owner_id = c.owner and t.transaction_id is not null and t.type = 'payment'
                 and t.created_at >= c.t0 and t.created_at < c.t1 and (c.br is null or t.branch_id = any (c.br)) group by 1
  ),
  agg as (select k.b, coalesce(sum(p.tx), 0) tx, coalesce(sum(p.net), 0) net, coalesce(sum(p.disc), 0) disc,
                 coalesce(sum(p.tax), 0) tax, coalesce(sum(p.tip), 0) tip, coalesce(sum(p.ref), 0) ref
            from report_engine.buckets(c) k left join parts p on p.b = k.b group by k.b)
  select report_engine.out('Sales summary',
    report_engine.money_kpis(report_engine.money_full(c)),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('transactions', 'Transactions', 'int'),
      report_engine.col('gross', 'Gross sales', 'money'), report_engine.col('discounts', 'Discounts', 'money'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('tax', 'Tax', 'money'), report_engine.col('tips', 'Tips', 'money'),
      report_engine.col('avg_ticket', 'Avg transaction', 'money'), report_engine.col('refunds', 'Refunded', 'int')),
    (select jsonb_agg(jsonb_build_object('period', b, 'transactions', tx, 'gross', round(net + disc, 2), 'discounts', round(disc, 2),
            'net', round(net, 2), 'tax', round(tax, 2), 'tips', round(tip, 2),
            'avg_ticket', case when tx > 0 then round(net / tx, 2) else 0 end, 'refunds', ref) order by b) from agg),
    jsonb_build_object('type', 'bar', 'x', 'period', 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net revenue'))),
    report_engine.branch_note(c))
$$;

create or replace function report_engine.r_sales_by_service(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  lines as (
    select ws.service_id, coalesce(sv.name, ws.service_name, 'Deleted service') as name, coalesce(sc.name, '') as category,
           coalesce(ws.price, sv.price, 0) as gross,
           p.svc_net * coalesce(ws.price, sv.price, 0) / nullif(sum(coalesce(ws.price, sv.price, 0)) over (partition by p.id), 0) as net
      from p join walk_in_services ws on ws.walk_in_id = p.id
      left join services sv on sv.id = ws.service_id left join service_categories sc on sc.id = sv.category_id
    union all
    select a.service_id, coalesce(sv.name, 'Appointment'), coalesce(sc.name, ''), a.gross, a.net
      from report_engine.appt_sales(c) a left join services sv on sv.id = a.service_id left join service_categories sc on sc.id = sv.category_id
  ),
  g as (select service_id, name, category, count(*) qty, sum(gross) gross, coalesce(sum(net), 0) net from lines group by 1, 2, 3),
  t as (select coalesce(sum(net), 0) tot, coalesce(sum(qty), 0) q from g)
  select report_engine.out('Sales by service',
    jsonb_build_array(report_engine.kpi('Services sold', (select q from t), 'int'), report_engine.kpi('Service revenue (net)', (select tot from t)),
      report_engine.kpi('Different services', (select count(*) from g), 'int'),
      report_engine.kpi('Average service price', case when (select q from t) > 0 then (select tot / q from t) end)),
    jsonb_build_array(report_engine.col('name', 'Service'), report_engine.col('category', 'Category'), report_engine.col('qty', 'Sold', 'int'),
      report_engine.col('gross', 'Gross', 'money'), report_engine.col('discounts', 'Discounts', 'money'), report_engine.col('net', 'Net revenue', 'money'),
      report_engine.col('avg', 'Avg price', 'money'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('name', name, 'category', category, 'qty', qty, 'gross', round(gross, 2),
            'discounts', round(greatest(gross - net, 0), 2), 'net', round(net, 2), 'avg', round(net / nullif(qty, 0), 2),
            'share', report_engine.pct(net, (select tot from t))) order by net desc) from g),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'limit', 12, 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net revenue'))),
    report_engine.branch_note(c))
$$;

create or replace function report_engine.r_sales_by_product(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  lines as (
    select l.item_id, l.name, coalesce(i.category, '') category, l.quantity, coalesce(l.total, 0) as gross,
           p.prod_net * l.total / nullif(sum(l.total) over (partition by p.id), 0) as net, l.quantity * coalesce(l.unit_cost, 0) as cost
      from p join walk_in_products l on l.walk_in_id = p.id left join inventory_items i on i.id = l.item_id
  ),
  g as (select item_id, name, category, sum(quantity) qty, sum(gross) gross, coalesce(sum(net), 0) net, sum(cost) cost from lines group by 1, 2, 3),
  t as (select coalesce(sum(net), 0) net, coalesce(sum(cost), 0) cost, coalesce(sum(qty), 0) qty from g)
  select report_engine.out('Sales by product',
    jsonb_build_array(report_engine.kpi('Units sold', (select qty from t), 'num'), report_engine.kpi('Product revenue (net)', (select net from t)),
      report_engine.kpi('Cost of products sold', (select cost from t), 'money', 'At the cost recorded when each product was sold.'),
      report_engine.kpi('Product margin', (select net - cost from t)),
      report_engine.kpi('Margin %', report_engine.pct((select net - cost from t), (select net from t)), 'pct')),
    jsonb_build_array(report_engine.col('name', 'Product'), report_engine.col('category', 'Category'), report_engine.col('qty', 'Units', 'num'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('cost', 'Cost', 'money'), report_engine.col('margin', 'Margin', 'money'),
      report_engine.col('margin_pct', 'Margin %', 'pct'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('name', name, 'category', category, 'qty', qty, 'net', round(net, 2), 'cost', round(cost, 2),
            'margin', round(net - cost, 2), 'margin_pct', report_engine.pct(net - cost, net), 'share', report_engine.pct(net, (select net from t)))
            order by net desc) from g),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'limit', 12, 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net revenue'),
                       jsonb_build_object('key', 'margin', 'label', 'Margin'))),
    '[]'::jsonb)
$$;

create or replace function report_engine.r_sales_by_staff(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  a as (select * from report_engine.appt_sales(c)),
  tips as (select t.staff_id, sum(t.amount) amt from walk_in_tips t join p on p.id = t.walk_in_id group by 1),
  u as (select staff_id, id, client_key, svc_net, prod_net, net, service_total from p
        union all select staff_id, id, client_key, net, 0, net, gross from a),
  g as (select u.staff_id, count(*) tx, count(distinct nullif(client_key, '')) clients, sum(svc_net) svc, sum(prod_net) prod, sum(net) net,
               sum(service_total) comm_base from u group by 1),
  t as (select coalesce(sum(net), 0) net from g)
  select report_engine.out('Sales by staff',
    jsonb_build_array(report_engine.kpi('Net revenue', (select net from t)), report_engine.kpi('Staff with sales', (select count(*) from g where staff_id is not null), 'int'),
      report_engine.kpi('Tips', (select coalesce(sum(amt), 0) from tips))),
    jsonb_build_array(report_engine.col('name', 'Staff'), report_engine.col('transactions', 'Sales', 'int'), report_engine.col('clients', 'Clients', 'int'),
      report_engine.col('services', 'Service revenue', 'money'), report_engine.col('products', 'Product revenue', 'money'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('avg_ticket', 'Avg sale', 'money'),
      report_engine.col('tips', 'Tips', 'money'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('name', coalesce(st.name, 'Unassigned'), 'transactions', g.tx, 'clients', g.clients,
            'services', round(g.svc, 2), 'products', round(g.prod, 2), 'net', round(g.net, 2), 'avg_ticket', round(g.net / nullif(g.tx, 0), 2),
            'tips', round(coalesce(tp.amt, 0), 2), 'share', report_engine.pct(g.net, (select net from t))) order by g.net desc)
       from g left join staff st on st.id = g.staff_id left join tips tp on tp.staff_id is not distinct from g.staff_id),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net revenue'))),
    jsonb_build_array('Each sale is credited to the stylist on the bill.') || report_engine.branch_note(c))
$$;

create or replace function report_engine.r_sales_by_branch(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  a as (select * from report_engine.appt_sales(c)),
  u as (select branch_id, net, discount + loyalty disc, tax, tip from p union all select branch_id, net, discount, 0, 0 from a),
  g as (select branch_id, count(*) tx, sum(net) net, sum(disc) disc, sum(tax) tax, sum(tip) tip from u group by 1),
  m as (select coalesce(sum(amount), 0) amt from report_engine.memb_revenue(c)),
  rows_ as (
    select report_engine.branch_name(branch_id) as name, tx, net, disc, tax, tip from g
    union all select 'Memberships (no branch)', 0, amt, 0, 0, 0 from m where amt <> 0),
  t as (select coalesce(sum(net), 0) net from rows_)
  select report_engine.out('Sales by branch',
    jsonb_build_array(report_engine.kpi('Net revenue', (select net from t)), report_engine.kpi('Branches', (select count(*) from g where branch_id is not null), 'int')),
    jsonb_build_array(report_engine.col('name', 'Branch'), report_engine.col('transactions', 'Transactions', 'int'),
      report_engine.col('gross', 'Gross sales', 'money'), report_engine.col('discounts', 'Discounts', 'money'), report_engine.col('net', 'Net revenue', 'money'),
      report_engine.col('tax', 'Tax', 'money'), report_engine.col('tips', 'Tips', 'money'), report_engine.col('avg_ticket', 'Avg transaction', 'money'),
      report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('name', name, 'transactions', tx, 'gross', round(net + disc, 2), 'discounts', round(disc, 2), 'net', round(net, 2),
            'tax', round(tax, 2), 'tips', round(tip, 2), 'avg_ticket', round(net / nullif(tx, 0), 2), 'share', report_engine.pct(net, (select net from t)))
            order by net desc) from rows_),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net revenue'))),
    report_engine.branch_note(c))
$$;

create or replace function report_engine.r_sales_by_hour(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select extract(hour from at at time zone c.tz)::int h, net from report_engine.sales(c) where paid),
  g as (select h, count(*) tx, sum(net) net from p group by 1),
  busiest as (select h from g order by tx desc, h limit 1)
  select report_engine.out('Sales by hour of day',
    jsonb_build_array(report_engine.kpi('Busiest hour', (select h from busiest), 'hour', 'Most checkouts started in this hour.'),
      report_engine.kpi('Checkouts', (select coalesce(sum(tx), 0) from g), 'int')),
    jsonb_build_array(report_engine.col('hour', 'Hour', 'hour'), report_engine.col('transactions', 'Checkouts', 'int'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('avg_ticket', 'Avg sale', 'money'), report_engine.col('share', 'Share of checkouts', 'pct')),
    (select jsonb_agg(jsonb_build_object('hour', h, 'transactions', tx, 'net', round(net, 2), 'avg_ticket', round(net / nullif(tx, 0), 2),
            'share', report_engine.pct(tx, (select sum(tx) from g))) order by h) from g),
    jsonb_build_object('type', 'bar', 'x', 'hour', 'series', jsonb_build_array(jsonb_build_object('key', 'transactions', 'label', 'Checkouts'))),
    jsonb_build_array('Checkout sales only (by the time the bill was paid). Use it to plan staffing for busy hours.'))
$$;

create or replace function report_engine.r_sales_by_weekday(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select extract(isodow from d)::int dow, net from report_engine.sales(c) where paid
             union all select extract(isodow from d)::int, net from report_engine.appt_sales(c)),
  days as (select extract(isodow from g)::int dow, count(*) n from generate_series(c.d0, c.d1, interval '1 day') g group by 1),
  g as (select d.dow, d.n, count(p.net) tx, coalesce(sum(p.net), 0) net from days d left join p on p.dow = d.dow group by d.dow, d.n)
  select report_engine.out('Sales by day of week',
    jsonb_build_array(report_engine.kpi('Best day (avg net)', (select dow from g order by net / n desc limit 1), 'weekday')),
    jsonb_build_array(report_engine.col('weekday', 'Day', 'weekday'), report_engine.col('days', 'Days in period', 'int'),
      report_engine.col('transactions', 'Transactions', 'int'), report_engine.col('net', 'Net revenue', 'money'),
      report_engine.col('avg_day', 'Avg net per day', 'money'), report_engine.col('avg_tx_day', 'Avg transactions per day', 'num')),
    (select jsonb_agg(jsonb_build_object('weekday', dow, 'days', n, 'transactions', tx, 'net', round(net, 2), 'avg_day', round(net / n, 2),
            'avg_tx_day', round(tx::numeric / n, 1)) order by dow) from g),
    jsonb_build_object('type', 'bar', 'x', 'weekday', 'series', jsonb_build_array(jsonb_build_object('key', 'avg_day', 'label', 'Avg net per day'))),
    '[]'::jsonb)
$$;

create or replace function report_engine.r_discounts(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  d as (
    select case when p.deal_id is not null then 'Deal: ' || coalesce(dl.name, 'deleted deal')
                when nullif(btrim(p.discount_reason), '') is not null then initcap(btrim(p.discount_reason))
                when p.discount_type = 'percentage' then 'Percentage discount' else 'Fixed discount' end as source,
           p.discount amt, p.gross
      from p left join deals dl on dl.id = p.deal_id where p.discount > 0
    union all select 'Loyalty points redeemed', loyalty, gross from p where loyalty > 0
    union all select 'Appointment discount', discount, gross from report_engine.appt_sales(c) where discount > 0),
  g as (select source, count(*) n, sum(amt) amt, sum(gross) gross from d group by 1),
  m as (select report_engine.money_full(c) m)
  select report_engine.out('Discounts',
    jsonb_build_array(report_engine.kpi('Total discounts', ((select m from m)->>'discounts')::numeric),
      report_engine.kpi('Share of gross sales', report_engine.pct(((select m from m)->>'discounts')::numeric, ((select m from m)->>'gross')::numeric), 'pct'),
      report_engine.kpi('Loyalty redeemed', ((select m from m)->>'loyalty')::numeric),
      report_engine.kpi('Discounted sales', (select count(*) from p where discount > 0 or loyalty > 0), 'int')),
    jsonb_build_array(report_engine.col('source', 'Discount'), report_engine.col('uses', 'Times used', 'int'), report_engine.col('amount', 'Amount', 'money'),
      report_engine.col('avg', 'Avg per use', 'money'), report_engine.col('rate', 'Avg % off', 'pct'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('source', source, 'uses', n, 'amount', round(amt, 2), 'avg', round(amt / nullif(n, 0), 2),
            'rate', report_engine.pct(amt, gross), 'share', report_engine.pct(amt, (select sum(amt) from g))) order by amt desc) from g),
    jsonb_build_object('type', 'hbar', 'x', 'source', 'series', jsonb_build_array(jsonb_build_object('key', 'amount', 'label', 'Discount'))),
    '[]'::jsonb)
$$;

create or replace function report_engine.r_refunds(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with r as (
    select w.id, w.refunded_at, (w.created_at at time zone c.tz)::date sold_on, w.client_name, w.staff_id, w.branch_id,
           coalesce(w.total, 0) + coalesce(w.tip_amount, 0) refunded, coalesce(w.total, 0) - coalesce(w.tax_amount, 0) net, w.refund_reason,
           (select t.invoice_no from pos_transactions t where t.walk_in_id = w.id and t.kind = 'sale' order by t.created_at limit 1) inv
      from walk_ins w
     where w.user_id = c.owner and w.payment_status = 'refunded' and w.refunded_at >= c.t0 and w.refunded_at < c.t1
       and (c.br is null or w.branch_id = any (c.br))),
  m as (select report_engine.money_full(c) m)
  select report_engine.out('Refunds',
    jsonb_build_array(report_engine.kpi('Refunds', (select count(*) from r), 'int'), report_engine.kpi('Amount refunded', (select coalesce(sum(refunded), 0) from r), 'money', 'Including tax and tips returned.'),
      report_engine.kpi('Revenue reversed', (select coalesce(sum(net), 0) from r), 'money', 'Net revenue of the refunded sales.'),
      report_engine.kpi('Refund rate', report_engine.pct((select count(*) from r), ((select m from m)->>'checkouts')::numeric + (select count(*) from r)), 'pct', 'Refunds ÷ checkouts in the period.')),
    jsonb_build_array(report_engine.col('refunded_at', 'Refunded', 'datetime'), report_engine.col('sold_on', 'Sold on', 'date'), report_engine.col('invoice', 'Invoice', 'invoice'),
      report_engine.col('client', 'Client'), report_engine.col('staff', 'Staff'), report_engine.col('branch', 'Branch'),
      report_engine.col('refunded', 'Refunded', 'money'), report_engine.col('reason', 'Reason')),
    (select jsonb_agg(jsonb_build_object('refunded_at', r.refunded_at, 'sold_on', r.sold_on, 'invoice', r.inv, 'client', coalesce(r.client_name, 'Walk-in'),
            'staff', coalesce(st.name, ''), 'branch', report_engine.branch_name(r.branch_id), 'refunded', round(r.refunded, 2), 'reason', coalesce(r.refund_reason, ''))
            order by r.refunded_at desc) from r left join staff st on st.id = r.staff_id),
    null,
    jsonb_build_array('Listed by the date of the refund. Revenue reports remove a refunded sale from the period it was sold in.'))
$$;

create or replace function report_engine.r_transactions(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with s as (select * from report_engine.sales(c)),
  pay as (select t.walk_in_id, t.invoice_no, string_agg(distinct report_engine.method_label(c.owner, pp.method), ', ') methods
            from pos_transactions t left join pos_payments pp on pp.transaction_id = t.id and pp.amount > 0
           where t.owner_id = c.owner and t.kind = 'sale' and t.created_at >= c.t0 and t.created_at < c.t1 + interval '1 day'
           group by t.walk_in_id, t.invoice_no),
  r as (select s.*, pay.invoice_no, coalesce(pay.methods, report_engine.method_label(c.owner, s.payment_method)) methods
          from s left join pay on pay.walk_in_id = s.id order by s.at desc limit 10000)
  select report_engine.out('Transaction register',
    report_engine.money_kpis(report_engine.money_full(c)),
    jsonb_build_array(report_engine.col('at', 'Date & time', 'datetime'), report_engine.col('invoice', 'Invoice', 'invoice'), report_engine.col('client', 'Client'),
      report_engine.col('staff', 'Staff'), report_engine.col('branch', 'Branch'), report_engine.col('gross', 'Gross', 'money'),
      report_engine.col('discounts', 'Discounts', 'money'), report_engine.col('net', 'Net', 'money'), report_engine.col('tax', 'Tax', 'money'),
      report_engine.col('tip', 'Tip', 'money'), report_engine.col('paid', 'Total paid', 'money'), report_engine.col('methods', 'Paid by'),
      report_engine.col('status', 'Status')),
    (select jsonb_agg(jsonb_build_object('at', r.at, 'invoice', r.invoice_no, 'client', coalesce(nullif(r.client_name, ''), 'Walk-in'),
            'staff', coalesce(st.name, ''), 'branch', report_engine.branch_name(r.branch_id), 'gross', round(r.gross, 2),
            'discounts', round(r.discount + r.loyalty, 2), 'net', round(r.net, 2), 'tax', round(r.tax, 2), 'tip', round(r.tip, 2),
            'paid', round(r.total + r.tip, 2), 'methods', r.methods, 'status', case when r.refunded then 'Refunded' else 'Paid' end) order by r.at desc)
       from r left join staff st on st.id = r.staff_id),
    null,
    case when (select count(*) from s) > 10000 then jsonb_build_array('Showing the latest 10,000 sales. Narrow the date range to see the rest.') else '[]'::jsonb end
      || jsonb_build_array('Every checkout in the period. Refunded sales are listed with status Refunded and are not counted in the totals above.'))
$$;

-- ═══ TAX ═════════════════════════════════════════════════════════════════════
create or replace function report_engine.r_tax_summary(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  parts as (
    select report_engine.bucket(d, c.grp) b, sum(net) filter (where tax > 0) taxable, sum(net) filter (where tax = 0) exempt,
           sum(coalesce(service_tax, case when service_tax is null and product_tax is null then 0 end)) svc,
           sum(coalesce(product_tax, 0)) prod, sum(case when service_tax is null and product_tax is null then tax else 0 end) unsplit,
           0::numeric gc, 0::numeric pk
      from p group by 1
    union all select report_engine.bucket((g.created_at at time zone c.tz)::date, c.grp), 0, 0, 0, 0, 0, sum(coalesce(g.sale_tax, 0)), 0
      from gift_cards g where g.owner_id = c.owner and g.refunded_at is null and g.created_at >= c.t0 and g.created_at < c.t1
       and (c.br is null or g.branch_id = any (c.br)) group by 1
    union all select report_engine.bucket((t.created_at at time zone c.tz)::date, c.grp), 0, 0, 0, 0, 0, 0, sum(coalesce(t.sale_tax, 0))
      from membership_transactions t where t.owner_id = c.owner and t.transaction_id is not null and t.type = 'payment'
       and t.created_at >= c.t0 and t.created_at < c.t1 and (c.br is null or t.branch_id = any (c.br)) group by 1),
  agg as (select k.b, coalesce(sum(taxable), 0) taxable, coalesce(sum(exempt), 0) exempt, coalesce(sum(svc), 0) svc, coalesce(sum(prod), 0) prod,
                 coalesce(sum(unsplit), 0) unsplit, coalesce(sum(gc), 0) gc, coalesce(sum(pk), 0) pk
            from report_engine.buckets(c) k left join parts on parts.b = k.b group by k.b),
  t as (select sum(taxable) taxable, sum(svc) svc, sum(prod) prod, sum(unsplit) unsplit, sum(gc) gc, sum(pk) pk,
               sum(svc + prod + unsplit + gc + pk) tot from agg)
  select report_engine.out('Tax collected',
    jsonb_build_array(report_engine.kpi('Total tax collected', (select tot from t), 'money', 'Held for the tax authority; not revenue.'),
      report_engine.kpi('On services', (select svc + unsplit from t)), report_engine.kpi('On products', (select prod from t)),
      report_engine.kpi('On gift cards & packages sold', (select gc + pk from t)),
      report_engine.kpi('Taxable sales (net)', (select taxable from t)),
      report_engine.kpi('Effective rate', report_engine.pct((select svc + prod + unsplit from t), (select taxable from t)), 'pct', 'Tax on sales ÷ taxable net sales.')),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('taxable', 'Taxable sales', 'money'),
      report_engine.col('exempt', 'Untaxed sales', 'money'), report_engine.col('services', 'Tax on services', 'money'),
      report_engine.col('products', 'Tax on products', 'money'), report_engine.col('other', 'Gift cards & packages', 'money'),
      report_engine.col('total', 'Total tax', 'money')),
    (select jsonb_agg(jsonb_build_object('period', b, 'taxable', round(taxable, 2), 'exempt', round(exempt, 2), 'services', round(svc + unsplit, 2),
            'products', round(prod, 2), 'other', round(gc + pk, 2), 'total', round(svc + prod + unsplit + gc + pk, 2)) order by b) from agg),
    jsonb_build_object('type', 'bar', 'x', 'period', 'stacked', true, 'series', jsonb_build_array(
      jsonb_build_object('key', 'services', 'label', 'Services'), jsonb_build_object('key', 'products', 'label', 'Products'),
      jsonb_build_object('key', 'other', 'label', 'Gift cards & packages'))),
    case when (select unsplit from t) > 0 then jsonb_build_array('Some older sales stored tax as one amount; it is shown under services.') else '[]'::jsonb end)
$$;

create or replace function report_engine.r_tax_by_rate(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  l as (
    select 'Services' as kind, service_tax_rate rate, svc_net base, coalesce(service_tax, case when product_tax is null then tax else 0 end) tax from p where svc_net <> 0 or coalesce(service_tax, 0) <> 0
    union all select 'Products', product_tax_rate, prod_net, coalesce(product_tax, 0) from p where prod_net <> 0 or coalesce(product_tax, 0) <> 0),
  g as (select kind, rate, count(*) n, sum(base) base, sum(tax) tax from l group by 1, 2)
  select report_engine.out('Tax by rate',
    jsonb_build_array(report_engine.kpi('Tax on sales', (select coalesce(sum(tax), 0) from g))),
    jsonb_build_array(report_engine.col('kind', 'Applies to'), report_engine.col('rate', 'Rate', 'pct'), report_engine.col('sales', 'Sales', 'int'),
      report_engine.col('base', 'Taxable amount (net)', 'money'), report_engine.col('tax', 'Tax', 'money')),
    (select jsonb_agg(jsonb_build_object('kind', kind, 'rate', rate, 'sales', n, 'base', round(base, 2), 'tax', round(tax, 2)) order by kind, rate nulls last) from g),
    null,
    jsonb_build_array('A blank rate means the sale was made before rates were recorded per sale.'))
$$;

-- ═══ PAYMENTS ════════════════════════════════════════════════════════════════
create or replace function report_engine.payment_lines(c report_engine.ctx)
returns table (d date, method text, method_type text, kind text, amount numeric, transaction_id uuid)
language sql stable set search_path = public as $$
  select (t.created_at at time zone c.tz)::date, pp.method, pp.method_type, t.kind, pp.amount, t.id
    from pos_transactions t join pos_payments pp on pp.transaction_id = t.id
   where t.owner_id = c.owner and t.created_at >= c.t0 and t.created_at < c.t1 and (c.br is null or t.branch_id = any (c.br))
$$;

create or replace function report_engine.r_payments_by_method(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with l as (select * from report_engine.payment_lines(c)),
  g as (select method, max(method_type) mtype,
               coalesce(sum(amount) filter (where kind = 'sale' and amount > 0), 0) sales,
               coalesce(sum(amount) filter (where kind in ('gift_card_sale', 'package_sale', 'wallet_topup') and amount > 0), 0) other,
               coalesce(-sum(amount) filter (where amount < 0), 0) refunds, sum(amount) net, count(distinct transaction_id) filter (where amount > 0) n
          from l group by method),
  new_money as (select coalesce(sum(net), 0) v from g where coalesce(mtype, method) not in ('gift_card', 'wallet'))
  select report_engine.out('Payments by method',
    jsonb_build_array(report_engine.kpi('Money collected', (select v from new_money), 'money', 'All payments received, minus refunds. Excludes gift card and wallet payments, which use money already held.'),
      report_engine.kpi('Cash', (select coalesce(sum(net), 0) from g where mtype = 'cash')),
      report_engine.kpi('Card', (select coalesce(sum(net), 0) from g where mtype = 'card')),
      report_engine.kpi('Other methods', (select coalesce(sum(net), 0) from g where coalesce(mtype, '') not in ('cash', 'card', 'gift_card', 'wallet'))),
      report_engine.kpi('Paid with gift cards & wallet', (select coalesce(sum(net), 0) from g where coalesce(mtype, method) in ('gift_card', 'wallet'))),
      report_engine.kpi('Refunded', (select coalesce(sum(refunds), 0) from g))),
    jsonb_build_array(report_engine.col('method', 'Method'), report_engine.col('payments', 'Payments', 'int'),
      report_engine.col('sales', 'Sales', 'money'), report_engine.col('other', 'Gift cards, packages & top-ups', 'money'),
      report_engine.col('refunds', 'Refunds', 'money'), report_engine.col('net', 'Net received', 'money'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('method', report_engine.method_label(c.owner, method), 'payments', n, 'sales', round(sales, 2),
            'other', round(other, 2), 'refunds', round(refunds, 2), 'net', round(net, 2), 'share', report_engine.pct(net, (select sum(net) from g))) order by net desc) from g),
    jsonb_build_object('type', 'pie', 'x', 'method', 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net received'))),
    jsonb_build_array('From the till’s payment records, so split payments count under each method. Totals include tips paid with each method.'))
$$;

create or replace function report_engine.r_payments_daily(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with l as materialized (select report_engine.bucket(d, c.grp) b, method, amount from report_engine.payment_lines(c)),
  methods as (select distinct method m from l),
  per as (select b, method, sum(amount) filter (where amount > 0) amt from l group by b, method),
  tot as (select b, coalesce(-sum(amount) filter (where amount < 0), 0) refunds, sum(amount) total from l group by b)
  select report_engine.out('Daily payments reconciliation',
    jsonb_build_array(report_engine.kpi('Net received', (select coalesce(sum(amount), 0) from l))),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'))
      || coalesce((select jsonb_agg(report_engine.col('m_' || md5(m), report_engine.method_label(c.owner, m), 'money') order by m) from methods), '[]'::jsonb)
      || jsonb_build_array(report_engine.col('refunds', 'Refunds', 'money'), report_engine.col('total', 'Net received', 'money')),
    (select jsonb_agg(jsonb_build_object('period', k.b)
              || coalesce((select jsonb_object_agg('m_' || md5(per.method), round(per.amt, 2)) from per where per.b = k.b and per.amt is not null), '{}'::jsonb)
              || jsonb_build_object('refunds', round(coalesce(tot.refunds, 0), 2), 'total', round(coalesce(tot.total, 0), 2)) order by k.b)
       from report_engine.buckets(c) k left join tot on tot.b = k.b),
    null,
    jsonb_build_array('Money received per method in each period (refunds shown separately). Compare each column with your bank and card terminal statements.'))
$$;

create or replace function report_engine.r_till_sessions(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with s as (select sh.*, public.shift_summary(sh.id) sm from shifts sh
              where sh.owner_id = c.owner and sh.opened_at >= c.t0 and sh.opened_at < c.t1 and (c.br is null or sh.branch_id = any (c.br))),
  r as (select s.*, case when s.status = 'open' and not public.shift_supervisor(c.owner) then null else (s.sm ->> 'expected_cash')::numeric end expected from s)
  select report_engine.out('Till sessions (cash reconciliation)',
    jsonb_build_array(report_engine.kpi('Sessions', (select count(*) from r), 'int'),
      report_engine.kpi('Cash payments', (select coalesce(sum((sm ->> 'cash_payments')::numeric), 0) from r)),
      report_engine.kpi('Total difference', (select coalesce(sum(difference), 0) from r where status = 'closed'), 'money', 'Counted minus expected cash, over closed sessions. Negative = cash short.'),
      report_engine.kpi('Sessions with a difference', (select count(*) from r where status = 'closed' and coalesce(difference, 0) <> 0), 'int')),
    jsonb_build_array(report_engine.col('branch', 'Branch'), report_engine.col('opened', 'Opened', 'datetime'), report_engine.col('opened_by', 'Opened by'),
      report_engine.col('closed', 'Closed', 'datetime'), report_engine.col('float', 'Opening float', 'money'), report_engine.col('cash', 'Cash payments', 'money'),
      report_engine.col('cash_in', 'Cash in', 'money'), report_engine.col('cash_out', 'Cash out', 'money'), report_engine.col('tips_paid', 'Tips paid out', 'money'),
      report_engine.col('expected', 'Expected cash', 'money'), report_engine.col('counted', 'Counted', 'money'), report_engine.col('difference', 'Difference', 'money'),
      report_engine.col('status', 'Status')),
    (select jsonb_agg(jsonb_build_object('branch', report_engine.branch_name(branch_id), 'opened', opened_at, 'opened_by', opened_by_name, 'closed', closed_at,
            'float', opening_float, 'cash', (sm ->> 'cash_payments')::numeric, 'cash_in', (sm ->> 'cash_in')::numeric, 'cash_out', (sm ->> 'cash_out')::numeric,
            'tips_paid', (sm ->> 'tips_paid')::numeric, 'expected', expected, 'counted', counted_cash, 'difference', difference,
            'status', case when status = 'open' then 'Open' else 'Closed' end) order by opened_at desc) from r),
    null,
    jsonb_build_array('Expected cash = opening float + cash payments (minus cash refunds) + cash in − cash out − tips paid out. While a session is open, only managers see the expected figure.'))
$$;

-- ═══ TIPS ════════════════════════════════════════════════════════════════════
create or replace function report_engine.tip_rows(c report_engine.ctx)
returns table (staff_id uuid, amount numeric, walk_in_id uuid, d date, payment_method text, split jsonb)
language sql stable set search_path = public as $$
  select x.staff_id, x.amount, p.id, p.d, p.payment_method, p.payment_split
    from walk_in_tips x join report_engine.sales(c) p on p.id = x.walk_in_id and p.paid
$$;

create or replace function report_engine.r_tips_by_staff(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with t as (select * from report_engine.tip_rows(c)),
  g as (select staff_id, sum(amount) amt, count(distinct walk_in_id) n from t group by 1)
  select report_engine.out('Tips by staff',
    jsonb_build_array(report_engine.kpi('Tips collected', (select coalesce(sum(amt), 0) from g)), report_engine.kpi('Tipped sales', (select count(distinct walk_in_id) from t), 'int'),
      report_engine.kpi('Average tip', (select sum(amount) / nullif(count(distinct walk_in_id), 0) from t))),
    jsonb_build_array(report_engine.col('name', 'Staff'), report_engine.col('tips', 'Tips', 'money'), report_engine.col('sales', 'Tipped sales', 'int'),
      report_engine.col('avg', 'Avg tip', 'money'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('name', coalesce(st.name, 'Unassigned'), 'tips', round(g.amt, 2), 'sales', g.n, 'avg', round(g.amt / nullif(g.n, 0), 2),
            'share', report_engine.pct(g.amt, (select sum(amt) from g))) order by g.amt desc) from g left join staff st on st.id = g.staff_id),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'series', jsonb_build_array(jsonb_build_object('key', 'tips', 'label', 'Tips'))),
    jsonb_build_array('Tips on paid sales, as assigned to each stylist at checkout. Tips are not revenue.'))
$$;

create or replace function report_engine.r_tips_by_method(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with t as (select * from report_engine.tip_rows(c)),
  tm as (select coalesce(payment_method, 'cash') m, amount a from t where split is null
         union all select e ->> 'method', t.amount * (e ->> 'amount')::numeric / nullif((select sum((q ->> 'amount')::numeric) from jsonb_array_elements(t.split) q), 0)
           from t, jsonb_array_elements(t.split) e where t.split is not null),
  g as (select m, sum(a) amt from tm group by 1)
  select report_engine.out('Tips by payment method',
    jsonb_build_array(report_engine.kpi('Tips collected', (select coalesce(sum(amt), 0) from g)),
      report_engine.kpi('Tips paid in cash', (select coalesce(sum(amt), 0) from g where public.payment_method_type(c.owner, m) = 'cash'), 'money', 'Already in the cash drawer.')),
    jsonb_build_array(report_engine.col('method', 'Method'), report_engine.col('tips', 'Tips', 'money'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('method', report_engine.method_label(c.owner, m), 'tips', round(amt, 2), 'share', report_engine.pct(amt, (select sum(amt) from g))) order by amt desc) from g),
    jsonb_build_object('type', 'pie', 'x', 'method', 'series', jsonb_build_array(jsonb_build_object('key', 'tips', 'label', 'Tips'))),
    jsonb_build_array('A tip on a split payment is shared across its methods in proportion to what each paid.'))
$$;

create or replace function report_engine.r_tips_by_period(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with t as (select * from report_engine.tip_rows(c)),
  g as (select k.b, coalesce(sum(t.amount), 0) amt, count(distinct t.walk_in_id) n
          from report_engine.buckets(c) k left join t on report_engine.bucket(t.d, c.grp) = k.b group by k.b)
  select report_engine.out('Tips over time',
    jsonb_build_array(report_engine.kpi('Tips collected', (select sum(amt) from g))),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('tips', 'Tips', 'money'), report_engine.col('sales', 'Tipped sales', 'int')),
    (select jsonb_agg(jsonb_build_object('period', b, 'tips', round(amt, 2), 'sales', n) order by b) from g),
    jsonb_build_object('type', 'bar', 'x', 'period', 'series', jsonb_build_array(jsonb_build_object('key', 'tips', 'label', 'Tips'))),
    '[]'::jsonb)
$$;

-- ═══ PROFIT & LOSS ══════════════════════════════════════════════════════════
-- Same rules as pnl_report; stock movements are attributed to a branch by the movement's own branch.
create or replace function report_engine.pnl_figures(c report_engine.ctx)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_basis text; m jsonb; v_svc numeric; v_sold numeric; v_used numeric; v_wo numeric; v_rec numeric; v_stock_exp numeric;
        v_exp jsonb; v_exp_total numeric; v_payroll numeric;
begin
  select coalesce(nullif(c.opts ->> 'basis', ''), pnl_stock_basis, 'usage') into v_basis from profiles where id = c.owner;
  if v_basis not in ('usage', 'purchase') then v_basis := 'usage'; end if;
  m := report_engine.money_full(c);
  select coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'service'), 0),
         coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'sold'), 0),
         coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'used'), 0),
         coalesce(sum(-a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind in ('damaged', 'count')), 0),
         coalesce(sum(a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)) filter (where a.kind = 'received'), 0)
    into v_svc, v_sold, v_used, v_wo, v_rec
    from stock_adjustments a left join inventory_items i on i.id = a.item_id left join walk_ins w on w.id = a.walk_in_id
   where a.user_id = c.owner and a.created_at >= c.t0 and a.created_at < c.t1
     and (c.br is null or coalesce(a.branch_id, w.branch_id) = any (c.br));
  select coalesce(sum(amount), 0) into v_stock_exp from expenses
   where user_id = c.owner and expense_date between c.d0 and c.d1 and coalesce(approval_status, 'approved') = 'approved'
     and category = 'inventory' and (c.br is null or branch_id = any (c.br));
  select coalesce(jsonb_agg(x order by x.amount desc), '[]'::jsonb), coalesce(sum(x.amount), 0) into v_exp, v_exp_total from (
    select category, round(sum(amount), 2) as amount, count(*)::int as n from expenses
     where user_id = c.owner and expense_date between c.d0 and c.d1 and coalesce(approval_status, 'approved') = 'approved'
       and (category <> 'inventory' or v_basis = 'purchase') and (c.br is null or branch_id = any (c.br))
     group by category) x;
  if v_basis = 'purchase' then
    v_svc := 0; v_sold := 0; v_used := 0; v_wo := 0;
    if v_rec > v_stock_exp then
      v_exp := v_exp || jsonb_build_array(jsonb_build_object('category', 'stock_received', 'amount', round(v_rec - v_stock_exp, 2), 'n', 0));
      v_exp_total := v_exp_total + (v_rec - v_stock_exp);
    end if;
  end if;
  select coalesce(sum(total_payable), 0) into v_payroll from payroll_entries
   where user_id = c.owner and c.br is null and month between date_trunc('month', c.d0)::date and c.d1;
  return m || jsonb_build_object('basis', v_basis, 'cogs_services', round(v_svc, 2), 'cogs_products', round(v_sold, 2), 'cogs_salon_use', round(v_used, 2),
    'cogs', round(v_svc + v_sold + v_used, 2), 'gross_profit', round((m ->> 'net')::numeric - v_svc - v_sold - v_used, 2),
    'writeoffs', round(v_wo, 2), 'expenses', v_exp, 'expenses_total', round(v_exp_total, 2), 'payroll', round(v_payroll, 2),
    'net_profit', round((m ->> 'net')::numeric - v_svc - v_sold - v_used - v_wo - v_exp_total - v_payroll, 2),
    'stock_purchases', round(v_rec, 2), 'stock_purchase_expenses', round(v_stock_exp, 2),
    'pending_expenses', (select count(*) from expenses where user_id = c.owner and expense_date between c.d0 and c.d1 and approval_status = 'pending'
                          and (c.br is null or branch_id = any (c.br))));
end $$;

create or replace function report_engine.r_pnl(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with f as (select report_engine.pnl_figures(c) f),
  lines as (
    select 1 o, 'Revenue' sec, 'Gross sales' line, (f->>'gross')::numeric amt, false strong from f
    union all select 2, 'Revenue', 'Less discounts', -(f->>'discounts')::numeric, false from f
    union all select 3, 'Revenue', 'Net revenue', (f->>'net')::numeric, true from f
    union all select 4, 'Revenue', '   Services', (f->>'services')::numeric, false from f
    union all select 5, 'Revenue', '   Products', (f->>'products')::numeric, false from f
    union all select 6, 'Revenue', '   Memberships', (f->>'memberships')::numeric, false from f where (f->>'memberships')::numeric <> 0
    union all select 10, 'Cost of goods', 'Products used in services', -(f->>'cogs_services')::numeric, false from f
    union all select 11, 'Cost of goods', 'Products sold', -(f->>'cogs_products')::numeric, false from f
    union all select 12, 'Cost of goods', 'Salon use', -(f->>'cogs_salon_use')::numeric, false from f
    union all select 13, 'Cost of goods', 'Gross profit', (f->>'gross_profit')::numeric, true from f
    union all select 20, 'Expenses', 'Stock written off', -(f->>'writeoffs')::numeric, false from f where (f->>'writeoffs')::numeric <> 0
    union all select 21, 'Expenses', report_engine.exp_label(e->>'category'), -(e->>'amount')::numeric, false from f, jsonb_array_elements(f->'expenses') e
    union all select 40, 'Expenses', 'Payroll', -(f->>'payroll')::numeric, false from f where c.br is null
    union all select 50, 'Result', 'Net profit', (f->>'net_profit')::numeric, true from f
    union all select 60, 'Not revenue (for reference)', 'Tax collected', (f->>'tax')::numeric, false from f
    union all select 61, 'Not revenue (for reference)', 'Tips', (f->>'tips')::numeric, false from f
    union all select 62, 'Not revenue (for reference)', 'Gift cards sold (held for clients)', (f->>'gift_cards_sold')::numeric, false from f
    union all select 63, 'Not revenue (for reference)', 'Refunded sales (net)', (f->>'refunded_net')::numeric, false from f)
  select report_engine.out('Profit & loss',
    (select jsonb_build_array(report_engine.kpi('Net revenue', (f->>'net')::numeric), report_engine.kpi('Gross profit', (f->>'gross_profit')::numeric),
        report_engine.kpi('Expenses', (f->>'expenses_total')::numeric + (f->>'writeoffs')::numeric + (f->>'payroll')::numeric, 'money', 'Operating expenses, stock write-offs and payroll.'),
        report_engine.kpi('Net profit', (f->>'net_profit')::numeric), report_engine.kpi('Net margin', report_engine.pct((f->>'net_profit')::numeric, (f->>'net')::numeric), 'pct')) from f),
    jsonb_build_array(report_engine.col('section', 'Section'), report_engine.col('line', 'Line'), report_engine.col('amount', 'Amount', 'money'),
      report_engine.col('of_revenue', '% of net revenue', 'pct')),
    (select jsonb_agg(jsonb_build_object('section', sec, 'line', line, 'amount', round(amt, 2), 'of_revenue', report_engine.pct(amt, (select (f->>'net')::numeric from f)),
            '_strong', strong) order by o, line) from lines),
    null,
    (select jsonb_build_array(
       case when f->>'basis' = 'purchase' then 'Stock is counted as a cost when bought (Expenses → stock purchases).'
            else 'Stock is counted as a cost when used or sold, at the cost recorded on each movement.' end,
       'Payroll is counted for every month that overlaps the period.')
       || case when (f->>'pending_expenses')::int > 0 then jsonb_build_array((f->>'pending_expenses') || ' expense(s) awaiting approval are not included.') else '[]'::jsonb end
       || report_engine.branch_note(c) from f))
$$;

create or replace function report_engine.r_pnl_by_branch(c report_engine.ctx)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_rows jsonb := '[]'::jsonb; b record; c2 report_engine.ctx; f jsonb; v_tot jsonb;
begin
  for b in select x.id, x.name from branches x where x.user_id = c.owner and (c.br is null or x.id = any (c.br)) order by x.name loop
    c2 := c; c2.br := array[b.id]; f := report_engine.pnl_figures(c2);
    v_rows := v_rows || jsonb_build_object('name', b.name, 'net', (f->>'net')::numeric, 'cogs', (f->>'cogs')::numeric, 'gross_profit', (f->>'gross_profit')::numeric,
      'expenses', (f->>'expenses_total')::numeric + (f->>'writeoffs')::numeric, 'profit', (f->>'gross_profit')::numeric - (f->>'expenses_total')::numeric - (f->>'writeoffs')::numeric,
      'margin', report_engine.pct((f->>'gross_profit')::numeric - (f->>'expenses_total')::numeric - (f->>'writeoffs')::numeric, (f->>'net')::numeric));
  end loop;
  if c.br is null then
    v_tot := report_engine.pnl_figures(c);
    -- what no branch carries: memberships, payroll, and money/costs recorded without a branch
    v_rows := v_rows || jsonb_build_object('name', 'Not assigned to a branch',
      'net', (v_tot->>'net')::numeric - coalesce((select sum((r->>'net')::numeric) from jsonb_array_elements(v_rows) r), 0),
      'cogs', (v_tot->>'cogs')::numeric - coalesce((select sum((r->>'cogs')::numeric) from jsonb_array_elements(v_rows) r), 0),
      'gross_profit', (v_tot->>'gross_profit')::numeric - coalesce((select sum((r->>'gross_profit')::numeric) from jsonb_array_elements(v_rows) r), 0),
      'expenses', (v_tot->>'expenses_total')::numeric + (v_tot->>'writeoffs')::numeric + (v_tot->>'payroll')::numeric
                  - coalesce((select sum((r->>'expenses')::numeric) from jsonb_array_elements(v_rows) r), 0));
    v_rows := (select jsonb_agg(case when r->>'name' = 'Not assigned to a branch'
                 then r || jsonb_build_object('profit', round((r->>'gross_profit')::numeric - (r->>'expenses')::numeric, 2), 'margin', null)
                 else r end) from jsonb_array_elements(v_rows) r);
  end if;
  return report_engine.out('Profit by branch',
    jsonb_build_array(report_engine.kpi('Net profit', coalesce((select sum((r->>'profit')::numeric) from jsonb_array_elements(v_rows) r), 0))),
    jsonb_build_array(report_engine.col('name', 'Branch'), report_engine.col('net', 'Net revenue', 'money'), report_engine.col('cogs', 'Cost of goods', 'money'),
      report_engine.col('gross_profit', 'Gross profit', 'money'), report_engine.col('expenses', 'Expenses', 'money'), report_engine.col('profit', 'Profit', 'money'),
      report_engine.col('margin', 'Margin', 'pct')),
    v_rows,
    jsonb_build_object('type', 'hbar', 'x', 'name', 'series', jsonb_build_array(jsonb_build_object('key', 'profit', 'label', 'Profit'))),
    jsonb_build_array('Branch profit is before costs that aren’t tied to a branch (payroll, memberships, unassigned expenses), which are shown on their own row when All branches is selected.'));
end $$;

-- ═══ WALK-INS & QUEUE ═══════════════════════════════════════════════════════
create or replace function report_engine.r_walkin_summary(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  g as (select k.b, count(p.id) filter (where p.appointment_id is null) wn, coalesce(sum(p.net) filter (where p.appointment_id is null), 0) wnet,
               count(p.id) filter (where p.appointment_id is not null) an, coalesce(sum(p.net) filter (where p.appointment_id is not null), 0) anet
          from report_engine.buckets(c) k left join p on report_engine.bucket(p.d, c.grp) = k.b group by k.b),
  t as (select sum(wn) wn, sum(wnet) wnet, sum(an) an, sum(anet) anet from g)
  select report_engine.out('Walk-in sales',
    (select jsonb_build_array(report_engine.kpi('Walk-in sales', wn, 'int', 'Checkouts not linked to a booking.'), report_engine.kpi('Walk-in revenue', wnet),
        report_engine.kpi('Avg walk-in sale', wnet / nullif(wn, 0)), report_engine.kpi('Share of checkout revenue', report_engine.pct(wnet, wnet + anet), 'pct'),
        report_engine.kpi('Booked checkouts', an, 'int'), report_engine.kpi('Avg booked sale', anet / nullif(an, 0))) from t),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('walkins', 'Walk-in sales', 'int'), report_engine.col('walkin_net', 'Walk-in revenue', 'money'),
      report_engine.col('booked', 'Booked checkouts', 'int'), report_engine.col('booked_net', 'Booked revenue', 'money'), report_engine.col('walkin_share', 'Walk-in share', 'pct')),
    (select jsonb_agg(jsonb_build_object('period', b, 'walkins', wn, 'walkin_net', round(wnet, 2), 'booked', an, 'booked_net', round(anet, 2),
            'walkin_share', report_engine.pct(wnet, wnet + anet)) order by b) from g),
    jsonb_build_object('type', 'bar', 'x', 'period', 'stacked', true, 'series', jsonb_build_array(
      jsonb_build_object('key', 'walkin_net', 'label', 'Walk-ins'), jsonb_build_object('key', 'booked_net', 'label', 'Booked'))),
    jsonb_build_array('A walk-in is a checkout that isn’t linked to an appointment (including queue customers without a booking).'))
$$;

create or replace function report_engine.r_walkin_services(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid and appointment_id is null),
  lines as (select coalesce(sv.name, ws.service_name, 'Deleted service') name,
                   p.svc_net * coalesce(ws.price, sv.price, 0) / nullif(sum(coalesce(ws.price, sv.price, 0)) over (partition by p.id), 0) net
              from p join walk_in_services ws on ws.walk_in_id = p.id left join services sv on sv.id = ws.service_id),
  g as (select name, count(*) n, coalesce(sum(net), 0) net from lines group by 1)
  select report_engine.out('Walk-in services',
    jsonb_build_array(report_engine.kpi('Walk-in services sold', (select coalesce(sum(n), 0) from g), 'int'), report_engine.kpi('Revenue', (select coalesce(sum(net), 0) from g))),
    jsonb_build_array(report_engine.col('name', 'Service'), report_engine.col('qty', 'Sold', 'int'), report_engine.col('net', 'Net revenue', 'money'),
      report_engine.col('avg', 'Avg price', 'money'), report_engine.col('share', 'Share', 'pct')),
    (select jsonb_agg(jsonb_build_object('name', name, 'qty', n, 'net', round(net, 2), 'avg', round(net / nullif(n, 0), 2),
            'share', report_engine.pct(net, (select sum(net) from g))) order by net desc) from g),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'limit', 12, 'series', jsonb_build_array(jsonb_build_object('key', 'net', 'label', 'Net revenue'))),
    '[]'::jsonb)
$$;

create or replace function report_engine.r_queue(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with q as (select * from queue_tickets t where t.owner_id = c.owner and t.day between c.d0 and c.d1 and (c.br is null or t.branch_id = any (c.br))),
  g as (select k.b, count(q.id) joined, count(q.id) filter (where q.status = 'done') served, count(q.id) filter (where q.status = 'cancelled') cancelled,
               count(q.id) filter (where q.status = 'no_show') no_show,
               avg(extract(epoch from (q.started_at - q.joined_at)) / 60) filter (where q.started_at is not null) wait,
               avg(extract(epoch from (q.finished_at - q.started_at)) / 60) filter (where q.finished_at is not null and q.started_at is not null) svc
          from report_engine.buckets(c) k left join q on report_engine.bucket(q.day, c.grp) = k.b group by k.b)
  select report_engine.out('Queue performance',
    (select jsonb_build_array(report_engine.kpi('Joined the queue', count(*), 'int'), report_engine.kpi('Served', count(*) filter (where status = 'done'), 'int'),
        report_engine.kpi('Left / cancelled', count(*) filter (where status = 'cancelled'), 'int'), report_engine.kpi('No-shows', count(*) filter (where status = 'no_show'), 'int'),
        report_engine.kpi('Avg wait (min)', avg(extract(epoch from (started_at - joined_at)) / 60) filter (where started_at is not null), 'num'),
        report_engine.kpi('Avg service time (min)', avg(extract(epoch from (finished_at - started_at)) / 60) filter (where finished_at is not null and started_at is not null), 'num')) from q),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('joined', 'Joined', 'int'), report_engine.col('served', 'Served', 'int'),
      report_engine.col('cancelled', 'Left / cancelled', 'int'), report_engine.col('no_show', 'No-shows', 'int'), report_engine.col('wait', 'Avg wait (min)', 'num'),
      report_engine.col('service', 'Avg service (min)', 'num')),
    (select jsonb_agg(jsonb_build_object('period', b, 'joined', joined, 'served', served, 'cancelled', cancelled, 'no_show', no_show,
            'wait', round(wait::numeric, 1), 'service', round(svc::numeric, 1)) order by b) from g),
    jsonb_build_object('type', 'bar', 'x', 'period', 'series', jsonb_build_array(jsonb_build_object('key', 'served', 'label', 'Served'),
      jsonb_build_object('key', 'no_show', 'label', 'No-shows'))),
    jsonb_build_array('Wait = from joining the queue to starting service.'))
$$;

-- ═══ APPOINTMENTS ═══════════════════════════════════════════════════════════
create or replace function report_engine.appts(c report_engine.ctx)
returns setof appointments language sql stable set search_path = public as $$
  select * from appointments a where a.user_id = c.owner and a.appointment_date between c.d0 and c.d1 and (c.br is null or a.branch_id = any (c.br))
$$;

create or replace function report_engine.r_appointments_summary(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with a as (select * from report_engine.appts(c)),
  g as (select k.b, count(a.id) booked, count(a.id) filter (where a.status = 'completed') completed, count(a.id) filter (where a.status = 'cancelled') cancelled,
               count(a.id) filter (where a.status = 'no_show') no_show, count(a.id) filter (where a.status in ('pending', 'confirmed')) open_,
               count(a.id) filter (where a.source = 'online') online
          from report_engine.buckets(c) k left join a on report_engine.bucket(a.appointment_date, c.grp) = k.b group by k.b),
  t as (select count(*) booked, count(*) filter (where status = 'completed') completed, count(*) filter (where status = 'cancelled') cancelled,
               count(*) filter (where status = 'no_show') no_show, count(*) filter (where source = 'online') online,
               avg(greatest(appointment_date - (created_at at time zone c.tz)::date, 0)) filter (where status <> 'cancelled') lead from a)
  select report_engine.out('Appointments overview',
    (select jsonb_build_array(report_engine.kpi('Appointments', booked, 'int'), report_engine.kpi('Completed', completed, 'int'),
        report_engine.kpi('Cancellation rate', report_engine.pct(cancelled, booked), 'pct'), report_engine.kpi('No-show rate', report_engine.pct(no_show, booked - cancelled), 'pct', 'No-shows ÷ appointments that weren’t cancelled.'),
        report_engine.kpi('Booked online', report_engine.pct(online, booked), 'pct'), report_engine.kpi('Avg days booked ahead', lead, 'num')) from t),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('booked', 'Appointments', 'int'), report_engine.col('completed', 'Completed', 'int'),
      report_engine.col('upcoming', 'Upcoming / open', 'int'), report_engine.col('cancelled', 'Cancelled', 'int'), report_engine.col('no_show', 'No-shows', 'int'),
      report_engine.col('cancel_rate', 'Cancellation %', 'pct'), report_engine.col('online', 'Online', 'int')),
    (select jsonb_agg(jsonb_build_object('period', b, 'booked', booked, 'completed', completed, 'upcoming', open_, 'cancelled', cancelled, 'no_show', no_show,
            'cancel_rate', report_engine.pct(cancelled, booked), 'online', online) order by b) from g),
    jsonb_build_object('type', 'bar', 'x', 'period', 'stacked', true, 'series', jsonb_build_array(
      jsonb_build_object('key', 'completed', 'label', 'Completed'), jsonb_build_object('key', 'upcoming', 'label', 'Upcoming / open'),
      jsonb_build_object('key', 'cancelled', 'label', 'Cancelled'), jsonb_build_object('key', 'no_show', 'label', 'No-shows'))),
    jsonb_build_array('By appointment date. Upcoming / open = still pending or confirmed.'))
$$;

create or replace function report_engine.appt_breakdown(c report_engine.ctx, p_by text, p_title text, p_label text)
returns jsonb language sql stable set search_path = public as $$
  with a as (select a.*, case p_by when 'service' then coalesce(sv.name, 'No service') when 'staff' then coalesce(st.name, 'Unassigned')
                                else initcap(coalesce(a.source, 'staff')) end k
               from report_engine.appts(c) a left join services sv on sv.id = a.service_id left join staff st on st.id = a.staff_id),
  g as (select k, count(*) booked, count(*) filter (where status = 'completed') completed, count(*) filter (where status = 'cancelled') cancelled,
               count(*) filter (where status = 'no_show') no_show, coalesce(sum(total_amount) filter (where status = 'completed'), 0) value from a group by k)
  select report_engine.out(p_title,
    jsonb_build_array(report_engine.kpi('Appointments', (select coalesce(sum(booked), 0) from g), 'int')),
    jsonb_build_array(report_engine.col('name', p_label), report_engine.col('booked', 'Appointments', 'int'), report_engine.col('completed', 'Completed', 'int'),
      report_engine.col('cancelled', 'Cancelled', 'int'), report_engine.col('no_show', 'No-shows', 'int'), report_engine.col('cancel_rate', 'Cancellation %', 'pct'),
      report_engine.col('no_show_rate', 'No-show %', 'pct'), report_engine.col('value', 'Completed value', 'money')),
    (select jsonb_agg(jsonb_build_object('name', k, 'booked', booked, 'completed', completed, 'cancelled', cancelled, 'no_show', no_show,
            'cancel_rate', report_engine.pct(cancelled, booked), 'no_show_rate', report_engine.pct(no_show, booked - cancelled), 'value', round(value, 2)) order by booked desc) from g),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'limit', 12, 'series', jsonb_build_array(jsonb_build_object('key', 'completed', 'label', 'Completed'),
      jsonb_build_object('key', 'cancelled', 'label', 'Cancelled'), jsonb_build_object('key', 'no_show', 'label', 'No-shows'))),
    jsonb_build_array('Completed value = booked price of completed appointments (what was actually paid is in the Sales reports).'))
$$;

create or replace function report_engine.r_appointments_list(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with a as (select a.*, sv.name sname, st.name stname from report_engine.appts(c) a left join services sv on sv.id = a.service_id left join staff st on st.id = a.staff_id
             order by a.appointment_date desc, a.appointment_time desc limit 10000)
  select report_engine.out('Appointment list',
    jsonb_build_array(report_engine.kpi('Appointments', (select count(*) from report_engine.appts(c)), 'int')),
    jsonb_build_array(report_engine.col('date', 'Date', 'date'), report_engine.col('time', 'Time'), report_engine.col('client', 'Client'),
      report_engine.col('service', 'Service'), report_engine.col('staff', 'Staff'), report_engine.col('branch', 'Branch'), report_engine.col('status', 'Status'),
      report_engine.col('source', 'Booked via'), report_engine.col('amount', 'Price', 'money'), report_engine.col('paid', 'Payment')),
    (select jsonb_agg(jsonb_build_object('date', appointment_date, 'time', left(appointment_time::text, 5), 'client', coalesce(client_name, ''),
            'service', coalesce(sname, ''), 'staff', coalesce(stname, ''), 'branch', report_engine.branch_name(branch_id),
            'status', initcap(replace(coalesce(status, ''), '_', '-')), 'source', initcap(coalesce(source, 'staff')), 'amount', round(coalesce(total_amount, 0), 2),
            'paid', initcap(coalesce(payment_status, 'unpaid'))) order by appointment_date desc, appointment_time desc) from a),
    null, '[]'::jsonb)
$$;

create or replace function report_engine.r_booking_lead_time(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with a as (select greatest(appointment_date - (created_at at time zone c.tz)::date, 0) lead, status, source from report_engine.appts(c)),
  b as (select case when lead <= 0 then 1 when lead = 1 then 2 when lead <= 3 then 3 when lead <= 7 then 4 when lead <= 14 then 5 when lead <= 30 then 6 else 7 end o,
               lead, status from a),
  g as (select o, count(*) n, count(*) filter (where status = 'no_show') ns, count(*) filter (where status = 'cancelled') cx from b group by o)
  select report_engine.out('Booking lead time',
    jsonb_build_array(report_engine.kpi('Avg days booked ahead', (select avg(lead) from a), 'num'),
      report_engine.kpi('Same-day bookings', report_engine.pct((select count(*) from a where lead <= 0), (select count(*) from a)), 'pct')),
    jsonb_build_array(report_engine.col('window', 'Booked'), report_engine.col('n', 'Appointments', 'int'), report_engine.col('share', 'Share', 'pct'),
      report_engine.col('cancel_rate', 'Cancellation %', 'pct'), report_engine.col('no_show_rate', 'No-show %', 'pct')),
    (select jsonb_agg(jsonb_build_object('window', (array['Same day', '1 day ahead', '2–3 days ahead', '4–7 days ahead', '8–14 days ahead', '15–30 days ahead', 'Over 30 days ahead'])[o],
            'n', n, 'share', report_engine.pct(n, (select count(*) from a)), 'cancel_rate', report_engine.pct(cx, n), 'no_show_rate', report_engine.pct(ns, n - cx)) order by o) from g),
    jsonb_build_object('type', 'bar', 'x', 'window', 'series', jsonb_build_array(jsonb_build_object('key', 'n', 'label', 'Appointments'))),
    jsonb_build_array('How far ahead clients book, and how that relates to cancellations and no-shows.'))
$$;

-- ═══ STAFF ══════════════════════════════════════════════════════════════════
create or replace function report_engine.r_staff_performance(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select * from report_engine.sales(c) where paid),
  ap as (select * from report_engine.appt_sales(c)),
  svc_cnt as (select p.staff_id, count(*) n from p join walk_in_services ws on ws.walk_in_id = p.id group by 1),
  u as (select staff_id, id, client_key, svc_net, prod_net, net, service_total base from p
        union all select staff_id, id, client_key, net, 0, net, gross from ap),
  g as (select staff_id, count(*) tx, count(distinct nullif(client_key, '')) clients, sum(svc_net) svc, sum(prod_net) prod, sum(net) net, sum(base) base from u group by 1),
  tips as (select t.staff_id, sum(t.amount) amt from walk_in_tips t join p on p.id = t.walk_in_id group by 1),
  ab as (select staff_id, count(*) filter (where status = 'completed') done, count(*) filter (where status = 'no_show') ns,
                count(*) filter (where status <> 'cancelled') kept from report_engine.appts(c) group by 1),
  r as (select g.*, st.name, st.salary_type, coalesce(st.commission_percentage, 0) rate, coalesce(sc.n, 0) + (select count(*) from ap where ap.staff_id is not distinct from g.staff_id) services,
               coalesce(tp.amt, 0) tips, coalesce(ab.done, 0) done, coalesce(ab.ns, 0) ns, coalesce(ab.kept, 0) kept
          from g left join staff st on st.id = g.staff_id left join svc_cnt sc on sc.staff_id is not distinct from g.staff_id
          left join tips tp on tp.staff_id is not distinct from g.staff_id left join ab on ab.staff_id is not distinct from g.staff_id)
  select report_engine.out('Staff performance',
    jsonb_build_array(report_engine.kpi('Net revenue', (select coalesce(sum(net), 0) from r)), report_engine.kpi('Services performed', (select coalesce(sum(services), 0) from r), 'int'),
      report_engine.kpi('Tips', (select coalesce(sum(tips), 0) from r)),
      report_engine.kpi('Estimated commission', (select coalesce(sum(round(base * rate / 100, 2)) filter (where salary_type in ('commission', 'both')), 0) from r), 'money',
                        'On service sales (before discounts), the same basis Payroll uses. Generate payroll for the amounts actually owed.')),
    jsonb_build_array(report_engine.col('name', 'Staff'), report_engine.col('services', 'Services', 'int'), report_engine.col('clients', 'Clients', 'int'),
      report_engine.col('transactions', 'Sales', 'int'), report_engine.col('service_rev', 'Service revenue', 'money'), report_engine.col('product_rev', 'Product revenue', 'money'),
      report_engine.col('net', 'Net revenue', 'money'), report_engine.col('avg_ticket', 'Avg sale', 'money'), report_engine.col('tips', 'Tips', 'money'),
      report_engine.col('commission', 'Est. commission', 'money'), report_engine.col('no_show_rate', 'No-show %', 'pct')),
    (select jsonb_agg(jsonb_build_object('name', coalesce(name, 'Unassigned'), 'services', services, 'clients', clients, 'transactions', tx,
            'service_rev', round(svc, 2), 'product_rev', round(prod, 2), 'net', round(net, 2), 'avg_ticket', round(net / nullif(tx, 0), 2), 'tips', round(tips, 2),
            'commission', case when salary_type in ('commission', 'both') then round(base * rate / 100, 2) else 0 end,
            'no_show_rate', report_engine.pct(ns, kept)) order by net desc) from r),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'series', jsonb_build_array(jsonb_build_object('key', 'service_rev', 'label', 'Services'),
      jsonb_build_object('key', 'product_rev', 'label', 'Products')), 'stacked', true),
    jsonb_build_array('Each sale is credited to the stylist on the bill.') || report_engine.branch_note(c))
$$;

create or replace function report_engine.r_staff_productivity(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with p as (select staff_id, d, net, client_key, id from report_engine.sales(c) where paid
             union all select staff_id, d, net, client_key, id from report_engine.appt_sales(c)),
  svc as (select s.staff_id, count(*) n from report_engine.sales(c) s join walk_in_services ws on ws.walk_in_id = s.id where s.paid group by 1),
  att as (select staff_id, count(*) filter (where status in ('present', 'late', 'half_day')) present from attendance
           where owner_id = c.owner and date between c.d0 and c.d1 and (c.br is null or branch_id = any (c.br)) group by 1),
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
    jsonb_build_array('Days with sales = days the stylist had at least one paid sale. Days present comes from Attendance, when it’s recorded.'))
$$;

-- ═══ CLIENTS ════════════════════════════════════════════════════════════════
-- every paid visit (checkout or paid appointment) for clients with a phone number, within the branch scope, all time up to the period end
create or replace function report_engine.visits(c report_engine.ctx)
returns table (k text, name text, phone text, d date, net numeric)
language sql stable set search_path = public as $$
  select public.phone_key(w.client_phone), w.client_name, w.client_phone, (w.created_at at time zone c.tz)::date, coalesce(w.total, 0) - coalesce(w.tax_amount, 0)
    from walk_ins w where w.user_id = c.owner and w.payment_status = 'paid' and w.created_at < c.t1 and public.phone_key(w.client_phone) <> ''
     and (c.br is null or w.branch_id = any (c.br))
  union all
  select public.phone_key(a.client_phone), a.client_name, a.client_phone, a.appointment_date, greatest(coalesce(a.total_amount, 0) - coalesce(a.discount_amount, 0), 0)
    from appointments a where a.user_id = c.owner and a.payment_status = 'paid' and coalesce(a.status, '') <> 'cancelled' and a.appointment_date <= c.d1
     and public.phone_key(a.client_phone) <> '' and (c.br is null or a.branch_id = any (c.br))
     and not exists (select 1 from walk_ins w where w.appointment_id = a.id)
$$;

create or replace function report_engine.r_clients_new_returning(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with v as (select * from report_engine.visits(c)),
  first as (select k, min(d) f from v group by k),
  pv as (select v.*, report_engine.bucket(v.d, c.grp) b, fi.f from v join first fi using (k) where v.d between c.d0 and c.d1),
  g as (select k2.b, count(distinct pv.k) clients, count(distinct pv.k) filter (where report_engine.bucket(pv.f, c.grp) = k2.b) new_,
               coalesce(sum(pv.net) filter (where report_engine.bucket(pv.f, c.grp) = k2.b), 0) new_rev, coalesce(sum(pv.net) filter (where report_engine.bucket(pv.f, c.grp) < k2.b), 0) ret_rev
          from report_engine.buckets(c) k2 left join pv on pv.b = k2.b group by k2.b),
  t as (select count(distinct k) clients, count(distinct k) filter (where f >= c.d0) new_, coalesce(sum(net) filter (where f >= c.d0), 0) new_rev,
               coalesce(sum(net) filter (where f < c.d0), 0) ret_rev from pv)
  select report_engine.out('New vs returning clients',
    (select jsonb_build_array(report_engine.kpi('Clients served', clients, 'int'), report_engine.kpi('New clients', new_, 'int', 'First paid visit ever falls in the period.'),
        report_engine.kpi('Returning clients', clients - new_, 'int'), report_engine.kpi('Revenue from returning clients', report_engine.pct(ret_rev, new_rev + ret_rev), 'pct')) from t),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('clients', 'Clients', 'int'), report_engine.col('new', 'New', 'int'),
      report_engine.col('returning', 'Returning', 'int'), report_engine.col('new_rev', 'Revenue from new', 'money'), report_engine.col('ret_rev', 'Revenue from returning', 'money')),
    (select jsonb_agg(jsonb_build_object('period', b, 'clients', clients, 'new', new_, 'returning', clients - new_, 'new_rev', round(new_rev, 2), 'ret_rev', round(ret_rev, 2)) order by b) from g),
    jsonb_build_object('type', 'bar', 'x', 'period', 'stacked', true, 'series', jsonb_build_array(jsonb_build_object('key', 'new', 'label', 'New'),
      jsonb_build_object('key', 'returning', 'label', 'Returning'))),
    jsonb_build_array('Clients are matched by phone number; sales without a phone number aren’t counted here. With a branch filter, “new” means new to the selected branches.'))
$$;

create or replace function report_engine.r_client_retention(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with all_v as (select * from report_engine.visits(c)),
  later as (select public.phone_key(w.client_phone) k, (w.created_at at time zone c.tz)::date d from walk_ins w
             where w.user_id = c.owner and w.payment_status = 'paid' and w.created_at >= c.t1 and public.phone_key(w.client_phone) <> ''
               and (c.br is null or w.branch_id = any (c.br))),
  v as (select k, d from all_v union all select k, d from later),
  first as (select k, min(d) f from v group by k having min(d) between c.d0 and c.d1),
  co as (select date_trunc('month', f.f)::date m, f.f first_d, f.k, (select count(*) from v where v.k = f.k) visits,
                (select min(v.d) from v where v.k = f.k and v.d > f.f) second_visit from first f),
  g as (select m, count(*) n, count(second_visit) back, count(second_visit) filter (where second_visit - first_d <= 90) back90, avg(visits) avgv,
               avg(second_visit - first_d) filter (where second_visit is not null) gap from co group by m)
  select report_engine.out('Client retention',
    (select jsonb_build_array(report_engine.kpi('New clients', coalesce(sum(n), 0), 'int'), report_engine.kpi('Came back', report_engine.pct(sum(back), sum(n)), 'pct', 'Share of new clients who have visited again since (up to today).'),
        report_engine.kpi('Came back within 90 days', report_engine.pct(sum(back90), sum(n)), 'pct')) from g),
    jsonb_build_array(report_engine.col('month', 'First visit in', 'month'), report_engine.col('n', 'New clients', 'int'), report_engine.col('back', 'Came back', 'int'),
      report_engine.col('rate', 'Return rate', 'pct'), report_engine.col('rate90', 'Back within 90 days', 'pct'), report_engine.col('gap', 'Avg days to 2nd visit', 'num'),
      report_engine.col('avgv', 'Avg visits so far', 'num')),
    (select jsonb_agg(jsonb_build_object('month', m, 'n', n, 'back', back, 'rate', report_engine.pct(back, n), 'rate90', report_engine.pct(back90, n),
            'gap', round(gap::numeric, 0), 'avgv', round(avgv::numeric, 1)) order by m) from g),
    jsonb_build_object('type', 'bar', 'x', 'month', 'series', jsonb_build_array(jsonb_build_object('key', 'rate', 'label', 'Return rate %'))),
    jsonb_build_array('Groups new clients by the month of their first paid visit and tracks whether they came back. Recent months have had less time to return.'))
$$;

create or replace function report_engine.r_top_clients(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with v as (select * from report_engine.visits(c)),
  life as (select k, min(d) first_visit, count(*) life_visits, sum(net) life_spend from v group by k),
  g as (select k, max(name) name, max(phone) phone, count(*) visits, sum(net) spend, max(d) last_visit from v where d between c.d0 and c.d1 group by k)
  select report_engine.out('Top clients',
    jsonb_build_array(report_engine.kpi('Clients', (select count(*) from g), 'int'),
      report_engine.kpi('Top 20% of clients bring', report_engine.pct((select sum(spend) from (select spend from g order by spend desc limit greatest(1, ((select count(*) from g) / 5)::int)) x), (select sum(spend) from g)), 'pct', 'Share of revenue from the top fifth of clients.')),
    jsonb_build_array(report_engine.col('name', 'Client'), report_engine.col('phone', 'Phone'), report_engine.col('visits', 'Visits', 'int'),
      report_engine.col('spend', 'Spend (net)', 'money'), report_engine.col('avg', 'Avg per visit', 'money'), report_engine.col('last_visit', 'Last visit', 'date'),
      report_engine.col('first_visit', 'Client since', 'date'), report_engine.col('life_spend', 'Lifetime spend', 'money')),
    (select jsonb_agg(x order by (x->>'spend')::numeric desc) from (
       select jsonb_build_object('name', coalesce(nullif(g.name, ''), 'Client'), 'phone', g.phone, 'visits', g.visits, 'spend', round(g.spend, 2),
              'avg', round(g.spend / g.visits, 2), 'last_visit', g.last_visit, 'first_visit', l.first_visit, 'life_spend', round(l.life_spend, 2)) x
         from g join life l using (k) order by g.spend desc limit 500) y),
    null, jsonb_build_array('Top 500 clients by spend in the period.'))
$$;

create or replace function report_engine.r_visit_frequency(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with v as (select * from report_engine.visits(c) where d between c.d0 and c.d1),
  pc as (select k, count(*) n, sum(net) spend, (max(d) - min(d))::numeric / nullif(count(*) - 1, 0) gap from v group by k),
  b as (select case when n = 1 then 1 when n = 2 then 2 when n <= 5 then 3 when n <= 10 then 4 else 5 end o, n, spend from pc),
  g as (select o, count(*) clients, sum(spend) spend, sum(n) visits from b group by o)
  select report_engine.out('Visit frequency',
    jsonb_build_array(report_engine.kpi('Avg visits per client', (select avg(n) from pc), 'num'),
      report_engine.kpi('Avg days between visits', (select avg(gap) from pc where gap is not null), 'num', 'For clients with two or more visits in the period.'),
      report_engine.kpi('One-time clients', report_engine.pct((select count(*) from pc where n = 1), (select count(*) from pc)), 'pct')),
    jsonb_build_array(report_engine.col('band', 'Visits in period'), report_engine.col('clients', 'Clients', 'int'), report_engine.col('share', 'Share of clients', 'pct'),
      report_engine.col('spend', 'Spend (net)', 'money'), report_engine.col('rev_share', 'Share of revenue', 'pct'), report_engine.col('avg_spend', 'Avg spend per client', 'money')),
    (select jsonb_agg(jsonb_build_object('band', (array['1 visit', '2 visits', '3–5 visits', '6–10 visits', '11+ visits'])[o], 'clients', clients,
            'share', report_engine.pct(clients, (select count(*) from pc)), 'spend', round(spend, 2), 'rev_share', report_engine.pct(spend, (select sum(spend) from pc)),
            'avg_spend', round(spend / clients, 2)) order by o) from g),
    jsonb_build_object('type', 'bar', 'x', 'band', 'series', jsonb_build_array(jsonb_build_object('key', 'clients', 'label', 'Clients'))),
    jsonb_build_array('Clients are matched by phone number.'))
$$;

create or replace function report_engine.r_lapsed_clients(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with lim as (select greatest(coalesce(nullif(c.opts ->> 'days', '')::int, 60), 14) n),
  v as (select * from report_engine.visits(c)),
  g as (select k, max(name) name, max(phone) phone, max(d) last_visit, count(*) visits, sum(net) spend from v group by k),
  l as (select *, c.d1 - last_visit since from g where last_visit <= c.d1 - (select n from lim) and last_visit > c.d1 - 730)
  select report_engine.out('Clients to win back',
    jsonb_build_array(report_engine.kpi('Lapsed clients', (select count(*) from l), 'int', 'No paid visit in the last ' || (select n from lim) || ' days (up to the end of the period), but visited in the two years before.'),
      report_engine.kpi('Their lifetime spend', (select coalesce(sum(spend), 0) from l)),
      report_engine.kpi('Regulars among them', (select count(*) from l where visits >= 3), 'int', 'Three or more visits.')),
    jsonb_build_array(report_engine.col('name', 'Client'), report_engine.col('phone', 'Phone'), report_engine.col('last_visit', 'Last visit', 'date'),
      report_engine.col('since', 'Days since', 'int'), report_engine.col('visits', 'Visits', 'int'), report_engine.col('spend', 'Lifetime spend', 'money')),
    (select jsonb_agg(x order by (x->>'spend')::numeric desc) from (
       select jsonb_build_object('name', coalesce(nullif(name, ''), 'Client'), 'phone', phone, 'last_visit', last_visit, 'since', since, 'visits', visits, 'spend', round(spend, 2)) x
         from l order by spend desc limit 1000) y),
    null, jsonb_build_array('Sorted by lifetime spend, so the most valuable clients come first. Change the number of days with the “Not seen for” option.'))
$$;

-- ═══ INVENTORY ══════════════════════════════════════════════════════════════
create or replace function report_engine.stock_now(c report_engine.ctx)
returns table (item_id uuid, name text, category text, unit text, branch_id uuid, qty numeric, reorder numeric, cost numeric, price numeric, supplier text)
language sql stable set search_path = public as $$
  select i.id, i.name, coalesce(i.category, ''), coalesce(i.unit, ''), l.branch_id, l.quantity, coalesce(i.reorder_level, 0), coalesce(i.cost_price, 0),
         coalesce(i.selling_price, 0), coalesce(sp.name, i.supplier, '')
    from inventory_items i join stock_levels l on l.item_id = i.id left join suppliers sp on sp.id = i.supplier_id
   where i.user_id = c.owner and (c.br is null or l.branch_id = any (c.br))
  union all   -- salons that track stock without locations
  select i.id, i.name, coalesce(i.category, ''), coalesce(i.unit, ''), null, coalesce(i.quantity, 0), coalesce(i.reorder_level, 0), coalesce(i.cost_price, 0),
         coalesce(i.selling_price, 0), coalesce(sp.name, i.supplier, '')
    from inventory_items i left join suppliers sp on sp.id = i.supplier_id
   where i.user_id = c.owner and c.br is null and not exists (select 1 from stock_levels l where l.item_id = i.id)
$$;

create or replace function report_engine.r_stock_levels(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with s as (select * from report_engine.stock_now(c)),
  g as (select item_id, name, category, unit, sum(qty) qty, max(reorder) reorder, max(cost) cost, max(price) price from s group by 1, 2, 3, 4)
  select report_engine.out('Stock levels (today)',
    jsonb_build_array(report_engine.kpi('Products', (select count(*) from g), 'int'), report_engine.kpi('Stock value (cost)', (select sum(greatest(qty, 0) * cost) from g)),
      report_engine.kpi('Retail value', (select sum(greatest(qty, 0) * price) from g where price > 0)),
      report_engine.kpi('Low stock', (select count(*) from g where reorder > 0 and qty <= reorder and qty > 0), 'int'),
      report_engine.kpi('Out of stock', (select count(*) from g where qty <= 0), 'int')),
    jsonb_build_array(report_engine.col('name', 'Product'), report_engine.col('category', 'Category'), report_engine.col('qty', 'In stock', 'num'), report_engine.col('unit', 'Unit'),
      report_engine.col('reorder', 'Reorder at', 'num'), report_engine.col('status', 'Status'), report_engine.col('cost', 'Unit cost', 'money'),
      report_engine.col('value', 'Stock value', 'money'), report_engine.col('retail', 'Retail value', 'money')),
    (select jsonb_agg(jsonb_build_object('name', name, 'category', category, 'qty', round(qty, 3), 'unit', unit, 'reorder', reorder,
            'status', case when qty <= 0 then 'Out of stock' when reorder > 0 and qty <= reorder then 'Low' else 'OK' end,
            'cost', cost, 'value', round(greatest(qty, 0) * cost, 2), 'retail', case when price > 0 then round(greatest(qty, 0) * price, 2) end) order by name) from g),
    null, jsonb_build_array('Current stock, regardless of the date range. With a branch filter, only stock held at those branches.'))
$$;

create or replace function report_engine.r_inventory_valuation(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with s as (select * from report_engine.stock_now(c)),
  g as (select coalesce(nullif(category, ''), 'Uncategorised') cat, count(distinct item_id) items, sum(greatest(qty, 0)) units,
               sum(greatest(qty, 0) * cost) cost_v, sum(greatest(qty, 0) * price) filter (where price > 0) retail_v from s group by 1)
  select report_engine.out('Inventory valuation',
    jsonb_build_array(report_engine.kpi('Stock value (cost)', (select coalesce(sum(cost_v), 0) from g)), report_engine.kpi('Retail value', (select coalesce(sum(retail_v), 0) from g))),
    jsonb_build_array(report_engine.col('category', 'Category'), report_engine.col('items', 'Products', 'int'), report_engine.col('units', 'Units', 'num'),
      report_engine.col('cost_value', 'Value at cost', 'money'), report_engine.col('retail_value', 'Value at retail', 'money'), report_engine.col('share', 'Share of value', 'pct')),
    (select jsonb_agg(jsonb_build_object('category', cat, 'items', items, 'units', round(units, 2), 'cost_value', round(cost_v, 2), 'retail_value', round(retail_v, 2),
            'share', report_engine.pct(cost_v, (select sum(cost_v) from g))) order by cost_v desc) from g),
    jsonb_build_object('type', 'pie', 'x', 'category', 'series', jsonb_build_array(jsonb_build_object('key', 'cost_value', 'label', 'Value at cost'))),
    jsonb_build_array('Valued at each product’s current cost price. Retail value only for products with a selling price.'))
$$;

create or replace function report_engine.r_stock_movements(c report_engine.ctx)
returns jsonb language plpgsql stable set search_path = public as $$
declare v_items jsonb := '[]'::jsonb; b uuid; r jsonb;
begin
  if c.d1 - c.d0 > 400 then
    return report_engine.out('Stock movements', '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, null,
      jsonb_build_array('Stock movements cover up to 400 days at a time. Choose a shorter period.'));
  end if;
  if c.br is null then
    v_items := coalesce(public.stock_report(c.d0, c.d1, null) -> 'items', '[]'::jsonb);
  else
    foreach b in array c.br loop
      v_items := v_items || coalesce(public.stock_report(c.d0, c.d1, b) -> 'items', '[]'::jsonb);
    end loop;
  end if;
  select jsonb_agg(x order by x ->> 'name') into r from (
    select jsonb_build_object('name', max(i ->> 'name'), 'unit', max(i ->> 'unit'),
      'opening', round(sum((i->>'opening')::numeric), 3), 'received', round(sum((i->>'received')::numeric), 3),
      'sold', round(sum((i->>'sold')::numeric), 3), 'service', round(sum((i->>'service')::numeric), 3), 'used', round(sum((i->>'used')::numeric), 3),
      'written_off', round(sum((i->>'written_off')::numeric), 3), 'closing', round(sum((i->>'closing')::numeric), 3),
      'closing_value', round(sum((i->>'closing_value')::numeric), 2),
      'consumed_cost', round(sum(coalesce((i->>'sold_cost')::numeric, 0) + coalesce((i->>'service_cost')::numeric, 0) + coalesce((i->>'used_cost')::numeric, 0)), 2)) x
      from jsonb_array_elements(v_items) i group by i ->> 'id') y;
  return report_engine.out('Stock movements',
    jsonb_build_array(report_engine.kpi('Cost of stock consumed', coalesce((select sum((x->>'consumed_cost')::numeric) from jsonb_array_elements(r) x), 0), 'money', 'Sold, used in services and salon use, at recorded cost.'),
      report_engine.kpi('Closing stock value', coalesce((select sum((x->>'closing_value')::numeric) from jsonb_array_elements(r) x), 0))),
    jsonb_build_array(report_engine.col('name', 'Product'), report_engine.col('opening', 'Opening', 'num'), report_engine.col('received', 'Received', 'num'),
      report_engine.col('sold', 'Sold', 'num'), report_engine.col('service', 'Used in services', 'num'), report_engine.col('used', 'Salon use', 'num'),
      report_engine.col('written_off', 'Written off', 'num'), report_engine.col('closing', 'Closing', 'num'), report_engine.col('closing_value', 'Closing value', 'money'),
      report_engine.col('consumed_cost', 'Cost consumed', 'money')),
    coalesce(r, '[]'::jsonb), null,
    jsonb_build_array('Opening and closing quantities are worked out from the stock history recorded for each product.'));
end $$;

create or replace function report_engine.r_product_usage(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with a as (select a.*, coalesce(a.unit_cost, i.cost_price, 0) cost, i.name, coalesce(i.unit, '') unit
               from stock_adjustments a left join inventory_items i on i.id = a.item_id left join walk_ins w on w.id = a.walk_in_id
              where a.user_id = c.owner and a.created_at >= c.t0 and a.created_at < c.t1 and a.kind in ('service', 'used')
                and (c.br is null or coalesce(a.branch_id, w.branch_id) = any (c.br))),
  g as (select coalesce(name, 'Deleted product') name, max(unit) unit, sum(-adjustment) filter (where kind = 'service') svc_qty, sum(-adjustment * cost) filter (where kind = 'service') svc_cost,
               sum(-adjustment) filter (where kind = 'used') use_qty, sum(-adjustment * cost) filter (where kind = 'used') use_cost from a group by 1)
  select report_engine.out('Product usage',
    jsonb_build_array(report_engine.kpi('Used in services (cost)', (select coalesce(sum(svc_cost), 0) from g)), report_engine.kpi('Salon use (cost)', (select coalesce(sum(use_cost), 0) from g))),
    jsonb_build_array(report_engine.col('name', 'Product'), report_engine.col('unit', 'Unit'), report_engine.col('svc_qty', 'Used in services', 'num'),
      report_engine.col('svc_cost', 'Cost (services)', 'money'), report_engine.col('use_qty', 'Salon use', 'num'), report_engine.col('use_cost', 'Cost (salon use)', 'money'),
      report_engine.col('total', 'Total cost', 'money')),
    (select jsonb_agg(jsonb_build_object('name', name, 'unit', unit, 'svc_qty', round(coalesce(svc_qty, 0), 3), 'svc_cost', round(coalesce(svc_cost, 0), 2),
            'use_qty', round(coalesce(use_qty, 0), 3), 'use_cost', round(coalesce(use_cost, 0), 2), 'total', round(coalesce(svc_cost, 0) + coalesce(use_cost, 0), 2))
            order by coalesce(svc_cost, 0) + coalesce(use_cost, 0) desc) from g),
    jsonb_build_object('type', 'hbar', 'x', 'name', 'limit', 12, 'series', jsonb_build_array(jsonb_build_object('key', 'total', 'label', 'Total cost'))),
    jsonb_build_array('Products consumed by services (from service recipes) and taken for salon use.'))
$$;

create or replace function report_engine.r_low_stock(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with s as (select * from report_engine.stock_now(c) where qty <= 0 or (reorder > 0 and qty <= reorder))
  select report_engine.out('Low & out of stock',
    jsonb_build_array(report_engine.kpi('Products to reorder', (select count(*) from s), 'int'),
      report_engine.kpi('Estimated reorder cost', (select coalesce(sum(greatest(reorder * 2 - qty, 0) * cost), 0) from s), 'money', 'Cost to bring each product up to twice its reorder level.')),
    jsonb_build_array(report_engine.col('name', 'Product'), report_engine.col('branch', 'Branch'), report_engine.col('qty', 'In stock', 'num'), report_engine.col('reorder', 'Reorder at', 'num'),
      report_engine.col('suggest', 'Suggested order', 'num'), report_engine.col('cost', 'Est. cost', 'money'), report_engine.col('supplier', 'Supplier')),
    (select jsonb_agg(jsonb_build_object('name', name, 'branch', case when branch_id is null then '' else report_engine.branch_name(branch_id) end, 'qty', round(qty, 3),
            'reorder', reorder, 'suggest', round(greatest(reorder * 2 - qty, 0), 3), 'cost', round(greatest(reorder * 2 - qty, 0) * cost, 2), 'supplier', supplier) order by qty / nullif(reorder, 0) nulls first, name) from s),
    null, jsonb_build_array('Products at or below their reorder level, today.'))
$$;

-- ═══ EXPENSES ═══════════════════════════════════════════════════════════════
create or replace function report_engine.exp(c report_engine.ctx, p_from date, p_to date)
returns setof expenses language sql stable set search_path = public as $$
  select * from expenses e where e.user_id = c.owner and e.expense_date between p_from and p_to
     and coalesce(e.approval_status, 'approved') = 'approved' and (c.br is null or e.branch_id = any (c.br))
$$;

create or replace function report_engine.r_expenses_by_category(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with cur as (select category, count(*) n, sum(amount) amt from report_engine.exp(c, c.d0, c.d1) group by 1),
  prev as (select category, sum(amount) amt from report_engine.exp(c, c.d0 - (c.d1 - c.d0 + 1), c.d0 - 1) group by 1),
  g as (select coalesce(cur.category, prev.category) cat, coalesce(cur.n, 0) n, coalesce(cur.amt, 0) amt, coalesce(prev.amt, 0) prev
          from cur full join prev on prev.category = cur.category)
  select report_engine.out('Expenses by category',
    jsonb_build_array(report_engine.kpi('Total expenses', (select coalesce(sum(amt), 0) from g)), report_engine.kpi('Previous period', (select coalesce(sum(prev), 0) from g), 'money', 'The same number of days just before.'),
      report_engine.kpi('Change', report_engine.pct((select sum(amt) - sum(prev) from g), (select sum(prev) from g)), 'pct'),
      report_engine.kpi('Awaiting approval', (select count(*) from expenses where user_id = c.owner and expense_date between c.d0 and c.d1 and approval_status = 'pending'
                                              and (c.br is null or branch_id = any (c.br))), 'int', 'Not included until approved.')),
    jsonb_build_array(report_engine.col('category', 'Category'), report_engine.col('n', 'Entries', 'int'), report_engine.col('amount', 'Amount', 'money'),
      report_engine.col('share', 'Share', 'pct'), report_engine.col('prev', 'Previous period', 'money'), report_engine.col('change', 'Change', 'pct')),
    (select jsonb_agg(jsonb_build_object('category', report_engine.exp_label(cat), 'n', n, 'amount', round(amt, 2), 'share', report_engine.pct(amt, (select sum(amt) from g)),
            'prev', round(prev, 2), 'change', case when prev > 0 then report_engine.pct(amt - prev, prev) end) order by amt desc) from g),
    jsonb_build_object('type', 'pie', 'x', 'category', 'series', jsonb_build_array(jsonb_build_object('key', 'amount', 'label', 'Amount'))),
    jsonb_build_array('Approved expenses only.'))
$$;

create or replace function report_engine.r_expenses_trend(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with e as (select * from report_engine.exp(c, c.d0, c.d1)),
  g as (select k.b, coalesce(sum(e.amount), 0) amt, count(e.id) n from report_engine.buckets(c) k left join e on report_engine.bucket(e.expense_date, c.grp) = k.b group by k.b),
  m as (select report_engine.money_full(c) m)
  select report_engine.out('Expenses over time',
    jsonb_build_array(report_engine.kpi('Total expenses', (select sum(amt) from g)), report_engine.kpi('Expenses as % of net revenue', report_engine.pct((select sum(amt) from g), ((select m from m) ->> 'net')::numeric), 'pct')),
    jsonb_build_array(report_engine.col('period', 'Period', 'period'), report_engine.col('n', 'Entries', 'int'), report_engine.col('amount', 'Amount', 'money')),
    (select jsonb_agg(jsonb_build_object('period', b, 'n', n, 'amount', round(amt, 2)) order by b) from g),
    jsonb_build_object('type', 'line', 'x', 'period', 'series', jsonb_build_array(jsonb_build_object('key', 'amount', 'label', 'Expenses'))),
    jsonb_build_array('Approved expenses only.'))
$$;

create or replace function report_engine.r_expenses_list(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with e as (select * from expenses e where e.user_id = c.owner and e.expense_date between c.d0 and c.d1 and (c.br is null or e.branch_id = any (c.br)))
  select report_engine.out('Expense list',
    jsonb_build_array(report_engine.kpi('Approved', (select coalesce(sum(amount), 0) from e where coalesce(approval_status, 'approved') = 'approved')),
      report_engine.kpi('Pending approval', (select coalesce(sum(amount), 0) from e where approval_status = 'pending'))),
    jsonb_build_array(report_engine.col('date', 'Date', 'date'), report_engine.col('category', 'Category'), report_engine.col('description', 'Description'),
      report_engine.col('paid_by', 'Paid by'), report_engine.col('method', 'Method'), report_engine.col('branch', 'Branch'), report_engine.col('amount', 'Amount', 'money'),
      report_engine.col('status', 'Status')),
    (select jsonb_agg(jsonb_build_object('date', expense_date, 'category', report_engine.exp_label(category), 'description', coalesce(description, ''),
            'paid_by', coalesce(paid_by, ''), 'method', coalesce(report_engine.method_label(c.owner, payment_method), ''),
            'branch', case when branch_id is null then '' else report_engine.branch_name(branch_id) end, 'amount', round(amount, 2),
            'status', initcap(coalesce(approval_status, 'approved'))) order by expense_date desc, created_at desc) from e),
    null, '[]'::jsonb)
$$;

-- ═══ MONEY HELD FOR CLIENTS (gift cards, memberships & packages, wallet) ══════
create or replace function report_engine.r_gift_cards(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with g as (select * from gift_cards x where x.owner_id = c.owner and x.refunded_at is null and (c.br is null or x.branch_id = any (c.br))),
  tx as (select t.* from gift_card_transactions t join g on g.id = t.card_id where t.created_at >= c.t0 and t.created_at < c.t1),
  live as (select * from g where coalesce(status, 'active') = 'active' and balance > 0 and (expires_on is null or expires_on >= current_date))
  select report_engine.out('Gift cards',
    jsonb_build_array(report_engine.kpi('Sold in period', (select coalesce(sum(initial_amount), 0) from g where created_at >= c.t0 and created_at < c.t1)),
      report_engine.kpi('Redeemed in period', (select coalesce(sum(abs(amount)), 0) from tx where kind = 'redeem')),
      report_engine.kpi('Outstanding balance today', (select coalesce(sum(balance), 0) from live), 'money', 'Unspent balance on active cards: money held for clients (a liability).'),
      report_engine.kpi('Expired unspent', (select coalesce(sum(balance), 0) from g where balance > 0 and expires_on < current_date))),
    jsonb_build_array(report_engine.col('code', 'Card'), report_engine.col('sold', 'Sold on', 'date'), report_engine.col('purchaser', 'Bought by'),
      report_engine.col('recipient', 'For'), report_engine.col('initial', 'Value', 'money'), report_engine.col('balance', 'Balance', 'money'),
      report_engine.col('expires', 'Expires', 'date'), report_engine.col('status', 'Status')),
    (select jsonb_agg(jsonb_build_object('code', code, 'sold', (created_at at time zone c.tz)::date, 'purchaser', coalesce(purchaser_name, ''),
            'recipient', coalesce(recipient_name, ''), 'initial', initial_amount, 'balance', balance, 'expires', expires_on,
            'status', case when expires_on < current_date and balance > 0 then 'Expired' when balance <= 0 then 'Used up' else initcap(coalesce(status, 'active')) end)
            order by created_at desc) from g where balance > 0 or (created_at >= c.t0 and created_at < c.t1)),
    null, jsonb_build_array('Lists cards with a balance, plus every card sold in the period.'))
$$;

create or replace function report_engine.r_memberships_packages(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with mem as (select pl.name, 'Membership' kind, count(*) filter (where m.status = 'active') active,
                      coalesce(sum(m.balance) filter (where m.status = 'active'), 0) bal,
                      coalesce(sum((select sum(greatest((v.value)::numeric, 0)) from jsonb_each_text(case when jsonb_typeof(m.services_remaining) = 'object' then m.services_remaining else '{}'::jsonb end) v)) filter (where m.status = 'active'), 0) sessions,
                      (select count(*) from membership_transactions t where t.membership_id = any (array_agg(m.id)) and t.type in ('payment', 'renewal') and t.created_at >= c.t0 and t.created_at < c.t1) sold,
                      (select coalesce(sum(t.amount), 0) from membership_transactions t where t.membership_id = any (array_agg(m.id)) and t.type in ('payment', 'renewal') and t.created_at >= c.t0 and t.created_at < c.t1) sold_amt,
                      (select count(*) from membership_transactions t where t.membership_id = any (array_agg(m.id)) and t.type = 'service_redemption' and t.created_at >= c.t0 and t.created_at < c.t1) redeemed
                 from client_memberships m join membership_plans pl on pl.id = m.plan_id where m.owner_id = c.owner and c.br is null group by pl.id, pl.name),
  pk as (select p.name, 'Package' kind, count(*) filter (where cp.status = 'active') active, 0::numeric bal,
                coalesce(sum((select sum(greatest((v.value)::numeric, 0)) from jsonb_each_text(case when jsonb_typeof(cp.services_remaining) = 'object' then cp.services_remaining else '{}'::jsonb end) v)) filter (where cp.status = 'active'), 0) sessions,
                count(*) filter (where cp.purchase_date between c.d0 and c.d1) sold, coalesce(sum(cp.amount_paid) filter (where cp.purchase_date between c.d0 and c.d1), 0) sold_amt,
                null::bigint redeemed
           from client_packages cp join packages p on p.id = cp.package_id where cp.owner_id = c.owner and c.br is null group by p.id, p.name),
  r as (select * from mem union all select * from pk)
  select report_engine.out('Memberships & packages',
    jsonb_build_array(report_engine.kpi('Active memberships', (select coalesce(sum(active), 0) from mem), 'int'), report_engine.kpi('Active packages', (select coalesce(sum(active), 0) from pk), 'int'),
      report_engine.kpi('Sold in period', (select coalesce(sum(sold_amt), 0) from r)),
      report_engine.kpi('Prepaid balance held', (select coalesce(sum(bal), 0) from r), 'money', 'Unspent prepaid membership credit (a liability).'),
      report_engine.kpi('Sessions still owed', (select coalesce(sum(sessions), 0) from r), 'int', 'Services clients have paid for but not used yet.')),
    jsonb_build_array(report_engine.col('name', 'Plan / package'), report_engine.col('kind', 'Type'), report_engine.col('active', 'Active', 'int'),
      report_engine.col('sold', 'Sold in period', 'int'), report_engine.col('sold_amt', 'Sales value', 'money'), report_engine.col('redeemed', 'Sessions used in period', 'int'),
      report_engine.col('sessions', 'Sessions still owed', 'int'), report_engine.col('balance', 'Prepaid balance', 'money')),
    (select jsonb_agg(jsonb_build_object('name', name, 'kind', kind, 'active', active, 'sold', sold, 'sold_amt', round(sold_amt, 2), 'redeemed', redeemed,
            'sessions', sessions, 'balance', round(bal, 2)) order by kind desc, sold_amt desc) from r),
    null,
    case when c.br is null then '[]'::jsonb else jsonb_build_array('Memberships and packages aren’t tied to a branch, so this report needs All branches (and access to every branch).') end)
$$;

create or replace function report_engine.r_wallet(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with l as (select * from wallet_ledger x where x.owner_id = c.owner and x.created_at >= c.t0 and x.created_at < c.t1 and (c.br is null or x.branch_id = any (c.br))),
  b as (select name, phone, wallet_balance, (select max(created_at) from wallet_ledger w where w.client_id = cl.id) last_at
          from clients cl where cl.user_id = c.owner and coalesce(cl.wallet_balance, 0) <> 0 and c.br is null)
  select report_engine.out('Client wallet',
    jsonb_build_array(report_engine.kpi('Added in period', (select coalesce(sum(amount) filter (where amount > 0 and kind in ('topup', 'change')), 0) from l)),
      report_engine.kpi('Spent in period', (select coalesce(-sum(amount) filter (where amount < 0), 0) from l)),
      report_engine.kpi('Balance held today', (select coalesce(sum(wallet_balance), 0) from b), 'money', 'Money clients have in their wallets (a liability).'),
      report_engine.kpi('Clients with a balance', (select count(*) from b where wallet_balance > 0), 'int')),
    jsonb_build_array(report_engine.col('name', 'Client'), report_engine.col('phone', 'Phone'), report_engine.col('balance', 'Balance', 'money'), report_engine.col('last', 'Last activity', 'datetime')),
    (select jsonb_agg(jsonb_build_object('name', coalesce(name, ''), 'phone', phone, 'balance', wallet_balance, 'last', last_at) order by wallet_balance desc) from b),
    null,
    case when c.br is null then jsonb_build_array('Wallet balances belong to the client, not a branch.') else jsonb_build_array('Balances are only listed with All branches; the totals above count wallet activity at the selected branches.') end)
$$;

-- ═══ Dispatcher ═════════════════════════════════════════════════════════════
create or replace function public.run_report(p_key text, p_from date, p_to date, p_branches uuid[] default null, p_opts jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); c report_engine.ctx; r jsonb; v_names jsonb;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if not (auth.uid() = v_owner or public.is_service_role() or public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 731 then raise exception 'BAD_RANGE'; end if;
  c.owner := v_owner;
  select coalesce(salon_timezone, 'UTC'), coalesce(salon_currency, 'USD') into c.tz, c.currency from profiles where id = v_owner;
  c.d0 := p_from; c.d1 := p_to;
  c.t0 := p_from::timestamp at time zone c.tz; c.t1 := (p_to + 1)::timestamp at time zone c.tz;
  c.br := report_engine.resolve_branches(v_owner, p_branches);
  c.opts := coalesce(p_opts, '{}'::jsonb);
  c.grp := coalesce(nullif(c.opts ->> 'group', ''), case when p_to - p_from <= 45 then 'day' when p_to - p_from <= 200 then 'week' else 'month' end);
  if c.grp not in ('day', 'week', 'month') then c.grp := 'day'; end if;
  r := case p_key
    when 'sales_summary' then report_engine.r_sales_summary(c)       when 'sales_by_service' then report_engine.r_sales_by_service(c)
    when 'sales_by_product' then report_engine.r_sales_by_product(c) when 'sales_by_staff' then report_engine.r_sales_by_staff(c)
    when 'sales_by_branch' then report_engine.r_sales_by_branch(c)   when 'sales_by_hour' then report_engine.r_sales_by_hour(c)
    when 'sales_by_weekday' then report_engine.r_sales_by_weekday(c) when 'discounts' then report_engine.r_discounts(c)
    when 'refunds' then report_engine.r_refunds(c)                   when 'transactions' then report_engine.r_transactions(c)
    when 'tax_summary' then report_engine.r_tax_summary(c)           when 'tax_by_rate' then report_engine.r_tax_by_rate(c)
    when 'payments_by_method' then report_engine.r_payments_by_method(c) when 'payments_daily' then report_engine.r_payments_daily(c)
    when 'till_sessions' then report_engine.r_till_sessions(c)
    when 'walkin_summary' then report_engine.r_walkin_summary(c)     when 'walkin_services' then report_engine.r_walkin_services(c)
    when 'queue' then report_engine.r_queue(c)
    when 'appointments_summary' then report_engine.r_appointments_summary(c)
    when 'appointments_by_service' then report_engine.appt_breakdown(c, 'service', 'Appointments by service', 'Service')
    when 'appointments_by_staff' then report_engine.appt_breakdown(c, 'staff', 'Appointments by staff', 'Staff')
    when 'appointments_by_source' then report_engine.appt_breakdown(c, 'source', 'Appointments by booking channel', 'Booked via')
    when 'appointments_list' then report_engine.r_appointments_list(c) when 'booking_lead_time' then report_engine.r_booking_lead_time(c)
    when 'staff_performance' then report_engine.r_staff_performance(c) when 'staff_productivity' then report_engine.r_staff_productivity(c)
    when 'tips_by_staff' then report_engine.r_tips_by_staff(c)       when 'tips_by_method' then report_engine.r_tips_by_method(c)
    when 'tips_by_period' then report_engine.r_tips_by_period(c)
    when 'clients_new_returning' then report_engine.r_clients_new_returning(c) when 'client_retention' then report_engine.r_client_retention(c)
    when 'top_clients' then report_engine.r_top_clients(c)           when 'visit_frequency' then report_engine.r_visit_frequency(c)
    when 'lapsed_clients' then report_engine.r_lapsed_clients(c)
    when 'stock_levels' then report_engine.r_stock_levels(c)         when 'inventory_valuation' then report_engine.r_inventory_valuation(c)
    when 'stock_movements' then report_engine.r_stock_movements(c)   when 'product_usage' then report_engine.r_product_usage(c)
    when 'low_stock' then report_engine.r_low_stock(c)
    when 'expenses_by_category' then report_engine.r_expenses_by_category(c) when 'expenses_trend' then report_engine.r_expenses_trend(c)
    when 'expenses_list' then report_engine.r_expenses_list(c)
    when 'pnl' then report_engine.r_pnl(c)                           when 'pnl_by_branch' then report_engine.r_pnl_by_branch(c)
    when 'gift_cards' then report_engine.r_gift_cards(c)             when 'memberships_packages' then report_engine.r_memberships_packages(c)
    when 'wallet' then report_engine.r_wallet(c)
    else null end;
  if r is null then raise exception 'UNKNOWN_REPORT'; end if;
  if c.br is not null then select coalesce(jsonb_agg(name order by name), '[]'::jsonb) into v_names from branches where id = any (c.br); end if;
  return r || jsonb_build_object('key', p_key, 'from', p_from, 'to', p_to, 'group', c.grp, 'currency', c.currency, 'timezone', c.tz,
                                 'branches', v_names, 'all_branches', c.br is null, 'generated_at', now());
end $$;

revoke all on function public.run_report(text, date, date, uuid[], jsonb) from public;
grant execute on function public.run_report(text, date, date, uuid[], jsonb) to authenticated;


-- ═══ Business Insights data (same definitions, multiple branches) ═══════════
-- Derived from insights_facts; the branch filter now always applies the caller's own branches.
CREATE OR REPLACE FUNCTION public.insights_facts_multi(p_from date, p_to date, p_branches uuid[] DEFAULT NULL::uuid[])
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_out json;
  v_br uuid[];
begin
  if v_owner is null then return null; end if;
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl') then raise exception 'NOT_ALLOWED'; end if;
  v_br := report_engine.resolve_branches(v_owner, p_branches);   -- a branch-limited user only ever sees their own branches
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  with appts as (
    select a.* from appointments a
     where a.user_id = v_owner and a.appointment_date between p_from and p_to
       and (v_br is null or a.branch_id = any (v_br))
  ),
  appts8 as (   -- last 8 weeks, for weekday patterns
    select a.appointment_date from appointments a
     where a.user_id = v_owner and a.appointment_date between p_to - 55 and p_to
       and coalesce(a.status, 'pending') not in ('cancelled', 'no_show')
       and (v_br is null or a.branch_id = any (v_br))
  ),
  sales as (
    select w.*, (w.created_at at time zone v_tz)::date as d from walk_ins w
     where w.user_id = v_owner and w.payment_status = 'paid'
       and (v_br is null or w.branch_id = any (v_br))
  ),
  visits as (   -- one row per client per visit day, all time (for new vs returning / lapsed)
    select public.phone_key(client_phone) as k, d from sales where public.phone_key(client_phone) <> ''
    union
    select public.phone_key(a.client_phone), a.appointment_date from appointments a
     where a.user_id = v_owner and a.status = 'completed' and public.phone_key(a.client_phone) <> ''
       and (v_br is null or a.branch_id = any (v_br))
  ),
  firsts as (select k, min(d) as first_d, max(d) filter (where d <= p_to) as last_d from visits group by k),
  staff_rev as (
    select s.staff_id, count(*) as n,
           sum(case when coalesce(s.subtotal, 0) > 0
                    then (coalesce(s.total, 0) - coalesce(s.tax_amount, 0)) * greatest(coalesce(s.subtotal, 0) - coalesce(s.product_total, 0), 0) / s.subtotal
                    else coalesce(s.total, 0) - coalesce(s.tax_amount, 0) end) as revenue
      from sales s where s.d between p_from and p_to and s.staff_id is not null group by s.staff_id
  )
  select json_build_object(
    'appointments', (select json_build_object(
        'total', count(*),
        'completed', count(*) filter (where status = 'completed'),
        'cancelled', count(*) filter (where status = 'cancelled'),
        'no_show', count(*) filter (where status = 'no_show'),
        'online', count(*) filter (where source = 'online')) from appts),
    'weekday_8w', coalesce((select json_agg(json_build_object('dow', dow, 'n', n) order by dow) from (
        select extract(dow from appointment_date)::int as dow, count(*) as n from appts8 group by 1) x), '[]'::json),
    'open_weekdays', coalesce((select json_agg(distinct h.weekday) from business_hours h where h.owner_id = v_owner and h.is_open), '[]'::json),
    'clients', json_build_object(
        'unique', (select count(distinct k) from visits where d between p_from and p_to),
        'new', (select count(*) from firsts where first_d between p_from and p_to),
        'lapsed', (select count(*) from firsts where last_d between p_to - 180 and p_to - 61)),
    'staff', coalesce((select json_agg(x order by x.revenue desc) from (
        select st.id, st.name, coalesce(r.revenue, 0)::numeric(12,2) as revenue, coalesce(r.n, 0) as sales,
               (select count(*) from appts a where a.staff_id = st.id and a.status = 'completed') as completed,
               (select count(*) from appts a where a.staff_id = st.id and a.status in ('cancelled', 'no_show')) as lost
          from staff st left join staff_rev r on r.staff_id = st.id
         where st.user_id = v_owner and coalesce(st.is_active, true) and st.provides_services) x), '[]'::json),
    'service_costs', coalesce((select json_agg(x) from (
        select s.id, s.name, coalesce(s.price, 0) as price,
               round(sum(sp.quantity * coalesce(i.cost_price, 0)), 2) as product_cost
          from services s join service_products sp on sp.service_id = s.id join inventory_items i on i.id = sp.item_id
         where s.user_id = v_owner group by s.id, s.name, s.price) x), '[]'::json),
    'inventory', json_build_object(
        'items', (select count(*) from inventory_items where user_id = v_owner),
        'value', (select coalesce(round(sum(greatest(coalesce(quantity, 0), 0) * coalesce(cost_price, 0)), 2), 0) from inventory_items where user_id = v_owner),
        'low', coalesce((select json_agg(json_build_object('name', name, 'quantity', quantity, 'reorder_level', reorder_level, 'unit', unit))
                  from inventory_items where user_id = v_owner and reorder_level is not null and coalesce(quantity, 0) <= reorder_level), '[]'::json),
        'frequent', coalesce((select json_agg(x order by x.receipts desc) from (
            select i.name, count(*) as receipts, round(sum(a.adjustment * coalesce(a.unit_cost, i.cost_price, 0)), 2) as spent
              from stock_adjustments a join inventory_items i on i.id = a.item_id
             where a.user_id = v_owner and a.kind = 'received'
               and (a.created_at at time zone v_tz)::date between p_to - 59 and p_to
             group by i.name having count(*) >= 3) x), '[]'::json),
        'idle', coalesce((select json_agg(x order by x.value desc) from (
            select i.name, round(i.quantity * coalesce(i.cost_price, 0), 2) as value
              from inventory_items i
             where i.user_id = v_owner and coalesce(i.quantity, 0) > 0 and coalesce(i.cost_price, 0) > 0
               and i.created_at < now() - interval '60 days'
               and not exists (select 1 from stock_adjustments a where a.item_id = i.id
                                 and a.kind in ('service', 'sold', 'used') and a.created_at > now() - interval '60 days')) x), '[]'::json)),
    'memberships_expiring', (select count(*) from client_packages cp where cp.owner_id = v_owner and cp.status = 'active'
                               and cp.expiry_date between p_to and p_to + 30)
  ) into v_out;
  return v_out;
end;
$function$;

create or replace function report_engine.insight_shape(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with f as (select report_engine.pnl_figures(c) f)
  select jsonb_build_object(
    'revenue', f->'net', 'gross_profit', f->'gross_profit', 'net_profit', f->'net_profit', 'payroll', f->'payroll',
    'expenses', f->'expenses', 'expenses_total', f->'expenses_total', 'pending_expenses', f->'pending_expenses',
    'stock_purchases', f->'stock_purchases', 'stock_purchase_expenses', f->'stock_purchase_expenses',
    'cogs', jsonb_build_object('total', f->'cogs'),
    'sales', jsonb_build_object('sales', f->'transactions', 'refunds', f->'refunds', 'refunded_amount', f->'refunded_net',
        'gross', f->'gross', 'discounts', f->'discounts', 'tax', f->'tax', 'tips', f->'tips',
        'with_products', (select count(*) from report_engine.sales(c) s where s.paid and s.prod_gross > 0),
        'by_service', coalesce((select jsonb_agg(jsonb_build_object('id', r->>'name', 'name', r->>'name', 'qty', (r->>'qty')::numeric, 'amount', (r->>'net')::numeric))
                                  from jsonb_array_elements(report_engine.r_sales_by_service(c)->'rows') r), '[]'::jsonb)))
  from f
$$;

create or replace function public.insights_data(p_from date, p_to date, p_branches uuid[] default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); c report_engine.ctx; p report_engine.ctx; v_days int;
begin
  if v_owner is null then return null; end if;
  if not (auth.uid() = v_owner or public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  if p_to < p_from or p_to - p_from > 731 then raise exception 'BAD_RANGE'; end if;
  c.owner := v_owner; select coalesce(salon_timezone, 'UTC'), coalesce(salon_currency, 'USD') into c.tz, c.currency from profiles where id = v_owner;
  c.br := report_engine.resolve_branches(v_owner, p_branches); c.opts := '{}'::jsonb; c.grp := 'day';
  c.d0 := p_from; c.d1 := p_to; c.t0 := p_from::timestamp at time zone c.tz; c.t1 := (p_to + 1)::timestamp at time zone c.tz;
  v_days := p_to - p_from + 1;
  p := c; p.d1 := p_from - 1; p.d0 := p_from - v_days; p.t0 := p.d0::timestamp at time zone c.tz; p.t1 := p_from::timestamp at time zone c.tz;
  return jsonb_build_object('current', report_engine.insight_shape(c), 'previous', report_engine.insight_shape(p),
                            'facts', public.insights_facts_multi(p_from, p_to, p_branches),
                            'previous_range', jsonb_build_object('from', p.d0, 'to', p.d1), 'all_branches', c.br is null);
end $$;
revoke all on function public.insights_data(date, date, uuid[]) from public;
grant execute on function public.insights_data(date, date, uuid[]) to authenticated;
revoke all on function public.insights_facts_multi(date, date, uuid[]) from public;
grant execute on function public.insights_facts_multi(date, date, uuid[]) to authenticated;


-- ═══ Dashboard money tiles ═══════════════════════════════════════════════════
-- Same figures as the reports (money_full), so the dashboard and reports always agree.
create or replace function report_engine.ctx_for(c report_engine.ctx, p_from date, p_to date)
returns report_engine.ctx language plpgsql stable as $$
begin
  c.d0 := p_from; c.d1 := p_to; c.t0 := p_from::timestamp at time zone c.tz; c.t1 := (p_to + 1)::timestamp at time zone c.tz;
  return c;
end $$;

create or replace function public.dashboard_finance(p_from date, p_to date, p_branches uuid[] default null,
                                                    p_prev_from date default null, p_prev_to date default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); c report_engine.ctx; p report_engine.ctx; l report_engine.ctx;
  v_today date; v_days int; v_m30 jsonb; v_cash jsonb := null; v_open int := 0; v_exp numeric := 0;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if not (auth.uid() = v_owner
          or (public.member_is_manager(v_owner) and (public.member_can(v_owner, 'dashboard') or public.member_can(v_owner, 'reports_pnl')))) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 731 then raise exception 'BAD_RANGE'; end if;
  c.owner := v_owner; c.opts := '{}'::jsonb; c.grp := 'day';
  select coalesce(salon_timezone, 'UTC'), coalesce(salon_currency, 'USD') into c.tz, c.currency from profiles where id = v_owner;
  c.br := report_engine.resolve_branches(v_owner, p_branches);
  c := report_engine.ctx_for(c, p_from, p_to);
  v_days := p_to - p_from + 1;
  p := report_engine.ctx_for(c, coalesce(p_prev_from, p_from - v_days), coalesce(p_prev_to, p_from - 1));
  v_today := (now() at time zone c.tz)::date;
  l := report_engine.ctx_for(c, v_today - 29, v_today);
  v_m30 := report_engine.money_full(l);

  -- Expected cash: open tills in the selected branches (supervisors only; tills are counted blind by staff)
  if public.shift_supervisor(v_owner) then
    select count(*), coalesce(sum((public.shift_summary(s.id) ->> 'expected_cash')::numeric), 0) into v_open, v_exp
      from shifts s where s.owner_id = v_owner and s.status = 'open' and (c.br is null or s.branch_id = any (c.br));
    v_cash := jsonb_build_object('open_tills', v_open, 'expected', case when v_open > 0 then round(v_exp, 2) end);
  end if;

  return jsonb_build_object(
    'current',  report_engine.money_full(c) || report_engine.dash_extra(c),
    'previous', report_engine.money_full(p) || report_engine.dash_extra(p),
    'previous_range', jsonb_build_object('from', p.d0, 'to', p.d1),
    'last30', jsonb_build_object(
        'from', l.d0, 'to', l.d1,
        'avg_daily_net', round((v_m30->>'net')::numeric / 30, 2),
        'avg_daily_transactions', round((v_m30->>'transactions')::numeric / 30, 2),
        'avg_ticket', (v_m30->>'avg_ticket')::numeric,
        'avg_daily_tax', round((v_m30->>'tax')::numeric / 30, 2)),
    'cash_drawer', v_cash,
    'all_branches', c.br is null,
    'currency', c.currency);
end $$;

-- counts the dashboard shows beside the money: refunds processed, appointment outcomes, money collected
create or replace function report_engine.dash_extra(c report_engine.ctx)
returns jsonb language sql stable set search_path = public as $$
  with r as (select count(*) n, coalesce(sum(coalesce(w.total, 0) + coalesce(w.tip_amount, 0)), 0) amt from walk_ins w
              where w.user_id = c.owner and w.payment_status = 'refunded' and w.refunded_at >= c.t0 and w.refunded_at < c.t1
                and (c.br is null or w.branch_id = any (c.br))),
       a as (select count(*) n, count(*) filter (where status = 'completed') done, count(*) filter (where status = 'cancelled') cancelled,
                    count(*) filter (where status = 'no_show') no_show
               from appointments where user_id = c.owner and appointment_date between c.d0 and c.d1
                and (c.br is null or branch_id = any (c.br))),
       pl as (select * from report_engine.payment_lines(c))
  select jsonb_build_object(
    'refunds_processed', (select n from r), 'refunds_processed_amount', round((select amt from r), 2),
    'appointments', (select n from a), 'appointments_completed', (select done from a),
    'appointments_cancelled', (select cancelled from a), 'appointments_no_show', (select no_show from a),
    'cash_collected', round((select coalesce(sum(amount), 0) from pl where method_type = 'cash'), 2),
    'card_collected', round((select coalesce(sum(amount), 0) from pl where method_type = 'card'), 2),
    'money_collected', round((select coalesce(sum(amount), 0) from pl where coalesce(method_type, '') not in ('gift_card', 'wallet')), 2))
$$;
revoke all on function public.dashboard_finance(date, date, uuid[], date, date) from public;
grant execute on function public.dashboard_finance(date, date, uuid[], date, date) to authenticated;
