-- Months carried over from the earlier Payroll page must not lock attendance (that page never did), and an
-- unpaid one can be reopened and worked out again with the new pay engine. The original figures stay in
-- payroll_entries, untouched.

-- only pay runs approved in Attendance & Payroll lock a period's attendance and adjustments
create or replace function payroll_engine.locked(p_staff uuid, p_date date)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from payroll_items i join payroll_runs r on r.id = i.run_id
                  where i.staff_id = p_staff and p_date between i.period_start and i.period_end
                    and r.status in ('approved', 'paid') and r.source = 'engine')
$$;
revoke all on function payroll_engine.locked(uuid, date) from public, anon, authenticated;

-- reopening a carried-over month (nobody in it paid yet) turns it into a normal draft
create or replace function public.payroll_run_reopen(p_run uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); r payroll_runs%rowtype;
begin
  perform payroll_engine.need(v_owner, 'payroll_approve');
  select * into r from payroll_runs where id = p_run and owner_id = v_owner for update;
  if r.id is null or not public.ap_run_ok(p_run) then raise exception 'NOT_FOUND'; end if;
  if r.status <> 'approved' then raise exception 'NOT_APPROVED'; end if;
  if exists (select 1 from payroll_items where run_id = p_run and status = 'paid') then raise exception 'HAS_PAID_PEOPLE'; end if;
  update payroll_runs set status = 'draft', approved_at = null, approved_by = null, source = 'engine',
         note = case when r.source = 'legacy' then 'Reopened from the earlier Payroll page' else note end
   where id = p_run;
  update payroll_items set status = 'draft' where run_id = p_run;
end $$;
revoke all on function public.payroll_run_reopen(uuid) from public, anon;
grant execute on function public.payroll_run_reopen(uuid) to authenticated;
