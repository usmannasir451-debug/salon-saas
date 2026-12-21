-- ════════════════════════════════════════════════════════════════════════════
-- 26 Dec: walk-in queue, Phase D. Safe to run more than once (after 20261225_queue_c.sql).
--   1. Leftover tickets from earlier days are closed ("Day ended") the next time the queue is opened
--   2. queue_report(branch, from, to): walk-ins, waits, service times, missed/cancelled, sources,
--      team, busiest hours, services. Sales come only from checkout (walk_ins linked to the
--      queue appointment, not refunded) and are shown only to people who may see sales reports.
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Close leftovers from earlier days ───────────────────────────────────
create or replace function public.queue_expire(p_owner uuid, p_branch uuid)
returns int language plpgsql volatile security definer set search_path = public as $$
declare cfg queue_settings := public.queue_cfg(p_owner, p_branch); t record; n int := 0; v_key numeric;
begin
  -- tickets left from earlier days (customers who never came back): closed, not counted as served (26 Dec)
  update queue_tickets q set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Day ended', updated_at = now()
   where q.owner_id = p_owner and q.status in ('waiting', 'called')
     and q.day < (select (now() at time zone coalesce(salon_timezone, 'UTC'))::date from profiles where id = p_owner);
  for t in
    select * from queue_tickets q
     where q.owner_id = p_owner and q.branch_id is not distinct from p_branch and q.status = 'called'
       and q.called_at < now() - make_interval(mins => cfg.grace_minutes)
     for update skip locked
  loop
    perform public.queue_missed(t.id, cfg);
    n := n + 1;
  end loop;
  return n;
end $$;
-- close the ones already there
update public.queue_tickets q set status = 'cancelled', cancelled_at = now(), cancel_reason = 'Day ended', updated_at = now()
 where q.status in ('waiting', 'called')
   and q.day < (select (now() at time zone coalesce(p.salon_timezone, 'UTC'))::date from public.profiles p where p.id = q.owner_id);

-- ─── 2. Queue report ────────────────────────────────────────────────────────
create index if not exists idx_queue_tickets_report on public.queue_tickets(owner_id, day);

