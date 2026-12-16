-- ============================================================================
-- December 2026 round 4:
--   1. Dashboard notices you can close (per login, per salon)
--   2. Separate tax for services and products (rates stored on every sale)
--   3. Bulk import / update of services, staff and clients (preview + all-or-nothing)
-- Safe to run more than once.
-- ============================================================================

-- ─── 1. Dismissed dashboard notices ─────────────────────────────────────────
-- key names the notice and what it was about (e.g. birthdays:2026-12, low_stock:<hash>),
-- so it comes back when that changes. Nothing else is deleted or hidden.
create table if not exists public.dismissed_notices (
  user_id      uuid not null references auth.users(id) on delete cascade,
  owner_id     uuid not null references auth.users(id) on delete cascade,
  key          text not null check (length(key) between 1 and 200),
  dismissed_at timestamptz not null default now(),
  primary key (user_id, owner_id, key)
);
alter table public.dismissed_notices enable row level security;
drop policy if exists "Own dismissed notices" on public.dismissed_notices;
create policy "Own dismissed notices" on public.dismissed_notices for all
  using (user_id = auth.uid()) with check (user_id = auth.uid() and owner_id = public.get_effective_owner_id());
grant select, insert, delete on public.dismissed_notices to authenticated;
grant all on public.dismissed_notices to service_role;

-- ─── 2. Separate tax for services and products ──────────────────────────────
-- Salon settings: each tax can be switched on/off with its own rate. tax_percentage stays as
-- "the service tax in force" for older screens (appointment invoices, gift-card sale tax).
alter table public.profiles add column if not exists service_tax_enabled boolean;
alter table public.profiles add column if not exists service_tax_rate    numeric(6,3);
alter table public.profiles add column if not exists product_tax_enabled boolean;
alter table public.profiles add column if not exists product_tax_rate    numeric(6,3);
update public.profiles set
  service_tax_enabled = coalesce(service_tax_enabled, coalesce(tax_percentage, 0) > 0),
  service_tax_rate    = coalesce(service_tax_rate, coalesce(tax_percentage, 0)),
  product_tax_enabled = coalesce(product_tax_enabled, coalesce(tax_percentage, 0) > 0),
  product_tax_rate    = coalesce(product_tax_rate, coalesce(tax_percentage, 0))
 where service_tax_enabled is null or service_tax_rate is null or product_tax_enabled is null or product_tax_rate is null;
alter table public.profiles alter column service_tax_enabled set default false;
alter table public.profiles alter column service_tax_rate    set default 0;
alter table public.profiles alter column product_tax_enabled set default false;
alter table public.profiles alter column product_tax_rate    set default 0;
alter table public.profiles drop constraint if exists profiles_tax_rates_range;
alter table public.profiles add constraint profiles_tax_rates_range check (
  coalesce(service_tax_rate, 0) between 0 and 100 and coalesce(product_tax_rate, 0) between 0 and 100) not valid;

-- keep the old single rate and the new pair in step, whichever one a screen saves
create or replace function public.profiles_tax_sync()
returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.service_tax_rate is null or (coalesce(new.service_tax_rate, 0) = 0 and coalesce(new.tax_percentage, 0) > 0 and not coalesce(new.service_tax_enabled, false)) then
      new.service_tax_rate := coalesce(new.tax_percentage, 0); new.service_tax_enabled := coalesce(new.tax_percentage, 0) > 0;
      new.product_tax_rate := coalesce(new.tax_percentage, 0); new.product_tax_enabled := coalesce(new.tax_percentage, 0) > 0;
    end if;
  elsif new.tax_percentage is distinct from old.tax_percentage
        and new.service_tax_rate is not distinct from old.service_tax_rate and new.service_tax_enabled is not distinct from old.service_tax_enabled
        and new.product_tax_rate is not distinct from old.product_tax_rate and new.product_tax_enabled is not distinct from old.product_tax_enabled then
    -- an older screen changed the single rate: it applies to both, as it always did
    new.service_tax_rate := coalesce(new.tax_percentage, 0); new.service_tax_enabled := coalesce(new.tax_percentage, 0) > 0;
    new.product_tax_rate := coalesce(new.tax_percentage, 0); new.product_tax_enabled := coalesce(new.tax_percentage, 0) > 0;
    return new;
  end if;
  new.tax_percentage := case when coalesce(new.service_tax_enabled, false) then coalesce(new.service_tax_rate, 0) else 0 end;
  return new;
end $$;
drop trigger if exists trg_profiles_tax_sync on public.profiles;
create trigger trg_profiles_tax_sync before insert or update of tax_percentage, service_tax_rate, service_tax_enabled, product_tax_rate, product_tax_enabled
  on public.profiles for each row execute function public.profiles_tax_sync();

-- Each sale keeps its own tax split and the rates it was charged at
alter table public.walk_ins add column if not exists service_tax      numeric(12,2);
alter table public.walk_ins add column if not exists product_tax      numeric(12,2);
alter table public.walk_ins add column if not exists service_tax_rate numeric(6,3);
alter table public.walk_ins add column if not exists product_tax_rate numeric(6,3);
-- older sales: the single rate they were charged at (what their receipts already show)
update public.walk_ins w set service_tax_rate = coalesce(p.tax_percentage, 0), product_tax_rate = coalesce(p.tax_percentage, 0)
  from public.profiles p
 where p.id = w.user_id and w.service_tax_rate is null and w.product_tax_rate is null and coalesce(w.tax_amount, 0) > 0;

-- The salon's tax rates in force (0 when switched off)
create or replace function public.tax_rates(p_owner uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'service', case when coalesce(service_tax_enabled, false) then coalesce(service_tax_rate, 0) else 0 end,
    'product', case when coalesce(product_tax_enabled, false) then coalesce(product_tax_rate, 0) else 0 end)
  from profiles where id = p_owner
$$;
revoke all on function public.tax_rates(uuid) from public, anon;
grant execute on function public.tax_rates(uuid) to authenticated, service_role;

-- On every sale: record the rates in force; with the split from checkout (complete_sale_v2), check it:
-- rates must match today's settings, no tax where it's switched off, never more than the rate allows
-- on that part of the bill, and the two parts must add up to the tax charged.
create or replace function public.walk_in_tax_apply()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_rates jsonb := public.tax_rates(new.user_id);
  v_s numeric := coalesce((v_rates ->> 'service')::numeric, 0);
  v_p numeric := coalesce((v_rates ->> 'product')::numeric, 0);
  v_split jsonb;
  v_st numeric; v_pt numeric;
