import type { SupabaseClient } from '@supabase/supabase-js'

export type Conflict = { id: string; client_name: string; appointment_time: string; duration_min: number }

/**
 * Ask the database whether a staff member is already booked (or has blocked time / time off) during a slot.
 * Returns [] when free (or when the check can't run, so booking is never blocked by an outage).
 */
export async function findConflicts(
  supabase: SupabaseClient,
  args: { staffId: string; date: string; time: string; durationMin: number; excludeId?: string | null; serviceIds?: string[] },
): Promise<Conflict[]> {
  if (!args.staffId || !args.date || !args.time) return []
  const { data, error } = await supabase.rpc('appointment_conflicts', {
    p_staff_id: args.staffId,
    p_date: args.date,
    p_time: args.time.length === 5 ? `${args.time}:00` : args.time,
    p_duration_min: Math.max(5, Math.round(args.durationMin || 30)),
    p_exclude: args.excludeId ?? null,
    // with the services, processing gaps (stylist free) and buffers are taken into account
    ...(args.serviceIds?.length ? { p_service_ids: args.serviceIds } : {}),
  })
  if (error) {
    console.warn('[findConflicts]', error.message)
    return []
  }
  return (data ?? []) as Conflict[]
}

/** Human message for a confirm prompt. */
export function conflictMessage(staffName: string | undefined, conflicts: Conflict[]): string {
  const list = conflicts
    .slice(0, 3)
    .map((c) => `• ${c.client_name} at ${c.appointment_time.slice(0, 5)} (${c.duration_min} min)`)
    .join('\n')
  return `${staffName ?? 'This staff member'} already has something at this time:\n${list}\n\nBook anyway?`
}
