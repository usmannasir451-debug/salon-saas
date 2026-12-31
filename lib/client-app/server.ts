import 'server-only'
import { cache } from 'react'
import { cookies } from 'next/headers'
import { createClient as createSbClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/admin'
import { cookieName, hashToken, isToken, type AppBrand, type AppData } from './core'

/** What anybody may see of a salon's app. Null when the salon hasn't switched it on. */
export const appBrand = cache(async (slug: string | null): Promise<AppBrand | null> => {
  if (!slug || !process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) return null
  const sb = createSbClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
  const { data, error } = await sb.rpc('client_app_brand', { p_slug: slug })
  if (error) { console.error('[client app]', error.message); return null }
  return (data as AppBrand | null) ?? null
})

/** The hash of this phone's session for a salon, or null when nobody is signed in. */
export async function sessionHash(slug: string): Promise<string | null> {
  const t = (await cookies()).get(cookieName(slug))?.value
  return isToken(t) ? hashToken(t) : null
}

export async function appData(slug: string): Promise<AppData | null> {
  const h = await sessionHash(slug)
  if (!h) return null
  const { data, error } = await createAdminClient().rpc('client_app_data', { p_slug: slug, p_token_hash: h })
  if (error) { console.error('[client app] data', error.message); throw new Error('Client app data failed') }
  return (data as AppData | null) ?? null
}

/** Name, phone and email of the signed-in client, for the booking page. Never breaks the page. */
export async function appMe(slug: string): Promise<{ name: string; phone: string; email: string | null } | null> {
  const h = await sessionHash(slug)
  if (!h || !process.env.SUPABASE_SERVICE_ROLE_KEY) return null
  try {
    const { data } = await createAdminClient().rpc('client_app_me', { p_slug: slug, p_token_hash: h })
    return (data as { name: string; phone: string; email: string | null } | null) ?? null
  } catch { return null }
}
