-- ============================================================================
-- 22 Dec 2026 — plan limits, inventory units, memberships at checkout, permissions
-- Safe to run more than once. Run after 20261221_imports_tax_notices.sql.
-- ============================================================================

-- ============================================================================
-- 1. PLAN LIMITS — airtight staff and location limits
--    • a per-salon lock, so two saves at the same moment can't both pass the check
--    • clearer message; same rule everywhere (manual add, edit, reactivate, import, onboarding)
--    • imports can save the rows that fit and refuse the rest (p_skip_errors)
-- ============================================================================
create or replace function public.enforce_staff_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_limit int;
  v_count int;
begin
  if public.is_service_role() then return new; end if;
  -- counts only active staff who take appointments (front desk / admin / inactive are free)
  if not coalesce(new.is_active, true) or not coalesce(new.provides_services, true) then return new; end if;
  if tg_op = 'UPDATE' and coalesce(old.is_active, true) and coalesce(old.provides_services, true) and old.user_id = new.user_id then return new; end if;
  select max_staff into v_limit from public.profiles where id = new.user_id;
  if v_limit is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('sf_staff_limit:' || new.user_id::text, 0));
  select count(*) into v_count from public.staff
   where user_id = new.user_id and is_active and provides_services and id <> new.id;
  if v_count >= v_limit then
    raise exception 'Over your plan’s limit of % staff who take appointments. Turn off “Takes appointments” for front desk staff, or add staff in Plan & billing.', v_limit
      using errcode = 'P0001', hint = 'STAFF_LIMIT';
  end if;
  return new;
end $$;
drop trigger if exists trg_enforce_staff_limit on public.staff;
create trigger trg_enforce_staff_limit
  before insert or update of is_active, provides_services, user_id on public.staff
  for each row execute function public.enforce_staff_limit();

create or replace function public.enforce_branch_limit()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_limit int;
  v_count int;
begin
  if public.is_service_role() then return new; end if;
  if tg_op = 'UPDATE' and old.user_id = new.user_id then return new; end if;
  select max_branches into v_limit from public.profiles where id = new.user_id;
  if v_limit is null then return new; end if;
  perform pg_advisory_xact_lock(hashtextextended('sf_branch_limit:' || new.user_id::text, 0));
  select count(*) into v_count from public.branches where user_id = new.user_id and id <> new.id;
  if v_count >= v_limit then
    raise exception 'Your plan allows % location(s). Upgrade your plan to add more.', v_limit
      using errcode = 'P0001', hint = 'BRANCH_LIMIT';
  end if;
  return new;
end $$;
drop trigger if exists trg_enforce_branch_limit on public.branches;
create trigger trg_enforce_branch_limit
  before insert or update of user_id on public.branches
  for each row execute function public.enforce_branch_limit();

-- the salon's own numbers for the Staff page ("8 of 10 who take appointments · 3 front desk")
create or replace function public.staff_limit_status()
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'limit', p.max_staff,
    'counted', (select count(*) from staff s where s.user_id = p.id and s.is_active and s.provides_services),
    'front_desk', (select count(*) from staff s where s.user_id = p.id and s.is_active and not s.provides_services),
    'inactive', (select count(*) from staff s where s.user_id = p.id and not s.is_active))
  from profiles p where p.id = public.get_effective_owner_id()
$$;
revoke all on function public.staff_limit_status() from public, anon;
grant execute on function public.staff_limit_status() to authenticated;

drop function if exists public.import_services(jsonb, boolean);
create or replace function public.import_services(p_rows jsonb, p_commit boolean default false, p_skip_errors boolean default false)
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
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'services_manage')) then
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
    if not p_commit or (v_failed and not p_skip_errors) then raise exception 'SF_IMPORT_ROLLBACK'; end if;
    perform public.imp_audit('services', v_counts);
  exception when raise_exception then
    if sqlerrm <> 'SF_IMPORT_ROLLBACK' then raise; end if;
  end;
  if p_commit and v_failed and not p_skip_errors then raise exception 'IMPORT_HAS_ERRORS'; end if;
  return jsonb_build_object('rows', v_out, 'counts', v_counts, 'committed', p_commit and (not v_failed or p_skip_errors), 'skipped', case when p_commit and p_skip_errors then (v_counts ->> 'error')::int else 0 end, 'new_categories', to_jsonb(v_new_cats));
end $$;
revoke all on function public.import_services(jsonb, boolean, boolean) from public, anon;
grant execute on function public.import_services(jsonb, boolean, boolean) to authenticated;

drop function if exists public.import_staff(jsonb, boolean);
create or replace function public.import_staff(p_rows jsonb, p_commit boolean default false, p_skip_errors boolean default false)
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
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'staff_manage')) then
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
    if not p_commit or (v_failed and not p_skip_errors) then raise exception 'SF_IMPORT_ROLLBACK'; end if;
    perform public.imp_audit('staff', v_counts);
  exception when raise_exception then
    if sqlerrm <> 'SF_IMPORT_ROLLBACK' then raise; end if;
  end;
  if p_commit and v_failed and not p_skip_errors then raise exception 'IMPORT_HAS_ERRORS'; end if;
  return jsonb_build_object('rows', v_out, 'counts', v_counts, 'committed', p_commit and (not v_failed or p_skip_errors), 'skipped', case when p_commit and p_skip_errors then (v_counts ->> 'error')::int else 0 end);
end $$;
revoke all on function public.import_staff(jsonb, boolean, boolean) from public, anon;
grant execute on function public.import_staff(jsonb, boolean, boolean) to authenticated;

drop function if exists public.import_clients(jsonb, boolean);
create or replace function public.import_clients(p_rows jsonb, p_commit boolean default false, p_skip_errors boolean default false)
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
  if v_owner is null or (auth.uid() <> v_owner and not public.member_can(v_owner, 'clients_edit')) then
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
    if not p_commit or (v_failed and not p_skip_errors) then raise exception 'SF_IMPORT_ROLLBACK'; end if;
    perform public.imp_audit('clients', v_counts);
  exception when raise_exception then
    if sqlerrm <> 'SF_IMPORT_ROLLBACK' then raise; end if;
  end;
  if p_commit and v_failed and not p_skip_errors then raise exception 'IMPORT_HAS_ERRORS'; end if;
  return jsonb_build_object('rows', v_out, 'counts', v_counts, 'committed', p_commit and (not v_failed or p_skip_errors), 'skipped', case when p_commit and p_skip_errors then (v_counts ->> 'error')::int else 0 end);
end $$;
revoke all on function public.import_clients(jsonb, boolean, boolean) from public, anon;
grant execute on function public.import_clients(jsonb, boolean, boolean) to authenticated;
-- ============================================================================
-- 2. MEMBERSHIPS & PACKAGES AT CHECKOUT
--    Sold through the normal checkout like gift cards: price from the catalogue, tax at the service
--    rate charged once at the sale; services used from them later are free on the bill and carry no
--    tax (no double tax). The money counts as a sale when sold (prepaid-credit plans stay on Memberships).
--    Redeeming now checks the package/membership belongs to this client, is active and not expired.
-- ============================================================================
alter table public.membership_transactions add column if not exists transaction_id uuid references public.pos_transactions(id) on delete set null;
alter table public.membership_transactions add column if not exists branch_id uuid references public.branches(id) on delete set null;
alter table public.membership_transactions add column if not exists sale_tax numeric(12,2) not null default 0;
alter table public.membership_transactions add column if not exists tax_rate numeric(6,3);
create index if not exists idx_membership_tx_transaction on public.membership_transactions (transaction_id) where transaction_id is not null;

alter table public.pos_transactions drop constraint if exists pos_transactions_kind_check;
alter table public.pos_transactions add constraint pos_transactions_kind_check
  check (kind in ('sale', 'gift_card_sale', 'package_sale', 'refund', 'wallet_topup'));

