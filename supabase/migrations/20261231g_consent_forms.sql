-- ═════════════════════════════════════════════════════════════════════════════
-- Consultation and consent forms (31 Dec 2026). Run after 20261231f. Safe to run twice.
--
-- * form_templates: what the salon asks. Each can be needed for some services, for all, or sent by hand;
--   signed once, before every visit, or again after N months.
-- * client_forms: one row per form a client was asked to fill in. The client opens it with a private link
--   (or fills it in on the salon's tablet). When it's signed, the questions, answers and wording are frozen
--   in the row and can't be changed afterwards, only marked as withdrawn (void) or erased by the owner.
-- * Answers are health data: reading them needs the "forms" permission, and people who only see their own
--   bookings see only their own clients' forms. Everyone who works with bookings can see whether a form is signed.
-- * No direct access to client_forms: everything goes through the functions below.
-- ═════════════════════════════════════════════════════════════════════════════

-- ─── 1. Tables ──────────────────────────────────────────────────────────────
create table if not exists public.form_templates (
  id                uuid primary key default gen_random_uuid(),
  owner_id          uuid not null references public.profiles(id) on delete cascade,
  name              text not null check (length(btrim(name)) between 1 and 120),
  intro             text,
  fields            jsonb not null default '[]'::jsonb check (jsonb_typeof(fields) = 'array'),
  consent_text      text,
  require_signature boolean not null default true,
  applies           text not null default 'manual' check (applies in ('manual', 'services', 'all')),
  service_ids       uuid[] not null default '{}',
  repeat_rule       text not null default 'once' check (repeat_rule in ('once', 'visit', 'months')),
  valid_months      integer check (valid_months between 1 and 60),
  is_active         boolean not null default true,
  version           integer not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (repeat_rule <> 'months' or valid_months is not null)
);
create index if not exists idx_form_templates_owner on public.form_templates (owner_id) where is_active;
alter table public.form_templates enable row level security;
drop policy if exists "Team reads form templates" on public.form_templates;
create policy "Team reads form templates" on public.form_templates for select
  using (owner_id = (select public.get_effective_owner_id()) and public.has_any_perm(owner_id, array['forms', 'forms_manage']));
-- no write policy on purpose: templates are saved through form_template_save(), which checks them
grant select, insert, update, delete on public.form_templates to authenticated;
grant select, insert, update, delete on public.form_templates to service_role;
grant select on public.form_templates to anon;

create table if not exists public.client_forms (
  id             uuid primary key default gen_random_uuid(),
  owner_id       uuid not null references public.profiles(id) on delete cascade,
  branch_id      uuid references public.branches(id) on delete set null,
  template_id    uuid references public.form_templates(id) on delete set null,
  form_name      text not null,
  client_id      uuid references public.clients(id) on delete set null,
  client_name    text not null,
  client_phone   text,
  appointment_id uuid references public.appointments(id) on delete set null,
  token          uuid not null default gen_random_uuid() unique,
  status         text not null default 'pending' check (status in ('pending', 'signed', 'void', 'skipped')),
  snapshot       jsonb,          -- the exact questions and wording that were signed
  answers        jsonb,          -- by question id
  alerts         jsonb not null default '[]'::jsonb,   -- answers the salon asked to be warned about
  signed_name    text,
  signature      text,           -- small PNG drawn by the client
  signed_at      timestamptz,
  signed_in_salon boolean not null default false,
  expires_on     date,
  sent_at        timestamptz,
  void_reason    text,
  voided_at      timestamptz,
  voided_by      uuid,
  created_by     uuid,
  created_at     timestamptz not null default now()
);
create index if not exists idx_client_forms_phone on public.client_forms (owner_id, (public.phone_key(client_phone)));
create index if not exists idx_client_forms_appt on public.client_forms (appointment_id);
create index if not exists idx_client_forms_client on public.client_forms (client_id);
create index if not exists idx_client_forms_list on public.client_forms (owner_id, status, created_at desc);
alter table public.client_forms enable row level security;
-- no policies on purpose: nobody reads or writes this table directly, only through the functions below
grant select, insert, update, delete on public.client_forms to authenticated;
grant select, insert, update, delete on public.client_forms to service_role;
grant select on public.client_forms to anon;

-- What was signed never changes.
create or replace function public.client_form_lock()
returns trigger language plpgsql set search_path = public as $$
begin
  if old.signed_at is not null and (
       new.snapshot is distinct from old.snapshot or new.answers is distinct from old.answers or new.alerts is distinct from old.alerts
    or new.signed_name is distinct from old.signed_name or new.signature is distinct from old.signature or new.signed_at is distinct from old.signed_at
    or new.form_name is distinct from old.form_name or new.client_name is distinct from old.client_name or new.expires_on is distinct from old.expires_on
    or new.owner_id is distinct from old.owner_id or new.status not in ('signed', 'void') or (old.status = 'void' and new.status <> 'void')) then
    raise exception 'FORM_LOCKED';
  end if;
  return new;
end $$;
drop trigger if exists trg_client_form_lock on public.client_forms;
create trigger trg_client_form_lock before update on public.client_forms for each row execute function public.client_form_lock();

-- The bell can say a form needs a look (never what was answered).
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('new_appointment', 'payment_received', 'new_review', 'low_inventory', 'staff_birthday', 'form_signed'));

