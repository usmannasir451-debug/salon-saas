-- ============================================================================
-- SnipForce appointment reminders  (2026-11-29)
--
--   - profiles.reminders_enabled / reminder_hours_before
--   - appointments.reminder_sent_at
--   - claim_due_reminders(): picks appointments that are due a reminder and
--     marks them sent in the same statement (FOR UPDATE SKIP LOCKED), so
--     overlapping runs can never email a client twice.
--   - The job itself is scheduled with pg_cron + pg_net (see SETUP.md §7).
--
-- Run after 20261129_online_booking.sql. Safe to run more than once.
-- ============================================================================

alter table public.profiles add column if not exists reminders_enabled boolean not null default true;
alter table public.profiles add column if not exists reminder_hours_before int not null default 24;
alter table public.profiles drop constraint if exists profiles_reminder_hours_check;
alter table public.profiles add constraint profiles_reminder_hours_check check (reminder_hours_before in (2, 4, 12, 24, 48));

alter table public.appointments add column if not exists reminder_sent_at timestamptz;
create index if not exists idx_appointments_reminder_due
  on public.appointments (appointment_date)
  where reminder_sent_at is null;

create or replace function public.claim_due_reminders(p_limit int default 200)
returns table (
  appointment_id uuid,
  owner_id uuid,
  client_name text,
  client_email text,
  appointment_date date,
  appointment_time time,
  services text,
  staff_name text,
  branch_name text,
  branch_address text,
  salon_name text,
  salon_email text,
  salon_phone text,
  salon_address text,
  locale text,
  time_format text,
  booking_slug text
)
language plpgsql volatile security definer
set search_path = public
as $$
begin
  return query
  with candidates as (
    select a.id,
           coalesce(nullif(a.client_email, ''), (
             select c.email from public.clients c
              where c.user_id = a.user_id and nullif(c.email, '') is not null
                and regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = regexp_replace(coalesce(a.client_phone, ''), '\D', '', 'g')
                and coalesce(a.client_phone, '') <> ''
              limit 1)) as email
      from public.appointments a
      join public.profiles p on p.id = a.user_id
     where a.reminder_sent_at is null
       and coalesce(a.status, 'pending') in ('pending', 'confirmed')
       and p.reminders_enabled
       and public.account_is_active(p.id)
       and a.appointment_date between (now() at time zone 'UTC')::date - 1 and (now() at time zone 'UTC')::date + 3
       -- start time, in the salon's own time zone
       and ((a.appointment_date + a.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC'))
             between now() + interval '30 minutes' and now() + make_interval(hours => p.reminder_hours_before)
       -- booked before the reminder window opened (otherwise the booking confirmation is enough)
       and a.created_at < ((a.appointment_date + a.appointment_time) at time zone coalesce(p.salon_timezone, 'UTC'))
                          - make_interval(hours => p.reminder_hours_before)
     order by a.appointment_date, a.appointment_time
     limit p_limit
     for update of a skip locked
  ),
  claimed as (
    update public.appointments a
       set reminder_sent_at = now()
      from candidates c
     where a.id = c.id and c.email is not null and c.email ~ '^[^\s@]+@[^\s@]+\.[^\s@]{2,}$'
    returning a.id, c.email
  )
  select a.id, a.user_id, a.client_name, cl.email, a.appointment_date, a.appointment_time,
         coalesce((select string_agg(s.name, ', ' order by s.name) from public.appointment_services x join public.services s on s.id = x.service_id where x.appointment_id = a.id),
                  (select s.name from public.services s where s.id = a.service_id)),
         st.name, b.name, b.address,
         p.salon_name, p.email, p.salon_phone, p.salon_address, coalesce(p.locale, 'en-US'), coalesce(p.time_format, '12h'),
         case when p.booking_enabled then p.booking_slug end
    from claimed cl
    join public.appointments a on a.id = cl.id
    join public.profiles p on p.id = a.user_id
    left join public.staff st on st.id = a.staff_id
    left join public.branches b on b.id = a.branch_id;
end;
$$;

revoke all on function public.claim_due_reminders(int) from public, anon, authenticated;
grant execute on function public.claim_due_reminders(int) to service_role;