CREATE OR REPLACE FUNCTION public.complete_sale(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_branch uuid := nullif(p ->> 'branch_id', '')::uuid;
  v_staff uuid := nullif(p ->> 'staff_id', '')::uuid;
  v_appt uuid := nullif(p ->> 'appointment_id', '')::uuid;
  v_phone text := nullif(btrim(coalesce(p ->> 'client_phone', '')), '');
  v_name text := nullif(btrim(coalesce(p ->> 'client_name', '')), '');
  v_email text := nullif(lower(btrim(coalesce(p ->> 'client_email', ''))), '');
  v_has_sale boolean := jsonb_array_length(coalesce(p -> 'services', '[]')) > 0
                        or jsonb_array_length(coalesce(p -> 'products', '[]')) > 0
                        or nullif(p ->> 'deal_id', '') is not null;
  v_subtotal numeric := round(coalesce((p ->> 'subtotal')::numeric, 0), 2);
  v_discount numeric := round(coalesce((p ->> 'discount_amount')::numeric, 0), 2);
  v_loyalty numeric := round(coalesce((p ->> 'loyalty_redeemed')::numeric, 0), 2);
  v_earned numeric := round(coalesce((p ->> 'loyalty_earned')::numeric, 0), 2);
  v_tax numeric := round(coalesce((p ->> 'tax_amount')::numeric, 0), 2);
  v_total numeric := round(coalesce((p ->> 'total')::numeric, 0), 2);
  v_tip numeric := round(coalesce((p ->> 'tip_amount')::numeric, 0), 2);
  v_gift numeric := round(coalesce((p -> 'gift_card' ->> 'amount')::numeric, 0), 2);
  v_balance_use numeric := round(coalesce((p -> 'balance_use' ->> 'amount')::numeric, 0), 2);
  v_tendered numeric := round(nullif(p ->> 'tendered', '')::numeric, 2);
  v_cards_total numeric := 0;
  v_paid numeric := 0;
  v_due numeric;
  v_cash numeric := 0;
  v_change numeric := 0;
  v_method text;
  v_wallet numeric := 0;
  v_cash_method text;
  v_keep_change boolean := coalesce((p ->> 'change_to_wallet')::boolean, false);
  v_kept numeric := 0;
  v_wallet_after numeric;
  v_tx2 uuid;
  v_split jsonb;
  v_client_id uuid;
  v_client_balance numeric := 0;
  v_walk uuid;
  v_tx uuid;
  v_inv bigint;
  v_gtx uuid;
  v_card public.gift_cards;
  v_cards jsonb := '[]'::jsonb;
  v_loyalty_on boolean;
  x jsonb;
  v_tmp_name text;
  v_tmp_phone text;
  m record;
  v_remaining jsonb;
  v_n int;
  v_pkgs jsonb := '[]'::jsonb;        -- packages / memberships bought in this order (checked)
  v_pkgs_out jsonb := '[]'::jsonb;
  v_pkgs_total numeric := 0;
  v_svc_rate numeric;
  v_price numeric;
  v_ptax numeric;
  v_pname text;
  v_ptype text;
  v_pincl jsonb;
  v_pdays int;
  v_period text;
  v_today date;
  v_new_id uuid;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  -- taking payments needs Checkout access (the database refuses direct calls from other roles)
  if auth.uid() is not null and auth.uid() <> v_owner and not public.is_service_role() and not public.member_can(v_owner, 'walkin') then raise exception 'NOT_ALLOWED'; end if;
  perform set_config('snipforce.complete_sale', '1', true);   -- this transaction writes its own till records
  v_branch := public.resolve_branch(v_owner, v_branch);   -- the only possible location, when none was chosen
  if v_branch is null and not public.can_access_branch(v_branch) then raise exception 'CHOOSE_LOCATION'; end if;
  if not public.can_access_branch(v_branch) then raise exception 'NOT_ALLOWED'; end if;
  if v_branch is not null and not exists (select 1 from branches b where b.id = v_branch and b.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_staff is not null and not exists (select 1 from staff s where s.id = v_staff and s.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_appt is not null and not exists (select 1 from appointments a where a.id = v_appt and a.user_id = v_owner) then raise exception 'INVALID_REFERENCE'; end if;
  if v_has_sale and v_staff is null then raise exception 'STAFF_REQUIRED'; end if;
  if not v_has_sale and jsonb_array_length(coalesce(p -> 'new_cards', '[]')) = 0 and jsonb_array_length(coalesce(p -> 'new_packages', '[]')) = 0 then raise exception 'EMPTY_ORDER'; end if;
  if least(v_subtotal, v_discount, v_loyalty, v_earned, v_tax, v_total, v_tip, v_gift, v_balance_use) < 0 then raise exception 'INVALID_AMOUNT'; end if;
  if v_discount > v_subtotal or v_gift > v_total then raise exception 'INVALID_AMOUNT'; end if;
  if v_tip > 0 and not public.salon_feature(v_owner, 'tips') then raise exception 'TIPS_OFF'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'INVALID_EMAIL'; end if;

  for x in select * from jsonb_array_elements(coalesce(p -> 'new_cards', '[]')) loop
    v_cards_total := v_cards_total + round(coalesce((x ->> 'amount')::numeric, 0) + coalesce((x ->> 'tax')::numeric, 0), 2);
  end loop;
  -- packages and memberships bought in this order: price from the catalogue, tax at today's service rate
  if jsonb_array_length(coalesce(p -> 'new_packages', '[]')) > 0 then
    if jsonb_array_length(p -> 'new_packages') > 10 then raise exception 'INVALID_AMOUNT'; end if;
    if v_phone is null then raise exception 'PACKAGE_NEEDS_CLIENT'; end if;
    v_svc_rate := coalesce((public.tax_rates(v_owner) ->> 'service')::numeric, 0);
    for x in select * from jsonb_array_elements(p -> 'new_packages') loop
      v_price := null;
      if x ->> 'kind' = 'package' then
        select pk.price, pk.name into v_price, v_pname from packages pk
         where pk.id = nullif(x ->> 'id', '')::uuid and pk.owner_id = v_owner and coalesce(pk.is_active, true);
      elsif x ->> 'kind' = 'membership' then
        select pl.price, pl.name, pl.type into v_price, v_pname, v_ptype from membership_plans pl
         where pl.id = nullif(x ->> 'id', '')::uuid and pl.owner_id = v_owner and coalesce(pl.is_active, true);
        if v_ptype = 'balance_based' then raise exception 'PREPAID_PLAN_NOT_AT_CHECKOUT'; end if;
      end if;
      if v_price is null then raise exception 'PACKAGE_NOT_FOUND'; end if;
      v_ptax := round(coalesce(v_price, 0) * v_svc_rate / 100, 2);
      -- what the till showed must match today's price and tax (settings changed while the order was open)
      if x ? 'price' and abs(round((x ->> 'price')::numeric, 2) - v_price) > 0.009 then raise exception 'PACKAGE_PRICE_CHANGED'; end if;
      if x ? 'tax' and abs(round((x ->> 'tax')::numeric, 2) - v_ptax) > 0.009 then raise exception 'TAX_SETTINGS_CHANGED'; end if;
      v_pkgs := v_pkgs || jsonb_build_object('kind', x ->> 'kind', 'id', x ->> 'id', 'name', v_pname, 'price', v_price, 'tax', v_ptax, 'rate', v_svc_rate);
      v_pkgs_total := v_pkgs_total + v_price + v_ptax;
    end loop;
  end if;
  v_due := round(case when v_has_sale then v_total - v_gift + v_tip else 0 end + v_cards_total + v_pkgs_total, 2);

  -- payments must add up to what is due; several methods allowed (split payment), each method once
  if jsonb_array_length(coalesce(p -> 'payments', '[]')) > 6 then raise exception 'INVALID_PAYMENT'; end if;
  if (select count(*) <> count(distinct e ->> 'method') from jsonb_array_elements(coalesce(p -> 'payments', '[]')) e) then raise exception 'INVALID_PAYMENT'; end if;
  for x in select * from jsonb_array_elements(coalesce(p -> 'payments', '[]')) loop
    if coalesce(x ->> 'method', '') !~ '^[a-z0-9_]{2,40}$' or x ->> 'method' in ('gift_card', 'split') then raise exception 'INVALID_PAYMENT'; end if;
    if coalesce((x ->> 'amount')::numeric, -1) < 0 then raise exception 'INVALID_PAYMENT'; end if;
    v_paid := v_paid + round((x ->> 'amount')::numeric, 2);
    if public.payment_method_type(v_owner, x ->> 'method') = 'cash' then
      v_cash := v_cash + round((x ->> 'amount')::numeric, 2);
      if round((x ->> 'amount')::numeric, 2) > 0 then v_cash_method := coalesce(v_cash_method, x ->> 'method'); end if;
    end if;
    if x ->> 'method' = 'wallet' then v_wallet := v_wallet + round((x ->> 'amount')::numeric, 2); end if;
  end loop;
  -- wallet: needs a client (by phone) and the Wallet feature; change can go into the wallet instead of being handed back
  if (v_wallet > 0 or v_keep_change) and v_phone is null then raise exception 'WALLET_NEEDS_CLIENT'; end if;
  if (v_wallet > 0 or v_keep_change) and not public.salon_feature(v_owner, 'wallet') then raise exception 'WALLET_OFF'; end if;
  if abs(v_paid - v_due) > 0.009 then raise exception 'PAYMENT_MISMATCH'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('method', e ->> 'method', 'amount', round((e ->> 'amount')::numeric, 2))), '[]'::jsonb)
    into v_split from jsonb_array_elements(coalesce(p -> 'payments', '[]')) e where round((e ->> 'amount')::numeric, 2) > 0;
  v_method := case when v_due = 0 and v_gift > 0 then 'gift_card'
                   when jsonb_array_length(v_split) > 1 then 'split'
                   else coalesce(v_split -> 0 ->> 'method', p -> 'payments' -> 0 ->> 'method', 'cash') end;
  if jsonb_array_length(v_split) < 2 then v_split := null; end if;
  if v_tendered is not null then
    if v_tendered < v_cash then raise exception 'TENDERED_TOO_LOW'; end if;
    v_change := round(v_tendered - v_cash, 2);
  end if;

  -- client: canonical record by phone (created when new)
  if v_phone is not null then
    select c.id, c.phone, c.name, coalesce(c.loyalty_balance, 0) into v_client_id, v_tmp_phone, v_tmp_name, v_client_balance
      from clients c where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(v_phone)
     order by c.created_at limit 1 for update;
    if v_client_id is null then
      insert into clients (user_id, phone, name, email) values (v_owner, v_phone, coalesce(v_name, v_phone), v_email)
      on conflict (user_id, phone) do nothing;
      select c.id, c.phone, c.name, coalesce(c.loyalty_balance, 0) into v_client_id, v_tmp_phone, v_tmp_name, v_client_balance
        from clients c where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(v_phone)
       order by c.created_at limit 1 for update;
    elsif v_email is not null then
      update clients set email = v_email where id = v_client_id and email is null;
    end if;
    v_phone := coalesce(v_tmp_phone, v_phone);
    v_name := coalesce(v_tmp_name, v_name, v_phone);
  end if;

  v_inv := public.next_invoice_no(v_owner);
  insert into pos_transactions (owner_id, branch_id, invoice_no, kind, client_name, client_phone, amount, tendered, change_given, created_by)
  values (v_owner, v_branch, v_inv, case when v_has_sale then 'sale' when jsonb_array_length(v_pkgs) > 0 then 'package_sale' else 'gift_card_sale' end, v_name, v_phone, v_due, v_tendered, v_change, auth.uid())
  returning id into v_tx;

  if v_has_sale then
    insert into walk_ins (user_id, client_name, client_phone, service_id, staff_id, branch_id, payment_method, subtotal, service_total, product_total,
                          discount_type, discount_value, discount_amount, discount_reason, loyalty_redeemed, deal_id, tax_amount, total, payment_status,
                          notes, appointment_id, tip_amount, gift_card_amount, payment_split)
    values (v_owner, v_name, v_phone, nullif(p -> 'services' -> 0 ->> 'service_id', '')::uuid, v_staff, v_branch, v_method,
            v_subtotal, round(coalesce((p ->> 'service_total')::numeric, 0), 2), round(coalesce((p ->> 'product_total')::numeric, 0), 2),
            nullif(p ->> 'discount_type', ''), coalesce((p ->> 'discount_value')::numeric, 0), v_discount, nullif(p ->> 'discount_reason', ''),
            v_loyalty, nullif(p ->> 'deal_id', '')::uuid, v_tax, v_total, 'paid', nullif(left(btrim(coalesce(p ->> 'notes', '')), 1000), ''),
            v_appt, v_tip, v_gift, v_split)
    returning id into v_walk;
    update pos_transactions set walk_in_id = v_walk where id = v_tx;

    insert into walk_in_services (walk_in_id, service_id, user_id, price, options)
    select v_walk, (s ->> 'service_id')::uuid, v_owner, (s ->> 'price')::numeric, case when jsonb_typeof(s -> 'options') = 'array' then s -> 'options' end
      from jsonb_array_elements(coalesce(p -> 'services', '[]')) s
     where exists (select 1 from services sv where sv.id = (s ->> 'service_id')::uuid and sv.user_id = v_owner);
    get diagnostics v_n = row_count;
    if v_n <> jsonb_array_length(coalesce(p -> 'services', '[]')) then raise exception 'INVALID_SERVICE'; end if;

    -- product lines (the stock trigger takes them out of inventory)
    insert into walk_in_products (user_id, walk_in_id, item_id, name, quantity, unit_price, total)
    select v_owner, v_walk, nullif(x2 ->> 'item_id', '')::uuid, left(coalesce(x2 ->> 'name', 'Product'), 200),
           (x2 ->> 'quantity')::numeric, round((x2 ->> 'unit_price')::numeric, 2),
           round((x2 ->> 'unit_price')::numeric * (x2 ->> 'quantity')::numeric, 2)
      from jsonb_array_elements(coalesce(p -> 'products', '[]')) x2;
    if exists (select 1 from jsonb_array_elements(coalesce(p -> 'products', '[]')) x2
                where coalesce((x2 ->> 'quantity')::numeric, 0) <= 0 or coalesce((x2 ->> 'unit_price')::numeric, -1) < 0
                   or (nullif(x2 ->> 'item_id', '') is not null
                       and not exists (select 1 from inventory_items i where i.id = (x2 ->> 'item_id')::uuid and i.user_id = v_owner))) then
      raise exception 'INVALID_PRODUCT';
    end if;

    if v_tip > 0 and v_staff is not null then
      insert into walk_in_tips (walk_in_id, owner_id, staff_id, amount) values (v_walk, v_owner, v_staff, v_tip);
    end if;

    -- loyalty: points can't go below zero
    select coalesce(loyalty_enabled, false) into v_loyalty_on from profiles where id = v_owner;
    if (v_loyalty > 0 or v_earned > 0) and v_client_id is null then raise exception 'CLIENT_REQUIRED'; end if;
    if v_loyalty > 0 then
      if not v_loyalty_on then raise exception 'LOYALTY_OFF'; end if;
      if v_client_balance < v_loyalty then raise exception 'LOYALTY_INSUFFICIENT'; end if;
    end if;
    if v_client_id is not null and v_loyalty_on and (v_loyalty > 0 or v_earned > 0) then
      update clients set loyalty_balance = round(coalesce(loyalty_balance, 0) - v_loyalty + v_earned, 2) where id = v_client_id;
      if v_loyalty > 0 then
        insert into loyalty_transactions (user_id, client_phone, client_name, transaction_type, amount, reference_id, reference_type)
        values (v_owner, v_phone, v_name, 'redeemed', v_loyalty, v_walk, 'walk_in');
      end if;
      if v_earned > 0 then
        insert into loyalty_transactions (user_id, client_phone, client_name, transaction_type, amount, reference_id, reference_type)
        values (v_owner, v_phone, v_name, 'earned', v_earned, v_walk, 'walk_in');
      end if;
    end if;

    -- membership services used
    for x in select * from jsonb_array_elements(coalesce(p -> 'membership_redemptions', '[]')) loop
      select * into m from client_memberships where id = (x ->> 'membership_id')::uuid and owner_id = v_owner and status = 'active' for update;
      if m.id is null then raise exception 'MEMBERSHIP_NOT_FOUND'; end if;
      if m.client_phone is not null and (v_phone is null or public.phone_key(m.client_phone) <> public.phone_key(v_phone)) then raise exception 'MEMBERSHIP_OTHER_CLIENT'; end if;
      if coalesce((m.services_remaining ->> (x ->> 'service_id'))::numeric, 0) < 1 then raise exception 'MEMBERSHIP_USED_UP'; end if;
      v_remaining := jsonb_set(m.services_remaining, array[x ->> 'service_id'], to_jsonb((m.services_remaining ->> (x ->> 'service_id'))::numeric - 1));
      update client_memberships set services_remaining = v_remaining,
             status = case when not exists (select 1 from jsonb_each_text(v_remaining) e where e.value::numeric > 0) then 'expired' else status end
       where id = m.id;
      insert into membership_transactions (owner_id, membership_id, type, amount, description)
      values (v_owner, m.id, 'service_redemption', coalesce((x ->> 'amount')::numeric, 0),
              'Service redeemed at walk-in: ' || left(coalesce(x ->> 'service_name', 'Service'), 120));
    end loop;
    -- package services used
    for x in select * from jsonb_array_elements(coalesce(p -> 'package_redemptions', '[]')) loop
      select * into m from client_packages where id = (x ->> 'client_package_id')::uuid and owner_id = v_owner for update;
      if m.id is null then raise exception 'PACKAGE_NOT_FOUND'; end if;
      if coalesce(m.status, 'active') <> 'active' then raise exception 'PACKAGE_NOT_ACTIVE'; end if;
      if m.expiry_date is not null and m.expiry_date < (now() at time zone coalesce((select salon_timezone from profiles where id = v_owner), 'UTC'))::date then raise exception 'PACKAGE_EXPIRED'; end if;
      if m.client_phone is not null and (v_phone is null or public.phone_key(m.client_phone) <> public.phone_key(v_phone)) then raise exception 'PACKAGE_OTHER_CLIENT'; end if;
      if coalesce((m.services_remaining ->> (x ->> 'service_id'))::numeric, 0) < 1 then raise exception 'PACKAGE_USED_UP'; end if;
      v_remaining := jsonb_set(m.services_remaining, array[x ->> 'service_id'], to_jsonb((m.services_remaining ->> (x ->> 'service_id'))::numeric - 1));
      update client_packages set services_remaining = v_remaining,
             status = case when not exists (select 1 from jsonb_each_text(v_remaining) e where e.value::numeric > 0) then 'used' else status end
       where id = m.id;
    end loop;
    -- prepaid membership balance (locked, can't go below zero)
    if v_balance_use > 0 then
      select * into m from client_memberships where id = (p -> 'balance_use' ->> 'membership_id')::uuid and owner_id = v_owner for update;
      if m.id is null then raise exception 'MEMBERSHIP_NOT_FOUND'; end if;
      if coalesce(m.balance, 0) < v_balance_use then raise exception 'BALANCE_INSUFFICIENT'; end if;
      update client_memberships set balance = round(balance - v_balance_use, 2) where id = m.id;
      insert into membership_transactions (owner_id, membership_id, type, amount, description)
      values (v_owner, m.id, 'balance_credit', v_balance_use, 'Balance used for walk-in payment');
    end if;

    -- gift card part of the bill
    if v_gift > 0 then
      v_gtx := public.gift_card_redeem(p -> 'gift_card' ->> 'code', v_gift);
      update gift_card_transactions set walk_in_id = v_walk where id = v_gtx;
      insert into pos_payments (owner_id, transaction_id, method, method_type, amount) values (v_owner, v_tx, 'gift_card', 'gift_card', v_gift);
    end if;

    if v_appt is not null then
      update appointments set status = 'completed' where id = v_appt;
    end if;
  end if;

  -- gift cards bought in this order
  for x in select * from jsonb_array_elements(coalesce(p -> 'new_cards', '[]')) loop
    v_card := public.gift_card_issue(
      (x ->> 'amount')::numeric, nullif(x ->> 'code', ''), v_method,
      coalesce(nullif(x ->> 'buyer_name', ''), v_name), coalesce(nullif(x ->> 'buyer_phone', ''), v_phone),
      nullif(x ->> 'recipient_name', ''), null, nullif(x ->> 'note', ''), nullif(x ->> 'expires', '')::date, v_branch,
      v_walk, coalesce((x ->> 'tax')::numeric, 0));
    update gift_cards set transaction_id = v_tx where id = v_card.id;
    v_cards := v_cards || jsonb_build_object('code', v_card.code, 'amount', v_card.initial_amount, 'tax', v_card.sale_tax);
  end loop;

  -- packages and memberships bought in this order: start them for this client
  v_today := (now() at time zone coalesce((select salon_timezone from profiles where id = v_owner), 'UTC'))::date;
  for x in select * from jsonb_array_elements(v_pkgs) loop
    if x ->> 'kind' = 'package' then
      select coalesce(pk.services_included, '[]'::jsonb), coalesce(pk.validity_days, 0) into v_pincl, v_pdays from packages pk where pk.id = (x ->> 'id')::uuid;
      insert into client_packages (owner_id, client_phone, client_name, package_id, purchase_date, expiry_date, services_remaining, status, amount_paid)
      values (v_owner, v_phone, v_name, (x ->> 'id')::uuid, v_today, case when v_pdays > 0 then v_today + v_pdays end,
              coalesce((select jsonb_object_agg(e ->> 'service_id', coalesce((e ->> 'quantity')::numeric, 1)) from jsonb_array_elements(v_pincl) e where e ->> 'service_id' is not null), '{}'::jsonb),
              'active', (x ->> 'price')::numeric)
      returning id into v_new_id;
      insert into membership_transactions (owner_id, client_package_id, type, amount, description, transaction_id, branch_id, sale_tax, tax_rate)
      values (v_owner, v_new_id, 'payment', (x ->> 'price')::numeric, 'Package sold: ' || (x ->> 'name') || ' (INV-' || lpad(v_inv::text, 6, '0') || ')',
              v_tx, v_branch, (x ->> 'tax')::numeric, (x ->> 'rate')::numeric);
    else
      select coalesce(pl.services_included, '[]'::jsonb), pl.type, pl.billing_period into v_pincl, v_ptype, v_period from membership_plans pl where pl.id = (x ->> 'id')::uuid;
      insert into client_memberships (owner_id, client_phone, client_name, plan_id, status, start_date, next_billing_date, balance, services_remaining)
      values (v_owner, v_phone, v_name, (x ->> 'id')::uuid, 'active', v_today,
              (v_today + case v_period when 'quarterly' then interval '3 months' when 'yearly' then interval '1 year' else interval '1 month' end)::date, 0,
              case when v_ptype = 'service_based' then coalesce((select jsonb_object_agg(e ->> 'service_id', coalesce((e ->> 'quantity_per_period')::numeric, 1)) from jsonb_array_elements(v_pincl) e where e ->> 'service_id' is not null), '{}'::jsonb) else '{}'::jsonb end)
      returning id into v_new_id;
      insert into membership_transactions (owner_id, membership_id, type, amount, description, transaction_id, branch_id, sale_tax, tax_rate)
      values (v_owner, v_new_id, 'payment', (x ->> 'price')::numeric, 'Membership started: ' || (x ->> 'name') || ' (INV-' || lpad(v_inv::text, 6, '0') || ')',
              v_tx, v_branch, (x ->> 'tax')::numeric, (x ->> 'rate')::numeric);
    end if;
    v_pkgs_out := v_pkgs_out || (x || jsonb_build_object('client_item_id', v_new_id));
  end loop;

  for x in select * from jsonb_array_elements(coalesce(p -> 'payments', '[]')) loop
    if round((x ->> 'amount')::numeric, 2) > 0 then
      insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
      values (v_owner, v_tx, x ->> 'method', public.payment_method_type(v_owner, x ->> 'method'), round((x ->> 'amount')::numeric, 2));
    end if;
  end loop;

  -- pay from the client's wallet (locked; can't go below zero)
  if v_wallet > 0 then
    v_wallet_after := public.wallet_post(v_owner, v_client_id, -v_wallet, 'spend', v_tx, v_walk, 'Paid INV-' || lpad(v_inv::text, 6, '0'));
  end if;
  -- change kept in the wallet: the cash stays in the drawer as a wallet top-up of its own
  if v_keep_change and v_change > 0 then
    v_kept := v_change;
    insert into pos_transactions (owner_id, branch_id, invoice_no, kind, client_name, client_phone, amount, created_by, related_tx)
    values (v_owner, v_branch, public.next_invoice_no(v_owner), 'wallet_topup', v_name, v_phone, v_kept, auth.uid(), v_tx)
    returning id into v_tx2;
    insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
    values (v_owner, v_tx2, coalesce(v_cash_method, 'cash'), 'cash', v_kept);
    v_wallet_after := public.wallet_post(v_owner, v_client_id, v_kept, 'change', v_tx2, v_walk, 'Change from INV-' || lpad(v_inv::text, 6, '0'));
    update pos_transactions set change_given = 0 where id = v_tx;
    v_change := 0;
  end if;

  insert into notifications (user_id, type, title, message, link)
  values (v_owner, 'payment_received', 'Payment Received',
          coalesce(v_name, 'Walk-in client') || ' paid ' || to_char(v_due, 'FM999999990.00') || ' (' || case when v_method = 'split' then 'split payment' else v_method end || ')'
          || case when v_gift > 0 and v_method <> 'gift_card' then ' + gift card' else '' end
          || ' · INV-' || lpad(v_inv::text, 6, '0'), '/walkin');
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'payment_walkin', case when v_has_sale then 'walk_in' when jsonb_array_length(v_pkgs) > 0 then 'package' else 'gift_card' end, coalesce(v_walk, v_tx)::text,
          jsonb_build_object('invoice', v_inv, 'amount', v_due, 'payment', v_method, 'tip', v_tip, 'gift_card', v_gift, 'cards_sold', v_cards_total, 'packages_sold', v_pkgs_total));

  return jsonb_build_object('transaction_id', v_tx, 'invoice_no', v_inv, 'walk_in_id', v_walk, 'payment_method', v_method, 'payments', coalesce(v_split, '[]'::jsonb),
                            'client_name', v_name, 'client_phone', v_phone,
                            'amount', v_due, 'change', v_change, 'change_to_wallet', v_kept, 'wallet_balance', v_wallet_after, 'cards', v_cards, 'packages', v_pkgs_out,
                            'created_at', (select created_at from pos_transactions where id = v_tx));
