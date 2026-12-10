-- 11 Dec 2026 — Phase 2: orders history, receipts (print, reprint, WhatsApp link), tips report, client email setting
-- Safe to run more than once. Run after 20261210_pos_foundations.sql. Existing data is not changed.

-- ─── Settings ────────────────────────────────────────────────────────────────
-- receipt_settings: { paper: '58'|'80', auto_print: bool, copies: 1..3, footer: text, show_logo: bool }
alter table public.profiles add column if not exists receipt_settings jsonb not null default '{}'::jsonb;
-- client email at checkout / new client: optional (default), required, or not asked
alter table public.profiles add column if not exists client_email_mode text not null default 'optional';
do $$ begin
  alter table public.profiles add constraint profiles_client_email_mode_check check (client_email_mode in ('optional', 'required', 'off'));
exception when duplicate_object then null; end $$;

-- A private, unguessable link to a receipt (shared with the client on WhatsApp)
alter table public.pos_transactions add column if not exists receipt_token uuid not null default gen_random_uuid();
create unique index if not exists pos_transactions_receipt_token on public.pos_transactions (receipt_token);

create index if not exists clients_owner_email on public.clients (user_id, lower(email)) where email is not null;

-- ─── Receipt data ────────────────────────────────────────────────────────────
-- Everything a receipt shows, for one till transaction. Internal: callers check access first.
create or replace function public.receipt_json(p_tx uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  t pos_transactions;
  w walk_ins;
  pr profiles;
  v_branch branches;
  v_lines jsonb := '[]'::jsonb;
  v_payments jsonb;
  v_cards jsonb;
  v_refund jsonb;
  v_staff text;
  v_methods jsonb;
begin
  select * into t from pos_transactions where id = p_tx;
  if not found then return null; end if;
  select * into pr from profiles where id = t.owner_id;
  if t.branch_id is not null then select * into v_branch from branches where id = t.branch_id; end if;
  v_methods := case when jsonb_typeof(pr.payment_methods) = 'array' then pr.payment_methods else '[]'::jsonb end;
  if t.walk_in_id is not null then
    select * into w from walk_ins where id = t.walk_in_id;
    select s.name into v_staff from staff s where s.id = w.staff_id;
    -- deal, services (repeated services grouped with a quantity), products
    if w.deal_id is not null then
      v_lines := v_lines || coalesce((select jsonb_agg(jsonb_build_object('kind', 'deal', 'name', d.name || ' (deal)', 'qty', 1, 'unit', d.price, 'amount', d.price))
                                        from deals d where d.id = w.deal_id), '[]'::jsonb);
    end if;
    v_lines := v_lines || coalesce((
      select jsonb_agg(jsonb_build_object('kind', 'service', 'name', g.name, 'qty', g.qty, 'unit', g.unit, 'amount', g.amount, 'options', g.options) order by g.first)
        from (select coalesce(sv.name, 'Service') as name, count(*) as qty, ws.price as unit,
                     case when ws.price is null then null else round(sum(ws.price), 2) end as amount,
                     ws.options, min(ws.created_at) as first
                from walk_in_services ws left join services sv on sv.id = ws.service_id
               where ws.walk_in_id = w.id
               group by sv.name, ws.price, ws.options) g), '[]'::jsonb);
    v_lines := v_lines || coalesce((
      select jsonb_agg(jsonb_build_object('kind', 'product', 'name', p.name, 'qty', p.quantity, 'unit', p.unit_price, 'amount', p.total) order by p.created_at)
        from walk_in_products p where p.walk_in_id = w.id), '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'method', pp.method, 'type', pp.method_type, 'amount', pp.amount,
           'label', coalesce((select m ->> 'label' from jsonb_array_elements(v_methods) m where m ->> 'value' = pp.method limit 1),
                             case pp.method when 'gift_card' then 'Gift card' when 'wallet' then 'Wallet' else initcap(replace(pp.method, '_', ' ')) end))
           order by pp.created_at, pp.method), '[]'::jsonb)
    into v_payments from pos_payments pp where pp.transaction_id = t.id;
  select coalesce(jsonb_agg(jsonb_build_object('code', g.code, 'amount', g.initial_amount, 'tax', g.sale_tax, 'status', g.status) order by g.created_at), '[]'::jsonb)
    into v_cards from gift_cards g where g.transaction_id = t.id;
  if t.kind = 'sale' then
    select jsonb_build_object('invoice_no', r.invoice_no, 'amount', r.amount, 'at', r.created_at)
      into v_refund from pos_transactions r where r.refund_of = t.id and r.kind = 'refund' order by r.created_at limit 1;
  end if;
  return jsonb_build_object(
    'id', t.id, 'kind', t.kind, 'invoice_no', t.invoice_no, 'created_at', t.created_at, 'receipt_token', t.receipt_token,
    'timezone', coalesce(pr.salon_timezone, 'UTC'), 'currency', coalesce(pr.salon_currency, 'USD'),
    'salon', jsonb_build_object('name', coalesce(pr.salon_name, 'Salon'), 'logo_url', pr.salon_logo_url,
                                'address', coalesce(v_branch.address, pr.salon_address), 'phone', coalesce(v_branch.phone, pr.salon_phone),
                                'email', pr.salon_email, 'branch', v_branch.name),
    'client', jsonb_build_object('name', coalesce(w.client_name, t.client_name), 'phone', coalesce(w.client_phone, t.client_phone)),
    'staff', v_staff,
    'lines', v_lines,
    'subtotal', coalesce(w.subtotal, 0), 'discount', coalesce(w.discount_amount, 0), 'loyalty', coalesce(w.loyalty_redeemed, 0),
    'tax', coalesce(w.tax_amount, 0), 'tax_pct', coalesce(pr.tax_percentage, 0), 'total', coalesce(w.total, 0), 'tip', coalesce(w.tip_amount, 0),
    'gift_card_used', coalesce(w.gift_card_amount, 0),
    'gift_card_code', (select g.code from gift_card_transactions x join gift_cards g on g.id = x.card_id where x.walk_in_id = w.id and x.kind = 'redeem' order by x.created_at limit 1),
    'cards_sold', v_cards,
    'payments', v_payments,
    'amount', t.amount, 'tendered', t.tendered, 'change', t.change_given,
    'status', case when t.kind = 'refund' then 'refund' when w.payment_status = 'refunded' then 'refunded' else 'paid' end,
    'refund', v_refund, 'refund_reason', w.refund_reason,
    'notes', w.notes,
    'settings', coalesce(pr.receipt_settings, '{}'::jsonb)
  );
