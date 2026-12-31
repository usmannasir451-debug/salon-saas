-- ════════════════════════════════════════════════════════════════════════════
-- 1 Jan 2027 — Booking website builder
--   1. booking_sites: each salon's website design (a draft and the published copy)
--   2. Checks: colours, picture addresses (only the salon's own uploads), links, sizes
--   3. Owner functions: get / save draft / publish / discard / reset / live preview data
--   4. booking_page(slug) now also returns the published design + memberships, packages, offers
--   5. Booking link names: availability check, change, and old links keep working (redirect)
--   6. Storage bucket "booking-site" (pictures, 5 MB, JPG/PNG/WebP, each salon writes only its own folder)
-- Safe to run more than once. Nothing changes for a salon until it publishes a design.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Table ───────────────────────────────────────────────────────────────
create table if not exists public.booking_sites (
  owner_id uuid primary key references public.profiles(id) on delete cascade,
  draft jsonb not null default '{}'::jsonb,
  published jsonb,                       -- null = never published: the page uses the default design
  published_at timestamptz,
  draft_updated_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
alter table public.booking_sites drop constraint if exists booking_sites_size;
alter table public.booking_sites add constraint booking_sites_size
  check (pg_column_size(draft) < 65536 and (published is null or pg_column_size(published) < 65536));

alter table public.booking_sites enable row level security;
drop policy if exists "booking_sites_owner_read" on public.booking_sites;
-- the salon owner may read their own row; all writes go through the functions below (they validate)
create policy "booking_sites_owner_read" on public.booking_sites for select to authenticated using (owner_id = auth.uid());
revoke all on public.booking_sites from anon, authenticated;
grant select on public.booking_sites to authenticated;
grant all on public.booking_sites to service_role;

-- old booking links that still lead to the salon after the link name changes
create table if not exists public.booking_slug_aliases (
  slug text primary key,
  owner_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists idx_booking_slug_aliases_owner on public.booking_slug_aliases (owner_id);
alter table public.booking_slug_aliases enable row level security;
revoke all on public.booking_slug_aliases from anon, authenticated;
grant all on public.booking_slug_aliases to service_role;

-- ─── 2. Checks ──────────────────────────────────────────────────────────────
-- A picture must be one of this salon's own uploads (booking-site or logos folder of the salon).
create or replace function public.booking_site_img_ok(p_owner uuid, p_url text)
returns boolean language sql immutable set search_path = public as $$
  select p_url is null or p_url = ''
      or (length(p_url) <= 600
          and p_url ~ '^https?://[^[:space:]"''<>\\]+$'
          and (strpos(p_url, '/storage/v1/object/public/booking-site/' || p_owner::text || '/') > 0
               or strpos(p_url, '/storage/v1/object/public/logos/' || p_owner::text || '/') > 0))
$$;

create or replace function public.booking_site_check(p_owner uuid, p jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare k text; v jsonb; x jsonb; n int := 0;
begin
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'INVALID_SITE'; end if;
  if pg_column_size(p) > 60000 then raise exception 'SITE_TOO_LARGE'; end if;
  -- no text longer than 2,000 characters anywhere
  if exists (select 1 from jsonb_path_query(p, 'strict $.**') s where jsonb_typeof(s) = 'string' and length(s #>> '{}') > 2000) then
    raise exception 'TEXT_TOO_LONG';
  end if;
  -- colours: #rrggbb only
  if p ? 'colors' then
    if jsonb_typeof(p -> 'colors') <> 'object' then raise exception 'INVALID_COLOR'; end if;
    for k, v in select * from jsonb_each(p -> 'colors') loop
      if jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^#[0-9a-fA-F]{6}$' then raise exception 'INVALID_COLOR'; end if;
    end loop;
  end if;
  -- pictures: only this salon's own uploads
  if not public.booking_site_img_ok(p_owner, p #>> '{content,logo}') or not public.booking_site_img_ok(p_owner, p #>> '{content,hero}') then
    raise exception 'INVALID_IMAGE';
  end if;
  if p #> '{content,gallery}' is not null and jsonb_typeof(p #> '{content,gallery}') <> 'null' then
    if jsonb_typeof(p #> '{content,gallery}') <> 'array' or jsonb_array_length(p #> '{content,gallery}') > 12 then raise exception 'INVALID_IMAGE'; end if;
    for x in select * from jsonb_array_elements(p #> '{content,gallery}') loop
      n := n + 1;
      if jsonb_typeof(x) <> 'object' or coalesce(x ->> 'url', '') = '' or not public.booking_site_img_ok(p_owner, x ->> 'url')
         or length(coalesce(x ->> 'caption', '')) > 120 then
        raise exception 'INVALID_IMAGE';
      end if;
    end loop;
  end if;
  -- links: https only; phone-like fields digits/spaces/+()-; email shape
  if p ? 'contact' then
    if jsonb_typeof(p -> 'contact') <> 'object' then raise exception 'INVALID_LINK'; end if;
    for k, v in select * from jsonb_each(p -> 'contact') loop
      if jsonb_typeof(v) = 'null' or (v #>> '{}') = '' then continue; end if;
      if jsonb_typeof(v) <> 'string' then raise exception 'INVALID_LINK'; end if;
      if k in ('phone', 'whatsapp') then
        if (v #>> '{}') !~ '^[+0-9 ()-]{3,25}$' then raise exception 'INVALID_PHONE'; end if;
      elsif k = 'email' then
        if length(v #>> '{}') > 120 or (v #>> '{}') !~ '^[^[:space:]@<>"]+@[^[:space:]@<>"]+\.[^[:space:]@<>"]+$' then raise exception 'INVALID_EMAIL'; end if;
      elsif k = 'address' then
        if length(v #>> '{}') > 300 then raise exception 'TEXT_TOO_LONG'; end if;
      else
        if length(v #>> '{}') > 300 or (v #>> '{}') !~ '^https://[^[:space:]"''<>\\]+$' then raise exception 'INVALID_LINK'; end if;
      end if;
    end loop;
  end if;
  return p;
end $$;

-- ─── 3. Public page data (core, without the website design) ────────────────
CREATE OR REPLACE FUNCTION public.booking_page_core(p_owner uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_owner uuid := p_owner;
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
      'today', public.op_today(p.id, null),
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
    'staff', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'title', st.designation, 'photo', public.customer_photo(p.id, st.photo_url),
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
    'hours', coalesce((select jsonb_agg(jsonb_build_object('branch_id', h.branch_id, 'weekday', h.weekday, 'opens', to_char(h.opens, 'HH24:MI'), 'closes', to_char(h.closes, 'HH24:MI'), 'opens2', to_char(h.opens2, 'HH24:MI'), 'closes2', to_char(h.closes2, 'HH24:MI')) order by h.weekday)
                         from public.business_hours h where h.owner_id = v_owner and h.is_open), '[]'::jsonb)
  ) into v
  from public.profiles p where p.id = v_owner;
  return v;
end;
$function$;

-- the published (or draft, for the owner's preview) design + what the salon sells besides services
create or replace function public.booking_site_public(p_owner uuid, p_draft boolean default false)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'config', (select case when p_draft then bs.draft else bs.published end from public.booking_sites bs where bs.owner_id = p_owner),
    'published_at', (select bs.published_at from public.booking_sites bs where bs.owner_id = p_owner),
    'slug', (select p.booking_slug from public.profiles p where p.id = p_owner),
    'country', (select p.country from public.profiles p where p.id = p_owner),
    'memberships', coalesce((select jsonb_agg(jsonb_build_object(
          'id', m.id, 'name', m.name, 'description', m.description, 'price', m.price, 'period', m.billing_period,
          'discount', m.discount_percentage,
          'services', coalesce((select jsonb_agg(e ->> 'service_name') from jsonb_array_elements(case when jsonb_typeof(m.services_included) = 'array' then m.services_included else '[]'::jsonb end) e where coalesce(e ->> 'service_name', '') <> ''), '[]'::jsonb))
        order by m.price, m.name)
      from public.membership_plans m where m.owner_id = p_owner and m.is_active and m.type = 'service_based'), '[]'::jsonb),
    'packages', coalesce((select jsonb_agg(jsonb_build_object(
          'id', k.id, 'name', k.name, 'description', k.description, 'price', k.price, 'validity_days', k.validity_days,
          'services', coalesce((select jsonb_agg(coalesce(e ->> 'service_name', '') || case when coalesce((e ->> 'quantity')::int, 1) > 1 then ' × ' || (e ->> 'quantity') else '' end)
                                  from jsonb_array_elements(case when jsonb_typeof(k.services_included) = 'array' then k.services_included else '[]'::jsonb end) e where coalesce(e ->> 'service_name', '') <> ''), '[]'::jsonb))
        order by k.price, k.name)
      from public.packages k where k.owner_id = p_owner and k.is_active), '[]'::jsonb),
    'deals', coalesce((select jsonb_agg(jsonb_build_object(
          'id', d.id, 'name', d.name, 'description', d.description, 'price', d.price, 'validity_days', d.validity_days,
          'services', coalesce((select jsonb_agg(s.name order by s.name) from public.deal_services ds join public.services s on s.id = ds.service_id where ds.deal_id = d.id), '[]'::jsonb))
        order by d.price, d.name)
      from public.deals d where d.user_id = p_owner and d.is_active), '[]'::jsonb)
  )
$$;

-- 4. Public: page data + design (same signature as before; checkin_page keeps working)
create or replace function public.booking_page(p_slug text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_owner uuid := public.booking_owner(p_slug);
  v jsonb;
begin
  if v_owner is null then return null; end if;
  v := public.booking_page_core(v_owner);
  if v is null then return null; end if;
  return v || jsonb_build_object('site', public.booking_site_public(v_owner, false));
end $$;

-- ─── 5. Owner functions ─────────────────────────────────────────────────────
-- Only the salon owner (not team logins) designs the website.
create or replace function public.booking_site_owner()
returns uuid language plpgsql stable security definer set search_path = public as $$
declare v uuid := auth.uid();
begin
  if v is null or public.get_effective_owner_id() is distinct from v or not exists (select 1 from public.profiles where id = v) then
    raise exception 'NOT_ALLOWED';
  end if;
  return v;
end $$;

create or replace function public.booking_site_get()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner(); bs public.booking_sites;
begin
  select * into bs from public.booking_sites where owner_id = v_owner;
  return (select jsonb_build_object(
    'draft', coalesce(bs.draft, '{}'::jsonb), 'published', bs.published, 'published_at', bs.published_at,
    'draft_updated_at', bs.draft_updated_at,
    'has_changes', bs.owner_id is not null and bs.draft is distinct from coalesce(bs.published, '{}'::jsonb),
    'slug', p.booking_slug, 'enabled', coalesce(p.booking_enabled, false), 'name', p.salon_name, 'logo', p.salon_logo_url,
    'phone', p.salon_phone, 'address', p.salon_address, 'active', public.account_is_active(p.id))
    from public.profiles p where p.id = v_owner);
end $$;

create or replace function public.booking_site_save(p_draft jsonb)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner(); v_at timestamptz := now();
begin
  perform public.booking_site_check(v_owner, p_draft);
  insert into public.booking_sites (owner_id, draft, draft_updated_at) values (v_owner, p_draft, v_at)
  on conflict (owner_id) do update set draft = excluded.draft, draft_updated_at = excluded.draft_updated_at;
  return v_at;
end $$;

create or replace function public.booking_site_publish(p_draft jsonb default null)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner(); v_at timestamptz := now(); v jsonb;
begin
  if p_draft is not null then perform public.booking_site_save(p_draft); end if;
  select draft into v from public.booking_sites where owner_id = v_owner;
  v := coalesce(v, '{}'::jsonb);
  perform public.booking_site_check(v_owner, v);   -- checked again: rules may be stricter than when it was saved
  insert into public.booking_sites (owner_id, draft, published, published_at, draft_updated_at) values (v_owner, v, v, v_at, v_at)
  on conflict (owner_id) do update set published = excluded.published, published_at = excluded.published_at;
  return v_at;
end $$;

-- throw away unpublished changes (back to what is live)
create or replace function public.booking_site_discard()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner(); v jsonb;
begin
  update public.booking_sites set draft = coalesce(published, '{}'::jsonb), draft_updated_at = now() where owner_id = v_owner returning draft into v;
  return coalesce(v, '{}'::jsonb);
end $$;

-- start again from the default design (a draft: the live page changes only when published)
create or replace function public.booking_site_reset()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner();
begin
  insert into public.booking_sites (owner_id, draft, draft_updated_at) values (v_owner, '{}'::jsonb, now())
  on conflict (owner_id) do update set draft = '{}'::jsonb, draft_updated_at = now();
  return '{}'::jsonb;
end $$;

-- everything the live preview needs: the real page data (even while online booking is off) + the draft
create or replace function public.booking_site_preview()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner(); v jsonb;
begin
  v := public.booking_page_core(v_owner);
  if v is null then return null; end if;
  return v || jsonb_build_object('site', public.booking_site_public(v_owner, true));
end $$;

-- ─── 6. Booking link names ──────────────────────────────────────────────────
create or replace function public.booking_slug_reserved(p_slug text)
returns boolean language sql immutable as $$
  select lower(p_slug) = any (array['admin','api','app','book','booking','billing','support','help','login','signup','snipforce',
    'pricing','demo','about','contact','settings','dashboard','www','mail','test','preview','my-booking'])
$$;

-- available | yours | taken | reserved | invalid
create or replace function public.booking_slug_status(p_slug text)
returns text language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner(); s text := lower(coalesce(p_slug, ''));
begin
  if s !~ '^[a-z0-9]([a-z0-9-]{1,38})[a-z0-9]$' then return 'invalid'; end if;
  if public.booking_slug_reserved(s) then return 'reserved'; end if;
  if exists (select 1 from public.profiles where lower(booking_slug) = s and id = v_owner) then return 'yours'; end if;
  if exists (select 1 from public.profiles where lower(booking_slug) = s and id <> v_owner)
     or exists (select 1 from public.booking_slug_aliases where slug = s and owner_id <> v_owner) then return 'taken'; end if;
  return 'available';
end $$;

create or replace function public.booking_set_slug(p_slug text)
returns text language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.booking_site_owner(); s text := lower(coalesce(p_slug, '')); st text;
begin
  st := public.booking_slug_status(s);
  if st = 'yours' then return s; end if;
  if st <> 'available' then raise exception 'SLUG_%', upper(st); end if;
  update public.profiles set booking_slug = s where id = v_owner;
  return s;
end $$;

-- keeps old link names working and stops another salon from taking them
create or replace function public.booking_slug_alias_trg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.booking_slug is not null and exists (select 1 from public.booking_slug_aliases a where a.slug = lower(new.booking_slug) and a.owner_id <> new.id) then
    raise exception 'SLUG_TAKEN';
  end if;
  if old.booking_slug is not null and lower(old.booking_slug) is distinct from lower(new.booking_slug) then
    insert into public.booking_slug_aliases (slug, owner_id) values (lower(old.booking_slug), new.id)
    on conflict (slug) do update set created_at = now() where public.booking_slug_aliases.owner_id = excluded.owner_id;
    -- keep the 5 most recent old names per salon
    delete from public.booking_slug_aliases a where a.owner_id = new.id and a.slug in (
      select slug from public.booking_slug_aliases where owner_id = new.id order by created_at desc offset 5);
  end if;
  if new.booking_slug is not null then
    delete from public.booking_slug_aliases where slug = lower(new.booking_slug) and owner_id = new.id;
  end if;
  return new;
end $$;
drop trigger if exists trg_booking_slug_alias on public.profiles;
create trigger trg_booking_slug_alias before update of booking_slug on public.profiles
  for each row when (old.booking_slug is distinct from new.booking_slug) execute function public.booking_slug_alias_trg();

-- public: an old link name → the salon's current one (null when unknown or booking is off)
create or replace function public.booking_slug_redirect(p_slug text)
returns text language sql stable security definer set search_path = public as $$
  select p.booking_slug from public.booking_slug_aliases a join public.profiles p on p.id = a.owner_id
   where a.slug = lower(p_slug) and p.booking_enabled and p.booking_slug is not null and public.account_is_active(p.id)
   limit 1
$$;

-- ─── Permissions ────────────────────────────────────────────────────────────
revoke all on function public.booking_page_core(uuid) from public, anon, authenticated;
revoke all on function public.booking_site_public(uuid, boolean) from public, anon, authenticated;
revoke all on function public.booking_site_check(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.booking_site_img_ok(uuid, text) from public, anon, authenticated;
revoke all on function public.booking_site_owner() from public, anon, authenticated;
revoke all on function public.booking_slug_alias_trg() from public, anon, authenticated;
revoke all on function public.booking_slug_reserved(text) from public, anon;
grant execute on function public.booking_page(text) to anon, authenticated;
grant execute on function public.booking_slug_redirect(text) to anon, authenticated;
revoke all on function public.booking_site_get() from public, anon;
revoke all on function public.booking_site_save(jsonb) from public, anon;
revoke all on function public.booking_site_publish(jsonb) from public, anon;
revoke all on function public.booking_site_discard() from public, anon;
revoke all on function public.booking_site_reset() from public, anon;
revoke all on function public.booking_site_preview() from public, anon;
revoke all on function public.booking_slug_status(text) from public, anon;
revoke all on function public.booking_set_slug(text) from public, anon;
grant execute on function public.booking_site_get(), public.booking_site_save(jsonb), public.booking_site_publish(jsonb),
  public.booking_site_discard(), public.booking_site_reset(), public.booking_site_preview(),
  public.booking_slug_status(text), public.booking_set_slug(text) to authenticated;

-- ─── 7. Pictures ────────────────────────────────────────────────────────────
-- Public bucket "booking-site", path <salon id>/<kind>-<time>.<ext>; only the salon owner writes inside their own folder.
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values ('booking-site', 'booking-site', true)
    on conflict (id) do update set public = true;
    if exists (select 1 from information_schema.columns where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
      execute $u$update storage.buckets set file_size_limit = 5242880, allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'] where id = 'booking-site'$u$;
    end if;
    execute 'drop policy if exists "booking site read" on storage.objects';
    execute 'create policy "booking site read" on storage.objects for select using (bucket_id = ''booking-site'')';
    execute 'drop policy if exists "booking site write" on storage.objects';
    execute $p$create policy "booking site write" on storage.objects for insert to authenticated
      with check (bucket_id = 'booking-site' and (storage.foldername(name))[1] = auth.uid()::text
                  and public.get_effective_owner_id() = auth.uid())$p$;
    execute 'drop policy if exists "booking site change" on storage.objects';
    execute $p$create policy "booking site change" on storage.objects for update to authenticated
      using (bucket_id = 'booking-site' and (storage.foldername(name))[1] = auth.uid()::text and public.get_effective_owner_id() = auth.uid())$p$;
    execute 'drop policy if exists "booking site delete" on storage.objects';
    execute $p$create policy "booking site delete" on storage.objects for delete to authenticated
      using (bucket_id = 'booking-site' and (storage.foldername(name))[1] = auth.uid()::text and public.get_effective_owner_id() = auth.uid())$p$;
  end if;
end $$;
