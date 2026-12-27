-- Dates typed with a 5-digit year (e.g. 20262) are valid to Postgres but unreadable to browsers, which broke the
-- client list. Refuse such dates when an appointment date or a client birthday is saved or changed.
-- Existing rows are left exactly as they are, and other edits to them still work (the check runs only when the
-- date itself is set).

create or replace function public.guard_appointment_date()
returns trigger language plpgsql as $$
begin
  if new.appointment_date is not null
     and (tg_op = 'INSERT' or new.appointment_date is distinct from old.appointment_date)
     and new.appointment_date not between date '2000-01-01' and date '2100-12-31' then
    raise exception 'The appointment date % isn’t valid. Check the year.', new.appointment_date using errcode = '22008';
  end if;
  return new;
end $$;
drop trigger if exists guard_appointment_date on public.appointments;
create trigger guard_appointment_date before insert or update of appointment_date on public.appointments
  for each row execute function public.guard_appointment_date();

create or replace function public.guard_client_birthday()
returns trigger language plpgsql as $$
begin
  if new.birthday is not null
     and (tg_op = 'INSERT' or new.birthday is distinct from old.birthday)
     and new.birthday not between date '1900-01-01' and current_date then
    raise exception 'The birthday % isn’t valid. Check the year.', new.birthday using errcode = '22008';
  end if;
  return new;
end $$;
drop trigger if exists guard_client_birthday on public.clients;
create trigger guard_client_birthday before insert or update of birthday on public.clients
  for each row execute function public.guard_client_birthday();

revoke all on function public.guard_appointment_date() from public, anon, authenticated;
revoke all on function public.guard_client_birthday() from public, anon, authenticated;