begin
  begin v_split := nullif(current_setting('snipforce.sale_tax', true), '')::jsonb; exception when others then v_split := null; end;
  if new.service_tax_rate is null and new.product_tax_rate is null then
    new.service_tax_rate := v_s; new.product_tax_rate := v_p;
  end if;
  if v_split is null or coalesce(new.tax_amount, 0) = 0 and coalesce((v_split ->> 'service_tax')::numeric, 0) = 0 and coalesce((v_split ->> 'product_tax')::numeric, 0) = 0 then
    if v_split is not null then new.service_tax := 0; new.product_tax := 0; end if;
    perform set_config('snipforce.sale_tax', '', true);
    return new;
  end if;
  perform set_config('snipforce.sale_tax', '', true);   -- one sale per split
  if round(coalesce((v_split ->> 'service_rate')::numeric, -1), 3) <> round(v_s, 3) or round(coalesce((v_split ->> 'product_rate')::numeric, -1), 3) <> round(v_p, 3) then
    raise exception 'TAX_SETTINGS_CHANGED';
  end if;
  v_st := round(coalesce((v_split ->> 'service_tax')::numeric, 0), 2);
  v_pt := round(coalesce((v_split ->> 'product_tax')::numeric, 0), 2);
  if v_st < 0 or v_pt < 0
     or v_st > round(coalesce(new.service_total, 0) * v_s / 100, 2) + 0.01
     or v_pt > round(coalesce(new.product_total, 0) * v_p / 100, 2) + 0.01
     or abs(v_st + v_pt - coalesce(new.tax_amount, 0)) > 0.011 then
    raise exception 'INVALID_TAX';
  end if;
  new.service_tax := v_st; new.product_tax := v_pt;
  new.service_tax_rate := v_s; new.product_tax_rate := v_p;
  return new;
end $$;
drop trigger if exists trg_walk_in_tax_apply on public.walk_ins;
create trigger trg_walk_in_tax_apply before insert on public.walk_ins
  for each row execute function public.walk_in_tax_apply();

-- Checkout calls this: passes the tax split to the sale, then completes it as before
create or replace function public.complete_sale_v2(p jsonb)
returns jsonb language plpgsql volatile security definer set search_path = public as $$
begin
  perform set_config('snipforce.sale_tax', coalesce((p -> 'tax_split')::text, ''), true);
  return public.complete_sale(p);
end $$;
revoke all on function public.complete_sale_v2(jsonb) from public, anon;
grant execute on function public.complete_sale_v2(jsonb) to authenticated;