-- ─── 2. Permissions ─────────────────────────────────────────────────────────
-- "forms" = see and send clients' forms; "forms_manage" = write the forms and withdraw signed ones.
-- Health answers: only supervisors get it automatically; the owner ticks it for others. Once per role (marker 'f1').
update public.team_roles r set permissions = (
  select array(select distinct x from unnest(
    r.permissions || case when 'supervise' = any (r.permissions) then array['forms', 'forms_manage'] else '{}'::text[] end || array['f1']) x order by 1))
 where not ('f1' = any (r.permissions));
update public.salon_members m set permissions = to_jsonb(array(select distinct x from unnest(
    array(select jsonb_array_elements_text(coalesce(m.permissions, '[]'::jsonb)))
    || case when coalesce(m.permissions, '[]'::jsonb) ? 'supervise' then array['forms', 'forms_manage'] else '{}'::text[] end
    || array['f1']) x order by 1))
 where m.role_id is null and m.permissions is not null and jsonb_typeof(m.permissions) = 'array' and not (m.permissions ? 'f1');

-- May the signed-in person read this form's answers?
create or replace function public.form_readable(f public.client_forms)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare v_mine uuid[]; v_staff uuid; v_own boolean := false; v_key text := public.phone_key(f.client_phone);
begin
  if f.owner_id is distinct from public.get_effective_owner_id() or not public.has_perm(f.owner_id, 'forms') then return false; end if;
  if auth.uid() = f.owner_id or public.is_service_role() then return true; end if;
  if f.created_by = auth.uid() then return true; end if;
  -- "own appointments only": the client must have a booking with them
  select m.staff_id, m.role = 'staff' into v_staff, v_own from salon_members m
   where m.member_user_id = auth.uid() and m.owner_id = f.owner_id and m.status = 'active' limit 1;
  if coalesce(v_own, false) then
    return v_staff is not null and exists (
      select 1 from appointments a where a.user_id = f.owner_id and a.staff_id = v_staff and coalesce(a.status, '') <> 'cancelled'
         and (a.id = f.appointment_id or (v_key is not null and public.phone_key(a.client_phone) = v_key)));
  end if;
  -- the form's location, or a location that also serves this client
  v_mine := public.my_branch_ids();
  return v_mine is null or f.branch_id = any (v_mine)
      or exists (select 1 from clients c where c.user_id = f.owner_id and c.branch_ids && v_mine
                    and (c.id = f.client_id or (v_key is not null and public.phone_key(c.phone) = v_key)));
end $$;

-- ─── 3. Templates ───────────────────────────────────────────────────────────
-- Checks a list of questions and returns it tidied. Types: heading, text, long, yes_no, single, multi, date.
create or replace function public.form_fields_clean(p jsonb)
returns jsonb language plpgsql immutable set search_path = public as $$
declare x jsonb; v_out jsonb := '[]'::jsonb; v_type text; v_label text; v_id text; v_ids text[] := '{}'; v_opts jsonb;
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 60 then raise exception 'INVALID_FORM'; end if;
  for x in select value from jsonb_array_elements(p) loop
    v_type := x ->> 'type'; v_label := btrim(coalesce(x ->> 'label', '')); v_id := coalesce(x ->> 'id', '');
    if v_type is null or v_type not in ('heading', 'text', 'long', 'yes_no', 'single', 'multi', 'date')
       or v_label = '' or length(v_label) > 500 or v_id !~ '^[A-Za-z0-9_-]{1,40}$' or v_id = any (v_ids) then raise exception 'INVALID_FORM'; end if;
    v_ids := v_ids || v_id;
    v_opts := '[]'::jsonb;
    if v_type in ('single', 'multi') then
      select coalesce(jsonb_agg(o order by n), '[]'::jsonb) into v_opts from (
        select btrim(value) as o, min(ordinality) as n
          from jsonb_array_elements_text(case when jsonb_typeof(x -> 'options') = 'array' then x -> 'options' else '[]'::jsonb end) with ordinality
         where btrim(value) <> '' group by btrim(value)) t;
      if jsonb_array_length(v_opts) not between 1 and 30 or exists (select 1 from jsonb_array_elements_text(v_opts) o where length(o) > 200) then raise exception 'INVALID_FORM'; end if;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'id', v_id, 'type', v_type, 'label', v_label,
      'help', nullif(left(btrim(coalesce(x ->> 'help', '')), 500), ''),
      'required', case when v_type <> 'heading' then coalesce((x ->> 'required')::boolean, false) end,
      'alert', case when v_type = 'yes_no' then coalesce((x ->> 'alert')::boolean, false) end,
      'details', case when v_type = 'yes_no' then coalesce((x ->> 'details')::boolean, false) end,
      'options', case when v_type in ('single', 'multi') then v_opts end)));
  end loop;
  return v_out;