end;
$$;
revoke all on function public.receipt_json(uuid) from public, anon, authenticated;

-- Staff in the salon (with access to that branch) read a receipt
create or replace function public.receipt_data(p_tx uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); t pos_transactions;
begin
  select * into t from pos_transactions where id = p_tx;
  if not found or t.owner_id is distinct from v_owner or not public.can_access_branch(t.branch_id) then raise exception 'NOT_FOUND'; end if;
  return public.receipt_json(p_tx);
end;
$$;
revoke all on function public.receipt_data(uuid) from public, anon;
grant execute on function public.receipt_data(uuid) to authenticated;

-- Anyone holding the private link (the client) reads their receipt; nothing else is exposed
create or replace function public.public_receipt(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_tx uuid; r jsonb;
begin
  select id into v_tx from pos_transactions where receipt_token = p_token and kind in ('sale', 'gift_card_sale');
  if v_tx is null then return null; end if;
  r := public.receipt_json(v_tx);
  return r - 'id' - 'receipt_token' - 'notes' - 'refund_reason' - 'settings'
           || jsonb_build_object('settings', jsonb_build_object('footer', r -> 'settings' -> 'footer'));
end;
$$;
grant execute on function public.public_receipt(uuid) to anon, authenticated;

-- ─── Orders history ─────────────────────────────────────────────────────────
-- One row per till transaction (sales and gift-card-only sales; refunds show on their sale), newest first.
create or replace function public.orders_list(
  p_from date, p_to date, p_branch uuid default null, p_staff uuid default null, p_service uuid default null,
  p_method text default null, p_status text default null, p_q text default null, p_limit int default 50, p_offset int default 0)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_inv bigint;
  r jsonb;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'walkin') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'INVALID_DATES'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  -- "INV-000123", "000123" or "123" finds that invoice
  if v_q ~* '^(inv-?)?0*[0-9]{1,12}$' then v_inv := regexp_replace(v_q, '[^0-9]', '', 'g')::bigint; end if;

  with base as (
    select t.*, w.staff_id, w.total as sale_total, w.tax_amount, w.discount_amount, w.loyalty_redeemed, w.tip_amount, w.gift_card_amount,
           w.payment_status, w.payment_method as sale_method,
           coalesce(w.client_name, t.client_name) as cname, coalesce(w.client_phone, t.client_phone) as cphone
      from pos_transactions t left join walk_ins w on w.id = t.walk_in_id
     where t.owner_id = v_owner and t.kind in ('sale', 'gift_card_sale')
       and public.can_access_branch(t.branch_id)
       and (t.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or t.branch_id = p_branch)
       and (p_staff is null or w.staff_id = p_staff)
       and (p_service is null or exists (select 1 from walk_in_services s where s.walk_in_id = w.id and s.service_id = p_service))
       and (p_method is null or exists (select 1 from pos_payments pp where pp.transaction_id = t.id and pp.method = p_method))
       and (p_status is null
            or (p_status = 'refunded' and w.payment_status = 'refunded')
            or (p_status = 'paid' and coalesce(w.payment_status, 'paid') = 'paid')
            or (p_status = 'gift_card_sale' and t.kind = 'gift_card_sale'))
       and (v_q is null
            or (v_inv is not null and t.invoice_no = v_inv)
            or coalesce(w.client_name, t.client_name) ilike '%' || v_q || '%'
            or (length(regexp_replace(v_q, '\D', '', 'g')) >= 4 and regexp_replace(coalesce(w.client_phone, t.client_phone, ''), '\D', '', 'g') like '%' || regexp_replace(v_q, '\D', '', 'g') || '%'))
  ), page as (
    select * from base order by created_at desc, invoice_no desc limit least(greatest(p_limit, 1), 500) offset greatest(p_offset, 0)
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'sums', jsonb_build_object(
      'sales', (select coalesce(sum(sale_total), 0) from base where coalesce(payment_status, 'paid') = 'paid'),
      'money', (select coalesce(sum(amount), 0) from base),
      'tips', (select coalesce(sum(tip_amount), 0) from base where coalesce(payment_status, 'paid') = 'paid'),
      'refunded', (select count(*) from base where payment_status = 'refunded')),
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
        'id', p.id, 'invoice_no', p.invoice_no, 'kind', p.kind, 'created_at', p.created_at, 'walk_in_id', p.walk_in_id,
        'client_name', p.cname, 'client_phone', p.cphone,
        'staff', (select s.name from staff s where s.id = p.staff_id),
        'items', coalesce((select string_agg(x.n, ', ') from (
                    select coalesce(sv.name, 'Service') || case when count(*) > 1 then ' ×' || count(*) else '' end as n
                      from walk_in_services ws left join services sv on sv.id = ws.service_id where ws.walk_in_id = p.walk_in_id group by sv.name
                    union all
                    select pr.name || case when pr.quantity > 1 then ' ×' || trim(to_char(pr.quantity, 'FM9999990.##')) else '' end from walk_in_products pr where pr.walk_in_id = p.walk_in_id
                    union all
                    select 'Gift card ' || g.code from gift_cards g where g.transaction_id = p.id) x), ''),
        'total', coalesce(p.sale_total, 0), 'tax', coalesce(p.tax_amount, 0), 'discount', coalesce(p.discount_amount, 0) + coalesce(p.loyalty_redeemed, 0),
        'tip', coalesce(p.tip_amount, 0), 'gift_card', coalesce(p.gift_card_amount, 0), 'amount', p.amount,
        'methods', (select coalesce(jsonb_agg(jsonb_build_object('method', pp.method, 'amount', pp.amount) order by pp.method), '[]'::jsonb) from pos_payments pp where pp.transaction_id = p.id),
        'status', case when p.kind = 'gift_card_sale' then 'gift_card_sale' when p.payment_status = 'refunded' then 'refunded' else 'paid' end
      ) order by p.created_at desc, p.invoice_no desc) from page p), '[]'::jsonb)
  ) into r;
  return r;