-- Tax collected in a period, split by services / products (refunded sales excluded)
create or replace function public.tax_report(p_from date, p_to date, p_branch uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_tz text; v_out jsonb;
begin
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  if not public.branch_param_ok(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  select jsonb_build_object(
      'services', coalesce(round(sum(coalesce(w.service_tax, case when w.service_tax is null and w.product_tax is null then 0 end)), 2), 0),
      'products', coalesce(round(sum(w.product_tax), 2), 0),
      'unsplit',  coalesce(round(sum(case when w.service_tax is null and w.product_tax is null then w.tax_amount end), 2), 0),
      'total',    coalesce(round(sum(w.tax_amount), 2), 0))
    into v_out
    from walk_ins w
   where w.user_id = v_owner and coalesce(w.payment_status, 'paid') <> 'refunded'
     and (w.created_at at time zone v_tz)::date between p_from and p_to
     and (p_branch is null or w.branch_id = p_branch)
     and ((select public.my_branch_ids()) is null or array[w.branch_id] <@ (select public.my_branch_ids()));
  return v_out;
end $$;
revoke all on function public.tax_report(date, date, uuid) from public, anon;
grant execute on function public.tax_report(date, date, uuid) to authenticated;

-- Receipts show the tax as charged on the day (stored on the sale)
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
  v_wallet numeric;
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
  if t.kind = 'wallet_topup' then
    v_lines := jsonb_build_array(jsonb_build_object('kind', 'wallet', 'name', case when t.related_tx is null then 'Wallet top-up' else 'Change added to wallet' end, 'qty', 1, 'unit', t.amount, 'amount', t.amount));
  end if;
  if t.client_phone is not null and (t.kind = 'wallet_topup' or exists (select 1 from pos_payments q where q.transaction_id = t.id and q.method = 'wallet')
                                     or exists (select 1 from pos_transactions k where k.related_tx = t.id and k.kind = 'wallet_topup')) then
    select c.wallet_balance into v_wallet from clients c where c.user_id = t.owner_id and public.phone_key(c.phone) = public.phone_key(t.client_phone) order by c.created_at limit 1;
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
    -- tax as charged on the day (rates stored on the sale; never today's settings)
    'tax', coalesce(w.tax_amount, 0), 'tax_pct', coalesce(w.service_tax_rate, w.product_tax_rate, pr.tax_percentage, 0),
    'service_tax', w.service_tax, 'product_tax', w.product_tax, 'service_tax_rate', w.service_tax_rate, 'product_tax_rate', w.product_tax_rate,
    'total', coalesce(w.total, 0), 'tip', coalesce(w.tip_amount, 0),
    'gift_card_used', coalesce(w.gift_card_amount, 0),
    'gift_card_code', (select g.code from gift_card_transactions x join gift_cards g on g.id = x.card_id where x.walk_in_id = w.id and x.kind = 'redeem' order by x.created_at limit 1),
    'cards_sold', v_cards,
    'payments', v_payments,
    'amount', t.amount, 'tendered', t.tendered, 'change', t.change_given,
    'change_to_wallet', coalesce((select sum(k.amount) from pos_transactions k where k.related_tx = t.id and k.kind = 'wallet_topup'), 0),
    'wallet_balance', v_wallet,
    'status', case when t.kind = 'refund' then 'refund' when w.payment_status = 'refunded' then 'refunded' else 'paid' end,
    'refund', v_refund, 'refund_reason', w.refund_reason,
    'notes', w.notes,
    'settings', coalesce(pr.receipt_settings, '{}'::jsonb)
  );
end;
$$;


-- ─── 3. Bulk import / update: services, staff, clients ──────────────────────
-- import_services / import_staff / import_clients(p_rows jsonb, p_commit boolean)
--   p_rows: [{ "id": "...", "name": "...", ... }] — keys are column names, values as typed in the sheet
--   * a row with an id updates that record (it must belong to this salon and be visible to you)
--   * a row without one is matched (services: name; staff: phone, then name; clients: phone, then email)
--     so re-uploading never creates duplicates; otherwise it's new
--   * a blank cell or missing column keeps the current value; only changed fields are written
--   * preview (p_commit = false) runs the real import and rolls it back, so it reports every error
--     a real import would hit (plan limits, duplicates, permissions); commit is all-or-nothing
-- Runs with the caller's own rights: salon isolation, permissions and location limits apply as usual.

create or replace function public.imp_text(v text) returns text language sql immutable as $$ select nullif(btrim(v), '') $$;
create or replace function public.imp_num(v text) returns numeric language plpgsql immutable as $$
declare t text := regexp_replace(coalesce(v, ''), '[^0-9.\-]', '', 'g');
begin
  if public.imp_text(v) is null then return null; end if;
  if t !~ '^-?[0-9]+(\.[0-9]+)?$' then return null; end if;
  return t::numeric;
end $$;
create or replace function public.imp_bool(v text) returns boolean language sql immutable as $$
  select case when lower(btrim(coalesce(v, ''))) in ('yes', 'y', 'true', '1', 'on', 'active') then true
              when lower(btrim(coalesce(v, ''))) in ('no', 'n', 'false', '0', 'off', 'inactive') then false end
$$;
create or replace function public.imp_date(v text) returns date language plpgsql immutable as $$
declare t text := public.imp_text(v); m text[];
begin
  if t is null then return null; end if;
  if t ~ '^\d{4}-\d{1,2}-\d{1,2}$' then return t::date; end if;
  m := regexp_match(t, '^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$');   -- day/month/year
  if m is not null then return make_date(m[3]::int, m[2]::int, m[1]::int); end if;
  return null;
exception when others then return null;
end $$;
-- set when a value was given but couldn't be read
create or replace function public.imp_bad(v text, kind text) returns boolean language sql immutable as $$
  select public.imp_text(v) is not null and case kind
    when 'num' then public.imp_num(v) is null
    when 'bool' then public.imp_bool(v) is null
    when 'date' then public.imp_date(v) is null
    else false end
$$;

-- does a record with this phone / email exist in the salon but out of the caller's sight (another location)?
create or replace function public.imp_hidden_match(p_owner uuid, p_table text, p_phone text, p_email text)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_found boolean := false;
begin
  if p_owner is distinct from public.get_effective_owner_id() or public.my_branch_ids() is null then return false; end if;
  if p_table = 'clients' then
    select exists (select 1 from clients c where c.user_id = p_owner
                    and case when public.phone_key(p_phone) is not null then public.phone_key(c.phone) = public.phone_key(p_phone)
                             else p_email is not null and lower(c.email) = lower(p_email) end) into v_found;
  elsif p_table = 'staff' then
    select exists (select 1 from staff s where s.user_id = p_owner and public.phone_key(p_phone) is not null
                    and public.phone_key(s.phone) = public.phone_key(p_phone)) into v_found;
  end if;
  return v_found;
end $$;
revoke all on function public.imp_hidden_match(uuid, text, text, text) from public, anon;

-- is this email already used by another of the salon's clients (anywhere, seen or not)?
create or replace function public.imp_client_email_taken(p_owner uuid, p_email text, p_except uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select p_owner = public.get_effective_owner_id() and exists (
    select 1 from clients c where c.user_id = p_owner and lower(c.email) = lower(p_email) and c.id is distinct from p_except)
$$;
revoke all on function public.imp_client_email_taken(uuid, text, uuid) from public, anon;
grant execute on function public.imp_client_email_taken(uuid, text, uuid) to authenticated;
grant execute on function public.imp_hidden_match(uuid, text, text, text) to authenticated;

-- one audit line per committed import
create or replace function public.imp_audit(p_entity text, p_counts jsonb)
returns void language sql security definer set search_path = public as $$
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  select public.get_effective_owner_id(), auth.uid(), 'bulk_import', p_entity, null, p_counts
   where public.get_effective_owner_id() is not null
$$;
revoke all on function public.imp_audit(text, jsonb) from public, anon;
grant execute on function public.imp_audit(text, jsonb) to authenticated;

-- shared bookkeeping for one row's result
create or replace function public.imp_change(p_changes jsonb, p_field text, p_from text, p_to text)
returns jsonb language sql immutable as $$
  select case when p_from is not distinct from p_to then p_changes
              else p_changes || jsonb_build_array(jsonb_build_object('field', p_field, 'from', p_from, 'to', p_to)) end
$$;

-- ── Services ──
create or replace function public.import_services(p_rows jsonb, p_commit boolean default false)
returns jsonb language plpgsql volatile security invoker set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  r jsonb; i int := 0;
  v_out jsonb := '[]'::jsonb;
  v_plan jsonb := '[]'::jsonb;
  v_err text[]; v_ch jsonb; v_set jsonb; v_action text;
  cur services%rowtype;
  v_id uuid; v_n int;
  v_name text; v_cat text; v_cat_id uuid; v_new_cats text[] := '{}';
  v_seen text[] := '{}';
  v_key text;
  v_counts jsonb := '{"new":0,"update":0,"unchanged":0,"error":0}'::jsonb;
  v_failed boolean := false;
  p jsonb; v_row_err text;
begin
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'services') and not public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'BAD_FILE'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'TOO_MANY_ROWS:2000'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; v_err := '{}'; v_ch := '[]'::jsonb; v_set := '{}'::jsonb; cur := null; v_id := null; v_cat_id := null;
    v_name := public.imp_text(r ->> 'name');
    -- which record
    if public.imp_text(r ->> 'id') is not null then
      begin v_id := btrim(r ->> 'id')::uuid; exception when others then v_err := array_append(v_err, 'The ID isn’t valid — leave it as it was in the download, or empty for a new service'::text); end;
      if v_id is not null then
        select * into cur from services where id = v_id and user_id = v_owner;
        if cur.id is null then v_err := array_append(v_err, 'No service with this ID in your salon'::text); end if;
      end if;
    elsif v_name is not null then
      select count(*) into v_n from services where user_id = v_owner and lower(btrim(name)) = lower(v_name);
      if v_n > 1 then v_err := array_append(v_err, ('More than one service is called “' || v_name || '” — use the ID column to say which')::text);
      elsif v_n = 1 then select * into cur from services where user_id = v_owner and lower(btrim(name)) = lower(v_name); end if;
    end if;
    v_key := coalesce(cur.id::text, 'name:' || lower(coalesce(v_name, '')));
    if v_key = 'name:' then
      if public.imp_text(r ->> 'id') is null then v_err := array_append(v_err, 'Name is required'::text); end if;
    elsif v_key = any (v_seen) then v_err := array_append(v_err, 'This service appears more than once in the file'::text);
    else v_seen := v_seen || v_key; end if;
    -- values
    if public.imp_bad(r ->> 'price', 'num') or public.imp_num(r ->> 'price') < 0 then v_err := array_append(v_err, 'Price must be a number, 0 or more'::text); end if;
    if public.imp_bad(r ->> 'duration', 'num') or public.imp_num(r ->> 'duration') <= 0 or public.imp_num(r ->> 'duration') > 1440 then v_err := array_append(v_err, 'Duration must be minutes between 1 and 1440'::text); end if;
    if public.imp_bad(r ->> 'online_booking', 'bool') then v_err := array_append(v_err, 'Online booking must be yes or no'::text); end if;
    foreach v_key in array array['processing_minutes', 'finishing_minutes', 'buffer_before', 'buffer_after'] loop
      if public.imp_bad(r ->> v_key, 'num') or public.imp_num(r ->> v_key) < 0 then v_err := array_append(v_err, (replace(initcap(replace(v_key, '_', ' ')), 'Minutes', 'minutes') || ' must be minutes, 0 or more')::text); end if;
    end loop;
    if cur.id is null and v_name is not null and public.imp_text(r ->> 'id') is null then
      if public.imp_num(r ->> 'price') is null then v_err := array_append(v_err, 'Price is required for a new service'::text); end if;
      if public.imp_num(r ->> 'duration') is null then v_err := array_append(v_err, 'Duration is required for a new service'::text); end if;
    end if;
    v_cat := public.imp_text(r ->> 'category');
    if v_cat is not null then
      select id into v_cat_id from service_categories where owner_id = v_owner and lower(btrim(name)) = lower(v_cat) limit 1;
      if v_cat_id is null and not exists (select 1 from unnest(v_new_cats) u where lower(u) = lower(v_cat)) then v_new_cats := v_new_cats || btrim(v_cat); end if;
    end if;
    -- changes
    if v_name is not null and v_name is distinct from cur.name then v_set := v_set || jsonb_build_object('name', v_name); v_ch := public.imp_change(v_ch, 'Name', cur.name, v_name); end if;
    if public.imp_num(r ->> 'price') is not null and public.imp_num(r ->> 'price') is distinct from cur.price then
      v_set := v_set || jsonb_build_object('price', round(public.imp_num(r ->> 'price'), 2)); v_ch := public.imp_change(v_ch, 'Price', cur.price::text, round(public.imp_num(r ->> 'price'), 2)::text); end if;
    if public.imp_num(r ->> 'duration') is not null and round(public.imp_num(r ->> 'duration'))::int is distinct from cur.duration then
      v_set := v_set || jsonb_build_object('duration', round(public.imp_num(r ->> 'duration'))::int); v_ch := public.imp_change(v_ch, 'Duration', cur.duration::text, round(public.imp_num(r ->> 'duration'))::text); end if;
    if v_cat is not null and (v_cat_id is null or v_cat_id is distinct from cur.category_id) then
      v_set := v_set || jsonb_build_object('category', v_cat);
      v_ch := public.imp_change(v_ch, 'Category', (select name from service_categories where id = cur.category_id), v_cat || case when v_cat_id is null then ' (new category)' else '' end); end if;
    if public.imp_text(r ->> 'description') is not null and public.imp_text(r ->> 'description') is distinct from cur.description then
      v_set := v_set || jsonb_build_object('description', left(public.imp_text(r ->> 'description'), 1000)); v_ch := public.imp_change(v_ch, 'Description', cur.description, left(public.imp_text(r ->> 'description'), 1000)); end if;
    if public.imp_bool(r ->> 'online_booking') is not null and public.imp_bool(r ->> 'online_booking') is distinct from coalesce(cur.online_bookable, case when cur.id is null then null else true end) then
      v_set := v_set || jsonb_build_object('online_bookable', public.imp_bool(r ->> 'online_booking'));
      v_ch := public.imp_change(v_ch, 'Online booking', case when cur.id is null then null when coalesce(cur.online_bookable, true) then 'yes' else 'no' end, case when public.imp_bool(r ->> 'online_booking') then 'yes' else 'no' end); end if;
    foreach v_key in array array['processing_minutes', 'finishing_minutes', 'buffer_before', 'buffer_after'] loop
      if public.imp_num(r ->> v_key) is not null and round(public.imp_num(r ->> v_key))::int is distinct from (to_jsonb(cur) ->> v_key)::int then
        v_set := v_set || jsonb_build_object(v_key, round(public.imp_num(r ->> v_key))::int);
        v_ch := public.imp_change(v_ch, initcap(replace(v_key, '_', ' ')), to_jsonb(cur) ->> v_key, round(public.imp_num(r ->> v_key))::text); end if;
    end loop;
    v_action := case when array_length(v_err, 1) > 0 then 'error' when cur.id is null then 'new' when jsonb_array_length(v_ch) = 0 then 'unchanged' else 'update' end;
    v_plan := v_plan || jsonb_build_object('row', i, 'action', v_action, 'id', cur.id, 'label', coalesce(v_name, cur.name), 'set', v_set, 'changes', v_ch, 'errors', to_jsonb(v_err));
  end loop;

  -- apply (for a preview too, then undone), each row in its own savepoint so its error is reported
  begin
    foreach v_key in array v_new_cats loop
      insert into service_categories (owner_id, name, sort)
      select v_owner, v_key, coalesce((select max(sort) from service_categories where owner_id = v_owner), 0) + 1
      where not exists (select 1 from service_categories where owner_id = v_owner and lower(btrim(name)) = lower(v_key));
    end loop;
    for p in select * from jsonb_array_elements(v_plan) loop
      v_row_err := null;
      if p ->> 'action' in ('new', 'update') then
        begin
          v_cat_id := case when p -> 'set' ? 'category' then (select id from service_categories where owner_id = v_owner and lower(btrim(name)) = lower(p -> 'set' ->> 'category') limit 1) end;
          if p ->> 'action' = 'new' then
            insert into services (user_id, name, price, duration, category_id, description, online_bookable, processing_minutes, finishing_minutes, buffer_before, buffer_after)
            values (v_owner, p -> 'set' ->> 'name', (p -> 'set' ->> 'price')::numeric, (p -> 'set' ->> 'duration')::int, v_cat_id, p -> 'set' ->> 'description',
                    coalesce((p -> 'set' ->> 'online_bookable')::boolean, true),
                    coalesce((p -> 'set' ->> 'processing_minutes')::int, 0), coalesce((p -> 'set' ->> 'finishing_minutes')::int, 0),
                    coalesce((p -> 'set' ->> 'buffer_before')::int, 0), coalesce((p -> 'set' ->> 'buffer_after')::int, 0));
          else
            update services s set
              name = coalesce(p -> 'set' ->> 'name', s.name),
              price = case when p -> 'set' ? 'price' then (p -> 'set' ->> 'price')::numeric else s.price end,
              duration = case when p -> 'set' ? 'duration' then (p -> 'set' ->> 'duration')::int else s.duration end,
              category_id = case when p -> 'set' ? 'category' then v_cat_id else s.category_id end,
              description = case when p -> 'set' ? 'description' then p -> 'set' ->> 'description' else s.description end,
              online_bookable = case when p -> 'set' ? 'online_bookable' then (p -> 'set' ->> 'online_bookable')::boolean else s.online_bookable end,
              processing_minutes = case when p -> 'set' ? 'processing_minutes' then (p -> 'set' ->> 'processing_minutes')::int else s.processing_minutes end,
              finishing_minutes = case when p -> 'set' ? 'finishing_minutes' then (p -> 'set' ->> 'finishing_minutes')::int else s.finishing_minutes end,
              buffer_before = case when p -> 'set' ? 'buffer_before' then (p -> 'set' ->> 'buffer_before')::int else s.buffer_before end,
              buffer_after = case when p -> 'set' ? 'buffer_after' then (p -> 'set' ->> 'buffer_after')::int else s.buffer_after end
             where s.id = (p ->> 'id')::uuid and s.user_id = v_owner;
          end if;
        exception when others then v_row_err := sqlerrm;
        end;
      end if;
      if v_row_err is not null then
        p := jsonb_set(jsonb_set(p, '{action}', '"error"'), '{errors}', (p -> 'errors') || to_jsonb(v_row_err));
      end if;
      if p ->> 'action' = 'error' then v_failed := true; end if;
      v_counts := jsonb_set(v_counts, array[p ->> 'action'], to_jsonb((v_counts ->> (p ->> 'action'))::int + 1));
      v_out := v_out || (p - 'set');
    end loop;
    if not p_commit or v_failed then raise exception 'SF_IMPORT_ROLLBACK'; end if;
    perform public.imp_audit('services', v_counts);
  exception when raise_exception then
    if sqlerrm <> 'SF_IMPORT_ROLLBACK' then raise; end if;
  end;
  if p_commit and v_failed then raise exception 'IMPORT_HAS_ERRORS'; end if;
  return jsonb_build_object('rows', v_out, 'counts', v_counts, 'committed', p_commit and not v_failed, 'new_categories', to_jsonb(v_new_cats));
end $$;
revoke all on function public.import_services(jsonb, boolean) from public, anon;
grant execute on function public.import_services(jsonb, boolean) to authenticated;

-- ── Staff ──
create or replace function public.import_staff(p_rows jsonb, p_commit boolean default false)
returns jsonb language plpgsql volatile security invoker set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_mine uuid[] := public.my_branch_ids();
  r jsonb; i int := 0; p jsonb;
  v_out jsonb := '[]'::jsonb; v_plan jsonb := '[]'::jsonb;
  v_err text[]; v_ch jsonb; v_set jsonb; v_action text; v_row_err text;
  cur staff%rowtype;
  v_id uuid; v_n int; v_name text; v_phone text; v_key text; v_seen text[] := '{}';
  v_pay text; v_level uuid; v_locs text; v_loc_ids uuid[]; v_part text; v_b uuid; v_hidden uuid[];
  v_counts jsonb := '{"new":0,"update":0,"unchanged":0,"error":0}'::jsonb;
  v_failed boolean := false;
  v_has_branches boolean;
begin
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'staff') and not public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'BAD_FILE'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'TOO_MANY_ROWS:2000'; end if;
  select exists (select 1 from branches where user_id = v_owner) into v_has_branches;

  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; v_err := '{}'; v_ch := '[]'::jsonb; v_set := '{}'::jsonb; cur := null; v_id := null; v_level := null; v_loc_ids := null;
    v_name := public.imp_text(r ->> 'name');
    v_phone := public.imp_text(r ->> 'phone');
    if public.imp_text(r ->> 'id') is not null then
      begin v_id := btrim(r ->> 'id')::uuid; exception when others then v_err := array_append(v_err, 'The ID isn’t valid — leave it as it was in the download, or empty for new staff'::text); end;
      if v_id is not null then
        select * into cur from staff where id = v_id and user_id = v_owner;
        if cur.id is null then v_err := array_append(v_err, 'No staff member with this ID that you can see'::text); end if;
      end if;
    elsif public.phone_key(v_phone) is not null then
      select count(*) into v_n from staff where user_id = v_owner and public.phone_key(phone) = public.phone_key(v_phone);
      if v_n > 1 then v_err := array_append(v_err, 'More than one staff member has this phone — use the ID column to say which'::text);
      elsif v_n = 1 then select * into cur from staff where user_id = v_owner and public.phone_key(phone) = public.phone_key(v_phone);
      elsif public.imp_hidden_match(v_owner, 'staff', v_phone, null) then
        v_err := array_append(v_err, 'Someone with this phone already works at a location you can’t manage'::text);
      end if;
    elsif v_name is not null then
      select count(*) into v_n from staff where user_id = v_owner and lower(btrim(name)) = lower(v_name);
      if v_n > 1 then v_err := array_append(v_err, 'More than one staff member has this name — add the phone or ID'::text);
      elsif v_n = 1 then select * into cur from staff where user_id = v_owner and lower(btrim(name)) = lower(v_name); end if;
    end if;
    v_key := coalesce(cur.id::text, 'p:' || coalesce(public.phone_key(v_phone), 'n:' || lower(coalesce(v_name, ''))));
    if v_key = 'p:n:' then v_err := array_append(v_err, 'Name is required'::text);
    elsif v_key = any (v_seen) then v_err := array_append(v_err, 'This person appears more than once in the file'::text);
    else v_seen := v_seen || v_key; end if;
    if cur.id is null and public.imp_text(r ->> 'id') is null then
      if v_name is null then v_err := array_append(v_err, 'Name is required for new staff'::text); end if;
      if v_phone is null then v_err := array_append(v_err, 'Phone is required for new staff'::text); end if;
    end if;
    -- values
    if public.imp_text(r ->> 'gender') is not null and lower(left(btrim(r ->> 'gender'), 1)) not in ('m', 'f', 'o') then v_err := array_append(v_err, 'Gender must be male, female or other'::text); end if;
    if public.imp_bad(r ->> 'birthday', 'date') then v_err := array_append(v_err, 'Birthday must be a date like 2026-03-14 or 14/03/2026'::text); end if;
    if public.imp_bad(r ->> 'joining_date', 'date') then v_err := array_append(v_err, 'Joining date must be a date like 2026-03-14 or 14/03/2026'::text); end if;
    v_pay := lower(public.imp_text(r ->> 'pay_type'));
    v_pay := case when v_pay is null then null when v_pay like 'fixed%+%' or v_pay in ('both', 'fixed and commission') then 'both'
                  when v_pay like 'fix%' or v_pay = 'salary' then 'fixed' when v_pay like 'comm%' or v_pay = '%' then 'commission' else '?' end;
    if v_pay = '?' then v_err := array_append(v_err, 'Pay type must be fixed, commission or both'::text); end if;
    if public.imp_bad(r ->> 'fixed_salary', 'num') or public.imp_num(r ->> 'fixed_salary') < 0 then v_err := array_append(v_err, 'Fixed salary must be a number, 0 or more'::text); end if;
    if public.imp_bad(r ->> 'commission_pct', 'num') or public.imp_num(r ->> 'commission_pct') not between 0 and 100 then v_err := array_append(v_err, 'Commission must be a % between 0 and 100'::text); end if;
    if public.imp_bad(r ->> 'active', 'bool') then v_err := array_append(v_err, 'Active must be yes or no'::text); end if;
    if public.imp_bad(r ->> 'takes_appointments', 'bool') then v_err := array_append(v_err, 'Takes appointments must be yes or no'::text); end if;
    if public.imp_bad(r ->> 'online_booking', 'bool') then v_err := array_append(v_err, 'Online booking must be yes or no'::text); end if;
    if public.imp_text(r ->> 'level') is not null then
      select id into v_level from staff_levels where owner_id = v_owner and lower(btrim(name)) = lower(btrim(r ->> 'level')) limit 1;
      if v_level is null then v_err := array_append(v_err, ('No stylist level called “' || btrim(r ->> 'level') || '” — add it in Services first')::text); end if;
    end if;
    v_locs := public.imp_text(r ->> 'locations');
    if v_locs is not null and v_has_branches then
      if lower(v_locs) in ('all', 'all locations', 'every location') then v_loc_ids := '{}';
      else
        v_loc_ids := '{}';
        foreach v_part in array regexp_split_to_array(v_locs, '\s*[;,|]\s*') loop
          continue when public.imp_text(v_part) is null;
          select id into v_b from branches where user_id = v_owner and lower(btrim(name)) = lower(btrim(v_part)) limit 1;
          if v_b is null then v_err := array_append(v_err, ('No location called “' || btrim(v_part) || '”' || case when v_mine is not null then ' that you can manage' else '' end)::text);
          elsif not public.can_access_branch(v_b) then v_err := array_append(v_err, ('You can’t manage staff at ' || btrim(v_part))::text);
          elsif not (v_b = any (v_loc_ids)) then v_loc_ids := v_loc_ids || v_b; end if;
          v_b := null;
        end loop;
      end if;
      -- keep locations this person also works at that you can't see (you can't change those)
      v_hidden := array(select x from unnest(coalesce(cur.branch_ids, '{}')) x where v_mine is not null and not (x = any (v_mine)));
      v_loc_ids := array(select distinct x from unnest(v_loc_ids || v_hidden) x);
    end if;
    -- changes
    if v_name is not null and v_name is distinct from cur.name then v_set := v_set || jsonb_build_object('name', v_name); v_ch := public.imp_change(v_ch, 'Name', cur.name, v_name); end if;
    if v_phone is not null and (cur.id is null or public.phone_key(v_phone) is distinct from public.phone_key(cur.phone)) then v_set := v_set || jsonb_build_object('phone', v_phone); v_ch := public.imp_change(v_ch, 'Phone', cur.phone, v_phone); end if;
    if public.imp_text(r ->> 'designation') is not null and public.imp_text(r ->> 'designation') is distinct from cur.designation then
      v_set := v_set || jsonb_build_object('designation', public.imp_text(r ->> 'designation')); v_ch := public.imp_change(v_ch, 'Designation', cur.designation, public.imp_text(r ->> 'designation')); end if;
    if public.imp_text(r ->> 'gender') is not null and lower(left(btrim(r ->> 'gender'), 1)) in ('m', 'f', 'o') then
      v_key := case lower(left(btrim(r ->> 'gender'), 1)) when 'm' then 'male' when 'f' then 'female' else 'other' end;
      if v_key is distinct from cur.gender then v_set := v_set || jsonb_build_object('gender', v_key); v_ch := public.imp_change(v_ch, 'Gender', cur.gender, v_key); end if;
    end if;
    if public.imp_date(r ->> 'birthday') is not null and public.imp_date(r ->> 'birthday') is distinct from cur.birthday then
      v_set := v_set || jsonb_build_object('birthday', public.imp_date(r ->> 'birthday')); v_ch := public.imp_change(v_ch, 'Birthday', cur.birthday::text, public.imp_date(r ->> 'birthday')::text); end if;
    if public.imp_date(r ->> 'joining_date') is not null and public.imp_date(r ->> 'joining_date') is distinct from cur.joining_date then
      v_set := v_set || jsonb_build_object('joining_date', public.imp_date(r ->> 'joining_date')); v_ch := public.imp_change(v_ch, 'Joining date', cur.joining_date::text, public.imp_date(r ->> 'joining_date')::text); end if;
    if public.imp_text(r ->> 'emergency_contact_name') is not null and public.imp_text(r ->> 'emergency_contact_name') is distinct from cur.emergency_contact_name then
      v_set := v_set || jsonb_build_object('emergency_contact_name', public.imp_text(r ->> 'emergency_contact_name')); v_ch := public.imp_change(v_ch, 'Emergency contact', cur.emergency_contact_name, public.imp_text(r ->> 'emergency_contact_name')); end if;
    if public.imp_text(r ->> 'emergency_contact_phone') is not null and public.imp_text(r ->> 'emergency_contact_phone') is distinct from cur.emergency_contact_phone then
      v_set := v_set || jsonb_build_object('emergency_contact_phone', public.imp_text(r ->> 'emergency_contact_phone')); v_ch := public.imp_change(v_ch, 'Emergency phone', cur.emergency_contact_phone, public.imp_text(r ->> 'emergency_contact_phone')); end if;
    if v_pay in ('fixed', 'commission', 'both') and v_pay is distinct from cur.salary_type then v_set := v_set || jsonb_build_object('salary_type', v_pay); v_ch := public.imp_change(v_ch, 'Pay type', cur.salary_type, v_pay); end if;
    if public.imp_num(r ->> 'fixed_salary') is not null and round(public.imp_num(r ->> 'fixed_salary'), 2) is distinct from cur.fixed_amount then
      v_set := v_set || jsonb_build_object('fixed_amount', round(public.imp_num(r ->> 'fixed_salary'), 2)); v_ch := public.imp_change(v_ch, 'Fixed salary', cur.fixed_amount::text, round(public.imp_num(r ->> 'fixed_salary'), 2)::text); end if;
    if public.imp_num(r ->> 'commission_pct') is not null and round(public.imp_num(r ->> 'commission_pct'), 2) is distinct from cur.commission_percentage then
      v_set := v_set || jsonb_build_object('commission_percentage', round(public.imp_num(r ->> 'commission_pct'), 2)); v_ch := public.imp_change(v_ch, 'Commission %', cur.commission_percentage::text, round(public.imp_num(r ->> 'commission_pct'), 2)::text); end if;
    if public.imp_bool(r ->> 'active') is not null and public.imp_bool(r ->> 'active') is distinct from coalesce(cur.is_active, case when cur.id is null then null else true end) then
      v_set := v_set || jsonb_build_object('is_active', public.imp_bool(r ->> 'active')); v_ch := public.imp_change(v_ch, 'Active', case when cur.id is null then null when coalesce(cur.is_active, true) then 'yes' else 'no' end, case when public.imp_bool(r ->> 'active') then 'yes' else 'no' end); end if;
    if public.imp_bool(r ->> 'takes_appointments') is not null and public.imp_bool(r ->> 'takes_appointments') is distinct from coalesce(cur.provides_services, case when cur.id is null then null else true end) then
      v_set := v_set || jsonb_build_object('provides_services', public.imp_bool(r ->> 'takes_appointments')); v_ch := public.imp_change(v_ch, 'Takes appointments', case when cur.id is null then null when coalesce(cur.provides_services, true) then 'yes' else 'no' end, case when public.imp_bool(r ->> 'takes_appointments') then 'yes' else 'no' end); end if;
    if public.imp_bool(r ->> 'online_booking') is not null and public.imp_bool(r ->> 'online_booking') is distinct from coalesce(cur.online_bookable, case when cur.id is null then null else true end) then
      v_set := v_set || jsonb_build_object('online_bookable', public.imp_bool(r ->> 'online_booking')); v_ch := public.imp_change(v_ch, 'Online booking', case when cur.id is null then null when coalesce(cur.online_bookable, true) then 'yes' else 'no' end, case when public.imp_bool(r ->> 'online_booking') then 'yes' else 'no' end); end if;
    if v_level is not null and v_level is distinct from cur.level_id then
      v_set := v_set || jsonb_build_object('level_id', v_level); v_ch := public.imp_change(v_ch, 'Level', (select name from staff_levels where id = cur.level_id), btrim(r ->> 'level')); end if;
    if v_loc_ids is not null and (case when cardinality(v_loc_ids) = 0 then null else (select array_agg(x order by x) from unnest(v_loc_ids) x) end)
                                 is distinct from (select array_agg(x order by x) from unnest(cur.branch_ids) x) then
      v_set := v_set || jsonb_build_object('branch_ids', case when cardinality(v_loc_ids) = 0 then null else to_jsonb(v_loc_ids) end);
      v_ch := public.imp_change(v_ch, 'Locations',
        case when cur.id is null then null when cur.branch_ids is null then 'All' else (select string_agg(name, '; ' order by name) from branches where id = any (cur.branch_ids)) end,
        case when cardinality(v_loc_ids) = 0 then 'All' else (select string_agg(name, '; ' order by name) from branches where id = any (v_loc_ids)) end);
    end if;
    v_action := case when array_length(v_err, 1) > 0 then 'error' when cur.id is null then 'new' when jsonb_array_length(v_ch) = 0 then 'unchanged' else 'update' end;
    v_plan := v_plan || jsonb_build_object('row', i, 'action', v_action, 'id', cur.id, 'label', coalesce(v_name, cur.name), 'set', v_set, 'changes', v_ch, 'errors', to_jsonb(v_err));
  end loop;

  begin
    for p in select * from jsonb_array_elements(v_plan) loop
      v_row_err := null;
      if p ->> 'action' in ('new', 'update') then
        begin
          if p ->> 'action' = 'new' then
            insert into staff (user_id, name, phone, designation, gender, birthday, joining_date, emergency_contact_name, emergency_contact_phone,
                               salary_type, fixed_amount, commission_percentage, is_active, provides_services, online_bookable, level_id, branch_ids)
            values (v_owner, p -> 'set' ->> 'name', p -> 'set' ->> 'phone', p -> 'set' ->> 'designation', p -> 'set' ->> 'gender',
                    (p -> 'set' ->> 'birthday')::date, (p -> 'set' ->> 'joining_date')::date, p -> 'set' ->> 'emergency_contact_name', p -> 'set' ->> 'emergency_contact_phone',
                    coalesce(p -> 'set' ->> 'salary_type', 'fixed'), coalesce((p -> 'set' ->> 'fixed_amount')::numeric, 0), coalesce((p -> 'set' ->> 'commission_percentage')::numeric, 0),
                    coalesce((p -> 'set' ->> 'is_active')::boolean, true), coalesce((p -> 'set' ->> 'provides_services')::boolean, true),
                    coalesce((p -> 'set' ->> 'online_bookable')::boolean, true), (p -> 'set' ->> 'level_id')::uuid,
                    case when p -> 'set' ? 'branch_ids' and jsonb_typeof(p -> 'set' -> 'branch_ids') = 'array'
                         then array(select jsonb_array_elements_text(p -> 'set' -> 'branch_ids'))::uuid[]
                         when v_mine is not null then v_mine else null end);
          else
            update staff s set
              name = coalesce(p -> 'set' ->> 'name', s.name),
              phone = coalesce(p -> 'set' ->> 'phone', s.phone),
              designation = case when p -> 'set' ? 'designation' then p -> 'set' ->> 'designation' else s.designation end,
              gender = case when p -> 'set' ? 'gender' then p -> 'set' ->> 'gender' else s.gender end,
              birthday = case when p -> 'set' ? 'birthday' then (p -> 'set' ->> 'birthday')::date else s.birthday end,
              joining_date = case when p -> 'set' ? 'joining_date' then (p -> 'set' ->> 'joining_date')::date else s.joining_date end,
              emergency_contact_name = case when p -> 'set' ? 'emergency_contact_name' then p -> 'set' ->> 'emergency_contact_name' else s.emergency_contact_name end,
              emergency_contact_phone = case when p -> 'set' ? 'emergency_contact_phone' then p -> 'set' ->> 'emergency_contact_phone' else s.emergency_contact_phone end,
              salary_type = case when p -> 'set' ? 'salary_type' then p -> 'set' ->> 'salary_type' else s.salary_type end,
              fixed_amount = case when p -> 'set' ? 'fixed_amount' then (p -> 'set' ->> 'fixed_amount')::numeric else s.fixed_amount end,
              commission_percentage = case when p -> 'set' ? 'commission_percentage' then (p -> 'set' ->> 'commission_percentage')::numeric else s.commission_percentage end,
              is_active = case when p -> 'set' ? 'is_active' then (p -> 'set' ->> 'is_active')::boolean else s.is_active end,
              provides_services = case when p -> 'set' ? 'provides_services' then (p -> 'set' ->> 'provides_services')::boolean else s.provides_services end,
              online_bookable = case when p -> 'set' ? 'online_bookable' then (p -> 'set' ->> 'online_bookable')::boolean else s.online_bookable end,
              level_id = case when p -> 'set' ? 'level_id' then (p -> 'set' ->> 'level_id')::uuid else s.level_id end,
              branch_ids = case when p -> 'set' ? 'branch_ids' then
                             case when jsonb_typeof(p -> 'set' -> 'branch_ids') = 'array' then array(select jsonb_array_elements_text(p -> 'set' -> 'branch_ids'))::uuid[] end
                           else s.branch_ids end
             where s.id = (p ->> 'id')::uuid and s.user_id = v_owner;
          end if;
        exception when others then v_row_err := sqlerrm;
        end;
      end if;
      if v_row_err is not null then p := jsonb_set(jsonb_set(p, '{action}', '"error"'), '{errors}', (p -> 'errors') || to_jsonb(v_row_err)); end if;
      if p ->> 'action' = 'error' then v_failed := true; end if;
      v_counts := jsonb_set(v_counts, array[p ->> 'action'], to_jsonb((v_counts ->> (p ->> 'action'))::int + 1));
      v_out := v_out || (p - 'set');
    end loop;
    if not p_commit or v_failed then raise exception 'SF_IMPORT_ROLLBACK'; end if;
    perform public.imp_audit('staff', v_counts);
  exception when raise_exception then
    if sqlerrm <> 'SF_IMPORT_ROLLBACK' then raise; end if;
  end;
  if p_commit and v_failed then raise exception 'IMPORT_HAS_ERRORS'; end if;
  return jsonb_build_object('rows', v_out, 'counts', v_counts, 'committed', p_commit and not v_failed);
