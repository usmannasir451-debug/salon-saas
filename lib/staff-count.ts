import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Active staff who take appointments — what plans charge for and what the staff limit counts.
 * Front-desk/admin staff (provides_services = false) are free. Falls back to all active staff
 * on databases that don't have the 20261130 update yet.
 */
export async function countServiceStaff(client: SupabaseClient, ownerId: string): Promise<{ count: number | null }> {
  const q = () => client.from('staff').select('id', { count: 'exact', head: true }).eq('user_id', ownerId).eq('is_active', true)
  const r = await q().neq('provides_services', false)
  if (!r.error) return { count: r.count }
  const all = await q()
  return { count: all.count }
}
