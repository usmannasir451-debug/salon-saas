-- ============================================================================
-- SnipForce: more languages for clients  (2026-12-31)
--
-- Remembers the language a client booked in, so the emails about that booking come in the same language.
-- Which languages exist is decided in lib/client-i18n.ts; here it is only a two-letter code.
--
-- Run after 20261231k_online_payments.sql. Safe to run more than once.
-- ============================================================================
begin;

alter table public.appointments add column if not exists client_lang text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'appointments_client_lang_check') then
    alter table public.appointments add constraint appointments_client_lang_check check (client_lang ~ '^[a-z]{2}$') not valid;
  end if;
end $$;
comment on column public.appointments.client_lang is 'Language the client used when booking or managing this booking online. Null = the salon''s own language.';

-- notifications of the client app: any language, not only English and Arabic
alter table public.client_app_push drop constraint if exists client_app_push_lang_check;
alter table public.client_app_push add constraint client_app_push_lang_check check (lang ~ '^[a-z]{2}$');

do $$
declare v_def text; v_old text; v_new text;
begin
  v_def := pg_get_functiondef((select p.oid from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'client_app_act'));
  v_old := $q$case when p ->> 'lang' = 'ar' then 'ar' else 'en' end$q$;
  v_new := $q$case when p ->> 'lang' ~ '^[a-z]{2}$' then p ->> 'lang' else 'en' end$q$;
  if position(v_new in v_def) = 0 then
    if position(v_old in v_def) = 0 then raise exception 'CLIENT_APP_ACT_CHANGED'; end if;   -- stop instead of leaving it half done
    execute replace(v_def, v_old, v_new);
  end if;

  -- the email with a form link: the language of the client's latest online booking, and the salon's own
  v_def := pg_get_functiondef('public.form_send_info(uuid, boolean)'::regprocedure);
  v_old := $q$'salon_email', p.email)$q$;
  v_new := $q$'salon_email', p.email, 'locale', p.locale, 'lang', (select a.client_lang from appointments a
      where a.user_id = f.owner_id and a.client_lang is not null and (a.id = f.appointment_id or public.phone_key(a.client_phone) = public.phone_key(f.client_phone))
      order by (a.id is not distinct from f.appointment_id) desc, a.created_at desc limit 1))$q$;
  if position('client_lang' in v_def) = 0 then
    if position(v_old in v_def) = 0 then raise exception 'FORM_SEND_INFO_CHANGED'; end if;
    execute replace(v_def, v_old, v_new);
  end if;
end $$;

commit;
notify pgrst, 'reload schema';
