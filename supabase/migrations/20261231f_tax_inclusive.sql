-- ─────────────────────────────────────────────────────────────────────────────
-- 31 Dec 2026 (f): prices that already include tax (VAT / GST countries)
--
-- profiles.tax_inclusive = true  → the prices on the menu are what the client pays; tax is worked out of them.
-- profiles.tax_inclusive = false → tax is added on top at checkout, exactly as before (default).
--
-- How a tax-inclusive sale is stored: subtotal, service_total, product_total, discount and line prices are saved
-- BEFORE tax, so every report, profit and commission calculation keeps working unchanged (net = total − tax).
-- The listed amounts the client saw are kept next to them (walk_ins.listed, listed_price…) and used on receipts.
-- Each sale remembers how it was made, so changing the setting never alters a past sale.
--
-- Run after 20261231e_phone_identity.sql. Safe to run more than once.
-- ─────────────────────────────────────────────────────────────────────────────

do $$
begin
  -- the switch existed before but did nothing; make sure nobody's bills change by running this file
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'profiles' and column_name = 'tax_number') then
    update public.profiles set tax_inclusive = false where tax_inclusive is distinct from false;
  end if;
end $$;

alter table public.profiles add column if not exists tax_number text;
alter table public.walk_ins add column if not exists tax_inclusive boolean not null default false;
alter table public.walk_ins add column if not exists listed jsonb;                                  -- amounts as shown to the client
alter table public.walk_ins add column if not exists tax_prepaid numeric(12,2) not null default 0;  -- part of the tax already charged when a gift card was sold
alter table public.walk_in_services add column if not exists listed_price numeric(12,2);
alter table public.walk_in_services add column if not exists tax_divisor numeric;
alter table public.walk_in_products add column if not exists listed_unit_price numeric;
alter table public.gift_cards add column if not exists tax_included boolean not null default false;             -- sale_tax is inside initial_amount
alter table public.membership_transactions add column if not exists tax_inclusive boolean not null default false; -- the client paid amount + sale_tax

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_tax_text_len') then
    alter table public.profiles add constraint profiles_tax_text_len check (length(coalesce(tax_number, '')) <= 40 and length(coalesce(tax_label, '')) <= 20) not valid;
  end if;
end $$;

-- Checkout sells "2 × Cut" as two lines, but a rule from the first walk-in screen allowed each service once per sale,
-- so such a bill was refused with a database error. Lines have their own id; the rule isn't needed.
alter table public.walk_in_services drop constraint if exists walk_in_services_walk_in_id_service_id_key;

-- ── Helpers ─────────────────────────────────────────────────────────────────
-- the tax inside a price that includes it
create or replace function public.tax_inside(p_price numeric, p_rate numeric)
returns numeric language sql immutable as $$
  select case when coalesce(p_rate, 0) > 0 then round(coalesce(p_price, 0), 2) - round(coalesce(p_price, 0) / (1 + p_rate / 100), 2) else 0 end
$$;

create or replace function public.tax_rates(p_owner uuid)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object(
    'service', case when coalesce(service_tax_enabled, false) then coalesce(service_tax_rate, 0) else 0 end,
    'product', case when coalesce(product_tax_enabled, false) then coalesce(product_tax_rate, 0) else 0 end,
    'inclusive', coalesce(tax_inclusive, false))
  from profiles where id = p_owner
$$;

-- membership renewals: when prices include tax, the renewal price does too (otherwise renewals carry no tax, as before)
create or replace function public.renewal_tax(p_owner uuid, p_amount numeric)
returns numeric language sql stable security definer set search_path to 'public' as $$
  select case when (r ->> 'inclusive')::boolean then public.tax_inside(p_amount, (r ->> 'service')::numeric) else 0 end
    from public.tax_rates(p_owner) r
   where p_owner = public.get_effective_owner_id()
$$;
revoke all on function public.renewal_tax(uuid, numeric) from public, anon;
grant execute on function public.renewal_tax(uuid, numeric) to authenticated, service_role;

