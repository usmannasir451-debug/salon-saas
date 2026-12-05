-- 6 Dec 2026: gift cards in the checkout cart, optional tax on gift card sales, refund of a sale voids its unused cards.
-- Safe to run more than once. Nothing changes for existing data: new columns default to "no tax at sale", no linked sale.
-- Run after 20261204_quick_wins.sql.

-- Where tax on a gift card is charged. false (default) = when the card is spent (the service is taxed as usual).
-- true = when the card is sold (tax added on top of the card value); the part of a bill later paid with a card is then not taxed again.
alter table public.profiles add column if not exists gift_card_tax_at_sale boolean not null default false;

alter table public.gift_cards add column if not exists walk_in_id uuid references public.walk_ins(id) on delete set null;
alter table public.gift_cards add column if not exists sale_tax numeric(12,2) not null default 0;
alter table public.gift_cards add column if not exists refunded_at timestamptz;
do $$ begin
  alter table public.gift_cards add constraint gift_cards_sale_tax_check check (sale_tax >= 0);
exception when duplicate_object then null; end $$;
create index if not exists gift_cards_walk_in on public.gift_cards (walk_in_id) where walk_in_id is not null;

-- Issue: same as before, plus the sale it was paid with (same checkout) and the tax charged on it
drop function if exists public.gift_card_issue(numeric, text, text, text, text, text, text, text, date, uuid);
create or replace function public.gift_card_issue(
  p_amount numeric, p_code text, p_payment_method text,
  p_purchaser_name text, p_purchaser_phone text, p_recipient_name text, p_recipient_phone text,
  p_note text, p_expires_on date, p_branch_id uuid,
  p_walk_in_id uuid default null, p_sale_tax numeric default 0)
returns public.gift_cards
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_code text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  v_card public.gift_cards;
  v_alpha text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  i int;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000 then raise exception 'INVALID_AMOUNT'; end if;
  if coalesce(p_sale_tax, 0) < 0 or coalesce(p_sale_tax, 0) > p_amount then raise exception 'INVALID_AMOUNT'; end if;
  if p_payment_method = 'gift_card' then raise exception 'INVALID_PAYMENT'; end if;
  if p_branch_id is not null and not exists (select 1 from public.branches b where b.id = p_branch_id and b.user_id = v_owner) then
    raise exception 'INVALID_REFERENCE';
  end if;
  if p_walk_in_id is not null and not exists (select 1 from public.walk_ins w where w.id = p_walk_in_id and w.user_id = v_owner) then
    raise exception 'INVALID_REFERENCE';
  end if;
  if v_code = '' then
    loop
      v_code := 'GC-';
      for i in 1..8 loop v_code := v_code || substr(v_alpha, 1 + floor(random() * length(v_alpha))::int, 1); end loop;
      exit when not exists (select 1 from public.gift_cards where owner_id = v_owner and code = v_code);
    end loop;
  elsif v_code !~ '^[A-Z0-9-]{4,24}$' then
    raise exception 'INVALID_CODE';
  elsif exists (select 1 from public.gift_cards where owner_id = v_owner and code = v_code) then
    raise exception 'CODE_TAKEN';
  end if;
  insert into public.gift_cards (owner_id, branch_id, code, initial_amount, balance, payment_method,
                                 purchaser_name, purchaser_phone, recipient_name, recipient_phone, note, expires_on, sold_by,
                                 walk_in_id, sale_tax)
  values (v_owner, p_branch_id, v_code, round(p_amount, 2), round(p_amount, 2), nullif(p_payment_method, ''),
          nullif(btrim(coalesce(p_purchaser_name, '')), ''), nullif(btrim(coalesce(p_purchaser_phone, '')), ''),
          nullif(btrim(coalesce(p_recipient_name, '')), ''), nullif(btrim(coalesce(p_recipient_phone, '')), ''),
          nullif(left(btrim(coalesce(p_note, '')), 300), ''), p_expires_on, auth.uid(),
          p_walk_in_id, round(coalesce(p_sale_tax, 0), 2))
  returning * into v_card;
  insert into public.gift_card_transactions (card_id, owner_id, kind, amount, created_by)
  values (v_card.id, v_owner, 'issue', v_card.initial_amount, auth.uid());
  return v_card;
