-- ============================================================================
-- Phase 1 audit fix C-1 / C-2 — enforce roles and branch limits in the database
-- ----------------------------------------------------------------------------
-- Problem found in the pre-launch audit:
--   * Permissions were only hidden in the UI. Through the API, any active team
--     member (whatever their role) could delete sale line-items, insert loyalty
--     points, and edit appointments their role doesn't cover.
--   * Branch limits were not applied to child/line tables: a branch-limited
--     member could read and delete another branch's sale lines.
--
-- Why this is safe for the live checkout:
--   The live checkout path is the SECURITY DEFINER function complete_sale_v2
--   (and refund_sale, gift_card_* , etc.). Those run as the function owner and
--   bypass RLS, so locking *direct* writes on these tables does not affect the
--   till. Direct writes to these line tables only happened in completeSaleLegacy,
--   the fallback used when the database functions are missing (un-migrated DB) —
--   which no longer applies once this migration set is in place.
--
-- Everything here is additive (RESTRICTIVE policies AND with the existing ones).
-- Re-running is safe (drop-if-exists before create).
-- ============================================================================

begin;

-- Helper: "owner (or service role) only" — no member ever holds this pseudo-perm,
-- so has_any_perm(owner,'{__owner_only__}') is true only for the owner itself or
-- the service role. This is the same pattern already used on walk_ins.
-- (no new function needed — has_any_perm already exists)

-- ---------------------------------------------------------------------------
-- walk_in_services : lock direct writes to owner; readable only if you can see
-- the parent sale (inherits the parent's owner + branch + read-permission rules)
-- ---------------------------------------------------------------------------
drop policy if exists "Lock writes to checkout" on public.walk_in_services;
create policy "Lock writes to checkout" on public.walk_in_services as restrictive
  for all to authenticated
  using (has_any_perm(user_id, '{__owner_only__}'::text[]))
  with check (has_any_perm(user_id, '{__owner_only__}'::text[]));

drop policy if exists "Branch access" on public.walk_in_services;
create policy "Branch access" on public.walk_in_services as restrictive
  for select to authenticated
  using (exists (select 1 from public.walk_ins w where w.id = walk_in_services.walk_in_id));

-- ---------------------------------------------------------------------------
-- walk_in_products : lock direct writes to owner (branch SELECT policy already
-- present). The parent-visible SELECT restriction is added for consistency.
-- ---------------------------------------------------------------------------
drop policy if exists "Lock writes to checkout" on public.walk_in_products;
create policy "Lock writes to checkout" on public.walk_in_products as restrictive
  for all to authenticated
  using (has_any_perm(user_id, '{__owner_only__}'::text[]))
  with check (has_any_perm(user_id, '{__owner_only__}'::text[]));

-- ---------------------------------------------------------------------------
-- loyalty_transactions : the loyalty ledger. Only checkout / refund RPCs may
-- write it. (Client-level data, not branch-scoped, so no branch policy.)
-- ---------------------------------------------------------------------------
drop policy if exists "Lock writes to checkout" on public.loyalty_transactions;
create policy "Lock writes to checkout" on public.loyalty_transactions as restrictive
  for all to authenticated
  using (has_any_perm(user_id, '{__owner_only__}'::text[]))
  with check (has_any_perm(user_id, '{__owner_only__}'::text[]));

-- ---------------------------------------------------------------------------
-- appointment_services : still written directly by the Appointments/Calendar
-- screens, so keep member writes BUT require the right role and confine them to
-- appointments the member can actually see (their branch).
-- ---------------------------------------------------------------------------
drop policy if exists "Parent appointment visible" on public.appointment_services;
create policy "Parent appointment visible" on public.appointment_services as restrictive
  for all to authenticated
  using (exists (select 1 from public.appointments a where a.id = appointment_services.appointment_id))
  with check (exists (select 1 from public.appointments a where a.id = appointment_services.appointment_id));

drop policy if exists "Needs appointment permission" on public.appointment_services;
create policy "Needs appointment permission" on public.appointment_services as restrictive
  for all to authenticated
  using (has_any_perm(user_id, '{appointments,calendar}'::text[]))
  with check (has_any_perm(user_id, '{appointments,calendar}'::text[]));

-- ---------------------------------------------------------------------------
-- appointments : a member with an unrelated role (e.g. till-only) could edit or
-- delete bookings. Require an appointments/calendar role to change or remove one.
-- (INSERT is left open so booking staff can still create bookings; the checkout
-- RPC that completes a booking is SECURITY DEFINER and is unaffected.)
-- ---------------------------------------------------------------------------
drop policy if exists "Needs appointment permission (update)" on public.appointments;
create policy "Needs appointment permission (update)" on public.appointments as restrictive
  for update to authenticated
  using (has_any_perm(user_id, '{appointments,calendar}'::text[]))
  with check (has_any_perm(user_id, '{appointments,calendar}'::text[]));

drop policy if exists "Needs appointment permission (delete)" on public.appointments;
create policy "Needs appointment permission (delete)" on public.appointments as restrictive
  for delete to authenticated
  using (has_any_perm(user_id, '{appointments,calendar}'::text[]));

commit;
