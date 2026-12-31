-- ════════════════════════════════════════════════════════════════════════════
-- 31 Dec 2026 — One phone rule for every country
-- Run AFTER 20261231d_demo_only_access.sql. Safe to run more than once.
--
-- A client is recognised by phone number. The old rule compared the last 10 digits, which only works in
-- countries whose numbers have 10 digits (Pakistan, UK, US, India). In the UAE, Saudi Arabia, Qatar, Australia
-- and others, "050 123 4567" and "+971 50 123 4567" became two clients, with separate wallet and loyalty.
--
--   1. phone_key() now gives the national number: no country code, no leading 0.
--   2. Online booking and reminders use the same rule (they compared raw digits before).
--   3. client_duplicates() / client_merge(): clients that were saved twice are listed on the Clients page and
--      merged by the owner. Nothing is merged automatically, because wallets and points are involved.
--
-- Known limits: the country of a number is not part of its key, so numbers from two countries that share the
-- same national number count as one client (as before). A number typed with its country code but without "+"
-- is recognised from 11 digits up.
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ─── 1. The rule (mirrored in lib/phone.ts — keep both in step) ─────────────────
-- the unique index is rebuilt below; it can't stay while the rule changes underneath it
drop index if exists public.clients_owner_phonekey_unique;

create or replace function public.phone_key(p text)
returns text language plpgsql immutable parallel safe as $$
declare
  -- Arabic and Persian digits count as digits too
  d text := regexp_replace(translate(coalesce(p, ''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g');
  raw text := d;
  n text;
  i int;
begin
  if d = '' then return null; end if;
  -- "+971…" or "00971…": remove the country code
  if (btrim(p) ~ '^\(?\+' and d !~ '^0') or (d ~ '^00[1-9]' and length(d) >= 11) then
    d := regexp_replace(d, '^00', '');
    n := regexp_replace(d, '^(1|7|2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58]|(21[1-8]|2[2-69]\d|3[578]\d|42\d|50\d|59\d|6[789]\d|80\d|85\d|87\d|88\d|9[679]\d))', '');
    if length(n) >= 6 then d := n; end if;
  end if;
  d := regexp_replace(d, '^0+', '');
  -- country code typed without "+": only when the number is too long to be a national one
  for i in 1..8 loop
    exit when length(d) < 11;
    n := regexp_replace(d, '^(1(?=[2-9]\d{9}$)|7(?=[3-9]\d{9}$)|(2[07]|3[0-469]|4[013-9]|5[1-8]|6[0-6]|8[1246]|9[0-58])(?=\d{9,11}$)|(21[1-8]|2[2-69]\d|3[578]\d|42\d|50\d|59\d|6[789]\d|85\d|88\d|9[679]\d)(?=\d{8,10}$))', '');
    if n = d then
      exit when length(d) = 11;
      n := right(d, 11);          -- no national number is longer: keep the last digits
    end if;
    d := regexp_replace(n, '^0+', '');
  end loop;
  if d = '' then return right(raw, 10); end if;   -- "0000000" and similar placeholders
  return d;
end $$;

-- indexes store the result of the rule, so they are rebuilt
reindex index public.idx_appointments_owner_phonekey;
reindex index public.idx_walkins_owner_phonekey;
reindex index public.idx_clients_owner_phonekey;

do $$
declare v int;
begin
  select count(*) into v from (select 1 from public.clients where public.phone_key(phone) is not null
                                group by user_id, public.phone_key(phone) having count(*) > 1) x;
  if v = 0 then
    create unique index clients_owner_phonekey_unique on public.clients (user_id, public.phone_key(phone))
      where public.phone_key(phone) is not null;
  else
    raise notice '% client(s) are saved more than once. Merge them on the Clients page, then run this file again.', v;
  end if;
end $$;

-- ─── 2. Functions that compared raw digits, or relied on '' for "no phone" ──────
do $$
declare r record; v_old text; v_new text;
begin
  for r in select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('booking_create', 'claim_due_reminders', 'complete_sale') loop
    v_old := pg_get_functiondef(r.oid);
    v_new := regexp_replace(v_old,
      'regexp_replace\(coalesce\((\w+\.\w+), ''''\), ''\\D'', '''', ''g''\) = regexp_replace\((?:coalesce\((\w+\.\w+), ''''\)|(v_phone)), ''\\D'', '''', ''g''\)',
      'public.phone_key(\1) = public.phone_key(\2\3)', 'g');
    v_new := replace(v_new, 'public.phone_key(m.client_phone) <> public.phone_key(v_phone)',
                            'public.phone_key(m.client_phone) is distinct from public.phone_key(v_phone)');
    if v_new <> v_old then execute v_new; end if;
  end loop;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname in ('booking_create', 'claim_due_reminders', 'complete_sale')
                and (p.prosrc ~ 'phone, ''''\), ''\\D'', '''', ''g''\) =' or p.prosrc ~ 'phone_key\(m\.client_phone\) <>')) then
    raise exception 'PHONE_RULE_NOT_APPLIED';   -- a function changed shape: stop instead of leaving two rules
  end if;
end $$;

-- ─── 3. Clients saved twice ─────────────────────────────────────────────────────
create or replace function public.client_duplicates()
returns jsonb language sql stable security definer set search_path = public as $$
  with o as (select public.get_effective_owner_id() as id),
  ok as (select (select id from o) is not null and public.has_perm((select id from o), 'clients_delete')
                and (select public.my_branch_ids()) is null as v),
  k as (select c.*, public.phone_key(c.phone) as pk from clients c where c.user_id = (select id from o) and (select v from ok)),
  g as (select pk from k where pk is not null group by pk having count(*) > 1)
  select coalesce(jsonb_agg(x.j order by x.pk), '[]'::jsonb) from (
    select g.pk, jsonb_build_object('key', g.pk, 'clients', (
      select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'phone', k.phone, 'email', k.email, 'birthday', k.birthday,
               'wallet', k.wallet_balance, 'loyalty', k.loyalty_balance, 'created', k.created_at) order by k.created_at)
        from k where k.pk = g.pk)) as j
      from g) x