end;
$$;
revoke all on function public.gift_card_issue(numeric, text, text, text, text, text, text, text, date, uuid, uuid, numeric) from public, anon;
grant execute on function public.gift_card_issue(numeric, text, text, text, text, text, text, text, date, uuid, uuid, numeric) to authenticated;

-- Lookup: also says whether the card was taxed when sold
create or replace function public.gift_card_lookup(p_code text)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  c public.gift_cards;
  v_today date;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into c from public.gift_cards where owner_id = v_owner and code = upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  if not found then return null; end if;
  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from public.profiles where id = v_owner;
  return jsonb_build_object('id', c.id, 'code', c.code, 'balance', c.balance, 'initial', c.initial_amount, 'status', c.status,
                            'expires_on', c.expires_on, 'expired', c.expires_on is not null and c.expires_on < v_today,
                            'recipient_name', c.recipient_name,
                            -- tax was charged when this card was sold, so what it pays for isn't taxed again
                            'taxed_at_sale', c.sale_tax > 0);
end;
$$;

-- Refunding a sale: cards bought in it that were never used are cancelled (money goes back with the refund).
-- Cards already partly or fully spent are kept and listed so the front desk can decide.
create or replace function public.gift_card_refund_sale(p_walk_in uuid)
returns jsonb
language plpgsql volatile security definer
set search_path = public
as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  c public.gift_cards;
  v_voided text[] := '{}';
  v_kept text[] := '{}';
  v_amount numeric := 0;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  if not exists (select 1 from public.walk_ins w where w.id = p_walk_in and w.user_id = v_owner) then raise exception 'NOT_FOUND'; end if;
  for c in select * from public.gift_cards where walk_in_id = p_walk_in and owner_id = v_owner and status = 'active' for update loop
    if c.balance = c.initial_amount and not exists (select 1 from public.gift_card_transactions t where t.card_id = c.id and t.kind = 'redeem') then
      update public.gift_cards set status = 'void', balance = 0, refunded_at = now() where id = c.id;
      insert into public.gift_card_transactions (card_id, owner_id, kind, amount, created_by)
      values (c.id, v_owner, 'void', -c.balance, auth.uid());
      v_voided := v_voided || c.code;
      v_amount := v_amount + c.initial_amount + c.sale_tax;
    else
      v_kept := v_kept || c.code;
    end if;
  end loop;
  return jsonb_build_object('voided', to_jsonb(v_voided), 'kept', to_jsonb(v_kept), 'amount', v_amount);
end;
$$;
revoke all on function public.gift_card_refund_sale(uuid) from public, anon;
grant execute on function public.gift_card_refund_sale(uuid) to authenticated;

-- Sales report: gift cards sold count as money taken (by payment method) but never as sales; refunded cards drop out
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
  svc_lines as (
    select ws.service_id, sv.name, p.id as sale_id,
           p.svc_net * coalesce(ws.price, sv.price) / nullif(sum(coalesce(ws.price, sv.price)) over (partition by p.id), 0) as amount
      from paid p join walk_in_services ws on ws.walk_in_id = p.id join services sv on sv.id = ws.service_id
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
    -- money taken per payment method: sale total less any gift card part, plus tips, plus gift cards sold; paid-with-gift-card as its own line
    'by_method', coalesce((select json_agg(x order by x.amount desc) from (
        select method, round(sum(amount), 2) as amount, count(*)::int as n from (
          select coalesce(payment_method, 'other') as method, coalesce(total, 0) - coalesce(gift_card_amount, 0) + coalesce(tip_amount, 0) as amount
            from paid where coalesce(total, 0) - coalesce(gift_card_amount, 0) + coalesce(tip_amount, 0) > 0
          union all
          select coalesce(g.payment_method, 'other'), g.initial_amount + g.sale_tax from sold g
          union all
          select 'gift_card', gift_card_amount from paid where coalesce(gift_card_amount, 0) > 0) m
        group by method) x), '[]'::json),
    'tips', (select coalesce(round(sum(tip_amount), 2), 0) from paid),
    'gift_card_redeemed', (select coalesce(round(sum(gift_card_amount), 2), 0) from paid),
    'gift_cards_sold', (select coalesce(round(sum(initial_amount), 2), 0) from sold),
    'gift_card_sale_tax', (select coalesce(round(sum(sale_tax), 2), 0) from sold)
  ) into v_out;
  return v_out;
end;
$$;