-- public booking page: "Prices include VAT"
create or replace function public.booking_tax_note(p_slug text)
returns jsonb language sql stable security definer set search_path to 'public' as $$
  select jsonb_build_object('label', coalesce(nullif(btrim(p.tax_label), ''), 'Tax'))
    from profiles p
   where p.id = public.booking_owner(p_slug) and p.tax_inclusive and p.service_tax_enabled and coalesce(p.service_tax_rate, 0) > 0
$$;
revoke all on function public.booking_tax_note(text) from public;
grant execute on function public.booking_tax_note(text) to anon, authenticated, service_role;

-- ── A sale: check the tax, then store before-tax figures ────────────────────
create or replace function public.walk_in_tax_apply()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare
  v_rates jsonb := public.tax_rates(new.user_id);
  v_s numeric := coalesce((v_rates ->> 'service')::numeric, 0);
  v_p numeric := coalesce((v_rates ->> 'product')::numeric, 0);
  v_incl boolean := coalesce((v_rates ->> 'inclusive')::boolean, false);
  v_split jsonb;
  v_st numeric; v_pt numeric;
  v_svc numeric; v_prod numeric; v_off numeric; v_off_net numeric; v_k numeric;
begin
  begin v_split := nullif(current_setting('snipforce.sale_tax', true), '')::jsonb; exception when others then v_split := null; end;
  if new.service_tax_rate is null and new.product_tax_rate is null then
    new.service_tax_rate := v_s; new.product_tax_rate := v_p;
  end if;
  if v_split is null or jsonb_typeof(v_split) <> 'object' then
    perform set_config('snipforce.sale_tax', '', true);
    return new;
  end if;
  if coalesce((v_split ->> 'inclusive')::boolean, false) <> v_incl then raise exception 'TAX_SETTINGS_CHANGED'; end if;
  if not v_incl and coalesce(new.tax_amount, 0) = 0 and coalesce((v_split ->> 'service_tax')::numeric, 0) = 0 and coalesce((v_split ->> 'product_tax')::numeric, 0) = 0 then
    new.service_tax := 0; new.product_tax := 0;
    perform set_config('snipforce.sale_tax', '', true);
    return new;
  end if;
  perform set_config('snipforce.sale_tax', '', true);   -- one sale per split
  if round(coalesce((v_split ->> 'service_rate')::numeric, -1), 3) <> round(v_s, 3) or round(coalesce((v_split ->> 'product_rate')::numeric, -1), 3) <> round(v_p, 3) then
    raise exception 'TAX_SETTINGS_CHANGED';
  end if;
  v_st := round(coalesce((v_split ->> 'service_tax')::numeric, 0), 2);
  v_pt := round(coalesce((v_split ->> 'product_tax')::numeric, 0), 2);
  -- the most tax this sale can carry: on the full price, or inside it
  v_svc := round(coalesce(new.service_total, 0), 2);
  v_prod := round(coalesce(new.product_total, 0), 2);
  if v_st < 0 or v_pt < 0
     or v_st > (case when v_incl then public.tax_inside(v_svc, v_s) else round(v_svc * v_s / 100, 2) end) + 0.01
     or v_pt > (case when v_incl then public.tax_inside(v_prod, v_p) else round(v_prod * v_p / 100, 2) end) + 0.01
     or abs(v_st + v_pt - coalesce(new.tax_amount, 0)) > 0.011 then
    raise exception 'INVALID_TAX';
  end if;
  new.service_tax := v_st; new.product_tax := v_pt;
  new.service_tax_rate := v_s; new.product_tax_rate := v_p;
  if not v_incl then return new; end if;

  -- prices include tax: nothing may be added on top
  if abs(coalesce(new.subtotal, 0) - v_svc - v_prod) > 0.011
     or coalesce(new.total, 0) > new.subtotal - coalesce(new.discount_amount, 0) - coalesce(new.loyalty_redeemed, 0) + 0.011 then
    raise exception 'INVALID_TAX';
  end if;
  new.tax_inclusive := true;
  new.listed := jsonb_build_object('subtotal', new.subtotal, 'service_total', v_svc, 'product_total', v_prod,
                                   'discount', coalesce(new.discount_amount, 0), 'loyalty', coalesce(new.loyalty_redeemed, 0));
  v_off := round(new.subtotal - new.total, 2);                             -- everything taken off the listed prices
  new.service_total := v_svc - public.tax_inside(v_svc, v_s);
  new.product_total := v_prod - public.tax_inside(v_prod, v_p);
  new.subtotal := new.service_total + new.product_total;
  v_off_net := greatest(new.subtotal - (new.total - coalesce(new.tax_amount, 0)), 0);  -- the same, before tax
  if v_off > 0 then
    v_k := v_off_net / v_off;
    new.loyalty_redeemed := round(coalesce(new.loyalty_redeemed, 0) * v_k, 2);
    new.discount_amount := case when abs(v_off - (new.listed ->> 'discount')::numeric - (new.listed ->> 'loyalty')::numeric) < 0.011
                                then greatest(v_off_net - new.loyalty_redeemed, 0)  -- the remainder, so the parts add up to the cent
                                else round(coalesce(new.discount_amount, 0) * v_k, 2) end;
  end if;
  return new;