-- p_branch null = every location this person may see. Supervisors (Reorder the queue) and people who
-- may see sales reports can open it; money only for the latter.
create or replace function public.queue_report(p_branch uuid, p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_owner uuid := public.get_effective_owner_id(); v_money boolean; v_tz text;
begin
  if v_owner is null or not (public.has_perm(v_owner, 'queue_manage') or public.has_perm(v_owner, 'reports_pnl')) then raise exception 'NOT_ALLOWED'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'BAD_RANGE'; end if;
  if p_branch is not null and not exists (select 1 from branches b where b.id = p_branch and b.user_id = v_owner) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  if p_branch is not null and not public.can_access_branch(p_branch) then raise exception 'BRANCH_NOT_ALLOWED'; end if;
  v_money := public.has_perm(v_owner, 'reports_pnl');
  select coalesce(salon_timezone, 'UTC') into v_tz from profiles where id = v_owner;

  return (
    with t as (
      select q.*,
             -- minutes from joining until called (or started, if started without calling)
             case when coalesce(q.called_at, q.started_at) is not null and q.status in ('in_service', 'done')
                  then extract(epoch from coalesce(q.called_at, q.started_at) - q.joined_at) / 60 end as wait_min,
             case when q.status = 'done' and q.started_at is not null and q.finished_at is not null
                  then extract(epoch from q.finished_at - q.started_at) / 60 end as service_min,
             (select w.total from walk_ins w where w.appointment_id = q.appointment_id and w.refunded_at is null and q.appointment_id is not null
               order by w.created_at limit 1) as paid_total
        from queue_tickets q
       where q.owner_id = v_owner and q.day between p_from and p_to
         and (case when p_branch is not null then q.branch_id = p_branch
                   else (q.branch_id is null or public.can_access_branch(q.branch_id)) end)
    )
    select jsonb_build_object(
      'from', p_from, 'to', p_to, 'money', v_money,
      'today', (now() at time zone v_tz)::date,
      'format', (select jsonb_build_object('currency', coalesce(salon_currency, 'USD'), 'locale', coalesce(locale, 'en-US'), 'time_format', coalesce(time_format, '12h'))
                   from profiles where id = v_owner),
      'totals', (select jsonb_build_object(
          'joined', count(*),
          'served', count(*) filter (where status = 'done'),
          'in_progress', count(*) filter (where status in ('waiting', 'called', 'in_service')),
          'no_show', count(*) filter (where status = 'no_show'),
          'left', count(*) filter (where status = 'cancelled' and cancel_reason = 'Cancelled by the customer'),
          'removed', count(*) filter (where status = 'cancelled' and coalesce(cancel_reason, '') not in ('Cancelled by the customer', 'Day ended')),
          'day_ended', count(*) filter (where status = 'cancelled' and cancel_reason = 'Day ended'),
          'missed_once', count(*) filter (where missed > 0),
          'asked_for_someone', count(*) filter (where preferred_staff_id is not null),
          'avg_wait', round(avg(wait_min)::numeric, 1),
          'median_wait', round((percentile_cont(0.5) within group (order by wait_min))::numeric, 1),
          'within_15', count(*) filter (where wait_min <= 15),
          'with_wait', count(wait_min),
          'avg_service', round(avg(service_min)::numeric, 1),
          'paid', count(*) filter (where paid_total is not null),
          'sales', case when v_money then coalesce(sum(paid_total), 0) end) from t),
      'sources', (select coalesce(jsonb_object_agg(source, n), '{}'::jsonb) from (select source, count(*) n from t group by source) s),
      'days', (select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'joined', coalesce(x.joined, 0), 'served', coalesce(x.served, 0),
                                                       'avg_wait', x.avg_wait) order by d), '[]'::jsonb)
                 from generate_series(p_from, p_to, interval '1 day') d
                 left join (select day, count(*) joined, count(*) filter (where status = 'done') served, round(avg(wait_min)::numeric, 1) avg_wait
                              from t group by day) x on x.day = d::date),
      'hours', (select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'joined', coalesce(x.n, 0), 'avg_wait', x.avg_wait) order by h), '[]'::jsonb)
                  from generate_series(0, 23) h
                  left join (select extract(hour from joined_at at time zone v_tz)::int hr, count(*) n, round(avg(wait_min)::numeric, 1) avg_wait
                               from t group by 1) x on x.hr = h),
      'staff', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'served', x.served, 'asked_for', x.asked,
                                                        'avg_service', x.avg_service, 'avg_wait', x.avg_wait,
                                                        'sales', case when v_money then x.sales end) order by x.served desc, s.name), '[]'::jsonb)
                  from (select staff_id, count(*) filter (where status = 'done') served, count(*) filter (where preferred_staff_id = staff_id) asked,
                               round(avg(service_min)::numeric, 1) avg_service, round(avg(wait_min)::numeric, 1) avg_wait, coalesce(sum(paid_total), 0) sales
                          from t where staff_id is not null and status in ('done', 'in_service') group by staff_id) x
                  join staff s on s.id = x.staff_id),
      'services', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name, 'count', x.n) order by x.n desc, v.name), '[]'::jsonb)
                     from (select u.sid, count(*) n from t, unnest(t.service_ids) u(sid) where t.status = 'done' group by u.sid order by n desc limit 10) x
                     join services v on v.id = x.sid)
    ) );
end $$;
revoke all on function public.queue_report(uuid, date, date) from public, anon;
grant execute on function public.queue_report(uuid, date, date) to authenticated;

-- ─── 3. What a printed poster needs (team with queue access) ────────────────
create or replace function public.queue_poster(p_branch uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_owner uuid := public.get_effective_owner_id(); p profiles%rowtype; cfg queue_settings;
begin
  perform public.queue_guard(v_owner, p_branch);
  select * into p from profiles where id = v_owner;
  cfg := public.queue_cfg(v_owner, p_branch);
  return jsonb_build_object(
    'name', coalesce(p.salon_name, 'Salon'), 'logo', p.salon_logo_url, 'color', p.salon_primary_color,
    'slug', case when p.booking_enabled then p.booking_slug end,
    'checkin_enabled', cfg.checkin_enabled, 'remote_join', cfg.remote_join,
    'branch', (select jsonb_build_object('name', b.name, 'slug', b.slug, 'address', b.address) from branches b where b.id = p_branch),
    'branch_slug', coalesce((select b.slug from branches b where b.id = p_branch), 'main'));
end $$;
revoke all on function public.queue_poster(uuid) from public, anon;
grant execute on function public.queue_poster(uuid) to authenticated;