$$;
revoke all on function public.client_duplicates() from public, anon;
grant execute on function public.client_duplicates() to authenticated;

-- Merge one record into another: money and points are added together, missing details are filled in,
-- wallet history moves across. Visits, memberships and packages follow the phone number by themselves.
create or replace function public.client_merge(p_keep uuid, p_remove uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); a clients%rowtype; b clients%rowtype;
begin
  if v_owner is null or not public.has_perm(v_owner, 'clients_delete') or public.my_branch_ids() is not null then raise exception 'NOT_ALLOWED'; end if;
  if p_keep is null or p_remove is null or p_keep = p_remove then raise exception 'INVALID_MERGE'; end if;
  -- always lock in the same order, so two merges can't block each other
  perform 1 from clients where id in (p_keep, p_remove) and user_id = v_owner order by id for update;
  select * into a from clients where id = p_keep and user_id = v_owner;
  if not found then raise exception 'CLIENT_NOT_FOUND'; end if;
  select * into b from clients where id = p_remove and user_id = v_owner;
  if not found then raise exception 'CLIENT_NOT_FOUND'; end if;
  if public.phone_key(a.phone) is distinct from public.phone_key(b.phone) or public.phone_key(a.phone) is null then raise exception 'DIFFERENT_CLIENTS'; end if;

  if b.wallet_balance > 0 then
    perform public.wallet_post(v_owner, b.id, -b.wallet_balance, 'adjust', null, null, 'Moved to ' || a.name || ' (' || coalesce(a.phone, '') || '): records merged');
    perform public.wallet_post(v_owner, a.id, b.wallet_balance, 'adjust', null, null, 'Moved from ' || b.name || ' (' || coalesce(b.phone, '') || '): records merged');
  end if;
  update wallet_ledger set client_id = a.id where client_id = b.id;

  update clients set
    loyalty_balance = coalesce(a.loyalty_balance, 0) + coalesce(b.loyalty_balance, 0),
    email    = coalesce(nullif(btrim(a.email), ''), b.email),
    birthday = coalesce(a.birthday, b.birthday),
    notes    = case when nullif(btrim(b.notes), '') is null or btrim(b.notes) = btrim(coalesce(a.notes, '')) then a.notes
                    else concat_ws(E'\n', nullif(btrim(a.notes), ''), btrim(b.notes)) end,
    branch_ids = (select array_agg(distinct x) from unnest(coalesce(a.branch_ids, '{}') || coalesce(b.branch_ids, '{}')) x)
   where id = a.id;
  update clients set loyalty_balance = 0 where id = b.id;
  delete from clients where id = b.id;

  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'clients_merged', 'client', a.id::text,
          jsonb_build_object('kept', a.name, 'kept_phone', a.phone, 'removed', b.name, 'removed_phone', b.phone,
                             'wallet_moved', b.wallet_balance, 'loyalty_moved', b.loyalty_balance));
  return (select jsonb_build_object('id', c.id, 'wallet', c.wallet_balance, 'loyalty', c.loyalty_balance) from clients c where c.id = a.id);
end $$;
revoke all on function public.client_merge(uuid, uuid) from public, anon;
grant execute on function public.client_merge(uuid, uuid) to authenticated;

commit;