end $$;

-- the lines of that sale, before tax, with the listed price kept
create or replace function public.sale_line_before_tax()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare w record; v_div numeric;
begin
  select tax_inclusive, service_tax_rate, product_tax_rate into w from walk_ins where id = new.walk_in_id;
  if not coalesce(w.tax_inclusive, false) then return new; end if;
  if tg_table_name = 'walk_in_services' then
    v_div := 1 + coalesce(w.service_tax_rate, 0) / 100;
    new.listed_price := new.price;
    new.price := round(new.price / v_div, 2);
    new.tax_divisor := v_div;
  else
    v_div := 1 + coalesce(w.product_tax_rate, 0) / 100;
    new.listed_unit_price := new.unit_price;
    new.unit_price := round(new.unit_price / v_div, 4);
    new.total := round(new.quantity * new.unit_price, 2);
  end if;
  return new;
end $$;
-- runs before trg_sell_product_line (triggers fire in name order)
drop trigger if exists trg_a_line_before_tax on public.walk_in_services;
create trigger trg_a_line_before_tax before insert on public.walk_in_services for each row execute function public.sale_line_before_tax();
drop trigger if exists trg_a_line_before_tax on public.walk_in_products;
create trigger trg_a_line_before_tax before insert on public.walk_in_products for each row execute function public.sale_line_before_tax();

-- a gift card taxed when sold, at a salon whose prices include tax: the tax is inside the card's value
create or replace function public.gift_card_tax_mode()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  new.tax_included := coalesce(new.sale_tax, 0) > 0 and coalesce((select tax_inclusive from profiles where id = new.owner_id), false);
  return new;
end $$;
drop trigger if exists trg_a_gift_card_tax_mode on public.gift_cards;
create trigger trg_a_gift_card_tax_mode before insert on public.gift_cards for each row execute function public.gift_card_tax_mode();

revoke all on function public.sale_line_before_tax() from public, anon, authenticated;
revoke all on function public.gift_card_tax_mode() from public, anon, authenticated;
revoke all on function public.walk_in_tax_apply() from public, anon, authenticated;

-- ── Small, checked edits to existing functions ──────────────────────────────
-- Each edit must find the exact text it replaces; if one doesn't, the whole file stops and nothing changes.
create or replace function pg_temp.sf_patch(p_fn text, p_from text, p_to text, p_times int default 1)
returns void language plpgsql as $$
declare v_oid oid; v_def text; v_n int;
begin
  select p.oid into strict v_oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = p_fn;
  v_def := pg_get_functiondef(v_oid);
  if position(p_to in v_def) > 0 then return; end if;               -- already applied
  v_n := (length(v_def) - length(replace(v_def, p_from, ''))) / length(p_from);
  if v_n <> p_times then raise exception 'TAX_UPDATE_NOT_APPLIED: % has % of "%"', p_fn, v_n, left(p_from, 80); end if;
  execute replace(v_def, p_from, p_to);
end $$;