end;
$function$;
CREATE OR REPLACE FUNCTION public.orders_list(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid, p_staff uuid DEFAULT NULL::uuid, p_service uuid DEFAULT NULL::uuid, p_method text DEFAULT NULL::text, p_status text DEFAULT NULL::text, p_q text DEFAULT NULL::text, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_q text := nullif(btrim(coalesce(p_q, '')), '');
  v_inv bigint;
  r jsonb;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'orders')) then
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
     where t.owner_id = v_owner and t.kind in ('sale', 'gift_card_sale', 'package_sale', 'wallet_topup')
       and public.can_access_branch(t.branch_id)
       and (t.created_at at time zone v_tz)::date between p_from and p_to
       and (p_branch is null or t.branch_id = p_branch)
       and (p_staff is null or w.staff_id = p_staff)
       and (p_service is null or exists (select 1 from walk_in_services s where s.walk_in_id = w.id and s.service_id = p_service))
       and (p_method is null or exists (select 1 from pos_payments pp where pp.transaction_id = t.id and pp.method = p_method))
       and (p_status is null
            or (p_status = 'refunded' and w.payment_status = 'refunded')
            or (p_status = 'paid' and t.kind = 'sale' and coalesce(w.payment_status, 'paid') = 'paid')
            or (p_status = 'gift_card_sale' and t.kind = 'gift_card_sale')
            or (p_status = 'package_sale' and t.kind = 'package_sale')
            or (p_status = 'wallet_topup' and t.kind = 'wallet_topup'))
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
                    select 'Gift card ' || g.code from gift_cards g where g.transaction_id = p.id
                    union all
                    select case when p.related_tx is null then 'Wallet top-up' else 'Change added to wallet' end where p.kind = 'wallet_topup') x), ''),
        'total', coalesce(p.sale_total, 0), 'tax', coalesce(p.tax_amount, 0), 'discount', coalesce(p.discount_amount, 0) + coalesce(p.loyalty_redeemed, 0),
        'tip', coalesce(p.tip_amount, 0), 'gift_card', coalesce(p.gift_card_amount, 0), 'amount', p.amount,
        'methods', (select coalesce(jsonb_agg(jsonb_build_object('method', pp.method, 'amount', pp.amount) order by pp.method), '[]'::jsonb) from pos_payments pp where pp.transaction_id = p.id),
        'status', case when p.kind = 'gift_card_sale' then 'gift_card_sale' when p.kind = 'package_sale' then 'package_sale' when p.kind = 'wallet_topup' then 'wallet_topup' when p.payment_status = 'refunded' then 'refunded' else 'paid' end
      ) order by p.created_at desc, p.invoice_no desc) from page p), '[]'::jsonb)
  ) into r;
  return r;