end;
$$;
revoke all on function public.orders_list(date, date, uuid, uuid, uuid, text, text, text, int, int) from public, anon;
grant execute on function public.orders_list(date, date, uuid, uuid, uuid, text, text, text, int, int) to authenticated;

-- ─── Tips report ─────────────────────────────────────────────────────────────
-- Tips are never sales: they come from walk_in_tips (per stylist) on paid sales; how they were paid from the sale's payment.
create or replace function public.tips_report(p_from date, p_to date, p_branch uuid default null)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_tz text; r jsonb;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'reports_pnl') or public.member_can(v_owner, 'payroll') or public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'INVALID_DATES'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  with t as (
    select x.amount, x.staff_id, w.id as walk_in_id, w.payment_method, (w.created_at at time zone v_tz)::date as d
      from walk_in_tips x join walk_ins w on w.id = x.walk_in_id
     where x.owner_id = v_owner and w.payment_status = 'paid'
       and (w.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or w.branch_id = p_branch) and public.can_access_branch(w.branch_id)
  )
  select jsonb_build_object(
    'total', (select coalesce(sum(amount), 0) from t),
    'count', (select count(distinct walk_in_id) from t),
    'by_staff', coalesce((select jsonb_agg(jsonb_build_object('staff_id', s.staff_id, 'name', coalesce(st.name, 'Unassigned'), 'amount', s.amount, 'count', s.n) order by s.amount desc)
                           from (select staff_id, sum(amount) as amount, count(distinct walk_in_id) as n from t group by staff_id) s left join staff st on st.id = s.staff_id), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('date', d, 'amount', a) order by d) from (select d, sum(amount) as a from t group by d) x), '[]'::jsonb),
    'by_method', coalesce((select jsonb_agg(jsonb_build_object('method', m, 'type', public.payment_method_type(v_owner, m), 'amount', a) order by a desc)
                            from (select coalesce(payment_method, 'cash') as m, sum(amount) as a from t group by 1) x), '[]'::jsonb)
  ) into r;
  return r;