-- checkout: an old open till can't add tax on top of prices that already include it (and the other way round)
select pg_temp.sf_patch('public.complete_sale', 'v_new_id uuid;', 'v_new_id uuid; v_incl boolean := false;');
select pg_temp.sf_patch('public.complete_sale', 'if v_owner is null then raise exception ''NOT_ALLOWED''; end if;',
  'if v_owner is null then raise exception ''NOT_ALLOWED''; end if; v_incl := coalesce((public.tax_rates(v_owner) ->> ''inclusive'')::boolean, false); if coalesce((p ->> ''tax_inclusive'')::boolean, false) <> v_incl then raise exception ''TAX_SETTINGS_CHANGED''; end if;');
select pg_temp.sf_patch('public.complete_sale', 'round(coalesce((x ->> ''amount'')::numeric, 0) + coalesce((x ->> ''tax'')::numeric, 0), 2)',
  'round(coalesce((x ->> ''amount'')::numeric, 0) + case when v_incl then 0 else coalesce((x ->> ''tax'')::numeric, 0) end, 2)');
select pg_temp.sf_patch('public.complete_sale', 'v_ptax := round(coalesce(v_price, 0) * v_svc_rate / 100, 2);',
  'v_ptax := case when v_incl then public.tax_inside(v_price, v_svc_rate) else round(coalesce(v_price, 0) * v_svc_rate / 100, 2) end;');
select pg_temp.sf_patch('public.complete_sale', 'v_pkgs_total := v_pkgs_total + v_price + v_ptax;',
  'v_pkgs_total := v_pkgs_total + v_price + case when v_incl then 0 else v_ptax end;');
-- a card taxed when it was sold: that share of the tax was already charged and reported
select pg_temp.sf_patch('public.complete_sale', 'update gift_card_transactions set walk_in_id = v_walk where id = v_gtx;',
  'update gift_card_transactions set walk_in_id = v_walk where id = v_gtx; update walk_ins w set tax_prepaid = least(coalesce(w.tax_amount, 0), round(v_gift * g.sale_tax / nullif(g.initial_amount, 0), 2)) from gift_card_transactions gt join gift_cards g on g.id = gt.card_id where w.id = v_walk and gt.id = v_gtx and g.sale_tax > 0 and (v_incl or g.tax_included);');
-- packages: revenue is the price without tax
select pg_temp.sf_patch('public.complete_sale', '-- pay from the client''s wallet (locked; can''t go below zero)',
  'if v_incl and jsonb_array_length(v_pkgs) > 0 then update membership_transactions set amount = amount - sale_tax, tax_inclusive = true where transaction_id = v_tx and type = ''payment''; end if; -- pay from the client''s wallet (locked, never below zero)');

select pg_temp.sf_patch('public.renew_membership', 'insert into membership_transactions(owner_id, membership_id, type, amount, description)',
  'insert into membership_transactions(owner_id, membership_id, type, amount, description, sale_tax, tax_rate, tax_inclusive)');
select pg_temp.sf_patch('public.renew_membership', 'values (v_owner, m.id, ''payment'', p_amount, ''Renewal: '' || p.name);',
  'values (v_owner, m.id, ''payment'', p_amount - public.renewal_tax(v_owner, p_amount), ''Renewal: '' || p.name, public.renewal_tax(v_owner, p_amount), case when public.renewal_tax(v_owner, p_amount) > 0 then (public.tax_rates(v_owner) ->> ''service'')::numeric end, public.renewal_tax(v_owner, p_amount) > 0);');