end $$;

create or replace function public.form_template_save(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id();
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_name text := btrim(coalesce(p ->> 'name', ''));
  v_intro text := nullif(btrim(coalesce(p ->> 'intro', '')), '');
  v_consent text := nullif(btrim(coalesce(p ->> 'consent_text', '')), '');
  v_fields jsonb := public.form_fields_clean(p -> 'fields');
  v_applies text := coalesce(p ->> 'applies', 'manual');
  v_repeat text := coalesce(p ->> 'repeat_rule', 'once');
  v_months int := nullif(p ->> 'valid_months', '')::int;
  v_sign boolean := coalesce((p ->> 'require_signature')::boolean, true);
  v_services uuid[];
  t form_templates%rowtype;
begin
  if v_owner is null or not public.has_perm(v_owner, 'forms_manage') then raise exception 'NOT_ALLOWED'; end if;
  if v_name = '' or length(v_name) > 120 or length(coalesce(v_intro, '')) > 4000 or length(coalesce(v_consent, '')) > 12000
     or v_applies not in ('manual', 'services', 'all') or v_repeat not in ('once', 'visit', 'months')
     or (v_repeat = 'months' and (v_months is null or v_months not between 1 and 60)) then raise exception 'INVALID_FORM'; end if;
  -- a form needs something to answer or something to agree to
  if v_consent is null and not exists (select 1 from jsonb_array_elements(v_fields) f where f ->> 'type' <> 'heading') then raise exception 'EMPTY_FORM'; end if;
  select coalesce(array_agg(s.id), '{}') into v_services from services s
   where s.user_id = v_owner and v_applies = 'services'
     and s.id::text in (select jsonb_array_elements_text(case when jsonb_typeof(p -> 'service_ids') = 'array' then p -> 'service_ids' else '[]'::jsonb end));
  if v_applies = 'services' and cardinality(v_services) = 0 then raise exception 'CHOOSE_SERVICES'; end if;
  if v_repeat <> 'months' then v_months := null; end if;

  if v_id is null then
    if (select count(*) from form_templates where owner_id = v_owner) >= 100 then raise exception 'TOO_MANY_FORMS'; end if;
    insert into form_templates (owner_id, name, intro, fields, consent_text, require_signature, applies, service_ids, repeat_rule, valid_months, is_active)
    values (v_owner, v_name, v_intro, v_fields, v_consent, v_sign, v_applies, v_services, v_repeat, v_months, coalesce((p ->> 'is_active')::boolean, true))
    returning id into v_id;
  else
    select * into t from form_templates where id = v_id and owner_id = v_owner for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    update form_templates set name = v_name, intro = v_intro, fields = v_fields, consent_text = v_consent, require_signature = v_sign,
           applies = v_applies, service_ids = v_services, repeat_rule = v_repeat, valid_months = v_months,
           is_active = coalesce((p ->> 'is_active')::boolean, t.is_active), updated_at = now(),
           -- a new version whenever the client would read something different
           version = t.version + case when (t.name, t.intro, t.fields, t.consent_text, t.require_signature) is distinct from (v_name, v_intro, v_fields, v_consent, v_sign) then 1 else 0 end
     where id = v_id;
  end if;
  return v_id;
end $$;

-- Deletes a template and what's still waiting for it. Signed forms stay: they carry their own copy of the wording.
create or replace function public.form_template_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null or not public.has_perm(v_owner, 'forms_manage') then raise exception 'NOT_ALLOWED'; end if;
  if not exists (select 1 from form_templates where id = p_id and owner_id = v_owner) then raise exception 'NOT_FOUND'; end if;
  delete from client_forms where template_id = p_id and owner_id = v_owner and status in ('pending', 'skipped');
  delete from form_templates where id = p_id and owner_id = v_owner;
end $$;

-- ─── 4. Which forms a booking needs ─────────────────────────────────────────
-- Internal: the forms this booking needs, creating the missing links. A booking for several people is one booking.
create or replace function public.booking_forms(p_appt uuid)
returns table (template_id uuid, form_id uuid) language plpgsql security definer set search_path = public as $$
declare
  a appointments%rowtype; t form_templates%rowtype; v_appts uuid[]; v_services uuid[]; v_key text; v_client uuid; v_form uuid; v_open boolean;
begin
  select * into a from appointments where id = p_appt;
  if not found or not public.salon_feature(a.user_id, 'forms') then return; end if;
  select array_agg(x.id order by x.appointment_date, x.appointment_time, x.id) into v_appts from appointments x
   where x.id = a.id or (a.group_id is not null and x.group_id = a.group_id and x.user_id = a.user_id);
  select array_agg(distinct s) into v_services from (
    select x.service_id as s from appointment_services x where x.appointment_id = any (v_appts)
    union select x.service_id from appointments x where x.id = any (v_appts)) q where s is not null;
  v_key := public.phone_key(a.client_phone);
  v_open := coalesce(a.status, 'pending') in ('pending', 'confirmed', 'arrived', 'in_service');
  -- one at a time per client, so two screens opened together don't create the same form twice
  perform pg_advisory_xact_lock(hashtextextended('forms' || a.user_id::text || coalesce(v_key, a.id::text), 0));
  if v_key is not null then
    select c.id into v_client from clients c where c.user_id = a.user_id and public.phone_key(c.phone) = v_key order by c.created_at desc limit 1;
  end if;

  for t in select * from form_templates ft where ft.owner_id = a.user_id and ft.is_active
             and (ft.applies = 'all' or (ft.applies = 'services' and ft.service_ids && coalesce(v_services, '{}'))) order by ft.created_at, ft.id loop
    -- signed and still valid on the day of the visit?
    select f.id into v_form from client_forms f
     where f.owner_id = a.user_id and f.template_id = t.id and f.status = 'signed'
       and case when t.repeat_rule = 'visit' then f.appointment_id = any (v_appts)
                else (f.appointment_id = any (v_appts) or (v_key is not null and public.phone_key(f.client_phone) = v_key) or f.client_id = v_client)
                     and (f.expires_on is null or f.expires_on >= a.appointment_date) end
     order by f.signed_at desc limit 1;
    if v_form is null then
      -- marked "not needed" for this booking?
      select f.id into v_form from client_forms f where f.owner_id = a.user_id and f.template_id = t.id and f.status = 'skipped' and f.appointment_id = any (v_appts) limit 1;
    end if;
    if v_form is null then
      select f.id into v_form from client_forms f
       where f.owner_id = a.user_id and f.template_id = t.id and f.status = 'pending'
         and case when t.repeat_rule = 'visit' then f.appointment_id = any (v_appts)
                  else f.appointment_id = any (v_appts) or (v_key is not null and public.phone_key(f.client_phone) = v_key) or f.client_id = v_client end
       order by f.created_at desc limit 1;
      if v_form is null and v_open then
        insert into client_forms (owner_id, branch_id, template_id, form_name, client_id, client_name, client_phone, appointment_id)
        values (a.user_id, a.branch_id, t.id, t.name, v_client, a.client_name, a.client_phone, a.id) returning id into v_form;
      end if;
    end if;
    if v_form is not null then template_id := t.id; form_id := v_form; return next; end if;
    v_form := null;
  end loop;

  -- forms sent by hand for this booking
  return query select f.template_id, f.id from client_forms f
    where f.appointment_id = any (v_appts) and f.status in ('pending', 'signed')
      and not exists (select 1 from form_templates ft where ft.id = f.template_id and ft.is_active
                        and (ft.applies = 'all' or (ft.applies = 'services' and ft.service_ids && coalesce(v_services, '{}'))));
end $$;

-- For the team, on a booking: which forms, signed or not. What to look out for only for people who may read forms.
create or replace function public.appointment_forms(p_appt uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); a appointments%rowtype; v_ids uuid[];
begin
  select * into a from appointments where id = p_appt and user_id = v_owner;
  if a.id is null or not public.can_access_branch(a.branch_id) or not public.has_any_perm(v_owner, array['appointments', 'calendar', 'forms']) then return '[]'::jsonb; end if;
  -- on its own first: rows it has just made aren't visible to the statement that made them
  select array_agg(b.form_id) into v_ids from public.booking_forms(p_appt) b;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'id', f.id, 'name', f.form_name, 'status', f.status, 'signed_at', f.signed_at, 'expires_on', f.expires_on, 'sent_at', f.sent_at,
      'token', case when f.status = 'pending' then f.token end,
      'can_open', public.form_readable(f),
      'flagged', f.status = 'signed' and jsonb_array_length(f.alerts) > 0,
      'alerts', case when f.status = 'signed' and public.form_readable(f) then f.alerts else '[]'::jsonb end) order by f.status <> 'pending', f.created_at)
    from client_forms f where f.id = any (v_ids)), '[]'::jsonb);