end;
$function$;

CREATE OR REPLACE FUNCTION public.public_receipt(p_token uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_tx uuid; r jsonb;
begin
  select id into v_tx from pos_transactions where receipt_token = p_token and kind in ('sale', 'gift_card_sale', 'package_sale', 'wallet_topup');
  if v_tx is null then return null; end if;
  r := public.receipt_json(v_tx);
  -- the client's wallet balance stays private: a receipt link can be forwarded
  return r - 'id' - 'receipt_token' - 'notes' - 'refund_reason' - 'settings' - 'wallet_balance'
           || jsonb_build_object('settings', jsonb_build_object('footer', r -> 'settings' -> 'footer'));
end;
$function$;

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

CREATE OR REPLACE FUNCTION public.shift_closed_notify()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_branch text; v_sales numeric; v_n int;
begin
  if new.status <> 'closed' or old.status = 'closed' then return null; end if;
  select name into v_branch from branches where id = new.branch_id;
  select coalesce(sum(amount), 0), count(*) filter (where kind = 'sale') into v_sales, v_n
    from pos_transactions where shift_id = new.id and kind in ('sale', 'refund', 'gift_card_sale', 'package_sale', 'wallet_topup');
  perform public.notify_event(new.owner_id, 'sales', 'shift_closed', new.branch_id, 'shift_closed:' || new.id,
    jsonb_build_object('shift_id', new.id, 'branch', v_branch, 'opened_at', new.opened_at, 'closed_at', new.closed_at,
                       'closed_by', new.closed_by_name, 'takings', v_sales, 'sales', v_n,
                       'expected_cash', new.expected_cash, 'counted_cash', new.counted_cash, 'difference', new.difference));
  if abs(coalesce(new.difference, 0)) >= 0.01 then
    perform public.notify_event(new.owner_id, 'alerts', 'cash_difference', new.branch_id, 'cash_difference:' || new.id,
      jsonb_build_object('shift_id', new.id, 'branch', v_branch, 'closed_by', new.closed_by_name,
                         'expected_cash', new.expected_cash, 'counted_cash', new.counted_cash, 'difference', new.difference, 'note', new.closing_note));
  end if;
  return null;
end $function$;

CREATE OR REPLACE FUNCTION public.shift_summary(p_shift uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  s shifts%rowtype; v_cash numeric; v_in numeric; v_out numeric; v_tips_paid numeric; v_expected numeric;
begin
  select * into s from shifts where id = p_shift;
  if not found then return null; end if;
  select coalesce(sum(pp.amount), 0) into v_cash from pos_payments pp join pos_transactions t on t.id = pp.transaction_id
   where t.shift_id = s.id and pp.method_type = 'cash';
  select coalesce(sum(amount) filter (where kind = 'cash_in'), 0), coalesce(sum(amount) filter (where kind = 'cash_out'), 0),
         coalesce(sum(amount) filter (where kind = 'tips_payout'), 0)
    into v_in, v_out, v_tips_paid from shift_cash_moves where shift_id = s.id;
  v_expected := round(s.opening_float + v_cash + v_in - v_out - v_tips_paid, 2);
  return jsonb_build_object(
    'id', s.id, 'status', s.status, 'branch_id', s.branch_id, 'branch', (select name from branches where id = s.branch_id),
    'opened_at', s.opened_at, 'opened_by_name', s.opened_by_name, 'opening_float', s.opening_float, 'opening_note', s.opening_note,
    'closed_at', s.closed_at, 'closed_by_name', s.closed_by_name, 'counted_cash', s.counted_cash, 'closing_note', s.closing_note,
    'expected_cash', case when s.status = 'closed' then s.expected_cash else v_expected end,
    'difference', s.difference,
    'cash_payments', v_cash, 'cash_in', v_in, 'cash_out', v_out, 'tips_paid', v_tips_paid,
    'sales', (select jsonb_build_object('count', count(*), 'total', coalesce(sum(coalesce(w.total, t.amount)), 0))
                from pos_transactions t left join walk_ins w on w.id = t.walk_in_id where t.shift_id = s.id and t.kind = 'sale'),
    'refunds', (select jsonb_build_object('count', count(*), 'total', coalesce(-sum(t.amount), 0)) from pos_transactions t where t.shift_id = s.id and t.kind = 'refund'),
    'gift_cards_sold', (select coalesce(sum(t.amount), 0) from pos_transactions t where t.shift_id = s.id and t.kind = 'gift_card_sale'),
    'packages_sold', (select coalesce(sum(t.amount), 0) from pos_transactions t where t.shift_id = s.id and t.kind = 'package_sale'),
    'wallet_topups', (select coalesce(sum(t.amount), 0) from pos_transactions t where t.shift_id = s.id and t.kind = 'wallet_topup'),
    'transactions', (select count(*) from pos_transactions t where t.shift_id = s.id),
    'by_method', coalesce((select jsonb_agg(x order by x.amount desc) from (
        select pp.method, max(pp.method_type) as type,
               coalesce((select m ->> 'label' from profiles pr, jsonb_array_elements(case when jsonb_typeof(pr.payment_methods) = 'array' then pr.payment_methods else '[]'::jsonb end) m
                          where pr.id = s.owner_id and m ->> 'value' = pp.method limit 1),
                        case pp.method when 'gift_card' then 'Gift card' when 'wallet' then 'Wallet' else initcap(replace(pp.method, '_', ' ')) end) as label,
               round(sum(pp.amount), 2) as amount
          from pos_payments pp join pos_transactions t on t.id = pp.transaction_id
         where t.shift_id = s.id group by pp.method) x), '[]'::jsonb),
    -- tips earned in this shift per stylist, and tips paid out in cash
    'tips', coalesce((select jsonb_agg(x order by x.earned desc) from (
        select coalesce(w.staff_id::text, '') as staff_id, coalesce(st.name, 'No stylist') as name, round(sum(w.tip_amount), 2) as earned,
               coalesce((select sum(cm.amount) from shift_cash_moves cm where cm.shift_id = s.id and cm.kind = 'tips_payout' and cm.staff_id = w.staff_id), 0) as paid
          from pos_transactions t join walk_ins w on w.id = t.walk_in_id left join staff st on st.id = w.staff_id
         where t.shift_id = s.id and t.kind = 'sale' and coalesce(w.tip_amount, 0) > 0 and coalesce(w.payment_status, 'paid') = 'paid'
         group by w.staff_id, st.name) x), '[]'::jsonb),
    'moves', coalesce((select jsonb_agg(jsonb_build_object('id', cm.id, 'kind', cm.kind, 'amount', cm.amount, 'reason', cm.reason, 'staff_name', cm.staff_name,
                                                          'by', cm.created_by_name, 'at', cm.created_at) order by cm.created_at)
                         from shift_cash_moves cm where cm.shift_id = s.id), '[]'::jsonb),
    'salon', (select jsonb_build_object('name', coalesce(nullif(p.salon_name, ''), 'Salon'), 'logo_url', p.salon_logo_url) from profiles p where p.id = s.owner_id),
    'timezone', (select coalesce(salon_timezone, 'UTC') from profiles where id = s.owner_id),
    'currency', (select coalesce(salon_currency, 'USD') from profiles where id = s.owner_id)
  );
end;
$function$;
CREATE OR REPLACE FUNCTION public.receipt_json(p_tx uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    'packages_sold', (select jsonb_agg(jsonb_build_object(
                        'kind', case when mt.client_package_id is not null then 'package' else 'membership' end,
                        'name', coalesce(pk.name, pl.name, 'Package'), 'amount', mt.amount, 'tax', coalesce(mt.sale_tax, 0), 'rate', mt.tax_rate,
                        'expires', cp.expiry_date) order by mt.created_at)
                        from membership_transactions mt
                        left join client_packages cp on cp.id = mt.client_package_id left join packages pk on pk.id = cp.package_id
                        left join client_memberships cm on cm.id = mt.membership_id left join membership_plans pl on pl.id = cm.plan_id
                       where mt.transaction_id = t.id and mt.type = 'payment'),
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
$function$;
CREATE OR REPLACE FUNCTION public.tax_report(p_from date, p_to date, p_branch uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  -- tax charged on packages / memberships sold at checkout (services used from them later carry no tax)
  select v_out || jsonb_build_object('packages', coalesce(round(sum(mt.sale_tax), 2), 0),
                                     'total', (v_out ->> 'total')::numeric + coalesce(round(sum(mt.sale_tax), 2), 0))
    into v_out
    from membership_transactions mt
   where mt.owner_id = v_owner and mt.transaction_id is not null and mt.type = 'payment'
     and (mt.created_at at time zone v_tz)::date between p_from and p_to
     and (p_branch is null or mt.branch_id = p_branch)
     and ((select public.my_branch_ids()) is null or array[mt.branch_id] <@ (select public.my_branch_ids()));
  return v_out;
end $function$;
-- ============================================================================
-- 3. INVENTORY UNITS — bought in one unit, used in another
--    A product is counted (and used in services) in its unit, e.g. g. It can be bought in a bigger
--    unit, e.g. a bottle holding 500 g (purchase_unit + per_purchase). Purchases are entered per
--    bottle; retail sales sell whole bottles; services use grams. Cost is kept per usage unit, so
--    stock value = quantity × cost stays exact.
-- ============================================================================
alter table public.inventory_items add column if not exists purchase_unit text;
alter table public.inventory_items add column if not exists per_purchase numeric not null default 1;
alter table public.inventory_items drop constraint if exists inventory_items_per_purchase_check;
alter table public.inventory_items add constraint inventory_items_per_purchase_check check (per_purchase > 0);
alter table public.purchase_lines add column if not exists per_purchase numeric not null default 1;
-- cost per gram can be small: keep more decimals
alter table public.inventory_items alter column cost_price type numeric(14,6);

-- How many new units one old unit is, for the standard pairs
create or replace function public.unit_factor(p_from text, p_to text)
returns numeric language sql immutable as $$
  select case
    when lower(p_from) = lower(p_to) then 1
    when lower(p_from) = 'kg' and lower(p_to) = 'g' then 1000
    when lower(p_from) = 'g' and lower(p_to) = 'kg' then 0.001
    when lower(p_from) = 'l' and lower(p_to) = 'ml' then 1000
    when lower(p_from) = 'ml' and lower(p_to) = 'l' then 0.001
  end
$$;

-- Change how a product is counted / bought. When the counting unit changes (bottles → g), stock,
-- batches, reorder level, service usage, history and cost are restated so the value doesn't change.
create or replace function public.set_item_units(p_item uuid, p_unit text, p_purchase_unit text default null, p_per_purchase numeric default 1)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  it inventory_items;
  v_owner uuid := public.get_effective_owner_id();
  v_unit text := nullif(btrim(coalesce(p_unit, '')), '');
  v_pu text := nullif(btrim(coalesce(p_purchase_unit, '')), '');
  v_per numeric := coalesce(p_per_purchase, 1);
  v_f numeric;
  v_has boolean;
begin
  select * into it from inventory_items where id = p_item for update;
  if it.id is null or it.user_id is distinct from v_owner then raise exception 'PRODUCT_NOT_FOUND'; end if;
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'inventory_manage') then raise exception 'NOT_ALLOWED'; end if;
  if v_unit is null or length(v_unit) > 20 or (v_pu is not null and length(v_pu) > 20) then raise exception 'BAD_UNIT'; end if;
  if v_pu is null or lower(v_pu) = lower(v_unit) then v_pu := null; v_per := 1; end if;
  if v_per <= 0 or v_per > 1000000 then raise exception 'BAD_QUANTITY'; end if;

  -- how many new counting units one old counting unit is
  v_f := public.unit_factor(it.unit, v_unit);
  if v_f is null and v_pu is not null and lower(v_pu) = lower(coalesce(it.unit, '')) then v_f := v_per;            -- counted bottles, now grams (1 bottle = 500 g)
  elsif v_f is null and it.purchase_unit is not null and lower(it.purchase_unit) = lower(v_unit) then v_f := 1 / it.per_purchase;   -- back to counting bottles
  end if;
  if v_f is null then
    select coalesce(it.quantity, 0) <> 0 or exists (select 1 from stock_adjustments a where a.item_id = it.id) into v_has;
    if v_has then raise exception 'UNIT_CHANGE_UNCLEAR'; end if;
    v_f := 1;                                                                                          -- nothing counted yet: just a new label
  end if;

  if v_f <> 1 then
    update stock_levels set quantity = round(quantity * v_f, 3) where item_id = it.id;
    update stock_batches set quantity_received = round(quantity_received * v_f, 3), quantity_left = round(quantity_left * v_f, 3) where item_id = it.id;
    update stock_adjustments set adjustment = round(adjustment * v_f, 3), quantity_after = round(quantity_after * v_f, 3),
           unit_cost = case when unit_cost is null then null else round(unit_cost / v_f, 6) end where item_id = it.id;
    update service_products set quantity = round(quantity * v_f, 4) where item_id = it.id;
  end if;
  update inventory_items set unit = v_unit, purchase_unit = v_pu, per_purchase = v_per,
         quantity = round(coalesce(quantity, 0) * v_f, 3), reorder_level = round(coalesce(reorder_level, 0) * v_f, 3),
         cost_price = round(coalesce(cost_price, 0) / v_f, 6)
   where id = it.id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'inventory_units', 'inventory_item', it.id::text,
          jsonb_build_object('name', it.name, 'from', jsonb_build_object('unit', it.unit, 'purchase_unit', it.purchase_unit, 'per_purchase', it.per_purchase),
                             'to', jsonb_build_object('unit', v_unit, 'purchase_unit', v_pu, 'per_purchase', v_per), 'factor', v_f));
  return jsonb_build_object('factor', v_f, 'quantity', (select quantity from inventory_items where id = it.id));
end $$;
revoke all on function public.set_item_units(uuid, text, text, numeric) from public, anon;
grant execute on function public.set_item_units(uuid, text, text, numeric) to authenticated;

CREATE OR REPLACE FUNCTION public.record_purchase(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  v_per numeric;
  v_sq numeric;
  v_scost numeric;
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
    -- lines are in the product's purchase unit (e.g. bottles); stock and cost are kept in its usage unit (e.g. g)
    v_per := coalesce(nullif(v_item.per_purchase, 0), 1);
    v_qty := round(coalesce((x ->> 'quantity')::numeric, 0), 3);
    v_cost := round(coalesce(nullif(x ->> 'unit_cost', '')::numeric, v_item.cost_price * v_per, 0), 4);
    v_sq := round(v_qty * v_per, 3);
    v_scost := round(v_cost / v_per, 6);
    v_exp := nullif(x ->> 'expiry_date', '')::date;
    if v_qty <= 0 or v_cost < 0 then raise exception 'BAD_QUANTITY'; end if;

    insert into purchase_lines (owner_id, purchase_id, item_id, name, quantity, unit_cost, expiry_date, per_purchase)
    values (c.o_owner, v_id, v_item.id, v_item.name, v_qty, v_cost, v_exp, v_per);
    v_first := coalesce(v_first, 'Stock: ' || v_item.name || ' × ' || trim(to_char(v_qty, 'FM999999990.###')));
    v_total := v_total + v_qty * v_cost;

    if v_kind = 'purchase' then
      -- average cost of what's on the shelf and what arrived
      update inventory_items set cost_price = case when greatest(coalesce(quantity, 0), 0) + v_sq > 0
          then round((greatest(coalesce(quantity, 0), 0) * coalesce(cost_price, 0) + v_sq * v_scost) / (greatest(coalesce(quantity, 0), 0) + v_sq), 6)
          else v_scost end,
          supplier_id = coalesce(supplier_id, v_supplier)
       where id = v_item.id;
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, unit_cost, branch_id, purchase_id, supplier_id)
      values (c.o_owner, v_item.id, v_sq, concat_ws(' · ', 'Purchase', v_sname, v_ref), c.o_who, 'received', v_scost, c.o_branch, v_id, v_supplier);
      insert into stock_batches (owner_id, item_id, branch_id, purchase_id, expiry_date, quantity_received, quantity_left)
      values (c.o_owner, v_item.id, c.o_branch, v_id, v_exp, v_sq, v_sq);
    else
      v_have := public.stock_at(v_item.id, c.o_branch);
      if v_have < v_sq then raise exception 'NOT_ENOUGH_STOCK'; end if;
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, unit_cost, branch_id, purchase_id, supplier_id)
      values (c.o_owner, v_item.id, -v_sq, concat_ws(' · ', 'Returned to supplier', v_sname, v_ref), c.o_who, 'returned', v_scost, c.o_branch, v_id, v_supplier);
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
end $function$;

CREATE OR REPLACE FUNCTION public.sell_product_line()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare it inventory_items%rowtype; v_new numeric; v_per numeric;
begin
  if new.item_id is null then return new; end if;
  select * into it from inventory_items where id = new.item_id and user_id = new.user_id for update;
  if it.id is null then raise exception 'PRODUCT_NOT_FOUND'; end if;
  new.name := it.name;
  v_per := coalesce(nullif(it.per_purchase, 0), 1);            -- sold by the purchase unit (a bottle), stock kept in grams
  new.unit_cost := round(coalesce(it.cost_price, 0) * v_per, 4);
  new.total := round(new.quantity * new.unit_price, 2);
  update inventory_items set quantity = greatest(0, coalesce(quantity, 0) - new.quantity * v_per) where id = it.id returning quantity into v_new;
  insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, walk_in_id, unit_cost)
  values (new.user_id, it.id, -new.quantity * v_per, 'Sold at checkout', 'Checkout', 'sold', v_new, new.walk_in_id, coalesce(it.cost_price, 0));
  return new;
