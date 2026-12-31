import type { SupabaseClient } from '@supabase/supabase-js'

export type PhoneClient = { name: string; totalVisits: number; loyaltyPoints: number; activeMemberships: string[] }

/** Who is this phone number? Finds the client however the number was typed or saved (public.phone_key). */
export async function lookupPhoneClient(sb: SupabaseClient, phone: string): Promise<PhoneClient | null> {
  if (phone.replace(/[^0-9٠-٩۰-۹]/g, '').length < 7) return null
  const { data } = await sb.rpc('client_lookup', { p_phone: phone })
  const found = data as null | {
    key: string
    client: { name: string; loyalty_balance: number } | null
    history: { name: string } | null
    membership_ids: string[]
  }
  const name = found?.client?.name || found?.history?.name
  if (!found || !name) return null
  const [visits, mems] = await Promise.all([
    sb.rpc('client_profile', { p_key: found.key }),
    found.membership_ids.length
      ? sb.from('client_memberships').select('membership_plans(name)').in('id', found.membership_ids)
      : Promise.resolve({ data: [] }),
  ])
  return {
    name,
    totalVisits: Number((visits.data as { summary?: { visits?: number } } | null)?.summary?.visits ?? 0),
    loyaltyPoints: Math.max(0, Number(found.client?.loyalty_balance ?? 0)),
    activeMemberships: ((mems.data ?? []) as unknown as { membership_plans: { name?: string } | null }[]).map((m) => m.membership_plans?.name ?? '').filter(Boolean),
  }
}