end;
$$;
revoke all on function public.tips_report(date, date, uuid) from public, anon;
grant execute on function public.tips_report(date, date, uuid) to authenticated;

-- ─── Client email: who else uses this address (a warning, not a block: families often share one) ──
create or replace function public.client_email_in_use(p_email text, p_phone text default null)
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(c.name order by c.name), '{}')
    from clients c
   where c.user_id = public.get_effective_owner_id()
     and lower(c.email) = lower(btrim(p_email))
     and (p_phone is null or public.phone_key(c.phone) is distinct from public.phone_key(p_phone))
$$;
revoke all on function public.client_email_in_use(text, text) from public, anon;
grant execute on function public.client_email_in_use(text, text) to authenticated;

-- ─── Checkout client lookup now also returns the client's email ──────────────
-- (same as 20261129d, plus 'email', so checkout only asks for an email it doesn't have)
create or replace function public.client_lookup(p_phone text)
returns json
language sql stable
set search_path = public
as $$
  with o as (select public.get_effective_owner_id() as id), k as (select public.phone_key(p_phone) as v)
  select case when (select v from k) is null or length((select v from k)) < 7 then null else json_build_object(
    'key', (select v from k),
    'client', (select json_build_object('name', c.name, 'phone', c.phone, 'email', c.email, 'loyalty_balance', coalesce(c.loyalty_balance, 0))
                 from clients c where c.user_id = (select id from o) and phone_key(c.phone) = (select v from k)
                 order by c.created_at desc limit 1),
    'history', (select json_build_object('name', h.nm, 'phone', h.ph) from (
                   select w.client_name as nm, w.client_phone as ph, w.created_at as ts from walk_ins w
                    where w.user_id = (select id from o) and phone_key(w.client_phone) = (select v from k) and coalesce(w.client_name, '') <> ''
                   union all
                   select a.client_name, a.client_phone, a.created_at from appointments a
                    where a.user_id = (select id from o) and phone_key(a.client_phone) = (select v from k) and coalesce(a.client_name, '') <> ''
                 ) h order by h.ts desc limit 1),
    'membership_ids', coalesce((select json_agg(m.id) from client_memberships m
                 where m.owner_id = (select id from o) and m.status = 'active' and phone_key(m.client_phone) = (select v from k)), '[]'::json),
    'package_ids', coalesce((select json_agg(cp.id) from client_packages cp
                 where cp.owner_id = (select id from o) and cp.status = 'active'
                   and (cp.expiry_date is null or cp.expiry_date >= current_date)
                   and phone_key(cp.client_phone) = (select v from k)), '[]'::json)
  ) end
$$;
grant execute on function public.client_lookup(text) to authenticated;