end;
$function$;

CREATE OR REPLACE FUNCTION public.refund_sale(p_walk_in uuid, p_reason text DEFAULT NULL::text, p_restock boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_wallet_back numeric := 0;
  v_wcid uuid;
  v_owner uuid := public.get_effective_owner_id();
  w walk_ins%rowtype;
  r record;
  v_new numeric;
  v_orig uuid;
  v_ref uuid;
  v_inv bigint;
  v_cards jsonb := null;
  v_gift_back numeric := 0;
  v_total numeric := 0;
begin
  select * into w from walk_ins where id = p_walk_in for update;
  if w.id is null or w.user_id is distinct from v_owner or not public.can_access_branch(w.branch_id) then raise exception 'NOT_ALLOWED'; end if;
  -- refunds are their own permission (Team → Roles → Orders → Refund), and always need a reason
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'orders_refund') then raise exception 'NOT_ALLOWED'; end if;
  if w.payment_status = 'refunded' then raise exception 'ALREADY_REFUNDED'; end if;
  if length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'REASON_REQUIRED'; end if;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (v_owner, auth.uid(), 'refund', 'walk_in', w.id::text,
          jsonb_build_object('amount', w.total, 'tip', w.tip_amount, 'reason', btrim(p_reason), 'restock', p_restock, 'client', w.client_name,
                             'invoice', (select invoice_no from pos_transactions where walk_in_id = w.id and kind = 'sale' order by created_at limit 1),
                             'by', (select coalesce(display_name, email) from salon_members where member_user_id = auth.uid() and owner_id = v_owner limit 1)));

  update walk_ins set payment_status = 'refunded', refunded_at = now(), refund_reason = nullif(trim(p_reason), '') where id = w.id;

  if p_restock then
    for r in select wp.item_id, wp.quantity * coalesce(nullif(i.per_purchase, 0), 1) as quantity, wp.unit_cost / coalesce(nullif(i.per_purchase, 0), 1) as unit_cost
               from walk_in_products wp join inventory_items i on i.id = wp.item_id
              where wp.walk_in_id = w.id and wp.item_id is not null loop
      update inventory_items set quantity = coalesce(quantity, 0) + r.quantity where id = r.item_id returning quantity into v_new;
      insert into stock_adjustments(user_id, item_id, adjustment, reason, adjusted_by, kind, quantity_after, walk_in_id, unit_cost)
      values (v_owner, r.item_id, r.quantity, 'Returned (refund)', 'Refund', 'sold', v_new, w.id, r.unit_cost);
    end loop;
  end if;
  -- loyalty: points earned on the sale are taken back, points spent are given back
  if w.client_phone is not null then
    update clients c set loyalty_balance = greatest(0, coalesce(c.loyalty_balance, 0)
             - coalesce((select sum(amount) from loyalty_transactions t where t.reference_id = w.id and t.transaction_type = 'earned'), 0)
             + coalesce((select sum(amount) from loyalty_transactions t where t.reference_id = w.id and t.transaction_type = 'redeemed'), 0))
     where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(w.client_phone);
  end if;
  -- gift card money spent on the sale goes back on the card
  for r in select id from gift_card_transactions where walk_in_id = w.id and kind = 'redeem' and reversed_by is null loop
    perform public.gift_card_reverse(r.id);
  end loop;
  select coalesce(sum(amount), 0) into v_gift_back from gift_card_transactions where walk_in_id = w.id and kind = 'reverse';
  -- gift cards bought with the sale: unused ones are cancelled and refunded
  if exists (select 1 from gift_cards where walk_in_id = w.id) then
    v_cards := public.gift_card_refund_sale(w.id);
  end if;

  -- the refund as a till transaction: every money line of the original sale, reversed
  select id into v_orig from pos_transactions where walk_in_id = w.id and kind = 'sale' order by created_at limit 1;
  v_inv := public.next_invoice_no(v_owner);
  insert into pos_transactions (owner_id, branch_id, invoice_no, kind, walk_in_id, refund_of, client_name, client_phone, amount, created_by)
  values (v_owner, w.branch_id, v_inv, 'refund', w.id, v_orig, w.client_name, w.client_phone, 0, auth.uid())
  returning id into v_ref;
  if v_orig is not null then
    -- cash/card lines: the sale's own money back (gift cards kept because they were used are not refunded)
    insert into pos_payments (owner_id, transaction_id, method, method_type, amount)
    select v_owner, v_ref, pp.method, pp.method_type,
           -round(pp.amount - case when pp.method_type <> 'gift_card' then
               coalesce((select sum(g.initial_amount + g.sale_tax) from gift_cards g where g.walk_in_id = w.id and g.refunded_at is null), 0)
               * (pp.amount / nullif((select sum(q.amount) from pos_payments q where q.transaction_id = v_orig and q.method_type <> 'gift_card'), 0))
             else 0 end, 2)
      from pos_payments pp where pp.transaction_id = v_orig and pp.amount > 0;
  end if;
  select coalesce(sum(amount), 0) into v_total from pos_payments where transaction_id = v_ref;
  update pos_transactions set amount = v_total where id = v_ref;

  -- the part paid from the wallet goes back into the wallet
  select coalesce(-sum(amount), 0) into v_wallet_back from pos_payments where transaction_id = v_ref and method = 'wallet';
  if v_wallet_back > 0 then
    select c.id into v_wcid from clients c where c.user_id = v_owner and public.phone_key(c.phone) = public.phone_key(w.client_phone) order by c.created_at limit 1;
    if v_wcid is null then
      insert into clients (user_id, phone, name) values (v_owner, w.client_phone, coalesce(w.client_name, w.client_phone)) returning id into v_wcid;
    end if;
    perform public.wallet_post(v_owner, v_wcid, v_wallet_back, 'refund', v_ref, w.id, 'Refund of INV-' || lpad(coalesce((select invoice_no from pos_transactions where id = v_orig), v_inv)::text, 6, '0'));
  end if;

  return jsonb_build_object('refund_invoice_no', v_inv, 'amount', -v_total, 'gift_card_restored', v_gift_back,
                            'wallet_restored', v_wallet_back, 'cards_voided', coalesce(v_cards -> 'voided', '[]'::jsonb), 'cards_kept', coalesce(v_cards -> 'kept', '[]'::jsonb));
