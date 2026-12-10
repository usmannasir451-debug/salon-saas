-- ═══════════════════════════════════════════════════════════════════════════
-- 15 Dec 2026 — Customizable Home dashboard (Phase 6)
-- Run AFTER 20261214_shifts.sql. Safe to run more than once.
--   • dashboard_layouts: the salon's default layout (user_id null, set by the owner)
--     and each login's own layout (user_id = that person).
--   • A layout only says which cards show and in what order; it never grants access:
--     cards for modules a person can't use are left out by the app as before.
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists public.dashboard_layouts (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  user_id    uuid references auth.users(id) on delete cascade,   -- null = the salon default
  layout     jsonb not null,
  updated_at timestamptz not null default now()
);
create unique index if not exists dashboard_layouts_one on public.dashboard_layouts (owner_id, coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
alter table public.dashboard_layouts enable row level security;
revoke all on public.dashboard_layouts from anon, authenticated;

-- { widgets: [{ id, hidden }] } — ids are the app's card names; at most 60, each id short and plain
create or replace function public.dashboard_layout_valid(p jsonb)
returns boolean language sql immutable as $$
  select jsonb_typeof(p) = 'object' and jsonb_typeof(p -> 'widgets') = 'array' and jsonb_array_length(p -> 'widgets') <= 60
     and length(p::text) <= 8000
     and not exists (select 1 from jsonb_array_elements(p -> 'widgets') w
                      where jsonb_typeof(w) <> 'object' or coalesce(w ->> 'id', '') !~ '^[a-z0-9_]{1,40}$'
                         or (w ? 'hidden' and jsonb_typeof(w -> 'hidden') <> 'boolean'))
$$;

create or replace function public.dashboard_layout_get()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  return jsonb_build_object(
    'mine', (select layout from dashboard_layouts where owner_id = v_owner and user_id = auth.uid()),
    'salon', (select layout from dashboard_layouts where owner_id = v_owner and user_id is null),
    'can_set_salon', v_owner = auth.uid());
end;
$$;
revoke all on function public.dashboard_layout_get() from public, anon;
grant execute on function public.dashboard_layout_get() to authenticated;

-- p_scope: 'me' (anyone on the team, for themselves) or 'salon' (owner only: the default for everyone without their own)
create or replace function public.dashboard_layout_save(p_layout jsonb, p_scope text default 'me')
returns void
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id(); v_user uuid;
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  if p_scope not in ('me', 'salon') then raise exception 'INVALID_SCOPE'; end if;
  if p_scope = 'salon' and v_owner <> auth.uid() then raise exception 'NOT_ALLOWED'; end if;
  if not public.dashboard_layout_valid(p_layout) then raise exception 'INVALID_LAYOUT'; end if;
  v_user := case when p_scope = 'me' then auth.uid() end;
  update dashboard_layouts set layout = p_layout, updated_at = now() where owner_id = v_owner and user_id is not distinct from v_user;
  if not found then
    insert into dashboard_layouts (owner_id, user_id, layout) values (v_owner, v_user, p_layout);
  end if;
  -- the owner's own view follows the salon default they just set
  if p_scope = 'salon' then delete from dashboard_layouts where owner_id = v_owner and user_id = auth.uid(); end if;
end;
$$;
revoke all on function public.dashboard_layout_save(jsonb, text) from public, anon;
grant execute on function public.dashboard_layout_save(jsonb, text) to authenticated;

-- back to the salon default
create or replace function public.dashboard_layout_reset()
returns void
language plpgsql security definer set search_path = public
as $$
declare v_owner uuid := public.get_effective_owner_id();
begin
  if v_owner is null then raise exception 'NOT_ALLOWED'; end if;
  delete from dashboard_layouts where owner_id = v_owner and user_id = auth.uid();
end;
$$;
revoke all on function public.dashboard_layout_reset() from public, anon;
grant execute on function public.dashboard_layout_reset() to authenticated;