end $$;
revoke all on function public.import_staff(jsonb, boolean) from public, anon;
grant execute on function public.import_staff(jsonb, boolean) to authenticated;

-- ── Clients ──
create or replace function public.import_clients(p_rows jsonb, p_commit boolean default false)
returns jsonb language plpgsql volatile security invoker set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  r jsonb; i int := 0; p jsonb;
  v_out jsonb := '[]'::jsonb; v_plan jsonb := '[]'::jsonb;
  v_err text[]; v_ch jsonb; v_set jsonb; v_action text; v_row_err text;
  cur clients%rowtype;
  v_id uuid; v_n int; v_name text; v_phone text; v_email text; v_key text;
  v_seen text[] := '{}'; v_seen_email text[] := '{}';
  v_counts jsonb := '{"new":0,"update":0,"unchanged":0,"error":0}'::jsonb;
  v_failed boolean := false;
begin
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'clients') and not public.member_is_manager(v_owner)) then
    raise exception 'NOT_ALLOWED';
  end if;
  if jsonb_typeof(p_rows) <> 'array' then raise exception 'BAD_FILE'; end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'TOO_MANY_ROWS:5000'; end if;

  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; v_err := '{}'; v_ch := '[]'::jsonb; v_set := '{}'::jsonb; cur := null; v_id := null;
    v_name := public.imp_text(r ->> 'name');
    v_phone := public.imp_text(r ->> 'phone');
    v_email := lower(public.imp_text(r ->> 'email'));
    if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_err := array_append(v_err, 'That email address doesn’t look right'::text); v_email := null; end if;
    if public.imp_text(r ->> 'id') is not null then
      begin v_id := btrim(r ->> 'id')::uuid; exception when others then v_err := array_append(v_err, 'The ID isn’t valid — leave it as it was in the download, or empty for a new client'::text); end;
      if v_id is not null then
        select * into cur from clients where id = v_id and user_id = v_owner;
        if cur.id is null then v_err := array_append(v_err, 'No client with this ID that you can see'::text); end if;
      end if;
    else
      if public.phone_key(v_phone) is not null then
        select count(*) into v_n from clients where user_id = v_owner and public.phone_key(phone) = public.phone_key(v_phone);
        if v_n > 1 then v_err := array_append(v_err, 'More than one client has this phone — use the ID column to say which'::text);
        elsif v_n = 1 then select * into cur from clients where user_id = v_owner and public.phone_key(phone) = public.phone_key(v_phone); end if;
      end if;
      -- no phone in the row: the email says who it is (a different phone means a different client)
      if cur.id is null and v_email is not null and public.phone_key(v_phone) is null then
        select * into cur from clients where user_id = v_owner and lower(email) = v_email order by created_at limit 1;
      end if;
      if cur.id is null and (public.phone_key(v_phone) is not null or v_email is not null)
         and public.imp_hidden_match(v_owner, 'clients', v_phone, v_email) then
        v_err := array_append(v_err, 'This client is already on file at a location you can’t see — ask the owner to update them'::text);
      end if;
      v_n := null;
    end if;
    v_key := coalesce(cur.id::text, 'p:' || coalesce(public.phone_key(v_phone), ''));
    if cur.id is null and public.imp_text(r ->> 'id') is null then
      if v_name is null then v_err := array_append(v_err, 'Name is required for a new client'::text); end if;
      if public.phone_key(v_phone) is null then v_err := array_append(v_err, 'Phone is required for a new client'::text); end if;
    end if;
    if v_key <> 'p:' and v_key = any (v_seen) then v_err := array_append(v_err, 'This client appears more than once in the file'::text);
    elsif v_key <> 'p:' then v_seen := v_seen || v_key; end if;
    -- an email can only belong to one client
    if v_email is not null and v_email is distinct from lower(cur.email) then
      if public.imp_client_email_taken(v_owner, v_email, cur.id) or v_email = any (v_seen_email) then
        v_err := array_append(v_err, ('The email ' || v_email || ' already belongs to another client')::text);
      end if;
    end if;
    if v_email is not null then v_seen_email := v_seen_email || v_email; end if;
    if public.imp_bad(r ->> 'birthday', 'date') then v_err := array_append(v_err, 'Birthday must be a date like 2026-03-14 or 14/03/2026'::text); end if;
    -- changes (balances, loyalty and history are never imported)
    if v_name is not null and v_name is distinct from cur.name then v_set := v_set || jsonb_build_object('name', v_name); v_ch := public.imp_change(v_ch, 'Name', cur.name, v_name); end if;
    if v_phone is not null and (cur.id is null or public.phone_key(v_phone) is distinct from public.phone_key(cur.phone)) then v_set := v_set || jsonb_build_object('phone', v_phone); v_ch := public.imp_change(v_ch, 'Phone', cur.phone, v_phone); end if;
    if v_email is not null and v_email is distinct from lower(cur.email) then v_set := v_set || jsonb_build_object('email', v_email); v_ch := public.imp_change(v_ch, 'Email', cur.email, v_email); end if;
    if public.imp_date(r ->> 'birthday') is not null and public.imp_date(r ->> 'birthday') is distinct from cur.birthday then
      v_set := v_set || jsonb_build_object('birthday', public.imp_date(r ->> 'birthday')); v_ch := public.imp_change(v_ch, 'Birthday', cur.birthday::text, public.imp_date(r ->> 'birthday')::text); end if;
    if public.imp_text(r ->> 'notes') is not null and left(public.imp_text(r ->> 'notes'), 2000) is distinct from cur.notes then
      v_set := v_set || jsonb_build_object('notes', left(public.imp_text(r ->> 'notes'), 2000)); v_ch := public.imp_change(v_ch, 'Notes', cur.notes, left(public.imp_text(r ->> 'notes'), 2000)); end if;
    v_action := case when array_length(v_err, 1) > 0 then 'error' when cur.id is null then 'new' when jsonb_array_length(v_ch) = 0 then 'unchanged' else 'update' end;
    v_plan := v_plan || jsonb_build_object('row', i, 'action', v_action, 'id', cur.id, 'label', coalesce(v_name, cur.name), 'set', v_set, 'changes', v_ch, 'errors', to_jsonb(v_err));
  end loop;

  begin
    for p in select * from jsonb_array_elements(v_plan) loop
      v_row_err := null;
      if p ->> 'action' in ('new', 'update') then
        begin
          if p ->> 'action' = 'new' then
            insert into clients (user_id, name, phone, email, birthday, notes)
            values (v_owner, p -> 'set' ->> 'name', p -> 'set' ->> 'phone', p -> 'set' ->> 'email', (p -> 'set' ->> 'birthday')::date, p -> 'set' ->> 'notes');
          else
            update clients c set
              name = coalesce(p -> 'set' ->> 'name', c.name),
              phone = coalesce(p -> 'set' ->> 'phone', c.phone),
              email = case when p -> 'set' ? 'email' then p -> 'set' ->> 'email' else c.email end,
              birthday = case when p -> 'set' ? 'birthday' then (p -> 'set' ->> 'birthday')::date else c.birthday end,
              notes = case when p -> 'set' ? 'notes' then p -> 'set' ->> 'notes' else c.notes end
             where c.id = (p ->> 'id')::uuid and c.user_id = v_owner;
          end if;
        exception when others then v_row_err := sqlerrm;
        end;
      end if;
      if v_row_err is not null then p := jsonb_set(jsonb_set(p, '{action}', '"error"'), '{errors}', (p -> 'errors') || to_jsonb(v_row_err)); end if;
      if p ->> 'action' = 'error' then v_failed := true; end if;
      v_counts := jsonb_set(v_counts, array[p ->> 'action'], to_jsonb((v_counts ->> (p ->> 'action'))::int + 1));
      v_out := v_out || (p - 'set');
    end loop;
    if not p_commit or v_failed then raise exception 'SF_IMPORT_ROLLBACK'; end if;
    perform public.imp_audit('clients', v_counts);
  exception when raise_exception then
    if sqlerrm <> 'SF_IMPORT_ROLLBACK' then raise; end if;
  end;
  if p_commit and v_failed then raise exception 'IMPORT_HAS_ERRORS'; end if;
  return jsonb_build_object('rows', v_out, 'counts', v_counts, 'committed', p_commit and not v_failed);
end $$;
revoke all on function public.import_clients(jsonb, boolean) from public, anon;
grant execute on function public.import_clients(jsonb, boolean) to authenticated;