end;
$function$;
-- ============================================================================
-- 4. INVENTORY DASHBOARD — inventory_insights(from, to, location)
--    Built only from what the salon already records (purchases, service usage, sales, adjustments,
--    stock counts, expiry dates, reorder levels). Each figure is either recorded or an estimate:
--    estimates use the average daily usage of the last 90 days and the recipe in Products → services.
-- ============================================================================
create or replace function public.inventory_insights(p_from date, p_to date, p_branch uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_tz text;
  v_today date;
  v_days int;
  v_out jsonb;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if auth.uid() <> v_owner and not (public.member_can(v_owner, 'inventory') or public.member_can(v_owner, 'reports_pnl')) then
    raise exception 'NOT_ALLOWED';
  end if;
  if not public.branch_param_ok(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_to < p_from or p_to - p_from > 400 then raise exception 'BAD_RANGE'; end if;
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;
  v_today := (now() at time zone v_tz)::date;
  v_days := p_to - p_from + 1;

  with items as (
    select i.id, i.name, i.category, i.unit, i.purchase_unit, coalesce(nullif(i.per_purchase, 0), 1) as per,
           coalesce(i.cost_price, 0) as cost, coalesce(i.reorder_level, 0) as reorder, i.sell_in_pos, i.selling_price
      from inventory_items i where i.user_id = v_owner
  ), stock as (   -- on hand now, at the chosen location (or every location this user can see)
    select it.*, coalesce((select sum(l.quantity) from stock_levels l
                            where l.item_id = it.id and (p_branch is null or l.branch_id = p_branch)), 0) as qty,
           exists (select 1 from stock_levels l where l.item_id = it.id and (p_branch is null or l.branch_id = p_branch)) as stocked
      from items it
  ), mv as (      -- every recorded movement, valued at its cost then
    select a.item_id, a.kind, a.adjustment as q, coalesce(a.unit_cost, i.cost, 0) as c, (a.created_at at time zone v_tz)::date as d
      from stock_adjustments a join items i on i.id = a.item_id
     where a.user_id = v_owner and (p_branch is null or a.branch_id = p_branch)
  ), per_item as (
    select s.id,
           sum(case when m.d between p_from and p_to and m.kind = 'received' then m.q * m.c else 0 end) as bought,
           sum(case when m.d between p_from and p_to and m.kind = 'service' then -m.q * m.c else 0 end) as svc_cost,
           sum(case when m.d between p_from and p_to and m.kind = 'used' then -m.q * m.c else 0 end) as used_cost,
           sum(case when m.d between p_from and p_to and m.kind = 'sold' then -m.q * m.c else 0 end) as sold_cost,
           sum(case when m.d between p_from and p_to and m.kind = 'damaged' then -m.q * m.c else 0 end) as written_off,
           sum(case when m.d between p_from and p_to and m.kind = 'count' and m.q < 0 then -m.q * m.c else 0 end) as count_short,
           sum(case when m.d between p_from and p_to and m.kind = 'count' and m.q > 0 then m.q * m.c else 0 end) as count_found,
           sum(case when m.d between p_from and p_to and m.kind in ('service', 'used', 'sold') then -m.q else 0 end) as out_qty,
           sum(case when m.d between p_from - v_days and p_from - 1 and m.kind in ('service', 'used', 'sold') then -m.q else 0 end) as prev_out_qty,
           sum(case when m.d between p_from and p_to and m.kind = 'service' then -m.q else 0 end) as svc_qty,
           sum(case when m.d between p_from and p_to and m.kind = 'used' then -m.q else 0 end) as used_qty,
           sum(case when m.d > v_today - 90 and m.kind in ('service', 'used', 'sold') then -m.q else 0 end) as out_90,
           max(case when m.kind in ('service', 'used', 'sold') and m.q < 0 then m.d end) as last_out,
           count(*) filter (where m.d between p_from and p_to and m.kind in ('service', 'used', 'sold') and m.q < 0) as uses,
           min(m.d) as first_seen
      from stock s left join mv m on m.item_id = s.id group by s.id
  ), x as (
    select s.*, p.bought, p.svc_cost, p.used_cost, p.sold_cost, p.written_off, p.count_short, p.count_found, p.out_qty, p.prev_out_qty,
           p.svc_qty, p.used_qty, p.out_90, p.last_out, p.uses, p.first_seen, s.qty * s.cost as value,
           p.out_90 / 90.0 as daily,                                                     -- estimate: average daily use, last 90 days
           case when p.out_90 > 0 then s.qty / (p.out_90 / 90.0) end as cover_days
      from stock s join per_item p on p.id = s.id
  ), exp as (
    select b.item_id, sum(b.quantity_left) as q, min(b.expiry_date) as first_date
      from stock_batches b
     where b.owner_id = v_owner and b.quantity_left > 0 and b.expiry_date is not null and b.expiry_date <= v_today + 30
       and (p_branch is null or b.branch_id = p_branch)
     group by b.item_id
  ), retail as (
    select coalesce(sum(wp.total), 0) as revenue, coalesce(sum(wp.quantity * coalesce(wp.unit_cost, 0)), 0) as cost
      from walk_in_products wp join walk_ins w on w.id = wp.walk_in_id
     where w.user_id = v_owner and coalesce(w.payment_status, 'paid') = 'paid'
       and (w.created_at at time zone v_tz)::date between p_from and p_to and (p_branch is null or w.branch_id = p_branch)
  ), svc_done as (   -- services performed in the period
    select ws.service_id, count(*) as n
      from walk_in_services ws join walk_ins w on w.id = ws.walk_in_id
     where w.user_id = v_owner and coalesce(w.payment_status, 'paid') <> 'refunded'
       and (w.created_at at time zone v_tz)::date between p_from and p_to and (p_branch is null or w.branch_id = p_branch)
     group by ws.service_id
  ), recipe as (    -- estimate: product cost of one service from its recipe at today's cost
    select sp.service_id, sum(sp.quantity * i.cost) as unit_cost, count(*) as products,
           jsonb_agg(jsonb_build_object('name', i.name, 'qty', sp.quantity, 'unit', i.unit, 'cost', round(sp.quantity * i.cost, 2)) order by sp.quantity * i.cost desc) as lines
      from service_products sp join items i on i.id = sp.item_id
     where sp.owner_id = v_owner group by sp.service_id
  ), weeks as (
    select date_trunc('week', d)::date as wk,
           round(sum(case when kind = 'service' then -q * c else 0 end), 2) as services,
           round(sum(case when kind = 'sold' then -q * c else 0 end), 2) as sold,
           round(sum(case when kind in ('used') then -q * c else 0 end), 2) as used,
           round(sum(case when kind = 'damaged' or (kind = 'count' and q < 0) then -q * c else 0 end), 2) as written_off,
           round(sum(case when kind = 'received' then q * c else 0 end), 2) as bought
      from mv where d between p_from and p_to group by 1
  )
  select jsonb_build_object(
    'period', jsonb_build_object('from', p_from, 'to', p_to, 'days', v_days, 'today', v_today),
    'overview', (select jsonb_build_object(
        'items', count(*), 'stocked', count(*) filter (where stocked or qty <> 0),
        'value', round(sum(greatest(qty, 0) * cost), 2),
        'low', count(*) filter (where qty > 0 and qty <= reorder),
        'out', count(*) filter (where (stocked or reorder > 0) and qty <= 0),
        'expiring', (select count(*) from exp), 'expiring_value', round(coalesce((select sum(e.q * s.cost) from exp e join stock s on s.id = e.item_id), 0), 2)) from stock),
    'cost', (select jsonb_build_object(
        'bought', round(sum(bought), 2),
        'used_in_services', round(sum(svc_cost), 2),
        'used_other', round(sum(used_cost), 2),
        'sold_cost', round(sum(sold_cost), 2),
        'written_off', round(sum(written_off), 2),
        'count_short', round(sum(count_short), 2),
        'count_found', round(sum(count_found), 2),
        'consumed', round(sum(svc_cost + used_cost + sold_cost), 2),
        'counted', bool_or(count_short > 0 or count_found > 0)) from x),
    'retail', (select jsonb_build_object('revenue', round(revenue, 2), 'cost', round(cost, 2),
        'margin_pct', case when revenue > 0 then round((revenue - cost) / revenue * 100, 1) end) from retail),
    'trend', coalesce((select jsonb_agg(to_jsonb(w) order by w.wk) from weeks w), '[]'::jsonb),
    'top_cost', coalesce((select jsonb_agg(t) from (
        select id, name, unit, purchase_unit, per, round(svc_cost + used_cost + sold_cost, 2) as cost, round(out_qty, 2) as qty, uses
          from x where svc_cost + used_cost + sold_cost > 0 order by svc_cost + used_cost + sold_cost desc limit 8) t), '[]'::jsonb),
    'most_used', coalesce((select jsonb_agg(t) from (
        select id, name, unit, purchase_unit, per, uses, round(out_qty, 2) as qty
          from x where uses > 0 order by uses desc, out_qty desc limit 8) t), '[]'::jsonb),
    'alerts', jsonb_build_object(
        'low', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, reorder, round(cover_days) as cover_days
                    from x where qty > 0 and qty <= reorder order by cover_days nulls last, qty limit 20) t), '[]'::jsonb),
        'out', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, last_out
                    from x where (stocked or reorder > 0) and qty <= 0 order by last_out desc nulls last limit 20) t), '[]'::jsonb),
        'expiring', coalesce((select jsonb_agg(t) from (select s.id, s.name, s.unit, s.purchase_unit, s.per, round(e.q, 2) as qty, e.first_date, round(e.q * s.cost, 2) as value
                    from exp e join stock s on s.id = e.item_id order by e.first_date limit 20) t), '[]'::jsonb),
        -- estimate: more than 6 months of stock at the recent rate of use
        'overstock', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(cover_days) as cover_days, round(value, 2) as value
                    from x where cover_days > 180 and qty > reorder and first_seen <= v_today - 30 order by value desc limit 10) t), '[]'::jsonb)),
    'performance', jsonb_build_object(
        -- estimate: days the stock lasts at the last 90 days' rate
        'fast', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(daily::numeric, 3) as daily, round(cover_days) as cover_days
                    from x where daily > 0 order by cover_days asc nulls last limit 8) t), '[]'::jsonb),
        'slow', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(cover_days) as cover_days, round(value, 2) as value
                    from x where daily > 0 and cover_days > 90 and first_seen <= v_today - 30 order by cover_days desc limit 8) t), '[]'::jsonb),
        -- recorded: in stock, nothing used or sold for 90 days
        'dead', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(qty, 2) as qty, round(value, 2) as value, last_out
                    from x where qty > 0 and coalesce(out_90, 0) <= 0 and coalesce(first_seen, v_today - 365) <= v_today - 90 order by value desc limit 10) t), '[]'::jsonb),
        'dead_value', (select round(coalesce(sum(value), 0), 2) from x where qty > 0 and coalesce(out_90, 0) <= 0 and coalesce(first_seen, v_today - 365) <= v_today - 90),
        -- estimate: used at least 50% more than the period before
        'rising', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(out_qty, 2) as qty, round(prev_out_qty, 2) as prev_qty,
                       round((out_qty - prev_out_qty) / prev_out_qty * 100) as change_pct
                    from x where prev_out_qty > 0 and out_qty >= prev_out_qty * 1.5 order by (out_qty - prev_out_qty) * cost desc limit 8) t), '[]'::jsonb),
        -- recorded: extra use entered by hand on top of what services use automatically
        'extra_use', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(used_qty, 2) as used_qty, round(svc_qty, 2) as service_qty,
                       round(used_cost, 2) as cost, case when svc_qty > 0 then round(used_qty / svc_qty * 100) end as pct_of_service
                    from x where used_qty > 0 and (svc_qty = 0 or used_qty > svc_qty * 0.2) order by used_cost desc limit 8) t), '[]'::jsonb),
        -- recorded: thrown away (damaged / expired) and stock-count shortfalls
        'write_offs', coalesce((select jsonb_agg(t) from (select id, name, unit, purchase_unit, per, round(written_off, 2) as damaged, round(count_short, 2) as count_short,
                       round(written_off + count_short, 2) as total
                    from x where written_off + count_short > 0 order by written_off + count_short desc limit 8) t), '[]'::jsonb)),
    'services', coalesce((select jsonb_agg(t order by t.period_cost desc, t.unit_cost desc) from (
        select sv.id, sv.name, sv.price, round(r.unit_cost, 2) as unit_cost, r.products, r.lines,
               case when sv.price > 0 then round(r.unit_cost / sv.price * 100, 1) end as pct_of_price,
               coalesce(d.n, 0) as times, round(r.unit_cost * coalesce(d.n, 0), 2) as period_cost
          from recipe r join services sv on sv.id = r.service_id left join svc_done d on d.service_id = sv.id
         where sv.user_id = v_owner limit 50) t), '[]'::jsonb),
    'services_without_recipe', (select count(*) from services sv where sv.user_id = v_owner
                                  and not exists (select 1 from service_products sp where sp.service_id = sv.id))
  ) into v_out;
  return v_out;