select pg_temp.sf_patch('public.gift_card_lookup', '''taxed_at_sale'', c.sale_tax > 0', '''taxed_at_sale'', c.sale_tax > 0, ''tax_included'', c.tax_included');
select pg_temp.sf_patch('public.gift_card_refund_sale', 'v_amount + c.initial_amount + c.sale_tax', 'v_amount + c.initial_amount + case when c.tax_included then 0 else c.sale_tax end');
select pg_temp.sf_patch('public.pos_legacy_gift_card', 'round(new.initial_amount + coalesce(new.sale_tax, 0), 2)', 'round(new.initial_amount + case when new.tax_included then 0 else coalesce(new.sale_tax, 0) end, 2)');
select pg_temp.sf_patch('public.refund_sale', 'sum(g.initial_amount + g.sale_tax)', 'sum(g.initial_amount + case when g.tax_included then 0 else g.sale_tax end)');

-- audit log and alerts show the discount the client saw
select pg_temp.sf_patch('public.walk_in_discount_audit', '''amount'', new.discount_amount,', '''amount'', coalesce((new.listed ->> ''discount'')::numeric, new.discount_amount),');
select pg_temp.sf_patch('public.walk_in_discount_audit', '''subtotal'', new.subtotal,', '''subtotal'', coalesce((new.listed ->> ''subtotal'')::numeric, new.subtotal),');
select pg_temp.sf_patch('public.big_discount_notify', 'round(new.discount_value * 100 / nullif(new.subtotal, 0), 1)', 'round(new.discount_value * 100 / nullif(coalesce((new.listed ->> ''subtotal'')::numeric, new.subtotal), 0), 1)');
select pg_temp.sf_patch('public.big_discount_notify', '''amount'', new.discount_amount, ''subtotal'', new.subtotal,',
  '''amount'', coalesce((new.listed ->> ''discount'')::numeric, new.discount_amount), ''subtotal'', coalesce((new.listed ->> ''subtotal'')::numeric, new.subtotal),');

-- receipts: listed prices, and how the tax was charged
select pg_temp.sf_patch('public.receipt_json', 'count(*) as qty, ws.price as unit,', 'count(*) as qty, coalesce(ws.listed_price, ws.price) as unit,');
select pg_temp.sf_patch('public.receipt_json', 'case when ws.price is null then null else round(sum(ws.price), 2) end as amount,', 'case when ws.price is null then null else round(sum(coalesce(ws.listed_price, ws.price)), 2) end as amount,');
select pg_temp.sf_patch('public.receipt_json', 'group by sv.name, ws.price, ws.options) g', 'group by sv.name, ws.price, ws.listed_price, ws.options) g');
select pg_temp.sf_patch('public.receipt_json', '''unit'', p.unit_price, ''amount'', p.total)', '''unit'', coalesce(p.listed_unit_price, p.unit_price), ''amount'', coalesce(round(p.quantity * p.listed_unit_price, 2), p.total))');
select pg_temp.sf_patch('public.receipt_json', '''tax'', g.sale_tax, ''status'', g.status)', '''tax'', g.sale_tax, ''tax_included'', g.tax_included, ''status'', g.status)');
select pg_temp.sf_patch('public.receipt_json', '''subtotal'', coalesce(w.subtotal, 0), ''discount'', coalesce(w.discount_amount, 0), ''loyalty'', coalesce(w.loyalty_redeemed, 0),',
  '''subtotal'', coalesce((w.listed ->> ''subtotal'')::numeric, w.subtotal, 0), ''discount'', coalesce((w.listed ->> ''discount'')::numeric, w.discount_amount, 0), ''loyalty'', coalesce((w.listed ->> ''loyalty'')::numeric, w.loyalty_redeemed, 0), ''tax_inclusive'', coalesce(w.tax_inclusive, false), ''tax_label'', nullif(btrim(coalesce(pr.tax_label, '''')), ''''), ''tax_number'', nullif(btrim(coalesce(pr.tax_number, '''')), ''''),');
select pg_temp.sf_patch('public.receipt_json', '''amount'', mt.amount, ''tax'', coalesce(mt.sale_tax, 0),', '''amount'', mt.amount + case when mt.tax_inclusive then mt.sale_tax else 0 end, ''tax_included'', mt.tax_inclusive, ''tax'', coalesce(mt.sale_tax, 0),');
select pg_temp.sf_patch('public.orders_list', 'w.tax_amount, w.discount_amount, w.loyalty_redeemed,', 'w.tax_amount, w.listed, w.discount_amount, w.loyalty_redeemed,');
select pg_temp.sf_patch('public.orders_list', '''discount'', coalesce(p.discount_amount, 0) + coalesce(p.loyalty_redeemed, 0),',
  '''discount'', coalesce((p.listed ->> ''discount'')::numeric, p.discount_amount, 0) + coalesce((p.listed ->> ''loyalty'')::numeric, p.loyalty_redeemed, 0),');

-- reports: tax already charged on a gift card isn't counted twice; tax inside membership renewals is counted
select pg_temp.sf_patch('public.sales_report', '+ (select coalesce(sum(sale_tax), 0) from sold)', '+ (select coalesce(sum(sale_tax), 0) from sold) - (select coalesce(sum(tax_prepaid), 0) from paid)');
select pg_temp.sf_patch('public.sales_report', 'mt.transaction_id is not null and', '(mt.transaction_id is not null or mt.sale_tax > 0) and', 2);
select pg_temp.sf_patch('public.sales_report', 'coalesce(ws.price, sv.price)', 'coalesce(ws.price, sv.price / coalesce(ws.tax_divisor, 1))', 2);
select pg_temp.sf_patch('public.tax_report', '''total'',    coalesce(round(sum(w.tax_amount), 2), 0))', '''prepaid'', coalesce(round(sum(w.tax_prepaid), 2), 0), ''total'',    coalesce(round(sum(w.tax_amount - w.tax_prepaid), 2), 0))');
select pg_temp.sf_patch('public.tax_report', 'mt.transaction_id is not null and', '(mt.transaction_id is not null or mt.sale_tax > 0) and');
select pg_temp.sf_patch('report_engine.money', '''tax_sales'',   round((select coalesce(sum(tax), 0) from p), 2),',
  '''tax_sales'',   round((select coalesce(sum(tax), 0) from p) - (select coalesce(sum(w.tax_prepaid), 0) from walk_ins w where w.id in (select id from p) and w.tax_prepaid > 0), 2),');
select pg_temp.sf_patch('report_engine.money', 't.transaction_id is not null and', '(t.transaction_id is not null or t.sale_tax > 0) and');
select pg_temp.sf_patch('report_engine.r_sales_summary', 't.transaction_id is not null and', '(t.transaction_id is not null or t.sale_tax > 0) and');
select pg_temp.sf_patch('report_engine.r_sales_summary', 'union all select report_engine.bucket(t.business_date, c.grp), 0, 0, 0, sum(coalesce(t.sale_tax, 0)), 0, 0',
  'union all select report_engine.bucket(w.business_date, c.grp), 0, 0, 0, -sum(w.tax_prepaid), 0, 0 from walk_ins w where w.user_id = c.owner and w.payment_status = ''paid'' and w.tax_prepaid > 0 and w.business_date between c.d0 and c.d1 and (c.br is null or w.branch_id = any (c.br)) group by 1 union all select report_engine.bucket(t.business_date, c.grp), 0, 0, 0, sum(coalesce(t.sale_tax, 0)), 0, 0');
select pg_temp.sf_patch('report_engine.r_tax_summary', 't.transaction_id is not null and', '(t.transaction_id is not null or t.sale_tax > 0) and');
select pg_temp.sf_patch('report_engine.r_tax_summary', 'union all select report_engine.bucket(t.business_date, c.grp), 0, 0, 0, 0, 0, 0, sum(coalesce(t.sale_tax, 0))',
  'union all select report_engine.bucket(w.business_date, c.grp), 0, 0, 0, 0, 0, -sum(w.tax_prepaid), 0 from walk_ins w where w.user_id = c.owner and w.payment_status = ''paid'' and w.tax_prepaid > 0 and w.business_date between c.d0 and c.d1 and (c.br is null or w.branch_id = any (c.br)) group by 1 union all select report_engine.bucket(t.business_date, c.grp), 0, 0, 0, 0, 0, 0, sum(coalesce(t.sale_tax, 0))');
select pg_temp.sf_patch('report_engine.r_sales_by_service', 'coalesce(ws.price, sv.price, 0)', 'coalesce(ws.price, sv.price / coalesce(ws.tax_divisor, 1), 0)', 3);
select pg_temp.sf_patch('report_engine.r_walkin_services', 'coalesce(ws.price, sv.price, 0)', 'coalesce(ws.price, sv.price / coalesce(ws.tax_divisor, 1), 0)', 2);

notify pgrst, 'reload schema';