end $$;

-- For the client, on their private booking page and in the emails about the booking.
create or replace function public.manage_booking_forms(p_token uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_ids uuid[];
begin
  select id into v_id from appointments where manage_token = p_token;
  if v_id is null then return '[]'::jsonb; end if;
  select array_agg(b.form_id) into v_ids from public.booking_forms(v_id) b;
  return coalesce((select jsonb_agg(jsonb_build_object('name', f.form_name, 'status', f.status, 'token', case when f.status = 'pending' then f.token end) order by f.created_at)
    from client_forms f where f.id = any (v_ids) and f.status in ('pending', 'signed')), '[]'::jsonb);
end $$;

-- ─── 5. The client's side ───────────────────────────────────────────────────
create or replace function public.form_public(p_token uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f client_forms%rowtype; t form_templates%rowtype; p profiles%rowtype;
begin
  select * into f from client_forms where token = p_token;
  if not found or f.status in ('void', 'skipped') then return null; end if;
  select * into p from profiles where id = f.owner_id;
  select * into t from form_templates where id = f.template_id;
  if f.status = 'pending' and t.id is null then return null; end if;
  return jsonb_build_object(
    'business', jsonb_build_object('name', coalesce(p.salon_name, 'Your salon'), 'logo', p.salon_logo_url, 'phone', p.salon_phone, 'locale', coalesce(p.locale, 'en-US'), 'timezone', coalesce(p.salon_timezone, 'UTC')),
    'status', f.status, 'name', f.form_name, 'first_name', split_part(btrim(f.client_name), ' ', 1), 'signed_at', f.signed_at,
    -- a signed form's answers are never shown again through the link
    'form', case when f.status = 'pending' then jsonb_build_object('name', t.name, 'intro', t.intro, 'fields', t.fields, 'consent_text', t.consent_text,
                                                                   'require_signature', t.require_signature, 'version', t.version) end);
end $$;

create or replace function public.form_submit(p_token uuid, p_version integer, p_answers jsonb, p_signed_name text, p_signature text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  f client_forms%rowtype; t form_templates%rowtype; x jsonb; v jsonb; v_id text; v_type text; v_txt text; v_clean jsonb := '{}'::jsonb; v_alerts jsonb := '[]'::jsonb;
  v_name text := btrim(regexp_replace(coalesce(p_signed_name, ''), '\s+', ' ', 'g')); v_today date; v_details text; v_list jsonb;
begin
  select * into f from client_forms where token = p_token for update;
  if not found or f.status in ('void', 'skipped') then raise exception 'FORM_NOT_FOUND'; end if;
  if f.status = 'signed' then raise exception 'ALREADY_SIGNED'; end if;
  select * into t from form_templates where id = f.template_id;
  if not found then raise exception 'FORM_NOT_FOUND'; end if;
  -- the wording changed while it was open: the client must read the new one
  if p_version is distinct from t.version then raise exception 'FORM_CHANGED'; end if;
  if length(v_name) not between 2 and 120 then raise exception 'NAME_REQUIRED'; end if;
  if t.require_signature and p_signature is null then raise exception 'SIGNATURE_REQUIRED'; end if;
  if p_signature is not null and (length(p_signature) > 200000 or p_signature !~ '^data:image/png;base64,[A-Za-z0-9+/]+=*$') then raise exception 'INVALID_SIGNATURE'; end if;
  if p_answers is null or jsonb_typeof(p_answers) <> 'object' then raise exception 'INVALID_ANSWERS'; end if;

  -- only the questions on the form are kept, each checked for its type
  for x in select value from jsonb_array_elements(t.fields) loop
    v_type := x ->> 'type'; v_id := x ->> 'id'; v := p_answers -> v_id;
    continue when v_type = 'heading';
    if v is null or v = 'null'::jsonb or v = '""'::jsonb or v = '[]'::jsonb then
      if coalesce((x ->> 'required')::boolean, false) then raise exception 'ANSWER_REQUIRED' using detail = v_id; end if;
      continue;
    end if;
    if v_type in ('text', 'long', 'date', 'single') then
      if jsonb_typeof(v) <> 'string' then raise exception 'INVALID_ANSWERS' using detail = v_id; end if;
      v_txt := btrim(v #>> '{}');
      if v_txt = '' then
        if coalesce((x ->> 'required')::boolean, false) then raise exception 'ANSWER_REQUIRED' using detail = v_id; end if;
        continue;
      end if;
      if length(v_txt) > (case v_type when 'long' then 4000 else 500 end) then raise exception 'INVALID_ANSWERS' using detail = v_id; end if;
      if v_type = 'date' then
        begin v_txt := (v_txt::date)::text; exception when others then raise exception 'INVALID_ANSWERS' using detail = v_id; end;
      elsif v_type = 'single' and not (x -> 'options') ? v_txt then raise exception 'INVALID_ANSWERS' using detail = v_id;
      end if;
      v_clean := v_clean || jsonb_build_object(v_id, v_txt);
    elsif v_type = 'multi' then
      if jsonb_typeof(v) <> 'array' or exists (select 1 from jsonb_array_elements(v) e where jsonb_typeof(e) <> 'string' or not (x -> 'options') ? (e #>> '{}')) then raise exception 'INVALID_ANSWERS' using detail = v_id; end if;
      select jsonb_agg(o) into v_list from jsonb_array_elements_text(x -> 'options') o where v ? o;
      v_clean := v_clean || jsonb_build_object(v_id, v_list);
    elsif v_type = 'yes_no' then
      if jsonb_typeof(v) <> 'object' or jsonb_typeof(v -> 'yes') is distinct from 'boolean' then raise exception 'INVALID_ANSWERS' using detail = v_id; end if;
      v_details := case when (v ->> 'yes')::boolean and coalesce((x ->> 'details')::boolean, false) then nullif(left(btrim(coalesce(v ->> 'details', '')), 2000), '') end;
      v_clean := v_clean || jsonb_build_object(v_id, jsonb_strip_nulls(jsonb_build_object('yes', (v ->> 'yes')::boolean, 'details', v_details)));
      if (v ->> 'yes')::boolean and coalesce((x ->> 'alert')::boolean, false) then
        v_alerts := v_alerts || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('question', x ->> 'label', 'details', v_details)));
      end if;
    end if;
  end loop;

  select (now() at time zone coalesce(salon_timezone, 'UTC'))::date into v_today from profiles where id = f.owner_id;
  update client_forms set
    status = 'signed', form_name = t.name, answers = v_clean, alerts = v_alerts, signed_name = v_name, signature = p_signature, signed_at = now(),
    snapshot = jsonb_build_object('name', t.name, 'intro', t.intro, 'fields', t.fields, 'consent_text', t.consent_text, 'version', t.version),
    -- signed on the salon's own device by a signed-in team member's session?
    signed_in_salon = auth.uid() is not null and exists (select 1 where public.get_effective_owner_id() = f.owner_id),
    expires_on = case when t.repeat_rule = 'months' then (v_today + make_interval(months => t.valid_months))::date end
   where id = f.id;
  if jsonb_array_length(v_alerts) > 0 then
    insert into notifications (user_id, type, title, message, link)
    values (f.owner_id, 'form_signed', 'Form to check before the visit', f.client_name || ' signed “' || t.name || '” and gave an answer you asked to be warned about.', '/forms?open=' || f.id);
  end if;
  return jsonb_build_object('ok', true, 'name', t.name);
end $$;

-- ─── 6. The team's side ─────────────────────────────────────────────────────
create or replace function public.form_create(p_template uuid, p_client_name text, p_client_phone text default null, p_appt uuid default null, p_branch uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); t form_templates%rowtype; a appointments%rowtype; v_branch uuid := p_branch; v_key text; v_client uuid; f client_forms%rowtype;
        v_name text := btrim(coalesce(p_client_name, '')); v_phone text := nullif(btrim(coalesce(p_client_phone, '')), '');
begin
  if v_owner is null or not public.has_perm(v_owner, 'forms') or not public.salon_feature(v_owner, 'forms') then raise exception 'NOT_ALLOWED'; end if;
  select * into t from form_templates where id = p_template and owner_id = v_owner and is_active;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_appt is not null then
    select * into a from appointments where id = p_appt and user_id = v_owner;
    if a.id is null or not public.can_access_branch(a.branch_id) then raise exception 'NOT_FOUND'; end if;
    v_name := a.client_name; v_phone := a.client_phone; v_branch := a.branch_id;
  else
    v_branch := public.resolve_branch(v_owner, p_branch);
    if v_branch is not null and (not exists (select 1 from branches b where b.id = v_branch and b.user_id = v_owner) or not public.can_access_branch(v_branch)) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  end if;
  if v_name = '' or length(v_name) > 120 then raise exception 'NAME_REQUIRED'; end if;
  v_key := public.phone_key(v_phone);
  select c.id into v_client from clients c where v_key is not null and c.user_id = v_owner and public.phone_key(c.phone) = v_key order by c.created_at desc limit 1;
  -- the same form is already waiting for this client: use that link
  select * into f from client_forms x where x.owner_id = v_owner and x.template_id = t.id and x.status = 'pending'
     and ((p_appt is not null and x.appointment_id = p_appt) or (p_appt is null and v_key is not null and public.phone_key(x.client_phone) = v_key)) limit 1;
  if f.id is null then
    insert into client_forms (owner_id, branch_id, template_id, form_name, client_id, client_name, client_phone, appointment_id, created_by)
    values (v_owner, v_branch, t.id, t.name, v_client, v_name, v_phone, p_appt, auth.uid()) returning * into f;
  end if;
  return jsonb_build_object('id', f.id, 'token', f.token);
end $$;

create or replace function public.form_row_json(f public.client_forms)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', f.id, 'name', f.form_name, 'status', f.status, 'client_name', f.client_name, 'client_phone', f.client_phone,
    'token', case when f.status = 'pending' then f.token end, 'signed_at', f.signed_at, 'expires_on', f.expires_on, 'sent_at', f.sent_at, 'created_at', f.created_at,
    'alerts', f.alerts, 'branch', (select b.name from branches b where b.id = f.branch_id),
    'appointment_date', (select a.appointment_date from appointments a where a.id = f.appointment_id))
$$;

-- A client's forms, for their profile and the booking panel. NULL = this person may not see forms.
create or replace function public.client_forms_for(p_phone text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_key text := public.phone_key(p_phone);
begin
  if v_owner is null or v_key is null or not public.has_perm(v_owner, 'forms') then return null; end if;
  return coalesce((select jsonb_agg(public.form_row_json(f) order by f.status = 'pending' desc, coalesce(f.signed_at, f.created_at) desc)
    from (select * from client_forms x where x.owner_id = v_owner and x.status <> 'skipped'
            and (public.phone_key(x.client_phone) = v_key or x.client_id in (select c.id from clients c where c.user_id = v_owner and public.phone_key(c.phone) = v_key))
           limit 200) f where public.form_readable(f)), '[]'::jsonb);
end $$;

create or replace function public.forms_list(p_status text default null, p_search text default null, p_limit integer default 20, p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); v_q text := nullif(btrim(coalesce(p_search, '')), ''); v_key text; v_like text; v_out jsonb;
begin
  if v_owner is null or not public.has_perm(v_owner, 'forms') then raise exception 'NOT_ALLOWED'; end if;
  v_key := public.phone_key(v_q);
  v_like := '%' || replace(replace(replace(coalesce(v_q, ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  with m as materialized (
    select f from client_forms f
     where f.owner_id = v_owner and f.status <> 'skipped'
       and case coalesce(p_status, 'all') when 'all' then true when 'flagged' then f.status = 'signed' and jsonb_array_length(f.alerts) > 0 else f.status = p_status end
       and (v_q is null or f.client_name ilike v_like or f.form_name ilike v_like or (length(v_key) >= 4 and public.phone_key(f.client_phone) like '%' || v_key || '%'))
       and public.form_readable(f))
  select jsonb_build_object('total', (select count(*) from m),
    'rows', coalesce((select jsonb_agg(public.form_row_json(z.f) order by coalesce((z.f).signed_at, (z.f).created_at) desc)
                        from (select f from m order by coalesce((f).signed_at, (f).created_at) desc limit least(greatest(p_limit, 1), 100) offset greatest(p_offset, 0)) z), '[]'::jsonb)) into v_out;
  return v_out;
end $$;

-- One signed form in full, with its signature, to read or print.
create or replace function public.form_detail(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare f client_forms%rowtype; p profiles%rowtype;
begin
  select * into f from client_forms where id = p_id;
  if f.id is null or not public.form_readable(f) then return null; end if;
  select * into p from profiles where id = f.owner_id;
  return public.form_row_json(f) || jsonb_build_object(
    'snapshot', f.snapshot, 'answers', f.answers, 'signed_name', f.signed_name, 'signature', f.signature, 'signed_in_salon', f.signed_in_salon,
    'void_reason', f.void_reason, 'voided_at', f.voided_at,
    'can_void', f.status = 'signed' and public.has_perm(f.owner_id, 'forms_manage'), 'can_erase', auth.uid() = f.owner_id,
    'business', jsonb_build_object('name', p.salon_name, 'logo', p.salon_logo_url, 'phone', p.salon_phone, 'address', p.salon_address, 'locale', coalesce(p.locale, 'en-US'), 'timezone', coalesce(p.salon_timezone, 'UTC')));
end $$;

-- "Not needed this time" for one booking, or take back a form sent by hand.
create or replace function public.form_skip(p_id uuid, p_appt uuid default null)
returns void language plpgsql security definer set search_path = public as $$
declare f client_forms%rowtype; v_auto boolean;
begin
  select * into f from client_forms where id = p_id for update;
  if f.id is null or not public.form_readable(f) then raise exception 'NOT_ALLOWED'; end if;
  if f.status <> 'pending' then raise exception 'ALREADY_SIGNED'; end if;
  if p_appt is not null and not exists (select 1 from appointments a where a.id = p_appt and a.user_id = f.owner_id and public.can_access_branch(a.branch_id)) then raise exception 'NOT_FOUND'; end if;
  select t.applies <> 'manual' into v_auto from form_templates t where t.id = f.template_id;
  if coalesce(v_auto, false) and coalesce(p_appt, f.appointment_id) is not null then
    update client_forms set status = 'skipped', appointment_id = coalesce(p_appt, f.appointment_id) where id = f.id;
    insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
    values (f.owner_id, auth.uid(), 'form_skipped', 'client_form', f.id::text, jsonb_build_object('form', f.form_name, 'client', f.client_name));
  else
    delete from client_forms where id = f.id;
  end if;
end $$;

-- The client withdrew their consent, or it was signed by mistake. It stays on record as withdrawn.
create or replace function public.form_void(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $$
declare f client_forms%rowtype; v_reason text := btrim(coalesce(p_reason, ''));
begin
  select * into f from client_forms where id = p_id for update;
  if f.id is null or not public.form_readable(f) or not public.has_perm(f.owner_id, 'forms_manage') then raise exception 'NOT_ALLOWED'; end if;
  if f.status <> 'signed' then raise exception 'NOT_SIGNED'; end if;
  if v_reason = '' then raise exception 'REASON_REQUIRED'; end if;
  update client_forms set status = 'void', void_reason = left(v_reason, 500), voided_at = now(), voided_by = auth.uid() where id = f.id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (f.owner_id, auth.uid(), 'form_withdrawn', 'client_form', f.id::text, jsonb_build_object('form', f.form_name, 'client', f.client_name, 'reason', left(v_reason, 500)));
end $$;

-- A client asked for their data to be erased: owner only. The log keeps that it happened, not what it said.
create or replace function public.form_erase(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare f client_forms%rowtype;
begin
  select * into f from client_forms where id = p_id for update;
  if f.id is null or auth.uid() is distinct from f.owner_id then raise exception 'NOT_ALLOWED'; end if;
  delete from client_forms where id = f.id;
  insert into audit_log (user_id, actor_user_id, action, entity_type, entity_id, details)
  values (f.owner_id, auth.uid(), 'form_erased', 'client_form', f.id::text, jsonb_build_object('form', f.form_name, 'signed_on', f.signed_at::date));
end $$;

-- What the "email this form" button needs; marks it as sent only when asked to.
create or replace function public.form_send_info(p_id uuid, p_mark boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare f client_forms%rowtype; v_email text; p profiles%rowtype;
begin
  select * into f from client_forms where id = p_id;
  if f.id is null or not public.form_readable(f) or f.status <> 'pending' then raise exception 'NOT_ALLOWED'; end if;
  if p_mark then update client_forms set sent_at = now() where id = f.id; end if;
  select a.client_email into v_email from appointments a where a.id = f.appointment_id;
  if nullif(btrim(coalesce(v_email, '')), '') is null then
    select c.email into v_email from clients c where c.user_id = f.owner_id and nullif(btrim(coalesce(c.email, '')), '') is not null
       and (c.id = f.client_id or public.phone_key(c.phone) = public.phone_key(f.client_phone)) order by c.created_at desc limit 1;
  end if;
  select * into p from profiles where id = f.owner_id;
  return jsonb_build_object('token', f.token, 'form', f.form_name, 'client_name', f.client_name, 'email', nullif(btrim(coalesce(v_email, '')), ''),
    'salon_name', coalesce(p.salon_name, 'Your salon'), 'salon_logo', p.salon_logo_url, 'salon_email', p.email);
end $$;

-- ─── 7. Who may call what ───────────────────────────────────────────────────
revoke all on function public.form_readable(public.client_forms), public.form_row_json(public.client_forms), public.booking_forms(uuid),
  public.client_form_lock(), public.form_fields_clean(jsonb) from public, anon, authenticated;
revoke all on function public.form_template_save(jsonb), public.form_template_delete(uuid), public.appointment_forms(uuid), public.form_create(uuid, text, text, uuid, uuid),
  public.client_forms_for(text), public.forms_list(text, text, integer, integer), public.form_detail(uuid), public.form_skip(uuid, uuid), public.form_void(uuid, text),
  public.form_erase(uuid), public.form_send_info(uuid, boolean) from public, anon;
grant execute on function public.form_template_save(jsonb), public.form_template_delete(uuid), public.appointment_forms(uuid), public.form_create(uuid, text, text, uuid, uuid),
  public.client_forms_for(text), public.forms_list(text, text, integer, integer), public.form_detail(uuid), public.form_skip(uuid, uuid), public.form_void(uuid, text),
  public.form_erase(uuid), public.form_send_info(uuid, boolean) to authenticated, service_role;
revoke all on function public.manage_booking_forms(uuid), public.form_public(uuid), public.form_submit(uuid, integer, jsonb, text, text) from public;
grant execute on function public.manage_booking_forms(uuid), public.form_public(uuid), public.form_submit(uuid, integer, jsonb, text, text) to anon, authenticated, service_role;

notify pgrst, 'reload schema';