end $$;
revoke all on function public.inventory_insights(date, date, uuid) from public, anon;
grant execute on function public.inventory_insights(date, date, uuid) to authenticated;

-- ============================================================================
-- 5. ROLES & PERMISSIONS
--    Owners build their own roles (Team → Users & roles → Roles) from a list of permissions:
--    page access (dashboard, calendar, walkin, orders, clients, services, …) plus actions inside
--    each page (orders_details, orders_refund, clients_edit, clients_delete, services_manage,
--    services_delete, staff_manage, inventory_manage, memberships_manage, gift_cards_manage,
--    supervise). Roles are no longer created automatically. The database enforces them:
--    restrictive policies below sit on top of the existing ones, so a direct API call without
--    the permission is refused. Existing roles are given the keys that keep today's behaviour.
--    Users & roles, Settings, Billing and Payroll stay with the owner.
-- ============================================================================

-- owner, service role, or an active team member whose role has the permission
create or replace function public.has_perm(p_owner uuid, p_perm text)
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() = p_owner or public.is_service_role() or public.member_can(p_owner, p_perm)
$$;
create or replace function public.has_any_perm(p_owner uuid, p_perms text[])
returns boolean language sql stable security definer set search_path = public as $$
  select auth.uid() = p_owner or public.is_service_role() or exists (
    select 1 from salon_members m
     where m.member_user_id = auth.uid() and m.owner_id = p_owner and m.status = 'active'
       and coalesce(m.permissions, '[]'::jsonb) ?| p_perms)
$$;
revoke all on function public.has_perm(uuid, text) from public, anon;
revoke all on function public.has_any_perm(uuid, text[]) from public, anon;
grant execute on function public.has_perm(uuid, text) to authenticated, service_role;
grant execute on function public.has_any_perm(uuid, text[]) to authenticated, service_role;

-- "Supervisor" is the permission behind the older manager-level rules (approve expenses, change
-- tips, adjust wallets, delete suppliers, supervise shifts): roles keep can_delete in step with it
create or replace function public.team_role_sync()
returns trigger language plpgsql set search_path = public as $$
begin
  new.permissions := array(select distinct p from unnest(coalesce(new.permissions, '{}')) p where p is not null and p <> '' order by 1);
  if tg_op = 'UPDATE' and new.can_delete is distinct from old.can_delete and new.permissions is not distinct from old.permissions then
    -- an older screen flipped "can delete": treat it as the Supervisor permission
    new.permissions := case when new.can_delete then array(select distinct unnest(new.permissions || array['supervise'])) else array_remove(new.permissions, 'supervise') end;
  end if;
  new.can_delete := 'supervise' = any (new.permissions);
  return new;
end $$;
drop trigger if exists trg_team_role_sync on public.team_roles;
create trigger trg_team_role_sync before insert or update on public.team_roles
  for each row execute function public.team_role_sync();

-- Backfill (runs once per role: marked by the key 'v2'). Page access used to include every action
-- on that page, and "can delete" roles were managers: keep exactly that until the owner changes it.
update public.team_roles r set permissions = (
  select array(select distinct x from unnest(
    r.permissions
    || case when 'walkin' = any (r.permissions) then array['orders', 'orders_details', 'gift_cards'] else '{}'::text[] end
    || case when 'clients' = any (r.permissions) then array['clients_edit'] else '{}'::text[] end
    || case when 'services' = any (r.permissions) then array['services_manage'] else '{}'::text[] end
    || case when 'staff' = any (r.permissions) then array['staff_manage'] else '{}'::text[] end
    || case when 'inventory' = any (r.permissions) then array['inventory_manage'] else '{}'::text[] end
    || case when 'memberships' = any (r.permissions) then array['memberships_manage'] else '{}'::text[] end
    || case when r.can_delete then array['supervise', 'orders_refund', 'services_delete', 'gift_cards_manage', 'orders', 'orders_details'] else '{}'::text[] end
    || array['v2']) x order by 1))
 where not ('v2' = any (r.permissions));
-- members get their role's list (the role trigger copies it)
update public.team_roles set name = name where true;
-- team members without a role (older invites) get the same treatment
update public.salon_members m set permissions = to_jsonb(array(select distinct x from unnest(
    array(select jsonb_array_elements_text(coalesce(m.permissions, '[]'::jsonb)))
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'walkin' then array['orders', 'orders_details', 'gift_cards'] else '{}'::text[] end
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'clients' then array['clients_edit'] else '{}'::text[] end
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'services' then array['services_manage'] else '{}'::text[] end
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'staff' then array['staff_manage'] else '{}'::text[] end
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'inventory' then array['inventory_manage'] else '{}'::text[] end
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'memberships' then array['memberships_manage'] else '{}'::text[] end
    || case when m.role in ('manager', 'regional_manager') then array['supervise', 'orders_refund', 'services_delete', 'gift_cards_manage', 'orders', 'orders_details'] else '{}'::text[] end
    || array['v2']) x order by 1))
 where m.role_id is null and m.permissions is not null and jsonb_typeof(m.permissions) = 'array' and not (m.permissions ? 'v2');

-- Starter roles are now optional templates (the Team page offers them); this keeps working for
-- anything that still calls it, with the new permissions.
create or replace function public.ensure_default_roles(p_owner uuid default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  return;   -- roles are created by the owner (templates on Team → Roles); nothing is added automatically
end $$;

-- ── what the database enforces ───────────────────────────────────────────────
-- (restrictive = also required, on top of the salon checks already in place; only for signed-in team users)
do $$
declare t record;
begin
  for t in select * from (values
    -- table, owner column, command, permissions (any of)
    ('services',           'user_id',  'insert', array['services_manage']),
    ('services',           'user_id',  'update', array['services_manage']),
    ('services',           'user_id',  'delete', array['services_delete']),
    ('service_categories', 'owner_id', 'insert', array['services_manage']),
    ('service_categories', 'owner_id', 'update', array['services_manage']),
    ('service_categories', 'owner_id', 'delete', array['services_manage']),
    ('deals',              'user_id',  'insert', array['services_manage']),
    ('deals',              'user_id',  'update', array['services_manage']),
    ('deals',              'user_id',  'delete', array['services_delete']),
    ('staff',              'user_id',  'insert', array['staff_manage']),
    ('staff',              'user_id',  'update', array['staff_manage']),
    ('staff',              'user_id',  'delete', array['staff_manage']),
    ('branches',           'user_id',  'insert', array['branches']),
    ('branches',           'user_id',  'update', array['branches']),
    ('branches',           'user_id',  'delete', array['branches']),
    ('membership_plans',   'owner_id', 'insert', array['memberships_manage']),
    ('membership_plans',   'owner_id', 'update', array['memberships_manage']),
    ('membership_plans',   'owner_id', 'delete', array['memberships_manage']),
    ('packages',           'owner_id', 'insert', array['memberships_manage']),
    ('packages',           'owner_id', 'update', array['memberships_manage']),
    ('packages',           'owner_id', 'delete', array['memberships_manage']),
    ('client_memberships', 'owner_id', 'insert', array['memberships', 'memberships_manage']),
    ('client_memberships', 'owner_id', 'update', array['memberships_manage']),
    ('client_memberships', 'owner_id', 'delete', array['memberships_manage']),
    ('client_packages',    'owner_id', 'insert', array['memberships', 'memberships_manage']),
    ('client_packages',    'owner_id', 'update', array['memberships_manage']),
    ('client_packages',    'owner_id', 'delete', array['memberships_manage']),
    ('clients',            'user_id',  'insert', array['clients_edit', 'walkin', 'appointments', 'calendar']),
    ('clients',            'user_id',  'update', array['clients_edit', 'walkin', 'appointments', 'calendar']),
    ('clients',            'user_id',  'delete', array['clients_delete']),
    ('inventory_items',    'user_id',  'insert', array['inventory_manage']),
    ('inventory_items',    'user_id',  'update', array['inventory_manage']),
    ('inventory_items',    'user_id',  'delete', array['inventory_manage']),
    ('stock_adjustments',  'user_id',  'insert', array['inventory_manage']),
    ('suppliers',          'owner_id', 'insert', array['inventory_manage']),
    ('suppliers',          'owner_id', 'update', array['inventory_manage']),
    ('service_products',   'owner_id', 'insert', array['inventory_manage', 'services_manage']),
    ('service_products',   'owner_id', 'update', array['inventory_manage', 'services_manage']),
    ('service_products',   'owner_id', 'delete', array['inventory_manage', 'services_manage']),
    -- sales: only the checkout, refund and other checked functions change them; listing them needs Orders
    -- (or a page that reports on them)
    ('walk_ins',           'user_id',  'update', array['__owner_only__']),
    ('walk_ins',           'user_id',  'delete', array['__owner_only__']),
    ('walk_ins',           'user_id',  'insert', array['walkin']),
    ('walk_ins',           'user_id',  'select', array['orders', 'dashboard', 'clients', 'reports_pnl', 'performance', 'staff'])
  ) v(tbl, col, cmd, perms) loop
    if to_regclass('public.' || t.tbl) is null then continue; end if;
    execute format('drop policy if exists %I on public.%I', 'Permission: ' || t.cmd, t.tbl);
    execute format('create policy %I on public.%I as restrictive for %s to authenticated %s (public.has_any_perm(%I, %L::text[]))',
                   'Permission: ' || t.cmd, t.tbl, t.cmd, case when t.cmd = 'insert' then 'with check' else 'using' end, t.col, t.perms);
  end loop;
end $$;

CREATE OR REPLACE FUNCTION public.gift_card_void(p_card uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_owner uuid := public.get_effective_owner_id(); c public.gift_cards;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'gift_cards_manage')) then raise exception 'NOT_ALLOWED'; end if;
  select * into c from public.gift_cards where id = p_card and owner_id = v_owner for update;
  if not found or c.status = 'void' then return; end if;
  update public.gift_cards set status = 'void', balance = 0 where id = c.id;
  insert into public.gift_card_transactions (card_id, owner_id, kind, amount, created_by)
  values (c.id, v_owner, 'void', -c.balance, auth.uid());
end;
$function$;

CREATE OR REPLACE FUNCTION public.gift_card_reverse(p_tx uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  t public.gift_card_transactions; v_new uuid;
begin
  if v_owner is null or not public.gift_card_can_use(v_owner) then raise exception 'NOT_ALLOWED'; end if;
  select * into t from public.gift_card_transactions where id = p_tx and owner_id = v_owner for update;
  if not found or t.kind <> 'redeem' then raise exception 'NOT_FOUND'; end if;
  if t.reversed_by is not null then return; end if;
  -- a redemption already tied to a sale is only reversed with that sale's refund (manager)
  if t.walk_in_id is not null and not (v_owner = auth.uid() or public.member_can(v_owner, 'gift_cards_manage') or public.member_can(v_owner, 'orders_refund')) then raise exception 'NOT_ALLOWED'; end if;
  update public.gift_cards set balance = least(initial_amount, balance - t.amount) where id = t.card_id;
  insert into public.gift_card_transactions (card_id, owner_id, kind, amount, walk_in_id, created_by)
  values (t.card_id, v_owner, 'reverse', -t.amount, t.walk_in_id, auth.uid()) returning id into v_new;
  update public.gift_card_transactions set reversed_by = v_new where id = t.id;
end;
$function$;

CREATE OR REPLACE FUNCTION public.gift_card_refund_sale(p_walk_in uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  c public.gift_cards;
  v_voided text[] := '{}';
  v_kept text[] := '{}';
  v_amount numeric := 0;
begin
  if v_owner is null or not (v_owner = auth.uid() or public.member_can(v_owner, 'orders_refund')) then raise exception 'NOT_ALLOWED'; end if;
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
$function$;

CREATE OR REPLACE FUNCTION public.stock_context(p_branch uuid, OUT o_owner uuid, OUT o_branch uuid, OUT o_who text)
 RETURNS record
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  o_owner := public.get_effective_owner_id();
  if o_owner is null or (auth.uid() <> o_owner and not public.member_can(o_owner, 'inventory_manage')) then raise exception 'NOT_ALLOWED'; end if;
  o_branch := coalesce(public.resolve_branch(o_owner, p_branch), public.default_branch(o_owner));
  if (select count(*) from branches where user_id = o_owner) > 1 and p_branch is null and public.my_branch_ids() is null then
    raise exception 'CHOOSE_LOCATION';
  end if;
  if o_branch is not null and not exists (select 1 from branches where id = o_branch and user_id = o_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if not public.can_access_branch(o_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  select coalesce(display_name, email) into o_who from salon_members where member_user_id = auth.uid() and owner_id = o_owner limit 1;
  o_who := coalesce(o_who, 'Owner');
end $function$;

CREATE OR REPLACE FUNCTION public.receipt_data(p_tx uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_owner uuid := public.get_effective_owner_id(); t pos_transactions;
begin
  select * into t from pos_transactions where id = p_tx;
  if not found or t.owner_id is distinct from v_owner or not public.can_access_branch(t.branch_id) then raise exception 'NOT_FOUND'; end if;
  -- the team sees receipts with Orders → open orders; whoever took the payment can print it for 12 hours
  if auth.uid() <> v_owner and not public.member_can(v_owner, 'orders_details')
     and not (t.created_by = auth.uid() and t.created_at > now() - interval '12 hours') then raise exception 'NOT_ALLOWED'; end if;
  return public.receipt_json(p_tx);
end;
$function$;
CREATE OR REPLACE FUNCTION public.client_save_details(p_key text, p_name text, p_phone text, p_email text, p_birthday date, p_notes text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_id uuid;
  v_name text;
begin
  if v_owner is null or public.phone_key(p_key) is null then raise exception 'NOT_ALLOWED'; end if;
  if not public.has_any_perm(v_owner, array['clients_edit', 'walkin', 'appointments', 'calendar']) then raise exception 'NOT_ALLOWED'; end if;
  select id into v_id from clients where user_id = v_owner and phone_key(phone) = phone_key(p_key) order by created_at desc limit 1;
  if v_id is null then
    v_name := coalesce(nullif(trim(p_name), ''), 'Client ' || right(phone_key(p_key), 4));
    insert into clients(user_id, name, phone, email, birthday, notes)
    values (v_owner, v_name, nullif(trim(p_phone), ''), nullif(trim(p_email), ''), p_birthday, nullif(trim(p_notes), ''));
  else
    update clients set name = coalesce(nullif(trim(p_name), ''), name), email = nullif(trim(p_email), ''),
           birthday = p_birthday, notes = nullif(trim(p_notes), '')
     where id = v_id;
  end if;
end;
$function$;
